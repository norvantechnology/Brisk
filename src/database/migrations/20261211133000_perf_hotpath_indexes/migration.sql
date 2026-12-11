-- Performance-only indexes for trader My Jobs / payment-request hot paths.
-- Same queries and results; faster lookups. No schema/data behavior change.

CREATE INDEX IF NOT EXISTS "jobs_trader_id_idx" ON "jobs"("trader_id");
CREATE INDEX IF NOT EXISTS "jobs_trader_id_status_idx" ON "jobs"("trader_id", "status");
CREATE INDEX IF NOT EXISTS "jobs_status_updated_at_idx" ON "jobs"("status", "updated_at");

CREATE INDEX IF NOT EXISTS "bookings_trader_id_idx" ON "bookings"("trader_id");
CREATE INDEX IF NOT EXISTS "bookings_trader_id_status_idx" ON "bookings"("trader_id", "status");

CREATE INDEX IF NOT EXISTS "trader_payment_requests_job_id_customer_id_status_idx"
  ON "trader_payment_requests"("job_id", "customer_id", "status");

CREATE INDEX IF NOT EXISTS "job_materials_job_id_trader_id_idx"
  ON "job_materials"("job_id", "trader_id");
