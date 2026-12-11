import { describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  env: { SECRET_ENCRYPTION_KEY: undefined as string | undefined, NEXTAUTH_SECRET: "test-secret" as string | undefined },
}));
vi.mock("~/env", () => ({ env: mocks.env }));

import { decryptSecret, encryptSecret } from "./secret-box";

describe("secret-box", () => {
  it("roundtrips", () => {
    expect(decryptSecret(encryptSecret("re_abc123"))).toBe("re_abc123");
  });

  it("uses a fresh IV per call", () => {
    expect(encryptSecret("x")).not.toBe(encryptSecret("x"));
  });

  it("detects tampered ciphertext and tag", () => {
    const [v, iv, tag, data] = encryptSecret("secret").split(":") as [string, string, string, string];
    const flip = (b64: string) => {
      const buf = Buffer.from(b64, "base64");
      buf[0] = buf[0]! ^ 0xff;
      return buf.toString("base64");
    };
    expect(() => decryptSecret([v, iv, tag, flip(data)].join(":"))).toThrow();
    expect(() => decryptSecret([v, iv, flip(tag), data].join(":"))).toThrow();
  });

  it("rejects malformed input", () => {
    expect(() => decryptSecret("nope")).toThrow("Invalid secret format");
  });

  it("works with SECRET_ENCRYPTION_KEY (hex and arbitrary) and fails when decrypted with another key", () => {
    mocks.env.SECRET_ENCRYPTION_KEY = "a".repeat(64);
    const boxed = encryptSecret("k");
    expect(decryptSecret(boxed)).toBe("k");
    mocks.env.SECRET_ENCRYPTION_KEY = "passphrase";
    expect(() => decryptSecret(boxed)).toThrow();
    expect(decryptSecret(encryptSecret("p"))).toBe("p");
    mocks.env.SECRET_ENCRYPTION_KEY = undefined;
  });

  it("throws when no key material exists", () => {
    mocks.env.NEXTAUTH_SECRET = undefined;
    expect(() => encryptSecret("x")).toThrow(/SECRET_ENCRYPTION_KEY or NEXTAUTH_SECRET/);
    mocks.env.NEXTAUTH_SECRET = "test-secret";
  });
});
