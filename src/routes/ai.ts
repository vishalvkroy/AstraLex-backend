/**
 * AI proxy route — the key security boundary.
 * Client sends the prompt; server holds the API keys; response goes back to client.
 *
 * POST /api/ai/route
 */

import { Hono } from "hono";
import { db } from "../db/client";
import { subscriptions, planLimits, aiUsageDaily } from "../db/schema";
import { and, eq, sql } from "drizzle-orm";
import { authMiddleware } from "../middleware/auth";
import { rateLimitMiddleware } from "../middleware/rateLimit";
import { proxyAIRequest, proxyTranscribe } from "../services/aiProxy";
import { retrieveContext, formatRetrievedContext, ensureRagSchema } from "../services/rag";

export const aiRouter = new Hono();

// ── Whisper transcription ────────────────────────────────────────
// Security layers: auth → rate-limit (12/min) → subscription check → size gate → Groq → usage log
aiRouter.post("/transcribe", authMiddleware, rateLimitMiddleware("transcribe"), async (c) => {
  // At least one STT key must exist — proxyTranscribe will throw if both are missing
  if (!process.env.GROQ_API_KEY && !process.env.GEMINI_API_KEY) {
    return c.json({ error: "No STT provider configured. Set GROQ_API_KEY or GEMINI_API_KEY." }, 503);
  }

  const auth = c.get("auth");
  const { orgId, userId } = auth;

  // ── 1. Subscription check (voice/OCR is a paid feature) ────────
  const [sub] = await db
    .select({ plan: subscriptions.plan, status: subscriptions.status, currentPeriodEnd: subscriptions.currentPeriodEnd })
    .from(subscriptions)
    .where(eq(subscriptions.orgId, orgId))
    .limit(1);

  if (!sub || sub.status !== "active" || new Date(sub.currentPeriodEnd) < new Date()) {
    return c.json({ error: "Voice input requires an active subscription. Please renew your plan." }, 402);
  }

  const [limits] = await db
    .select({ hasVoiceOcr: planLimits.hasVoiceOcr, aiRequestsDay: planLimits.aiRequestsDay })
    .from(planLimits)
    .where(eq(planLimits.plan, sub.plan))
    .limit(1);

  if (!limits?.hasVoiceOcr) {
    return c.json({ error: "Voice input is not included in your current plan. Upgrade to Standard or Premium." }, 403);
  }

  // ── 2. Parse body ───────────────────────────────────────────────
  let body: { audioBase64: string; mimeType?: string; language?: string };
  try { body = await c.req.json(); } catch { return c.json({ error: "Invalid JSON body" }, 400); }
  if (!body.audioBase64) return c.json({ error: "audioBase64 required" }, 400);

  // ── 3. Size gate — max 20 MB decoded audio (~15 min at 128kbps) ─
  const MAX_AUDIO_BYTES = 20 * 1024 * 1024;
  const buf = Buffer.from(body.audioBase64, "base64");
  if (!buf.length) return c.json({ error: "Audio data is empty" }, 400);
  if (buf.length > MAX_AUDIO_BYTES) {
    return c.json({ error: `Audio too large (${(buf.length / 1_048_576).toFixed(1)} MB). Max 20 MB per segment. Split into shorter recordings.` }, 413);
  }

  // ── 4. STT-only daily quota (separate from text AI quota) ────────
  // Groq Whisper and text LLMs have independent rate limits on Groq's side.
  // We mirror that: STT calls don't eat text token budget, and vice versa.
  // STT limit scales with plan: standard=60, premium=200, else 30.
  const STT_LIMITS: Record<string, number> = { standard: 60, premium: 200, lifetime: 200 };
  const sttDailyLimit = STT_LIMITS[sub.plan] ?? 30;
  const today = new Date().toISOString().slice(0, 10);
  const [sttUsageRow] = await db
    .select({ total: sql<number>`COALESCE(SUM(request_count), 0)` })
    .from(aiUsageDaily)
    .where(and(eq(aiUsageDaily.orgId, orgId), eq(aiUsageDaily.date, today), eq(aiUsageDaily.capability, "transcribe")));
  const sttUsedToday = Number(sttUsageRow?.total ?? 0);
  if (sttUsedToday >= sttDailyLimit) {
    return c.json({ error: `Audio transcription limit (${sttDailyLimit} segments/day) reached. Resets at midnight. App will use browser speech recognition as fallback.`, upgrade: true }, 429);
  }

  // ── 5. Call STT — Groq Whisper → Gemini audio fallback ─────────
  let sttResult: { transcript: string; engine: string };
  try {
    sttResult = await proxyTranscribe(orgId, auth.userId, body.audioBase64, body.mimeType ?? "audio/webm", body.language ?? "");
  } catch (e) {
    const msg = e instanceof Error ? e.message : "STT failed";
    console.error("[transcribe] all STT engines failed:", msg);
    return c.json({ error: "Transcription failed. Groq Whisper and Gemini both unavailable. Check API keys." }, 502);
  }

  // ── 6. Log usage (non-blocking) ────────────────────────────────
  const approxSeconds = Math.max(1, buf.length / 16_000);
  const costUsdMicro  = sttResult.engine === "groq_whisper" ? Math.round(approxSeconds * 11) : 0;
  db.insert(aiUsageDaily)
    .values({ orgId, userId, capability: "transcribe", requestCount: 1, tokensUsed: 0, costUsdMicro })
    .onConflictDoUpdate({
      target: [aiUsageDaily.orgId, aiUsageDaily.userId, aiUsageDaily.date, aiUsageDaily.capability],
      set: {
        requestCount: sql`${aiUsageDaily.requestCount} + 1`,
        costUsdMicro: sql`${aiUsageDaily.costUsdMicro} + ${costUsdMicro}`,
      },
    })
    .catch(() => {});

  return c.json({ transcript: sttResult.transcript, engine: sttResult.engine, audioBytesProcessed: buf.length });
});

aiRouter.post("/route", authMiddleware, rateLimitMiddleware("ai-route"), async (c) => {
  const auth = c.get("auth");
  const orgId = auth.orgId;

  // ── 1. Check subscription is active ────────────────────────────
  const [sub] = await db
    .select({ plan: subscriptions.plan, status: subscriptions.status, currentPeriodEnd: subscriptions.currentPeriodEnd })
    .from(subscriptions)
    .where(eq(subscriptions.orgId, orgId))
    .limit(1);

  if (!sub || sub.status !== "active" || new Date(sub.currentPeriodEnd) < new Date()) {
    return c.json({ error: "Subscription expired or inactive. Please renew your plan." }, 402);
  }

  // ── 2. Check daily request quota ────────────────────────────────
  const [limits] = await db
    .select({ aiRequestsDay: planLimits.aiRequestsDay })
    .from(planLimits)
    .where(eq(planLimits.plan, sub.plan))
    .limit(1);

  // Count only text AI calls — transcription has its own separate STT counter
  const today = new Date().toISOString().slice(0, 10);
  const [usageRow] = await db
    .select({ total: sql<number>`COALESCE(SUM(request_count), 0)` })
    .from(aiUsageDaily)
    .where(and(
      eq(aiUsageDaily.orgId, orgId),
      eq(aiUsageDaily.date, today),
      sql`${aiUsageDaily.capability} != 'transcribe'`,
    ));

  const usedToday = Number(usageRow?.total ?? 0);
  const dailyLimit = limits?.aiRequestsDay ?? 10;

  if (usedToday >= dailyLimit) {
    return c.json({
      error: `Daily AI document limit (${dailyLimit}/day) reached. Resets at midnight. Upgrade for more.`,
      upgrade: true,
    }, 429);
  }

  // ── 3. Parse and validate request ───────────────────────────────
  let body: {
    capability: string;
    prompt: { system: string; user: string; examples?: unknown[] };
    options: { temperature: number; maxTokens: number; jsonMode?: boolean };
    context: { language: string; script: string; courtType?: string };
    imageBase64?: string;
    imageMimeType?: string;
  };

  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: "Invalid JSON body" }, 400);
  }

  // Validate capability
  const validCapabilities = ["draft","rewrite","field_extraction","ocr_text","ocr_cleanup","summary","chat","formatting","legal_paragraph","voice_to_doc","detect_doc_type"];
  if (!validCapabilities.includes(body.capability)) {
    return c.json({ error: "Invalid capability" }, 400);
  }

  // Validate image size (max 10MB base64)
  if (body.imageBase64 && body.imageBase64.length > 13_631_488) {
    return c.json({ error: "Image too large (max 10 MB)" }, 413);
  }

  // ── 4. RAG retrieval — inject relevant legal context for drafting capabilities ─
  // Non-blocking: if retrieval fails, request proceeds without context.
  // Injected into user message (not system) so cached system prompt stays intact.
  const RAG_CAPABILITIES = new Set(["draft", "voice_to_doc", "rewrite", "legal_paragraph"]);
  let ragContext = "";
  if (RAG_CAPABILITIES.has(body.capability)) {
    try {
      await ensureRagSchema();
      const chunks = await retrieveContext(
        body.prompt.user,
        orgId,
        undefined, // courtType ("criminal"/"civil") != rag doc_type keys — let semantic search handle it
        4,
      );
      ragContext = formatRetrievedContext(chunks);
    } catch {
      // RAG is enhancement only; swallow errors silently
    }
  }

  const userPromptWithContext = ragContext
    ? `${ragContext}${body.prompt.user}`
    : body.prompt.user;

  // ── 5. Proxy to AI provider ─────────────────────────────────────
  try {
    const result = await proxyAIRequest(orgId, auth.userId, {
      capability: body.capability as never,
      prompt: { system: body.prompt.system, user: userPromptWithContext, examples: body.prompt.examples as never },
      options: { temperature: body.options.temperature, maxTokens: body.options.maxTokens, jsonMode: body.options.jsonMode },
      context: { language: body.context.language as "hi" | "en", script: body.context.script as "unicode" | "krutidev", courtType: body.context.courtType },
      imageBase64: body.imageBase64,
      imageMimeType: body.imageMimeType,
    });

    // ── 5. Record usage (non-blocking) ──────────────────────────────
    db.insert(aiUsageDaily)
      .values({
        orgId,
        userId: auth.userId,
        capability: body.capability,
        requestCount: 1,
        tokensUsed: result.usage.promptTokens + result.usage.completionTokens,
        costUsdMicro: result.costUsdMicro,
      })
      .onConflictDoUpdate({
        target: [aiUsageDaily.orgId, aiUsageDaily.userId, aiUsageDaily.date, aiUsageDaily.capability],
        set: {
          requestCount: sql`${aiUsageDaily.requestCount} + 1`,
          tokensUsed: sql`${aiUsageDaily.tokensUsed} + ${result.usage.promptTokens + result.usage.completionTokens}`,
          costUsdMicro: sql`${aiUsageDaily.costUsdMicro} + ${result.costUsdMicro}`,
        },
      })
      .catch(() => {});

    return c.json({
      text: result.text,
      usage: result.usage,
      provider: result.provider,
      latencyMs: result.latencyMs,
      requestsLeft: Math.max(0, dailyLimit - usedToday - 1),
      requestsLimit: dailyLimit,
    });
  } catch (e) {
    const msg = e instanceof Error ? e.message : "AI request failed";
    console.error("[ai/route] error:", msg);
    // Sanitize — don't expose API internals
    if (msg.includes("No") && msg.includes("key")) {
      return c.json({ error: "AI service temporarily unavailable. Contact support." }, 503);
    }
    return c.json({ error: "AI request failed. Please try again." }, 502);
  }
});
