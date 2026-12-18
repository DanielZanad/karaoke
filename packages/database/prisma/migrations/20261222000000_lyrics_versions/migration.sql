-- AlterTable
ALTER TABLE "Lyrics" ADD COLUMN     "versionId" UUID;

-- CreateTable
CREATE TABLE "LyricsVersion" (
    "id" UUID NOT NULL,
    "songId" UUID NOT NULL,
    "number" INTEGER NOT NULL,
    "provider" VARCHAR(50) NOT NULL,
    "providerId" VARCHAR(50),
    "status" "LyricsStatus" NOT NULL,
    "language" VARCHAR(20),
    "rawSyncedLyrics" TEXT,
    "plainLyrics" TEXT,
    "providerResponse" JSONB,
    "lines" JSONB NOT NULL,
    "offsetMs" INTEGER NOT NULL DEFAULT 0,
    "checksum" VARCHAR(80) NOT NULL,
    "note" VARCHAR(200),
    "basedOnVersionId" UUID,
    "createdByUserId" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LyricsVersion_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "LyricsVersion_songId_checksum_idx" ON "LyricsVersion"("songId", "checksum");

-- CreateIndex
CREATE UNIQUE INDEX "LyricsVersion_songId_number_key" ON "LyricsVersion"("songId", "number");

-- AddForeignKey
ALTER TABLE "Lyrics" ADD CONSTRAINT "Lyrics_versionId_fkey" FOREIGN KEY ("versionId") REFERENCES "LyricsVersion"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LyricsVersion" ADD CONSTRAINT "LyricsVersion_songId_fkey" FOREIGN KEY ("songId") REFERENCES "Song"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LyricsVersion" ADD CONSTRAINT "LyricsVersion_basedOnVersionId_fkey" FOREIGN KEY ("basedOnVersionId") REFERENCES "LyricsVersion"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LyricsVersion" ADD CONSTRAINT "LyricsVersion_createdByUserId_fkey" FOREIGN KEY ("createdByUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- Backfill: each song's current lyrics become its version 1, so they are
-- kept when other lyrics are chosen or an edit is saved. Legacy checksums
-- are unique placeholders (content checksums are computed by the API).
INSERT INTO "LyricsVersion" (
    "id", "songId", "number", "provider", "providerId", "status", "language",
    "rawSyncedLyrics", "plainLyrics", "providerResponse", "lines", "offsetMs",
    "checksum", "createdAt"
)
SELECT
    gen_random_uuid(), l."songId", 1, l."provider", l."providerId", l."status",
    l."language", l."rawSyncedLyrics", l."plainLyrics", l."providerResponse",
    COALESCE(
        (SELECT jsonb_agg(jsonb_build_object('timestampMs', ll."timestampMs", 'text', ll."text") ORDER BY ll."position")
         FROM "LyricsLine" ll WHERE ll."lyricsId" = l."id"),
        '[]'::jsonb
    ),
    l."offsetMs", 'legacy:' || l."id", l."fetchedAt"
FROM "Lyrics" l
WHERE l."status" <> 'NOT_FOUND';

UPDATE "Lyrics" l SET "versionId" = v."id"
FROM "LyricsVersion" v
WHERE v."songId" = l."songId" AND v."number" = 1 AND l."status" <> 'NOT_FOUND';
