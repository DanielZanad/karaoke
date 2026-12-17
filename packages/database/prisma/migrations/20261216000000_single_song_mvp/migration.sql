CREATE TYPE "AudioAssetRole" AS ENUM ('ORIGINAL', 'NORMALIZED', 'INSTRUMENTAL', 'VOCALS');
CREATE TYPE "AudioAssetStatus" AS ENUM ('STORED', 'PROCESSING', 'READY', 'FAILED');
CREATE TYPE "ProcessingStatus" AS ENUM ('QUEUED', 'RUNNING', 'SUCCEEDED', 'FAILED');
CREATE TYPE "LyricsStatus" AS ENUM ('SYNCED', 'UNSYNCED', 'NOT_FOUND');

CREATE TABLE "Song" (
  "id" UUID NOT NULL,
  "title" VARCHAR(500) NOT NULL,
  "artist" VARCHAR(500),
  "album" VARCHAR(500),
  "durationMs" INTEGER,
  "thumbnailUrl" VARCHAR(2048),
  "source" VARCHAR(50) NOT NULL,
  "sourceId" VARCHAR(255),
  "sourceUrl" VARCHAR(2048),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "Song_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "AudioAsset" (
  "id" UUID NOT NULL,
  "songId" UUID NOT NULL,
  "role" "AudioAssetRole" NOT NULL,
  "status" "AudioAssetStatus" NOT NULL DEFAULT 'STORED',
  "acquisitionMethod" VARCHAR(50) NOT NULL DEFAULT 'USER_UPLOAD',
  "permittedUse" BOOLEAN NOT NULL DEFAULT false,
  "storageKey" VARCHAR(1024) NOT NULL,
  "checksum" VARCHAR(64),
  "mimeType" VARCHAR(255) NOT NULL,
  "sizeBytes" BIGINT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "AudioAsset_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ProcessingJob" (
  "id" UUID NOT NULL,
  "songId" UUID NOT NULL,
  "inputAssetId" UUID NOT NULL,
  "status" "ProcessingStatus" NOT NULL DEFAULT 'QUEUED',
  "progress" INTEGER NOT NULL DEFAULT 0,
  "attempt" INTEGER NOT NULL DEFAULT 0,
  "maxAttempts" INTEGER NOT NULL DEFAULT 3,
  "errorCode" VARCHAR(100),
  "errorMessage" VARCHAR(2000),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  "startedAt" TIMESTAMP(3),
  "finishedAt" TIMESTAMP(3),
  CONSTRAINT "ProcessingJob_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "Lyrics" (
  "id" UUID NOT NULL,
  "songId" UUID NOT NULL,
  "provider" VARCHAR(50) NOT NULL DEFAULT 'LRCLIB',
  "status" "LyricsStatus" NOT NULL,
  "language" VARCHAR(20),
  "rawSyncedLyrics" TEXT,
  "plainLyrics" TEXT,
  "providerResponse" JSONB,
  "fetchedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "Lyrics_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "LyricsLine" (
  "id" UUID NOT NULL,
  "lyricsId" UUID NOT NULL,
  "position" INTEGER NOT NULL,
  "timestampMs" INTEGER NOT NULL,
  "text" TEXT NOT NULL,
  CONSTRAINT "LyricsLine_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "Song_source_sourceId_key" ON "Song"("source", "sourceId");
CREATE INDEX "Song_title_artist_idx" ON "Song"("title", "artist");
CREATE UNIQUE INDEX "AudioAsset_storageKey_key" ON "AudioAsset"("storageKey");
CREATE UNIQUE INDEX "AudioAsset_checksum_key" ON "AudioAsset"("checksum");
CREATE INDEX "AudioAsset_songId_role_idx" ON "AudioAsset"("songId", "role");
CREATE INDEX "ProcessingJob_songId_createdAt_idx" ON "ProcessingJob"("songId", "createdAt");
CREATE INDEX "ProcessingJob_status_createdAt_idx" ON "ProcessingJob"("status", "createdAt");
CREATE UNIQUE INDEX "Lyrics_songId_key" ON "Lyrics"("songId");
CREATE UNIQUE INDEX "LyricsLine_lyricsId_position_key" ON "LyricsLine"("lyricsId", "position");
CREATE INDEX "LyricsLine_lyricsId_timestampMs_idx" ON "LyricsLine"("lyricsId", "timestampMs");

ALTER TABLE "AudioAsset" ADD CONSTRAINT "AudioAsset_songId_fkey" FOREIGN KEY ("songId") REFERENCES "Song"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ProcessingJob" ADD CONSTRAINT "ProcessingJob_songId_fkey" FOREIGN KEY ("songId") REFERENCES "Song"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ProcessingJob" ADD CONSTRAINT "ProcessingJob_inputAssetId_fkey" FOREIGN KEY ("inputAssetId") REFERENCES "AudioAsset"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Lyrics" ADD CONSTRAINT "Lyrics_songId_fkey" FOREIGN KEY ("songId") REFERENCES "Song"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "LyricsLine" ADD CONSTRAINT "LyricsLine_lyricsId_fkey" FOREIGN KEY ("lyricsId") REFERENCES "Lyrics"("id") ON DELETE CASCADE ON UPDATE CASCADE;
