/**
 * Image preprocessing for OCR — runs locally before sending to any vision model.
 * Dramatically improves accuracy on dirty/faded/handwritten documents.
 *
 * Pipeline (per page type):
 *   typed     → greyscale → normalize → sharpen(mild)
 *   handwritten/mixed → greyscale → normalize → contrast boost → sharpen(strong) → denoise
 */

import sharp from "sharp";

export type PageType = "typed" | "handwritten" | "mixed";

export type PreprocessResult = {
  imageBase64: string;   // processed image, base64 (JPEG)
  imageMimeType: "image/jpeg";
  wasProcessed: boolean; // false if Sharp failed and original was returned
};

/**
 * Preprocess a base64 image for OCR.
 * Returns the preprocessed image as base64 JPEG.
 * On any Sharp error, returns the original image unchanged so OCR still proceeds.
 */
export async function preprocessForOcr(
  imageBase64: string,
  pageType: PageType = "mixed",
): Promise<PreprocessResult> {
  try {
    const inputBuffer = Buffer.from(imageBase64, "base64");

    let pipeline = sharp(inputBuffer)
      .greyscale()         // collapse colour channels — reduces noise, improves contrast detection
      .normalize();        // stretch histogram to [0, 255] — lifts faded/yellowed documents

    if (pageType === "handwritten" || pageType === "mixed") {
      // Stronger pipeline for dirty/handwritten
      pipeline = pipeline
        .linear(1.4, -20)  // contrast boost: multiply by 1.4, shift brightness down
        .sharpen({ sigma: 1.5, m1: 1.5, m2: 0.5 }) // edge-enhance ink strokes
        .median(1);         // 1-pixel median filter removes salt-and-pepper noise
    } else {
      // Lighter pipeline for typed — just clarity
      pipeline = pipeline
        .sharpen({ sigma: 0.8, m1: 1.0, m2: 0.3 });
    }

    const outputBuffer = await pipeline
      .jpeg({ quality: 92 })   // JPEG for smaller payload; quality 92 preserves fine strokes
      .toBuffer();

    return {
      imageBase64: outputBuffer.toString("base64"),
      imageMimeType: "image/jpeg",
      wasProcessed: true,
    };
  } catch (e) {
    console.warn("[imagePreprocess] Sharp failed, using original:", e instanceof Error ? e.message : e);
    return {
      imageBase64,
      imageMimeType: "image/jpeg",
      wasProcessed: false,
    };
  }
}
