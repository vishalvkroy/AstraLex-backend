/**
 * Sync routes — offline-first POS-style backup.
 *
 * GET  /api/sync/pull?since=<ms>  — return records updated after timestamp
 * POST /api/sync/push             — upsert batch of local records to server
 */

import { Hono } from "hono";
import { db } from "../db/client";
import { userDocuments, userCases } from "../db/schema";
import { authMiddleware } from "../middleware/auth";
import { and, eq, gt, sql } from "drizzle-orm";

export const syncRouter = new Hono();

// Ensure sync tables exist — idempotent, runs on first request.
let tablesReady = false;
async function ensureTables() {
  if (tablesReady) return;
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS user_documents (
      id          TEXT        NOT NULL,
      user_id     UUID        NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      title       TEXT        NOT NULL,
      content     TEXT        NOT NULL DEFAULT '[]',
      case_id     TEXT,
      status      TEXT        NOT NULL DEFAULT 'draft',
      updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      deleted_at  TIMESTAMPTZ,
      PRIMARY KEY (id, user_id)
    );
    CREATE TABLE IF NOT EXISTS user_cases (
      id           TEXT        NOT NULL,
      user_id      UUID        NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      title        TEXT        NOT NULL,
      case_number  TEXT,
      court        TEXT,
      petitioner   TEXT,
      respondent   TEXT,
      section      TEXT,
      case_type    TEXT,
      status       TEXT        NOT NULL DEFAULT 'active',
      notes        TEXT,
      updated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      deleted_at   TIMESTAMPTZ,
      PRIMARY KEY (id, user_id)
    );
    CREATE INDEX IF NOT EXISTS user_docs_user_updated ON user_documents(user_id, updated_at);
    CREATE INDEX IF NOT EXISTS user_cases_user_updated ON user_cases(user_id, updated_at);
  `);
  tablesReady = true;
}

// ── GET /api/sync/pull ────────────────────────────────────────────────────────

syncRouter.get("/pull", authMiddleware, async (c) => {
  await ensureTables();
  const { userId } = c.get("auth");
  const since = Number(c.req.query("since") ?? 0);
  const sinceDate = new Date(since);

  const [docs, kases] = await Promise.all([
    db.select().from(userDocuments).where(
      and(eq(userDocuments.userId, userId), gt(userDocuments.updatedAt, sinceDate))
    ),
    db.select().from(userCases).where(
      and(eq(userCases.userId, userId), gt(userCases.updatedAt, sinceDate))
    ),
  ]);

  return c.json({
    documents: docs.map((d) => ({
      id:         d.id,
      title:      d.title,
      content:    d.content,
      case_id:    d.caseId,
      status:     d.status,
      updated_at: d.updatedAt.getTime(),
    })),
    cases: kases.map((k) => ({
      id:          k.id,
      title:       k.title,
      case_number: k.caseNumber,
      court:       k.court,
      petitioner:  k.petitioner,
      respondent:  k.respondent,
      section:     k.section,
      case_type:   k.caseType,
      status:      k.status,
      notes:       k.notes,
      updated_at:  k.updatedAt.getTime(),
    })),
    server_time: Date.now(),
  });
});

// ── POST /api/sync/push ───────────────────────────────────────────────────────

type PushDoc  = { id: string; title: string; content: string; case_id: string | null; status: string; updated_at: number };
type PushCase = { id: string; title: string; case_number: string | null; court: string | null; petitioner: string | null; respondent: string | null; section: string | null; case_type: string | null; status: string; notes: string | null; updated_at: number };

const PUSH_MAX_DOCS  = 200;
const PUSH_MAX_CASES = 200;
const CONTENT_MAX    = 2_000_000; // 2 MB per document body

syncRouter.post("/push", authMiddleware, async (c) => {
  await ensureTables();
  const { userId } = c.get("auth");
  const body = await c.req.json<{ documents?: PushDoc[]; cases?: PushCase[] }>();

  const docs  = body.documents ?? [];
  const kases = body.cases     ?? [];

  if (docs.length  > PUSH_MAX_DOCS)  return c.json({ error: `Too many documents in one push (max ${PUSH_MAX_DOCS})` }, 400);
  if (kases.length > PUSH_MAX_CASES) return c.json({ error: `Too many cases in one push (max ${PUSH_MAX_CASES})` }, 400);
  for (const d of docs) {
    if (!d.id || !d.title) return c.json({ error: "Each document requires id and title" }, 400);
    if ((d.content?.length ?? 0) > CONTENT_MAX) return c.json({ error: `Document "${d.title}" exceeds max content size (2 MB)` }, 400);
  }

  // All upserts in a single transaction — partial success is never returned as ok:true.
  await db.transaction(async (tx) => {
    for (const d of docs) {
      const updatedAt = new Date(d.updated_at);
      await tx.insert(userDocuments).values({
        id: d.id, userId, title: d.title, content: d.content,
        caseId: d.case_id, status: d.status, updatedAt,
      }).onConflictDoUpdate({
        target: [userDocuments.id, userDocuments.userId],
        // Only overwrite if the incoming record is newer.
        set: {
          title:     sql`CASE WHEN excluded.updated_at > user_documents.updated_at THEN excluded.title ELSE user_documents.title END`,
          content:   sql`CASE WHEN excluded.updated_at > user_documents.updated_at THEN excluded.content ELSE user_documents.content END`,
          caseId:    sql`CASE WHEN excluded.updated_at > user_documents.updated_at THEN excluded.case_id ELSE user_documents.case_id END`,
          status:    sql`CASE WHEN excluded.updated_at > user_documents.updated_at THEN excluded.status ELSE user_documents.status END`,
          updatedAt: sql`CASE WHEN excluded.updated_at > user_documents.updated_at THEN excluded.updated_at ELSE user_documents.updated_at END`,
        },
      });
    }

    for (const k of kases) {
      const updatedAt = new Date(k.updated_at);
      await tx.insert(userCases).values({
        id: k.id, userId, title: k.title, caseNumber: k.case_number,
        court: k.court, petitioner: k.petitioner, respondent: k.respondent,
        section: k.section, caseType: k.case_type, status: k.status,
        notes: k.notes, updatedAt,
      }).onConflictDoUpdate({
        target: [userCases.id, userCases.userId],
        set: {
          title:      sql`CASE WHEN excluded.updated_at > user_cases.updated_at THEN excluded.title ELSE user_cases.title END`,
          caseNumber: sql`CASE WHEN excluded.updated_at > user_cases.updated_at THEN excluded.case_number ELSE user_cases.case_number END`,
          court:      sql`CASE WHEN excluded.updated_at > user_cases.updated_at THEN excluded.court ELSE user_cases.court END`,
          petitioner: sql`CASE WHEN excluded.updated_at > user_cases.updated_at THEN excluded.petitioner ELSE user_cases.petitioner END`,
          respondent: sql`CASE WHEN excluded.updated_at > user_cases.updated_at THEN excluded.respondent ELSE user_cases.respondent END`,
          section:    sql`CASE WHEN excluded.updated_at > user_cases.updated_at THEN excluded.section ELSE user_cases.section END`,
          caseType:   sql`CASE WHEN excluded.updated_at > user_cases.updated_at THEN excluded.case_type ELSE user_cases.case_type END`,
          status:     sql`CASE WHEN excluded.updated_at > user_cases.updated_at THEN excluded.status ELSE user_cases.status END`,
          notes:      sql`CASE WHEN excluded.updated_at > user_cases.updated_at THEN excluded.notes ELSE user_cases.notes END`,
          updatedAt:  sql`CASE WHEN excluded.updated_at > user_cases.updated_at THEN excluded.updated_at ELSE user_cases.updated_at END`,
        },
      });
    }
  });

  return c.json({ ok: true, server_time: Date.now() });
});
