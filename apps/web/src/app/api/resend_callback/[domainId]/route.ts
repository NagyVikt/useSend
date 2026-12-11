import { db } from "~/server/db";
import { logger } from "~/server/logger/log";
import { decryptSecret } from "~/server/crypto/secret-box";
import { verifySvixSignature } from "~/server/resend/svix-verify";
import {
  parseResendHook,
  type ResendEvent,
} from "~/server/service/resend-hook-parser";

export const dynamic = "force-dynamic";

export async function POST(
  req: Request,
  { params }: { params: Promise<{ domainId: string }> },
) {
  const { domainId: rawDomainId } = await params;
  const domainId = Number(rawDomainId);
  if (!Number.isInteger(domainId) || domainId <= 0) {
    return Response.json({ error: "Domain not found" }, { status: 404 });
  }

  const rawBody = await req.text();

  const domain = await db.domain.findUnique({
    where: { id: domainId },
    select: { id: true, provider: true, resendWebhookSecret: true },
  });

  if (!domain || domain.provider !== "RESEND" || !domain.resendWebhookSecret) {
    return Response.json({ error: "Domain not found" }, { status: 404 });
  }

  const svixId = req.headers.get("svix-id");
  let valid = false;
  try {
    valid = verifySvixSignature({
      secret: decryptSecret(domain.resendWebhookSecret),
      rawBody,
      headers: {
        id: svixId,
        timestamp: req.headers.get("svix-timestamp"),
        signature: req.headers.get("svix-signature"),
      },
    });
  } catch {
    logger.error({ domainId }, "Could not read Resend webhook secret");
  }

  if (!valid || !svixId) {
    logger.warn({ domainId }, "Rejected Resend webhook with invalid signature");
    return Response.json({ error: "Invalid signature" }, { status: 401 });
  }

  let event: ResendEvent;
  try {
    event = JSON.parse(rawBody) as ResendEvent;
  } catch {
    return Response.json({ error: "Invalid payload" }, { status: 400 });
  }

  try {
    const result = await parseResendHook({
      event,
      svixId,
      domainId: domain.id,
    });
    if (result === "retry") {
      // The email row does not know this Resend id yet: let Resend redeliver.
      return Response.json({ error: "Email not stored yet" }, { status: 503 });
    }
  } catch (error) {
    logger.error({ error, domainId, svixId }, "Error parsing Resend hook");
    // 500 so Resend retries; the idempotency claim was released.
    return Response.json({ error: "Processing failed" }, { status: 500 });
  }

  return Response.json({ ok: true });
}
