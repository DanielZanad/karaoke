CREATE TYPE "AcquisitionStatus" AS ENUM ('QUEUED', 'RUNNING', 'SUCCEEDED', 'FAILED');

ALTER TABLE "Song" ADD COLUMN "sourceAccountId" VARCHAR(255);

CREATE TABLE "YouTubeAcquisitionJob" (
  "id" UUID NOT NULL,
  "songId" UUID NOT NULL,
  "status" "AcquisitionStatus" NOT NULL DEFAULT 'QUEUED',
  "progress" INTEGER NOT NULL DEFAULT 0,
  "attempt" INTEGER NOT NULL DEFAULT 1,
  "maxAttempts" INTEGER NOT NULL DEFAULT 3,
  "permissionConfirmed" BOOLEAN NOT NULL DEFAULT false,
  "storageKey" VARCHAR(1024) NOT NULL,
  "errorCode" VARCHAR(100),
  "errorMessage" VARCHAR(2000),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  "startedAt" TIMESTAMP(3),
  "finishedAt" TIMESTAMP(3),
  CONSTRAINT "YouTubeAcquisitionJob_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "YouTubeAcquisitionJob_songId_key" ON "YouTubeAcquisitionJob"("songId");
CREATE UNIQUE INDEX "YouTubeAcquisitionJob_storageKey_key" ON "YouTubeAcquisitionJob"("storageKey");
CREATE INDEX "YouTubeAcquisitionJob_status_createdAt_idx" ON "YouTubeAcquisitionJob"("status", "createdAt");

ALTER TABLE "YouTubeAcquisitionJob" ADD CONSTRAINT "YouTubeAcquisitionJob_songId_fkey" FOREIGN KEY ("songId") REFERENCES "Song"("id") ON DELETE CASCADE ON UPDATE CASCADE;
