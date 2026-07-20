/**
 * Semantic Cache HTTP routes.
 *
 * POST /api/semantic-cache/get    — check for cache hit; returns { hit, responseText?, similarity? }
 * POST /api/semantic-cache/set    — store a response (client fires-and-forgets)
 * GET  /api/semantic-cache/stats  — per-capability hit stats for this org (Phase 9 feed)
 *
 * Scope: only CACHEABLE_CAPABILITIES (draft, formatting, summary, legal_paragraph).
 * Chat, voice_to_doc, rewrite, OCR, detect_doc_type excluded — too personalized or unique.
 */

import { Hono } from "hono";
import { authMiddleware } from "../middleware/auth";
import { rateLimitMiddleware } from "../middleware/rateLimit";
import {
  cacheGet,
  cacheSet,
  getCacheStats,
  CACHEABLE_CAPABILITIES,
} from "../services/semanticCache";

export const semanticCacheRouter = new Hono();

// ── POST /api/semantic-cache/get ─────────────────────────────────────────────
semanticCacheRouter.post(
  "/get",
  authMiddleware,
  rateLimitMiddleware("semantic-cache"),
  async (c) => {
    const auth = c.get("auth");

    let body: { capability: string; promptText: string };
    try { body = await c.req.json(); }
    catch { return c.json({ hit: false }); }

    const { capability, promptText } = body ?? {};
    if (!capability || !promptText) return c.json({ hit: false });
    if (!CACHEABLE_CAPABILITIES.has(capability)) return c.json({ hit: false });

    // Hard cap: prompts longer than 16K chars skip semantic cache (embedding would truncate)
    if (promptText.length > 16_000) return c.json({ hit: false });

    try {
      const result = await cacheGet(auth.orgId, capability, promptText);
      return c.json(result);
    } catch (e) {
      console.error("[semantic-cache/get]", e);
      return c.json({ hit: false }); // always non-fatal — cache miss is fine
    }
  },
);

// ── POST /api/semantic-cache/set ─────────────────────────────────────────────
semanticCacheRouter.post("/set", authMiddleware, async (c) => {
  const auth = c.get("auth");

  let body: { capability: string; promptText: string; responseText: string; tokenCount?: number };
  try { body = await c.req.json(); }
  catch { return c.json({ ok: false }, 400); }

  const { capability, promptText, responseText, tokenCount } = body ?? {};
  if (!capability || !promptText || !responseText) return c.json({ ok: false }, 400);
  if (!CACHEABLE_CAPABILITIES.has(capability)) return c.json({ ok: false });

  // Return immediately — embedding + store runs in background
  cacheSet(auth.orgId, capability, promptText, responseText, tokenCount ?? 0)
    .catch((e) => console.error("[semantic-cache/set]", e));

  return c.json({ ok: true });
});

// ── GET /api/semantic-cache/stats ────────────────────────────────────────────
semanticCacheRouter.get("/stats", authMiddleware, async (c) => {
  const auth = c.get("auth");
  try {
    const stats = await getCacheStats(auth.orgId);
    return c.json({ stats });
  } catch (e) {
    console.error("[semantic-cache/stats]", e);
    return c.json({ stats: [] });
  }
});
