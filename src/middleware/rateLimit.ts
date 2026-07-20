import type { Context, Next } from "hono";
import { Ratelimit } from "@upstash/ratelimit";
import { redis } from "../lib/redis";

// Sliding window limits — requests per minute per org (or IP for unauthed routes).
const LIMITS: Record<string, number> = {
  "ai-route":         60,
  "transcribe":       12,
  "ocr-analyze":      30,
  "ocr-batch-status": 60,
  "billing":          10,
  "auth":             20,
  "semantic-cache":  300,
  "default":         120,
};

// One Ratelimit instance per bucket — created lazily, reused across requests.
const limiters = new Map<string, Ratelimit>();

function getLimiter(bucket: string): Ratelimit {
  if (!limiters.has(bucket)) {
    limiters.set(bucket, new Ratelimit({
      redis,
      limiter: Ratelimit.slidingWindow(LIMITS[bucket] ?? LIMITS["default"]!, "1 m"),
      prefix:  `rl:${bucket}`,
    }));
  }
  return limiters.get(bucket)!;
}

export function rateLimitMiddleware(bucket = "default") {
  return async (c: Context, next: Next) => {
    const auth = c.get("auth");
    // Authenticated: key on orgId. Unauthed (login/register): key on IP.
    const identifier = auth?.orgId ?? c.req.header("x-forwarded-for") ?? "anon";

    const { success, remaining, reset } = await getLimiter(bucket).limit(identifier);

    c.header("X-RateLimit-Remaining", String(remaining));
    c.header("X-RateLimit-Reset",     String(reset));

    if (!success) {
      return c.json({ error: "Rate limit exceeded. Please slow down." }, 429);
    }

    return next();
  };
}
