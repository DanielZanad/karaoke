-- Processing jobs gain a kind: existing jobs are vocal separations.
CREATE TYPE "ProcessingKind" AS ENUM ('SEPARATION', 'TRANSCRIPTION');

ALTER TABLE "ProcessingJob" ADD COLUMN "kind" "ProcessingKind" NOT NULL DEFAULT 'SEPARATION';

CREATE INDEX "ProcessingJob_songId_kind_createdAt_idx" ON "ProcessingJob"("songId", "kind", "createdAt");

-- Lyrics transcribed from a song's separated vocals.
CREATE TABLE "VocalTranscript" (
    "id" UUID NOT NULL,
    "songId" UUID NOT NULL,
    "jobId" UUID NOT NULL,
    "language" VARCHAR(20),
    "model" VARCHAR(50) NOT NULL,
    "lines" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "VocalTranscript_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "VocalTranscript_songId_key" ON "VocalTranscript"("songId");

ALTER TABLE "VocalTranscript" ADD CONSTRAINT "VocalTranscript_songId_fkey" FOREIGN KEY ("songId") REFERENCES "Song"("id") ON DELETE CASCADE ON UPDATE CASCADE;
