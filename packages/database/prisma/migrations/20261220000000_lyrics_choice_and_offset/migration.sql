-- Lyrics chosen by the user from provider candidates, and a per-song timing
-- shift (e.g. official videos with an intro the album timing lacks).
ALTER TABLE "Lyrics" ADD COLUMN "providerId" VARCHAR(50);
ALTER TABLE "Lyrics" ADD COLUMN "offsetMs" INTEGER NOT NULL DEFAULT 0;

-- Backfill the provider id from the stored LRCLIB response.
UPDATE "Lyrics"
SET "providerId" = "providerResponse"->>'id'
WHERE "providerResponse" IS NOT NULL
  AND jsonb_typeof("providerResponse") = 'object'
  AND "providerResponse" ? 'id';
