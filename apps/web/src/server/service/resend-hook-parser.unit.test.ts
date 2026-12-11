import { EmailStatus } from "@prisma/client";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockDb, mockRedis, mockWebhookEmit, mockAddSuppression } = vi.hoisted(
  () => ({
    mockDb: {
      $executeRaw: vi.fn(),
      // Interactive transaction: the callback gets the same mocked client.
      $transaction: vi.fn(),
      email: { findUnique: vi.fn() },
      emailEvent: { findFirst: vi.fn(), create: vi.fn() },
      dailyEmailUsage: { upsert: vi.fn() },
      cumulatedMetrics: { upsert: vi.fn() },
    },
    mockRedis: { set: vi.fn(), del: vi.fn() },
    mockWebhookEmit: vi.fn(),
    mockAddSuppression: vi.fn(),
  }),
);

vi.mock("~/server/db", () => ({ db: mockDb }));
vi.mock("~/env", () => ({ env: { NEXTAUTH_URL: "https://usesend.example" } }));
vi.mock("~/server/service/campaign-service", () => ({
  unsubscribeContact: vi.fn(),
  updateCampaignAnalytics: vi.fn(),
}));
vi.mock("~/server/service/webhook-service", () => ({
  WebhookService: { emit: mockWebhookEmit },
}));
vi.mock("~/server/service/suppression-service", () => ({
  SuppressionService: { addSuppression: mockAddSuppression },
}));
vi.mock("bullmq", () => ({
  Queue: class {
    add = vi.fn();
  },
  Worker: class {},
}));
vi.mock("~/server/redis", () => ({
  BULL_PREFIX: "test",
  getRedis: vi.fn(() => mockRedis),
  redisKey: (k: string) => `test:${k}`,
}));
vi.mock("~/server/logger/log", () => ({
  getChildLogger: vi.fn(),
  logger: { error: vi.fn(), info: vi.fn(), setBindings: vi.fn(), warn: vi.fn() },
  withLogger: vi.fn(),
}));

import {
  mapResendEventType,
  parseResendHook,
} from "~/server/service/resend-hook-parser";

const email = {
  id: "em1",
  teamId: 7,
  domainId: 3,
  campaignId: null,
  contactId: null,
  from: "a@x.com",
  to: ["b@y.com"],
  subject: "hi",
  latestStatus: EmailStatus.SENT,
};

beforeEach(() => {
  vi.clearAllMocks();
  mockDb.email.findUnique.mockResolvedValue(email);
  mockDb.$transaction.mockImplementation(async (fn: any) => fn(mockDb));
  mockDb.emailEvent.findFirst.mockResolvedValue(null);
  mockRedis.set.mockResolvedValue("OK");
  mockRedis.del.mockResolvedValue(1);
});

const run = (event: any, svixId = "msg_1", domainId = 3) =>
  parseResendHook({ event, svixId, domainId });

describe("mapResendEventType", () => {
  it("maps known types and ignores others", () => {
    expect(mapResendEventType("email.delivered")).toBe(EmailStatus.DELIVERED);
    expect(mapResendEventType("email.failed")).toBe(EmailStatus.FAILED);
    expect(mapResendEventType("email.delivery_delayed")).toBe(
      EmailStatus.DELIVERY_DELAYED,
    );
    expect(mapResendEventType("domain.updated")).toBeUndefined();
  });
});

describe("parseResendHook", () => {
  it("records a delivered event and emits a customer webhook", async () => {
    const r = await run({ type: "email.delivered", data: { email_id: "re_1" } });
    expect(r).toBe("processed");
    expect(mockDb.email.findUnique).toHaveBeenCalledWith({
      where: { resendEmailId: "re_1" },
    });
    expect(mockDb.emailEvent.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          emailId: "em1",
          status: EmailStatus.DELIVERED,
          teamId: 7,
        }),
      }),
    );
    expect(mockWebhookEmit).toHaveBeenCalledWith(
      7,
      "email.delivered",
      expect.objectContaining({ id: "em1", status: "DELIVERED" }),
      { domainId: 3 },
    );
  });

  it("ignores unknown event types without touching the db", async () => {
    expect(await run({ type: "domain.updated", data: {} })).toBe("ignored");
    expect(mockDb.email.findUnique).not.toHaveBeenCalled();
  });

  it("asks Resend to redeliver a recent event for an email not stored yet", async () => {
    mockDb.email.findUnique.mockResolvedValueOnce(null);
    const recent = new Date(Date.now() - 60_000).toISOString();
    expect(
      await run({ type: "email.sent", created_at: recent, data: { email_id: "x" } }),
    ).toBe("retry");
    expect(mockRedis.set).not.toHaveBeenCalled(); // not claimed: the redelivery must run
    expect(mockDb.emailEvent.create).not.toHaveBeenCalled();
  });

  it("ignores old events for unknown emails and emails of another domain", async () => {
    mockDb.email.findUnique.mockResolvedValueOnce(null);
    const old = new Date(Date.now() - 60 * 60_000).toISOString();
    expect(
      await run({ type: "email.sent", created_at: old, data: { email_id: "x" } }),
    ).toBe("ignored");
    expect(await run({ type: "email.sent", data: { email_id: "x" } }, "m2", 99)).toBe(
      "ignored",
    );
    expect(mockDb.emailEvent.create).not.toHaveBeenCalled();
  });

  it("does not process a duplicate svix-id twice", async () => {
    mockRedis.set.mockResolvedValueOnce(null);
    const r = await run({ type: "email.delivered", data: { email_id: "re_1" } });
    expect(r).toBe("duplicate");
    expect(mockDb.emailEvent.create).not.toHaveBeenCalled();
    expect(mockWebhookEmit).not.toHaveBeenCalled();
  });

  it("releases the claim when the transaction fails so a retry can succeed", async () => {
    mockDb.dailyEmailUsage.upsert.mockRejectedValueOnce(new Error("db down"));
    await expect(
      run({ type: "email.delivered", data: { email_id: "re_1" } }),
    ).rejects.toThrow("db down");
    expect(mockRedis.del).toHaveBeenCalledWith("test:resend-hook:msg_1");
    expect(mockWebhookEmit).not.toHaveBeenCalled(); // no side effects without a commit
  });

  it("writes the event row first, inside the transaction", async () => {
    await run({ type: "email.delivered", data: { email_id: "re_1" } });
    expect(mockDb.$transaction).toHaveBeenCalledTimes(1);
    const order = (fn: any) => fn.mock.invocationCallOrder[0];
    expect(order(mockDb.emailEvent.create)).toBeLessThan(order(mockDb.$executeRaw));
    expect(order(mockDb.emailEvent.create)).toBeLessThan(order(mockDb.dailyEmailUsage.upsert));
  });

  it("keeps the claim when a side effect fails after the commit (no double count)", async () => {
    mockWebhookEmit.mockRejectedValueOnce(new Error("customer endpoint down"));
    expect(await run({ type: "email.delivered", data: { email_id: "re_1" } })).toBe(
      "processed",
    );
    expect(mockRedis.del).not.toHaveBeenCalled();
    expect(mockDb.dailyEmailUsage.upsert).toHaveBeenCalledTimes(1);
  });

  it("suppresses recipients on a permanent bounce", async () => {
    await run({
      type: "email.bounced",
      data: {
        email_id: "re_1",
        to: ["b@y.com"],
        bounce: { type: "Permanent", subType: "General", message: "no mailbox" },
      },
    });
    expect(mockAddSuppression).toHaveBeenCalledWith(
      expect.objectContaining({ email: "b@y.com", teamId: 7, reason: "HARD_BOUNCE" }),
    );
    expect(mockWebhookEmit).toHaveBeenCalledWith(
      7,
      "email.bounced",
      expect.objectContaining({
        bounce: expect.objectContaining({ type: "Permanent", message: "no mailbox" }),
      }),
      { domainId: 3 },
    );
  });

  it("does not suppress on a transient bounce", async () => {
    await run({
      type: "email.bounced",
      data: { email_id: "re_1", bounce: { type: "Transient" } },
    });
    expect(mockAddSuppression).not.toHaveBeenCalled();
  });

  it("suppresses on complaint", async () => {
    await run({ type: "email.complained", data: { email_id: "re_1" } });
    expect(mockAddSuppression).toHaveBeenCalledWith(
      expect.objectContaining({ email: "b@y.com", reason: "COMPLAINT" }),
    );
  });

  it("stores the clicked link", async () => {
    await run({
      type: "email.clicked",
      data: { email_id: "re_1", click: { link: "https://x.test/a", userAgent: "ua" } },
    });
    expect(mockDb.emailEvent.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          data: expect.objectContaining({ link: "https://x.test/a" }),
        }),
      }),
    );
    expect(mockWebhookEmit).toHaveBeenCalledWith(
      7,
      "email.clicked",
      expect.objectContaining({
        click: expect.objectContaining({ url: "https://x.test/a" }),
      }),
      { domainId: 3 },
    );
  });
});
