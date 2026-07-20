/**
 * Tiered OCR pipeline (Phase 2).
 *
 * POST /api/ocr/analyze
 *   - Client sends image (base64) + Tesseract result + confidence score (0-100).
 *   - Tier 0: typed + conf >= 80 → return Tesseract directly (free).
 *   - Tier 1: Claude Haiku 4.5 (quality_ocr). Confident result → return.
 *   - Tier 2: Claude Sonnet 5 (quality_ocr_escalated) with Haiku's partial as context hint.
 *
 * POST /api/ocr/batch
 *   - Up to 40 pages, processed using shared analyzeOnePage function.
 *   - Phase 4 will replace with Anthropic Batch API for async large jobs.
 */

import { Hono } from "hono";
import { authMiddleware } from "../middleware/auth";
import { rateLimitMiddleware } from "../middleware/rateLimit";
import { proxyAIRequest } from "../services/aiProxy";
import { preprocessForOcr } from "../services/imagePreprocess";
import { submitOcrBatch, getBatchStatus, getBatchResults } from "../services/anthropicBatch";
import { applyOcrCorrections, cleanTesseractHint } from "../services/ocrVocabCorrector";
import { OCR_SYSTEM_PROMPT } from "../constants/ocrPrompt";

/** Pages at or below this count go sync (sequential); above → Anthropic Batch API. */
const BATCH_ASYNC_THRESHOLD = 3;

export const ocrRouter = new Hono();

// OCR_SYSTEM_PROMPT imported from ../constants/ocrPrompt (shared with anthropicBatch.ts)

type OcrPageResult = {
  page_text: string;
  uncertain_spans: { text: string; reason: string; position_hint: string }[];
  confidence: number;
  page_type: "typed" | "handwritten" | "mixed";
};

type PageInput = {
  imageBase64: string;
  imageMimeType?: string;
  tesseractText?: string;
  tesseractConfidence?: number;
  pageType?: "typed" | "handwritten" | "mixed";
};

function parseOcrResponse(text: string): OcrPageResult | null {
  try {
    const clean = text.replace(/^```(?:json)?\s*/i, "").replace(/\s*```\s*$/, "").trim();
    const parsed = JSON.parse(clean) as OcrPageResult;
    if (typeof parsed.page_text !== "string") return null;
    return parsed;
  } catch {
    return null;
  }
}

// ── Shared analyze logic (called by both /analyze and /batch) ────
async function analyzeOnePage(
  orgId: string,
  userId: string,
  page: PageInput,
  pageIndex: number,
): Promise<Record<string, unknown>> {
  const tesseractConf = page.tesseractConfidence ?? 0;
  const pageType      = page.pageType ?? "mixed";

  // Tier 0: typed + high Tesseract confidence → free, instant (skip preprocessing)
  if (pageType === "typed" && tesseractConf >= 80 && page.tesseractText?.trim()) {
    return {
      page_text:       applyOcrCorrections(page.tesseractText),
      uncertain_spans: [],
      confidence:      tesseractConf,
      page_type:       "typed",
      tier_used:       "cheap_ocr",
      model_used:      "tesseract",
      page_index:      pageIndex,
    };
  }

  // Preprocess image before sending to any vision model
  const preprocessed = await preprocessForOcr(page.imageBase64, pageType);

  // Clean Tesseract hint: strip scanner artifacts before embedding as AI context.
  const cleanedHint = page.tesseractText ? cleanTesseractHint(page.tesseractText) : "";
  const contextHint = cleanedHint
    ? `Tesseract OCR produced this (confidence ${tesseractConf}%): ${cleanedHint.slice(0, 500)}\nCorrect and improve this transcription.`
    : "No prior OCR available. Transcribe from the image.";

  const baseReq = {
    capability: "ocr_text" as const,
    prompt: {
      system: OCR_SYSTEM_PROMPT,
      user: `Page ${pageIndex + 1} — page type detected as: ${pageType}.\n${contextHint}\nTranscribe accurately, marking any uncertain text with [UNCERTAIN: best-guess].`,
    },
    options: { temperature: 0.1, maxTokens: 4096, jsonMode: false },
    context: { language: "hi" as const, script: "unicode" as const },
    imageBase64: preprocessed.imageBase64,
    imageMimeType: preprocessed.imageMimeType,
  };

  // Tier 1: Claude Haiku (quality_ocr chain starts with Haiku)
  let haikuResult: OcrPageResult | null = null;
  try {
    const res = await proxyAIRequest(orgId, userId, { ...baseReq, tier: "quality_ocr" });
    haikuResult = parseOcrResponse(res.text);
  } catch (e) {
    console.warn("[ocr] Haiku failed:", e instanceof Error ? e.message : e);
  }

  if (haikuResult && haikuResult.confidence >= 60 && haikuResult.uncertain_spans.length <= 3) {
    return {
      ...haikuResult,
      tier_used:        "quality_ocr",
      model_used:       "claude-haiku-4-5-20251001",
      page_index:       pageIndex,
      preprocessed:     preprocessed.wasProcessed,
    };
  }

  // Tier 2: Claude Sonnet 5 — escalate directly, with Haiku partial as context hint
  const sonnetHint = haikuResult
    ? `\nPrevious model attempt (low confidence):\n${haikuResult.page_text.slice(0, 800)}`
    : "";

  try {
    const sonnetRes = await proxyAIRequest(orgId, userId, {
      ...baseReq,
      tier: "quality_ocr_escalated",
      prompt: { ...baseReq.prompt, user: baseReq.prompt.user + sonnetHint },
    });
    const sonnetResult = parseOcrResponse(sonnetRes.text);
    if (sonnetResult) {
      return {
        ...sonnetResult,
        tier_used:    "quality_ocr_escalated",
        model_used:   "claude-sonnet-5",
        page_index:   pageIndex,
        preprocessed: preprocessed.wasProcessed,
      };
    }
  } catch (e) {
    console.error("[ocr] Sonnet failed:", e instanceof Error ? e.message : e);
  }

  // All AI tiers failed — return best available
  if (haikuResult) {
    return {
      ...haikuResult,
      tier_used:  "quality_ocr_partial",
      model_used: "claude-haiku-4-5-20251001",
      page_index: pageIndex,
    };
  }

  return {
    page_text:       page.tesseractText ?? "",
    uncertain_spans: [{ text: "", reason: "All AI OCR tiers failed", position_hint: "entire page" }],
    confidence:      tesseractConf,
    page_type:       pageType,
    tier_used:       "cheap_ocr_fallback",
    model_used:      "tesseract",
    page_index:      pageIndex,
  };
}

// ── POST /api/ocr/analyze ─────────────────────────────────────────
ocrRouter.post("/analyze", authMiddleware, rateLimitMiddleware("ocr-analyze"), async (c) => {
  const { orgId, userId } = c.get("auth");

  let body: PageInput & { pageIndex?: number };
  try { body = await c.req.json(); }
  catch { return c.json({ error: "Invalid JSON body" }, 400); }

  if (!body.imageBase64) return c.json({ error: "imageBase64 required" }, 400);
  if (body.imageBase64.length > 13_631_488) {
    return c.json({ error: "Image too large. Max 10 MB per page." }, 413);
  }

  const result = await analyzeOnePage(orgId, userId, body, body.pageIndex ?? 0);
  return c.json(result);
});

// ── POST /api/ocr/batch ───────────────────────────────────────────
// ≤ BATCH_ASYNC_THRESHOLD pages → sync sequential (fast).
// >  BATCH_ASYNC_THRESHOLD pages → Anthropic Message Batches API (async, 50% cheaper).
ocrRouter.post("/batch", authMiddleware, rateLimitMiddleware("ocr-analyze"), async (c) => {
  const { orgId, userId } = c.get("auth");

  let body: { pages: PageInput[] };
  try { body = await c.req.json(); }
  catch { return c.json({ error: "Invalid JSON body" }, 400); }

  if (!body.pages?.length) return c.json({ error: "pages array required" }, 400);
  if (body.pages.length > 40) return c.json({ error: "Max 40 pages per batch" }, 413);

  // Validate all images before starting
  for (let i = 0; i < body.pages.length; i++) {
    if ((body.pages[i]?.imageBase64.length ?? 0) > 13_631_488)
      return c.json({ error: `Page ${i + 1}: image too large (max 10 MB)` }, 413);
  }

  // ── Async path (Anthropic Batch API) ─────────────────────────────
  if (body.pages.length > BATCH_ASYNC_THRESHOLD && process.env.ANTHROPIC_API_KEY) {
    try {
      const batchId = await submitOcrBatch(body.pages, orgId);
      return c.json({ mode: "async", batchId, pageCount: body.pages.length });
    } catch (e) {
      console.warn("[ocr/batch] Anthropic batch submit failed, falling back to sync:", e instanceof Error ? e.message : e);
      // Fall through to sync path on submit failure
    }
  }

  // ── Sync path (sequential, ≤ threshold or Anthropic unavailable) ─
  const results: Record<string, unknown>[] = [];
  for (let i = 0; i < body.pages.length; i++) {
    const page = body.pages[i]!;
    try {
      results.push(await analyzeOnePage(orgId, userId, page, i));
    } catch (e) {
      results.push({ error: `Page ${i + 1}: ${e instanceof Error ? e.message : String(e)}`, page_index: i });
    }
  }
  return c.json({ mode: "sync", pages: results, total: body.pages.length });
});

// ── GET /api/ocr/batch-status/:batchId ───────────────────────────
ocrRouter.get("/batch-status/:batchId", authMiddleware, rateLimitMiddleware("ocr-batch-status"), async (c) => {
  const { orgId } = c.get("auth");
  const batchId = c.req.param("batchId") ?? "";
  if (!batchId) return c.json({ error: "batchId required" }, 400);
  try {
    const status = await getBatchStatus(batchId, orgId);
    return c.json({
      batchId:       status.id,
      status:        status.processing_status,
      requestCounts: status.request_counts,
      createdAt:     status.created_at,
      expiresAt:     status.expires_at,
    });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    const code = msg.includes("access denied") ? 403 : 502;
    return c.json({ error: msg }, code);
  }
});

// ── GET /api/ocr/batch-results/:batchId ──────────────────────────
ocrRouter.get("/batch-results/:batchId", authMiddleware, rateLimitMiddleware("ocr-batch-status"), async (c) => {
  const { orgId } = c.get("auth");
  const batchId = c.req.param("batchId") ?? "";
  if (!batchId) return c.json({ error: "batchId required" }, 400);
  try {
    // Guard: only return results when the batch is actually done
    const status = await getBatchStatus(batchId, orgId);
    if (status.processing_status !== "ended") {
      return c.json({
        error:  "Batch still processing",
        status: status.processing_status,
        requestCounts: status.request_counts,
      }, 409);
    }
    const pages = await getBatchResults(batchId, orgId);
    return c.json({ mode: "async", pages, total: pages.length });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    const code = msg.includes("access denied") ? 403 : 502;
    return c.json({ error: msg }, code);
  }
});

// ── POST /api/ocr/batch-retry ─────────────────────────────────────
// Client re-sends only failed/low-confidence pages from a completed batch.
// Each page goes through sequential Haiku → Sonnet escalation (same as /analyze).
// This avoids storing large images in the DB between batch submit and retry.
ocrRouter.post("/batch-retry", authMiddleware, rateLimitMiddleware("ocr-batch-status"), async (c) => {
  const { orgId, userId } = c.get("auth");

  let body: { pages: (PageInput & { originalPageIndex: number })[] };
  try { body = await c.req.json(); }
  catch { return c.json({ error: "Invalid JSON body" }, 400); }

  if (!body.pages?.length) return c.json({ error: "pages array required" }, 400);
  if (body.pages.length > 40) return c.json({ error: "Max 40 pages per retry" }, 413);

  for (let i = 0; i < body.pages.length; i++) {
    if ((body.pages[i]?.imageBase64?.length ?? 0) > 13_631_488)
      return c.json({ error: `Page ${i + 1}: image too large (max 10 MB)` }, 413);
  }

  const results: Record<string, unknown>[] = [];
  for (const page of body.pages) {
    const idx = page.originalPageIndex ?? results.length;
    try {
      const result = await analyzeOnePage(orgId, userId, page, idx);
      results.push(result);
    } catch (e) {
      results.push({
        error: `Page ${idx + 1}: ${e instanceof Error ? e.message : String(e)}`,
        page_index: idx,
      });
    }
  }

  return c.json({ mode: "retry", pages: results, total: results.length });
});
