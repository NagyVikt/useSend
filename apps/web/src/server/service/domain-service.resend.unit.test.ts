import { beforeEach, describe, expect, it, vi } from "vitest";
import { DomainStatus, type Domain } from "@prisma/client";

const m = vi.hoisted(() => ({
  db: {
    domain: {
      create: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
      findUnique: vi.fn(),
      findMany: vi.fn(),
    },
    teamUser: { findMany: vi.fn() },
  },
  sesAddDomain: vi.fn(),
  sesDeleteDomain: vi.fn(),
  redis: { get: vi.fn(), set: vi.fn(), del: vi.fn(), mget: vi.fn() },
  createResendDomain: vi.fn(),
  createResendWebhook: vi.fn(),
  deleteResendDomain: vi.fn(),
  deleteResendWebhook: vi.fn(),
  getResendDomain: vi.fn(),
  verifyResendDomain: vi.fn(),
  webhookEmit: vi.fn(),
}));

vi.mock("dns", () => ({
  default: {
    resolveTxt: (_n: string, cb: (e: Error | null, v?: string[][]) => void) =>
      cb(null, [["v=DMARC1; p=none;"]]),
  },
}));
vi.mock("~/env", () => ({ env: { NEXTAUTH_URL: "https://app.test" } }));
vi.mock("~/server/db", () => ({ db: m.db }));
vi.mock("~/server/aws/ses", () => ({
  addDomain: m.sesAddDomain,
  deleteDomain: m.sesDeleteDomain,
}));
vi.mock("~/server/crypto/secret-box", () => ({
  encryptSecret: (v: string) => `enc(${v})`,
  decryptSecret: (v: string) => v.replace(/^enc\((.*)\)$/, "$1"),
}));
vi.mock("~/server/resend/resend", async () => {
  const actual = await vi.importActual<typeof import("~/server/resend/resend")>(
    "~/server/resend/resend",
  );
  return {
    ...actual,
    createResendDomain: m.createResendDomain,
    createResendWebhook: m.createResendWebhook,
    deleteResendDomain: m.deleteResendDomain,
    deleteResendWebhook: m.deleteResendWebhook,
    getResendDomain: m.getResendDomain,
    verifyResendDomain: m.verifyResendDomain,
  };
});
vi.mock("~/server/redis", () => ({
  getRedis: () => m.redis,
  redisKey: (k: string) => k,
}));
vi.mock("~/server/service/webhook-service", () => ({
  WebhookService: { emit: m.webhookEmit },
}));
vi.mock("~/server/mailer", () => ({ sendMail: vi.fn() }));
vi.mock("~/server/email-templates", () => ({
  renderDomainVerificationStatusEmail: vi.fn(),
}));
vi.mock("~/server/logger/log", () => ({
  logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn() },
}));
vi.mock("~/server/service/plan-limit-lock", () => ({
  withPlanLimitLock: (_t: number, _k: string, fn: () => unknown) => fn(),
}));
vi.mock("~/server/service/limit-service", () => ({
  LimitService: { checkDomainLimit: vi.fn() },
}));
vi.mock("~/server/service/ses-settings-service", () => ({
  SesSettingsService: { getSetting: vi.fn() },
}));

import {
  createDomain,
  deleteDomain,
  getDomains,
  refreshDomainVerification,
} from "~/server/service/domain-service";
import { LimitService } from "~/server/service/limit-service";
import { ResendApiError } from "~/server/resend/resend";

const KEY = "re_abcdefgh12345678";
const RECORDS = [
  {
    type: "CNAME" as const,
    name: "resend._domainkey",
    value: "x.dkim.resend.com",
    ttl: "Auto",
    priority: null,
    status: DomainStatus.PENDING,
    recommended: true,
  },
];

function resendDomain(overrides: Partial<Domain> = {}): Domain {
  return {
    id: 5,
    name: "mail.example.com",
    teamId: 7,
    status: DomainStatus.PENDING,
    region: "us-east-1",
    clickTracking: false,
    openTracking: false,
    publicKey: "",
    dkimSelector: "resend",
    dkimStatus: DomainStatus.NOT_STARTED,
    spfDetails: DomainStatus.NOT_STARTED,
    dmarcAdded: false,
    errorMessage: null,
    subdomain: "mail",
    sesTenantId: null,
    provider: "RESEND",
    resendApiKey: `enc(${KEY})`,
    resendDomainId: "rd_1",
    resendWebhookId: null,
    resendWebhookSecret: "enc(whsec_secret)",
    isVerifying: true,
    createdAt: new Date("2026-03-01T00:00:00.000Z"),
    updatedAt: new Date("2026-03-01T00:00:00.000Z"),
    ...overrides,
  };
}

describe("domain-service Resend provider", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    m.redis.set.mockResolvedValue("OK");
    m.redis.get.mockResolvedValue(null);
    m.redis.mget.mockResolvedValue([null, null, null]);
    m.createResendDomain.mockResolvedValue({ id: "rd_1", records: RECORDS });
    m.createResendWebhook.mockResolvedValue({
      id: "wh_1",
      signingSecret: "whsec_secret",
    });
    m.deleteResendDomain.mockResolvedValue({});
    m.deleteResendWebhook.mockResolvedValue({});
    m.db.domain.create.mockImplementation(async ({ data }) =>
      resendDomain({ ...data, resendWebhookSecret: null }),
    );
    m.db.domain.update.mockImplementation(async ({ data }) =>
      resendDomain(data),
    );
    m.db.domain.delete.mockResolvedValue({});
    m.db.teamUser.findMany.mockResolvedValue([]);
  });

  it("creates a RESEND domain without touching SES or the plan limit", async () => {
    const result = await createDomain(7, "mail.example.com", "us-east-1", undefined, {
      provider: "RESEND",
      resendApiKey: KEY,
    });

    expect(m.sesAddDomain).not.toHaveBeenCalled();
    expect(LimitService.checkDomainLimit).not.toHaveBeenCalled();
    expect(m.createResendDomain).toHaveBeenCalledWith(KEY, "mail.example.com");
    expect(m.db.domain.create.mock.calls[0]![0].data).toMatchObject({
      provider: "RESEND",
      resendApiKey: `enc(${KEY})`,
      resendDomainId: "rd_1",
    });
    expect(m.createResendWebhook).toHaveBeenCalledWith(
      KEY,
      "https://app.test/api/resend_callback/5",
      expect.arrayContaining(["email.delivered", "email.bounced", "email.opened"]),
    );
    expect(m.db.domain.update.mock.calls[0]![0].data).toEqual({
      resendWebhookId: "wh_1",
      resendWebhookSecret: "enc(whsec_secret)",
    });
    expect(result.dnsRecords).toEqual(RECORDS);
    expect(result).not.toHaveProperty("resendApiKey");
    expect(result).not.toHaveProperty("resendWebhookSecret");
  });

  it("rejects a malformed Resend key before calling Resend", async () => {
    await expect(
      createDomain(7, "mail.example.com", "us-east-1", undefined, {
        provider: "RESEND",
        resendApiKey: "nope",
      }),
    ).rejects.toThrow("valid Resend API key");
    expect(m.createResendDomain).not.toHaveBeenCalled();
  });

  it("rolls back the Resend domain and DB row when webhook creation fails", async () => {
    m.createResendWebhook.mockRejectedValue(new Error("webhook boom"));

    await expect(
      createDomain(7, "mail.example.com", "us-east-1", undefined, {
        provider: "RESEND",
        resendApiKey: KEY,
      }),
    ).rejects.toThrow("Resend webhook");

    expect(m.deleteResendDomain).toHaveBeenCalledWith(KEY, "rd_1");
    expect(m.db.domain.delete).toHaveBeenCalledWith({ where: { id: 5 } });
  });

  it("maps Resend status on refresh and keeps secrets out", async () => {
    m.getResendDomain.mockResolvedValue({
      id: "rd_1",
      status: "verified",
      records: RECORDS,
    });
    m.verifyResendDomain.mockResolvedValue({});
    m.db.domain.update.mockImplementation(async ({ data }) =>
      resendDomain({ ...data }),
    );

    const result = await refreshDomainVerification(resendDomain());

    expect(m.verifyResendDomain).toHaveBeenCalledWith(KEY, "rd_1");
    expect(m.db.domain.update.mock.calls[0]![0].data).toMatchObject({
      status: DomainStatus.SUCCESS,
      isVerifying: false,
    });
    expect(result.status).toBe(DomainStatus.SUCCESS);
    expect(result.dnsRecords).toEqual(RECORDS);
    expect(JSON.stringify(result)).not.toContain("whsec_secret");
    expect(JSON.stringify(result)).not.toContain(KEY);
    expect(m.sesAddDomain).not.toHaveBeenCalled();
  });

  it("serves cached Resend records in lists without calling Resend", async () => {
    m.db.domain.findMany.mockResolvedValue([resendDomain()]);
    m.redis.get.mockResolvedValue(JSON.stringify(RECORDS));

    const [domain] = await getDomains(7);

    expect(m.getResendDomain).not.toHaveBeenCalled();
    expect(domain!.dnsRecords).toEqual(RECORDS);
    expect(domain).not.toHaveProperty("resendApiKey");
    expect(domain).not.toHaveProperty("resendWebhookSecret");
  });

  it("deletes the Resend webhook and domain, ignoring 404, without SES", async () => {
    m.db.domain.findUnique.mockResolvedValue(
      resendDomain({ resendWebhookId: "wh_1" }),
    );
    m.deleteResendWebhook.mockRejectedValue(
      new ResendApiError(404, "not_found", "gone"),
    );
    (m.db as any).$transaction = vi.fn().mockResolvedValue([{}, {}]);
    m.db.domain.delete.mockResolvedValue({});
    (m.db as any).apiKey = { deleteMany: vi.fn() };

    await deleteDomain(5);

    expect(m.deleteResendWebhook).toHaveBeenCalledWith(KEY, "wh_1");
    expect(m.deleteResendDomain).toHaveBeenCalledWith(KEY, "rd_1");
    expect(m.sesDeleteDomain).not.toHaveBeenCalled();
  });

  it("continues DB deletion on 401 (revoked/rotated key) from Resend webhook delete", async () => {
    m.db.domain.findUnique.mockResolvedValue(
      resendDomain({ resendWebhookId: "wh_1" }),
    );
    m.deleteResendWebhook.mockRejectedValue(
      new ResendApiError(401, "unauthorized", "invalid api key"),
    );
    m.deleteResendDomain.mockResolvedValue({});
    (m.db as any).$transaction = vi.fn().mockResolvedValue([{}, {}]);
    m.db.domain.delete.mockResolvedValue({});
    (m.db as any).apiKey = { deleteMany: vi.fn() };

    await deleteDomain(5);

    expect(m.deleteResendWebhook).toHaveBeenCalledWith(KEY, "wh_1");
    expect(m.deleteResendDomain).toHaveBeenCalledWith(KEY, "rd_1");
    expect(m.db.domain.delete).toHaveBeenCalledWith({ where: { id: 5 } });
    expect(m.sesDeleteDomain).not.toHaveBeenCalled();
  });

  it("continues DB deletion on 403 (forbidden) from Resend domain delete", async () => {
    m.db.domain.findUnique.mockResolvedValue(
      resendDomain({ resendWebhookId: "wh_1" }),
    );
    m.deleteResendWebhook.mockResolvedValue({});
    m.deleteResendDomain.mockRejectedValue(
      new ResendApiError(403, "forbidden", "access denied"),
    );
    (m.db as any).$transaction = vi.fn().mockResolvedValue([{}, {}]);
    m.db.domain.delete.mockResolvedValue({});
    (m.db as any).apiKey = { deleteMany: vi.fn() };

    await deleteDomain(5);

    expect(m.deleteResendWebhook).toHaveBeenCalledWith(KEY, "wh_1");
    expect(m.deleteResendDomain).toHaveBeenCalledWith(KEY, "rd_1");
    expect(m.db.domain.delete).toHaveBeenCalledWith({ where: { id: 5 } });
    expect(m.sesDeleteDomain).not.toHaveBeenCalled();
  });

  it("continues DB deletion on 500 (Resend outage) from Resend domain delete", async () => {
    m.db.domain.findUnique.mockResolvedValue(
      resendDomain({ resendWebhookId: "wh_1" }),
    );
    m.deleteResendWebhook.mockResolvedValue({});
    m.deleteResendDomain.mockRejectedValue(
      new ResendApiError(500, "internal_server_error", "resend down"),
    );
    (m.db as any).$transaction = vi.fn().mockResolvedValue([{}, {}]);
    m.db.domain.delete.mockResolvedValue({});
    (m.db as any).apiKey = { deleteMany: vi.fn() };

    await deleteDomain(5);

    expect(m.deleteResendWebhook).toHaveBeenCalledWith(KEY, "wh_1");
    expect(m.deleteResendDomain).toHaveBeenCalledWith(KEY, "rd_1");
    expect(m.db.domain.delete).toHaveBeenCalledWith({ where: { id: 5 } });
    expect(m.sesDeleteDomain).not.toHaveBeenCalled();
  });

  it("continues DB deletion on 503 (Resend unavailable) from Resend webhook delete", async () => {
    m.db.domain.findUnique.mockResolvedValue(
      resendDomain({ resendWebhookId: "wh_1" }),
    );
    m.deleteResendWebhook.mockRejectedValue(
      new ResendApiError(503, "service_unavailable", "resend unavailable"),
    );
    m.deleteResendDomain.mockResolvedValue({});
    (m.db as any).$transaction = vi.fn().mockResolvedValue([{}, {}]);
    m.db.domain.delete.mockResolvedValue({});
    (m.db as any).apiKey = { deleteMany: vi.fn() };

    await deleteDomain(5);

    expect(m.deleteResendWebhook).toHaveBeenCalledWith(KEY, "wh_1");
    expect(m.deleteResendDomain).toHaveBeenCalledWith(KEY, "rd_1");
    expect(m.db.domain.delete).toHaveBeenCalledWith({ where: { id: 5 } });
    expect(m.sesDeleteDomain).not.toHaveBeenCalled();
  });
});
