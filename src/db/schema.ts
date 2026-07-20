import {
  pgTable, uuid, text, boolean, integer, bigint,
  timestamp, date, jsonb, unique, index, primaryKey,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";

// ─── Organizations ───────────────────────────────────────────────
export const organizations = pgTable("organizations", {
  id:          uuid("id").primaryKey().default(sql`gen_random_uuid()`),
  name:        text("name").notNull(),
  slug:        text("slug").unique().notNull(),
  plan:        text("plan").notNull().default("free"),
  billingMode: text("billing_mode").notNull().default("monthly"),
  seatCount:   integer("seat_count").notNull().default(1),
  launchBatch: boolean("launch_batch").notNull().default(false),
  createdAt:   timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt:   timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

// ─── Users ───────────────────────────────────────────────────────
export const users = pgTable("users", {
  id:           uuid("id").primaryKey().default(sql`gen_random_uuid()`),
  orgId:        uuid("org_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
  clerkId:      text("clerk_id").unique(),        // nullable — only set for Clerk-migrated accounts
  email:        text("email").unique().notNull(),
  passwordHash: text("password_hash"),            // scrypt hash for email+password auth
  name:         text("name"),
  role:         text("role").notNull().default("member"),
  createdAt:    timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

// ─── Subscriptions ───────────────────────────────────────────────
export const subscriptions = pgTable("subscriptions", {
  id:                    uuid("id").primaryKey().default(sql`gen_random_uuid()`),
  orgId:                 uuid("org_id").unique().notNull().references(() => organizations.id, { onDelete: "cascade" }),
  razorpaySubscriptionId: text("razorpay_subscription_id"),
  razorpayCustomerId:    text("razorpay_customer_id"),
  razorpayOrderId:       text("razorpay_order_id"),
  plan:                  text("plan").notNull(),
  billingMode:           text("billing_mode").notNull(),
  status:                text("status").notNull().default("active"),
  seats:                 integer("seats").notNull().default(1),
  amountPaise:           integer("amount_paise").notNull().default(0),
  currentPeriodStart:    timestamp("current_period_start", { withTimezone: true }).notNull().defaultNow(),
  currentPeriodEnd:      timestamp("current_period_end", { withTimezone: true }).notNull(),
  cancelledAt:           timestamp("cancelled_at", { withTimezone: true }),
  createdAt:             timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt:             timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

// ─── Plan limits ─────────────────────────────────────────────────
export const planLimits = pgTable("plan_limits", {
  plan:              text("plan").primaryKey(),
  aiRequestsDay:     integer("ai_requests_day").notNull(),
  seatsMax:          integer("seats_max").notNull(),
  hasVoiceOcr:       boolean("has_voice_ocr").notNull().default(false),
  hasCaseDb:         boolean("has_case_db").notNull().default(false),
  hasParagraphLib:   boolean("has_paragraph_lib").notNull().default(false),
  hasPrioritySup:    boolean("has_priority_sup").notNull().default(false),
  hasWatermark:      boolean("has_watermark").notNull().default(true),
});

// ─── Per-call AI usage events (Phase 1 — audit trail + cost analytics) ──────
// Every ModelRouter call lands here. aiUsageDaily is kept for daily dashboard rollup.
export const usageEvents = pgTable("usage_events", {
  id:           uuid("id").primaryKey().default(sql`gen_random_uuid()`),
  orgId:        uuid("org_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
  userId:       uuid("user_id").references(() => users.id, { onDelete: "set null" }),
  tier:         text("tier").notNull(),                     // cheap_ocr | fast_llm | quality_ocr | quality_draft | embeddings | stt
  provider:     text("provider").notNull(),                 // groq | gemini | anthropic | openrouter | tesseract
  model:        text("model").notNull(),
  capability:   text("capability").notNull(),
  inputTokens:  integer("input_tokens").notNull().default(0),
  outputTokens: integer("output_tokens").notNull().default(0),
  cachedTokens: integer("cached_tokens").notNull().default(0),
  costUsdMicro: bigint("cost_usd_micro", { mode: "number" }).notNull().default(0),
  latencyMs:    integer("latency_ms").notNull().default(0),
  cacheHit:     boolean("cache_hit").notNull().default(false),
  createdAt:    timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  orgIdx:  index("usage_events_org_idx").on(t.orgId),
  dateIdx: index("usage_events_date_idx").on(t.createdAt),
}));

// ─── AI usage ────────────────────────────────────────────────────
export const aiUsageDaily = pgTable("ai_usage_daily", {
  id:           uuid("id").primaryKey().default(sql`gen_random_uuid()`),
  orgId:        uuid("org_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
  userId:       uuid("user_id").references(() => users.id, { onDelete: "set null" }),
  date:         date("date").notNull().default(sql`CURRENT_DATE`),
  capability:   text("capability").notNull(),
  requestCount: integer("request_count").notNull().default(0),
  tokensUsed:   integer("tokens_used").notNull().default(0),
  costUsdMicro: bigint("cost_usd_micro", { mode: "number" }).notNull().default(0),
  createdAt:    timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({ uniq: unique().on(t.orgId, t.userId, t.date, t.capability) }));

// ─── License events ──────────────────────────────────────────────
export const licenseEvents = pgTable("license_events", {
  id:        uuid("id").primaryKey().default(sql`gen_random_uuid()`),
  orgId:     uuid("org_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
  userId:    uuid("user_id").references(() => users.id, { onDelete: "set null" }),
  eventType: text("event_type").notNull(),
  payload:   jsonb("payload").notNull().default(sql`'{}'::jsonb`),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

// ─── Payment events ──────────────────────────────────────────────
export const paymentEvents = pgTable("payment_events", {
  id:             uuid("id").primaryKey().default(sql`gen_random_uuid()`),
  orgId:          uuid("org_id").references(() => organizations.id, { onDelete: "set null" }),
  razorpayEvent:  text("razorpay_event").notNull(),
  razorpayId:     text("razorpay_id").notNull(),
  amountPaise:    integer("amount_paise"),
  status:         text("status"),
  rawPayload:     jsonb("raw_payload").notNull().default(sql`'{}'::jsonb`),
  processedAt:    timestamp("processed_at", { withTimezone: true }).notNull().defaultNow(),
});

// ─── User sync storage (documents + cases backup) ────────────────
export const userDocuments = pgTable("user_documents", {
  id:        text("id").notNull(),
  userId:    uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  title:     text("title").notNull(),
  content:   text("content").notNull().default("[]"),
  caseId:    text("case_id"),
  status:    text("status").notNull().default("draft"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  deletedAt: timestamp("deleted_at", { withTimezone: true }),
}, (t) => [primaryKey({ columns: [t.id, t.userId] })]);

export const userCases = pgTable("user_cases", {
  id:          text("id").notNull(),
  userId:      uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  title:       text("title").notNull(),
  caseNumber:  text("case_number"),
  court:       text("court"),
  petitioner:  text("petitioner"),
  respondent:  text("respondent"),
  section:     text("section"),
  caseType:    text("case_type"),
  status:      text("status").notNull().default("active"),
  notes:       text("notes"),
  updatedAt:   timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  deletedAt:   timestamp("deleted_at", { withTimezone: true }),
}, (t) => [primaryKey({ columns: [t.id, t.userId] })]);

// ─── API Key Vault ───────────────────────────────────────────────
export const apiKeyVault = pgTable("api_key_vault", {
  id:           uuid("id").primaryKey().default(sql`gen_random_uuid()`),
  orgId:        uuid("org_id").references(() => organizations.id, { onDelete: "cascade" }),
  provider:     text("provider").notNull(),
  keyHash:      text("key_hash").notNull(),
  encryptedKey: text("encrypted_key").notNull(),
  isByok:       boolean("is_byok").notNull().default(false),
  createdBy:    uuid("created_by").references(() => users.id, { onDelete: "set null" }),
  createdAt:    timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({ uniq: unique().on(t.orgId, t.provider, t.isByok) }));
