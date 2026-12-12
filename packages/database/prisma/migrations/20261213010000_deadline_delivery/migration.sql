ALTER TABLE "PushSubscription" ADD COLUMN "timeZone" TEXT;
CREATE TABLE "DeadlineDelivery" (
  "id" TEXT NOT NULL,
  "sentAt" TIMESTAMP(3),
  "leaseUntil" TIMESTAMP(3),
  "leaseToken" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "DeadlineDelivery_pkey" PRIMARY KEY ("id")
);
