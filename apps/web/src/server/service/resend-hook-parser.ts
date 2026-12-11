import { EmailStatus, SuppressionReason, type Email } from "@prisma/client";
import { db } from "../db";
import { env } from "~/env";
import { logger } from "../logger/log";
import { getRedis, redisKey } from "../redis";
import { SuppressionService } from "./suppression-service";
import { WebhookService } from "./webhook-service";
import { updateCampaignAnalytics } from "./campaign-service";
import {
  buildEmailMetadata,
  buildEmailWebhookPayload,
  checkUnsubscribe,
  emailStatusToEvent,
} from "./ses-hook-parser";
import type { SesEvent } from "~/types/aws-types";

export type ResendEvent = {
  type: string;
  created_at?: string;
  data?: {
    email_id?: string;
    created_at?: string;
    to?: string[];
    bounce?: { type?: string; subType?: string; message?: string };
    click?: {
      link?: string;
      timestamp?: string;
      userAgent?: string;
      ipAddress?: string;
    };
    [key: string]: unknown;
  };
};

const EVENT_STATUS: Record<string, EmailStatus> = {
  "email.sent": EmailStatus.SENT,
  "email.delivered": EmailStatus.DELIVERED,
  "email.delivery_delayed": EmailStatus.DELIVERY_DELAYED,
  "email.bounced": EmailStatus.BOUNCED,
  "email.complained": EmailStatus.COMPLAINED,
  "email.opened": EmailStatus.OPENED,
  "email.clicked": EmailStatus.CLICKED,
  "email.failed": EmailStatus.FAILED,
};

export function mapResendEventType(type: string): EmailStatus | undefined {
  return EVENT_STATUS[type];
}

const SVIX_CLAIM_TTL_SECONDS = 24 * 60 * 60;

export type ResendHookResult = "processed" | "ignored" | "duplicate" | "retry";

/**
 * The queue stores `resendEmailId` only after Resend's send call returns, so an
 * early event can arrive before the row knows its id. Such recent events are
 * answered with "retry" (the route returns 503 and Resend redelivers).
 */
export const UNKNOWN_EMAIL_RETRY_WINDOW_MS = 15 * 60 * 1000;

/**
 * Applies a verified Resend webhook event. `svixId` makes redelivery
 * idempotent: the claim is released on failure so Resend's retry can succeed.
 */
export async function parseResendHook(params: {
  event: ResendEvent;
  svixId: string;
  domainId: number;
}): Promise<ResendHookResult> {
  const { event, svixId, domainId } = params;
  const mailStatus = mapResendEventType(event.type);
  const resendEmailId = event.data?.email_id;

  if (!mailStatus || !resendEmailId) {
    logger.info({ type: event.type }, "Ignoring Resend event");
    return "ignored";
  }

  const email = await db.email.findUnique({ where: { resendEmailId } });
  if (email && email.domainId !== null && email.domainId !== domainId) {
    logger.warn(
      { resendEmailId, type: event.type },
      "Resend email belongs to another domain",
    );
    return "ignored";
  }
  if (!email) {
    const sentAt = new Date(
      event.created_at ?? event.data?.created_at ?? Date.now(),
    ).getTime();
    const age = Date.now() - (Number.isNaN(sentAt) ? Date.now() : sentAt);
    if (age < UNKNOWN_EMAIL_RETRY_WINDOW_MS) {
      logger.info(
        { resendEmailId, type: event.type },
        "Resend email not stored yet, asking for redelivery",
      );
      return "retry";
    }
    logger.warn({ resendEmailId, type: event.type }, "Resend email not found");
    return "ignored";
  }

  const claimKey = redisKey(`resend-hook:${svixId}`);
  const claimed = await getRedis().set(
    claimKey,
    "1",
    "EX",
    SVIX_CLAIM_TTL_SECONDS,
    "NX",
  );
  if (!claimed) {
    logger.info({ svixId }, "Duplicate Resend webhook delivery ignored");
    return "duplicate";
  }

  let committed: CommittedEvent | null;
  try {
    committed = await recordEvent(email, mailStatus, event);
  } catch (error) {
    // Nothing was committed: release the claim so Resend's retry starts clean.
    await getRedis()
      .del(claimKey)
      .catch(() => undefined);
    throw error;
  }
  if (committed) {
    // After the commit the claim stays: side effects are best-effort, so a
    // failure here never makes a retry count the event twice.
    await runSideEffects(email, mailStatus, committed);
  }
  return "processed";
}

type CommittedEvent = {
  occurredAt: string;
  mailData: any;
  isHardBounced: boolean;
  existingMailEvent: boolean;
  recipients: string[];
};

/**
 * The event row, latestStatus and the usage counters in one transaction, the
 * event row first: either all of them count once or none does.
 */
async function recordEvent(
  email: Email,
  mailStatus: EmailStatus,
  event: ResendEvent,
): Promise<CommittedEvent | null> {
  const data = event.data ?? {};
  const occurredAt = toIso(event.created_at ?? data.created_at);

  const isHardBounced =
    mailStatus === EmailStatus.BOUNCED && data.bounce?.type === "Permanent";
  const isEngagementEvent =
    mailStatus === EmailStatus.OPENED || mailStatus === EmailStatus.CLICKED;

  if (
    email.latestStatus === mailStatus &&
    mailStatus === EmailStatus.DELIVERY_DELAYED
  ) {
    return null;
  }

  const mailData = buildMailData(email, mailStatus, data, occurredAt);

  const existingMailEvent = await db.$transaction(async (tx) => {
    const existing =
      email.campaignId || isEngagementEvent
        ? await tx.emailEvent.findFirst({
            where: { emailId: email.id, status: mailStatus },
          })
        : null;

    await tx.emailEvent.create({
      data: {
        emailId: email.id,
        status: mailStatus,
        data: { provider: "RESEND", type: event.type, ...mailData } as any,
        teamId: email.teamId,
      },
    });

    await tx.$executeRaw`
      UPDATE "Email"
      SET "latestStatus" = CASE
        WHEN ${mailStatus}::text::\"EmailStatus\" > "latestStatus" OR "latestStatus" IS NULL OR "latestStatus" = 'SCHEDULED'::\"EmailStatus\"
        THEN ${mailStatus}::text::\"EmailStatus\"
        ELSE "latestStatus"
      END
      WHERE id = ${email.id}
    `;

    const isDuplicateEngagement = Boolean(existing) && isEngagementEvent;
    if (
      !isDuplicateEngagement &&
      [
        "DELIVERED",
        "OPENED",
        "CLICKED",
        "BOUNCED",
        "COMPLAINED",
        "SENT",
      ].includes(mailStatus)
    ) {
      const today = new Date().toISOString().split("T")[0] as string;
      const updateField = mailStatus.toLowerCase();
      const type = email.campaignId ? "MARKETING" : "TRANSACTIONAL";

      await tx.dailyEmailUsage.upsert({
        where: {
          teamId_domainId_date_type: {
            teamId: email.teamId,
            domainId: email.domainId ?? 0,
            date: today,
            type,
          },
        },
        create: {
          teamId: email.teamId,
          domainId: email.domainId ?? 0,
          date: today,
          type,
          delivered: updateField === "delivered" ? 1 : 0,
          opened: updateField === "opened" ? 1 : 0,
          clicked: updateField === "clicked" ? 1 : 0,
          bounced: updateField === "bounced" ? 1 : 0,
          complained: updateField === "complained" ? 1 : 0,
          sent: updateField === "sent" ? 1 : 0,
          hardBounced: isHardBounced ? 1 : 0,
        },
        update: {
          [updateField]: { increment: 1 },
          ...(isHardBounced ? { hardBounced: { increment: 1 } } : {}),
        },
      });

      if (
        isHardBounced ||
        updateField === "complained" ||
        updateField === "delivered"
      ) {
        const cumulatedField = isHardBounced ? "hardBounced" : updateField;
        await tx.cumulatedMetrics.upsert({
          where: {
            teamId_domainId: {
              teamId: email.teamId,
              domainId: email.domainId ?? 0,
            },
          },
          update: { [cumulatedField]: { increment: BigInt(1) } },
          create: {
            teamId: email.teamId,
            domainId: email.domainId ?? 0,
            [cumulatedField]: BigInt(1),
          },
        });
      }
    }
    return Boolean(existing);
  });

  const recipients = (data.to?.length ? data.to : email.to) ?? [];
  return { occurredAt, mailData, isHardBounced, existingMailEvent, recipients };
}

/** Runs after the commit; each step logs its own failure and never throws. */
async function runSideEffects(
  email: Email,
  mailStatus: EmailStatus,
  committed: CommittedEvent,
) {
  const { occurredAt, mailData, isHardBounced, existingMailEvent, recipients } =
    committed;

  // Resend events carry no per-recipient list for bounces/complaints; the
  // affected recipients are the email's `to` addresses.
  if (isHardBounced || mailStatus === EmailStatus.COMPLAINED) {
    try {
      await Promise.all(
        recipients.map((recipient) =>
          SuppressionService.addSuppression({
            email: recipient,
            teamId: email.teamId,
            reason: isHardBounced
              ? SuppressionReason.HARD_BOUNCE
              : SuppressionReason.COMPLAINT,
            source: email.id,
          }),
        ),
      );
    } catch (error) {
      logger.error(
        {
          emailId: email.id,
          error: error instanceof Error ? error.message : "Unknown error",
        },
        "Failed to add emails to suppression list",
      );
    }
  }

  if (email.campaignId) {
    if (
      mailStatus !== EmailStatus.CLICKED ||
      !String(mailData.link).startsWith(`${env.NEXTAUTH_URL}/unsubscribe`)
    ) {
      try {
        await checkUnsubscribe({
          contactId: email.contactId!,
          campaignId: email.campaignId,
          teamId: email.teamId,
          event: mailStatus,
          mailData: {
            bounce: mailStatus === EmailStatus.BOUNCED ? mailData : undefined,
          } as SesEvent,
        });
        if (!existingMailEvent) {
          await updateCampaignAnalytics(
            email.campaignId,
            mailStatus,
            isHardBounced,
          );
        }
      } catch (error) {
        logger.error(
          { error, emailId: email.id, mailStatus },
          "[ResendHookParser]: Campaign bookkeeping failed",
        );
      }
    }
  }

  try {
    await WebhookService.emit(
      email.teamId,
      emailStatusToEvent(mailStatus),
      buildEmailWebhookPayload({
        email,
        status: mailStatus,
        occurredAt,
        eventData: mailData,
        metadata: buildEmailMetadata(mailStatus, mailData),
      }),
      { domainId: email.domainId ?? null },
    );
  } catch (error) {
    logger.error(
      { error, emailId: email.id, mailStatus },
      "[ResendHookParser]: Failed to emit webhook",
    );
  }
}

// SES-shaped view of the event so the shared payload/metadata/unsubscribe
// helpers behave identically.
function buildMailData(
  email: Email,
  mailStatus: EmailStatus,
  data: NonNullable<ResendEvent["data"]>,
  occurredAt: string,
): any {
  const bounce = data.bounce;
  const click = data.click;
  return mailStatus === EmailStatus.BOUNCED
    ? {
        bounceType: normalizeBounceType(bounce?.type),
        bounceSubType: bounce?.subType ?? "General",
        bouncedRecipients: [
          { diagnosticCode: bounce?.message, emailAddress: email.to[0] },
        ],
      }
    : mailStatus === EmailStatus.CLICKED
      ? {
          link: click?.link ?? "",
          timestamp: click?.timestamp ?? occurredAt,
          userAgent: click?.userAgent,
          ipAddress: click?.ipAddress,
        }
      : mailStatus === EmailStatus.OPENED
        ? { timestamp: occurredAt }
        : {};
}

function normalizeBounceType(type?: string) {
  return type === "Permanent" || type === "Transient" ? type : "Undetermined";
}

function toIso(value?: string) {
  const d = value ? new Date(value) : new Date();
  return (Number.isNaN(d.getTime()) ? new Date() : d).toISOString();
}
