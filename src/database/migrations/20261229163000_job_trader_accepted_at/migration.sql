-- Trader View & Accept timestamp. Offer jobs already store traderId at create,
-- so traderId alone cannot mean the trader confirmed the job.
ALTER TABLE "jobs" ADD COLUMN IF NOT EXISTS "trader_accepted_at" TIMESTAMP(3);

-- Jobs already started or finished were confirmed.
UPDATE "jobs" AS j
SET "trader_accepted_at" = COALESCE(b."arrived_at", b."finished_at", j."updated_at", j."created_at")
FROM "bookings" AS b
WHERE b."job_id" = j."id"
  AND j."trader_accepted_at" IS NULL
  AND j."trader_id" IS NOT NULL
  AND (
    b."arrived_at" IS NOT NULL
    OR b."finished_at" IS NOT NULL
    OR j."status" IN ('IN_PROGRESS', 'COMPLETED')
  );

UPDATE "jobs"
SET "trader_accepted_at" = COALESCE("updated_at", "created_at")
WHERE "trader_accepted_at" IS NULL
  AND "trader_id" IS NOT NULL
  AND "status" IN ('IN_PROGRESS', 'COMPLETED');

-- Marketplace jobs write traderId only on View & Accept.
-- Leave paid offer jobs that never started unconfirmed so the trader can still accept.
UPDATE "jobs"
SET "trader_accepted_at" = COALESCE("updated_at", "created_at")
WHERE "trader_accepted_at" IS NULL
  AND "trader_id" IS NOT NULL
  AND "offer_id" IS NULL
  AND "status" IN ('ACCEPTED', 'SCHEDULED', 'IN_PROGRESS', 'COMPLETED');
