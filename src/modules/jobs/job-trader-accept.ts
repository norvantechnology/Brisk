import { JobStatus, Prisma } from '@prisma/client';

const WAITING_STATUSES: JobStatus[] = [
  JobStatus.PUBLISHED,
  JobStatus.QUOTED,
  JobStatus.PAYMENT_PENDING,
  JobStatus.ACCEPTED,
  JobStatus.SCHEDULED,
];

export type TraderAcceptJobState = {
  traderId?: string | null;
  offerId?: string | null;
  status: JobStatus;
  traderAcceptedAt?: Date | string | null;
  booking?: {
    arrivedAt?: Date | string | null;
    finishedAt?: Date | string | null;
  } | null;
};

const progressed = (job: TraderAcceptJobState): boolean =>
  Boolean(job.booking?.arrivedAt) ||
  Boolean(job.booking?.finishedAt) ||
  job.status === JobStatus.IN_PROGRESS ||
  job.status === JobStatus.COMPLETED;

/**
 * Marketplace jobs write traderId on View & Accept.
 * Offer jobs already have traderId, so confirmation is traderAcceptedAt or work started.
 * Jobs assigned before traderAcceptedAt existed stay confirmed when traderId is set and offerId is null.
 */
export const traderHasConfirmedJob = (job: TraderAcceptJobState): boolean => {
  if (job.traderAcceptedAt) return true;
  if (progressed(job)) return true;
  if (
    job.traderId &&
    !job.offerId &&
    (job.status === JobStatus.ACCEPTED || job.status === JobStatus.SCHEDULED)
  ) {
    return true;
  }
  return false;
};

/** Paid (or open) job still waiting for this trader to tap View & Accept. */
export const jobAwaitsTraderConfirmation = (
  job: TraderAcceptJobState,
  traderId: string
): boolean => {
  if (traderHasConfirmedJob(job)) return false;
  if (job.status === JobStatus.CANCELLED) return false;
  if (!WAITING_STATUSES.includes(job.status)) return false;
  if (job.traderId && job.traderId !== traderId) return false;
  return true;
};

/** Prisma filter for jobs that still need View & Accept. */
export const traderConfirmationPendingJobWhere = (traderId: string): Prisma.JobWhereInput => ({
  traderAcceptedAt: null,
  status: { in: WAITING_STATUSES },
  OR: [{ traderId: null }, { traderId }],
  AND: [
    {
      OR: [{ booking: null }, { booking: { arrivedAt: null, finishedAt: null } }],
    },
    {
      OR: [
        { traderId: null },
        { offerId: { not: null } },
        {
          status: {
            in: [JobStatus.PUBLISHED, JobStatus.QUOTED, JobStatus.PAYMENT_PENDING],
          },
        },
      ],
    },
  ],
});
