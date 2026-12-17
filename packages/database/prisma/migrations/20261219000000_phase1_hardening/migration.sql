-- DropIndex
DROP INDEX "AudioAsset_checksum_key";

-- AlterTable
ALTER TABLE "ProcessingJob" ADD COLUMN     "enqueuedAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "Song" ADD COLUMN     "addedByUserId" UUID,
ADD COLUMN     "permissionConfirmedAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "YouTubeAcquisitionJob" ADD COLUMN     "enqueuedAt" TIMESTAMP(3);

-- CreateIndex
CREATE INDEX "AudioAsset_checksum_idx" ON "AudioAsset"("checksum");

-- AddForeignKey
ALTER TABLE "Song" ADD CONSTRAINT "Song_addedByUserId_fkey" FOREIGN KEY ("addedByUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- Data: originals are servable once stored; one status for every source.
UPDATE "AudioAsset" SET "status" = 'READY' WHERE "role" = 'ORIGINAL' AND "status" = 'STORED';

-- Data: jobs that existed before the outbox marker are assumed to be on the queue already.
UPDATE "ProcessingJob" SET "enqueuedAt" = "updatedAt" WHERE "status" IN ('QUEUED', 'RUNNING');
UPDATE "YouTubeAcquisitionJob" SET "enqueuedAt" = "updatedAt" WHERE "status" IN ('QUEUED', 'RUNNING');
