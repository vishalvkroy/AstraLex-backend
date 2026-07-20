/**
 * Auth routes — email+password registration and login.
 *
 * POST /api/auth/register  → create account
 * POST /api/auth/login     → sign in, returns JWT
 * GET  /api/auth/me        → current user context
 * POST /api/auth/sync      → legacy Clerk compat (kept for migration)
 */

import { Hono } from "hono";
import { sign } from "hono/jwt";
import { scrypt, randomBytes, timingSafeEqual } from "crypto";
import { promisify } from "util";
import { db } from "../db/client";
import { organizations, users, subscriptions } from "../db/schema";
import { eq } from "drizzle-orm";
import { authMiddleware } from "../middleware/auth";
import { rateLimitMiddleware } from "../middleware/rateLimit";

const scryptAsync = promisify(scrypt);

// Fail fast at startup — never fall back to a known weak secret.
if (!process.env.KEY_VAULT_SECRET) {
  throw new Error(
    "KEY_VAULT_SECRET env var is required. Set it in .env before starting the server."
  );
}
const JWT_SECRET = process.env.KEY_VAULT_SECRET;
const JWT_TTL_DAYS = 30;

// Basic email format — prevents empty slugs and DB constraint issues.
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16).toString("hex");
  const buf = (await scryptAsync(password, salt, 64)) as Buffer;
  return `${buf.toString("hex")}.${salt}`;
}

async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [hash, salt] = stored.split(".");
  if (!hash || !salt) return false;
  const buf = (await scryptAsync(password, salt, 64)) as Buffer;
  const storedBuf = Buffer.from(hash, "hex");
  return buf.length === storedBuf.length && timingSafeEqual(buf, storedBuf);
}

function issueToken(userId: string, orgId: string, role: string): Promise<string> {
  const exp = Math.floor(Date.now() / 1000) + JWT_TTL_DAYS * 24 * 3600;
  return sign({ sub: userId, orgId, role, iss: "astra-lex", exp }, JWT_SECRET);
}

export const authRouter = new Hono();

// ── Register ────────────────────────────────────────────────────
authRouter.post("/register", rateLimitMiddleware("auth"), async (c) => {
  const { email, password, name } = await c.req.json<{ email: string; password: string; name?: string }>();

  if (!email || !password)     return c.json({ error: "email and password required" }, 400);
  if (!EMAIL_RE.test(email))   return c.json({ error: "Invalid email address" }, 400);
  if (password.length < 8)     return c.json({ error: "Password must be at least 8 characters" }, 400);
  if (password.length > 1024)  return c.json({ error: "Password too long" }, 400);

  const existing = await db.select().from(users).where(eq(users.email, email.toLowerCase())).limit(1);
  if (existing[0]) return c.json({ error: "An account with this email already exists" }, 409);

  const passwordHash = await hashPassword(password);
  const localPart = email.split("@")[0]!.toLowerCase().replace(/[^a-z0-9]/g, "") || "user";
  const slug = `${localPart}-${Date.now().toString(36)}`;

  // All three inserts in a single transaction — no partial accounts created on failure.
  const { createdUser } = await db.transaction(async (tx) => {
    const [org] = await tx.insert(organizations).values({
      name: name || email,
      slug,
      plan: "free",
      billingMode: "monthly",
    }).returning();

    const [createdUser] = await tx.insert(users).values({
      orgId: org!.id,
      email: email.toLowerCase(),
      passwordHash,
      name: name ?? null,
      role: "owner",
    }).returning();

    const thirtyDaysOut = new Date(Date.now() + 30 * 24 * 3600 * 1000);
    await tx.insert(subscriptions).values({
      orgId: org!.id,
      plan: "free",
      billingMode: "monthly",
      status: "active",
      seats: 1,
      currentPeriodEnd: thirtyDaysOut,
    });

    return { createdUser: createdUser! };
  });

  const token = await issueToken(createdUser.id, createdUser.orgId, createdUser.role);
  return c.json({ token, user: { id: createdUser.id, email: createdUser.email, name: createdUser.name, role: createdUser.role } }, 201);
});

// ── Login ────────────────────────────────────────────────────────
authRouter.post("/login", rateLimitMiddleware("auth"), async (c) => {
  const { email, password } = await c.req.json<{ email: string; password: string }>();
  if (!email || !password)    return c.json({ error: "email and password required" }, 400);
  // Cap password length before scrypt (prevents DoS via huge inputs to the hash function).
  if (password.length > 1024) return c.json({ error: "Invalid email or password" }, 401);

  const [user] = await db.select().from(users).where(eq(users.email, email.toLowerCase())).limit(1);
  if (!user?.passwordHash) return c.json({ error: "Invalid email or password" }, 401);

  const ok = await verifyPassword(password, user.passwordHash);
  if (!ok) return c.json({ error: "Invalid email or password" }, 401);

  const token = await issueToken(user.id, user.orgId, user.role);
  return c.json({ token, user: { id: user.id, email: user.email, name: user.name, role: user.role } });
});

// ── Me ───────────────────────────────────────────────────────────
authRouter.get("/me", authMiddleware, async (c) => {
  const auth = c.get("auth");
  const [user] = await db.select().from(users).where(eq(users.id, auth.userId)).limit(1);
  if (!user) return c.json({ error: "Not found" }, 404);
  const [org, sub] = await Promise.all([
    db.select().from(organizations).where(eq(organizations.id, user.orgId)).limit(1).then((r) => r[0]),
    db.select().from(subscriptions).where(eq(subscriptions.orgId, user.orgId)).limit(1).then((r) => r[0]),
  ]);
  return c.json({ user, org, subscription: sub });
});

// ── Sync (legacy Clerk compat) ───────────────────────────────────
authRouter.post("/sync", authMiddleware, async (c) => {
  const auth = c.get("auth");
  const [user] = await db.select().from(users).where(eq(users.id, auth.userId)).limit(1);
  if (!user) return c.json({ error: "Not found" }, 404);
  const [org, sub] = await Promise.all([
    db.select().from(organizations).where(eq(organizations.id, user.orgId)).limit(1).then((r) => r[0]),
    db.select().from(subscriptions).where(eq(subscriptions.orgId, user.orgId)).limit(1).then((r) => r[0]),
  ]);
  return c.json({ org, user, subscription: sub });
});
