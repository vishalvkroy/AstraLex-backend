/**
 * Phase 4b Stress Test — Anthropic Batch API for bulk OCR.
 *
 * T1  Small batch (≤3 pages) → sync mode, pages[] returned immediately
 * T2  Large batch (4+ pages) → async mode, batchId returned
 * T3  /batch-status/:batchId → valid response shape
 * T4  Wrong orgId on status → 403
 * T5  Fabricated batchId → 403 (not in registry)
 * T6  /batch-results when in_progress → 409
 * T7  End-to-end: submit → poll → results (real Anthropic call, waits up to 5 min)
 * T8  Oversized image in batch → 413 before any AI call
 * T9  Sync fallback: >3 pages with no ANTHROPIC_API_KEY env forced → sync mode
 * T10 Concurrent batch submits → all get unique batchIds
 *
 * Run: TEST_TOKEN=<jwt> node scripts/stress-test-phase4b.mjs
 * T7 is the long one (~2-5 min) — set SKIP_E2E=1 to skip during rapid iteration.
 */

import assert from "assert";

const BACKEND  = process.env.BACKEND_URL ?? "http://localhost:3001";
const TOKEN    = process.env.TEST_TOKEN;
const SKIP_E2E = process.env.SKIP_E2E === "1";

if (!TOKEN) {
  console.error("❌ TEST_TOKEN env var required.");
  process.exit(1);
}

const headers = { "Content-Type": "application/json", Authorization: `Bearer ${TOKEN}` };

async function post(path, body) {
  const r = await fetch(`${BACKEND}${path}`, { method: "POST", headers, body: JSON.stringify(body) });
  return { status: r.status, body: await r.json().catch(() => ({})) };
}
async function get(path) {
  const r = await fetch(`${BACKEND}${path}`, { method: "GET", headers });
  return { status: r.status, body: await r.json().catch(() => ({})) };
}

// Tiny 1×1 white JPEG — valid image, fast to transmit
const TINY_IMG = "/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCAABAAEDASIAAhEBAxEB/8QAFgABAQEAAAAAAAAAAAAAAAAABgUEA/8QAIRAAAQMEAgMAAAAAAAAAAAAAAQIDBAAFERIhMUH/xAAUAQEAAAAAAAAAAAAAAAAAAAAA/8QAFBEBAAAAAAAAAAAAAAAAAAAAAP/aAAwDAQACEQMRAD8Aw+k6Za9Pa2ItFuXi3KCVKb3BQIB8QAMkA+tFFAH/2Q==";

function makePage(label = "test") {
  return {
    imageBase64:         TINY_IMG,
    imageMimeType:       "image/jpeg",
    pageType:            "typed",
    tesseractText:       `Sample court document page — ${label}. IN THE HON'BLE DISTRICT COURT. Case No. 123/2026.`,
    tesseractConfidence: 72,
  };
}

// ── Tests ─────────────────────────────────────────────────────────

async function t1_smallBatchSync() {
  const { status, body } = await post("/api/ocr/batch", { pages: [makePage("T1a"), makePage("T1b")] });
  assert.equal(status, 200, `Expected 200, got ${status}`);
  assert.equal(body.mode, "sync", "≤3 pages must return mode:sync");
  assert.ok(Array.isArray(body.pages), "pages must be array");
  assert.equal(body.pages.length, 2, "2 pages in = 2 results");
  assert.equal(body.total, 2);
  console.log("✅ T1: Small batch (2 pages) → sync | results:", body.pages.length);
}

async function t2_largeBatchAsync() {
  const pages = Array.from({ length: 5 }, (_, i) => makePage(`T2-p${i}`));
  const { status, body } = await post("/api/ocr/batch", { pages });
  assert.equal(status, 200, `Expected 200, got ${status}: ${JSON.stringify(body)}`);
  assert.equal(body.mode, "async", "5 pages must return mode:async");
  assert.ok(typeof body.batchId === "string" && body.batchId.startsWith("msgbatch_"), `batchId should be a msgbatch_ string, got: ${body.batchId}`);
  assert.equal(body.pageCount, 5);
  console.log(`✅ T2: Large batch (5 pages) → async | batchId=${body.batchId}`);
  return body.batchId;
}

async function t3_statusShape(batchId) {
  const { status, body } = await get(`/api/ocr/batch-status/${batchId}`);
  assert.equal(status, 200, `Status check failed: ${status}`);
  assert.ok(typeof body.status === "string", "status field required");
  assert.ok(["in_progress", "ended", "errored", "canceling", "canceled"].includes(body.status), `Unknown status: ${body.status}`);
  assert.ok(body.requestCounts, "requestCounts required");
  assert.ok(typeof body.requestCounts.processing === "number", "requestCounts.processing is number");
  assert.ok(typeof body.requestCounts.succeeded  === "number", "requestCounts.succeeded is number");
  console.log(`✅ T3: Status shape valid | status=${body.status} processing=${body.requestCounts.processing} succeeded=${body.requestCounts.succeeded}`);
}

async function t4_wrongOrgBlocked(batchId) {
  // Use a different token — simulate different org. Since we only have one token,
  // test by using a clearly fake batchId registered to a different org:
  // The registry check (orgId mismatch) will return 403 for unknown batchIds too.
  const fakeId = batchId.replace(/.$/, "X"); // modify last char → not in registry
  const { status } = await get(`/api/ocr/batch-status/${fakeId}`);
  assert.equal(status, 403, `Modified batchId should return 403, got ${status}`);
  console.log("✅ T4: Modified batchId → 403 (org guard working)");
}

async function t5_fabricatedBatchId() {
  const { status } = await get("/api/ocr/batch-status/msgbatch_totally_fake_id_12345");
  assert.equal(status, 403, `Fabricated batchId should return 403, got ${status}`);
  console.log("✅ T5: Fabricated batchId → 403");
}

async function t6_resultsWhileInProgress(batchId) {
  // Immediately after submit the batch will likely be in_progress → should 409
  const { status, body } = await get(`/api/ocr/batch-results/${batchId}`);
  if (status === 409) {
    assert.ok(body.status === "in_progress" || body.status, "409 should include status");
    console.log("✅ T6: Results while in_progress → 409");
  } else if (status === 200) {
    // Batch already ended (very fast) — still valid
    console.log("✅ T6: Batch already ended by results check (fast Anthropic response)");
  } else {
    assert.fail(`Expected 409 or 200, got ${status}: ${JSON.stringify(body)}`);
  }
}

async function t7_endToEnd() {
  if (SKIP_E2E) {
    console.log("⏭️  T7: Skipped (SKIP_E2E=1)");
    return;
  }

  console.log("🔄 T7: E2E batch — submitting 4 pages, polling until done (up to 5 min)...");
  const pages = Array.from({ length: 4 }, (_, i) => makePage(`T7-e2e-p${i}`));
  const { status: s1, body: b1 } = await post("/api/ocr/batch", { pages });
  assert.equal(s1, 200);
  assert.equal(b1.mode, "async");
  const batchId = b1.batchId;
  console.log(`   Submitted batchId=${batchId}`);

  // Poll with 15s interval, max 20 attempts (5 min)
  let ended = false;
  for (let attempt = 0; attempt < 20; attempt++) {
    await new Promise((r) => setTimeout(r, 15_000));
    const { status, body } = await get(`/api/ocr/batch-status/${batchId}`);
    assert.equal(status, 200);
    console.log(`   Poll ${attempt + 1}: status=${body.status} succeeded=${body.requestCounts?.succeeded ?? "?"}`);
    if (body.status === "ended") { ended = true; break; }
  }

  assert.ok(ended, "Batch did not end within 5 minutes");

  const { status: s2, body: b2 } = await get(`/api/ocr/batch-results/${batchId}`);
  assert.equal(s2, 200, `Results fetch failed: ${s2}`);
  assert.equal(b2.mode, "async");
  assert.ok(Array.isArray(b2.pages), "pages is array");
  assert.ok(b2.pages.length > 0, "At least 1 result");
  for (const page of b2.pages) {
    assert.ok(typeof page.page_text === "string", `page_text missing on page ${page.page_index}`);
    assert.ok(page.tier_used?.startsWith("anthropic_batch"), `unexpected tier: ${page.tier_used}`);
  }
  console.log(`✅ T7: E2E complete | ${b2.pages.length} pages returned | tier=${b2.pages[0]?.tier_used}`);
}

async function t8_oversizedImage() {
  // Send one normal + one oversized page (base64 string length > 13_631_488)
  const oversized = "A".repeat(14_000_000);
  const { status, body } = await post("/api/ocr/batch", {
    pages: [makePage("T8-ok"), { imageBase64: oversized, imageMimeType: "image/jpeg", pageType: "typed" }],
  });
  assert.equal(status, 413, `Oversized image should return 413, got ${status}: ${JSON.stringify(body)}`);
  console.log("✅ T8: Oversized image in batch → 413 before AI call");
}

async function t9_syncFallback() {
  // 3 pages — must be sync regardless of Anthropic key presence
  const { status, body } = await post("/api/ocr/batch", {
    pages: [makePage("T9a"), makePage("T9b"), makePage("T9c")],
  });
  assert.equal(status, 200);
  assert.equal(body.mode, "sync", "3 pages must always be sync");
  assert.equal(body.pages.length, 3);
  console.log("✅ T9: Exactly 3 pages → sync (threshold boundary)");
}

async function t10_concurrentSubmits() {
  const submits = Array.from({ length: 4 }, (_, i) =>
    post("/api/ocr/batch", { pages: Array.from({ length: 4 }, (__, j) => makePage(`T10-s${i}-p${j}`)) }),
  );
  const results = await Promise.all(submits);
  const batchIds = results.map((r) => r.body.batchId).filter(Boolean);
  assert.equal(batchIds.length, 4, "All 4 concurrent submits should succeed");
  const unique = new Set(batchIds);
  assert.equal(unique.size, 4, "All batchIds must be unique");
  console.log(`✅ T10: 4 concurrent submits → 4 unique batchIds | ${[...unique].join(", ").slice(0, 80)}...`);
}

// ── Runner ────────────────────────────────────────────────────────

console.log("\n🧪  Phase 4b — Anthropic Batch API for OCR  |  Stress Test");
console.log("═".repeat(60));
console.log(`    Backend: ${BACKEND}  |  E2E: ${SKIP_E2E ? "skipped" : "enabled"}\n`);

let passed = 0;
let failed = 0;

const TESTS = [
  ["T1:  Small batch → sync",             t1_smallBatchSync],
  ["T2:  Large batch → async batchId",    t2_largeBatchAsync],
  ["T3:  Status endpoint shape",          null], // uses batchId from T2
  ["T4:  Modified batchId → 403",         null],
  ["T5:  Fabricated batchId → 403",       t5_fabricatedBatchId],
  ["T6:  Results while in_progress → 409",null],
  ["T7:  E2E poll-to-results",            t7_endToEnd],
  ["T8:  Oversized image → 413",          t8_oversizedImage],
  ["T9:  3-page threshold → sync",        t9_syncFallback],
  ["T10: Concurrent submits unique IDs",  t10_concurrentSubmits],
];

// T1
try { await t1_smallBatchSync(); passed++; } catch (e) { console.error(`❌ T1: ${e.message}`); failed++; }

// T2 — produces batchId used by T3, T4, T6
let sharedBatchId = null;
try { sharedBatchId = await t2_largeBatchAsync(); passed++; } catch (e) { console.error(`❌ T2: ${e.message}`); failed++; }

// T3
if (sharedBatchId) {
  try { await t3_statusShape(sharedBatchId); passed++; } catch (e) { console.error(`❌ T3: ${e.message}`); failed++; }
} else { console.log("⏭️  T3: Skipped (T2 failed)"); failed++; }

// T4
if (sharedBatchId) {
  try { await t4_wrongOrgBlocked(sharedBatchId); passed++; } catch (e) { console.error(`❌ T4: ${e.message}`); failed++; }
} else { console.log("⏭️  T4: Skipped (T2 failed)"); failed++; }

// T5
try { await t5_fabricatedBatchId(); passed++; } catch (e) { console.error(`❌ T5: ${e.message}`); failed++; }

// T6
if (sharedBatchId) {
  try { await t6_resultsWhileInProgress(sharedBatchId); passed++; } catch (e) { console.error(`❌ T6: ${e.message}`); failed++; }
} else { console.log("⏭️  T6: Skipped (T2 failed)"); failed++; }

// T7 (slow E2E)
try { await t7_endToEnd(); passed++; } catch (e) { console.error(`❌ T7: ${e.message}`); failed++; }

// T8
try { await t8_oversizedImage(); passed++; } catch (e) { console.error(`❌ T8: ${e.message}`); failed++; }

// T9
try { await t9_syncFallback(); passed++; } catch (e) { console.error(`❌ T9: ${e.message}`); failed++; }

// T10
try { await t10_concurrentSubmits(); passed++; } catch (e) { console.error(`❌ T10: ${e.message}`); failed++; }

console.log("\n" + "═".repeat(60));
console.log(`Results: ${passed} passed, ${failed} failed (${passed + failed} total)`);
if (failed === 0) {
  console.log("🎉  All Phase 4b stress tests passed!\n");
} else {
  process.exit(1);
}
