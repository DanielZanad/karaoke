-- CreateEnum
CREATE TYPE "QueueItemStatus" AS ENUM ('QUEUED', 'PLAYING', 'PLAYED', 'SKIPPED', 'REMOVED');

-- CreateEnum
CREATE TYPE "PlaybackStatus" AS ENUM ('IDLE', 'PLAYING', 'PAUSED');

-- AlterTable
ALTER TABLE "Party" ADD COLUMN     "allowDuplicateRequests" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "currentQueueItemId" UUID,
ADD COLUMN     "maxQueuedPerParticipant" INTEGER,
ADD COLUMN     "playbackPositionMs" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "playbackStatus" "PlaybackStatus" NOT NULL DEFAULT 'IDLE',
ADD COLUMN     "playbackUpdatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
ADD COLUMN     "playbackVersion" INTEGER NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "QueueItem" (
    "id" UUID NOT NULL,
    "partyId" UUID NOT NULL,
    "songId" UUID NOT NULL,
    "requestedById" UUID NOT NULL,
    "status" "QueueItemStatus" NOT NULL DEFAULT 'QUEUED',
    "position" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "startedAt" TIMESTAMP(3),
    "endedAt" TIMESTAMP(3),

    CONSTRAINT "QueueItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "QueueItemSinger" (
    "queueItemId" UUID NOT NULL,
    "participantId" UUID NOT NULL,
    "order" INTEGER NOT NULL,

    CONSTRAINT "QueueItemSinger_pkey" PRIMARY KEY ("queueItemId","participantId")
);

-- CreateIndex
CREATE INDEX "QueueItem_partyId_status_position_idx" ON "QueueItem"("partyId", "status", "position");

-- CreateIndex
CREATE INDEX "QueueItem_partyId_songId_status_idx" ON "QueueItem"("partyId", "songId", "status");

-- CreateIndex
CREATE INDEX "QueueItem_requestedById_status_idx" ON "QueueItem"("requestedById", "status");

-- CreateIndex
CREATE INDEX "QueueItemSinger_participantId_idx" ON "QueueItemSinger"("participantId");

-- CreateIndex
CREATE UNIQUE INDEX "Party_currentQueueItemId_key" ON "Party"("currentQueueItemId");

-- AddForeignKey
ALTER TABLE "Party" ADD CONSTRAINT "Party_currentQueueItemId_fkey" FOREIGN KEY ("currentQueueItemId") REFERENCES "QueueItem"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "QueueItem" ADD CONSTRAINT "QueueItem_partyId_fkey" FOREIGN KEY ("partyId") REFERENCES "Party"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "QueueItem" ADD CONSTRAINT "QueueItem_songId_fkey" FOREIGN KEY ("songId") REFERENCES "Song"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "QueueItem" ADD CONSTRAINT "QueueItem_requestedById_fkey" FOREIGN KEY ("requestedById") REFERENCES "Participant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "QueueItemSinger" ADD CONSTRAINT "QueueItemSinger_queueItemId_fkey" FOREIGN KEY ("queueItemId") REFERENCES "QueueItem"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "QueueItemSinger" ADD CONSTRAINT "QueueItemSinger_participantId_fkey" FOREIGN KEY ("participantId") REFERENCES "Participant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

