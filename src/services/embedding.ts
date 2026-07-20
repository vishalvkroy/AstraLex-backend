/**
 * Embedding provider with fallback chain:
 *   1. Jina AI  (jina-embeddings-v3, 768-dim) — primary; free 1M tokens/month
 *   2. Gemini   (gemini-embedding-2, 768-dim)  — fallback if GEMINI_API_KEY set
 *
 * Both output 768 dimensions — matches existing vector(768) schema, no migration needed.
 *
 * Auth key changes (2025-2026 Gemini):
 *   - AQ. prefix keys use x-goog-api-key HEADER (not ?key= query param)
 *   - taskType removed; embed task intent in text prefix instead
 *   - Response: { embeddings: [{ values: number[] }] }
 */

// ── Jina AI ───────────────────────────────────────────────────────────────────

const JINA_EMBED_URL = "https://api.jina.ai/v1/embeddings";

const JINA_TASK: Record<string, string> = {
  RETRIEVAL_DOCUMENT:  "retrieval.passage", // Jina calls it passage, not document
  RETRIEVAL_QUERY:     "retrieval.query",
  SEMANTIC_SIMILARITY: "text-matching",
};

async function embedJina(text: string, taskType: string): Promise<number[]> {
  const key = process.env.JINA_API_KEY;
  if (!key) throw new Error("no JINA_API_KEY");

  const res = await fetch(JINA_EMBED_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Authorization": `Bearer ${key}`,
    },
    body: JSON.stringify({
      model: "jina-embeddings-v5-text-small",
      input: [text.slice(0, 8192)],
      task: JINA_TASK[taskType] ?? "retrieval.passage",
      normalized: true,
      dimensions: 768,
    }),
    signal: AbortSignal.timeout(15_000),
  });

  if (!res.ok) {
    const err = await res.text().catch(() => "");
    throw new Error(`Jina embed ${res.status}: ${err.slice(0, 200)}`);
  }

  const data = await res.json() as { data: Array<{ embedding: number[] }> };
  const vec = data.data?.[0]?.embedding;
  if (!vec?.length) throw new Error("Jina embed: empty response");
  return vec;
}

// ── Gemini (fallback) ─────────────────────────────────────────────────────────

const GEMINI_EMBED_URL =
  "https://generativelanguage.googleapis.com/v1beta/models/gemini-embedding-2:embedContent";

const GEMINI_TASK_PREFIXES: Record<string, string> = {
  RETRIEVAL_DOCUMENT: "Represent this legal document for retrieval: ",
  RETRIEVAL_QUERY:    "Represent this search query for finding relevant legal documents: ",
};

async function embedGemini(text: string, taskType: string): Promise<number[]> {
  const key = process.env.GEMINI_API_KEY;
  if (!key) throw new Error("no GEMINI_API_KEY");

  const prefix = GEMINI_TASK_PREFIXES[taskType] ?? "";
  const inputText = (prefix + text).slice(0, 8192);

  const res = await fetch(GEMINI_EMBED_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-goog-api-key": key,
    },
    body: JSON.stringify({
      content: { parts: [{ text: inputText }] },
      output_dimensionality: 768,
    }),
    signal: AbortSignal.timeout(15_000),
  });

  if (!res.ok) {
    const err = await res.text().catch(() => "");
    throw new Error(`Gemini embed ${res.status}: ${err.slice(0, 200)}`);
  }

  const data = await res.json() as { embeddings: Array<{ values: number[] }> };
  const vec = data.embeddings?.[0]?.values;
  if (!vec?.length) throw new Error("Gemini embed: empty response");
  return vec;
}

// ── Public API ────────────────────────────────────────────────────────────────

export async function embed(
  text: string,
  taskType: "RETRIEVAL_DOCUMENT" | "RETRIEVAL_QUERY" | "SEMANTIC_SIMILARITY" = "RETRIEVAL_DOCUMENT",
): Promise<number[] | null> {
  // Try Jina first — primary provider
  if (process.env.JINA_API_KEY) {
    try { return await embedJina(text, taskType); } catch (e) {
      console.warn("[embed] Jina failed:", e instanceof Error ? e.message : e);
    }
  }

  // Gemini fallback
  if (process.env.GEMINI_API_KEY) {
    try { return await embedGemini(text, taskType); } catch (e) {
      console.warn("[embed] Gemini failed:", e instanceof Error ? e.message : e);
    }
  }

  return null; // no provider available — RAG degrades gracefully
}

/**
 * Embed a batch of items sequentially with a courtesy delay.
 * Fails fast on repeated auth errors (dead key) to avoid wasting time.
 */
export async function embedBatch(
  items: { id: string; text: string }[],
  delayMs = 60,
): Promise<Map<string, number[]>> {
  const results = new Map<string, number[]>();
  let authFailStreak = 0;

  for (const item of items) {
    if (authFailStreak >= 2) {
      console.warn(`[embed] auth failure streak — skipping remaining ${items.length - results.size} items`);
      break;
    }

    try {
      const vec = await embed(item.text, "RETRIEVAL_DOCUMENT");
      if (vec) { results.set(item.id, vec); authFailStreak = 0; }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      console.warn(`[embed] failed for ${item.id}:`, msg);
      if (/40[13]/.test(msg)) authFailStreak++;
    }
    if (delayMs > 0) await new Promise((r) => setTimeout(r, delayMs));
  }
  return results;
}

export function vecToSql(vec: number[]): string {
  return `[${vec.join(",")}]`;
}
