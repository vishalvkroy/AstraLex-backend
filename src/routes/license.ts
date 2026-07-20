/**
 * License check — called by the desktop app on every launch.
 * Returns: plan, features enabled, requests remaining today, expiry.
 */

import { Hono } from "hono";
import { db } from "../db/client";
import { subscriptions, planLimits, aiUsageDaily, licenseEvents, organizations } from "../db/schema";
import { and, eq, sql } from "drizzle-orm";
import { authMiddleware } from "../middleware/auth";

export const licenseRouter = new Hono();

licenseRouter.get("/check", authMiddleware, async (c) => {
  const auth = c.get("auth");
  const orgId = auth.orgId;

  const [sub] = await db
    .select()
    .from(subscriptions)
    .where(eq(subscriptions.orgId, orgId))
    .limit(1);

  if (!sub) return c.json({ error: "No subscription found" }, 404);

  const [limits] = await db
    .select()
    .from(planLimits)
    .where(eq(planLimits.plan, sub.plan))
    .limit(1);

  // Today's usage for this org
  const today = new Date().toISOString().slice(0, 10);
  const usageRows = await db
    .select({ total: sql<number>`COALESCE(SUM(request_count), 0)` })
    .from(aiUsageDaily)
    .where(and(eq(aiUsageDaily.orgId, orgId), eq(aiUsageDaily.date, today)));

  const usedToday = Number(usageRows[0]?.total ?? 0);
  const isExpired = sub.status !== "active" || new Date(sub.currentPeriodEnd) < new Date();

  // Log the launch check (non-blocking)
  db.insert(licenseEvents).values({
    orgId,
    userId: auth.userId,
    eventType: "launch_check",
    payload: { plan: sub.plan, usedToday, isExpired },
  }).catch(() => {});

  const [org] = await db
    .select({ launchBatch: organizations.launchBatch })
    .from(organizations)
    .where(eq(organizations.id, orgId))
    .limit(1);

  return c.json({
    valid: !isExpired,
    plan: sub.plan,
    billingMode: sub.billingMode,
    status: sub.status,
    seats: sub.seats,
    currentPeriodEnd: sub.currentPeriodEnd,
    launchBatch: org?.launchBatch ?? false,
    features: {
      voiceOcr:       limits?.hasVoiceOcr ?? false,
      caseDb:         limits?.hasCaseDb ?? false,
      paragraphLib:   limits?.hasParagraphLib ?? false,
      prioritySupport: limits?.hasPrioritySup ?? false,
      watermark:      limits?.hasWatermark ?? true,
    },
    usage: {
      requestsToday: usedToday,
      requestsLimit: limits?.aiRequestsDay ?? 10,
      requestsLeft:  Math.max(0, (limits?.aiRequestsDay ?? 10) - usedToday),
    },
  });
});
