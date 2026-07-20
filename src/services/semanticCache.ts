/**
 * Semantic cache — pgvector-backed response cache for boilerplate legal content.
 *
 * Two lookup paths per GET:
 *   1. Exact match  — SHA-256(promptText); B-tree index; O(1); no embedding call
 *   2. HNSW search  — cosine similarity ≥ 0.95; catches whitespace/paraphrase variants
 *
 * Scope:      per-org, per-capability
 * Exclusions: chat, voice_to_doc, detect_doc_type, ocr_*, rewrite, field_extraction
 * TTL:        rows older than 30 days evicted on next write for that org×capability
 * Row cap:    200 rows per org×capability (oldest evicted first)
 */

import { createHash } from "crypto";
import { pgSql as sql } from "../db/client";
import { embed, vecToSql } from "./embedding";

// ── Schema bootstrap ─────────────────────────────────────────────────────────

let schemaReady = false;

export async function ensureSemanticCacheSchema(): Promise<void> {
  if (schemaReady) return;

  await sql`CREATE EXTENSION IF NOT EXISTS vector`;

  await sql`
    CREATE TABLE IF NOT EXISTS semantic_cache (
      id            TEXT PRIMARY KEY,
      org_id        TEXT    NOT NULL,
      capability    TEXT    NOT NULL,
      prompt_hash   TEXT    NOT NULL,
      embedding     vector(768),
      response_text TEXT    NOT NULL,
      token_count   INTEGER NOT NULL DEFAULT 0,
      hit_count     INTEGER NOT NULL DEFAULT 0,
      created_at    BIGINT  NOT NULL,
      last_hit_at   BIGINT
    )
  `;

  // Unique constraint for exact-match upsert and dedup
  try {
    await sql`
      CREATE UNIQUE INDEX IF NOT EXISTS semantic_cache_hash_idx
      ON semantic_cache (org_id, capability, prompt_hash)
    `;
    // HNSW for cosine similarity search — m=16 ef=64 is the pgvector recommended default
    await sql`
      CREATE INDEX IF NOT EXISTS semantic_cache_hnsw_idx
      ON semantic_cache USING hnsw (embedding vector_cosine_ops)
      WITH (m = 16, ef_construction = 64)
    `;
    await sql`
      CREATE INDEX IF NOT EXISTS semantic_cache_org_cap_idx
      ON semantic_cache (org_id, capability, created_at DESC)
    `;
  } catch {
    // Index creation non-fatal — table still usable (exact-match via seqscan)
  }

  schemaReady = true;
}

// ── Constants ─────────────────────────────────────────────────────────────────

/** Cosine similarity floor for a semantic cache hit — very tight to avoid wrong content */
const SIMILARITY_THRESHOLD = 0.95;

/** Maximum rows stored per org × capability — evict oldest beyond this */
const MAX_ROWS_PER_ORG_CAP = 200;

/** Rows older than this are evicted on next write for the same org × capability */
const TTL_MS = 30 * 24 * 60 * 60 * 1000;

/** Capabilities where output is stable enough to cache semantically */
export const CACHEABLE_CAPABILITIES = new Set([
  "draft",
  "formatting",
  "summary",
  "legal_paragraph",
]);

// ── Helpers ───────────────────────────────────────────────────────────────────

function promptHash(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

function makeId(): string {
  return Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
}

// ── Cache GET ────────────────────────────────────────────────────────────────

export type CacheHit  = { hit: true;  responseText: string; tokenCount: number; similarity: number };
export type CacheMiss = { hit: false };

export async function cacheGet(
  orgId: string,
  capability: string,
  promptText: string,
): Promise<CacheHit | CacheMiss> {
  await ensureSemanticCacheSchema();

  const hash = promptHash(promptText);

  // ── Path 1: exact SHA-256 match — no embedding, instant ──────────
  const exactRows = await sql`
    SELECT id, response_text, token_count
    FROM   semantic_cache
    WHERE  org_id = ${orgId} AND capability = ${capability} AND prompt_hash = ${hash}
    LIMIT  1
  ` as Array<{ id: string; response_text: string; token_count: number }>;

  const exactRow = exactRows[0];
  if (exactRow) {
    // Bump stats async — non-blocking
    sql`UPDATE semantic_cache SET hit_count = hit_count + 1, last_hit_at = ${Date.now()} WHERE id = ${exactRow.id}`
      .catch(() => {});
    return { hit: true, responseText: exactRow.response_text, tokenCount: exactRow.token_count, similarity: 1.0 };
  }

  // ── Path 2: HNSW cosine similarity ≥ 0.95 ────────────────────────
  const vec = await embed(promptText, "RETRIEVAL_QUERY").catch(() => null);
  if (!vec) return { hit: false }; // no embedding provider — skip fuzzy path

  const simRows = await sql`
    SELECT id, response_text, token_count,
           1 - (embedding <=> ${vecToSql(vec)}::vector) AS similarity
    FROM   semantic_cache
    WHERE  org_id    = ${orgId}
      AND  capability = ${capability}
      AND  embedding IS NOT NULL
      AND  1 - (embedding <=> ${vecToSql(vec)}::vector) >= ${SIMILARITY_THRESHOLD}
    ORDER  BY embedding <=> ${vecToSql(vec)}::vector
    LIMIT  1
  ` as Array<{ id: string; response_text: string; token_count: number; similarity: string }>;

  const simRow = simRows[0];
  if (simRow) {
    const similarity = Number(simRow.similarity);
    sql`UPDATE semantic_cache SET hit_count = hit_count + 1, last_hit_at = ${Date.now()} WHERE id = ${simRow.id}`
      .catch(() => {});
    return { hit: true, responseText: simRow.response_text, tokenCount: simRow.token_count, similarity };
  }

  return { hit: false };
}

// ── Cache SET ─────────────────────────────────────────────────────────────────

export async function cacheSet(
  orgId: string,
  capability: string,
  promptText: string,
  responseText: string,
  tokenCount = 0,
): Promise<void> {
  await ensureSemanticCacheSchema();

  const safePrompt   = promptText.slice(0, 8192);
  const safeResponse = responseText.slice(0, 50_000);
  const hash = promptHash(safePrompt);
  const now  = Date.now();

  const vec = await embed(safePrompt, "RETRIEVAL_DOCUMENT").catch(() => null);

  if (vec) {
    await sql`
      INSERT INTO semantic_cache
        (id, org_id, capability, prompt_hash, embedding, response_text, token_count, created_at)
      VALUES
        (${makeId()}, ${orgId}, ${capability}, ${hash},
         ${vecToSql(vec)}::vector, ${safeResponse}, ${tokenCount}, ${now})
      ON CONFLICT (org_id, capability, prompt_hash)
      DO UPDATE SET
        response_text = EXCLUDED.response_text,
        token_count   = EXCLUDED.token_count,
        embedding     = EXCLUDED.embedding
    `;
  } else {
    // No embedding — store text only; exact-match path still works
    await sql`
      INSERT INTO semantic_cache
        (id, org_id, capability, prompt_hash, response_text, token_count, created_at)
      VALUES
        (${makeId()}, ${orgId}, ${capability}, ${hash}, ${safeResponse}, ${tokenCount}, ${now})
      ON CONFLICT (org_id, capability, prompt_hash)
      DO UPDATE SET
        response_text = EXCLUDED.response_text,
        token_count   = EXCLUDED.token_count
    `;
  }

  // TTL eviction — fire-and-forget, non-blocking
  const cutoff = now - TTL_MS;
  sql`
    DELETE FROM semantic_cache
    WHERE  org_id = ${orgId} AND capability = ${capability} AND created_at < ${cutoff}
  `.catch(() => {});

  // Row cap — evict oldest surplus beyond MAX_ROWS_PER_ORG_CAP
  sql`
    DELETE FROM semantic_cache
    WHERE id IN (
      SELECT id FROM semantic_cache
      WHERE  org_id = ${orgId} AND capability = ${capability}
      ORDER  BY created_at ASC
      OFFSET ${MAX_ROWS_PER_ORG_CAP}
    )
  `.catch(() => {});
}

// ── Stats (Phase 9 dashboard feed) ───────────────────────────────────────────

export type CacheStats = {
  capability:       string;
  rowCount:         number;
  totalHits:        number;
  totalTokensSaved: number;
};

export async function getCacheStats(orgId: string): Promise<CacheStats[]> {
  await ensureSemanticCacheSchema();

  const rows = await sql`
    SELECT
      capability,
      COUNT(*)                              AS row_count,
      COALESCE(SUM(hit_count), 0)           AS total_hits,
      COALESCE(SUM(hit_count * token_count), 0) AS total_tokens_saved
    FROM  semantic_cache
    WHERE org_id = ${orgId}
    GROUP BY capability
    ORDER BY total_hits DESC
  ` as Array<{
    capability: string;
    row_count: string;
    total_hits: string;
    total_tokens_saved: string;
  }>;

  return rows.map((r) => ({
    capability:       r.capability,
    rowCount:         Number(r.row_count),
    totalHits:        Number(r.total_hits),
    totalTokensSaved: Number(r.total_tokens_saved),
  }));
}
