import "./env"; // must be first — loads .env with override: true before any other module reads process.env
import * as Sentry from "@sentry/node";

Sentry.init({
  dsn: process.env.SENTRY_DSN,          // undefined → Sentry disabled, no crash
  environment:       process.env.NODE_ENV ?? "production",
  tracesSampleRate:  0.1,               // 10% of requests for performance traces
  release:           process.env.npm_package_version,
});

import { serve } from "@hono/node-server";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { logger } from "hono/logger";
import { secureHeaders } from "hono/secure-headers";
import { authRouter } from "./routes/auth";
import { licenseRouter } from "./routes/license";
import { aiRouter } from "./routes/ai";
import { billingRouter } from "./routes/billing";
import { ragRouter } from "./routes/rag";
import { syncRouter } from "./routes/sync";
import { ocrRouter } from "./routes/ocr";
import { personalizationRouter } from "./routes/personalization";
import { semanticCacheRouter } from "./routes/semanticCache";
import { db } from "./db/client";
import { planLimits } from "./db/schema";
import { ensureRagSchema } from "./services/rag";

const app = new Hono();

// ── Global middleware ────────────────────────────────────────────
app.use("*", logger());
app.use("*", secureHeaders({
  contentSecurityPolicy: {
    defaultSrc:  ["'self'"],
    scriptSrc:   ["'self'"],
    styleSrc:    ["'self'", "'unsafe-inline'"],
    imgSrc:      ["'self'", "data:"],
    connectSrc:  ["'self'"],
    reportUri:   ["https://app.glitchtip.com/api/25985/security/?glitchtip_key=0c49d4c67ecf47f0bd23a73981d21135"],
  },
  crossOriginEmbedderPolicy: false, // API — not serving documents
}));
app.use("*", cors({
  origin: [
    "tauri://localhost",
    "http://tauri.localhost",
    "https://tauri.localhost",
    "http://localhost:1420",
    ...(process.env.CORS_ORIGIN ? [process.env.CORS_ORIGIN] : []),
  ],
  allowHeaders: ["Content-Type", "Authorization"],
  allowMethods: ["GET", "POST", "PUT", "DELETE", "OPTIONS"],
  credentials: true,
}));

// ── Routes ───────────────────────────────────────────────────────
app.route("/api/auth",    authRouter);
app.route("/api/license", licenseRouter);
app.route("/api/ai",      aiRouter);
app.route("/api/billing", billingRouter);
app.route("/api/rag",     ragRouter);
app.route("/api/sync",            syncRouter);
app.route("/api/ocr",             ocrRouter);
app.route("/api/personalization",  personalizationRouter);
app.route("/api/semantic-cache",   semanticCacheRouter);

// ── Health ───────────────────────────────────────────────────────
app.get("/health", (c) => c.json({ status: "ok", service: "astra-lex-api", ts: Date.now() }));

// ── 404 ──────────────────────────────────────────────────────────
app.notFound((c) => c.json({ error: "Not found" }, 404));
app.onError((err, c) => {
  Sentry.captureException(err);
  console.error("[error]", err.message);
  return c.json({ error: "Internal server error" }, 500);
});

// ── Plan limits seed (idempotent upsert on startup) ─────────────
const PLAN_LIMITS = [
  { plan: "free",     aiRequestsDay: 10,   seatsMax: 1,  hasVoiceOcr: false, hasCaseDb: false, hasParagraphLib: false, hasPrioritySup: false, hasWatermark: true  },
  { plan: "basic",    aiRequestsDay: 50,   seatsMax: 2,  hasVoiceOcr: false, hasCaseDb: true,  hasParagraphLib: true,  hasPrioritySup: false, hasWatermark: true  },
  { plan: "standard", aiRequestsDay: 200,  seatsMax: 5,  hasVoiceOcr: true,  hasCaseDb: true,  hasParagraphLib: true,  hasPrioritySup: false, hasWatermark: false },
  { plan: "premium",  aiRequestsDay: 1000, seatsMax: 20, hasVoiceOcr: true,  hasCaseDb: true,  hasParagraphLib: true,  hasPrioritySup: true,  hasWatermark: false },
];

async function seedPlanLimits() {
  try {
    for (const row of PLAN_LIMITS) {
      await db.insert(planLimits).values(row).onConflictDoUpdate({
        target: planLimits.plan,
        set: {
          aiRequestsDay: row.aiRequestsDay, seatsMax: row.seatsMax,
          hasVoiceOcr: row.hasVoiceOcr, hasCaseDb: row.hasCaseDb,
          hasParagraphLib: row.hasParagraphLib, hasPrioritySup: row.hasPrioritySup,
          hasWatermark: row.hasWatermark,
        },
      });
    }
    console.log("✅ Plan limits seeded");
  } catch (e) {
    console.error("Plan limits seed failed:", e);
  }
}

const port = Number(process.env.PORT ?? 3001);

serve({ fetch: app.fetch, port }, () => {
  console.log(`🟡 Astra Lex API running on :${port}`);
  void seedPlanLimits();
  void ensureRagSchema().catch((e) => console.error("[rag] schema init failed:", e));
});

process.on("SIGTERM", async () => {
  console.log("SIGTERM received — flushing Sentry and shutting down");
  await Sentry.flush(2000);
  process.exit(0);
});
