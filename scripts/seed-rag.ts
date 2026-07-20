import "./src/env";
import { seedPlatformChunks, ensureRagSchema } from "./src/services/rag";

async function run() {
  console.log("Ensuring RAG schema...");
  await ensureRagSchema();
  console.log("Seeding platform chunks (this embeds via Gemini — ~30s)...");
  const stats = await seedPlatformChunks();
  console.log("✅ Seeding complete:", stats);
  process.exit(0);
}

run().catch((e) => { console.error("❌", e); process.exit(1); });
