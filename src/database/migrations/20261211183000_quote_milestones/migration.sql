-- Quote payment mode + staged milestones (FULL default for legacy rows).

CREATE TYPE "QuotePaymentType" AS ENUM ('FULL', 'MILESTONE');
CREATE TYPE "QuoteMilestoneStatus" AS ENUM ('PENDING', 'LOCKED', 'COMPLETED');

ALTER TABLE "quotes"
  ADD COLUMN "payment_type" "QuotePaymentType" NOT NULL DEFAULT 'FULL';

CREATE TABLE "quote_milestones" (
  "id" UUID NOT NULL,
  "quote_id" UUID NOT NULL,
  "job_id" UUID NOT NULL,
  "title" VARCHAR(255) NOT NULL,
  "description" TEXT,
  "amount" DECIMAL(10,2) NOT NULL,
  "sort_order" INTEGER NOT NULL DEFAULT 0,
  "status" "QuoteMilestoneStatus" NOT NULL DEFAULT 'LOCKED',
  "is_paid" BOOLEAN NOT NULL DEFAULT false,
  "paid_at" TIMESTAMP(3),
  "payment_request_id" UUID,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "quote_milestones_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "quote_milestones_payment_request_id_key" ON "quote_milestones"("payment_request_id");
CREATE INDEX "quote_milestones_quote_id_sort_order_idx" ON "quote_milestones"("quote_id", "sort_order");
CREATE INDEX "quote_milestones_job_id_status_idx" ON "quote_milestones"("job_id", "status");

ALTER TABLE "quote_milestones"
  ADD CONSTRAINT "quote_milestones_quote_id_fkey"
  FOREIGN KEY ("quote_id") REFERENCES "quotes"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "quote_milestones"
  ADD CONSTRAINT "quote_milestones_job_id_fkey"
  FOREIGN KEY ("job_id") REFERENCES "jobs"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "quote_milestones"
  ADD CONSTRAINT "quote_milestones_payment_request_id_fkey"
  FOREIGN KEY ("payment_request_id") REFERENCES "trader_payment_requests"("id") ON DELETE SET NULL ON UPDATE CASCADE;
