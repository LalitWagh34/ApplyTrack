-- Additive usage accounting only. No user records or existing tables are changed.
CREATE TABLE "AiUsageCounter" (
  "scope" TEXT NOT NULL,
  "day" TEXT NOT NULL,
  "requests" INTEGER NOT NULL DEFAULT 0,
  "reservedTokens" INTEGER NOT NULL DEFAULT 0,
  CONSTRAINT "AiUsageCounter_pkey" PRIMARY KEY ("scope", "day"),
  CONSTRAINT "AiUsageCounter_nonnegative" CHECK ("requests" >= 0 AND "reservedTokens" >= 0)
);
