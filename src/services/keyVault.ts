/**
 * Server-side key vault.
 * Encrypts/decrypts AI provider keys with AES-256-GCM using KEY_VAULT_SECRET.
 * Keys are never returned to the client — only used server-side for AI proxying.
 */

const ALGO = "AES-GCM";
const KEY_LEN = 256;

async function deriveKey(): Promise<CryptoKey> {
  const raw = Buffer.from(process.env.KEY_VAULT_SECRET!, "hex");
  return crypto.subtle.importKey("raw", raw, { name: ALGO, length: KEY_LEN }, false, ["encrypt", "decrypt"]);
}

export async function encryptKey(plaintext: string): Promise<string> {
  const key = await deriveKey();
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const enc = new TextEncoder();
  const ciphertext = await crypto.subtle.encrypt({ name: ALGO, iv }, key, enc.encode(plaintext));
  // iv:ciphertext — both base64
  return `${Buffer.from(iv).toString("base64")}:${Buffer.from(ciphertext).toString("base64")}`;
}

export async function decryptKey(stored: string): Promise<string> {
  const [ivB64, ctB64] = stored.split(":");
  if (!ivB64 || !ctB64) throw new Error("Malformed vault entry");
  const key = await deriveKey();
  const iv = Buffer.from(ivB64, "base64");
  const ct = Buffer.from(ctB64, "base64");
  const plain = await crypto.subtle.decrypt({ name: ALGO, iv }, key, ct);
  return new TextDecoder().decode(plain);
}

export async function hashKey(k: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(k));
  return Buffer.from(buf).toString("hex");
}
