-- CreateEnum
CREATE TYPE "FamilyBillingNotificationType" AS ENUM ('PAYMENT_RECEIPT', 'PAYMENT_FAILED', 'CANCELLATION_SCHEDULED', 'SUBSCRIPTION_CANCELED', 'REFUND_RECEIPT');

-- CreateEnum
CREATE TYPE "FamilyBillingNotificationStatus" AS ENUM ('PENDING', 'PROCESSING', 'SENT', 'SUPPRESSED', 'FAILED');

-- CreateTable
CREATE TABLE "FamilyBillingNotification" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "familyStripeCustomerId" TEXT NOT NULL,
    "environment" "StripeEnvironment" NOT NULL,
    "type" "FamilyBillingNotificationType" NOT NULL,
    "dedupeKey" TEXT NOT NULL,
    "stripeObjectId" TEXT NOT NULL,
    "stripeSubscriptionId" TEXT NOT NULL,
    "sourceEventAt" TIMESTAMP(3) NOT NULL,
    "payload" JSONB NOT NULL,
    "deliverySnapshot" JSONB,
    "status" "FamilyBillingNotificationStatus" NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "lockedAt" TIMESTAMP(3),
    "lockToken" TEXT,
    "sentAt" TIMESTAMP(3),
    "providerMessageId" TEXT,
    "lastErrorCode" TEXT,
    "suppressedReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "FamilyBillingNotification_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FamilyBillingRefundState" (
    "environment" "StripeEnvironment" NOT NULL,
    "stripeRefundId" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "sourceEventAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "FamilyBillingRefundState_pkey" PRIMARY KEY ("environment","stripeRefundId")
);

-- CreateIndex
CREATE INDEX "FamilyBillingNotification_status_nextAttemptAt_idx" ON "FamilyBillingNotification"("status", "nextAttemptAt");

-- CreateIndex
CREATE INDEX "FamilyBillingNotification_status_lockedAt_idx" ON "FamilyBillingNotification"("status", "lockedAt");

-- CreateIndex
CREATE INDEX "FamilyBillingNotification_userId_createdAt_idx" ON "FamilyBillingNotification"("userId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "FamilyBillingNotification_environment_type_dedupeKey_key" ON "FamilyBillingNotification"("environment", "type", "dedupeKey");

-- AddForeignKey
ALTER TABLE "FamilyBillingNotification" ADD CONSTRAINT "FamilyBillingNotification_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FamilyBillingNotification" ADD CONSTRAINT "FamilyBillingNotification_familyStripeCustomerId_fkey" FOREIGN KEY ("familyStripeCustomerId") REFERENCES "FamilyStripeCustomer"("id") ON DELETE CASCADE ON UPDATE CASCADE;
