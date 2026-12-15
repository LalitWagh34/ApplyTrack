-- Preserve the primary thread while allowing additional conversations. Each
-- user has one verified, identity-pinned Gmail connection. Ownership includes
-- archived applications, so a dismissed thread cannot be imported elsewhere.
BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE UNIQUE INDEX "Application_id_userId_key" ON "Application"("id", "userId");

CREATE TABLE "ApplicationEmailThread" (
  "id" TEXT NOT NULL,
  "applicationId" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "threadId" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ApplicationEmailThread_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ApplicationEmailThread_applicationId_userId_fkey"
    FOREIGN KEY ("applicationId", "userId") REFERENCES "Application"("id", "userId")
    ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "ApplicationEmailThread_userId_threadId_key" ON "ApplicationEmailThread"("userId", "threadId");
CREATE INDEX "ApplicationEmailThread_applicationId_idx" ON "ApplicationEmailThread"("applicationId");

INSERT INTO "ApplicationEmailThread" ("id", "applicationId", "userId", "threadId")
SELECT 'legacy-' || md5("userId" || ':' || "gmailThreadId"), "id", "userId", "gmailThreadId"
FROM "Application" WHERE "gmailThreadId" IS NOT NULL AND "gmailThreadId" <> ''
ON CONFLICT ("userId", "threadId") DO NOTHING;

COMMIT;
