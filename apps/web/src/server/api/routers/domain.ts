import { z } from "zod";

import {
  createTRPCRouter,
  teamProcedure,
  protectedProcedure,
  domainProcedure,
} from "~/server/api/trpc";
import { db } from "~/server/db";
import { env } from "~/env";
import {
  createDomain,
  deleteDomain,
  getDomain,
  getDomains,
  updateDomain,
  updateResendApiKey,
} from "~/server/service/domain-service";
import { sendEmail } from "~/server/service/email-service";
import { SesSettingsService } from "~/server/service/ses-settings-service";
import {
  getValidSesRegions,
  sesRegionSchema,
} from "~/lib/zod/ses-setting-schema";

export const domainRouter = createTRPCRouter({
  getAvailableRegions: protectedProcedure.query(async () => {
    const settings = await SesSettingsService.getAllSettings();
    return getValidSesRegions(settings.map((setting) => setting.region));
  }),

  createDomain: teamProcedure
    .input(
      z
        .object({
          name: z.string(),
          region: sesRegionSchema.optional(),
          provider: z.enum(["SES", "RESEND"]).default("SES"),
          resendApiKey: z.string().trim().optional(),
        })
        .superRefine((value, ctx) => {
          if (value.provider === "SES" && !value.region) {
            ctx.addIssue({
              code: "custom",
              path: ["region"],
              message: "Region is required",
            });
          }
          if (
            value.provider === "RESEND" &&
            !/^re_[A-Za-z0-9_-]{8,}$/.test(value.resendApiKey ?? "")
          ) {
            ctx.addIssue({
              code: "custom",
              path: ["resendApiKey"],
              message: "A valid Resend API key (starting with re_) is required",
            });
          }
        }),
    )
    .mutation(async ({ ctx, input }) => {
      const region =
        input.region ??
        (await SesSettingsService.getAllSettings())[0]?.region ??
        env.AWS_DEFAULT_REGION;
      return createDomain(
        ctx.team.id,
        input.name,
        region,
        ctx.team.sesTenantId ?? undefined,
        { provider: input.provider, resendApiKey: input.resendApiKey },
      );
    }),

  updateResendApiKey: domainProcedure
    .input(z.object({ resendApiKey: z.string().trim() }))
    .mutation(async ({ input }) => {
      return updateResendApiKey(input.id, input.resendApiKey);
    }),

  startVerification: domainProcedure.mutation(async ({ ctx, input }) => {
    await ctx.db.domain.update({
      where: { id: input.id },
      data: { isVerifying: true },
    });
  }),

  domains: teamProcedure.query(async ({ ctx }) => {
    return getDomains(ctx.team.id);
  }),

  getDomain: domainProcedure.query(async ({ input, ctx }) => {
    return getDomain(input.id, ctx.team.id);
  }),

  updateDomain: domainProcedure
    .input(
      z.object({
        clickTracking: z.boolean().optional(),
        openTracking: z.boolean().optional(),
      })
    )
    .mutation(async ({ input }) => {
      return updateDomain(input.id, {
        clickTracking: input.clickTracking,
        openTracking: input.openTracking,
      });
    }),

  deleteDomain: domainProcedure.mutation(async ({ input }) => {
    await deleteDomain(input.id);
    return { success: true };
  }),

  sendTestEmailFromDomain: domainProcedure.mutation(
    async ({
      ctx: {
        session: { user },
        team,
      },
      input,
    }) => {
      const domain = await db.domain.findFirst({
        where: { id: input.id, teamId: team.id },
      });

      if (!domain) {
        throw new Error("Domain not found");
      }

      if (!user.email) {
        throw new Error("User email not found");
      }

      return sendEmail({
        teamId: team.id,
        to: user.email,
        from: `hello@${domain.name}`,
        subject: "useSend test email",
        text: "hello,\n\nuseSend is the best open source sending platform\n\ncheck out https://usesend.com",
        html: "<p>hello,</p><p>useSend is the best open source sending platform<p><p>check out <a href='https://usesend.com'>usesend.com</a>",
      });
    }
  ),
});
