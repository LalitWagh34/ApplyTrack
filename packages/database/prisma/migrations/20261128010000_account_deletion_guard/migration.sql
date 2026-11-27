-- Additive guard only. This migration does not delete any account or application data.
ALTER TABLE "User" ADD COLUMN "deletionRequestedAt" TIMESTAMP(3);
