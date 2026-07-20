/**
 * Billing routes — Razorpay integration.
 *
 * POST /api/billing/create-order        → one-time payment order
 * POST /api/billing/create-subscription → recurring subscription
 * POST /api/billing/webhook             → Razorpay event handler (no auth — HMAC verified)
 * GET  /api/billing/portal              → current subscription + management links
 */

import { Hono } from "hono";
import { db } from "../db/client";
import { organizations, subscriptions, paymentEvents } from "../db/schema";
import { eq } from "drizzle-orm";
import { authMiddleware, requireAdmin } from "../middleware/auth";
import { rateLimitMiddleware } from "../middleware/rateLimit";
import Razorpay from "razorpay";
import { createHmac } from "crypto";

function getRzp() {
  if (!process.env.RAZORPAY_KEY_ID || !process.env.RAZORPAY_KEY_SECRET) {
    throw new Error("Razorpay keys not configured. Set RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET in .env");
  }
  return new Razorpay({ key_id: process.env.RAZORPAY_KEY_ID, key_secret: process.env.RAZORPAY_KEY_SECRET });
}

export const billingRouter = new Hono();

// ── Plan price map ──────────────────────────────────────────────
const PRICES: Record<string, Record<string, number>> = {
  monthly:  { basic: 49900,  standard: 89900,   premium: 149900  },
  yearly:   { basic: 299900, standard: 499900,  premium: 799900  },
  onetime:  { basic: 599900, standard: 999900,  premium: 1499900 },
};

// Fill Razorpay plan IDs from the dashboard after creating recurring plans.
// Blank string → create-subscription returns 400 (safe fail, clear message).
const RAZORPAY_PLAN_IDS: Record<string, Record<string, string>> = {
  monthly: {
    basic:    process.env.RZP_PLAN_MONTHLY_BASIC    ?? "",
    standard: process.env.RZP_PLAN_MONTHLY_STANDARD ?? "",
    premium:  process.env.RZP_PLAN_MONTHLY_PREMIUM  ?? "",
  },
  yearly: {
    basic:    process.env.RZP_PLAN_YEARLY_BASIC    ?? "",
    standard: process.env.RZP_PLAN_YEARLY_STANDARD ?? "",
    premium:  process.env.RZP_PLAN_YEARLY_PREMIUM  ?? "",
  },
};

// ── One-time payment ────────────────────────────────────────────
billingRouter.post("/create-order", authMiddleware, requireAdmin, rateLimitMiddleware("billing"), async (c) => {
  const auth = c.get("auth");
  const { plan } = await c.req.json<{ plan: "basic" | "standard" | "premium" }>();

  const amount = PRICES["onetime"]?.[plan];
  if (!amount) return c.json({ error: "Invalid plan" }, 400);

  try {
    const order = await getRzp().orders.create({
      amount,
      currency: "INR",
      notes: { org_id: auth.orgId, plan, billing_mode: "onetime" },
    });
    return c.json({ orderId: order.id, amount, currency: "INR", keyId: process.env["RAZORPAY_KEY_ID"] });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    console.error("[billing] create-order failed:", msg);
    return c.json({ error: "Payment provider error. Please try again." }, 502);
  }
});

// ── Recurring subscription ──────────────────────────────────────
billingRouter.post("/create-subscription", authMiddleware, requireAdmin, rateLimitMiddleware("billing"), async (c) => {
  const auth = c.get("auth");
  const { plan, billingMode } = await c.req.json<{ plan: "basic" | "standard" | "premium"; billingMode: "monthly" | "yearly" }>();

  const planId = RAZORPAY_PLAN_IDS[billingMode]?.[plan];
  if (!planId) {
    return c.json({
      error: billingMode === "monthly" || billingMode === "yearly"
        ? "Recurring subscriptions not yet active. Please use the one-time payment option."
        : "Razorpay plan ID not configured for this tier",
    }, 400);
  }

  try {
    const sub = await getRzp().subscriptions.create({
      plan_id: planId,
      total_count: billingMode === "yearly" ? 5 : 60,
      notes: { org_id: auth.orgId, plan, billing_mode: billingMode },
    });
    return c.json({ subscriptionId: sub.id, keyId: process.env["RAZORPAY_KEY_ID"] });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    console.error("[billing] create-subscription failed:", msg);
    return c.json({ error: "Payment provider error. Please try again." }, 502);
  }
});

// ── Webhook ─────────────────────────────────────────────────────
billingRouter.post("/webhook", async (c) => {
  const webhookSecret = process.env.RAZORPAY_WEBHOOK_SECRET;
  if (!webhookSecret) {
    console.error("[billing/webhook] RAZORPAY_WEBHOOK_SECRET not set — rejecting all webhooks");
    return c.json({ error: "Webhook not configured" }, 500);
  }

  const signature = c.req.header("x-razorpay-signature") ?? "";
  const rawBody = await c.req.text();

  // Verify HMAC
  const expected = createHmac("sha256", webhookSecret).update(rawBody).digest("hex");
  if (signature !== expected) {
    return c.json({ error: "Invalid signature" }, 400);
  }

  let event: {
    event: string;
    payload: {
      payment?: { entity?: { id: string; order_id: string; amount: number; status: string; notes?: Record<string, string> } };
      subscription?: { entity?: { id: string; status: string; plan_id: string; notes?: Record<string, string> } };
    };
  };

  try {
    event = JSON.parse(rawBody) as typeof event;
  } catch {
    return c.json({ error: "Invalid JSON body" }, 400);
  }

  const eventType      = event.event;
  const paymentEntity  = event.payload.payment?.entity;
  const subEntity      = event.payload.subscription?.entity;

  const orgId      = paymentEntity?.notes?.org_id ?? subEntity?.notes?.org_id;
  const plan       = paymentEntity?.notes?.plan ?? subEntity?.notes?.plan ?? "free";
  const billingMode = paymentEntity?.notes?.billing_mode ?? "monthly";

  try {
    // Log raw event first
    await db.insert(paymentEvents).values({
      orgId: orgId ?? null,
      razorpayEvent: eventType,
      razorpayId: paymentEntity?.id ?? subEntity?.id ?? "",
      amountPaise: paymentEntity?.amount,
      status: paymentEntity?.status ?? subEntity?.status,
      rawPayload: event as never,
    });

    if (orgId) {
      if (eventType === "payment.captured") {
        const periodEnd = new Date();
        periodEnd.setFullYear(periodEnd.getFullYear() + 25); // lifetime

        await db
          .insert(subscriptions)
          .values({
            orgId,
            plan,
            billingMode: "onetime",
            status: "active",
            amountPaise: paymentEntity?.amount ?? 0,
            currentPeriodEnd: periodEnd,
            razorpayOrderId: paymentEntity?.order_id,
          })
          .onConflictDoUpdate({
            target: [subscriptions.orgId],
            set: { plan, billingMode: "onetime", status: "active", currentPeriodEnd: periodEnd, updatedAt: new Date() },
          });

        await db.update(organizations).set({ plan }).where(eq(organizations.id, orgId));

      } else if (eventType === "subscription.charged") {
        const periodEnd = new Date();
        if (billingMode === "yearly") periodEnd.setFullYear(periodEnd.getFullYear() + 1);
        else periodEnd.setMonth(periodEnd.getMonth() + 1);

        await db
          .insert(subscriptions)
          .values({
            orgId,
            plan,
            billingMode: billingMode as "monthly" | "yearly",
            status: "active",
            razorpaySubscriptionId: subEntity?.id,
            currentPeriodEnd: periodEnd,
          })
          .onConflictDoUpdate({
            target: [subscriptions.orgId],
            set: { plan, status: "active", currentPeriodEnd: periodEnd, razorpaySubscriptionId: subEntity?.id, updatedAt: new Date() },
          });

        await db.update(organizations).set({ plan }).where(eq(organizations.id, orgId));

      } else if (eventType === "subscription.cancelled") {
        await db
          .update(subscriptions)
          .set({ status: "cancelled", cancelledAt: new Date(), updatedAt: new Date() })
          .where(eq(subscriptions.orgId, orgId));
      }
    }
  } catch (e) {
    console.error("[billing/webhook] DB error processing event:", eventType, e instanceof Error ? e.message : e);
    // Return 200 to prevent Razorpay retries for DB errors — the event is logged.
    return c.json({ received: true, warning: "DB error — event logged but state update failed" });
  }

  return c.json({ received: true });
});

// ── Portal (current status) ──────────────────────────────────────
billingRouter.get("/portal", authMiddleware, async (c) => {
  const auth = c.get("auth");
  const [sub] = await db
    .select()
    .from(subscriptions)
    .where(eq(subscriptions.orgId, auth.orgId))
    .limit(1);

  return c.json({
    subscription: sub,
    manageUrl: sub?.razorpaySubscriptionId
      ? `https://dashboard.razorpay.com/app/subscriptions/${sub.razorpaySubscriptionId}`
      : null,
  });
});
