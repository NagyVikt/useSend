import { DomainStatus } from "@prisma/client";
import type { DomainDnsRecord } from "~/types/domain";

const BASE_URL = "https://api.resend.com";
const MAX_BATCH = 100;

/** Error from the Resend API; 429 and 5xx are retryable. */
export class ResendApiError extends Error {
  status: number;
  retryable: boolean;
  constructor(status: number, name: string, message: string) {
    super(message);
    this.name = name;
    this.status = status;
    this.retryable = status === 429 || status >= 500;
  }
}

/** DomainDnsRecord, widened because Resend can return CNAME records. */
export type ResendDnsRecord = Omit<DomainDnsRecord, "type"> & {
  type: DomainDnsRecord["type"] | "CNAME";
};

type RawRecord = {
  record?: string;
  name: string;
  type: string;
  value: string;
  ttl?: string | number;
  status?: string;
  priority?: number | string | null;
};

export type ResendEmailPayload = {
  from: string;
  to: string[];
  cc?: string[];
  bcc?: string[];
  replyTo?: string[];
  subject: string;
  html?: string;
  text?: string;
  headers?: Record<string, string>;
  attachments?: { filename: string; content: string }[];
  tags?: { name: string; value: string }[];
  idempotencyKey?: string;
};

// Shared request helper: bearer auth, JSON body, error mapping.
async function request<T>(
  apiKey: string,
  method: string,
  path: string,
  body?: unknown,
  extraHeaders?: Record<string, string>,
): Promise<T> {
  const res = await fetch(`${BASE_URL}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
      ...extraHeaders,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json: any = undefined;
  try {
    json = text ? JSON.parse(text) : undefined;
  } catch {
    // non-JSON body
  }
  if (!res.ok) {
    throw new ResendApiError(
      res.status,
      json?.name ?? "resend_error",
      json?.message ?? (text || res.statusText),
    );
  }
  return json as T;
}

/** Maps Resend domain status to the app's DomainStatus. */
export function mapResendDomainStatus(status?: string | null): DomainStatus {
  switch (status) {
    case "not_started":
      return DomainStatus.NOT_STARTED;
    case "verified":
      return DomainStatus.SUCCESS;
    case "failed":
      return DomainStatus.FAILED;
    case "temporary_failure":
      return DomainStatus.TEMPORARY_FAILURE;
    case "pending":
    default:
      return DomainStatus.PENDING;
  }
}

/** Maps Resend DNS records to the app's DomainDnsRecord shape. */
export function mapResendRecords(records: RawRecord[] = []): ResendDnsRecord[] {
  return records.map((r) => ({
    type: r.type.toUpperCase() as ResendDnsRecord["type"],
    name: r.name,
    value: r.value,
    ttl: String(r.ttl ?? "Auto"),
    priority: r.priority == null ? null : String(r.priority),
    status: mapResendDomainStatus(r.status),
    recommended: true,
  }));
}

/** Creates a domain in the Resend account that owns apiKey. */
export async function createResendDomain(
  apiKey: string,
  name: string,
  region?: string,
) {
  const d = await request<{ id: string; records?: RawRecord[] }>(
    apiKey,
    "POST",
    "/domains",
    region ? { name, region } : { name },
  );
  return { id: d.id, records: mapResendRecords(d.records) };
}

/** Fetches a domain's status and DNS records. */
export async function getResendDomain(apiKey: string, id: string) {
  const d = await request<{ id: string; status: string; records?: RawRecord[] }>(
    apiKey,
    "GET",
    `/domains/${id}`,
  );
  return { id: d.id, status: d.status, records: mapResendRecords(d.records) };
}

/** Triggers verification of a domain's DNS records. */
export async function verifyResendDomain(apiKey: string, id: string) {
  return request<{ id?: string }>(apiKey, "POST", `/domains/${id}/verify`);
}

/** Deletes a domain from Resend. */
export async function deleteResendDomain(apiKey: string, id: string) {
  return request<{ id?: string }>(apiKey, "DELETE", `/domains/${id}`);
}

// Converts our camelCase payload to Resend's snake_case body.
function toBody(p: Omit<ResendEmailPayload, "idempotencyKey">) {
  const { replyTo, ...rest } = p;
  return replyTo?.length ? { ...rest, reply_to: replyTo } : rest;
}

/** Sends one email; optional idempotencyKey is sent as Idempotency-Key. */
export async function sendResendEmail(
  apiKey: string,
  payload: ResendEmailPayload,
): Promise<{ id: string }> {
  const { idempotencyKey, ...rest } = payload;
  const r = await request<{ id: string }>(
    apiKey,
    "POST",
    "/emails",
    toBody(rest),
    idempotencyKey ? { "Idempotency-Key": idempotencyKey } : undefined,
  );
  return { id: r.id };
}

/** Sends up to 100 emails in one call. */
export async function sendResendBatch(
  apiKey: string,
  payloads: Omit<ResendEmailPayload, "idempotencyKey">[],
): Promise<{ ids: string[] }> {
  if (payloads.length > MAX_BATCH) {
    throw new Error(`Resend batch supports at most ${MAX_BATCH} emails`);
  }
  const r = await request<{ data: { id: string }[] }>(
    apiKey,
    "POST",
    "/emails/batch",
    payloads.map(toBody),
  );
  return { ids: r.data.map((d) => d.id) };
}

/** Registers a webhook endpoint; signingSecret is returned once, store it encrypted. */
export async function createResendWebhook(
  apiKey: string,
  endpointUrl: string,
  events: string[],
): Promise<{ id: string; signingSecret: string }> {
  const r = await request<{ id: string; signing_secret: string }>(
    apiKey,
    "POST",
    "/webhooks",
    { endpoint: endpointUrl, events },
  );
  return { id: r.id, signingSecret: r.signing_secret };
}

/** Deletes a webhook endpoint. */
export async function deleteResendWebhook(apiKey: string, id: string) {
  return request<{ id?: string }>(apiKey, "DELETE", `/webhooks/${id}`);
}
