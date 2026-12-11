import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DomainStatus } from "@prisma/client";
import {
  ResendApiError,
  createResendDomain,
  createResendWebhook,
  deleteResendWebhook,
  deleteResendDomain,
  getResendDomain,
  mapResendDomainStatus,
  sendResendBatch,
  sendResendEmail,
  verifyResendDomain,
} from "./resend";

const fetchMock = vi.fn();
const reply = (status: number, body: unknown) =>
  fetchMock.mockResolvedValueOnce(new Response(JSON.stringify(body), { status }));

beforeEach(() => vi.stubGlobal("fetch", fetchMock));
afterEach(() => {
  fetchMock.mockReset();
  vi.unstubAllGlobals();
});

describe("resend client", () => {
  it("creates a domain and maps records", async () => {
    reply(201, {
      id: "d1",
      records: [
        { type: "MX", name: "send", value: "feedback-smtp.x", ttl: "Auto", status: "not_started", priority: 10 },
        { type: "CNAME", name: "k._domainkey", value: "k.dkim", ttl: "Auto", status: "pending" },
      ],
    });
    const r = await createResendDomain("re_key", "a.com", "eu-west-1");
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe("https://api.resend.com/domains");
    expect(init.headers.Authorization).toBe("Bearer re_key");
    expect(JSON.parse(init.body)).toEqual({ name: "a.com", region: "eu-west-1" });
    expect(r.id).toBe("d1");
    expect(r.records[0]).toMatchObject({ type: "MX", priority: "10", status: DomainStatus.NOT_STARTED });
    expect(r.records[1]).toMatchObject({ type: "CNAME", status: DomainStatus.PENDING });
  });

  it("gets, verifies and deletes a domain", async () => {
    reply(200, { id: "d1", status: "verified", records: [] });
    expect(await getResendDomain("k", "d1")).toEqual({ id: "d1", status: "verified", records: [] });
    reply(200, { id: "d1" });
    await verifyResendDomain("k", "d1");
    reply(200, { id: "d1" });
    await deleteResendDomain("k", "d1");
    expect(fetchMock.mock.calls.map((c) => `${c[1].method} ${c[0]}`)).toEqual([
      "GET https://api.resend.com/domains/d1",
      "POST https://api.resend.com/domains/d1/verify",
      "DELETE https://api.resend.com/domains/d1",
    ]);
  });

  it("sends an email with idempotency key and reply_to", async () => {
    reply(200, { id: "e1" });
    const r = await sendResendEmail("k", {
      from: "a@a.com", to: ["b@b.com"], subject: "s", html: "<p>x</p>",
      replyTo: ["r@a.com"], idempotencyKey: "idem-1",
    });
    expect(r).toEqual({ id: "e1" });
    const init = fetchMock.mock.calls[0]![1];
    expect(init.headers["Idempotency-Key"]).toBe("idem-1");
    const body = JSON.parse(init.body);
    expect(body.reply_to).toEqual(["r@a.com"]);
    expect(body.replyTo).toBeUndefined();
    expect(body.idempotencyKey).toBeUndefined();
  });

  it("sends a batch and rejects more than 100", async () => {
    reply(200, { data: [{ id: "1" }, { id: "2" }] });
    const p = { from: "a@a.com", to: ["b@b.com"], subject: "s", text: "t" };
    expect(await sendResendBatch("k", [p, p])).toEqual({ ids: ["1", "2"] });
    await expect(sendResendBatch("k", Array(101).fill(p))).rejects.toThrow(/at most 100/);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each([
    [422, "validation_error", false],
    [429, "rate_limit_exceeded", true],
    [500, "internal_server_error", true],
  ])("maps %i errors", async (status, name, retryable) => {
    reply(status, { name, message: "boom", statusCode: status });
    const err = await sendResendEmail("k", { from: "a", to: ["b"], subject: "s" }).catch((e) => e);
    expect(err).toBeInstanceOf(ResendApiError);
    expect(err).toMatchObject({ status, name, message: "boom", retryable });
  });

  it("maps statuses", () => {
    expect(mapResendDomainStatus("not_started")).toBe(DomainStatus.NOT_STARTED);
    expect(mapResendDomainStatus("pending")).toBe(DomainStatus.PENDING);
    expect(mapResendDomainStatus("verified")).toBe(DomainStatus.SUCCESS);
    expect(mapResendDomainStatus("failed")).toBe(DomainStatus.FAILED);
    expect(mapResendDomainStatus("temporary_failure")).toBe(DomainStatus.TEMPORARY_FAILURE);
    expect(mapResendDomainStatus("weird")).toBe(DomainStatus.PENDING);
  });

  it("creates and deletes a webhook", async () => {
    reply(201, { id: "w1", signing_secret: "whsec_x" });
    expect(await createResendWebhook("k", "https://x.dev/hook", ["email.sent"])).toEqual({
      id: "w1",
      signingSecret: "whsec_x",
    });
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe("https://api.resend.com/webhooks");
    expect(JSON.parse(init.body)).toEqual({ endpoint: "https://x.dev/hook", events: ["email.sent"] });
    reply(200, { id: "w1" });
    await deleteResendWebhook("k", "w1");
    expect(fetchMock.mock.calls[1]![1].method).toBe("DELETE");
    expect(fetchMock.mock.calls[1]![0]).toBe("https://api.resend.com/webhooks/w1");
  });

  it("maps webhook errors", async () => {
    reply(429, { name: "rate_limit_exceeded", message: "slow" });
    await expect(createResendWebhook("k", "u", [])).rejects.toMatchObject({ status: 429, retryable: true });
  });
});
