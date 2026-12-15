-- Customer publish timestamp for trader Job Details / Discover.
ALTER TABLE "jobs" ADD COLUMN IF NOT EXISTS "published_at" TIMESTAMP(3);

-- Existing non-draft jobs: treat created_at as published time (best available history).
UPDATE "jobs"
SET "published_at" = "created_at"
WHERE "published_at" IS NULL
  AND "status" <> 'DRAFT';
