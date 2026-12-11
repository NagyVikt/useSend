import { createHmac } from "crypto";
import { describe, expect, it } from "vitest";
import { verifySvixSignature } from "./svix-verify";

const keyBytes = Buffer.from("super-secret-key-bytes-1234567890");
const secret = `whsec_${keyBytes.toString("base64")}`;
const id = "msg_2abc";
const now = 1_700_000_000_000;
const ts = String(Math.floor(now / 1000));
const body = JSON.stringify({ type: "email.sent", data: { email_id: "e1" } });
const sign = (i = id, t = ts, b = body) =>
  createHmac("sha256", keyBytes).update(`${i}.${t}.${b}`).digest("base64");

const check = (over: Partial<Parameters<typeof verifySvixSignature>[0]> = {}) =>
  verifySvixSignature({
    secret,
    rawBody: body,
    headers: { id, timestamp: ts, signature: `v1,${sign()}` },
    now,
    ...over,
  });

describe("verifySvixSignature", () => {
  it("accepts a valid signature", () => {
    expect(check()).toBe(true);
  });

  it("accepts when one of several signatures matches", () => {
    expect(
      check({
        headers: {
          id,
          timestamp: ts,
          signature: `v1,${Buffer.from("nope").toString("base64")} v1,${sign()}`,
        },
      }),
    ).toBe(true);
  });

  it("rejects a tampered body", () => {
    expect(check({ rawBody: body + " " })).toBe(false);
  });

  it("rejects a wrong secret", () => {
    expect(
      check({ secret: `whsec_${Buffer.from("other").toString("base64")}` }),
    ).toBe(false);
  });

  it("rejects missing headers", () => {
    expect(
      check({ headers: { id: null, timestamp: ts, signature: `v1,${sign()}` } }),
    ).toBe(false);
    expect(
      check({ headers: { id, timestamp: ts, signature: undefined } }),
    ).toBe(false);
  });

  it("rejects non-v1 signature versions", () => {
    expect(
      check({ headers: { id, timestamp: ts, signature: `v2,${sign()}` } }),
    ).toBe(false);
  });

  it("rejects timestamps older or newer than 5 minutes", () => {
    const old = String(Math.floor(now / 1000) - 301);
    const future = String(Math.floor(now / 1000) + 301);
    for (const t of [old, future]) {
      expect(
        check({ headers: { id, timestamp: t, signature: `v1,${sign(id, t)}` } }),
      ).toBe(false);
    }
    const edge = String(Math.floor(now / 1000) - 299);
    expect(
      check({ headers: { id, timestamp: edge, signature: `v1,${sign(id, edge)}` } }),
    ).toBe(true);
  });
});
