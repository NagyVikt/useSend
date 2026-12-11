import { createHmac, timingSafeEqual } from "crypto";

export const SVIX_TOLERANCE_SECONDS = 5 * 60;

export type SvixHeaders = {
  id: string | null | undefined;
  timestamp: string | null | undefined;
  signature: string | null | undefined;
};

/**
 * Verifies a Svix (Resend) webhook signature without a dependency.
 * Signed content is `${id}.${timestamp}.${rawBody}`, HMAC-SHA256 keyed with the
 * base64-decoded part of `whsec_<base64>`; the header carries space-separated
 * `v1,<base64>` entries. Rejects timestamps more than 5 minutes off `now`.
 */
export function verifySvixSignature(params: {
  secret: string;
  rawBody: string;
  headers: SvixHeaders;
  now?: number; // ms since epoch
}): boolean {
  const { secret, rawBody, headers } = params;
  const { id, timestamp, signature } = headers;
  if (!secret || !id || !timestamp || !signature) return false;

  if (!/^\d+$/.test(timestamp)) return false;
  const nowSeconds = Math.floor((params.now ?? Date.now()) / 1000);
  if (Math.abs(nowSeconds - Number(timestamp)) > SVIX_TOLERANCE_SECONDS) {
    return false;
  }

  const key = Buffer.from(
    secret.startsWith("whsec_") ? secret.slice(6) : secret,
    "base64",
  );
  const expected = createHmac("sha256", key)
    .update(`${id}.${timestamp}.${rawBody}`)
    .digest();

  for (const entry of signature.split(" ")) {
    const [version, value] = entry.split(",");
    if (version !== "v1" || !value) continue;
    const given = Buffer.from(value, "base64");
    if (given.length === expected.length && timingSafeEqual(given, expected)) {
      return true;
    }
  }
  return false;
}
