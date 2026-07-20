/**
 * OcrVocabCorrector — server-side text normalization for OCR pipeline.
 *
 * Two entry points:
 *   cleanTesseractHint(text)  — aggressive clean of Tesseract output before
 *                               embedding as AI prompt context (reduces AI confusion).
 *   applyOcrCorrections(text) — light post-pass for Tier 0 direct Tesseract result
 *                               (Tier 1/2 AI paths are trusted; no post-pass there).
 *
 * Differs from voice LegalVocabCorrector: targets OCR character-shape confusions
 * and Devanagari spacing artifacts, NOT STT homophones.
 */

type Replacement = string | ((...args: string[]) => string);

// ── Universal OCR corrections ──────────────────────────────────────
// Safe to apply anywhere — fix scanner artifacts, not document content.

const UNIVERSAL_OCR: [RegExp, Replacement][] = [
  // ── Devanagari spacing artifacts ──
  [/\s+।/g,              "।"],                                           // space before danda
  [/।\s{2,}/g,           "। "],                                          // double space after danda
  [/\n{3,}/g,            "\n\n"],                                        // collapse blank lines

  // ── OCR character confusions in legal abbreviations ──
  // These are safe: no English word shares these shapes in legal context.
  [/\bF\.?[Ii1]\.?R\.?\b/g,                              "FIR"],
  [/\b[Il1]\.?P\.?C\.?\b/g,                              "IPC"],
  [/\bCr\.?\.?P\.?\.?C\.?\b/gi,                          "Cr.P.C."],
  [/\bBN\.?S\.?S\.?\b/gi,                                "BNSS"],
  [/\bS\.?H\.?\.?O\.?\b/gi,                              "S.H.O."],

  // ── Honorific OCR variants ──
  [/\bHon\s+'?\s*ble\b/gi,                               "Hon'ble"],    // space near apostrophe
  [/\bH0n'ble\b/gi,                                      "Hon'ble"],    // zero instead of O

  // ── Section number patterns ──
  [/\bSec(?:tion)?\s*[.:]?\s*(\d+[A-Z]?)\b/gi,   (_, n: string) => `Section ${n.trim()}`],
  [/धारा\s{0,2}(\d+)/g,                            (_, n: string) => `धारा ${n}`],

  // ── Common legal term OCR typos ──
  [/\bpetioner\b/gi,     "petitioner"],
  [/\bpetionar\b/gi,     "petitioner"],
  [/\brespondant\b/gi,   "respondent"],
  [/\baffidabet\b/gi,    "affidavit"],
  [/\baffidavid\b/gi,    "affidavit"],
  [/\bdeponant\b/gi,     "deponent"],

  // ── Punctuation ──
  [/\s{2,}/g,            " "],                                           // collapse spaces
];

// ── Hint-only corrections (aggressive artifact removal) ────────────
// Only applied to Tesseract text embedded as AI context hint.
// Removes scanner noise that would confuse the AI.

const HINT_ONLY: [RegExp, Replacement][] = [
  // Strip control chars Tesseract emits (form-feed, vertical tab, backspace)
  [/[\x0C\x0B\x08]/g,                     " "],
  // Tesseract diagnostic header lines
  [/^Estimated.*\n/gim,                    ""],
  [/^Image DPI.*\n/gim,                    ""],
  // Repeating garbage chars from failed OCR regions
  [/[|]{3,}/g,                             "[ILLEGIBLE]"],
  [/[■□▪▫●]{3,}/g,                         "[ILLEGIBLE]"],
  // Long runs of non-alphanumeric/non-Devanagari chars
  [/[^a-zA-Zऀ-ॿ\d\s।,.;:()\-'"[\]]+/g,   " "],
];

// ── Public API ─────────────────────────────────────────────────────

/**
 * Light post-pass for Tier 0 (direct Tesseract) output before returning to client.
 * Does NOT touch AI-tier output — the AI reads the image directly and is trusted.
 */
export function applyOcrCorrections(text: string): string {
  if (!text.trim()) return text;
  let t = text;
  for (const [pattern, replacement] of UNIVERSAL_OCR) {
    t = t.replace(pattern, replacement as string);
  }
  return t.trim();
}

/**
 * Aggressive clean of Tesseract output before embedding as AI prompt context.
 * Strips scanner noise so the AI isn't misled by Tesseract artifacts.
 */
export function cleanTesseractHint(text: string): string {
  if (!text.trim()) return text;
  let t = text;
  for (const [pattern, replacement] of HINT_ONLY) {
    t = t.replace(pattern, replacement as string);
  }
  for (const [pattern, replacement] of UNIVERSAL_OCR) {
    t = t.replace(pattern, replacement as string);
  }
  return t.trim();
}
