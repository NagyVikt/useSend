-- CreateEnum
CREATE TYPE "EmailProvider" AS ENUM ('SES', 'RESEND');

-- AlterTable
ALTER TABLE "Domain" ADD COLUMN "provider" "EmailProvider" NOT NULL DEFAULT 'SES',
ADD COLUMN "resendApiKey" TEXT,
ADD COLUMN "resendDomainId" TEXT,
ADD COLUMN "resendWebhookId" TEXT,
ADD COLUMN "resendWebhookSecret" TEXT;

-- AlterTable
ALTER TABLE "Campaign" ADD COLUMN "provider" "EmailProvider";

-- AlterTable
ALTER TABLE "Email" ADD COLUMN "resendEmailId" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "Email_resendEmailId_key" ON "Email"("resendEmailId");
