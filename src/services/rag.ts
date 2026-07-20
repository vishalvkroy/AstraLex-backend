/**
 * RAG service — retrieval-augmented generation for legal drafting.
 *
 * Two pools:
 *   rag_chunks    — platform knowledge: template structures, statute refs, common clauses
 *   rag_documents — org-specific: user-generated documents stored for retrieval
 *
 * Both use pgvector (HNSW) with Gemini text-embedding-004 (768-dim).
 */

import { pgSql as sql } from "../db/client";
import { embed, embedBatch, vecToSql } from "./embedding";
import { ALL_RAG_SEEDS } from "../data/rag-seeds";

// ── Schema bootstrap ─────────────────────────────────────────────────────────

let schemaReady = false;

export async function ensureRagSchema(): Promise<void> {
  if (schemaReady) return;

  await sql`CREATE EXTENSION IF NOT EXISTS vector`;

  // Platform knowledge base — template chunks + statute refs
  await sql`
    CREATE TABLE IF NOT EXISTS rag_chunks (
      id          TEXT PRIMARY KEY,
      chunk_type  TEXT NOT NULL,  -- 'template' | 'statute' | 'clause' | 'court_format'
      doc_type    TEXT,           -- 'anticipatory_bail' | null (global statute)
      title       TEXT NOT NULL,
      content     TEXT NOT NULL,
      language    TEXT NOT NULL DEFAULT 'both',
      embedding   vector(768),
      updated_at  BIGINT NOT NULL DEFAULT extract(epoch from now())::bigint
    )
  `;

  // User / org documents
  await sql`
    CREATE TABLE IF NOT EXISTS rag_documents (
      id          TEXT PRIMARY KEY,
      org_id      TEXT NOT NULL,
      doc_type    TEXT NOT NULL,
      content     TEXT NOT NULL,
      language    TEXT NOT NULL DEFAULT 'hi',
      embedding   vector(768),
      created_at  BIGINT NOT NULL DEFAULT extract(epoch from now())::bigint
    )
  `;

  // HNSW indexes — faster than IVFFlat on small-to-medium datasets, works on empty tables
  try {
    await sql`
      CREATE INDEX IF NOT EXISTS rag_chunks_hnsw_idx
      ON rag_chunks USING hnsw (embedding vector_cosine_ops)
    `;
    await sql`
      CREATE INDEX IF NOT EXISTS rag_documents_hnsw_idx
      ON rag_documents USING hnsw (embedding vector_cosine_ops)
    `;
    await sql`
      CREATE INDEX IF NOT EXISTS rag_chunks_doctype_idx ON rag_chunks (doc_type, language)
    `;
    await sql`
      CREATE INDEX IF NOT EXISTS rag_documents_org_idx ON rag_documents (org_id, doc_type)
    `;
  } catch {
    // Index creation non-fatal — table still searchable via seqscan
  }

  schemaReady = true;
}

// ── Seeding ──────────────────────────────────────────────────────────────────

export type SeedStats = {
  total: number;
  embedded: number;
  upserted: number;
  skipped: number; // embedding failed (no Gemini key or API error)
};

export async function seedPlatformChunks(): Promise<SeedStats> {
  await ensureRagSchema();

  const stats: SeedStats = { total: ALL_RAG_SEEDS.length, embedded: 0, upserted: 0, skipped: 0 };

  const items = ALL_RAG_SEEDS.map((c) => ({
    id: c.id,
    text: `${c.title}\n\n${c.content}`,
  }));

  const embeddings = await embedBatch(items, 60); // 60ms between calls = ~16/sec (well within 1500/min limit)
  stats.embedded = embeddings.size;

  for (const chunk of ALL_RAG_SEEDS) {
    const vec = embeddings.get(chunk.id);
    const now = Date.now();

    if (vec) {
      await sql`
        INSERT INTO rag_chunks (id, chunk_type, doc_type, title, content, language, embedding, updated_at)
        VALUES (${chunk.id}, ${chunk.chunkType}, ${chunk.docType ?? null}, ${chunk.title},
                ${chunk.content}, ${chunk.language}, ${vecToSql(vec)}::vector, ${now})
        ON CONFLICT (id) DO UPDATE SET
          title      = EXCLUDED.title,
          content    = EXCLUDED.content,
          embedding  = EXCLUDED.embedding,
          updated_at = EXCLUDED.updated_at
      `;
      stats.upserted++;
    } else {
      // No Gemini key or embed failed — store without embedding (FTS still possible)
      await sql`
        INSERT INTO rag_chunks (id, chunk_type, doc_type, title, content, language, updated_at)
        VALUES (${chunk.id}, ${chunk.chunkType}, ${chunk.docType ?? null}, ${chunk.title},
                ${chunk.content}, ${chunk.language}, ${Date.now()})
        ON CONFLICT (id) DO UPDATE SET
          title      = EXCLUDED.title,
          content    = EXCLUDED.content,
          updated_at = EXCLUDED.updated_at
      `;
      stats.skipped++;
    }
  }

  return stats;
}

// ── Document storage ─────────────────────────────────────────────────────────

const MAX_STORE_CHARS = 100_000; // 100KB raw content cap — embedding already truncated to 8K

export async function storeDocument(
  id: string,
  orgId: string,
  docType: string,
  content: string,
  language = "hi",
): Promise<{ ok: boolean; embeddingSkipped: boolean }> {
  await ensureRagSchema();

  // Truncate oversized content before storing; embedding input already capped in embed()
  const safeContent = content.length > MAX_STORE_CHARS ? content.slice(0, MAX_STORE_CHARS) : content;

  const vec = await embed(safeContent, "RETRIEVAL_DOCUMENT").catch(() => null);

  if (vec) {
    await sql`
      INSERT INTO rag_documents (id, org_id, doc_type, content, language, embedding, created_at)
      VALUES (${id}, ${orgId}, ${docType}, ${safeContent}, ${language}, ${vecToSql(vec)}::vector, ${Date.now()})
      ON CONFLICT (id) DO NOTHING
    `;
    return { ok: true, embeddingSkipped: false };
  }

  await sql`
    INSERT INTO rag_documents (id, org_id, doc_type, content, language, created_at)
    VALUES (${id}, ${orgId}, ${docType}, ${safeContent}, ${language}, ${Date.now()})
    ON CONFLICT (id) DO NOTHING
  `;
  return { ok: true, embeddingSkipped: true };
}

// ── Context retrieval ─────────────────────────────────────────────────────────

export type RetrievedChunk = {
  title: string;
  content: string;
  similarity: number;
  source: "platform" | "org";
  docType: string | null;
};

const MIN_SIMILARITY = 0.45; // below this cosine score = noise
const MAX_CONTEXT_CHARS = 4000; // cap total injected context to keep prompt lean

type RagRow = { title: string; content: string; doc_type: string | null; similarity: number };

export async function retrieveContext(
  query: string,
  orgId: string,
  docType?: string,
  topK = 4,
): Promise<RetrievedChunk[]> {
  await ensureRagSchema();

  const vec = await embed(query, "RETRIEVAL_QUERY").catch(() => null);
  if (!vec) return []; // no Gemini key — skip RAG

  const vecSql = vecToSql(vec);

  // Query both pools in parallel; partial failure returns empty array for that pool
  const [chunkResult, docResult] = await Promise.allSettled([
    // Platform chunks — ILIKE on doc_type allows substring match ("bail" matches "anticipatory_bail")
    // When docType is null, first condition is true → no filter applied
    sql`
      SELECT title, content, doc_type,
             1 - (embedding <=> ${vecSql}::vector) AS similarity
      FROM rag_chunks
      WHERE embedding IS NOT NULL
        AND (${docType ?? null}::text IS NULL
             OR doc_type IS NULL
             OR doc_type ILIKE ${'%' + (docType ?? '') + '%'})
      ORDER BY embedding <=> ${vecSql}::vector
      LIMIT ${topK + 2}
    `,
    // Org documents — scoped to this org
    // Single param for docType covers both "filter" and "no filter" cases via IS NULL check
    sql`
      SELECT doc_type AS title, content, doc_type,
             1 - (embedding <=> ${vecSql}::vector) AS similarity
      FROM rag_documents
      WHERE org_id = ${orgId}
        AND embedding IS NOT NULL
        AND (${docType ?? null}::text IS NULL OR doc_type = ${docType ?? null})
      ORDER BY embedding <=> ${vecSql}::vector
      LIMIT ${Math.ceil(topK / 2)}
    `,
  ]);

  if (chunkResult.status === "rejected") {
    console.warn("[rag] platform chunk query failed:", chunkResult.reason);
  }
  if (docResult.status === "rejected") {
    console.warn("[rag] org doc query failed:", docResult.reason);
  }

  const chunkRows: RagRow[] = chunkResult.status === "fulfilled" ? chunkResult.value as RagRow[] : [];
  const docRows:   RagRow[] = docResult.status   === "fulfilled" ? docResult.value   as RagRow[] : [];

  const results: RetrievedChunk[] = [
    ...chunkRows.map((r) => ({ ...r, source: "platform" as const, docType: r.doc_type, similarity: Number(r.similarity) })),
    ...docRows.map((r)   => ({ ...r, source: "org"      as const, docType: r.doc_type, similarity: Number(r.similarity) })),
  ];

  // Sort by similarity descending, filter noise, cap context length
  const filtered = results
    .filter((r) => r.similarity >= MIN_SIMILARITY)
    .sort((a, b) => b.similarity - a.similarity)
    .slice(0, topK);

  // Trim content so total injected context stays within budget
  let charCount = 0;
  return filtered.filter((r) => {
    if (charCount >= MAX_CONTEXT_CHARS) return false;
    charCount += r.content.length + r.title.length;
    return true;
  });
}

/**
 * Format retrieved chunks into a prompt-ready context block.
 * Injected into the user message (not system) to preserve system prompt cache.
 */
export function formatRetrievedContext(chunks: RetrievedChunk[]): string {
  if (!chunks.length) return "";

  const items = chunks.map((c, i) =>
    `[${i + 1}] ${c.title} (relevance: ${Math.round(c.similarity * 100)}%)\n${c.content.slice(0, 800)}`
  );

  return `--- RETRIEVED LEGAL CONTEXT (${chunks.length} sources) ---\n${items.join("\n\n")}\n--- END CONTEXT ---\n\n`;
}

// ── Search (for the /search HTTP endpoint) ───────────────────────────────────

export async function searchDocuments(
  query: string,
  orgId: string,
  docType?: string,
  limit = 3,
): Promise<Array<{ docType: string; snippet: string; relevanceScore: number; source: string }>> {
  const chunks = await retrieveContext(query, orgId, docType, limit);
  return chunks.map((c) => ({
    docType:        c.docType ?? "general",
    snippet:        c.content.slice(0, 400),
    relevanceScore: Math.round(c.similarity * 100),
    source:         c.source,
  }));
}
