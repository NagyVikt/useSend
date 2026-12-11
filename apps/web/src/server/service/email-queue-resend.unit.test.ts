import { describe, it, expect, vi, beforeEach } from "vitest";

const m = vi.hoisted(() => {
  class FakeResendApiError extends Error {
    status: number;
    retryable: boolean;
    constructor(status: number, name: string, message: string) {
      super(message);
      this.name = name;
      this.status = status;
      this.retryable = status === 429 || status >= 500;
    }
  }
  return {
  FakeResendApiError,
  db: {
    email: { findUnique: vi.fn(), update: vi.fn() },
    domain: { findUnique: vi.fn() },
    campaign: { findUnique: vi.fn() },
    contact: { findUnique: vi.fn() },
    emailEvent: { create: vi.fn() },
    sesSetting: { findMany: vi.fn() },
  },
  sendRawEmail: vi.fn(),
  sendResendEmail: vi.fn(),
  decryptSecret: vi.fn((s: string) => `dec(${s})`),
  getConfigurationSetName: vi.fn(),
  checkEmailLimit: vi.fn(),
  handler: undefined as any,
  };
});

vi.mock("bullmq", () => ({
  Queue: vi.fn(),
  Worker: vi.fn(),
}));
vi.mock("~/env", () => ({ env: { AWS_DEFAULT_REGION: "us-east-1" } }));
vi.mock("~/utils/ses-utils", () => ({
  getConfigurationSetName: m.getConfigurationSetName,
}));
vi.mock("../db", () => ({ db: m.db }));
vi.mock("../aws/ses", () => ({ sendRawEmail: m.sendRawEmail }));
vi.mock("../redis", () => ({ getRedis: vi.fn(), BULL_PREFIX: "bull" }));
vi.mock("../queue/queue-constants", () => ({ DEFAULT_QUEUE_OPTIONS: {} }));
vi.mock("../logger/log", () => ({
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn() },
}));
vi.mock("../queue/bullmq-context", () => ({
  createWorkerHandler: (h: any) => {
    m.handler = h;
    return h;
  },
}));
vi.mock("./limit-service", () => ({
  LimitService: { checkEmailLimit: m.checkEmailLimit },
}));
vi.mock("../crypto/secret-box", () => ({ decryptSecret: m.decryptSecret }));
vi.mock("../resend/resend", () => ({
  sendResendEmail: m.sendResendEmail,
  ResendApiError: m.FakeResendApiError,
}));
vi.mock("../nanoid", () => ({ nanoid: () => "nano" }));

import { EmailQueueService } from "./email-queue-service";

const baseEmail = {
  id: "e1",
  teamId: 1,
  domainId: 5,
  campaignId: null as string | null,
  contactId: null,
  inReplyToId: null as string | null,
  to: ["a@x.com"],
  from: "me@d.com",
  cc: [],
  bcc: [],
  replyTo: [],
  subject: "Hi",
  text: "t",
  html: "<p>h</p>",
  attachments: null as string | null,
  headers: null as string | null,
};

function job(extra: Record<string, unknown> = {}) {
  return { data: { emailId: "e1", timestamp: Date.now(), teamId: 1, ...extra } } as any;
}

async function run(j: any) {
  if (!m.handler) EmailQueueService.initializeQueue("r", 1, 50);
  return m.handler(j);
}

beforeEach(() => {
  vi.clearAllMocks();
  m.db.email.findUnique.mockResolvedValue({ ...baseEmail });
  m.db.domain.findUnique.mockResolvedValue({
    id: 5,
    provider: "RESEND",
    resendApiKey: "boxed",
    region: "us-east-1",
  });
  m.db.campaign.findUnique.mockResolvedValue(null);
  m.checkEmailLimit.mockResolvedValue({ isLimitReached: false });
  m.getConfigurationSetName.mockResolvedValue("cfg");
  m.sendRawEmail.mockResolvedValue("ses-id");
  m.sendResendEmail.mockResolvedValue({ id: "re_1" });
  EmailQueueService.initializeQueue("r", 1, 50);
});

describe("executeEmail provider routing", () => {
  it("RESEND success stores resendEmailId and skips SES", async () => {
    m.db.email.findUnique.mockResolvedValue({
      ...baseEmail,
      attachments: JSON.stringify([{ filename: "a.txt", content: "QQ==" }]),
    });
    await run(job({ unsubUrl: "https://u/x", isBulk: true }));

    expect(m.getConfigurationSetName).not.toHaveBeenCalled();
    expect(m.sendRawEmail).not.toHaveBeenCalled();
    expect(m.decryptSecret).toHaveBeenCalledWith("boxed");
    const [key, payload] = m.sendResendEmail.mock.calls[0]!;
    expect(key).toBe("dec(boxed)");
    expect(payload.idempotencyKey).toBe("e1");
    expect(payload.attachments).toEqual([{ filename: "a.txt", content: "QQ==" }]);
    expect(payload.headers["List-Unsubscribe"]).toBe("<https://u/x>");
    expect(payload.headers["List-Unsubscribe-Post"]).toBe(
      "List-Unsubscribe=One-Click",
    );
    expect(m.db.email.update).toHaveBeenCalledWith({
      where: { id: "e1" },
      data: { resendEmailId: "re_1", text: "t", attachments: null, headers: null },
    });
  });

  it("campaign provider overrides domain provider", async () => {
    m.db.email.findUnique.mockResolvedValue({ ...baseEmail, campaignId: "c1" });
    m.db.campaign.findUnique.mockResolvedValue({ provider: "SES" });
    await run(job());
    expect(m.sendRawEmail).toHaveBeenCalledTimes(1);
    expect(m.sendResendEmail).not.toHaveBeenCalled();

    vi.clearAllMocks();
    m.db.email.findUnique.mockResolvedValue({ ...baseEmail, campaignId: "c1" });
    m.db.domain.findUnique.mockResolvedValue({
      id: 5,
      provider: "SES",
      region: "us-east-1",
    });
    m.db.campaign.findUnique.mockResolvedValue({ provider: "RESEND" });
    m.db.domain.findUnique.mockResolvedValue({
      id: 5,
      provider: "SES",
      resendApiKey: "boxed",
    });
    m.checkEmailLimit.mockResolvedValue({ isLimitReached: false });
    m.sendResendEmail.mockResolvedValue({ id: "re_2" });
    await run(job());
    expect(m.sendResendEmail).toHaveBeenCalledTimes(1);
    expect(m.sendRawEmail).not.toHaveBeenCalled();
  });

  it("missing API key creates FAILED event", async () => {
    m.db.domain.findUnique.mockResolvedValue({
      id: 5,
      provider: "RESEND",
      resendApiKey: null,
    });
    await run(job());
    expect(m.sendResendEmail).not.toHaveBeenCalled();
    const arg = m.db.emailEvent.create.mock.calls[0]![0];
    expect(arg.data.status).toBe("FAILED");
    expect(arg.data.data.error).toContain("Resend API key missing for domain");
  });

  it("retryable Resend error is rethrown", async () => {
    m.sendResendEmail.mockRejectedValue(
      new m.FakeResendApiError(429, "rate_limit_exceeded", "slow down"),
    );
    await expect(run(job())).rejects.toThrow("slow down");
    expect(m.db.emailEvent.create).not.toHaveBeenCalled();
  });

  it("non-retryable Resend error creates FAILED event with message", async () => {
    m.sendResendEmail.mockRejectedValue(
      new m.FakeResendApiError(422, "validation_error", "bad from address"),
    );
    await run(job());
    const arg = m.db.emailEvent.create.mock.calls[0]![0];
    expect(arg.data.status).toBe("FAILED");
    expect(arg.data.data.error).toContain("bad from address");
    expect(m.db.email.update).toHaveBeenCalledWith({
      where: { id: "e1" },
      data: { latestStatus: "FAILED" },
    });
  });

  it("SES path still calls sendRawEmail", async () => {
    m.db.domain.findUnique.mockResolvedValue({
      id: 5,
      provider: "SES",
      region: "eu-west-1",
    });
    await run(job());
    expect(m.getConfigurationSetName).toHaveBeenCalled();
    expect(m.sendRawEmail).toHaveBeenCalledWith(
      expect.objectContaining({ configurationSetName: "cfg", region: "eu-west-1" }),
    );
    expect(m.db.email.update).toHaveBeenCalledWith({
      where: { id: "e1" },
      data: { sesEmailId: "ses-id", text: "t", attachments: null, headers: null },
    });
  });

  it("reply threading uses resendEmailId when sesEmailId is absent", async () => {
    m.db.email.findUnique
      .mockResolvedValueOnce({ ...baseEmail, inReplyToId: "p1" })
      .mockResolvedValueOnce({ sesEmailId: null, resendEmailId: "re_parent" });
    await run(job());
    const payload = m.sendResendEmail.mock.calls[0]![1];
    expect(payload.headers["In-Reply-To"]).toContain("re_parent");
  });
});
