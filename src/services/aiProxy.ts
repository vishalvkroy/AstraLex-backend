/**
 * AI proxy — all AI calls route through here.
 * Tiers: fast_llm (Groq→Gemini→OpenRouter), quality_ocr (Haiku→Sonnet), quality_draft (Sonnet), stt (Groq Whisper→Gemini)
 * Every call logs to usage_events for cost tracking (Phase 1).
 * Claude calls use prompt caching (cache_control) on static system blocks (Phase 3).
 */

import { db } from "../db/client";
import { apiKeyVault, usageEvents } from "../db/schema";
import { and, eq } from "drizzle-orm";
import { decryptKey } from "./keyVault";

// ── Types ────────────────────────────────────────────────────────

export type AITier = "fast_llm" | "quality_ocr" | "quality_ocr_escalated" | "quality_draft" | "stt" | "embeddings";

type AICapability =
  | "draft" | "rewrite" | "field_extraction" | "ocr_text"
  | "ocr_cleanup" | "summary" | "chat" | "formatting" | "legal_paragraph"
  | "voice_to_doc" | "detect_doc_type";

type AIProvider = "groq" | "gemini" | "openrouter" | "anthropic";

type ProxyRequest = {
  capability: AICapability;
  prompt: { system: string; user: string; examples?: { user: string; assistant: string }[] };
  options: { temperature: number; maxTokens: number; jsonMode?: boolean };
  context: { language: "hi" | "en"; script: "unicode" | "krutidev"; courtType?: string };
  imageBase64?: string;
  imageMimeType?: string;
  tier?: AITier; // caller can request a specific tier; defaults to fast_llm
};

export type ProxyResponse = {
  text: string;
  usage: { promptTokens: number; completionTokens: number; cachedTokens: number };
  provider: AIProvider;
  modelId: string;
  latencyMs: number;
  costUsdMicro: number;
  cacheHit: boolean;
};

type ChainEntry = { provider: AIProvider; model: string };
type CallResult = { text: string; promptTokens: number; completionTokens: number; cachedTokens: number };

// ── Cost table (USD micros per 1K tokens) ────────────────────────
// Groq/Gemini/OpenRouter free-tier → $0 on platform keys
// Claude Haiku 4.5: $0.80/M input, $4/M output, $0.08/M cached input
// Claude Sonnet 5:  $3/M input,    $15/M output, $0.30/M cached input
const COST_PER_1K: Record<string, { in: number; out: number; cached: number }> = {
  "claude-haiku-4-5-20251001": { in: 0.8,  out: 4.0,  cached: 0.08  },
  "claude-sonnet-5":           { in: 3.0,  out: 15.0, cached: 0.30  },
};

function estimateCost(model: string, input: number, output: number, cached: number): number {
  const c = COST_PER_1K[model];
  if (!c) return 0; // free-tier providers
  return Math.round(
    ((input - cached) / 1000) * c.in * 1000 +
    (cached          / 1000) * c.cached * 1000 +
    (output          / 1000) * c.out * 1000
  );
}

// ── Capability → chain mapping ───────────────────────────────────

const FAST_LLM_CHAINS: Record<AICapability, ChainEntry[]> = {
  voice_to_doc: [
    { provider: "groq",       model: "llama-3.3-70b-versatile" },
    { provider: "gemini",     model: "gemini-2.0-flash" },
    { provider: "openrouter", model: "meta-llama/llama-3.3-70b-instruct:free" },
    { provider: "openrouter", model: "deepseek/deepseek-r1:free" },
  ],
  draft: [
    { provider: "groq",       model: "llama-3.3-70b-versatile" },
    { provider: "gemini",     model: "gemini-2.0-flash" },
    { provider: "openrouter", model: "meta-llama/llama-3.3-70b-instruct:free" },
  ],
  field_extraction: [
    { provider: "groq",       model: "llama-3.3-70b-versatile" },
    { provider: "gemini",     model: "gemini-2.0-flash" },
    { provider: "openrouter", model: "meta-llama/llama-3.3-70b-instruct:free" },
  ],
  detect_doc_type: [
    { provider: "groq",       model: "llama-3.1-8b-instant" },
    { provider: "groq",       model: "llama-3.3-70b-versatile" },
    { provider: "gemini",     model: "gemini-2.0-flash-lite" },
    { provider: "openrouter", model: "meta-llama/llama-3.1-8b-instruct:free" },
  ],
  rewrite: [
    { provider: "groq",       model: "llama-3.3-70b-versatile" },
    { provider: "gemini",     model: "gemini-2.0-flash" },
    { provider: "openrouter", model: "meta-llama/llama-3.3-70b-instruct:free" },
  ],
  legal_paragraph: [
    { provider: "groq",       model: "llama-3.3-70b-versatile" },
    { provider: "gemini",     model: "gemini-2.0-flash" },
    { provider: "openrouter", model: "meta-llama/llama-3.3-70b-instruct:free" },
  ],
  chat: [
    { provider: "groq",       model: "llama-3.3-70b-versatile" },
    { provider: "gemini",     model: "gemini-2.0-flash" },
    { provider: "openrouter", model: "meta-llama/llama-3.3-70b-instruct:free" },
  ],
  summary: [
    { provider: "groq",       model: "llama-3.1-8b-instant" },
    { provider: "gemini",     model: "gemini-2.0-flash-lite" },
    { provider: "openrouter", model: "meta-llama/llama-3.1-8b-instruct:free" },
  ],
  ocr_cleanup: [
    { provider: "groq",       model: "llama-3.1-8b-instant" },
    { provider: "gemini",     model: "gemini-2.0-flash-lite" },
    { provider: "openrouter", model: "meta-llama/llama-3.1-8b-instruct:free" },
  ],
  formatting: [
    { provider: "groq",       model: "llama-3.1-8b-instant" },
    { provider: "gemini",     model: "gemini-2.0-flash-lite" },
    { provider: "openrouter", model: "meta-llama/llama-3.1-8b-instruct:free" },
  ],
  ocr_text: [
    // Vision — Gemini first (Groq has no vision endpoint)
    { provider: "gemini", model: "gemini-2.0-flash" },
    { provider: "gemini", model: "gemini-2.0-flash-lite" },
  ],
};

// quality_ocr: Haiku → Sonnet escalation (Phase 2)
const QUALITY_OCR_CHAIN: ChainEntry[] = [
  { provider: "anthropic", model: "claude-haiku-4-5-20251001" },
  { provider: "anthropic", model: "claude-sonnet-5" },
];

// quality_draft: Sonnet for text/drafting tasks
const QUALITY_DRAFT_CHAIN: ChainEntry[] = [
  { provider: "anthropic", model: "claude-sonnet-5" },
  { provider: "gemini", model: "gemini-2.0-flash" },
];

// quality_ocr_escalated: Sonnet for OCR escalation (skips Haiku, goes direct to Sonnet)
const QUALITY_OCR_ESCALATED_CHAIN: ChainEntry[] = [
  { provider: "anthropic", model: "claude-sonnet-5" },
  { provider: "gemini", model: "gemini-2.0-flash" }, // vision fallback if no Anthropic key
];

// ── Endpoints ────────────────────────────────────────────────────
const GROQ_BASE   = "https://api.groq.com/openai/v1";
const GEMINI_BASE = "https://generativelanguage.googleapis.com/v1beta/models";
const OR_BASE     = "https://openrouter.ai/api/v1";
const ANTHROPIC_BASE = "https://api.anthropic.com/v1";

// ── Key resolution ────────────────────────────────────────────────

function getPlatformKey(provider: AIProvider): string | undefined {
  if (provider === "groq")       return process.env.GROQ_API_KEY;
  if (provider === "gemini")     return process.env.GEMINI_API_KEY;
  if (provider === "openrouter") return process.env.OPENROUTER_API_KEY;
  if (provider === "anthropic")  return process.env.ANTHROPIC_API_KEY;
}

// BYOK key cache — avoids DB hit on every AI call (5 min TTL, per org+provider)
const byokCache = new Map<string, { key: string; expires: number }>();

async function resolveKey(provider: AIProvider, orgId: string): Promise<string> {
  // BYOK takes precedence — check cache first, then DB
  const cacheKey = `${orgId}:${provider}`;
  const cached = byokCache.get(cacheKey);
  if (cached && cached.expires > Date.now()) return cached.key;

  const [row] = await db
    .select({ encryptedKey: apiKeyVault.encryptedKey })
    .from(apiKeyVault)
    .where(and(eq(apiKeyVault.provider, provider), eq(apiKeyVault.orgId, orgId), eq(apiKeyVault.isByok, true)))
    .limit(1);
  if (row) {
    const key = await decryptKey(row.encryptedKey);
    byokCache.set(cacheKey, { key, expires: Date.now() + 300_000 }); // 5 min
    return key;
  }

  // Fall back to platform (shared) key — no DB needed for this path
  const platformKey = getPlatformKey(provider);
  if (platformKey) return platformKey;
  throw new Error(`no_key:${provider}`);
}

// ── Provider call functions ───────────────────────────────────────

function buildOpenAIMessages(req: ProxyRequest) {
  const msgs: { role: string; content: string }[] = [];
  if (req.prompt.system) msgs.push({ role: "system", content: req.prompt.system });
  for (const ex of req.prompt.examples ?? []) {
    msgs.push({ role: "user", content: ex.user });
    msgs.push({ role: "assistant", content: ex.assistant });
  }
  msgs.push({ role: "user", content: req.prompt.user });
  return msgs;
}

async function callGroq(apiKey: string, model: string, req: ProxyRequest): Promise<CallResult> {
  const res = await fetch(`${GROQ_BASE}/chat/completions`, {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      model,
      messages: buildOpenAIMessages(req),
      temperature: req.options.temperature,
      max_tokens: req.options.maxTokens,
      ...(req.options.jsonMode ? { response_format: { type: "json_object" } } : {}),
    }),
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    if (res.status === 429) throw new Error(`rate_limit:groq:${body.slice(0, 100)}`);
    throw new Error(`Groq ${res.status}: ${body.slice(0, 200)}`);
  }
  const j = await res.json() as {
    choices: { message: { content: string } }[];
    usage?: { prompt_tokens: number; completion_tokens: number };
  };
  return {
    text: j.choices[0]?.message.content ?? "",
    promptTokens: j.usage?.prompt_tokens ?? 0,
    completionTokens: j.usage?.completion_tokens ?? 0,
    cachedTokens: 0,
  };
}

async function callGemini(apiKey: string, model: string, req: ProxyRequest): Promise<CallResult> {
  const parts: unknown[] = [];
  if (req.imageBase64) parts.push({ inlineData: { mimeType: req.imageMimeType ?? "image/jpeg", data: req.imageBase64 } });
  parts.push({ text: req.prompt.user });

  const genConfig = { temperature: req.options.temperature, maxOutputTokens: req.options.maxTokens,
    ...(req.options.jsonMode ? { responseMimeType: "application/json" } : {}) };

  const body: Record<string, unknown> = {
    contents: [{ role: "user", parts }],
    generationConfig: genConfig,
  };
  if (req.prompt.system) body.systemInstruction = { parts: [{ text: req.prompt.system }] };

  const timeout = req.imageBase64 ? 55_000 : 30_000;
  const res = await fetch(`${GEMINI_BASE}/${model}:generateContent`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeout),
  });
  if (!res.ok) {
    if (res.status === 429) throw new Error(`rate_limit:gemini`);
    throw new Error(`Gemini ${res.status}`);
  }
  const j = await res.json() as {
    candidates?: { content: { parts: { text: string }[] } }[];
    usageMetadata?: { promptTokenCount: number; candidatesTokenCount: number };
  };
  return {
    text: j.candidates?.[0]?.content.parts.map((p) => p.text).join("") ?? "",
    promptTokens: j.usageMetadata?.promptTokenCount ?? 0,
    completionTokens: j.usageMetadata?.candidatesTokenCount ?? 0,
    cachedTokens: 0,
  };
}

async function callOpenRouter(apiKey: string, model: string, req: ProxyRequest): Promise<CallResult> {
  const res = await fetch(`${OR_BASE}/chat/completions`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
      "HTTP-Referer": "https://astralex.app",
      "X-Title": "Astra Lex",
    },
    body: JSON.stringify({
      model,
      messages: buildOpenAIMessages(req),
      temperature: req.options.temperature,
      max_tokens: req.options.maxTokens,
    }),
    signal: AbortSignal.timeout(45_000),
  });
  if (!res.ok) {
    if (res.status === 429) throw new Error(`rate_limit:openrouter`);
    throw new Error(`OpenRouter ${res.status}`);
  }
  const j = await res.json() as {
    choices: { message: { content: string } }[];
    usage?: { prompt_tokens: number; completion_tokens: number };
  };
  return {
    text: j.choices[0]?.message.content ?? "",
    promptTokens: j.usage?.prompt_tokens ?? 0,
    completionTokens: j.usage?.completion_tokens ?? 0,
    cachedTokens: 0,
  };
}

/**
 * Claude (Anthropic) with prompt caching (Phase 3).
 * System block is marked cache_control=ephemeral — static OCR/template instructions
 * are cached for the session duration, cutting input token cost by ~90% on repeat calls.
 *
 * Vision: pass imageBase64 + imageMimeType for OCR use cases.
 */
async function callAnthropic(apiKey: string, model: string, req: ProxyRequest): Promise<CallResult> {
  // System block with cache_control — static system instructions reuse cached tokens
  const systemBlock: unknown[] = [];
  if (req.prompt.system) {
    systemBlock.push({
      type: "text",
      text: req.prompt.system,
      cache_control: { type: "ephemeral" }, // 5-min TTL; upgrade to {"type":"ephemeral","ttl":"1h"} when available on plan
    });
  }

  // User content — text + optional image
  const userContent: unknown[] = [];
  if (req.imageBase64) {
    userContent.push({
      type: "image",
      source: {
        type: "base64",
        media_type: (req.imageMimeType ?? "image/jpeg") as string,
        data: req.imageBase64,
      },
    });
  }
  userContent.push({ type: "text", text: req.prompt.user });

  const messages: unknown[] = [];
  for (const ex of req.prompt.examples ?? []) {
    messages.push({ role: "user",      content: [{ type: "text", text: ex.user      }] });
    messages.push({ role: "assistant", content: [{ type: "text", text: ex.assistant }] });
  }
  messages.push({ role: "user", content: userContent });

  const body: Record<string, unknown> = {
    model,
    max_tokens: req.options.maxTokens,
    temperature: req.options.temperature,
    messages,
    ...(systemBlock.length ? { system: systemBlock } : {}),
  };

  const timeout = req.imageBase64 ? 60_000 : 30_000;
  const res = await fetch(`${ANTHROPIC_BASE}/messages`, {
    method: "POST",
    headers: {
      "x-api-key": apiKey,
      "anthropic-version": "2023-06-01",
      "anthropic-beta": "prompt-caching-2024-07-31",
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeout),
  });

  if (!res.ok) {
    const err = await res.text().catch(() => "");
    if (res.status === 429) throw new Error(`rate_limit:anthropic:${err.slice(0, 80)}`);
    if (res.status === 529) throw new Error(`overloaded:anthropic`);
    throw new Error(`Anthropic ${res.status}: ${err.slice(0, 200)}`);
  }

  const j = await res.json() as {
    content: { type: string; text: string }[];
    usage?: {
      input_tokens: number;
      output_tokens: number;
      cache_creation_input_tokens?: number;
      cache_read_input_tokens?: number;
    };
  };

  const text = j.content.filter((b) => b.type === "text").map((b) => b.text).join("");
  const cacheRead = j.usage?.cache_read_input_tokens ?? 0;

  return {
    text,
    promptTokens:     j.usage?.input_tokens ?? 0,
    completionTokens: j.usage?.output_tokens ?? 0,
    cachedTokens:     cacheRead,
  };
}

// ── Usage logging (non-blocking) ─────────────────────────────────

function logUsage(
  orgId: string,
  userId: string,
  tier: string,
  provider: string,
  model: string,
  capability: string,
  result: CallResult,
  latencyMs: number,
  costOverride?: number, // for STT where cost = duration-based, not token-based
) {
  const cost = costOverride ?? estimateCost(model, result.promptTokens, result.completionTokens, result.cachedTokens);
  const values: typeof usageEvents.$inferInsert = {
    orgId,
    userId: userId || null,
    tier,
    provider,
    model,
    capability,
    inputTokens:  result.promptTokens,
    outputTokens: result.completionTokens,
    cachedTokens: result.cachedTokens,
    costUsdMicro: cost,
    latencyMs,
    cacheHit: result.cachedTokens > 0,
  };
  db.insert(usageEvents).values(values).catch((e) => console.warn("[usage_log]", e));
}

// ── Core dispatch ─────────────────────────────────────────────────

async function dispatchOne(
  entry: ChainEntry,
  orgId: string,
  req: ProxyRequest,
): Promise<CallResult> {
  const key = await resolveKey(entry.provider, orgId);
  if (entry.provider === "groq")       return callGroq(key, entry.model, req);
  if (entry.provider === "gemini")     return callGemini(key, entry.model, req);
  if (entry.provider === "openrouter") return callOpenRouter(key, entry.model, req);
  if (entry.provider === "anthropic")  return callAnthropic(key, entry.model, req);
  throw new Error(`unknown provider: ${entry.provider}`);
}

// ── Public API ────────────────────────────────────────────────────

export async function proxyAIRequest(
  orgId: string,
  userId: string,
  req: ProxyRequest,
): Promise<ProxyResponse> {
  const tier = req.tier ?? "fast_llm";

  let chain: ChainEntry[];
  if (tier === "quality_draft") {
    chain = QUALITY_DRAFT_CHAIN;
  } else if (tier === "quality_ocr") {
    chain = QUALITY_OCR_CHAIN;
  } else if (tier === "quality_ocr_escalated") {
    chain = QUALITY_OCR_ESCALATED_CHAIN;
  } else {
    chain = FAST_LLM_CHAINS[req.capability];
    if (!chain?.length) throw new Error(`Unknown capability: ${req.capability}`);
  }

  const errors: string[] = [];

  for (const entry of chain) {
    const t0 = Date.now();
    let result: CallResult;
    try {
      result = await dispatchOne(entry, orgId, req);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (msg.startsWith("no_key:")) continue; // no key for this provider — skip silently
      errors.push(`${entry.provider}/${entry.model}: ${msg}`);
      continue;
    }

    const latencyMs = Date.now() - t0;
    logUsage(orgId, userId, tier, entry.provider, entry.model, req.capability, result, latencyMs);

    return {
      text: result.text,
      usage: { promptTokens: result.promptTokens, completionTokens: result.completionTokens, cachedTokens: result.cachedTokens },
      provider: entry.provider,
      modelId: entry.model,
      latencyMs,
      costUsdMicro: estimateCost(entry.model, result.promptTokens, result.completionTokens, result.cachedTokens),
      cacheHit: result.cachedTokens > 0,
    };
  }

  throw new Error(`All providers failed for tier=${tier}.\n${errors.join("\n")}`);
}

/**
 * Transcribe audio. Groq Whisper → Gemini audio fallback.
 * Logs to usage_events.
 */
export async function proxyTranscribe(
  orgId: string,
  userId: string,
  audioBase64: string,
  mimeType: string,
  language: string,
): Promise<{ transcript: string; engine: string }> {
  const errors: string[] = [];

  // 1. Groq Whisper
  const groqKey = process.env.GROQ_API_KEY;
  if (groqKey) {
    const t0 = Date.now();
    try {
      const buf  = Buffer.from(audioBase64, "base64");
      const ext  = mimeType.includes("mp4") ? "mp4" : mimeType.includes("ogg") ? "ogg" : "webm";
      const file = new File([buf], `audio.${ext}`, { type: mimeType.split(";")[0]!.trim() });
      const form = new FormData();
      form.append("file", file);
      form.append("model", "whisper-large-v3-turbo");
      form.append("response_format", "text");
      if (language) form.append("language", language);

      const res = await fetch("https://api.groq.com/openai/v1/audio/transcriptions", {
        method: "POST", headers: { Authorization: `Bearer ${groqKey}` },
        body: form, signal: AbortSignal.timeout(30_000),
      });
      if (res.ok) {
        const transcript = (await res.text()).trim();
        if (transcript) {
          const latency = Date.now() - t0;
          const approxSec = Math.max(1, buf.length / 16_000);
          // Groq Whisper ~$0.111/hr = $0.0000309/sec ≈ 31 micro-USD/sec
          logUsage(orgId, userId, "stt", "groq", "whisper-large-v3-turbo", "transcribe",
            { text: transcript, promptTokens: 0, completionTokens: 0, cachedTokens: 0 },
            latency, Math.round(approxSec * 31));
          return { transcript, engine: "groq_whisper" };
        }
      } else {
        errors.push(`Groq Whisper ${res.status}: ${(await res.text().catch(() => "")).slice(0, 100)}`);
      }
    } catch (e) { errors.push(`Groq Whisper: ${e instanceof Error ? e.message : String(e)}`); }
  }

  // 2. Gemini audio fallback
  const geminiKey = process.env.GEMINI_API_KEY;
  if (geminiKey) {
    const t0 = Date.now();
    try {
      const langHint = language === "hi" ? "Hindi (Devanagari)" : "English";
      const res = await fetch(`${GEMINI_BASE}/gemini-2.0-flash:generateContent`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-goog-api-key": geminiKey },
        body: JSON.stringify({
          contents: [{ role: "user", parts: [
            { inlineData: { mimeType: mimeType.split(";")[0]!.trim(), data: audioBase64 } },
            { text: `Transcribe this audio accurately. Language: ${langHint}. Output ONLY the transcribed words — no labels, no explanation.` },
          ]}],
          generationConfig: { temperature: 0 },
        }),
        signal: AbortSignal.timeout(40_000),
      });
      if (res.ok) {
        const j = await res.json() as { candidates?: { content: { parts: { text: string }[] } }[] };
        const transcript = j.candidates?.[0]?.content.parts.map((p) => p.text).join("").trim() ?? "";
        if (transcript) {
          logUsage(orgId, userId, "stt", "gemini", "gemini-2.0-flash", "transcribe",
            { text: transcript, promptTokens: 0, completionTokens: 0, cachedTokens: 0 },
            Date.now() - t0);
          return { transcript, engine: "gemini_audio" };
        }
      } else {
        errors.push(`Gemini audio ${res.status}`);
      }
    } catch (e) { errors.push(`Gemini audio: ${e instanceof Error ? e.message : String(e)}`); }
  }

  throw new Error(`All STT engines failed.\n${errors.join("\n")}`);
}
