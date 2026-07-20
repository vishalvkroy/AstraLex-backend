/**
 * Personalization route — APE style extraction.
 *
 * POST /api/personalization/extract
 * Accepts before/after edit pairs, runs fast_llm analysis,
 * returns concrete style rules. Non-fatal: returns empty rules on failure.
 * Gated by auth + rate limiter but NOT counted against daily AI quota
 * (it's background infrastructure, not a user-initiated document request).
 */

import { Hono } from "hono";
import { authMiddleware } from "../middleware/auth";
import { rateLimitMiddleware } from "../middleware/rateLimit";
import { proxyAIRequest } from "../services/aiProxy";

export const personalizationRouter = new Hono();

const VALID_PATTERN_TYPES = new Set(["vocabulary", "structure", "formatting", "legal_style"]);
const MAX_INPUT_PAIRS = 20;
const MAX_OUTPUT_RULES = 8;

personalizationRouter.post(
  "/extract",
  authMiddleware,
  rateLimitMiddleware("ai-route"),
  async (c) => {
    const auth = c.get("auth");

    let body: {
      editPairs: Array<{ original: string; edited: string }>;
      capability: string;
      docType?: string;
    };
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: "Invalid JSON body" }, 400);
    }

    if (!Array.isArray(body.editPairs) || !body.editPairs.length) {
      return c.json({ rules: [] });
    }

    const pairs = body.editPairs
      .filter((p) => p.original && p.edited && p.original !== p.edited)
      .slice(0, MAX_INPUT_PAIRS);

    if (!pairs.length) return c.json({ rules: [] });

    const pairsText = pairs
      .map((p, i) =>
        `[Edit ${i + 1}]\nBefore: ${p.original.slice(0, 400)}\nAfter:  ${p.edited.slice(0, 400)}`
      )
      .join("\n\n");

    const userPrompt = `Analyze these ${pairs.length} before/after edits to legal documents and extract concrete style preferences.

${pairsText}

Return JSON: {"rules":[{"rule":"...","patternType":"vocabulary|structure|formatting|legal_style","confidence":0.5-0.95}]}

Rules must be specific and actionable (e.g. "Use 'petitioner' not 'applicant'", "Start bail applications with full section citation"). Max ${MAX_OUTPUT_RULES} rules. Skip obvious typo corrections; focus on deliberate stylistic choices.`;

    try {
      const result = await proxyAIRequest(auth.orgId, auth.userId, {
        capability: "field_extraction" as never,
        prompt: {
          system:
            "You are a legal writing style analyzer. Extract actionable style preferences from document edits. Return ONLY valid JSON — no markdown, no explanation.",
          user: userPrompt,
        },
        options: { temperature: 0.1, maxTokens: 800, jsonMode: true },
        context: { language: "en" as "en", script: "unicode" as "unicode" },
      });

      let rules: Array<{ rule: string; patternType: string; confidence: number }> = [];
      try {
        const parsed = JSON.parse(result.text) as { rules?: typeof rules };
        rules = (parsed.rules ?? [])
          .filter((r) => r.rule && VALID_PATTERN_TYPES.has(r.patternType))
          .map((r) => ({
            rule: String(r.rule).slice(0, 200),
            patternType: r.patternType,
            confidence: Math.min(0.95, Math.max(0.3, Number(r.confidence) || 0.5)),
          }))
          .slice(0, MAX_OUTPUT_RULES);
      } catch {
        // malformed JSON — return empty rules rather than failing
      }

      return c.json({ rules });
    } catch (e) {
      console.error("[personalization/extract]", e instanceof Error ? e.message : e);
      return c.json({ rules: [] });
    }
  },
);
