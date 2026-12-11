import { createCipheriv, createDecipheriv, createHash, randomBytes } from "crypto";
import { env } from "~/env";

const VERSION = "v1";
const CONTEXT = "usesend:secret-box:v1";

// Derives the 32-byte AES key: SECRET_ENCRYPTION_KEY (64 hex chars used as-is,
// any other string hashed), else SHA-256 of NEXTAUTH_SECRET + fixed context.
function getKey(): Buffer {
  const explicit = env.SECRET_ENCRYPTION_KEY;
  if (explicit) {
    if (/^[0-9a-fA-F]{64}$/.test(explicit)) {
      return Buffer.from(explicit, "hex");
    }
    return createHash("sha256").update(explicit).digest();
  }
  if (env.NEXTAUTH_SECRET) {
    return createHash("sha256")
      .update(`${CONTEXT}:${env.NEXTAUTH_SECRET}`)
      .digest();
  }
  throw new Error(
    "Cannot encrypt secrets: set SECRET_ENCRYPTION_KEY or NEXTAUTH_SECRET",
  );
}

/** Encrypts with AES-256-GCM → `v1:<iv>:<tag>:<ciphertext>` (base64 parts). */
export function encryptSecret(plain: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", getKey(), iv);
  const data = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [VERSION, iv, tag, data].map((p) =>
    typeof p === "string" ? p : p.toString("base64"),
  ).join(":");
}

/** Decrypts a value produced by encryptSecret; throws if malformed or tampered. */
export function decryptSecret(boxed: string): string {
  const parts = boxed.split(":");
  if (parts.length !== 4 || parts[0] !== VERSION) {
    throw new Error("Invalid secret format");
  }
  const [, iv, tag, data] = parts.map((p, i) =>
    i === 0 ? Buffer.alloc(0) : Buffer.from(p!, "base64"),
  ) as [Buffer, Buffer, Buffer, Buffer];
  const decipher = createDecipheriv("aes-256-gcm", getKey(), iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(data), decipher.final()]).toString(
    "utf8",
  );
}
