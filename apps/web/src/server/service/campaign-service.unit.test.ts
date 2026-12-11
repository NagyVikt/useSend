import { beforeEach, describe, expect, it, vi } from "vitest";
import { createHash } from "crypto";
import { UnsubscribeReason } from "@prisma/client";

const { mockDb, mockTx, mockUpdateContactSubscription, mockValidateDomainFromEmail } = vi.hoisted(() => {
  const mockTx = {
    campaignEmail: {
      findUnique: vi.fn(),
      create: vi.fn(),
    },
    email: {
      findFirst: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
    },
    emailEvent: {
      create: vi.fn(),
    },
  };

  return {
    mockTx,
    mockValidateDomainFromEmail: vi.fn(),
    mockDb: {
      $transaction: vi.fn(async (callback: (tx: typeof mockTx) => unknown) =>
        callback(mockTx),
      ),
      contact: {
        findUnique: vi.fn(),
        count: vi.fn(),
      },
      contactBook: {
        findUnique: vi.fn(),
      },
      campaign: {
        findUnique: vi.fn(),
        update: vi.fn(),
        create: vi.fn(),
      },
      domain: {
        findUnique: vi.fn(),
      },
      email: {
        count: vi.fn(),
      },
    },
    mockUpdateContactSubscription: vi.fn(),
  };
});

const { mockQueueAdd } = vi.hoisted(() => ({
  mockQueueAdd: vi.fn(),
}));

vi.mock("~/server/db", () => ({
  db: mockDb,
}));

vi.mock("@usesend/email-editor/src/renderer", () => ({
  EmailRenderer: vi.fn(),
}));

vi.mock("~/env", () => ({
  env: {
    NEXTAUTH_SECRET: "test-secret",
  },
}));

vi.mock("~/server/service/contact-service", () => ({
  updateContactSubscription: mockUpdateContactSubscription,
}));

vi.mock("bullmq", () => ({
  Queue: class {
    add = mockQueueAdd;
  },
  Worker: class {},
}));

vi.mock("~/server/redis", () => ({
  getRedis: vi.fn(() => ({})),
  BULL_PREFIX: "test",
}));

vi.mock("~/server/service/email-queue-service", () => ({
  EmailQueueService: {},
}));

vi.mock("~/server/queue/bullmq-context", () => ({
  createWorkerHandler: vi.fn((handler) => handler),
}));

vi.mock("~/server/service/suppression-service", () => ({
  SuppressionService: {},
}));

vi.mock("~/server/service/domain-service", () => ({
  validateApiKeyDomainAccess: vi.fn(),
  validateDomainFromEmail: mockValidateDomainFromEmail,
}));

vi.mock("~/server/logger/log", () => ({
  logger: {
    debug: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
  },
}));

import {
  CampaignBatchService,
  createCampaignFromApi,
  recordCampaignContactFailure,
  scheduleCampaign,
  sendCampaign,
  subscribeContact,
  unsubscribeContact,
} from "~/server/service/campaign-service";

const input = {
  contact: {
    id: "contact_1",
    email: "alice@example.com",
  },
  campaign: {
    id: "campaign_1",
    from: "sender@example.com",
    subject: "Hello",
    html: "<p>Hello</p>",
    previewText: "Preview",
  },
  emailConfig: {
    replyTo: ["reply@example.com"],
    cc: [],
    bcc: [],
    teamId: 7,
    domainId: 11,
  },
  error: new Error("Queue for region ap-southeast-2 not found"),
};

describe("recordCampaignContactFailure", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("marks an existing campaign email as failed and records the error", async () => {
    mockTx.campaignEmail.findUnique.mockResolvedValue({ emailId: "email_1" });

    await recordCampaignContactFailure(input);

    expect(mockTx.email.create).not.toHaveBeenCalled();
    expect(mockTx.email.update).toHaveBeenCalledWith({
      where: { id: "email_1" },
      data: { latestStatus: "FAILED" },
    });
    expect(mockTx.emailEvent.create).toHaveBeenCalledWith({
      data: {
        emailId: "email_1",
        status: "FAILED",
        data: { error: "Queue for region ap-southeast-2 not found" },
        teamId: 7,
      },
    });
  });

  it("creates a failed email and campaign link when processing failed before persistence", async () => {
    mockTx.campaignEmail.findUnique.mockResolvedValue(null);
    mockTx.email.findFirst.mockResolvedValue(null);
    mockTx.email.create.mockResolvedValue({ id: "email_2" });

    await recordCampaignContactFailure(input);

    expect(mockTx.email.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        to: ["alice@example.com"],
        campaignId: "campaign_1",
        contactId: "contact_1",
        latestStatus: "FAILED",
      }),
      select: { id: true },
    });
    expect(mockTx.campaignEmail.create).toHaveBeenCalledWith({
      data: {
        campaignId: "campaign_1",
        contactId: "contact_1",
        emailId: "email_2",
      },
    });
    expect(mockTx.emailEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        emailId: "email_2",
        status: "FAILED",
      }),
    });
  });

  it("reuses an email created before campaign linking failed", async () => {
    mockTx.campaignEmail.findUnique.mockResolvedValue(null);
    mockTx.email.findFirst.mockResolvedValue({ id: "email_3" });

    await recordCampaignContactFailure(input);

    expect(mockTx.email.create).not.toHaveBeenCalled();
    expect(mockTx.campaignEmail.create).toHaveBeenCalledWith({
      data: {
        campaignId: "campaign_1",
        contactId: "contact_1",
        emailId: "email_3",
      },
    });
    expect(mockTx.email.update).toHaveBeenCalledWith({
      where: { id: "email_3" },
      data: { latestStatus: "FAILED" },
    });
  });
});

describe("CampaignBatchService", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("queues batches with a BullMQ-safe custom job ID", async () => {
    mockDb.campaign.findUnique.mockResolvedValue({
      lastSentAt: null,
      batchWindowMinutes: 0,
      status: "SCHEDULED",
    });

    await CampaignBatchService.queueBatch({
      campaignId: "campaign_1",
      teamId: 7,
    });

    expect(mockQueueAdd).toHaveBeenCalledWith(
      "campaign-campaign_1",
      { campaignId: "campaign_1", teamId: 7 },
      expect.objectContaining({ jobId: "campaign-batch-campaign_1" }),
    );
  });
});

describe("campaign contact subscription changes", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("updates the contact through the webhook-emitting service on unsubscribe", async () => {
    const contact = {
      id: "contact_1",
      contactBookId: "book_1",
      email: "alice@example.com",
      subscribed: true,
    };
    const updatedContact = { ...contact, subscribed: false };
    mockDb.contact.findUnique.mockResolvedValue(contact);
    mockUpdateContactSubscription.mockResolvedValue(updatedContact);

    const result = await unsubscribeContact({
      contactId: "contact_1",
      campaignId: "campaign_1",
      reason: UnsubscribeReason.UNSUBSCRIBED,
    });

    expect(mockUpdateContactSubscription).toHaveBeenCalledWith({
      contactId: "contact_1",
      subscribed: false,
      unsubscribeReason: UnsubscribeReason.UNSUBSCRIBED,
    });
    expect(mockDb.campaign.update).toHaveBeenCalledWith({
      where: { id: "campaign_1" },
      data: { unsubscribed: { increment: 1 } },
    });
    expect(result).toBe(updatedContact);
  });

  it("updates the contact through the webhook-emitting service on re-subscribe", async () => {
    mockDb.contact.findUnique.mockResolvedValue({
      id: "contact_1",
      contactBookId: "book_1",
      email: "alice@example.com",
      subscribed: false,
    });
    const id = "contact_1-campaign_1";
    const hash = createHash("sha256").update(`${id}-test-secret`).digest("hex");

    await subscribeContact(id, hash);

    expect(mockUpdateContactSubscription).toHaveBeenCalledWith({
      contactId: "contact_1",
      subscribed: true,
      unsubscribeReason: null,
    });
    expect(mockDb.campaign.update).toHaveBeenCalledWith({
      where: { id: "campaign_1" },
      data: { unsubscribed: { decrement: 1 } },
    });
  });
});

describe("createCampaignFromApi provider", () => {
  beforeEach(() => {
    vi.clearAllMocks();

    mockDb.contactBook.findUnique.mockResolvedValue({ id: "book_1" });
    mockValidateDomainFromEmail.mockResolvedValue({ id: 11 });
    mockDb.campaign.create.mockResolvedValue({ id: "campaign_1" });
  });

  it("stores the provider on the campaign", async () => {
    await createCampaignFromApi({
      teamId: 7,
      contactBookId: "book_1",
      from: "Team <hello@example.com>",
      subject: "Hello",
      name: "Campaign",
      html: "<p>Hi {{unsend_unsubscribe_url}}</p>",
      provider: "RESEND",
    });

    expect(mockDb.campaign.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ provider: "RESEND" }),
      }),
    );
  });

  it("keeps the domain default (provider null) when not provided", async () => {
    await createCampaignFromApi({
      teamId: 7,
      contactBookId: "book_1",
      from: "Team <hello@example.com>",
      subject: "Hello",
      name: "Campaign",
      html: "<p>Hi {{unsend_unsubscribe_url}}</p>",
    });

    expect(mockDb.campaign.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.not.objectContaining({
          provider: expect.anything(),
        }),
      }),
    );
  });
});

describe("sendCampaign / scheduleCampaign provider validation", () => {
  const domain = {
    id: 11,
    name: "example.com",
    provider: "SES",
    resendApiKey: null,
  };

  const campaign = (overrides: Record<string, unknown> = {}) => ({
    id: "campaign_1",
    teamId: 7,
    from: "Team <hello@example.com>",
    subject: "Hello",
    html: "<p>Hi {{unsend_unsubscribe_url}}</p>",
    content: null,
    contactBookId: "book_1",
    domainId: 11,
    scheduledAt: null,
    lastCursor: null,
    provider: null,
    ...overrides,
  });

  const campaignWithDomain = (overrides: Record<string, unknown> = {}) => ({
    ...campaign(overrides),
    domain,
  });

  beforeEach(() => {
    vi.clearAllMocks();

    Object.assign(domain, { provider: "SES", resendApiKey: null });
    mockDb.campaign.findUnique.mockResolvedValue(campaignWithDomain());
    mockDb.domain.findUnique.mockResolvedValue(domain);
    mockDb.contact.count.mockResolvedValue(10);
    mockDb.email.count.mockResolvedValue(0);
    mockDb.campaign.update.mockResolvedValue({ id: "campaign_1" });
  });

  it("sends using the domain default provider when campaign.provider is null", async () => {
    await sendCampaign("campaign_1");

    expect(mockDb.campaign.update).toHaveBeenCalledWith({
      where: { id: "campaign_1" },
      data: {
        status: "SCHEDULED",
        total: 10,
        scheduledAt: expect.any(Date),
        lastCursor: null,
      },
    });
    expect(mockQueueAdd).toHaveBeenCalled();
  });

  it("treats null provider as the domain default on a RESEND domain", async () => {
    Object.assign(domain, { provider: "RESEND", resendApiKey: "resend_key" });

    await sendCampaign("campaign_1");

    expect(mockDb.campaign.update).toHaveBeenCalled();
    expect(mockQueueAdd).toHaveBeenCalled();
  });

  it("rejects RESEND on an SES-only domain", async () => {
    mockDb.campaign.findUnique.mockResolvedValue(campaignWithDomain({ provider: "RESEND" }));

    await expect(sendCampaign("campaign_1")).rejects.toThrow(/SES only/);
    expect(mockDb.campaign.update).not.toHaveBeenCalled();
    expect(mockQueueAdd).not.toHaveBeenCalled();
  });

  it("rejects RESEND when the domain has no stored Resend key", async () => {
    Object.assign(domain, { provider: "RESEND", resendApiKey: null });
    mockDb.campaign.findUnique.mockResolvedValue(campaignWithDomain({ provider: "RESEND" }));

    await expect(sendCampaign("campaign_1")).rejects.toThrow(/no Resend API key/);
    expect(mockDb.campaign.update).not.toHaveBeenCalled();
  });

  it("allows RESEND at or below the daily limit", async () => {
    Object.assign(domain, { provider: "RESEND", resendApiKey: "resend_key" });
    mockDb.campaign.findUnique.mockResolvedValue(campaignWithDomain({ provider: "RESEND" }));
    mockDb.contact.count.mockResolvedValue(100);

    await sendCampaign("campaign_1");

    expect(mockDb.campaign.update).toHaveBeenCalled();
    expect(mockQueueAdd).toHaveBeenCalled();
  });

  it("rejects a RESEND campaign over the daily limit", async () => {
    Object.assign(domain, { provider: "RESEND", resendApiKey: "resend_key" });
    mockDb.campaign.findUnique.mockResolvedValue(campaignWithDomain({ provider: "RESEND" }));
    mockDb.contact.count.mockResolvedValue(101);

    await expect(sendCampaign("campaign_1")).rejects.toThrow(
      /exceeds the daily limit/,
    );
    expect(mockDb.campaign.update).not.toHaveBeenCalled();
    expect(mockQueueAdd).not.toHaveBeenCalled();
  });

  it("allows RESEND when recipients plus already-sent today is at the daily limit", async () => {
    Object.assign(domain, { provider: "RESEND", resendApiKey: "resend_key" });
    mockDb.campaign.findUnique.mockResolvedValue(campaignWithDomain({ provider: "RESEND" }));
    mockDb.contact.count.mockResolvedValue(60);
    mockDb.email.count.mockResolvedValue(40);
    mockDb.domain.findUnique.mockResolvedValue(domain);

    await sendCampaign("campaign_1");

    expect(mockDb.campaign.update).toHaveBeenCalled();
    expect(mockQueueAdd).toHaveBeenCalled();
    expect(mockDb.email.count).toHaveBeenCalledWith({
      where: {
        domainId: 11,
        createdAt: { gte: expect.any(Date), lt: expect.any(Date) },
      },
    });
  });

  it("rejects RESEND campaign when recipients plus already-sent today exceed the daily limit", async () => {
    Object.assign(domain, { provider: "RESEND", resendApiKey: "resend_key" });
    mockDb.campaign.findUnique.mockResolvedValue(campaignWithDomain({ provider: "RESEND" }));
    mockDb.contact.count.mockResolvedValue(60);
    mockDb.email.count.mockResolvedValue(41);

    await expect(sendCampaign("campaign_1")).rejects.toThrow(
      /exceeds the daily limit/,
    );
    expect(mockDb.campaign.update).not.toHaveBeenCalled();
    expect(mockQueueAdd).not.toHaveBeenCalled();
  });

  it("counts today's (UTC) emails on a RESEND domain toward the daily limit (all emails, not just with resendEmailId)", async () => {
    vi.useFakeTimers().setSystemTime(new Date("2026-12-11T10:00:00Z"));

    try {
      Object.assign(domain, { provider: "RESEND", resendApiKey: "resend_key" });
      mockDb.campaign.findUnique.mockResolvedValue(campaignWithDomain({ provider: "RESEND" }));
      mockDb.contact.count.mockResolvedValue(5);
      mockDb.email.count.mockResolvedValue(0);
      mockDb.domain.findUnique.mockResolvedValue(domain);

      await sendCampaign("campaign_1");

      // For RESEND domains, we count ALL emails created today (not just those with resendEmailId)
      expect(mockDb.email.count).toHaveBeenCalledWith({
        where: {
          domainId: 11,
          createdAt: {
            gte: new Date("2026-12-11T00:00:00Z"),
            lt: new Date("2026-12-12T00:00:00Z"),
          },
        },
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("honors RESEND_DAILY_LIMIT and falls back to 100 when unparseable", async () => {
    Object.assign(domain, { provider: "RESEND", resendApiKey: "resend_key" });
    mockDb.campaign.findUnique.mockResolvedValue(campaignWithDomain({ provider: "RESEND" }));

    process.env.RESEND_DAILY_LIMIT = "10";
    mockDb.contact.count.mockResolvedValue(11);
    await expect(sendCampaign("campaign_1")).rejects.toThrow(/10 emails\/day/);

    process.env.RESEND_DAILY_LIMIT = "not-a-number";
    mockDb.contact.count.mockResolvedValue(101);
    await expect(sendCampaign("campaign_1")).rejects.toThrow(/100 emails\/day/);

    delete process.env.RESEND_DAILY_LIMIT;
  });

  it("rejects scheduling an over-limit RESEND campaign", async () => {
    Object.assign(domain, { provider: "RESEND", resendApiKey: "resend_key" });
    mockDb.campaign.findUnique.mockResolvedValue(campaignWithDomain({ provider: "RESEND" }));
    mockDb.contact.count.mockResolvedValue(101);

    await expect(
      scheduleCampaign({ campaignId: "campaign_1", teamId: 7 }),
    ).rejects.toThrow(/exceeds the daily limit/);
    expect(mockDb.campaign.update).not.toHaveBeenCalled();
  });

  it("allows scheduling RESEND when recipients plus already-sent today is within the limit", async () => {
    Object.assign(domain, { provider: "RESEND", resendApiKey: "resend_key" });
    mockDb.campaign.findUnique.mockResolvedValue(campaignWithDomain({ provider: "RESEND" }));
    mockDb.contact.count.mockResolvedValue(50);
    mockDb.email.count.mockResolvedValue(40);

    await scheduleCampaign({ campaignId: "campaign_1", teamId: 7 });

    expect(mockDb.campaign.update).toHaveBeenCalled();
    expect(mockDb.email.count).toHaveBeenCalledWith({
      where: {
        domainId: 11,
        createdAt: { gte: expect.any(Date), lt: expect.any(Date) },
      },
    });
  });

  it("counts all today's emails on RESEND domain, including those without resendEmailId", async () => {
    // This is the "combined case": a RESEND domain with emails that have resendEmailId
    // AND emails without (in-flight). All should count toward the daily limit.
    Object.assign(domain, { provider: "RESEND", resendApiKey: "resend_key" });
    mockDb.campaign.findUnique.mockResolvedValue(campaignWithDomain({ provider: "RESEND" }));
    mockDb.contact.count.mockResolvedValue(60);
    mockDb.email.count.mockResolvedValue(30);

    await sendCampaign("campaign_1");

    // Should count ALL emails created today on this RESEND domain (not just with resendEmailId)
    expect(mockDb.email.count).toHaveBeenCalledWith({
      where: {
        domainId: 11,
        createdAt: { gte: expect.any(Date), lt: expect.any(Date) },
      },
    });
    // 60 recipients + 30 already-sent = 90, under 100 limit
    expect(mockDb.campaign.update).toHaveBeenCalled();
    expect(mockQueueAdd).toHaveBeenCalled();
  });

  it("limits RESEND sends on a RESEND domain based on total today's emails", async () => {
    Object.assign(domain, { provider: "RESEND", resendApiKey: "resend_key" });
    mockDb.campaign.findUnique.mockResolvedValue(campaignWithDomain({ provider: "RESEND" }));
    mockDb.contact.count.mockResolvedValue(70);
    mockDb.email.count.mockResolvedValue(35); // 70 + 35 = 105 > 100 limit

    await expect(sendCampaign("campaign_1")).rejects.toThrow(
      /exceeds the daily limit/,
    );
    expect(mockDb.campaign.update).not.toHaveBeenCalled();
    expect(mockQueueAdd).not.toHaveBeenCalled();
  });
});
