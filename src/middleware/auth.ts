import { verify } from "hono/jwt";
import type { Context, Next } from "hono";
import { db } from "../db/client";
import { users, organizations } from "../db/schema";
import { eq } from "drizzle-orm";

const JWT_SECRET = process.env.KEY_VAULT_SECRET ?? "dev-secret-change-me";

export type AuthContext = {
  userId: string;
  orgId: string;
  role: string;
  plan: string;
  // kept for legacy compat — same value as userId for non-Clerk accounts
  clerkUserId: string;
};

declare module "hono" {
  interface ContextVariableMap {
    auth: AuthContext;
  }
}

export async function authMiddleware(c: Context, next: Next) {
  const authHeader = c.req.header("Authorization");
  if (!authHeader?.startsWith("Bearer ")) {
    return c.json({ error: "Unauthorized" }, 401);
  }

  const token = authHeader.slice(7);

  try {
    const payload = await verify(token, JWT_SECRET, "HS256") as {
      sub: string;
      orgId: string;
      role: string;
      iss?: string;
    };

    if (payload.iss !== "astra-lex") {
      return c.json({ error: "Invalid token issuer" }, 401);
    }

    // Resolve current plan from DB (single query)
    const [row] = await db
      .select({ plan: organizations.plan })
      .from(users)
      .innerJoin(organizations, eq(organizations.id, users.orgId))
      .where(eq(users.id, payload.sub))
      .limit(1);

    c.set("auth", {
      userId:      payload.sub,
      orgId:       payload.orgId,
      role:        payload.role ?? "member",
      plan:        row?.plan ?? "free",
      clerkUserId: payload.sub,
    });

    return next();
  } catch {
    return c.json({ error: "Invalid or expired token" }, 401);
  }
}

/** Only org owner or admin may proceed */
export async function requireAdmin(c: Context, next: Next) {
  const auth = c.get("auth");
  if (auth.role === "member") {
    return c.json({ error: "Admin access required" }, 403);
  }
  return next();
}
