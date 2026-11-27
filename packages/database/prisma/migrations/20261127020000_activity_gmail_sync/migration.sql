-- Nullable sync metadata only. Preserve all application records and encrypted credentials.
ALTER TABLE "User"
  ADD COLUMN "gmailLastSyncAt" TIMESTAMP(3),
  ADD COLUMN "gmailAutoSyncAttemptAt" TIMESTAMP(3),
  ADD COLUMN "gmailSyncLeaseUntil" TIMESTAMP(3),
  ADD COLUMN "gmailSyncLeaseToken" TEXT;
