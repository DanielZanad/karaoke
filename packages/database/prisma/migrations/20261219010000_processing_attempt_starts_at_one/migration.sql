-- Attempts are 1-based in the worker contracts (audio-processing v1: attempt >= 1).
ALTER TABLE "ProcessingJob" ALTER COLUMN "attempt" SET DEFAULT 1;

-- Unfinished attempt-0 jobs go back to the outbox with a valid attempt; the
-- reconciler re-dispatches them and old attempt-0 messages are acknowledged
-- as stale by the worker.
UPDATE "ProcessingJob"
SET "attempt" = 1, "status" = 'QUEUED', "progress" = 0, "enqueuedAt" = NULL, "startedAt" = NULL
WHERE "attempt" = 0 AND "status" IN ('QUEUED', 'RUNNING');

UPDATE "ProcessingJob" SET "attempt" = 1 WHERE "attempt" = 0;
