-- Additive Saved Jobs storage. Existing application records are unchanged.
CREATE TABLE "SavedJob" (
  "id" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "createRequestId" TEXT NOT NULL,
  "companyName" TEXT NOT NULL,
  "roleTitle" TEXT NOT NULL,
  "jobUrl" TEXT,
  "urlFingerprint" TEXT,
  "location" TEXT,
  "salaryRange" TEXT,
  "jobDescription" TEXT,
  "notes" TEXT,
  "priority" "PriorityLevel" NOT NULL DEFAULT 'MEDIUM',
  "deadline" TIMESTAMP(3),
  "applicationId" TEXT,
  "appliedAt" TIMESTAMP(3),
  "isArchived" BOOLEAN NOT NULL DEFAULT false,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "SavedJob_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "SavedJob_userId_createRequestId_key" ON "SavedJob"("userId", "createRequestId");
CREATE INDEX "SavedJob_userId_isArchived_appliedAt_idx" ON "SavedJob"("userId", "isArchived", "appliedAt");
CREATE INDEX "SavedJob_userId_urlFingerprint_idx" ON "SavedJob"("userId", "urlFingerprint");
CREATE INDEX "SavedJob_applicationId_idx" ON "SavedJob"("applicationId");
ALTER TABLE "SavedJob" ADD CONSTRAINT "SavedJob_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "SavedJob" ADD CONSTRAINT "SavedJob_applicationId_fkey" FOREIGN KEY ("applicationId") REFERENCES "Application"("id") ON DELETE SET NULL ON UPDATE CASCADE;
