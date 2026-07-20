/**
 * RAG HTTP routes — thin wrappers around src/services/rag.ts.
 *
 * POST /api/rag/seed    — embed + upsert all platform chunks (admin, protected by ADMIN_SECRET header)
 * POST /api/rag/store   — store a user-generated document
 * POST /api/rag/search  — semantic search across platform + org documents
 */

import { Hono } from "hono";
import { authMiddleware } from "../middleware/auth";
import { seedPlatformChunks, storeDocument, searchDocuments, ensureRagSchema } from "../services/rag";

export const ragRouter = new Hono();

// ── POST /api/rag/seed — one-time + re-runnable seeding of platform chunks ──
// Protected by ADMIN_SECRET env var (not user auth — this is a dev/ops endpoint)
ragRouter.post("/seed", async (c) => {
  const secret = c.req.header("X-Admin-Secret");
  if (!process.env.ADMIN_SECRET || secret !== process.env.ADMIN_SECRET) {
    return c.json({ error: "Unauthorized" }, 401);
  }

  try {
    const stats = await seedPlatformChunks();
    return c.json({ ok: true, stats });
  } catch (e) {
    console.error("[rag/seed] error:", e);
    return c.json({ error: String(e) }, 500);
  }
});

// ── POST /api/rag/store — embed + store a user document ─────────────────────
ragRouter.post("/store", authMiddleware, async (c) => {
  try {
    await ensureRagSchema();
    const auth = c.get("auth");

    let body: { id: string; docType: string; content: string; language?: string };
    try { body = await c.req.json(); }
    catch { return c.json({ error: "Invalid JSON body" }, 400); }

    if (!body.id || !body.content) return c.json({ error: "id and content required" }, 400);

    const result = await storeDocument(
      body.id,
      auth.orgId,
      body.docType ?? "unknown",
      body.content,
      body.language ?? "hi",
    );

    return c.json(result);
  } catch (e) {
    console.error("[rag/store] error:", e);
    return c.json({ error: String(e) }, 500);
  }
});

// ── POST /api/rag/search — semantic search ───────────────────────────────────
ragRouter.post("/search", authMiddleware, async (c) => {
  try {
    await ensureRagSchema();
    const auth = c.get("auth");

    let body: { query: string; docType?: string; limit?: number };
    try { body = await c.req.json(); }
    catch { return c.json({ error: "Invalid JSON body" }, 400); }

    if (!body.query) return c.json({ results: [] });

    const results = await searchDocuments(
      body.query,
      auth.orgId,
      body.docType,
      Math.min(body.limit ?? 3, 8),
    );

    return c.json({ results });
  } catch (e) {
    console.error("[rag/search] error:", e);
    return c.json({ results: [] }); // non-fatal — RAG is enhancement only
  }
});
