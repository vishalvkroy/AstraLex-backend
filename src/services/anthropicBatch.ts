/**
 * Anthropic Message Batches API wrapper for bulk OCR.
 *
 * - Submits up to 40 pages in a single batch call (50% cost vs individual calls).
 * - Returns immediately with a batchId; caller polls /batch-status/:id.
 * - Results fetched via /batch-results/:id once processing_status === "ended".
 *
 * Auth: batchRegistry maps batchId → orgId so cross-org access is blocked.
 * Persistence: in-memory with 25h TTL (acceptable for Phase 4b; move to DB if needed).
 */

import { preprocessForOcr } from "./imagePreprocess";
import { pgSql as sql } from "../db/client";
import { db } from "../db/client";
import { usageEvents } from "../db/schema";
import { OCR_SYSTEM_PROMPT } from "../constants/ocrPrompt";

const ANTHROPIC_BASE    = "https://api.anthropic.com/v1";
const BATCH_BETA        = "message-batches-2024-09-24";
const PROMPT_CACHE_BETA = "prompt-caching-2024-07-31";
const OCR_MODEL         = "claude-haiku-4-5-20251001";

// ── DB-backed batch registry (replaces in-memory Map) ────────────
// Table created on first use; survives server restarts.
let _tableReady = false;
async function ensureTable() {
  if (_tableReady) return;
  await sql`
    CREATE TABLE IF NOT EXISTS ocr_batch_jobs (
      id          TEXT PRIMARY KEY,
      org_id      TEXT NOT NULL,
      page_count  INT  NOT NULL,
      status      TEXT NOT NULL DEFAULT 'submitted',
      submitted_at BIGINT NOT NULL,
      expires_at  BIGINT
    )`;
  await sql`CREATE INDEX IF NOT EXISTS ocr_batch_jobs_org_idx ON ocr_batch_jobs (org_id)`;
  _tableReady = true;
}

async function registrySet(batchId: string, orgId: string, pageCount: number, expiresAt?: number) {
  await ensureTable();
  await sql`
    INSERT INTO ocr_batch_jobs (id, org_id, page_count, submitted_at, expires_at)
    VALUES (${batchId}, ${orgId}, ${pageCount}, ${Date.now()}, ${expiresAt ?? null})
    ON CONFLICT (id) DO NOTHING`;
}

async function registryGet(batchId: string): Promise<{ orgId: string; pageCount: number } | null> {
  await ensureTable();
  const rows = (await sql`
    SELECT org_id, page_count FROM ocr_batch_jobs WHERE id = ${batchId} LIMIT 1`
  ) as Array<{ org_id: string; page_count: number }>;
  const row = rows[0];
  return row ? { orgId: row.org_id, pageCount: row.page_count } : null;
}

async function registryDelete(batchId: string) {
  await sql`DELETE FROM ocr_batch_jobs WHERE id = ${batchId}`;
}

function apiKey(): string {
  const k = process.env.ANTHROPIC_API_KEY ?? "";
  if (!k) throw new Error("ANTHROPIC_API_KEY not set");
  return k;
}

// Estimated Haiku batch cost: ~1200 input + 600 output tokens per page (50% batch discount)
// Haiku: $0.80/$4.00 per 1M → batch: $0.40/$2.00
const AVG_INPUT_TOKENS  = 1200;
const AVG_OUTPUT_TOKENS = 600;
const HAIKU_INPUT_COST_PER_1M  = 0.40;  // batch rate
const HAIKU_OUTPUT_COST_PER_1M = 2.00;

function estimateBatchCost(pageCount: number): number {
  const inputCost  = (AVG_INPUT_TOKENS  / 1_000_000) * HAIKU_INPUT_COST_PER_1M  * pageCount;
  const outputCost = (AVG_OUTPUT_TOKENS / 1_000_000) * HAIKU_OUTPUT_COST_PER_1M * pageCount;
  return Math.round((inputCost + outputCost) * 1_000_000); // micro-USD
}

function anthropicHeaders(): Record<string, string> {
  return {
    "x-api-key":        apiKey(),
    "anthropic-version": "2023-06-01",
    "anthropic-beta":   `${BATCH_BETA},${PROMPT_CACHE_BETA}`,
    "Content-Type":     "application/json",
  };
}

// ── Types ─────────────────────────────────────────────────────────

export type PageInput = {
  imageBase64:          string;
  imageMimeType?:       string;
  pageType?:            "typed" | "handwritten" | "mixed";
  tesseractText?:       string;
  tesseractConfidence?: number;
};

export type OcrPageResult = {
  page_text:       string;
  uncertain_spans: { text: string; reason: string; position_hint: string }[];
  confidence:      number;
  page_type:       "typed" | "handwritten" | "mixed";
};

export type BatchStatusResponse = {
  id:                string;
  processing_status: "in_progress" | "ended" | "errored" | "canceling" | "canceled";
  request_counts:    { processing: number; succeeded: number; errored: number; canceled: number; expired: number };
  created_at:        string;
  expires_at:        string;
};

// OCR_SYSTEM_PROMPT imported from ../constants/ocrPrompt (shared with routes/ocr.ts)

export function parseOcrResponse(text: string): OcrPageResult | null {
  try {
    const clean = text.replace(/^```(?:json)?\s*/i, "").replace(/\s*```\s*$/, "").trim();
    const parsed = JSON.parse(clean) as OcrPageResult;
    if (typeof parsed.page_text !== "string") return null;
    return parsed;
  } catch {
    return null;
  }
}

// ── Submit batch ──────────────────────────────────────────────────

export async function submitOcrBatch(pages: PageInput[], orgId: string): Promise<string> {
  // Preprocess all images in parallel before building requests
  const preprocessed = await Promise.all(
    pages.map((p) => preprocessForOcr(p.imageBase64, p.pageType ?? "mixed")),
  );

  const requests = pages.map((page, i) => {
    const pp   = preprocessed[i]!;
    const conf = page.tesseractConfidence ?? 0;
    const contextHint = page.tesseractText?.trim()
      ? `Tesseract OCR produced this (confidence ${conf}%): ${page.tesseractText.slice(0, 500)}\nCorrect and improve this transcription.`
      : "No prior OCR available. Transcribe from the image.";

    return {
      custom_id: `page-${i}`,
      params: {
        model:       OCR_MODEL,
        max_tokens:  4096,
        temperature: 0.1,
        system: [{ type: "text", text: OCR_SYSTEM_PROMPT, cache_control: { type: "ephemeral" } }],
        messages: [{
          role: "user",
          content: [
            {
              type:   "image",
              source: { type: "base64", media_type: pp.imageMimeType, data: pp.imageBase64 },
            },
            {
              type: "text",
              text: `Page ${i + 1} — page type: ${page.pageType ?? "mixed"}.\n${contextHint}\nTranscribe accurately, marking uncertain text with [UNCERTAIN: best-guess].`,
            },
          ],
        }],
      },
    };
  });

  const res = await fetch(`${ANTHROPIC_BASE}/messages/batches`, {
    method:  "POST",
    headers: anthropicHeaders(),
    body:    JSON.stringify({ requests }),
  });

  if (!res.ok) {
    const err = await res.text().catch(() => "");
    throw new Error(`Anthropic batch submit ${res.status}: ${err.slice(0, 200)}`);
  }

  const j = await res.json() as { id: string; expires_at?: string };
  const expiresAt = j.expires_at ? new Date(j.expires_at).getTime() : undefined;
  await registrySet(j.id, orgId, pages.length, expiresAt);

  // Log estimated usage to usageEvents (fire-and-forget)
  db.insert(usageEvents).values({
    orgId,
    tier:         "quality_ocr",
    provider:     "anthropic",
    model:        OCR_MODEL,
    capability:   "ocr_batch_estimate",
    inputTokens:  AVG_INPUT_TOKENS  * pages.length,
    outputTokens: AVG_OUTPUT_TOKENS * pages.length,
    costUsdMicro: estimateBatchCost(pages.length),
  }).catch((e: unknown) => console.warn("[ocr/batch] usage log failed:", e));

  return j.id;
}

// ── Poll status ───────────────────────────────────────────────────

export async function getBatchStatus(batchId: string, orgId: string): Promise<BatchStatusResponse> {
  const meta = await registryGet(batchId);
  if (!meta || meta.orgId !== orgId) throw new Error("Batch not found or access denied");

  const res = await fetch(`${ANTHROPIC_BASE}/messages/batches/${batchId}`, {
    headers: {
      "x-api-key":         apiKey(),
      "anthropic-version": "2023-06-01",
      "anthropic-beta":    BATCH_BETA,
    },
  });
  if (!res.ok) throw new Error(`Batch status ${res.status}`);
  return res.json() as Promise<BatchStatusResponse>;
}

// ── Fetch results (only when processing_status === "ended") ───────

export async function getBatchResults(
  batchId: string,
  orgId:   string,
): Promise<Record<string, unknown>[]> {
  const meta = await registryGet(batchId);
  if (!meta || meta.orgId !== orgId) throw new Error("Batch not found or access denied");

  const res = await fetch(`${ANTHROPIC_BASE}/messages/batches/${batchId}/results`, {
    headers: {
      "x-api-key":         apiKey(),
      "anthropic-version": "2023-06-01",
      "anthropic-beta":    BATCH_BETA,
    },
  });
  if (!res.ok) throw new Error(`Batch results ${res.status}`);

  const ndjson = await res.text();
  const results: Record<string, unknown>[] = new Array(meta.pageCount).fill(null);

  for (const line of ndjson.trim().split("\n").filter(Boolean)) {
    const row = JSON.parse(line) as {
      custom_id: string;
      result: {
        type:     "succeeded" | "errored" | "expired" | "canceled";
        message?: { content: { type: string; text: string }[] };
        error?:   { type: string; message: string };
      };
    };

    const pageIndex = parseInt(row.custom_id.replace("page-", ""), 10);
    if (isNaN(pageIndex)) continue;

    if (row.result.type === "succeeded" && row.result.message) {
      const text = row.result.message.content
        .filter((b) => b.type === "text")
        .map((b) => b.text)
        .join("");
      const parsed = parseOcrResponse(text);
      results[pageIndex] = parsed
        ? { ...parsed, tier_used: "anthropic_batch", model_used: OCR_MODEL, page_index: pageIndex, preprocessed: true }
        : { page_text: text, uncertain_spans: [], confidence: 50, page_type: "mixed", tier_used: "anthropic_batch_unparsed", model_used: OCR_MODEL, page_index: pageIndex };
    } else {
      results[pageIndex] = {
        page_text:       "",
        uncertain_spans: [{ text: "", reason: row.result.error?.message ?? row.result.type, position_hint: "entire page" }],
        confidence:      0,
        page_type:       "mixed",
        tier_used:       `anthropic_batch_${row.result.type}`,
        model_used:      OCR_MODEL,
        page_index:      pageIndex,
        error:           row.result.error?.message ?? row.result.type,
      };
    }
  }

  // Clean up DB registry — results fetched, no further use
  await registryDelete(batchId);
  return results.filter((r) => r !== null);
}
