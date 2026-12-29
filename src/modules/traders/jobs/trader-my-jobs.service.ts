import { jobServiceAddress } from '../../../utils/job-service-address';
import { resolveJobPaymentDetails } from '../../jobs/job-payment-details';
import {
  BookingStatus,
  InvoiceStatus,
  JobPhotoKind,
  JobQuoteType,
  JobStatus,
  PaymentStatus,
  Prisma,
  QuoteMilestoneStatus,
  QuotePaymentType,
  QuoteStatus,
  SiteVisitTimeSlot,
  TraderPaymentRequestStatus,
  TraderPaymentRequestType,
  TraderSiteVisitStatus,
  UserRole,
  type TraderPaymentRequest,
} from '@prisma/client';
import {
  buildMilestonePaymentFields,
  canEditAcceptedMilestoneQuote,
  allQuoteMilestonesPaid,
  isMilestonePaymentType,
  resolveNextUnpaidMilestone,
  resolveTraderMilestoneRequestAmount,
  shouldUseMilestonePartialPayment,
  sumPaidMilestoneAmount,
  sumCustomerInvoiceDisplayTotal,
  syncQuoteMilestones,
  unlockNextLockedMilestone,
  validateMilestonePayload,
} from '../../jobs/quote-milestones';
import { prisma } from '../../../config/database';
import { BadRequestError, ConflictError, NotFoundError } from '../../../utils/errors';
import { buildPaginationMeta } from '../../../utils/pagination';
import { dateRangeWhere } from '../../../utils/list-filters';
import { SITE_VISIT_SLOT_DEFS, upsertSiteVisit } from './trader-jobs.service';
import { isPaidMaterialLocked, latestPaidMaterialsAt } from './material-delete-lock';
import { resolveStoredDurationLabel } from '../../jobs/jobs.form-config';
import {
  toCalendarDateKey,
  toCalendarDateTime,
  formatScheduleDisplay,
} from '../../../utils/calendar-date';
import { getPlatformSetting } from '../../settings/platform-settings.service';
import {
  computeInvoiceBreakdown,
  computeTraderOfferDiscount,
  formatSlotClock,
  generateBookingRef,
} from '../../jobs/jobs.service';
import {
  buildListOrderBy,
  pageIdsByComputedKey,
  resolveSortDir,
  type SortDir,
} from '../../../utils/list-sort';
import { resolveCategoryIconUrl } from '../../categories/categories.serializers';
import {
  asBriskCurrency,
  currencyCodeFromCountry,
  convertAmount,
  resolveDiscoverCurrency,
} from '../../../services/currency.service';
import {
  emitJobAccept,
  emitJobAcceptCancelled,
  emitJobDeclined,
  emitJobStatusChanged,
  emitPaymentRequested,
  emitQuoteReceived,
  pushUserNotification,
} from '../../../sockets/realtime';
import { createAdminNotifications } from '../../admin/admin-notifications/admin-notifications.service';
import * as chatService from '../../chat/chat.service';
import {
  buildExtraMaterialsCharge,
  buildJobPaymentBreakdown,
  generateInvoiceNumber,
  isAwaitingUpfrontPayment,
  isBookingUpfrontInvoiceCleared,
  isSiteVisitFeeSettled,
  resolveIsTraderVatRegistered,
} from '../../jobs/job-payment-state';
import {
  jobAwaitsTraderConfirmation,
  traderConfirmationPendingJobWhere,
  traderHasConfirmedJob,
} from '../../jobs/job-trader-accept';
import { resolvePricingRuleForJob } from '../../admin/admin-pricing/pricing-resolver.service';
import { buildQaFormAnswerList } from '../../jobs/jobs.qa-form';
import type { MyJobReviewInput, MyJobsListQuery } from './trader-my-jobs.validation';
import {
  rememberTraderDeviceOrigin,
  resolveTraderOrigin,
  type Origin,
} from '../../../utils/trader-origin';

const EARTH_RADIUS_KM = 6371;
type MyJobsTab = 'ACTIVE' | 'COMPLETED' | 'OTHER';

const ACTIVE_JOB_STATUSES: JobStatus[] = [
  JobStatus.ACCEPTED,
  JobStatus.SCHEDULED,
  JobStatus.IN_PROGRESS,
];

type FlowStatus =
  | 'CANCELLED'
  | 'READY_TO_ARRIVE'
  | 'ARRIVED'
  | 'WORK_PROOF_PENDING'
  | 'READY_TO_FINISH'
  | 'SITE_VISIT_IN_PROGRESS'
  | 'SITE_VISIT_PAYMENT_PENDING'
  | 'PARTIAL_PAYMENT_PENDING'
  | 'PARTIALLY_PAID'
  /** Work finished; trader must open Payment Request screen (not Completed yet). */
  | 'PAYMENT_REQUEST_PENDING'
  | 'AWAITING_PAYMENT'
  | 'COMPLETED'
  | 'OPEN';

const money = (v: Prisma.Decimal | number | null | undefined): number => {
  if (v == null) return 0;
  return Number(v);
};

const round2 = (n: number) => Math.round(n * 100) / 100;

const sumPaidAmount = (
  requests: { status: TraderPaymentRequestStatus; totalAmount: Prisma.Decimal | number }[]
) =>
  round2(
    requests
      .filter((r) => r.status === TraderPaymentRequestStatus.PAID)
      .reduce((s, r) => s + money(r.totalAmount), 0)
  );

const getJobPaidAmount = (job: {
  paymentRequests?: { status: TraderPaymentRequestStatus; totalAmount: Prisma.Decimal | number }[] | null;
  booking?: { invoice?: { status: string; totalAmount: Prisma.Decimal | number } | null } | null;
  siteVisitRequested?: boolean | null;
}) => {
  const requestsPaid = sumPaidAmount(job.paymentRequests ?? []);
  const upfrontPaid =
    job.booking?.invoice?.status === InvoiceStatus.PAID
      ? money(job.booking.invoice.totalAmount)
      : 0;
  return round2(requestsPaid + upfrontPaid);
};

const resolvePartialPaymentStatus = (
  jobAmount: number,
  alreadyPaid: number,
  hasOpenPartial: boolean
): string => {
  if (alreadyPaid <= 0 && !hasOpenPartial) return 'UNPAID';
  if (alreadyPaid > 0 && alreadyPaid < jobAmount) return 'PARTIALLY_PAID';
  if (alreadyPaid >= jobAmount && jobAmount > 0) return 'PAID';
  if (hasOpenPartial) return 'PENDING';
  return 'UNPAID';
};

const parsePage = (v?: string) => Math.max(1, Number.parseInt(v || '1', 10) || 1);
const parseLimit = (v?: string) => Math.min(50, Math.max(1, Number.parseInt(v || '20', 10) || 20));

const haversineKm = (a: Origin, b: Origin): number => {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const lat1 = toRad(a.lat);
  const lat2 = toRad(b.lat);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
  return EARTH_RADIUS_KM * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
};

const syntheticDistanceKm = (jobId: string): number => {
  let hash = 0;
  for (let i = 0; i < jobId.length; i += 1) {
    hash = (hash * 31 + jobId.charCodeAt(i)) >>> 0;
  }
  return Math.round((0.8 + (hash % 78) / 10) * 10) / 10;
};

const resolveJobCoords = (
  job: { id: string; latitude: number | null; longitude: number | null },
  origin: Origin
): Origin => {
  if (job.latitude != null && job.longitude != null) {
    return { lat: job.latitude, lng: job.longitude };
  }
  const d = syntheticDistanceKm(job.id);
  const bearing = (job.id.charCodeAt(0) % 360) * (Math.PI / 180);
  return {
    lat: origin.lat + (d / 111) * Math.cos(bearing),
    lng: origin.lng + (d / (111 * Math.cos((origin.lat * Math.PI) / 180) || 1)) * Math.sin(bearing),
  };
};

const getTraderContext = async (userId: string) => {
  const trader = await prisma.trader.findUnique({
    where: { userId },
    select: {
      id: true,
      userId: true,
      businessName: true,
      categoryId: true,
      serviceRadiusKm: true,
      serviceCenterLat: true,
      serviceCenterLng: true,
      lastDeviceLat: true,
      lastDeviceLng: true,
      lastDeviceAt: true,
      country: true,
      isVatRegistered: true,
      vatNumber: true,
      categories: { where: { isActive: true }, select: { categoryId: true } },
      user: { select: { fullName: true, preferredCurrency: true, country: true } },
    },
  });
  if (!trader) {
    throw new NotFoundError('Trader profile not found.');
  }
  return trader;
};

/**
 * Same origin rules as Discover:
 * 1) optional device `lat`/`lng`
 * 2) last device GPS from recent Discover (fixes socket `job:accept` without query params)
 * 3) trader service centre
 * 4) Dublin fallback
 */
const resolveOrigin = (
  trader: Parameters<typeof resolveTraderOrigin>[0],
  lat?: string | number | null,
  lng?: string | number | null
): Origin => resolveTraderOrigin(trader, lat, lng);

type OriginQuery = { lat?: string | number | null; lng?: string | number | null };

const traderJobAccessWhere = (traderId: string): Prisma.JobWhereInput => ({
  OR: [
    { traderId },
    // Include cancelled visits too — cancelled site-visit jobs still appear under OTHER.
    { siteVisitRequests: { some: { traderId } } },
    { quotes: { some: { traderId } } },
  ],
});

const tabStatusWhere = (tab: MyJobsTab, traderId: string): Prisma.JobWhereInput => {
  if (tab === 'ACTIVE') {
    // Assigned / in-progress only (traderId set after quote accepted + trader View & Accept).
    // Pre-assignment site-visit CONFIRMED / RESCHEDULE_REQUIRED stay on Jobs Queue (not Discover).
    // After assignment, customer reschedule keeps the job here on Active (not Discover).
    return {
      status: { notIn: [JobStatus.COMPLETED, JobStatus.CANCELLED] },
      OR: [
        { traderId },
        { status: JobStatus.IN_PROGRESS, booking: { traderId } },
        { status: JobStatus.SCHEDULED, booking: { traderId, invoice: { status: InvoiceStatus.PAID } } },
      ],
      AND: [
        // Paid jobs stay off Active until the trader taps View & Accept.
        {
          NOT: {
            AND: [
              traderConfirmationPendingJobWhere(traderId),
              { quotes: { some: { traderId, status: QuoteStatus.ACCEPTED } } },
            ],
          },
        },
        // Keep CONFIRMED site-visit jobs in Jobs Queue until site visit is completed.
        {
          NOT: {
            siteVisitRequests: {
              some: {
                traderId,
                status: TraderSiteVisitStatus.CONFIRMED,
              },
            },
          },
        },
        {
          OR: [
            {
              AND: [
                { OR: [{ booking: null }, { booking: { finishedAt: null } }] },
                {
                  OR: [
                    { status: { in: [...ACTIVE_JOB_STATUSES, JobStatus.PAYMENT_PENDING] } },
                    {
                      booking: {
                        traderId,
                        finishedAt: null,
                        status: { in: [BookingStatus.SCHEDULED, BookingStatus.IN_PROGRESS] },
                      },
                    },
                  ],
                },
              ],
            },
            // Work finished — unpaid (request not sent yet, or awaiting customer payment).
            {
              status: { in: [...ACTIVE_JOB_STATUSES, JobStatus.PAYMENT_PENDING] },
              booking: { traderId, finishedAt: { not: null } },
            },
          ],
        },
      ],
    };
  }
  if (tab === 'COMPLETED') {
    // Paid / fully complete only.
    return {
      OR: [{ traderId }, { booking: { traderId } }],
      status: JobStatus.COMPLETED,
      booking: { traderId, finishedAt: { not: null } },
    };
  }
  // OTHER tab = cancelled jobs only (not site-visit / quotes / other leftovers).
  return {
    OR: [
      { status: JobStatus.CANCELLED },
      { booking: { status: BookingStatus.CANCELLED } },
    ],
  };
};

/** My Jobs ACTIVE-tab jobs in the given categories (blocks deactivating those trades). */
export const listActiveJobsInCategories = (traderId: string, categoryIds: string[]) =>
  prisma.job.findMany({
    where: {
      AND: [
        traderJobAccessWhere(traderId),
        tabStatusWhere('ACTIVE', traderId),
        { categoryId: { in: categoryIds } },
      ],
    },
    orderBy: { createdAt: 'desc' },
    select: { id: true, jobRef: true, title: true, status: true, categoryId: true },
  });

/** Same count as My Jobs ACTIVE tab (`GET /traders/jobs/mine?tab=ACTIVE` meta.total). */
export const countActiveJobs = (traderId: string): Promise<number> =>
  prisma.job.count({
    where: { AND: [traderJobAccessWhere(traderId), tabStatusWhere('ACTIVE', traderId)] },
  });

const statusBadgeFor = (
  status: JobStatus,
  bookingStatus?: string | null,
  flowStatus?: FlowStatus
): string => {
  if (status === JobStatus.CANCELLED || bookingStatus === BookingStatus.CANCELLED) {
    return 'Cancelled';
  }
  if (flowStatus) {
    switch (flowStatus) {
      case 'READY_TO_ARRIVE':
        return 'Ready to Arrive';
      case 'ARRIVED':
        return 'Job Arrived';
      case 'WORK_PROOF_PENDING':
        return 'Work Proof';
      case 'READY_TO_FINISH':
        return 'In Progress';
      case 'SITE_VISIT_IN_PROGRESS':
        return 'Site Visit';
      case 'SITE_VISIT_PAYMENT_PENDING':
        return 'Site Visit Fee';
      case 'PARTIAL_PAYMENT_PENDING':
        return 'Partial Payment Pending';
      case 'PARTIALLY_PAID':
        return 'Partially Paid';
      case 'PAYMENT_REQUEST_PENDING':
        return 'Payment Request Pending';
      case 'AWAITING_PAYMENT':
        return 'Awaiting Brisk Payment';
      case 'COMPLETED':
        return 'Completed';
      case 'CANCELLED':
        return 'Cancelled';
      default:
        break;
    }
  }
  if (status === JobStatus.PAYMENT_PENDING) return 'Payment Pending';
  if (status === JobStatus.COMPLETED) return 'Completed';
  if (ACTIVE_JOB_STATUSES.includes(status)) return 'Active';
  return 'Open';
};

/** Machine-readable progress for Flutter ACTIVE vs COMPLETED UI. */
const resolveFlowStatus = (input: {
  status: JobStatus;
  bookingStatus?: string | null;
  arrivedAt?: Date | null;
  finishedAt?: Date | null;
  proofCount?: number;
  siteVisitStatus?: TraderSiteVisitStatus | null;
  hasSiteVisitPaymentRequest?: boolean;
  hasOpenPartialPayment?: boolean;
  /** Trader has sent FULL_JOB (or job is paid in full). */
  hasFinalPaymentRequest?: boolean;
  alreadyPaidAmount?: number;
  jobAmount?: number;
  /** Milestone plan fully collected. Later stages use amount-only charges, so leftover VAT is not a FULL request. */
  milestonePlanPaid?: boolean;
  /**
   * Milestone loop (Dipen): work proof done, unpaid stage remains, no open PARTIAL yet
   * → open Request Payment screen via PAYMENT_REQUEST_PENDING.
   */
  awaitingMilestonePaymentRequest?: boolean;
}): { flowStatus: FlowStatus; statusLabel: string } => {
  const {
    status,
    bookingStatus,
    arrivedAt,
    finishedAt,
    proofCount: _proofCount = 0,
    siteVisitStatus = null,
    hasSiteVisitPaymentRequest: _hasSiteVisitPaymentRequest = false,
    hasOpenPartialPayment = false,
    hasFinalPaymentRequest = false,
    alreadyPaidAmount = 0,
    jobAmount = 0,
    milestonePlanPaid = false,
    awaitingMilestonePaymentRequest = false,
  } = input;

  if (status === JobStatus.CANCELLED || bookingStatus === BookingStatus.CANCELLED) {
    return { flowStatus: 'CANCELLED', statusLabel: 'Cancelled' };
  }

  /** Assigned main job — work phase (Arrive / proof). Not site-visit fee collection. */
  const inAssignedWorkPhase =
    status === JobStatus.ACCEPTED ||
    status === JobStatus.SCHEDULED ||
    status === JobStatus.IN_PROGRESS;

  const visitActive =
    siteVisitStatus != null &&
    siteVisitStatus !== TraderSiteVisitStatus.CANCELLED &&
    siteVisitStatus !== TraderSiteVisitStatus.COMPLETED;

  // Pre-assignment only: open visit (PENDING / CONFIRMED / RESCHEDULE_REQUIRED).
  // Once assigned, fall through to READY_TO_ARRIVE even if visit is still open/rescheduled.
  if (visitActive && !arrivedAt && !finishedAt && !inAssignedWorkPhase) {
    return { flowStatus: 'SITE_VISIT_IN_PROGRESS', statusLabel: 'Site Visit In Progress' };
  }
  /**
   * Visit COMPLETED: do not force SITE_VISIT_PAYMENT_PENDING.
   * Pre-assignment → quotation (OPEN / Queue SUBMIT_QUOTE).
   * Assigned, not started → READY_TO_ARRIVE (incl. after customer reschedule).
   * Optional fee: `canRequestSiteVisitPayment` when fee > 0 and not yet requested.
   */

  // Milestone / part-payment loop (Dipen): use existing statuses only —
  // WORK_PROOF_PENDING ↔ PAYMENT_REQUEST_PENDING ↔ COMPLETED.

  if (finishedAt || status === JobStatus.COMPLETED) {
    if (milestonePlanPaid) {
      return { flowStatus: 'COMPLETED', statusLabel: 'Completed' };
    }
    if (status === JobStatus.COMPLETED || (jobAmount > 0 && alreadyPaidAmount >= jobAmount)) {
      return { flowStatus: 'COMPLETED', statusLabel: 'Completed' };
    }
    // Open PARTIAL or ready to request → Request Payment screen.
    if (hasOpenPartialPayment || !hasFinalPaymentRequest) {
      return { flowStatus: 'PAYMENT_REQUEST_PENDING', statusLabel: 'Payment Request Pending' };
    }
    if (hasFinalPaymentRequest) {
      return { flowStatus: 'AWAITING_PAYMENT', statusLabel: 'Awaiting Customer Payment' };
    }
    return { flowStatus: 'PAYMENT_REQUEST_PENDING', statusLabel: 'Payment Request Pending' };
  }
  // Before finish: unpaid upfront invoice (trader offer / Direct Trader).
  if (status === JobStatus.PAYMENT_PENDING) {
    return { flowStatus: 'AWAITING_PAYMENT', statusLabel: 'Awaiting Customer Payment' };
  }

  if (arrivedAt && !finishedAt) {
    // Waiting for customer milestone pay, or trader must open Request Payment after proof.
    if (
      hasOpenPartialPayment ||
      hasFinalPaymentRequest ||
      awaitingMilestonePaymentRequest
    ) {
      return { flowStatus: 'PAYMENT_REQUEST_PENDING', statusLabel: 'Payment Request Pending' };
    }
    return { flowStatus: 'WORK_PROOF_PENDING', statusLabel: 'Work Proof Pending' };
  }

  if (
    status === JobStatus.ACCEPTED ||
    status === JobStatus.SCHEDULED ||
    status === JobStatus.IN_PROGRESS
  ) {
    return { flowStatus: 'READY_TO_ARRIVE', statusLabel: 'Ready to Arrive' };
  }

  return { flowStatus: 'OPEN', statusLabel: 'Open' };
};

const isJobCancelled = (
  status: JobStatus,
  bookingStatus?: string | null
): boolean =>
  status === JobStatus.CANCELLED || bookingStatus === BookingStatus.CANCELLED;

/**
 * Milestone loop: only treat proof as "ready to request payment" if it was uploaded
 * after the latest paid milestone/partial. Otherwise My Jobs stays on Job Progress
 * (add materials + new proof) after the customer pays a mid-stage.
 */
const hasProofSinceLastPaidMilestone = (input: {
  proofPhotos: Array<{ createdAt?: Date | null }>;
  milestones?: Array<{ isPaid?: boolean; paidAt?: Date | null }> | null;
  paymentRequests?: Array<{
    type: string;
    status: string;
    title?: string | null;
    paidAt?: Date | null;
  }> | null;
}): boolean => {
  const proofs = input.proofPhotos ?? [];
  if (proofs.length === 0) return false;

  const paidTimes: number[] = [];
  for (const m of input.milestones ?? []) {
    if (m.isPaid && m.paidAt) paidTimes.push(new Date(m.paidAt).getTime());
  }
  for (const r of input.paymentRequests ?? []) {
    // Extra-materials PARTIALs must not start a new proof cycle — otherwise after the
    // customer pays materials, Submit & Next would demand another proof upload.
    if (
      r.type === TraderPaymentRequestType.PARTIAL &&
      r.status === TraderPaymentRequestStatus.PAID &&
      r.paidAt &&
      r.title !== 'Additional Materials Payment'
    ) {
      paidTimes.push(new Date(r.paidAt).getTime());
    }
  }
  const cycleStart = paidTimes.length ? Math.max(...paidTimes) : 0;
  if (cycleStart <= 0) return true;
  return proofs.some((p) => p.createdAt && new Date(p.createdAt).getTime() > cycleStart);
};

const formatFullAddress = (job: {
  addressLine: string | null;
  city: string | null;
  postcode: string | null;
  address?: {
    houseNumber: string | null;
    addressLine1: string;
    addressLine2: string | null;
    city: string;
    county: string | null;
    eircode: string | null;
    country: string;
  } | null;
}): string => {
  if (job.address) {
    const a = jobServiceAddress(job, job.address);
    return [
      [a.houseNumber, a.addressLine1].filter(Boolean).join(' '),
      a.addressLine2,
      a.city,
      a.county,
      a.eircode,
      a.country,
    ]
      .filter((p) => p && String(p).trim())
      .join(', ');
  }
  return [job.addressLine, job.city, job.postcode].filter(Boolean).join(', ') || 'Address TBD';
};

/** Shared shape for customer→trader and trader→customer ratings. */
const serializeJobReview = (
  review:
    | {
        stars: number;
        tags?: string[] | null;
        review: string | null;
        createdAt: Date;
      }
    | null
    | undefined
) =>
  review
    ? {
        rating: review.stars,
        tags: review.tags ?? [],
        comment: review.review,
        createdAt: review.createdAt,
      }
    : null;

/** @deprecated Use serializeJobReview — kept name for call-site clarity (customer→trader). */
const serializeCustomerJobReview = serializeJobReview;

const REVIEW_SELECT = {
  id: true,
  stars: true,
  tags: true,
  review: true,
  createdAt: true,
} as const;

/** Ensure job is accessible to this trader (assigned, site visit, or quote). */
const assertMyJob = async (traderId: string, jobId: string) => {
  const job = await prisma.job.findFirst({
    where: { id: jobId, ...traderJobAccessWhere(traderId) },
    include: {
      address: true,
      booking: {
        include: {
          invoice: {
            include: {
              payments: {
                orderBy: { createdAt: 'desc' },
                select: {
                  id: true,
                  transactionRef: true,
                  stripePaymentIntentId: true,
                  method: true,
                  amount: true,
                  currencyCode: true,
                  status: true,
                  paidAt: true,
                  cardBrand: true,
                  cardLast4: true,
                  createdAt: true,
                },
              },
            },
          },
          ratingReview: true,
          traderCustomerReview: true,
        },
      },
      customer: {
        select: {
          id: true,
          fullName: true,
          profilePhotoUrl: true,
          avgRating: true,
          mobileVerified: true,
          emailVerified: true,
          mobileNumber: true,
          preferredCurrency: true,
          country: true,
          _count: { select: { jobs: true, ratingsReceived: true } },
        },
      },
      category: { select: { id: true, name: true, iconName: true, urlSlug: true } },
      subcategory: { select: { id: true, name: true, urlSlug: true, qaFormSchema: true } },
      photos: { orderBy: { createdAt: 'asc' } },
      materials: {
        where: { traderId },
        orderBy: { createdAt: 'desc' },
      },
      quotes: {
        where: { traderId },
        orderBy: { createdAt: 'desc' },
        take: 1,
        include: {
          milestones: { orderBy: { sortOrder: 'asc' } },
        },
      },
      siteVisitRequests: {
        where: { traderId },
        take: 5,
        orderBy: { createdAt: 'desc' },
        include: {
          slots: {
            orderBy: { sortOrder: 'asc' },
          },
        },
      },
      paymentRequests: {
        where: { traderId },
        orderBy: { createdAt: 'desc' },
        take: 20,
      },
    },
  });
  if (!job) {
    throw new NotFoundError('Job not found or not available for this trader.');
  }
  return job;
};

/**
 * Quote from Discover Job Details OR My Jobs.
 * Open marketplace (PUBLISHED + unassigned) is allowed; already-linked jobs too.
 */
const assertJobForQuote = async (traderId: string, jobId: string) => {
  const jobQuoteSelect = {
    id: true,
    status: true,
    traderId: true,
    categoryId: true,
    siteVisitFee: true,
    siteVisitRequested: true,
    subcategory: { select: { siteVisitFee: true } },
    offer: { select: { currencyCode: true } },
    customer: { select: { preferredCurrency: true, country: true } },
    address: { select: { country: true } },
  } as const;

  const linked = await prisma.job.findFirst({
    where: { id: jobId, ...traderJobAccessWhere(traderId) },
    select: jobQuoteSelect,
  });
  if (linked) {
    if (linked.traderId && linked.traderId !== traderId) {
      throw new ConflictError('Job is already assigned to another trader.');
    }
    if (linked.status === JobStatus.PAYMENT_PENDING) {
      const [completedVisit, acceptedQuote] = await Promise.all([
        prisma.traderSiteVisitRequest.findFirst({
          where: { jobId, traderId, status: TraderSiteVisitStatus.COMPLETED },
          select: { id: true },
        }),
        prisma.quote.findFirst({
          where: { jobId, status: QuoteStatus.ACCEPTED },
          select: { id: true },
        }),
      ]);
      if (completedVisit && !acceptedQuote) {
        return linked;
      }
      // Accepted FULL stays locked. Accepted MILESTONE may still edit unpaid stages.
      const acceptedMilestone = await prisma.quote.findFirst({
        where: {
          jobId,
          traderId,
          status: QuoteStatus.ACCEPTED,
          paymentType: QuotePaymentType.MILESTONE,
        },
        select: { id: true, paymentType: true, status: true },
      });
      if (
        canEditAcceptedMilestoneQuote({
          paymentType: acceptedMilestone?.paymentType,
          quoteStatus: acceptedMilestone?.status,
          jobStatus: linked.status,
        })
      ) {
        return linked;
      }
    }
    if (
      linked.status === JobStatus.COMPLETED ||
      linked.status === JobStatus.PAYMENT_PENDING ||
      linked.status === JobStatus.CANCELLED
    ) {
      throw new BadRequestError('Quotes can no longer be submitted for this job.');
    }
    return linked;
  }

  const open = await prisma.job.findFirst({
    where: { id: jobId, status: JobStatus.PUBLISHED, traderId: null },
    select: jobQuoteSelect,
  });
  if (!open) {
    throw new NotFoundError('Job not found or no longer available for quoting.');
  }
  return open;
};

type MyJobRow = Awaited<ReturnType<typeof assertMyJob>>;

const materialsSummary = (materials: { price: Prisma.Decimal }[]) => {
  const total = round2(materials.reduce((s, m) => s + money(m.price), 0));
  return {
    count: materials.length,
    total,
  };
};

const resolveQuotePrice = (job: {
  quotes: { quotedAmount: Prisma.Decimal }[];
  serviceCharge?: Prisma.Decimal | null;
}): number | null => {
  const q = job.quotes[0];
  if (q) return money(q.quotedAmount);
  if (job.serviceCharge != null) return money(job.serviceCharge);
  return null;
};

/** Accept & Pay service amount: FULL = quote total; MILESTONE = current unpaid PENDING milestone. */
const resolveQuoteAcceptServiceCharge = (quote: {
  quotedAmount: Prisma.Decimal | number;
  paymentType?: string | null;
  milestones?: Array<{
    amount: Prisma.Decimal | number;
    status: string;
    isPaid: boolean;
  }> | null;
}): number => {
  if (!isMilestonePaymentType(quote.paymentType)) {
    return money(quote.quotedAmount);
  }
  const rows = quote.milestones ?? [];
  const due =
    rows.find((m) => !m.isPaid && m.status === QuoteMilestoneStatus.PENDING) ??
    rows.find((m) => !m.isPaid);
  return due ? money(due.amount) : money(quote.quotedAmount);
};

const buildActions = async (job: MyJobRow, traderId: string) => {
  const visit = job.siteVisitRequests[0] ?? null;
  const booking = job.booking;
  const assignedToThis = job.traderId === traderId;
  const cancelled = isJobCancelled(job.status, booking?.status ?? null);

  if (cancelled) {
    return {
      canArrive: false,
      canMarkFinished: false,
      canFinish: false,
      canAddMaterials: false,
      canSubmitQuote: false,
      canAcceptJob: false,
      canRequestPayment: false,
      canRequestPartialPayment: false,
      canCompleteSiteVisit: false,
      canRequestSiteVisitPayment: false,
      isPartialJob: false,
    };
  }

  const hasActiveVisit =
    visit &&
    visit.status !== TraderSiteVisitStatus.CANCELLED &&
    visit.status !== TraderSiteVisitStatus.COMPLETED;
  const visitCompleted = visit?.status === TraderSiteVisitStatus.COMPLETED;
  const bookingArrived = Boolean(booking?.arrivedAt);
  const bookingFinished = Boolean(booking?.finishedAt);
  const isInProgress =
    job.status === JobStatus.IN_PROGRESS || booking?.status === BookingStatus.IN_PROGRESS;

  const alreadyPaidAmount = getJobPaidAmount(job);
  const hasOpenPartial = job.paymentRequests.some(
    (p) =>
      p.type === TraderPaymentRequestType.PARTIAL &&
      p.status === TraderPaymentRequestStatus.SENT
  );
  const hasAnyPartial = job.paymentRequests.some(
    (p) =>
      p.type === TraderPaymentRequestType.PARTIAL &&
      p.status !== TraderPaymentRequestStatus.CANCELLED
  );
  const breakdown = await computePaymentBreakdownForJob(job);
  const jobAmount = breakdown.totalAmount;
  const remainingBalance = round2(Math.max(0, jobAmount - alreadyPaidAmount));
  const isPartialJob = hasAnyPartial || alreadyPaidAmount > 0;

  const canArrive =
    Boolean(booking) &&
    booking?.traderId === traderId &&
    !bookingArrived &&
    !bookingFinished &&
    traderHasConfirmedJob(job) &&
    (job.status === JobStatus.ACCEPTED ||
      job.status === JobStatus.SCHEDULED ||
      job.status === JobStatus.IN_PROGRESS);
  /** Arrived, not finished → open Job Progress (proof upload + Submit). `canFinish` also needs proof. */
  const canMarkFinished =
    Boolean(booking) && booking?.traderId === traderId && bookingArrived && !bookingFinished;
  const canFinish =
    Boolean(booking) &&
    booking?.traderId === traderId &&
    bookingArrived &&
    !bookingFinished &&
    isInProgress &&
    job.photos.some((p) => p.kind === JobPhotoKind.PROOF) &&
    !hasOpenPartial;
  const canAddMaterials =
    assignedToThis &&
    (job.status === JobStatus.ACCEPTED ||
      job.status === JobStatus.SCHEDULED ||
      job.status === JobStatus.IN_PROGRESS);
  const canSubmitQuote =
    !bookingFinished &&
    job.status !== JobStatus.COMPLETED &&
    job.status !== JobStatus.PAYMENT_PENDING &&
    (!job.quotes[0] || job.quotes[0].status === QuoteStatus.PENDING) &&
    (job.status === JobStatus.PUBLISHED ||
      job.status === JobStatus.QUOTED ||
      job.status === JobStatus.ACCEPTED ||
      Boolean(visit));
  const canAcceptJob =
    (!job.traderId || job.traderId === traderId) &&
    (job.status === JobStatus.PUBLISHED ||
      job.status === JobStatus.QUOTED ||
      (Boolean(visit) && !assignedToThis));
  const milestonePartialDue = shouldUseMilestonePartialPayment(job.quotes[0]);
  const milestonePlanPaid = allQuoteMilestonesPaid(job.quotes[0]);
  const proofPhotos = job.photos.filter(
    (p) => !('kind' in p) || (p as { kind?: string }).kind === JobPhotoKind.PROOF
  );
  const proofForCurrentCycle = hasProofSinceLastPaidMilestone({
    proofPhotos,
    milestones: job.quotes[0]?.milestones,
    paymentRequests: job.paymentRequests,
  });
  const canRequestPayment =
    assignedToThis &&
    !hasFinalPaymentRequest(job) &&
    !hasOpenPartial &&
    Boolean(bookingFinished) &&
    !milestonePlanPaid;
  const canRequestPartialPayment =
    assignedToThis &&
    bookingArrived &&
    job.status !== JobStatus.CANCELLED &&
    remainingBalance > 0 &&
    !hasOpenPartial &&
    proofForCurrentCycle &&
    ((!bookingFinished && isInProgress) ||
      (milestonePartialDue && Boolean(job.quotes[0]?.milestones?.some((m) => m.isPaid))));
  const canCompleteSiteVisit =
    Boolean(hasActiveVisit) &&
    !visitCompleted &&
    !assignedToThis &&
    // PENDING = waiting customer confirm slot — not ready to "complete" site visit.
    visit?.status === TraderSiteVisitStatus.CONFIRMED;
  /** Fee CTA only pre-assignment, when a fee exists and has not been requested yet. */
  const canRequestSiteVisitPayment =
    Boolean(visitCompleted) &&
    !assignedToThis &&
    !bookingArrived &&
    !bookingFinished &&
    money(job.siteVisitFee) > 0 &&
    !job.paymentRequests.some(
      (p) =>
        p.type === TraderPaymentRequestType.SITE_VISIT_FEE &&
        p.status !== TraderPaymentRequestStatus.CANCELLED
    );

  return {
    canArrive,
    canMarkFinished,
    canFinish,
    canAddMaterials,
    canSubmitQuote,
    canAcceptJob,
    canRequestPayment,
    canRequestPartialPayment,
    canCompleteSiteVisit,
    canRequestSiteVisitPayment,
    isPartialJob,
  };
};

const resolvePrimaryAction = (
  actions: Awaited<ReturnType<typeof buildActions>>,
  job: MyJobRow
): { primaryAction: string } => {
  if (isJobCancelled(job.status, job.booking?.status ?? null)) {
    return { primaryAction: 'VIEW_DETAILS' };
  }
  if (actions.canArrive) return { primaryAction: 'ARRIVE' };

  // Pending partial payment request awaiting customer (Dipen: Request Payment screen)
  const hasOpenPartial = job.paymentRequests.some(
    (p) =>
      p.type === TraderPaymentRequestType.PARTIAL &&
      p.status === TraderPaymentRequestStatus.SENT
  );
  if (hasOpenPartial) {
    return { primaryAction: 'AWAITING_PARTIAL_PAYMENT' };
  }

  // Milestone loop: after *current-cycle* work proof, open Request Payment (not Finish).
  if (actions.canRequestPartialPayment) {
    return { primaryAction: 'REQUEST_PARTIAL_PAYMENT' };
  }
  if (actions.canRequestPayment) {
    return { primaryAction: 'REQUEST_PAYMENT' };
  }

  // Work in progress on site (or mid-milestone: need new proof after last paid stage)
  if (job.booking?.arrivedAt && !job.booking.finishedAt) {
    const milestonePartialDue = shouldUseMilestonePartialPayment(job.quotes[0]);
    const proofPhotos = job.photos.filter(
      (p) => !('kind' in p) || (p as { kind?: string }).kind === JobPhotoKind.PROOF
    );
    const proofForCurrentCycle = hasProofSinceLastPaidMilestone({
      proofPhotos,
      milestones: job.quotes[0]?.milestones,
      paymentRequests: job.paymentRequests,
    });
    if (milestonePartialDue && !proofForCurrentCycle) {
      return { primaryAction: 'UPLOAD_PROOF' };
    }
    const hasProof = proofPhotos.length > 0;
    if (!hasProof) {
      return { primaryAction: 'UPLOAD_PROOF' };
    }
    if (actions.canFinish) {
      return { primaryAction: 'FINISH' };
    }
  }

  if (actions.canFinish) return { primaryAction: 'FINISH' };
  if (actions.canCompleteSiteVisit) return { primaryAction: 'COMPLETE_SITE_VISIT' };
  // After site visit complete: align with Jobs Queue — quotation first, fee optional.
  if (actions.canSubmitQuote) return { primaryAction: 'SUBMIT_QUOTE' };
  if (actions.canRequestSiteVisitPayment) return { primaryAction: 'REQUEST_SITE_VISIT_PAYMENT' };
  if (actions.canRequestPayment) return { primaryAction: 'REQUEST_PAYMENT' };
  if (actions.canAcceptJob) return { primaryAction: 'ACCEPT_JOB' };
  if (actions.canAddMaterials) return { primaryAction: 'ADD_MATERIALS' };
  if (job.status === JobStatus.PAYMENT_PENDING && !isAwaitingUpfrontPayment(job)) {
    return { primaryAction: 'AWAITING_PAYOUT' };
  }
  return { primaryAction: 'VIEW_DETAILS' };
};

const siteVisitBlock = (job: MyJobRow) => {
  const visit = job.siteVisitRequests[0] ?? null;
  const fee = money(job.siteVisitFee);
  const isSiteVisitDone = visit?.status === TraderSiteVisitStatus.COMPLETED;
  const slots = visit?.slots ?? [];
  const selectedSlot = slots.find((s) => s.isSelected) ?? slots[0] ?? null;
  const resolvedTimeSlot = selectedSlot?.timeSlot ?? visit?.timeSlot ?? null;
  const def = resolvedTimeSlot ? SITE_VISIT_SLOT_DEFS[resolvedTimeSlot] : null;
  const startTime = selectedSlot?.startTime ?? def?.startTime ?? null;
  const endTime = selectedSlot?.endTime ?? def?.endTime ?? null;
  const timeSlotLabel =
    startTime && endTime
      ? `${formatSlotClock(startTime)} - ${formatSlotClock(endTime)}`
      : null;

  if (!visit && !job.siteVisitRequested) {
    return {
      status: 'NONE' as const,
      fee: null as number | null,
      isSiteVisitDone: false,
      completedAt: null as Date | null,
      visitDate: null as string | null,
      timeSlot: null as SiteVisitTimeSlot | null,
      startTime: null as string | null,
      endTime: null as string | null,
      timeSlotLabel: null as string | null,
      slots: [] as Array<{
        id: string;
        date: string;
        timeSlot: SiteVisitTimeSlot;
        startTime: string;
        endTime: string;
        timeSlotLabel: string;
        isSelected: boolean;
      }>,
    };
  }

  return {
    status: visit?.status ?? 'NONE',
    fee: fee > 0 ? fee : null,
    /** true after trader completes site visit (status=COMPLETED). */
    isSiteVisitDone,
    completedAt: visit?.completedAt ?? null,
    visitDate: selectedSlot?.visitDate
      ? toCalendarDateKey(selectedSlot.visitDate)
      : visit?.visitDate
        ? toCalendarDateKey(visit.visitDate)
        : null,
    timeSlot: resolvedTimeSlot,
    startTime,
    endTime,
    timeSlotLabel,
    slots: slots.map((s) => {
      const sDef = SITE_VISIT_SLOT_DEFS[s.timeSlot];
      const sStart = s.startTime || sDef?.startTime || '';
      const sEnd = s.endTime || sDef?.endTime || '';
      return {
        id: s.id,
        date: toCalendarDateKey(s.visitDate),
        timeSlot: s.timeSlot,
        startTime: sStart,
        endTime: sEnd,
        timeSlotLabel: sStart && sEnd ? `${formatSlotClock(sStart)} - ${formatSlotClock(sEnd)}` : '',
        isSelected: s.isSelected,
      };
    }),
  };
};

/** Display text for mobile — no underscores (e.g. "ARRIVING SOON"). */
const arrivalStatus = (job: {
  booking?: { arrivedAt: Date | null; status: BookingStatus } | null;
}): 'ARRIVING SOON' | 'ARRIVED' | null => {
  const booking = job.booking;
  if (!booking) return null;
  if (booking.arrivedAt) return 'ARRIVED';
  if (
    booking.status === BookingStatus.SCHEDULED ||
    booking.status === BookingStatus.IN_PROGRESS
  ) {
    return 'ARRIVING SOON';
  }
  return null;
};

/** Minimal job fields needed to compute the Payment Summary block (list + payment-request). */
type PaymentSummarySource = {
  categoryId?: string | null;
  subcategoryId?: string | null;
  quotes: {
    quotedAmount: Prisma.Decimal;
    paymentType?: string | null;
    milestones?: Array<{
      amount?: Prisma.Decimal | number | null;
      isPaid?: boolean;
      status?: string | null;
    }>;
  }[];
  serviceCharge?: Prisma.Decimal | null;
  siteVisitFee?: Prisma.Decimal | null;
  materials: { price: Prisma.Decimal }[];
  trader?: { isVatRegistered?: boolean } | null;
  booking?: {
    trader?: { isVatRegistered?: boolean } | null;
    invoice?: {
      serviceCharge: Prisma.Decimal;
      platformFee: Prisma.Decimal;
      platformFeeVat: Prisma.Decimal;
      traderVatAmount: Prisma.Decimal;
      traderOfferDiscount: Prisma.Decimal;
      promoDiscount: Prisma.Decimal;
      tax: Prisma.Decimal;
      totalAmount: Prisma.Decimal;
    } | null;
  } | null;
};

type JobPricingRule = Awaited<ReturnType<typeof resolvePricingRuleForJob>>;

/** Same category/subcategory platform fee as Job Details + Installment Payments (e.g. Painting 12%). */
const computePaymentBreakdown = (
  job: PaymentSummarySource,
  opts?: {
    siteVisitOnly?: boolean;
    isTraderVatRegistered?: boolean;
    pricingRule?: JobPricingRule | null;
    currencyCode?: string;
  }
) =>
  buildJobPaymentBreakdown({
    quotePrice: resolveQuotePrice(job) ?? 0,
    materialsTotal: job.materials.reduce((s, m) => s + money(m.price), 0),
    siteVisitFee: money(job.siteVisitFee),
    siteVisitOnly: opts?.siteVisitOnly,
    isTraderVatRegistered:
      opts?.isTraderVatRegistered !== undefined
        ? opts.isTraderVatRegistered
        : resolveIsTraderVatRegistered(job.trader ?? job.booking?.trader),
    // Offer jobs: customer paid the discounted invoice. Normal jobs have discount 0.
    traderOfferDiscount: money(job.booking?.invoice?.traderOfferDiscount),
    pricingRule: opts?.pricingRule ?? undefined,
    currencyCode: opts?.currencyCode,
  });

const computePaymentBreakdownForJob = async (
  job: PaymentSummarySource,
  opts?: { siteVisitOnly?: boolean; isTraderVatRegistered?: boolean; currencyCode?: string }
) => {
  const pricingRule = await resolvePricingRuleForJob({
    subcategoryId: job.subcategoryId ?? null,
    categoryId: job.categoryId ?? null,
  });
  return computePaymentBreakdown(job, { ...opts, pricingRule });
};

/** Finished job: PAYMENT_PENDING may exist before the trader sends the FULL_JOB request. */
const hasFinalPaymentRequest = (job: {
  paymentRequests: { type: TraderPaymentRequestType; status: TraderPaymentRequestStatus }[];
}) =>
  job.paymentRequests.some(
    (p) =>
      p.type === TraderPaymentRequestType.FULL_JOB &&
      p.status !== TraderPaymentRequestStatus.CANCELLED
  );

/** Direct Trader job: the paid upfront invoice was the full service (a site-visit invoice only covers the visit). */
const isPaidUpfrontInFull = (job: MyJobRow) =>
  job.booking?.invoice?.status === 'PAID' &&
  (!job.siteVisitRequested ||
    money(job.booking.invoice.platformFee) > 0 ||
    (job.quotes?.some((q) => q.status === QuoteStatus.ACCEPTED) ?? false));

type TraderContext = Awaited<ReturnType<typeof getTraderContext>>;

const buildFullJobPaymentRequestData = async (job: MyJobRow, trader: TraderContext) => {
  const currency = await resolveDiscoverCurrency({
    customerPreferredCurrency: job.customer.preferredCurrency,
    traderPreferredCurrency: trader.user.preferredCurrency,
    jobCountry: job.address?.country ?? job.customer.country,
    traderCountry: trader.user.country ?? trader.country,
  });
  let quotePrice = resolveQuotePrice(job) ?? 0;
  const quoteCurrency = job.quotes[0]?.currencyCode;
  if (quoteCurrency && quoteCurrency !== currency.currencyCode && quotePrice > 0) {
    try {
      const converted = await convertAmount(quotePrice, quoteCurrency, currency.currencyCode);
      quotePrice = converted.amount;
    } catch {
      // fallback
    }
  }
  // Only trader-funded offer discounts reduce trader payout; BRISK promo vouchers are absorbed by BRISK.
  const offerDiscount = round2(money(job.booking?.invoice?.traderOfferDiscount));
  const pricingRule = await resolvePricingRuleForJob({
    subcategoryId: job.subcategoryId,
    categoryId: job.categoryId,
  });
  const breakdown = buildJobPaymentBreakdown({
    quotePrice,
    materialsTotal: job.materials.reduce((s, m) => s + money(m.price), 0),
    siteVisitFee: money(job.siteVisitFee),
    isTraderVatRegistered: resolveIsTraderVatRegistered(trader),
    traderOfferDiscount: offerDiscount,
    pricingRule,
    currencyCode: currency.currencyCode,
  });

  const requests = await loadJobPaymentRequests(job.id, trader.id);
  const alreadyPaid = getJobPaidAmount({ ...job, paymentRequests: requests });
  const remainingBalance = round2(Math.max(0, breakdown.totalAmount - alreadyPaid));

  let serviceCharge = breakdown.serviceCharge;
  let materialsTotal = breakdown.materialsTotal;
  let siteVisitFee = breakdown.siteVisitFee;
  let platformFee = breakdown.platformFee;
  let platformFeeVat = breakdown.platformFeeVat;
  let vatRate = breakdown.vatRate;
  let vatAmount = breakdown.vatAmount;
  let totalAmount = breakdown.totalAmount;

  if (alreadyPaid > 0 && (!isPaidUpfrontInFull(job) || remainingBalance > 0)) {
    totalAmount = remainingBalance;
    serviceCharge = remainingBalance;
    materialsTotal = 0;
    siteVisitFee = 0;
    platformFee = 0;
    platformFeeVat = 0;
    vatRate = 0;
    vatAmount = 0;
  }

  const data: Prisma.TraderPaymentRequestUncheckedCreateInput = {
    jobId: job.id,
    traderId: trader.id,
    customerId: job.customerId,
    type: TraderPaymentRequestType.FULL_JOB,
    status: TraderPaymentRequestStatus.SENT,
    serviceCharge,
    materialsTotal,
    siteVisitFee,
    platformFee,
    platformFeeVat,
    twoThirdsRuleTriggered: breakdown.twoThirdsRuleTriggered,
    vatRate,
    vatAmount,
    totalAmount,
    currencyCode: currency.currencyCode,
  };
  return { breakdown, data, alreadyPaid, remainingBalance };
};

/**
 * Sent requests are auto-accepted: each one gets its own UNPAID invoice, so the customer pays every
 * request (final payment, installment, site visit fee) through the standard invoice checkout (invoiceId).
 */
const createPaymentRequestInvoice = (tx: Prisma.TransactionClient, request: TraderPaymentRequest) =>
  tx.invoice.create({
    data: {
      invoiceNumber: generateInvoiceNumber(),
      serviceCharge: request.serviceCharge,
      materialsTotal: request.materialsTotal,
      siteVisitFee: request.siteVisitFee,
      platformFee: request.platformFee,
      platformFeeVat: request.platformFeeVat,
      traderVatRate: request.vatRate,
      traderVatAmount: round2(money(request.vatAmount) - money(request.platformFeeVat)),
      twoThirdsRuleTriggered: request.twoThirdsRuleTriggered,
      tax: request.vatAmount,
      totalAmount: request.totalAmount,
      currencyCode: request.currencyCode,
      status: InvoiceStatus.UNPAID,
      paymentRequestId: request.id,
    },
  });

const createPaymentRequest = async (
  tx: Prisma.TransactionClient,
  data: Prisma.TraderPaymentRequestUncheckedCreateInput,
  existingPaidInvoiceId?: string | null
) => {
  const createData = existingPaidInvoiceId
    ? {
        ...data,
        status: TraderPaymentRequestStatus.PAID,
        paidAt: data.paidAt ?? new Date(),
      }
    : data;
  const request = await tx.traderPaymentRequest.create({ data: createData });
  if (existingPaidInvoiceId) {
    const invoice = await tx.invoice.update({
      where: { id: existingPaidInvoiceId },
      data: { paymentRequestId: request.id },
    });
    return { ...request, invoiceId: invoice.id };
  }
  const invoice = await createPaymentRequestInvoice(tx, request);
  return { ...request, invoiceId: invoice.id };
};

const emitTraderJobProgress = (
  job: MyJobRow,
  traderUserId: string,
  status: JobStatus,
  notify = true
) =>
  emitJobStatusChanged({
    notify,
    jobId: job.id,
    jobRef: job.jobRef ?? undefined,
    status,
    customerId: job.customerId,
    traderId: job.traderId,
    traderUserId,
    bookingId: job.booking?.id ?? null,
    title: job.title,
    actor: 'TRADER',
    at: new Date().toISOString(),
  });

const myJobCardSelect = (traderId: string) =>
  ({
        id: true,
        jobRef: true,
        title: true,
        status: true,
        traderId: true,
        city: true,
        postcode: true,
        latitude: true,
        longitude: true,
        serviceCharge: true,
        scheduledDate: true,
        timeSlot: true,
        publishedAt: true,
        createdAt: true,
        updatedAt: true,
        customer: {
          select: {
            fullName: true,
            profilePhotoUrl: true,
            preferredCurrency: true,
            country: true,
          },
        },
        address: {
          select: { city: true, county: true, country: true, latitude: true, longitude: true },
        },
        quotes: {
          where: { traderId },
          orderBy: { createdAt: 'desc' },
          take: 1,
          select: {
            quotedAmount: true,
            status: true,
            currencyCode: true,
            paymentType: true,
            milestones: {
              select: { amount: true, isPaid: true, status: true, paidAt: true },
            },
          },
        },
        siteVisitRequests: {
          // Keep cancelled visits so cancelled site-visit jobs still get siteVisit=true.
          where: { traderId },
          select: {
            id: true,
            status: true,
            visitDate: true,
            timeSlot: true,
            slots: {
              select: {
                id: true,
                visitDate: true,
                timeSlot: true,
                startTime: true,
                endTime: true,
                isSelected: true,
              },
              orderBy: { sortOrder: 'asc' },
            },
          },
          orderBy: { createdAt: 'desc' },
          take: 5,
        },
        booking: {
          select: {
            status: true,
            traderId: true,
            arrivedAt: true,
            finishedAt: true,
            scheduledDate: true,
            ratingReview: { select: REVIEW_SELECT },
            traderCustomerReview: { select: REVIEW_SELECT },
            invoice: {
              select: {
                id: true,
                invoiceNumber: true,
                status: true,
                currencyCode: true,
                serviceCharge: true,
                platformFee: true,
                traderOfferDiscount: true,
                promoDiscount: true,
                tax: true,
                totalAmount: true,
                payments: {
                  orderBy: { createdAt: 'desc' as const },
                  select: {
                    id: true,
                    transactionRef: true,
                    stripePaymentIntentId: true,
                    method: true,
                    amount: true,
                    currencyCode: true,
                    status: true,
                    paidAt: true,
                    cardBrand: true,
                    cardLast4: true,
                    createdAt: true,
                  },
                },
              },
            },
          },
        },
        photos: {
          where: { kind: JobPhotoKind.PROOF },
          select: { id: true, createdAt: true },
          orderBy: { createdAt: 'desc' },
          take: 30,
        },
        materials: {
          where: { traderId },
          select: { price: true },
        },
        paymentRequests: {
          where: {
            traderId,
            status: { not: TraderPaymentRequestStatus.CANCELLED },
          },
          select: {
            id: true,
            type: true,
            status: true,
            title: true,
            description: true,
            totalAmount: true,
            currencyCode: true,
            paymentMethod: true,
            cardBrand: true,
            cardLast4: true,
            stripePaymentIntentId: true,
            paidAt: true,
            createdAt: true,
            invoice: {
              select: {
                id: true,
                invoiceNumber: true,
                status: true,
                totalAmount: true,
                payments: {
                  orderBy: { createdAt: 'desc' as const },
                  select: {
                    id: true,
                    transactionRef: true,
                    stripePaymentIntentId: true,
                    method: true,
                    amount: true,
                    currencyCode: true,
                    status: true,
                    paidAt: true,
                    cardBrand: true,
                    cardLast4: true,
                    createdAt: true,
                  },
                },
              },
            },
          },
          take: 20,
        },
        siteVisitRequested: true,
        siteVisitFee: true,
  }) satisfies Prisma.JobSelect;

type MyJobCardRow = Prisma.JobGetPayload<{ select: ReturnType<typeof myJobCardSelect> }>;

/** Same site-visit rule as the card's `siteVisit` flag. */
const siteVisitJobWhere = (traderId: string): Prisma.JobWhereInput => ({
  OR: [
    { siteVisitRequested: true },
    { siteVisitRequests: { some: { traderId } } },
    { siteVisitFee: { gt: 0 } },
  ],
});

/** Exact complement of siteVisitJobWhere; spelled out because NOT(...) drops rows with a NULL fee. */
const nonSiteVisitJobWhere = (traderId: string): Prisma.JobWhereInput => ({
  siteVisitRequested: false,
  siteVisitRequests: { none: { traderId } },
  OR: [{ siteVisitFee: null }, { siteVisitFee: { lte: 0 } }],
});

const MY_JOB_SORT_MAP: Record<string, (dir: SortDir) => Prisma.JobOrderByWithRelationInput> = {
  updatedAt: (dir) => ({ updatedAt: dir }),
  createdAt: (dir) => ({ createdAt: dir }),
  jobRef: (dir) => ({ jobRef: { sort: dir, nulls: 'last' } }),
  title: (dir) => ({ title: dir }),
  status: (dir) => ({ status: dir }),
  customerName: (dir) => ({ customer: { fullName: dir } }),
  categoryName: (dir) => ({ category: { name: dir } }),
};

type MyJobCard = Awaited<ReturnType<ReturnType<typeof myJobCardMapper>>>;

/** Card values the UI shows but the DB cannot ORDER BY (derived from quotes, bookings, visits). */
const COMPUTED_MY_JOB_SORTS: Record<string, (card: MyJobCard) => unknown> = {
  quotePrice: (c) => c.quotePrice,
  scheduledDate: (c) => (c.scheduledDate ? new Date(c.scheduledDate).getTime() : null),
  distanceKm: (c) => c.distanceKm,
  areaName: (c) => c.areaName,
  statusLabel: (c) => c.statusLabel,
  flowStatus: (c) => c.flowStatus,
  paymentStatus: (c) => c.paymentStatus,
};

export const listMyJobs = async (userId: string, query: MyJobsListQuery) => {
  const trader = await getTraderContext(userId);
  const tab = (query.tab || 'ACTIVE') as MyJobsTab;
  const page = parsePage(query.page);
  const limit = parseLimit(query.limit);
  const skip = (page - 1) * limit;
  const search = query.search?.trim();
  const createdAt = dateRangeWhere(query.from, query.to);

  const where: Prisma.JobWhereInput = {
    AND: [
      traderJobAccessWhere(trader.id),
      tabStatusWhere(tab, trader.id),
      query.status ? { status: query.status } : {},
      query.categoryId ? { categoryId: query.categoryId } : {},
      query.siteVisit === undefined
        ? {}
        : query.siteVisit
          ? siteVisitJobWhere(trader.id)
          : nonSiteVisitJobWhere(trader.id),
      createdAt ? { createdAt } : {},
      search
        ? {
            OR: [
              { jobRef: { contains: search, mode: 'insensitive' } },
              { title: { contains: search, mode: 'insensitive' } },
              { city: { contains: search, mode: 'insensitive' } },
              { postcode: { contains: search, mode: 'insensitive' } },
              { customer: { fullName: { contains: search, mode: 'insensitive' } } },
              { category: { name: { contains: search, mode: 'insensitive' } } },
            ],
          }
        : {},
    ],
  };

  const select = myJobCardSelect(trader.id);
  const toCard = myJobCardMapper(resolveOrigin(trader), {
    preferredCurrency: trader.user.preferredCurrency,
    country: trader.country,
  });
  const computedKey = query.sortBy ? COMPUTED_MY_JOB_SORTS[query.sortBy] : undefined;

  const loadPage = async (): Promise<MyJobCard[]> => {
    if (computedKey) {
      const dir = resolveSortDir(query.sortOrder);
      const all = await prisma.job.findMany({ where, select });
      const cards = await Promise.all(all.map(toCard));
      const byId = new Map(cards.map((card) => [card.id, card]));
      const rows = all.map((job) => ({ id: job.id, createdAt: job.createdAt }));
      return pageIdsByComputedKey(rows, (row) => computedKey(byId.get(row.id)!), dir, skip, limit).map(
        (id) => byId.get(id)!
      );
    }
    const jobs = await prisma.job.findMany({
      where,
      select,
      orderBy: buildListOrderBy<Prisma.JobOrderByWithRelationInput>(
        query.sortBy,
        query.sortOrder,
        MY_JOB_SORT_MAP,
        { sortBy: 'updatedAt', sortOrder: 'desc' },
        { id: 'asc' }
      ),
      skip,
      take: limit,
    });
    return Promise.all(jobs.map(toCard));
  };

  const [total, items] = await Promise.all([prisma.job.count({ where }), loadPage()]);

  return {
    tab,
    items,
    meta: buildPaginationMeta(total, page, limit),
  };
};

const myJobCardMapper =
  (
    origin: Origin,
    traderCurrency: { preferredCurrency?: string | null; country?: string | null }
  ) =>
  async (job: MyJobCardRow) => {
    const visits = job.siteVisitRequests;
    const activeVisit =
      visits.find(
        (v) =>
          v.status !== TraderSiteVisitStatus.CANCELLED &&
          v.status !== TraderSiteVisitStatus.COMPLETED
      ) ??
      visits.find((v) => v.status !== TraderSiteVisitStatus.CANCELLED) ??
      null;
    const visit = activeVisit ?? visits[0] ?? null;
    const isSiteVisitJob = Boolean(
      job.siteVisitRequested || visits.length > 0 || (job.siteVisitFee != null && money(job.siteVisitFee) > 0)
    );
    const isSiteVisitDone = visits.some((v) => v.status === TraderSiteVisitStatus.COMPLETED);
    const siteVisitedBadge =
      visit?.status === TraderSiteVisitStatus.COMPLETED ||
      visit?.status === TraderSiteVisitStatus.CONFIRMED;
    const coords = resolveJobCoords(
      {
        id: job.id,
        latitude: job.latitude ?? job.address?.latitude ?? null,
        longitude: job.longitude ?? job.address?.longitude ?? null,
      },
      origin
    );
    const distanceKm = Math.round(haversineKm(origin, coords) * 10) / 10;
    const quotePrice =
      (job.quotes[0] ? money(job.quotes[0].quotedAmount) : null) ||
      (job.serviceCharge != null ? money(job.serviceCharge) : null);
    const areaName =
      job.city?.trim() ||
      job.address?.city?.trim() ||
      job.address?.county?.trim() ||
      job.postcode?.trim() ||
      'Nearby';

    const hasOpenPartial = job.paymentRequests.some(
      (p) =>
        p.type === TraderPaymentRequestType.PARTIAL &&
        p.status === TraderPaymentRequestStatus.SENT
    );
    const hasAnyPartial = job.paymentRequests.some(
      (p) =>
        p.type === TraderPaymentRequestType.PARTIAL &&
        p.status !== TraderPaymentRequestStatus.CANCELLED
    );
    const alreadyPaidAmount = getJobPaidAmount(job);
    const breakdown = await computePaymentBreakdownForJob(job as any);
    const jobAmount = breakdown.totalAmount;
    const isPartialJob = hasAnyPartial || alreadyPaidAmount > 0;

    const cancelled = isJobCancelled(job.status, job.booking?.status ?? null);
    const finalRequested = hasFinalPaymentRequest(job);
    const customerReview = serializeCustomerJobReview(job.booking?.ratingReview);
    const hasCustomerReview = Boolean(customerReview);
    const milestonePlanPaid = allQuoteMilestonesPaid(job.quotes[0]);
    const proofForCurrentCycle = hasProofSinceLastPaidMilestone({
      proofPhotos: job.photos,
      milestones: job.quotes[0]?.milestones,
      paymentRequests: job.paymentRequests,
    });
    const awaitingMilestonePaymentRequest =
      !hasOpenPartial &&
      !finalRequested &&
      !milestonePlanPaid &&
      shouldUseMilestonePartialPayment(job.quotes[0]) &&
      proofForCurrentCycle;
    const { flowStatus, statusLabel: flowStatusLabel } = resolveFlowStatus({
      status: job.status,
      bookingStatus: job.booking?.status ?? null,
      arrivedAt: job.booking?.arrivedAt ?? null,
      finishedAt: job.booking?.finishedAt ?? null,
      proofCount: job.photos.length,
      siteVisitStatus: activeVisit?.status ?? null,
      hasSiteVisitPaymentRequest: job.paymentRequests.some(
        (p) =>
          p.type === TraderPaymentRequestType.SITE_VISIT_FEE &&
          p.status !== TraderPaymentRequestStatus.CANCELLED
      ),
      hasOpenPartialPayment: hasOpenPartial,
      hasFinalPaymentRequest: finalRequested,
      alreadyPaidAmount,
      jobAmount,
      milestonePlanPaid,
      awaitingMilestonePaymentRequest,
    });
    const myReview = serializeJobReview(job.booking?.traderCustomerReview);
    const hasMyReview = Boolean(myReview);
    const jobFinished =
      Boolean(job.booking?.finishedAt) || job.status === JobStatus.COMPLETED;
    /** Trader can rate the customer once work is finished (same window as customer→trader). */
    const canReview = !cancelled && jobFinished && !hasMyReview;

    /** Completed tab: show Pending Rating until the customer submits a review. */
    const statusLabel =
      cancelled
        ? 'Cancelled'
        : job.status === JobStatus.COMPLETED && !hasCustomerReview
          ? 'Pending Rating'
          : flowStatusLabel;
    const ratingStatus =
      job.status === JobStatus.COMPLETED ? (hasCustomerReview ? 'RATED' : 'PENDING') : null;

    // Prefer ARRIVE before site-visit CTAs when trader has not marked arrival yet
    // (matches detail resolvePrimaryAction / app "I have arrived" button).
    let primaryAction = 'VIEW_DETAILS';
    if (cancelled || isAwaitingUpfrontPayment(job)) {
      primaryAction = 'VIEW_DETAILS';
    } else if (job.booking && !job.booking.arrivedAt && !job.booking.finishedAt) {
      primaryAction = 'ARRIVE';
    } else if (
      flowStatus === 'SITE_VISIT_IN_PROGRESS' &&
      activeVisit?.status === TraderSiteVisitStatus.CONFIRMED
    ) {
      primaryAction = 'COMPLETE_SITE_VISIT';
    } else if (flowStatus === 'SITE_VISIT_IN_PROGRESS') {
      // PENDING / other open visit — open Job Details (Discover), not Progress/Arrive.
      primaryAction = 'VIEW_DETAILS';
    } else if (hasOpenPartial || flowStatus === 'PAYMENT_REQUEST_PENDING') {
      // Milestone loop: open PARTIAL = waiting for customer; else open Request Payment.
      primaryAction = hasOpenPartial ? 'AWAITING_PARTIAL_PAYMENT' : 'REQUEST_PAYMENT';
    } else if (flowStatus === 'WORK_PROOF_PENDING') {
      primaryAction = 'UPLOAD_PROOF';
    } else if (job.booking?.arrivedAt && !job.booking.finishedAt) {
      const hasProof = job.photos.length > 0;
      primaryAction = hasProof ? 'FINISH' : 'UPLOAD_PROOF';
    } else if (job.booking?.finishedAt && !finalRequested && !milestonePlanPaid) {
      primaryAction = 'REQUEST_PAYMENT';
    } else if (job.status === JobStatus.PAYMENT_PENDING || flowStatus === 'AWAITING_PAYMENT') {
      primaryAction = 'AWAITING_PAYOUT';
    } else if (job.status === JobStatus.COMPLETED || flowStatus === 'COMPLETED') {
      primaryAction = 'VIEW_DETAILS';
    }

    const selectedSlot =
      visit?.slots?.find((s) => s.isSelected) ??
      visit?.slots?.[0] ??
      null;
    const resolvedTimeSlot = (selectedSlot?.timeSlot ?? visit?.timeSlot ?? job.timeSlot ?? null) as SiteVisitTimeSlot | null;
    const def = resolvedTimeSlot ? SITE_VISIT_SLOT_DEFS[resolvedTimeSlot] : null;
    const slotStartTime = selectedSlot?.startTime ?? def?.startTime ?? null;
    const slotEndTime = selectedSlot?.endTime ?? def?.endTime ?? null;
    const timeSlotLabel =
      slotStartTime && slotEndTime
        ? `${formatSlotClock(slotStartTime)} - ${formatSlotClock(slotEndTime)}`
        : null;

    const scheduledDate = (() => {
      if (job.scheduledDate) return toCalendarDateTime(job.scheduledDate);
      if (job.booking?.scheduledDate) return toCalendarDateTime(job.booking.scheduledDate);
      if (visit?.visitDate) return toCalendarDateTime(visit.visitDate);
      return null;
    })();

    // Same totals + labeled rows as GET .../payment-request (dynamic Payment Summary UI).
    const paymentSummary = await buildSubmitPaymentSummary(job as any);
    const currency = await resolveDiscoverCurrency({
      customerPreferredCurrency: job.customer.preferredCurrency,
      traderPreferredCurrency: traderCurrency.preferredCurrency,
      jobCountry: job.address?.country ?? job.customer.country,
      traderCountry: traderCurrency.country,
    });
    const paymentDetails = buildPaymentSummaryDetails(
    paymentSummary,
    currency,
    (job.materials ?? []).map((m) => {
      const mat = m as { name?: string; detail?: string | null; price: unknown };
      return {
        name: mat.name ?? 'Material',
        description: mat.detail ?? '',
        price: `${currency.currencySymbol} ${money(mat.price as number).toFixed(2)}`,
      };
    })
  );
    const resolvedPayments = resolveJobPaymentDetails(job);

    return {
      id: job.id,
      jobRef: job.jobRef,
      title: job.title,
      tab: (cancelled ? 'OTHER' : job.status === JobStatus.COMPLETED ? 'COMPLETED' : 'ACTIVE') as MyJobsTab,
      status: job.status,
      // Cancelled always wins for status chip; site-visit type is separate field below.
      statusBadge:
        job.status === JobStatus.COMPLETED && !hasCustomerReview
          ? 'Pending Rating'
          : statusBadgeFor(job.status, job.booking?.status ?? null, flowStatus),
      statusLabel,
      /** PENDING = customer has not rated yet; RATED = review exists. null if not completed. */
      ratingStatus,
      hasReview: job.status === JobStatus.COMPLETED ? hasCustomerReview : false,
      /** true → show Rate Customer (POST /traders/jobs/mine/{id}/review). */
      canReview,
      /** Customer star rating for this job (null until rated). */
      rating: customerReview?.rating ?? null,
      /** Customer free-text comment (null until rated / empty). */
      comment: customerReview?.comment ?? null,
      /** Customer → trader review — same shape as GET .../mine/{id}/completed. */
      review: customerReview,
      /** Trader → customer review (null until trader submits). */
      myReview,
      flowStatus,
      paymentStatus: resolvePartialPaymentStatus(
        jobAmount,
        alreadyPaidAmount,
        job.paymentRequests.some((p) => p.status === TraderPaymentRequestStatus.SENT)
      ),
      paymentSummary,
      paymentDetails: {
        ...paymentDetails,
        paymentMethod: resolvedPayments.paymentMethod,
        paymentMethodLabel: resolvedPayments.paymentMethodLabel,
        isKlarna: resolvedPayments.isKlarna,
        payments: resolvedPayments.payments,
      },
      paymentMethod: resolvedPayments.paymentMethod,
      paymentMethodLabel: resolvedPayments.paymentMethodLabel,
      isKlarna: resolvedPayments.isKlarna,
      isPartPayment: false,
      isPartialJob,
      siteVisit: isSiteVisitJob,
      siteVisitRequested: Boolean(job.siteVisitRequested),
      /** true = trader already marked site visit done (status COMPLETED). */
      isSiteVisitDone,
      // Second label for UI: show with Cancelled when site-visit job was cancelled.
      siteVisitLabel: isSiteVisitJob ? 'Site Visit' : null,
      arrivalStatus: arrivalStatus(job),
      siteVisitedBadge: Boolean(siteVisitedBadge),
      customerName: job.customer.fullName,
      customerProfilePhotoUrl: job.customer.profilePhotoUrl,
      areaName,
      distanceKm,
      quotePrice,
      currency_symbol: currency.currencySymbol,
      currency_code: currency.currencyCode,
      scheduledDate,
      scheduledDateKey: scheduledDate ? toCalendarDateKey(scheduledDate) : null,
      scheduleDisplay: scheduledDate
        ? formatScheduleDisplay(scheduledDate, resolvedTimeSlot)
        : null,
      timeSlot: resolvedTimeSlot,
      startTime: slotStartTime,
      endTime: slotEndTime,
      timeSlotLabel,
      createdAt: job.createdAt,
      publishedAt: job.publishedAt ?? job.createdAt,
      jobPostedAt: job.publishedAt ?? job.createdAt,
      primaryAction,
    };
  };

export const getMyJobDetail = async (userId: string, jobId: string) => {
  const trader = await getTraderContext(userId);
  const origin = resolveOrigin(trader);
  const job = await assertMyJob(trader.id, jobId);

  const coords = resolveJobCoords(
    {
      id: job.id,
      latitude: job.latitude ?? job.address?.latitude ?? null,
      longitude: job.longitude ?? job.address?.longitude ?? null,
    },
    origin
  );
  const distanceKm = Math.round(haversineKm(origin, coords) * 10) / 10;
  const quotePrice = resolveQuotePrice(job);
  const materials = materialsSummary(job.materials);
  const actions = await buildActions(job, trader.id);
  const primary = resolvePrimaryAction(actions, job);
  const customerVerified = Boolean(job.customer.mobileVerified || job.customer.emailVerified);

  const customerPhotos = job.photos.filter((p) => p.kind === JobPhotoKind.CUSTOMER);
  const proofPhotos = job.photos.filter((p) => p.kind === JobPhotoKind.PROOF);

  // Independent I/O in parallel — same data, less wall-clock time.
  const [messages, currency] = await Promise.all([
    prisma.chatMessage.findMany({
      where: { jobId: job.id },
      orderBy: { sentAt: 'desc' },
      take: 5,
      include: {
        sender: { select: { id: true, fullName: true, role: true } },
      },
    }),
    resolveDiscoverCurrency({
      customerPreferredCurrency: job.customer.preferredCurrency,
      traderPreferredCurrency: trader.user.preferredCurrency,
      jobCountry: job.address?.country ?? job.customer.country,
      traderCountry: trader.user.country ?? trader.country,
    }),
  ]);

  const negotiationMessages = messages.reverse().map((m) => ({
    id: m.id,
    senderRole: m.sender.role,
    senderName: m.sender.fullName,
    message: m.message,
    sentAt: m.sentAt,
    isMine: m.senderId === trader.userId,
  }));

  const categoryIconUrl = job.category
    ? resolveCategoryIconUrl({
        iconName: job.category.iconName,
        urlSlug: job.category.urlSlug,
      })
    : null;
  const subcategoryIconUrl = job.subcategory
    ? resolveCategoryIconUrl({
        iconName: null,
        urlSlug: job.subcategory.urlSlug,
      })
    : null;

  const tags = [
    job.category
      ? {
          label: job.category.name,
          icon: categoryIconUrl,
          iconUrl: categoryIconUrl,
          iconName: job.category.iconName,
        }
      : null,
    job.subcategory
      ? {
          label: job.subcategory.name,
          icon: subcategoryIconUrl,
          iconUrl: subcategoryIconUrl,
          iconName: null as string | null,
        }
      : null,
  ].filter(Boolean);

  const estimatedEarnings =
    quotePrice ?? (job.serviceCharge != null ? money(job.serviceCharge) : null);

  const formatPriceLabel = (amount: number) =>
    `${currency.currencySymbol}${amount.toFixed(2)}`;
  const paidMaterialsAt = latestPaidMaterialsAt({
    paymentRequests: job.paymentRequests,
    bookingInvoice: job.booking?.invoice,
    bookingPaidAt: job.booking?.invoice?.payments?.[0]?.paidAt ?? null,
  });
  const materialItems = job.materials.map((m) => {
    const price = money(m.price);
    const locked = isPaidMaterialLocked(m.createdAt, paidMaterialsAt);
    return {
      id: m.id,
      name: m.name,
      detail: m.detail,
      price,
      priceLabel: formatPriceLabel(price),
      currencyCode: currency.currencyCode,
      currencySymbol: currency.currencySymbol,
      photoUrl: m.photoUrl,
      canDelete: !locked,
    };
  });

  const hasSiteVisitPaymentRequest = job.paymentRequests.some(
    (p) =>
      p.type === TraderPaymentRequestType.SITE_VISIT_FEE &&
      p.status !== TraderPaymentRequestStatus.CANCELLED
  );
  const hasOpenPartialPayment = job.paymentRequests.some(
    (p) =>
      p.type === TraderPaymentRequestType.PARTIAL &&
      p.status === TraderPaymentRequestStatus.SENT
  );
  const hasAnyPartial = job.paymentRequests.some(
    (p) =>
      p.type === TraderPaymentRequestType.PARTIAL &&
      p.status !== TraderPaymentRequestStatus.CANCELLED
  );
  const alreadyPaidAmount = getJobPaidAmount(job);
  const detailBreakdown = await computePaymentBreakdownForJob(job);
  const jobAmount = detailBreakdown.totalAmount;
  const paymentStatus = resolvePartialPaymentStatus(
    jobAmount,
    alreadyPaidAmount,
    hasOpenPartialPayment
  );
  const isPartialJob = hasAnyPartial || alreadyPaidAmount > 0;
  const milestonePlanPaid = allQuoteMilestonesPaid(job.quotes[0]);
  const finalRequested = hasFinalPaymentRequest(job);
  const proofForCurrentCycle = hasProofSinceLastPaidMilestone({
    proofPhotos: proofPhotos,
    milestones: job.quotes[0]?.milestones,
    paymentRequests: job.paymentRequests,
  });
  const awaitingMilestonePaymentRequest =
    !hasOpenPartialPayment &&
    !finalRequested &&
    !milestonePlanPaid &&
    shouldUseMilestonePartialPayment(job.quotes[0]) &&
    proofForCurrentCycle;
  const { flowStatus, statusLabel: flowStatusLabel } = resolveFlowStatus({
    status: job.status,
    bookingStatus: job.booking?.status ?? null,
    arrivedAt: job.booking?.arrivedAt ?? null,
    finishedAt: job.booking?.finishedAt ?? null,
    proofCount: proofPhotos.length,
    siteVisitStatus: job.siteVisitRequests[0]?.status ?? null,
    hasSiteVisitPaymentRequest,
    hasOpenPartialPayment,
    hasFinalPaymentRequest: finalRequested,
    alreadyPaidAmount,
    jobAmount,
    milestonePlanPaid,
    awaitingMilestonePaymentRequest,
  });

  const customerReview = serializeCustomerJobReview(job.booking?.ratingReview);
  const hasCustomerReview = Boolean(customerReview);
  const myReview = serializeJobReview(job.booking?.traderCustomerReview);
  const hasMyReview = Boolean(myReview);
  const ratingStatus =
    job.status === JobStatus.COMPLETED ? (hasCustomerReview ? 'RATED' : 'PENDING') : null;
  const cancelled = isJobCancelled(job.status, job.booking?.status ?? null);
  const jobFinished =
    Boolean(job.booking?.finishedAt) || job.status === JobStatus.COMPLETED;
  const canReview = !cancelled && jobFinished && !hasMyReview;
  const statusLabel =
    cancelled
      ? 'Cancelled'
      : job.status === JobStatus.COMPLETED && !hasCustomerReview
        ? 'Pending Rating'
        : flowStatusLabel;
  const statusBadge =
    job.status === JobStatus.COMPLETED && !hasCustomerReview
      ? 'Pending Rating'
      : statusBadgeFor(job.status, job.booking?.status ?? null, flowStatus);

  const resolvedDetailPayments = resolveJobPaymentDetails(job);
  // Same summary object reused — avoid recomputing breakdown 5× per detail response.
  const submitPaymentSummary = await buildSubmitPaymentSummary(job);
  return {
    id: job.id,
    title: job.title,
    /** Draft created time. Prefer publishedAt / jobPostedAt for “when customer posted”. */
    createdAt: job.createdAt,
    /** When the customer published the job (ISO datetime). Falls back to createdAt for older jobs. */
    publishedAt: job.publishedAt ?? job.createdAt,
    /** Alias of publishedAt — use this on trader Job Details for publish date + time. */
    jobPostedAt: job.publishedAt ?? job.createdAt,
    jobRef: job.jobRef,
    description: job.description,
    qaFormAnswerList: buildQaFormAnswerList(job.subcategory?.qaFormSchema, job.qaFormAnswers),
    status: job.status,
    tab: (cancelled ? 'OTHER' : job.status === JobStatus.COMPLETED ? 'COMPLETED' : 'ACTIVE') as MyJobsTab,
    statusBadge,
    statusLabel,
    /** PENDING until customer rates; RATED after POST /jobs/{id}/review. null if not completed. */
    ratingStatus,
    hasReview: job.status === JobStatus.COMPLETED ? hasCustomerReview : false,
    /** true → Rate Customer via POST /traders/jobs/mine/{id}/review. */
    canReview,
    /** Customer star rating for this job (null until rated). */
    rating: customerReview?.rating ?? null,
    /** Customer free-text comment. */
    comment: customerReview?.comment ?? null,
    /** Customer → trader review. */
    review: customerReview,
    /** Trader → customer review (null until submitted). */
    myReview,
    flowStatus,
    paymentStatus,
    customerConfirmedAt: job.booking?.customerConfirmedAt ?? null,
    paymentMethod: resolvedDetailPayments.paymentMethod,
    paymentMethodLabel: resolvedDetailPayments.paymentMethodLabel,
    isKlarna: resolvedDetailPayments.isKlarna,
    paymentDetails: resolvedDetailPayments,
    customerName: job.customer?.fullName || 'Customer',
    currency_symbol: currency.currencySymbol,
    currency_code: currency.currencyCode,
    currencySymbol: currency.currencySymbol,
    currencyCode: currency.currencyCode,
    totalAmount: formatMoneyFixed2(currency.currencySymbol, submitPaymentSummary.totalAmount),
    rawTotalAmount: submitPaymentSummary.totalAmount,
    netPayout: formatMoneyFixed2(currency.currencySymbol, submitPaymentSummary.netPayout),
    rawNetPayout: submitPaymentSummary.netPayout,
    invoiceId: job.booking?.invoice?.invoiceNumber ?? job.booking?.invoice?.id ?? null,
    invoiceUrl: `/traders/jobs/mine/${job.id}/invoice/download`,
    paymentSummaryList: buildOutcomePaymentSummaryList(submitPaymentSummary, currency),
    /** Boolean flag for Active-list FE routing (same meaning as list `siteVisit`). */
    isSiteVisit: Boolean(job.siteVisitRequested || job.siteVisitRequests[0]),
    /**
     * true = trader already completed the site visit (visit.status = COMPLETED).
     * false = not a site-visit job, or visit still PENDING/CONFIRMED/etc.
     */
    isSiteVisitDone: job.siteVisitRequests[0]?.status === TraderSiteVisitStatus.COMPLETED,
    siteVisit: {
      ...siteVisitBlock(job),
      requested: Boolean(job.siteVisitRequested),
      isSiteVisit: Boolean(job.siteVisitRequested || job.siteVisitRequests[0]),
    },
    photos: customerPhotos.map((p) => p.photoUrl),
    proofPhotos: proofPhotos.map((p) => ({ id: p.id, photoUrl: p.photoUrl })),
    completionPhotos: proofPhotos.map((p) => p.photoUrl),
    tags,
    location: {
      fullAddress: formatFullAddress(job),
      areaName: job.city || job.address?.city || job.postcode || 'Nearby',
      distanceKm,
      latitude: coords.lat,
      longitude: coords.lng,
    },
    distanceKm,
    quotePrice,
    ...buildMilestonePaymentFields(
      job.quotes[0]?.paymentType,
      job.quotes[0]?.milestones
    ),
    customer: {
      id: job.customer.id,
      fullName: job.customer.fullName,
      name: job.customer.fullName,
      profilePhotoUrl: job.customer.profilePhotoUrl,
      avatar: job.customer.profilePhotoUrl,
      location: job.city || job.address?.city || formatFullAddress(job),
      isVerified: customerVerified,
      phoneNumber: job.phoneNumber || job.customer.mobileNumber || null,
      additionalPhone: job.phoneNumber || job.customer.mobileNumber || null,
      additionalNumber: job.phoneNumber || job.customer.mobileNumber || null,
      additionalName: job.additionalName ?? null,
      /** Stars the customer gave on this job (null until rated). */
      rating: customerReview?.rating ?? null,
      /** Customer's overall avg from trader→customer reviews (Job Progress / profile). */
      avgRating:
        job.customer._count.ratingsReceived > 0 ? money(job.customer.avgRating) : null,
      reviewsCount: job.customer._count.ratingsReceived,
      jobsPosted: job.customer._count.jobs,
      conversationId: job.id,
    },
    materials: {
      ...materials,
      items: materialItems,
      totalLabel: formatPriceLabel(materials.total),
      currencyCode: currency.currencyCode,
      currencySymbol: currency.currencySymbol,
    },
    negotiationMessages,
    ...actions,
    ...primary,
    isPartialJob,
    isPartPayment: false,
    estimatedEarnings,
    ...(() => {
      const durationLabel = resolveStoredDurationLabel(job);
      return {
        durationLabel,
        /** Alias for older trader UI / swagger (`duration`). */
        duration: durationLabel,
        /** Alias matching customer Job Details (`estimatedDuration`). */
        estimatedDuration: durationLabel,
      };
    })(),
    arrivalStatus: arrivalStatus(job),
    timeSlot:
      job.siteVisitRequests[0]?.slots?.find((s) => s.isSelected)?.timeSlot ??
      job.siteVisitRequests[0]?.timeSlot ??
      job.timeSlot ??
      null,
    timeSlotLabel: (() => {
      const s =
        job.siteVisitRequests[0]?.slots?.find((s) => s.isSelected) ??
        job.siteVisitRequests[0]?.slots?.[0];
      const ts = s?.timeSlot ?? job.siteVisitRequests[0]?.timeSlot ?? (job.timeSlot as SiteVisitTimeSlot | null);
      const def = ts ? SITE_VISIT_SLOT_DEFS[ts] : null;
      const st = s?.startTime ?? def?.startTime ?? null;
      const et = s?.endTime ?? def?.endTime ?? null;
      return st && et ? `${formatSlotClock(st)} - ${formatSlotClock(et)}` : null;
    })(),
    scheduledDate: (() => {
      if (job.scheduledDate) return toCalendarDateTime(job.scheduledDate);
      if (job.booking?.scheduledDate) return toCalendarDateTime(job.booking.scheduledDate);
      const v = job.siteVisitRequests[0];
      if (v?.visitDate) return toCalendarDateTime(v.visitDate);
      return null;
    })(),
    scheduledDateKey: (() => {
      const raw = job.scheduledDate ?? job.booking?.scheduledDate ?? job.siteVisitRequests[0]?.visitDate;
      return raw ? toCalendarDateKey(raw) : null;
    })(),
  };
};

const formatOutcomeDateLabel = (date: Date, kind: 'COMPLETED' | 'CANCELLED') => {
  const months = [
    'Jan',
    'Feb',
    'Mar',
    'Apr',
    'May',
    'Jun',
    'Jul',
    'Aug',
    'Sep',
    'Oct',
    'Nov',
    'Dec',
  ];
  const month = months[date.getMonth()];
  const day = date.getDate();
  const year = date.getFullYear();
  let hours = date.getHours();
  const minutes = String(date.getMinutes()).padStart(2, '0');
  const ampm = hours >= 12 ? 'PM' : 'AM';
  hours = hours % 12 || 12;
  const prefix = kind === 'COMPLETED' ? 'Finished on' : 'Cancelled on';
  return `${prefix} ${month} ${day}, ${year} • ${hours}:${minutes} ${ampm}`;
};

const formatShortDateTimeLabel = (date: Date) => {
  const months = [
    'Jan',
    'Feb',
    'Mar',
    'Apr',
    'May',
    'Jun',
    'Jul',
    'Aug',
    'Sep',
    'Oct',
    'Nov',
    'Dec',
  ];
  let hours = date.getHours();
  const minutes = String(date.getMinutes()).padStart(2, '0');
  const ampm = hours >= 12 ? 'PM' : 'AM';
  hours = hours % 12 || 12;
  return `${months[date.getMonth()]} ${date.getDate()}, ${date.getFullYear()} • ${hours}:${minutes} ${ampm}`;
};

const formatTimelineTimeLabel = (date: Date) => {
  const months = [
    'Jan',
    'Feb',
    'Mar',
    'Apr',
    'May',
    'Jun',
    'Jul',
    'Aug',
    'Sep',
    'Oct',
    'Nov',
    'Dec',
  ];
  let hours = date.getHours();
  const minutes = String(date.getMinutes()).padStart(2, '0');
  const ampm = hours >= 12 ? 'PM' : 'AM';
  hours = hours % 12 || 12;
  return `${months[date.getMonth()]} ${date.getDate()}, ${hours}:${minutes} ${ampm}`;
};

const buildCancelledTimeline = (job: MyJobRow, cancelledAt: Date) => {
  const steps: Array<{
    key: string;
    title: string;
    time: string;
    isCompleted: boolean;
    isCancelledStep?: boolean;
  }> = [
    {
      key: 'JOB_REQUESTED',
      title: 'Job Requested',
      time: formatTimelineTimeLabel(job.createdAt),
      isCompleted: true,
    },
  ];

  const confirmedAt = job.booking?.createdAt ?? null;
  if (confirmedAt) {
    steps.push({
      key: 'TRADER_CONFIRMED',
      title: 'Trader Confirmed',
      time: formatTimelineTimeLabel(confirmedAt),
      isCompleted: true,
    });
  }

  steps.push({
    key: 'CANCELLED',
    title: 'Cancelled by Customer',
    time: formatTimelineTimeLabel(cancelledAt),
    isCompleted: true,
    isCancelledStep: true,
  });

  return steps;
};

const resolvePaymentStatusLabel = async (job: MyJobRow): Promise<string> => {
  const invoice = job.booking?.invoice;
  if (invoice?.status === 'REFUNDED') return 'REFUNDED';
  const alreadyPaid = getJobPaidAmount(job);
  const breakdown = await computePaymentBreakdownForJob(job);
  if (alreadyPaid >= breakdown.totalAmount && breakdown.totalAmount > 0) return 'PAID';
  const finalRequest = job.paymentRequests.find(
    (p) =>
      p.type === TraderPaymentRequestType.FULL_JOB &&
      p.status !== TraderPaymentRequestStatus.CANCELLED
  );
  if (finalRequest) return finalRequest.status === TraderPaymentRequestStatus.PAID ? 'PAID' : 'PENDING';
  // Before final payment request is sent after work finished, payment is UNPAID (waiting for trader to request)
  if (job.booking?.finishedAt && !finalRequest) {
    return 'UNPAID';
  }
  if (invoice?.status === 'PAID') return 'PAID';
  const latestPayment = invoice?.payments?.[0];
  if (latestPayment?.status === 'COMPLETED') return 'PAID';
  if (latestPayment?.status === 'FAILED') return 'FAILED';
  if (alreadyPaid > 0) return 'PARTIALLY_PAID';
  const hasOpenPartial = job.paymentRequests.some(
    (p) =>
      p.type === TraderPaymentRequestType.PARTIAL &&
      p.status === TraderPaymentRequestStatus.SENT
  );
  if (hasOpenPartial) return 'PENDING';
  if (
    job.status === JobStatus.PAYMENT_PENDING &&
    (isAwaitingUpfrontPayment(job) || hasFinalPaymentRequest(job))
  ) {
    return 'PENDING';
  }
  if (job.status === JobStatus.CANCELLED) return 'CANCELLED';
  // Ready for full / part payment request after job finish
  if (job.status === JobStatus.COMPLETED || job.booking?.finishedAt) return 'UNPAID';
  return 'UNPAID';
};

/** Same shape as GET .../payment-request `paymentSummary` (numeric totals). */
const buildSubmitPaymentSummary = async (job: PaymentSummarySource) => {
  const invoice = job.booking?.invoice ?? null;
  const breakdown = await computePaymentBreakdownForJob(job);
  // Only trader-funded offer discount reduces trader payout; BRISK promo vouchers do not reduce trader payout.
  const traderOfferDiscount = invoice ? money(invoice.traderOfferDiscount) : 0;
  // Milestone Accept & Pay invoice only covers the first stage. Completed trader
  // summary / invoice must use every paid milestone amount.
  const paidMilestoneAmount = sumPaidMilestoneAmount(job.quotes[0]);
  const baseRate =
    paidMilestoneAmount > 0
      ? paidMilestoneAmount
      : invoice
        ? money(invoice.serviceCharge)
        : breakdown.serviceCharge;
  const platformFee = invoice ? money(invoice.platformFee) : breakdown.platformFee;
  const platformFeeVat = invoice ? money(invoice.platformFeeVat) : breakdown.platformFeeVat;
  const materialCost = breakdown.materialsTotal;
  // Preserve 13.5% precision instead of rounding to 14%
  const vatRate = round2(breakdown.vatRate * 100);

  // Trader VAT only (13.5% / 23% on their service charge + materials — excludes platform fee VAT)
  const traderVatAmount =
    invoice && materialCost === 0 ? money(invoice.traderVatAmount) : breakdown.traderVatAmount;
  // Milestone invoices show paid-stage rows plus the original Accept & Pay fees.
  // Do not replace that total with the full-quote breakdown when materials exist.
  const totalAmount =
    paidMilestoneAmount > 0
      ? sumCustomerInvoiceDisplayTotal({
          baseRate: Math.max(0, baseRate - traderOfferDiscount),
          materialsTotal: materialCost,
          siteVisitFee: breakdown.siteVisitFee,
          promoDiscount: invoice ? money(invoice.promoDiscount) : 0,
          platformFee,
          vatAmount: round2(traderVatAmount + platformFeeVat),
        })
      : invoice && materialCost === 0
        ? money(invoice.totalAmount)
        : breakdown.totalAmount;

  // Net payout = Trader Net + Trader VAT (BRISK charges 0% commission; platform fee is paid by customer)
  const platformFeeGross = round2(platformFee + platformFeeVat);
  const netPayout = round2(
    Math.max(0, baseRate - traderOfferDiscount) +
      materialCost +
      breakdown.siteVisitFee +
      traderVatAmount
  );

  return {
    baseRate,
    materialCost,
    materialsTotal: materialCost,
    platformFee,
    platformFeeVat,
    platformFeeGross,
    offerApplied: traderOfferDiscount > 0 ? -traderOfferDiscount : 0,
    siteVisitFee: breakdown.siteVisitFee,
    vatRate,
    vatPercentage: vatRate,
    // Trader-facing VAT is only the trader's own VAT (not platform fee VAT)
    vatAmount: traderVatAmount,
    totalAmount,
    // Net amount Brisk will transfer to the trader (Trader Net + Trader VAT)
    netPayout,
  };
};

type PaymentSummaryNumbers = Awaited<ReturnType<typeof buildSubmitPaymentSummary>>;

type PaymentDetailLine = {
  label: string;
  amount: number;
  currency_symbol: string;
  currency_code: string;
  percentage?: number;
};

/**
 * Dynamic Payment Summary rows for FE (list + payment-request).
 * New fee lines can be appended here without a mobile release for layout.
 */
const buildPaymentSummaryDetails = (
  summary: PaymentSummaryNumbers,
  currency: { currencyCode: string; currencySymbol: string },
  materials?: Array<{ name: string; description: string; price: string }>
): PaymentDetailLine[] => {
  const currency_code = currency.currencyCode;
  const currency_symbol = currency.currencySymbol;
  const line = (
    label: string,
    amount: number,
    extra?: {
      percentage?: number;
      type?: string;
      materials?: Array<{ name: string; description: string; price: string }>;
    }
  ): PaymentDetailLine => ({
    label,
    amount: round2(amount),
    currency_symbol,
    currency_code,
    ...extra,
  });

  const rows: PaymentDetailLine[] = [
    line('Base Rate', summary.baseRate),
  ];
  if (summary.materialsTotal > 0) {
    rows.push(
      line('Materials', summary.materialsTotal, {
        type: 'MATERIALS',
        materials: materials ?? [],
      })
    );
  }
  if (summary.siteVisitFee > 0) {
    rows.push(line('Site Visit Fee', summary.siteVisitFee));
  }
  if (summary.offerApplied < 0) {
    rows.push(line('Offer Applied', summary.offerApplied));
  }
  if (summary.vatAmount > 0) {
    rows.push(
      line(`VAT (${summary.vatPercentage}%)`, summary.vatAmount, {
        percentage: summary.vatPercentage,
      })
    );
  }
  return rows;
};

const formatMoneyWithSymbol = (currencySymbol: string, amount: number) => {
  const rounded = round2(amount);
  const amountDisplay = Number.isInteger(rounded)
    ? String(rounded)
    : rounded.toFixed(2);
  return `${currencySymbol} ${amountDisplay}`;
};

const formatMoneyFixed2 = (currencySymbol: string, amount: number) => {
  const rounded = round2(amount);
  const sign = rounded < 0 ? '-' : '';
  const absVal = Math.abs(rounded).toFixed(2);
  return `${sign}${currencySymbol} ${absVal}`;
};

const buildOutcomePaymentSummaryList = (
  summary: PaymentSummaryNumbers,
  currency: { currencyCode: string; currencySymbol: string }
): Array<{ label: string; amount: string }> => {
  const format = (val: number) => formatMoneyFixed2(currency.currencySymbol, val);
  const list: Array<{ label: string; amount: string }> = [];

  list.push({
    label: 'Service Fee',
    amount: format(summary.baseRate),
  });

  if (summary.materialsTotal > 0) {
    list.push({
      label: 'Materials',
      amount: format(summary.materialsTotal),
    });
  }

  if (summary.siteVisitFee > 0) {
    list.push({
      label: 'Site Visit Fee',
      amount: format(summary.siteVisitFee),
    });
  }

  if (summary.offerApplied !== 0) {
    list.push({
      label: 'Offer Applied',
      amount: `-${format(Math.abs(summary.offerApplied))}`,
    });
  }

  if (summary.vatAmount > 0) {
    const vatLabel = summary.vatPercentage ? `VAT (${summary.vatPercentage}%)` : 'VAT';
    list.push({
      label: vatLabel,
      amount: format(summary.vatAmount),
    });
  }

  return list;
};

const buildOutcomePaymentSummary = async (
  job: MyJobRow,
  currency: { currencyCode: string; currencySymbol: string }
) => {
  const summary = await buildSubmitPaymentSummary(job);
  const moneyLabel = (amount: number) =>
    formatMoneyWithSymbol(currency.currencySymbol, amount);

  return {
    baseRate: moneyLabel(summary.baseRate),
    platformFee: moneyLabel(0),
    offerApplied: moneyLabel(summary.offerApplied),
    materialsTotal: moneyLabel(summary.materialsTotal),
    materialCost: moneyLabel(summary.materialCost),
    siteVisitFee: moneyLabel(summary.siteVisitFee),
    vatPercentage: summary.vatPercentage,
    vatRate: summary.vatRate,
    vatAmount: moneyLabel(summary.vatAmount),
    netPayout: moneyLabel(summary.netPayout),
    totalAmount: moneyLabel(summary.netPayout),
    currencyCode: currency.currencyCode,
    currencySymbol: currency.currencySymbol,
    paymentStatus: await resolvePaymentStatusLabel(job),
  };
};

/**
 * Completed / cancelled history screens — matches mobile dummy payload shape.
 */
export const getJobOutcomeDetail = async (
  userId: string,
  jobId: string,
  expected: 'COMPLETED' | 'CANCELLED'
) => {
  const trader = await getTraderContext(userId);
  const job = await assertMyJob(trader.id, jobId);
  const cancelled = isJobCancelled(job.status, job.booking?.status ?? null);
  // Completed screen only after the customer has paid (job status COMPLETED).
  // Requesting payment (FULL_JOB SENT) keeps the job on Active as PAYMENT_PENDING /
  // flowStatus AWAITING_PAYMENT until the customer pays — use GET /traders/jobs/mine/{id}.
  const completedLike = job.status === JobStatus.COMPLETED;
  const awaitingCustomerPayment =
    Boolean(job.booking?.finishedAt) &&
    (job.status === JobStatus.PAYMENT_PENDING || hasFinalPaymentRequest(job)) &&
    !completedLike;

  if (expected === 'COMPLETED' && !completedLike) {
    throw new BadRequestError(
      awaitingCustomerPayment
        ? 'This job stays on Active until the customer pays.'
        : 'Job is not completed.',
      awaitingCustomerPayment
        ? {
            code: 'JOB_AWAITING_CUSTOMER_PAYMENT',
            data: {
              jobId: job.id,
              jobRef: job.jobRef,
              status: job.status,
              flowStatus: 'AWAITING_PAYMENT',
              primaryAction: 'AWAITING_PAYOUT',
              useEndpoint: `GET /traders/jobs/mine/${job.id}`,
            },
          }
        : { code: 'JOB_NOT_COMPLETED' }
    );
  }
  if (expected === 'CANCELLED' && !cancelled) {
    throw new BadRequestError('Job is not cancelled.');
  }

  const eventAt =
    expected === 'COMPLETED'
      ? (job.booking?.finishedAt ?? job.updatedAt)
      : job.updatedAt;
  const customerPhotos = job.photos.filter((p) => p.kind === JobPhotoKind.CUSTOMER);
  const proofPhotos = job.photos.filter((p) => p.kind === JobPhotoKind.PROOF);
  const review = serializeCustomerJobReview(job.booking?.ratingReview);
  const invoice = job.booking?.invoice ?? null;
  const categoryLabel = job.subcategory?.name || job.category?.name || 'SERVICE';

  if (expected === 'CANCELLED') {
    const isSiteVisitJob = Boolean(
      job.siteVisitRequested ||
        job.siteVisitRequests.length > 0 ||
        (job.siteVisitFee != null && money(job.siteVisitFee) > 0)
    );
    return {
      id: job.id,
      jobRef: job.jobRef ? job.jobRef.replace(/^#/, '') : null,
      title: job.title,
      category: categoryLabel,
      status: JobStatus.CANCELLED,
      statusBadge: 'Cancelled',
      siteVisit: isSiteVisitJob,
      siteVisitRequested: Boolean(job.siteVisitRequested),
      siteVisitLabel: isSiteVisitJob ? 'Site Visit' : null,
      cancellationTitle: 'Job Terminated',
      cancellationReason:
        'Customer requested cancellation due to personal scheduling conflict.',
      cancelledBy: 'CUSTOMER',
      cancelledAt: eventAt,
      formattedCancelledDate: formatShortDateTimeLabel(eventAt),
      fullAddress: formatFullAddress(job),
      latitude: job.latitude ?? job.address?.latitude ?? null,
      longitude: job.longitude ?? job.address?.longitude ?? null,
      customerId: job.customer.id,
      customerName: job.customer.fullName,
      customerProfileImage: job.customer.profilePhotoUrl,
      customerPhoneNumber: job.phoneNumber || job.customer.mobileNumber || null,
      timeline: buildCancelledTimeline(job, eventAt),
    };
  }

  const isSiteVisitJob = Boolean(
    job.siteVisitRequested ||
      job.siteVisitRequests.length > 0 ||
      (job.siteVisitFee != null && money(job.siteVisitFee) > 0)
  );

  const categoryIconUrl = job.category
    ? resolveCategoryIconUrl({
        iconName: job.category.iconName,
        urlSlug: job.category.urlSlug,
      })
    : null;
  const subcategoryIconUrl = job.subcategory
    ? resolveCategoryIconUrl({
        iconName: null,
        urlSlug: job.subcategory.urlSlug,
      })
    : null;
  const tags = [
    job.category
      ? {
          label: job.category.name,
          icon: categoryIconUrl,
          iconUrl: categoryIconUrl,
          iconName: job.category.iconName,
        }
      : null,
    job.subcategory
      ? {
          label: job.subcategory.name,
          icon: subcategoryIconUrl,
          iconUrl: subcategoryIconUrl,
          iconName: null as string | null,
        }
      : null,
  ].filter(Boolean);

  // Full part-payment history (same item shape as GET .../part-payment-history).
  // FE may show first N on completed screen and use View All for the rest.
  const { items: previousPayments, total: previousPaymentsTotal } =
    await buildInstallmentPaymentList(userId, jobId);

  const hasCustomerReview = Boolean(review);
  const myReview = serializeJobReview(job.booking?.traderCustomerReview);
  const hasMyReview = Boolean(myReview);
  const ratingStatus = hasCustomerReview ? 'RATED' : 'PENDING';
  const canReview = !hasMyReview;

  const currency = await resolveDiscoverCurrency({
    customerPreferredCurrency: job.customer.preferredCurrency,
    traderPreferredCurrency: trader.user.preferredCurrency,
    jobCountry: job.address?.country ?? job.customer.country,
    traderCountry: trader.user.country ?? trader.country,
  });
  const summaryNumbers = await buildSubmitPaymentSummary(job);
  const outcomePaymentSummary = await buildOutcomePaymentSummary(job, currency);
  const paymentSummaryList = buildOutcomePaymentSummaryList(summaryNumbers, currency);
  const netPayout = formatMoneyFixed2(currency.currencySymbol, summaryNumbers.netPayout);
  const totalAmount = netPayout;

  return {
    id: job.id,
    jobRef: job.jobRef ? (job.jobRef.startsWith('#') ? job.jobRef : `#${job.jobRef}`) : null,
    title: job.title,
    customerName: job.customer?.fullName || 'Customer',
    currency_symbol: currency.currencySymbol,
    currency_code: currency.currencyCode,
    currencySymbol: currency.currencySymbol,
    currencyCode: currency.currencyCode,
    // Keep string for existing UI; prefer parent category name (not UPPERCASE).
    category: job.category?.name || job.subcategory?.name || categoryLabel,
    categoryName: job.category?.name ?? null,
    subcategoryName: job.subcategory?.name ?? null,
    tags,
    status: job.status,
    statusBadge: hasCustomerReview
      ? statusBadgeFor(job.status, job.booking?.status ?? null, 'COMPLETED')
      : 'Pending Rating',
    statusLabel: hasCustomerReview ? 'Completed' : 'Pending Rating',
    /** PENDING until customer rates; RATED after POST /jobs/{id}/review. */
    ratingStatus,
    hasReview: hasCustomerReview,
    /** true → Rate Customer via POST /traders/jobs/mine/{id}/review. */
    canReview,
    rating: review?.rating ?? null,
    comment: review?.comment ?? null,
    siteVisit: isSiteVisitJob,
    siteVisitRequested: Boolean(job.siteVisitRequested),
    siteVisitLabel: isSiteVisitJob ? 'Site Visit' : null,
    completedAt: eventAt,
    cancelledAt: null,
    customerConfirmedAt: job.booking?.customerConfirmedAt ?? null,
    formattedCompletedDate: formatOutcomeDateLabel(eventAt, 'COMPLETED'),
    customer: {
      id: job.customer.id,
      name: job.customer.fullName,
      location: job.city || job.address?.city || formatFullAddress(job),
      avatar: job.customer.profilePhotoUrl,
      conversationId: job.id,
      /** Customer → trader stars on this job (not the customer's overall avg). */
      rating: review?.rating ?? null,
      avgRating:
        job.customer._count.ratingsReceived > 0 ? money(job.customer.avgRating) : null,
      reviewsCount: job.customer._count.ratingsReceived,
    },
    /** Customer → trader review. */
    review,
    /** Trader → customer review (null until submitted). */
    myReview,
    /** Images the customer attached when creating the job. */
    customerPhotos: customerPhotos.map((p) => p.photoUrl),
    /** Trader work-proof images uploaded on Job Progress submit. */
    completionPhotos: proofPhotos.map((p) => p.photoUrl),
    netPayout,
    totalAmount,
    paymentSummaryList,
    paymentSummary: {
      ...outcomePaymentSummary,
      paymentSummaryList,
    },
    /** Full installment list — same shape as GET .../part-payment-history (FE truncates for UI). */
    previousPayments,
    previousPaymentsTotal,
    invoiceId: invoice?.invoiceNumber ?? invoice?.id ?? null,
    invoiceUrl: `/traders/jobs/mine/${job.id}/invoice/download`,
  };
};

/**
 * Trader rates the customer after the job is finished.
 * Body same as customer POST /jobs/{id}/review: `{ rating, tags?, comment? }`.
 */
export const submitCustomerReview = async (
  userId: string,
  jobId: string,
  input: MyJobReviewInput
) => {
  const trader = await getTraderContext(userId);
  const job = await assertMyJob(trader.id, jobId);

  if (isJobCancelled(job.status, job.booking?.status ?? null)) {
    throw new BadRequestError('Cancelled jobs cannot be reviewed.');
  }
  if (!job.booking || job.booking.traderId !== trader.id) {
    throw new BadRequestError('No booking found for this job.');
  }
  if (!job.booking.finishedAt && job.status !== JobStatus.COMPLETED) {
    throw new BadRequestError('You can rate the customer once the job is finished.');
  }
  if (job.booking.traderCustomerReview) {
    throw new ConflictError('You have already reviewed this customer for this job.');
  }

  const customerId = job.customer.id;
  const bookingId = job.booking.id;
  const comment = input.comment?.trim() || null;
  const tags = (input.tags ?? []).map((t) => t.trim()).filter(Boolean);

  const { created, avgRating, reviewsCount } = await prisma.$transaction(async (tx) => {
    const created = await tx.traderCustomerReview.create({
      data: {
        bookingId,
        customerId,
        traderId: trader.id,
        stars: input.rating,
        tags,
        review: comment,
      },
    });
    const agg = await tx.traderCustomerReview.aggregate({
      where: { customerId },
      _avg: { stars: true },
      _count: { _all: true },
    });
    const avgRating = round2(agg._avg.stars ?? 0);
    await tx.user.update({ where: { id: customerId }, data: { avgRating } });
    return { created, avgRating, reviewsCount: agg._count._all };
  });

  await pushUserNotification([customerId], {
    type: 'NEW_REVIEW',
    title: 'New review',
    message: `${trader.businessName || trader.user.fullName || 'A trader'} rated you ${input.rating}/5 on "${job.title}".`,
    data: { jobId, jobRef: job.jobRef, reviewId: created.id, rating: input.rating },
  });

  return {
    reviewId: created.id,
    jobId,
    rating: created.stars,
    tags: created.tags,
    comment: created.review,
    review: created.review,
    createdAt: created.createdAt,
    customer: { id: customerId, avgRating, reviewsCount },
    myReview: serializeJobReview(created),
  };
};

/** Process / progress screen — same as detail with materials items for in-job UI. */
export const getProcessJobDetail = async (userId: string, jobId: string) => {
  const detail = await getMyJobDetail(userId, jobId);
  if (
    detail.status !== JobStatus.IN_PROGRESS &&
    detail.status !== JobStatus.ACCEPTED &&
    detail.status !== JobStatus.SCHEDULED
  ) {
    throw new BadRequestError('Job is not in an active process state.');
  }
  const trader = await getTraderContext(userId);
  const job = await assertMyJob(trader.id, jobId);
  if (jobAwaitsTraderConfirmation(job, trader.id)) {
    throw new BadRequestError('Accept this job before starting work.');
  }
  return detail;
};

export const arriveAtJob = async (userId: string, jobId: string) => {
  const trader = await getTraderContext(userId);
  const job = await assertMyJob(trader.id, jobId);

  if (isJobCancelled(job.status, job.booking?.status ?? null)) {
    throw new BadRequestError('This job was cancelled.');
  }
  if (!job.booking || job.booking.traderId !== trader.id) {
    throw new BadRequestError('No booking found for this job.');
  }
  if (job.booking.arrivedAt) {
    throw new ConflictError('Already marked as arrived.');
  }
  if (job.booking.finishedAt) {
    throw new ConflictError('Job already finished.');
  }
  if (jobAwaitsTraderConfirmation(job, trader.id)) {
    throw new BadRequestError('Accept this job before marking arrival.');
  }
  const invoice = job.booking.invoice;
  const isInvoiceUnpaid = invoice && invoice.status !== InvoiceStatus.PAID;
  if (isAwaitingUpfrontPayment(job) || isInvoiceUnpaid) {
    pushUserNotification([job.customerId], {
      type: 'JOB_PAYMENT_PENDING',
      title: 'Trader Ready to Arrive — Payment Pending',
      message: 'Your trader is ready to arrive, but payment is still pending. Please complete your payment so the trader can mark arrival and start the job.',
      data: {
        type: 'JOB_PAYMENT_PENDING',
        jobId: job.id,
        invoiceId: invoice?.id,
      },
    });

    throw new BadRequestError(
      'The customer has not yet paid Brisk. Payment must be completed before you can mark arrival.',
      {
        code: 'CUSTOMER_PAYMENT_PENDING',
      }
    );
  }

  const now = new Date();
  await prisma.$transaction([
    prisma.booking.update({
      where: { id: job.booking.id },
      data: { arrivedAt: now, status: BookingStatus.IN_PROGRESS },
    }),
    prisma.job.update({
      where: { id: job.id },
      data: {
        status: JobStatus.IN_PROGRESS,
        ...(job.traderId ? {} : { traderId: trader.id }),
      },
    }),
  ]);
  emitTraderJobProgress(job, userId, JobStatus.IN_PROGRESS);

  return getMyJobDetail(userId, jobId);
};

const ensureRemainingMaterialPaymentSettled = async (
  trader: TraderContext,
  job: MyJobRow,
  userId: string,
  photoUrls: string[]
) => {
  const requests = await loadJobPaymentRequests(job.id, trader.id);
  const openPartial = requests.find(
    (r) =>
      r.type === TraderPaymentRequestType.PARTIAL &&
      r.status === TraderPaymentRequestStatus.SENT
  );
  if (openPartial) {
    throw new BadRequestError(
      'A partial/material payment request is currently pending. Wait for the customer to pay or cancel it before finishing the job.',
      {
        code: 'MATERIAL_PAYMENT_PENDING',
        data: {
          paymentRequestId: openPartial.id,
          remainingBalance: money(openPartial.totalAmount),
        },
      }
    );
  }

  const materialsTotal = round2(job.materials.reduce((s, m) => s + money(m.price), 0));
  if (materialsTotal <= 0) return;

  const alreadyPaid = getJobPaidAmount({ ...job, paymentRequests: requests });
  if (alreadyPaid <= 0) return;

  const { breakdown, currency, charge, remainingBalance } = await (async () => {
    const { breakdown: bd } = await buildFullJobPaymentRequestData(job, trader);
    const curr = await resolveDiscoverCurrency({
      customerPreferredCurrency: job.customer.preferredCurrency,
      traderPreferredCurrency: trader.user.preferredCurrency,
      jobCountry: job.address?.country ?? job.customer.country,
      traderCountry: trader.user.country ?? trader.country,
    });
    const netRemaining = round2(Math.max(0, bd.totalAmount - alreadyPaid));

    // If job balance is already cleared, never create another materials request.
    if (netRemaining <= 0.001) {
      return { breakdown: bd, currency: curr, charge: null, remainingBalance: 0 };
    }

    // Full materials net already on PAID requests ⇒ do not re-bill.
    const paidMaterialsNet = round2(
      requests
        .filter((r) => r.status === TraderPaymentRequestStatus.PAID)
        .reduce((s, r) => s + money(r.materialsTotal), 0)
    );
    const unpaidMaterialsNet = round2(Math.max(0, materialsTotal - paidMaterialsNet));
    if (unpaidMaterialsNet <= 0.001) {
      return { breakdown: bd, currency: curr, charge: null, remainingBalance: 0 };
    }

    // materials + trader VAT only (no platform fee / platform VAT)
    const charge = buildExtraMaterialsCharge({
      unpaidMaterialsNet,
      traderVatRate: bd.vatRate,
    });

    // charge is already based on unpaidMaterialsNet (paid materialsTotal already excluded).
    // Only apply legacy credit when paid requests did NOT attribute materialsTotal —
    // otherwise subtracting paid again under-bills the next materials add (e.g. 150-50=100 → 100-50=50).
    const materialGross = charge.totalAmount;
    let creditedAgainstUnpaid = 0;
    if (paidMaterialsNet <= 0.001) {
      const paidMaterialAmount = round2(
        requests
          .filter((r) => r.status === TraderPaymentRequestStatus.PAID)
          .reduce((s, r) => {
            if (r.title === 'Additional Materials Payment') {
              return s + money(r.totalAmount);
            }
            const matsNet = money(r.materialsTotal);
            if (matsNet <= 0) return s;
            if (money(r.serviceCharge) <= 0) {
              return s + money(r.totalAmount);
            }
            return s + Math.min(charge.totalAmount, money(r.totalAmount));
          }, 0)
      );

      const anyMaterialsAttributed = requests.some(
        (r) =>
          r.status !== TraderPaymentRequestStatus.CANCELLED &&
          (money(r.materialsTotal) > 0 || r.title === 'Additional Materials Payment')
      );
      const paidUnattributedPartials = round2(
        requests
          .filter(
            (r) =>
              r.status === TraderPaymentRequestStatus.PAID &&
              r.type === TraderPaymentRequestType.PARTIAL &&
              money(r.materialsTotal) <= 0 &&
              r.title !== 'Additional Materials Payment'
          )
          .reduce((s, r) => s + money(r.totalAmount), 0)
      );
      const legacyMaterialsCovered =
        !anyMaterialsAttributed &&
        paidUnattributedPartials + 0.01 >= materialGross &&
        paidUnattributedPartials <= materialGross + 0.01;

      creditedAgainstUnpaid = legacyMaterialsCovered
        ? Math.max(paidMaterialAmount, materialGross)
        : paidMaterialAmount;
    }

    return {
      breakdown: bd,
      currency: curr,
      charge,
      remainingBalance: Math.min(
        round2(Math.max(0, materialGross - creditedAgainstUnpaid)),
        netRemaining
      ),
    };
  })();

  if (remainingBalance <= 0.001 || !charge) return;

  const existingUrls = new Set(
    job.photos.filter((p) => p.kind === JobPhotoKind.PROOF).map((p) => p.photoUrl)
  );
  const newPhotoUrls = photoUrls.filter((u) => !existingUrls.has(u));
  const materialNames = job.materials
    .map((m) => m.name)
    .filter(Boolean)
    .join(', ');

  // Scale charge down if capped by job remaining balance.
  const scale = charge.totalAmount > 0 ? Math.min(1, remainingBalance / charge.totalAmount) : 0;
  const materialsNet = round2(charge.materialsNet * scale);
  const traderVat = round2(charge.traderVat * scale);
  const totalAmount = round2(materialsNet + traderVat);

  const paymentRequest = await prisma.$transaction(async (tx) => {
    if (newPhotoUrls.length > 0) {
      await tx.jobPhoto.createMany({
        data: newPhotoUrls.map((photoUrl) => ({
          jobId: job.id,
          photoUrl,
          kind: JobPhotoKind.PROOF,
          uploadedById: userId,
        })),
      });
    }

    return createPaymentRequest(tx, {
      jobId: job.id,
      traderId: trader.id,
      customerId: job.customerId,
      type: TraderPaymentRequestType.PARTIAL,
      status: TraderPaymentRequestStatus.SENT,
      title: 'Additional Materials Payment',
      description: materialNames
        ? `Remaining payment for additional materials: ${materialNames}`
        : 'Remaining payment for additional materials added during the job.',
      serviceCharge: 0,
      materialsTotal: materialsNet,
      siteVisitFee: 0,
      platformFee: 0,
      platformFeeVat: 0,
      twoThirdsRuleTriggered: false,
      vatRate: charge.vatRate,
      vatAmount: traderVat,
      totalAmount,
      currencyCode: currency.currencyCode,
    });
  });

  await notifyPaymentRequested(trader.id, paymentRequest);

  throw new BadRequestError(
    `Remaining material payment (${currency.currencySymbol} ${totalAmount.toFixed(2)}) has been requested from the customer. You can proceed to the next step once the customer completes the payment.`,
    {
      code: 'MATERIAL_PAYMENT_PENDING',
      data: {
        paymentRequestId: paymentRequest.id,
        invoiceId: paymentRequest.invoiceId,
        remainingBalance: totalAmount,
        materialsNet,
        traderVat,
        totalJobAmount: breakdown.totalAmount,
        alreadyPaid,
      },
    }
  );
};

export const finishJob = async (userId: string, jobId: string) => {
  const trader = await getTraderContext(userId);
  const job = await assertMyJob(trader.id, jobId);

  if (isJobCancelled(job.status, job.booking?.status ?? null)) {
    throw new BadRequestError('This job was cancelled.');
  }
  if (!job.booking || job.booking.traderId !== trader.id) {
    throw new BadRequestError('No booking found for this job.');
  }
  if (!job.booking.arrivedAt) {
    throw new BadRequestError('Mark arrival before finishing the job.');
  }
  if (job.booking.finishedAt) {
    throw new ConflictError('Job already finished.');
  }
  const proofCount = job.photos.filter((p) => p.kind === JobPhotoKind.PROOF).length;
  if (proofCount <= 0) {
    throw new BadRequestError('Upload at least one work-proof photo before finishing.');
  }

  await ensureRemainingMaterialPaymentSettled(trader, job, userId, []);

  const now = new Date();
  // Finish marks work done. Normal FULL jobs also auto-create the Brisk admin payout request.
  await prisma.$transaction(async (tx) => {
    await tx.booking.update({
      where: { id: job.booking!.id },
      data: { finishedAt: now, status: BookingStatus.COMPLETED },
    });
    await tx.job.update({
      where: { id: job.id },
      data: { status: JobStatus.IN_PROGRESS },
    });
  });
  emitTraderJobProgress(job, userId, JobStatus.IN_PROGRESS, false);

  const fresh = await assertMyJob(trader.id, jobId);
  await ensureFullJobPayoutRequestForFinishedJob(trader, fresh);
  notifyCustomerWorkCompleted(
    job,
    trader.businessName || trader.user.fullName || 'Your trader'
  );

  return getMyJobDetail(userId, jobId);
};

/**
 * Job Progress screen — Submit & Next.
 *
 * isPartPayment: false → save proof + finish job; normal FULL jobs auto-notify Brisk admin
 *   (FULL_JOB payout request). Trader status stays Payment Request Pending / Awaiting Payment
 *   (no PAYOUT_PENDING). Milestone jobs still use Request Payment / partial.
 * isPartPayment: true  → save proof only; job stays ACTIVE/IN_PROGRESS.
 *   Then app calls POST .../request-partial-payment with amount + description
 *   (Partial Payment screen has no image upload — images already saved here).
 */
export const submitJobCompletion = async (
  userId: string,
  jobId: string,
  input: {
    photoUrl?: string;
    photoUrls?: string[];
    isPartPayment?: boolean;
  }
) => {
  const trader = await getTraderContext(userId);
  const job = await assertMyJob(trader.id, jobId);
  const unpaidMilestonesCount = await prisma.quoteMilestone.count({
    where: {
      quote: { jobId, traderId: trader.id, status: QuoteStatus.ACCEPTED },
      isPaid: false,
    },
  });
  // Milestone loop: any unpaid stage uses proof-only path (not finish), including the last one.
  const isMilestoneJob = isMilestonePaymentType(job.quotes[0]?.paymentType);
  const isPartPayment =
    Boolean(input.isPartPayment) || (isMilestoneJob && unpaidMilestonesCount >= 1);

  if (isJobCancelled(job.status, job.booking?.status ?? null)) {
    throw new BadRequestError('This job was cancelled.');
  }
  if (!job.booking || job.booking.traderId !== trader.id) {
    throw new BadRequestError('No booking found for this job.');
  }
  if (!job.booking.arrivedAt) {
    throw new BadRequestError('Mark arrival before submitting completion.');
  }
  if (job.booking.finishedAt) {
    throw new ConflictError('Job already finished.');
  }

  const photoUrls = [
    ...new Set([...(input.photoUrls ?? []), ...(input.photoUrl ? [input.photoUrl] : [])]),
  ].filter(Boolean);

  if (photoUrls.length === 0) {
    throw new BadRequestError('Provide at least one work-proof photo URL.');
  }

  // ── Partial / milestone path: same materials gate as FULL Submit & Next ──
  // Unpaid extra materials → create Additional Materials Payment request and
  // block with MATERIAL_PAYMENT_PENDING until the customer pays.
  if (isPartPayment) {
    await ensureRemainingMaterialPaymentSettled(trader, job, userId, photoUrls);

    const existingProofUrls = new Set(
      job.photos.filter((p) => p.kind === JobPhotoKind.PROOF).map((p) => p.photoUrl)
    );
    const newProofUrls = photoUrls.filter((u) => !existingProofUrls.has(u));
    if (newProofUrls.length > 0) {
      await prisma.jobPhoto.createMany({
        data: newProofUrls.map((photoUrl) => ({
          jobId,
          photoUrl,
          kind: JobPhotoKind.PROOF,
          uploadedById: userId,
        })),
      });
    }

    const fresh = await assertMyJob(trader.id, jobId);
    const breakdown = await computePaymentBreakdownForJob(fresh);
    const jobAmount = breakdown.totalAmount;
    const requests = await loadJobPaymentRequests(jobId, trader.id);
    const alreadyPaid = getJobPaidAmount({ ...job, paymentRequests: requests });
    const hasOpenPartial = requests.some(
      (r) =>
        r.type === TraderPaymentRequestType.PARTIAL &&
        r.status === TraderPaymentRequestStatus.SENT
    );
    const paymentStatus = resolvePartialPaymentStatus(jobAmount, alreadyPaid, hasOpenPartial);
    const remainingBalance = round2(Math.max(0, jobAmount - alreadyPaid));

    return {
      id: fresh.id,
      jobRef: fresh.jobRef,
      title: fresh.title,
      status: fresh.status,
      statusBadge: statusBadgeFor(fresh.status, fresh.booking?.status ?? null),
      flowStatus: 'PAYMENT_REQUEST_PENDING' as FlowStatus,
      statusLabel: 'Payment Request Pending',
      isPartPayment: false,
      isPartialJob: false,
      paymentStatus,
      proofPhotosAdded: photoUrls.length,
      canFinish: !hasOpenPartial,
      canRequestPayment: remainingBalance > 0 && !hasOpenPartial,
      canRequestPartialPayment: remainingBalance > 0 && !hasOpenPartial && !fresh.booking?.finishedAt,
      primaryAction: hasOpenPartial
        ? 'AWAITING_PARTIAL_PAYMENT'
        : 'REQUEST_PARTIAL_PAYMENT',
      jobAmount,
      alreadyPaid,
      remainingBalance,
      location: {
        fullAddress: formatFullAddress(fresh),
      },
      nextStep: 'PAYMENT_REQUEST_PENDING',
    };
  }

  // ── Mark as Finished path ────────────────────────────────────────────────
  await ensureRemainingMaterialPaymentSettled(trader, job, userId, photoUrls);

  const existingProofUrls = new Set(
    job.photos.filter((p) => p.kind === JobPhotoKind.PROOF).map((p) => p.photoUrl)
  );
  const newProofUrls = photoUrls.filter((u) => !existingProofUrls.has(u));

  const now = new Date();
  const payloadBeforeFinish = await buildPaymentRequestScreenPayload(job, {
    preferredCurrency: trader.user.preferredCurrency,
    country: trader.user.country ?? trader.country,
  });
  const isFullyPaidAlready =
    payloadBeforeFinish.remainingBalance <= 0 || allQuoteMilestonesPaid(job.quotes[0]);
  const targetJobStatus = isFullyPaidAlready
    ? JobStatus.COMPLETED
    : JobStatus.IN_PROGRESS;

  await prisma.$transaction(async (tx) => {
    if (newProofUrls.length > 0) {
      await tx.jobPhoto.createMany({
        data: newProofUrls.map((photoUrl) => ({
          jobId,
          photoUrl,
          kind: JobPhotoKind.PROOF,
          uploadedById: userId,
        })),
      });
    }
    await tx.booking.update({
      where: { id: job.booking!.id },
      data: { finishedAt: now, status: BookingStatus.COMPLETED },
    });
    await tx.job.update({
      where: { id: job.id },
      data: { status: targetJobStatus },
    });
  });
  emitTraderJobProgress(job, userId, targetJobStatus, isFullyPaidAlready);

  let fresh = await assertMyJob(trader.id, jobId);

  // Normal FULL job: admin gets payout request immediately (no extra trader tap),
  // including prepaid / Direct Trader jobs (Brisk still tracks trader payout).
  // Does not introduce PAYOUT_PENDING — existing AWAITING_PAYMENT path if request exists.
  const payout = await ensureFullJobPayoutRequestForFinishedJob(trader, fresh);
  if (payout?.created) {
    fresh = await assertMyJob(trader.id, jobId);
  }

  if (fresh.status === JobStatus.COMPLETED) {
    creditCompletionLoyaltyPoints(job.customerId, job.id);
  }

  notifyCustomerWorkCompleted(
    job,
    trader.businessName || trader.user.fullName || 'Your trader'
  );

  const payload = await buildPaymentRequestScreenPayload(fresh, {
    preferredCurrency: trader.user.preferredCurrency,
    country: trader.country,
  });
  const milestonePartialDue =
    !isFullyPaidAlready && shouldUseMilestonePartialPayment(fresh.quotes[0]);
  const payoutSent = Boolean(payout?.paymentRequest);
  return {
    ...payload,
    flowStatus: (isFullyPaidAlready
      ? 'COMPLETED'
      : payoutSent
        ? 'AWAITING_PAYMENT'
        : 'PAYMENT_REQUEST_PENDING') as FlowStatus,
    statusLabel: isFullyPaidAlready
      ? 'Completed'
      : payoutSent
        ? 'Awaiting Customer Payment'
        : 'Payment Request Pending',
    proofPhotosAdded: photoUrls.length,
    nextStep: isFullyPaidAlready ? 'COMPLETED' : payoutSent ? 'AWAITING_PAYOUT' : 'REQUEST_PAYMENT',
    canRequestPayment: !isFullyPaidAlready && !payoutSent,
    canRequestPartialPayment: milestonePartialDue,
    primaryAction: isFullyPaidAlready
      ? 'COMPLETED'
      : payoutSent
        ? 'AWAITING_PAYOUT'
        : 'REQUEST_PAYMENT',
    paymentRequestId: payout?.paymentRequest?.id ?? null,
  };
};

/** Shared Payment Request screen payload (after Mark as Finished / reopen app). */
const buildPaymentRequestScreenPayload = async (
  job: MyJobRow,
  traderCurrency?: { preferredCurrency?: string | null; country?: string | null }
) => {
  const currency = await resolveDiscoverCurrency({
    customerPreferredCurrency: job.customer.preferredCurrency,
    traderPreferredCurrency: traderCurrency?.preferredCurrency,
    jobCountry: job.address?.country ?? job.customer.country,
    traderCountry: traderCurrency?.country,
  });
  const milestoneRequestAmount = resolveTraderMilestoneRequestAmount(job.quotes[0]);
  const fullJobPaymentSummary = await buildSubmitPaymentSummary(job);
  // Later milestone requests charge the current stage amount only.
  // Keep rows, VAT, site visit, and total on that same stage so they add up.
  const paymentSummary =
    milestoneRequestAmount != null
      ? {
          ...fullJobPaymentSummary,
          baseRate: milestoneRequestAmount,
          materialCost: 0,
          materialsTotal: 0,
          platformFee: 0,
          platformFeeVat: 0,
          platformFeeGross: 0,
          offerApplied: 0,
          siteVisitFee: 0,
          vatRate: 0,
          vatPercentage: 0,
          vatAmount: 0,
          totalAmount: milestoneRequestAmount,
          netPayout: milestoneRequestAmount,
        }
      : fullJobPaymentSummary;
  const paymentDetails = buildPaymentSummaryDetails(
    paymentSummary,
    currency,
    milestoneRequestAmount != null
      ? []
      : (job.materials ?? []).map((m) => {
          const mat = m as { name?: string; detail?: string | null; price: unknown };
          return {
            name: mat.name ?? 'Material',
            description: mat.detail ?? '',
            price: `${currency.currencySymbol} ${money(mat.price as number).toFixed(2)}`,
          };
        })
  );
  const paymentStatus = await resolvePaymentStatusLabel(job);
  const completedAt = job.booking?.finishedAt ?? job.updatedAt;
  const bookingInvoice = job.booking?.invoice;
  // Booking invoice number when issued; otherwise null until request-payment creates one.
  const invoiceId = bookingInvoice?.invoiceNumber ?? bookingInvoice?.id ?? null;
  const finalRequested = hasFinalPaymentRequest(job);
  const finalPaid = Boolean(
    job.paymentRequests?.some(
      (p) =>
        p.type === TraderPaymentRequestType.FULL_JOB &&
        p.status === TraderPaymentRequestStatus.PAID
    )
  );
  const milestonePartialDue = shouldUseMilestonePartialPayment(job.quotes[0]);
  const milestonePlanPaid = allQuoteMilestonesPaid(job.quotes[0]);
  const requests = job.paymentRequests ?? [];
  const hasOpenPartial = requests.some(
    (p) =>
      p.type === TraderPaymentRequestType.PARTIAL &&
      p.status === TraderPaymentRequestStatus.SENT
  );
  const proofPhotosForCycle = (job.photos ?? []).filter(
    (p) => p.kind === JobPhotoKind.PROOF
  );
  const proofForCurrentCycle = hasProofSinceLastPaidMilestone({
    proofPhotos: proofPhotosForCycle,
    milestones: job.quotes[0]?.milestones,
    paymentRequests: requests,
  });
  const awaitingRequest =
    (Boolean(job.booking?.finishedAt) && !finalRequested && !milestonePlanPaid) ||
    (milestonePartialDue && !milestonePlanPaid && proofForCurrentCycle);
  const flowStatus = (awaitingRequest
    ? 'PAYMENT_REQUEST_PENDING'
    : finalRequested && !finalPaid
      ? 'AWAITING_PAYMENT'
      : milestonePartialDue && !milestonePlanPaid
        ? 'WORK_PROOF_PENDING'
        : 'COMPLETED') as FlowStatus;
  const alreadyPaid = getJobPaidAmount(job);
  const breakdown = await computePaymentBreakdownForJob(job);
  const jobAmount = breakdown.totalAmount;
  const remainingBalance = round2(Math.max(0, jobAmount - alreadyPaid));
  const hasAnyPartial = requests.some(
    (p) =>
      p.type === TraderPaymentRequestType.PARTIAL &&
      p.status !== TraderPaymentRequestStatus.CANCELLED
  );
  const isPartialJob = (hasAnyPartial || alreadyPaid > 0) && !isPaidUpfrontInFull(job);
  const displayTotal =
    milestoneRequestAmount != null
      ? milestoneRequestAmount
      : remainingBalance > 0 && alreadyPaid > 0 && !isPaidUpfrontInFull(job)
        ? remainingBalance
        : paymentSummary.netPayout;

  // Flat shape for Payment Request UI — do not nest location / paymentSummary (breaks mobile parsers).
  const formattedTotalAmount = formatMoneyFixed2(currency.currencySymbol, displayTotal);
  const formattedNetPayout = formatMoneyFixed2(currency.currencySymbol, paymentSummary.netPayout);
  const outcomeSummaryList = buildOutcomePaymentSummaryList(paymentSummary, currency);
  const moneyLabel = (amount: number) =>
    formatMoneyWithSymbol(currency.currencySymbol, amount);
  const outcomePaymentSummary =
    milestoneRequestAmount != null
      ? {
          baseRate: moneyLabel(paymentSummary.baseRate),
          platformFee: moneyLabel(0),
          offerApplied: moneyLabel(0),
          materialsTotal: moneyLabel(0),
          materialCost: moneyLabel(0),
          siteVisitFee: moneyLabel(0),
          vatPercentage: 0,
          vatRate: 0,
          vatAmount: moneyLabel(0),
          netPayout: moneyLabel(paymentSummary.netPayout),
          totalAmount: moneyLabel(paymentSummary.netPayout),
          currencyCode: currency.currencyCode,
          currencySymbol: currency.currencySymbol,
          paymentStatus: await resolvePaymentStatusLabel(job),
        }
      : await buildOutcomePaymentSummary(job, currency);

  return {
    id: job.id,
    jobRef: job.jobRef ?? null,
    title: job.title,
    customerName: job.customer?.fullName || 'Customer',
    status: job.status,
    statusBadge: statusBadgeFor(job.status, job.booking?.status ?? null, flowStatus),
    flowStatus,
    statusLabel: awaitingRequest
      ? 'Payment Request Pending'
      : finalRequested && !finalPaid
        ? 'Awaiting Customer Payment'
        : 'Completed',
    completedAt,
    fullAddress: formatFullAddress(job),
    totalAmount: formattedTotalAmount,
    rawTotalAmount: displayTotal,
    jobAmount,
    alreadyPaid,
    remainingBalance,
    netPayout: formattedNetPayout,
    rawNetPayout: paymentSummary.netPayout,
    payoutAmount: paymentSummary.netPayout,
    currency_symbol: currency.currencySymbol,
    currency_code: currency.currencyCode,
    currencySymbol: currency.currencySymbol,
    currencyCode: currency.currencyCode,
    paymentDetails,
    paymentSummaryList: outcomeSummaryList,
    paymentSummary: {
      ...outcomePaymentSummary,
      paymentSummaryList: outcomeSummaryList,
    },
    paymentStatus,
    isPartPayment: false,
    isPartialJob,
    canRequestPayment: awaitingRequest && !hasOpenPartial,
    canRequestPartialPayment: awaitingRequest && milestonePartialDue && !hasOpenPartial,
    primaryAction: awaitingRequest
      ? hasOpenPartial
        ? 'AWAITING_PARTIAL_PAYMENT'
        : 'REQUEST_PAYMENT'
      : finalRequested && !finalPaid
        ? 'AWAITING_PAYOUT'
        : 'VIEW_DETAILS',
    nextStep: awaitingRequest && !hasOpenPartial ? 'REQUEST_PAYMENT' : null,
    invoiceId,
    invoiceUrl: `/traders/jobs/mine/${job.id}/invoice/download`,
  };
};

/**
 * Re-open Payment Request screen after Submit (e.g. user closed app and comes back).
 * Same shape as POST /submit response — no need to cache locally.
 */
export const getPaymentRequestScreen = async (userId: string, jobId: string) => {
  const trader = await getTraderContext(userId);
  const job = await assertMyJob(trader.id, jobId);

  if (isJobCancelled(job.status, job.booking?.status ?? null)) {
    throw new BadRequestError('This job was cancelled.');
  }

  const isMilestoneJob = isMilestonePaymentType(job.quotes[0]?.paymentType);
  const hasPaidMilestone = (job.quotes[0]?.milestones ?? []).some((m) => m.isPaid);
  // Milestone M2+: allow Request Payment while job is still in progress (after M1 paid + arrived).
  const milestoneReady =
    isMilestoneJob &&
    hasPaidMilestone &&
    Boolean(job.booking?.arrivedAt) &&
    !isJobCancelled(job.status, job.booking?.status ?? null);

  if (
    !milestoneReady &&
    !job.booking?.finishedAt &&
    job.status !== JobStatus.COMPLETED &&
    job.status !== JobStatus.PAYMENT_PENDING
  ) {
    throw new BadRequestError(
      'Job is not ready for payment request. Submit job proof / finish first.'
    );
  }

  const payload = await buildPaymentRequestScreenPayload(job, {
    preferredCurrency: trader.user.preferredCurrency,
    country: trader.country,
  });

  if (!isMilestoneJob || !job.quotes[0]) {
    return payload;
  }

  const milestones = job.quotes[0].milestones ?? [];
  const next = resolveNextUnpaidMilestone(milestones);
  const milestoneFields = buildMilestonePaymentFields(job.quotes[0].paymentType, milestones);
  const hasOpenPartial = (job.paymentRequests ?? []).some(
    (p) =>
      p.type === TraderPaymentRequestType.PARTIAL &&
      p.status === TraderPaymentRequestStatus.SENT
  );
  // Dipen milestone loop: Request Payment mid-job after Arrive + *new* proof for this stage
  // (finishedAt is only set when the final milestone is paid — do not require it here).
  const proofPhotos = (job.photos ?? []).filter((p) => p.kind === JobPhotoKind.PROOF);
  const proofForCurrentCycle = hasProofSinceLastPaidMilestone({
    proofPhotos,
    milestones: milestones,
    paymentRequests: job.paymentRequests,
  });
  const canSendMilestoneRequest =
    Boolean(next) &&
    !hasOpenPartial &&
    Boolean(job.booking?.arrivedAt) &&
    proofForCurrentCycle;

  return {
    ...payload,
    ...milestoneFields,
    isMilestoneJob: true,
    nextMilestone: next
      ? {
          id: next.id,
          title: next.title,
          description: next.description,
          amount: money(next.amount),
          status: next.status,
        }
      : null,
    // Prefer next milestone amount on the Request Payment screen for MILESTONE jobs.
    ...(next
      ? {
          totalAmount: formatMoneyFixed2(
            payload.currency_symbol ?? payload.currencySymbol ?? '€',
            money(next.amount)
          ),
          rawTotalAmount: money(next.amount),
          // App Request Payment CTA uses canRequestPayment; keep true for unpaid stages.
          canRequestPayment: canSendMilestoneRequest,
          canRequestPartialPayment: canSendMilestoneRequest,
          primaryAction: hasOpenPartial
            ? ('AWAITING_PARTIAL_PAYMENT' as const)
            : canSendMilestoneRequest
              ? ('REQUEST_PAYMENT' as const)
              : payload.primaryAction,
          nextStep: hasOpenPartial
            ? null
            : canSendMilestoneRequest
              ? ('REQUEST_PAYMENT' as const)
              : payload.nextStep,
        }
      : allQuoteMilestonesPaid(job.quotes[0])
        ? {
            canRequestPayment: false,
            canRequestPartialPayment: false,
            primaryAction: 'VIEW_DETAILS' as const,
            nextStep: null,
            flowStatus: 'COMPLETED' as FlowStatus,
            statusLabel: 'Completed',
          }
        : {}),
  };
};

/** Customer realtime: a trader submitted / updated / requested a quotation on their open job. */
const notifyQuoteReceived = async (
  traderId: string,
  jobId: string,
  quote: { id: string; quotedAmount: Prisma.Decimal | number; currencyCode: string },
  kind: 'NEW' | 'UPDATED' | 'REQUESTED'
) => {
  const [job, trader] = await Promise.all([
    prisma.job.findUnique({ where: { id: jobId }, select: { customerId: true } }),
    prisma.trader.findUnique({
      where: { id: traderId },
      select: { businessName: true, user: { select: { fullName: true } } },
    }),
  ]);
  if (!job) return;
  emitQuoteReceived({
    jobId,
    quoteId: quote.id,
    customerId: job.customerId,
    traderId,
    traderName: trader?.businessName || trader?.user.fullName || null,
    amount: money(quote.quotedAmount),
    currencyCode: quote.currencyCode,
    kind,
    at: new Date().toISOString(),
  });
};

/** Customer inbox: trader sent a payment request (full / partial / site visit fee). */
/**
 * Notify Brisk admin that a trader has submitted a payment request.
 * In the new flow, Brisk is responsible for paying the trader — the customer is NOT involved.
 * We also send the trader a confirmation push notification.
 */
const notifyBriskPaymentRequest = async (
  traderId: string,
  pr: {
    id: string;
    invoiceId: string;
    jobId: string;
    customerId: string;
    type: TraderPaymentRequestType;
    totalAmount: Prisma.Decimal | number;
    currencyCode: string;
  },
  job: { title: string; jobRef?: string | null }
) => {
  const trader = await prisma.trader.findUnique({
    where: { id: traderId },
    select: {
      businessName: true,
      userId: true,
      user: { select: { fullName: true } },
    },
  });
  const traderName = trader?.businessName || trader?.user.fullName || 'Trader';
  const amount = money(pr.totalAmount);

  // Push notification to the trader confirming Brisk has received their payment request
  if (trader?.userId) {
    pushUserNotification([trader.userId], {
      type: 'BRISK_PAYMENT_REQUEST_RECEIVED',
      title: 'Payment Request Received by Brisk',
      message: `Your payment request of ${amount} ${pr.currencyCode} for "${job.title}" has been received. Brisk will process and transfer your payment shortly.`,
      data: {
        jobId: pr.jobId,
        paymentRequestId: pr.id,
      },
    });
  }

  // Create persistent notification in Admin Portal
  await createAdminNotifications({
    type: 'TRADER_PAYOUT_REQUESTED',
    title: `Payment Requested by ${traderName}`,
    message: `${traderName} requested payment of €${amount.toFixed(2)} for job "${job.title}" (${job.jobRef ?? ''}).`,
    actionUrl: `/jobs/${pr.jobId}`,
    payload: {
      jobId: pr.jobId,
      jobRef: job.jobRef,
      paymentRequestId: pr.id,
      invoiceId: pr.invoiceId,
      amount,
      traderId,
      traderName,
    },
  }).catch(() => undefined);

  // Log to Brisk admin socket channel (admin dashboard real-time feed)
  emitPaymentRequested({
    // Route to admin/Brisk internal channel rather than customer
    customerId: pr.customerId,
    jobId: pr.jobId,
    invoiceId: pr.invoiceId,
    type: pr.type,
    amount,
    currencyCode: pr.currencyCode,
    traderName,
  });
};

/** @deprecated Previously notified the customer. Kept for site-visit fee requests which still use
 * the old customer-facing flow. For FULL_JOB requests use notifyBriskPaymentRequest instead. */
const notifyPaymentRequested = async (
  traderId: string,
  pr: {
    id: string;
    invoiceId: string;
    jobId: string;
    customerId: string;
    type: TraderPaymentRequestType;
    totalAmount: Prisma.Decimal | number;
    currencyCode: string;
  }
) => {
  const trader = await prisma.trader.findUnique({
    where: { id: traderId },
    select: { businessName: true, user: { select: { fullName: true } } },
  });
  emitPaymentRequested({
    customerId: pr.customerId,
    jobId: pr.jobId,
    invoiceId: pr.invoiceId,
    type: pr.type,
    amount: money(pr.totalAmount) ?? 0,
    currencyCode: pr.currencyCode,
    traderName: trader?.businessName || trader?.user.fullName || null,
  });
};

export const upsertQuote = async (
  userId: string,
  jobId: string,
  body: {
    amount?: number | null;
    paymentType?: 'FULL' | 'MILESTONE';
    milestones?: Array<{
      id?: string;
      title: string;
      description?: string | null;
      amount: number;
    }>;
    isSiteVisitRequired?: boolean;
    slots?: Array<{
      date: string;
      timeSlot: SiteVisitTimeSlot;
      startTime?: string;
      endTime?: string;
    }>;
    notes?: string;
    currencyCode?: string;
  }
) => {
  const trader = await getTraderContext(userId);
  const target = await assertJobForQuote(trader.id, jobId);
  await assertTraderCategoryCertified(trader.id, target.categoryId);

  const isSiteVisitRequired = Boolean(body.isSiteVisitRequired);
  /** Only explicit `false` cancels a pending visit — omitted field must not clear slots. */
  const explicitlyDisabledSiteVisit = body.isSiteVisitRequired === false;

  if (isSiteVisitRequired && (!body.slots || body.slots.length === 0)) {
    const existingVisit = await prisma.traderSiteVisitRequest.findFirst({
      where: {
        jobId,
        traderId: trader.id,
        status: { not: TraderSiteVisitStatus.CANCELLED },
      },
      select: { id: true },
    });
    if (!existingVisit) {
      throw new BadRequestError('At least 1 time slot (maximum 3) is required when isSiteVisitRequired is true.');
    }
  }

  let resolvedSiteVisitFee = target.siteVisitFee != null ? money(target.siteVisitFee) : 0;
  let siteVisitPayload: Awaited<ReturnType<typeof upsertSiteVisit>> | null = null;
  let cancelledPendingSiteVisit = false;

  // Trader unchecked Site Visit before customer confirm/pay → cancel PENDING proposal only.
  // CONFIRMED / COMPLETED visits are never removed.
  if (explicitlyDisabledSiteVisit) {
    const existingVisit = await prisma.traderSiteVisitRequest.findFirst({
      where: {
        jobId,
        traderId: trader.id,
        status: { not: TraderSiteVisitStatus.CANCELLED },
      },
      select: { id: true, status: true },
    });

    if (
      existingVisit &&
      (existingVisit.status === TraderSiteVisitStatus.PENDING ||
        existingVisit.status === TraderSiteVisitStatus.RESCHEDULE_REQUIRED)
    ) {
      await prisma.$transaction(async (tx) => {
        await tx.traderSiteVisitSlot.deleteMany({ where: { requestId: existingVisit.id } });
        await tx.traderSiteVisitRequest.update({
          where: { id: existingVisit.id },
          data: { status: TraderSiteVisitStatus.CANCELLED },
        });
      });
      cancelledPendingSiteVisit = true;

      const remainingActive = await prisma.traderSiteVisitRequest.count({
        where: {
          jobId,
          status: { not: TraderSiteVisitStatus.CANCELLED },
        },
      });
      if (remainingActive === 0) {
        await prisma.job.update({
          where: { id: jobId },
          data: {
            siteVisitRequested: false,
            siteVisitFee: null,
          },
        });
        resolvedSiteVisitFee = 0;
      }
    }
  }

  if (isSiteVisitRequired) {
    const subFee = target.subcategory?.siteVisitFee != null ? Number(target.subcategory.siteVisitFee) : null;
    const defaultFee = Number(getPlatformSetting('site_visit.default_fee') ?? 30);
    resolvedSiteVisitFee =
      resolvedSiteVisitFee > 0
        ? resolvedSiteVisitFee
        : subFee != null && subFee > 0
          ? subFee
          : defaultFee;

    if (!target.siteVisitRequested || target.siteVisitFee == null || money(target.siteVisitFee) <= 0) {
      await prisma.job.update({
        where: { id: jobId },
        data: {
          siteVisitRequested: true,
          siteVisitFee: resolvedSiteVisitFee,
        },
      });
    }

    if (body.slots && body.slots.length > 0) {
      siteVisitPayload = await upsertSiteVisit(
        trader.id,
        jobId,
        { slots: body.slots },
        'request'
      );
    }
  }

  const existing = await prisma.quote.findFirst({
    where: { jobId, traderId: trader.id },
    orderBy: { createdAt: 'desc' },
    include: { milestones: { orderBy: { sortOrder: 'asc' } } },
  });

  const resolvedPaymentType =
    body.paymentType ??
    (existing?.paymentType as 'FULL' | 'MILESTONE' | undefined) ??
    'FULL';
  const resolvedMilestones =
    body.milestones ??
    (resolvedPaymentType === 'MILESTONE'
      ? (existing?.milestones ?? []).map((m) => ({
          id: m.id,
          title: m.title,
          description: m.description,
          amount: money(m.amount),
        }))
      : undefined);

  const milestonePlan = validateMilestonePayload({
    paymentType: resolvedPaymentType,
    amount: body.amount,
    milestones: resolvedMilestones,
  });
  const quoteAmount =
    milestonePlan.paymentType === QuotePaymentType.MILESTONE
      ? milestonePlan.amount
      : body.amount;
  const hasAmount = quoteAmount != null && Number(quoteAmount) > 0;

  if (milestonePlan.paymentType === QuotePaymentType.MILESTONE && !hasAmount) {
    throw new BadRequestError('Milestone quote amount must be greater than 0.');
  }
  if (!isSiteVisitRequired && !hasAmount) {
    throw new BadRequestError('amount must be a positive number.');
  }

  if (!hasAmount) {
    // Case 2: Only Site Visit slots (no quotation amount yet).
    // Keep job PUBLISHED — QUOTED without a real Quote row breaks Discover canSubmitQuote.
    const requestedSlots = (siteVisitPayload?.slots ?? []).map((s) => ({
      date: s.date,
      timeSlot: s.timeSlot,
      startTime: s.startTime,
      endTime: s.endTime,
    }));
    return {
      id: siteVisitPayload?.requestId ?? jobId,
      quoteId: null,
      siteVisitId: siteVisitPayload?.requestId ?? null,
      jobId,
      isSiteVisitRequired: true,
      isSiteVisit: true,
      siteVisitFee: resolvedSiteVisitFee,
      amount: null,
      paymentType: QuotePaymentType.FULL,
      milestones: [],
      slots: siteVisitPayload?.slots ?? [],
      requestedSlots,
      siteVisit: siteVisitPayload,
      jobStatus: JobStatus.PUBLISHED,
      assignmentStatus: 'WAITING_FOR_CUSTOMER',
      // Same Update CTA flags as quotation; canSubmitQuote keeps Quote Amount / Submit available.
      hasSubmittedQuote: true,
      canUpdateQuote: true,
      canSubmitQuote: true,
      primaryAction: 'UPDATE_QUOTE' as const,
      primaryActionLabel: 'Update Quote',
      isWaitingForCustomerConfirmation: true,
    };
  }

  const isOpenJob = !target.traderId;
  const acceptedMilestoneEdit = Boolean(
    existing &&
      canEditAcceptedMilestoneQuote({
        paymentType: existing.paymentType,
        quoteStatus: existing.status,
        jobStatus: target.status,
      })
  );
  if (
    acceptedMilestoneEdit &&
    existing &&
    isMilestonePaymentType(existing.paymentType) &&
    milestonePlan.paymentType !== QuotePaymentType.MILESTONE
  ) {
    throw new ConflictError(
      'Accepted milestone quotations cannot be switched to Full & Final.',
      { code: 'MILESTONE_PAYMENT_MODE_LOCKED' }
    );
  }
  if (isOpenJob && existing?.status === QuoteStatus.ACCEPTED && !acceptedMilestoneEdit) {
    throw new ConflictError(
      'The customer has accepted your quotation. Accept or decline the job instead of editing it.',
      { code: 'QUOTE_ALREADY_ACCEPTED' }
    );
  }

  const traderCurrency =
    asBriskCurrency(body.currencyCode) ||
    asBriskCurrency(target.offer?.currencyCode) ||
    asBriskCurrency(target.customer?.preferredCurrency) ||
    currencyCodeFromCountry(target.address?.country ?? target.customer?.country) ||
    asBriskCurrency(trader.user.preferredCurrency) ||
    currencyCodeFromCountry(trader.country ?? trader.user.country) ||
    'EUR';

  const { quote, milestones } = await prisma.$transaction(async (tx) => {
    const saved = existing
      ? await tx.quote.update({
          where: { id: existing.id },
          data: {
            quotedAmount: quoteAmount!,
            currencyCode: traderCurrency,
            paymentType: milestonePlan.paymentType,
            notes: body.notes ?? existing.notes,
            status:
              existing.status === QuoteStatus.ACCEPTED &&
              (target.traderId === trader.id || acceptedMilestoneEdit)
                ? QuoteStatus.ACCEPTED
                : QuoteStatus.PENDING,
          },
        })
      : await tx.quote.create({
          data: {
            jobId,
            traderId: trader.id,
            quotedAmount: quoteAmount!,
            currencyCode: traderCurrency,
            paymentType: milestonePlan.paymentType,
            notes: body.notes,
            status: QuoteStatus.PENDING,
          },
        });

    const synced = await syncQuoteMilestones(tx, {
      quoteId: saved.id,
      jobId,
      paymentType: milestonePlan.paymentType,
      milestones: milestonePlan.milestones,
    });

    if (target.status === JobStatus.PAYMENT_PENDING && saved.status === QuoteStatus.PENDING) {
      await tx.job.update({
        where: { id: jobId },
        data: { status: JobStatus.QUOTED },
      });
    }

    return { quote: saved, milestones: synced };
  });

  // Assigned milestone jobs: keep serviceCharge aligned with the updated quote total.
  if (acceptedMilestoneEdit && target.traderId === trader.id) {
    await prisma.job.update({
      where: { id: jobId },
      data: { serviceCharge: quote.quotedAmount },
    });
  }

  const isOpenOrDirect = !target.traderId || target.status === JobStatus.PUBLISHED || target.status === JobStatus.PAYMENT_PENDING;
  if (isOpenOrDirect) await notifyQuoteReceived(trader.id, jobId, quote, existing ? 'UPDATED' : 'NEW');

  // Keep job PUBLISHED on Discover until customer confirms the trader.
  const isJobRequested = Boolean(quote.requestedAt);
  const isWaitingForCustomerConfirmation = isJobRequested || isSiteVisitRequired;
  const milestoneFields = buildMilestonePaymentFields(quote.paymentType, milestones);
  return {
    id: quote.id,
    quoteId: quote.id,
    siteVisitId: siteVisitPayload?.requestId ?? null,
    jobId,
    isSiteVisitRequired,
    isSiteVisit: isSiteVisitRequired,
    siteVisitRequested: isSiteVisitRequired,
    siteVisitFee: isSiteVisitRequired ? resolvedSiteVisitFee : null,
    amount: money(quote.quotedAmount),
    currencyCode: quote.currencyCode,
    notes: quote.notes,
    ...milestoneFields,
    slots: siteVisitPayload?.slots ?? [],
    requestedSlots: cancelledPendingSiteVisit ? [] : siteVisitPayload?.slots ?? [],
    siteVisit: cancelledPendingSiteVisit ? null : siteVisitPayload,
    status: quote.status,
    jobStatus: JobStatus.PUBLISHED,
    assignmentStatus: isWaitingForCustomerConfirmation
      ? 'WAITING_FOR_CUSTOMER'
      : 'QUOTED',
    hasSubmittedQuote: true,
    canUpdateQuote: true,
    canSubmitQuote: false,
    isJobRequested,
    isWaitingForCustomerConfirmation,
  };
};

/**
 * Request / Accept Job from Discover — waiting for customer confirmation.
 * Does NOT assign traderId. Job stays PUBLISHED on Discover.
 */
export const requestJob = async (
  userId: string,
  jobId: string,
  body?: { amount?: number; notes?: string; currencyCode?: string }
) => {
  const trader = await getTraderContext(userId);

  const job = await prisma.job.findFirst({
    where: {
      id: jobId,
      status: { in: [JobStatus.PUBLISHED, JobStatus.QUOTED] },
      OR: [{ traderId: null }, { traderId: trader.id }],
    },
    select: {
      id: true,
      customerId: true,
      categoryId: true,
      serviceCharge: true,
      siteVisitRequested: true,
      quoteType: true,
      siteVisitFee: true,
      offer: { select: { currencyCode: true } },
      customer: { select: { preferredCurrency: true, country: true } },
      address: { select: { country: true } },
    },
  });
  if (!job) {
    throw new NotFoundError('Job not found or no longer available.');
  }
  await assertTraderCategoryCertified(trader.id, job.categoryId);

  const existingQuote = await prisma.quote.findFirst({
    where: { jobId, traderId: trader.id },
    orderBy: { createdAt: 'desc' },
  });

  const visit = await prisma.traderSiteVisitRequest.findFirst({
    where: {
      jobId,
      traderId: trader.id,
      status: { not: TraderSiteVisitStatus.CANCELLED },
    },
    select: { id: true },
  });

  const isSiteVisit =
    job.siteVisitRequested || job.quoteType === JobQuoteType.ONSITE;
  if (isSiteVisit && !visit) {
    throw new BadRequestError('Submit preferred site visit date/time before requesting this job.');
  }

  const amount =
    body?.amount ??
    (existingQuote ? money(existingQuote.quotedAmount) : null) ??
    money(job.serviceCharge) ??
    money(job.siteVisitFee);

  if (amount == null || amount <= 0) {
    throw new BadRequestError('Submit a quotation (amount) before requesting this job.');
  }

  // Customer-accepted, or already requested and pending — rejected/expired quotes are re-requested.
  if (
    existingQuote?.status === QuoteStatus.ACCEPTED ||
    (existingQuote?.requestedAt && existingQuote.status === QuoteStatus.PENDING)
  ) {
    const customerAccepted = existingQuote.status === QuoteStatus.ACCEPTED;
    return {
      jobId,
      quoteId: existingQuote.id,
      amount: money(existingQuote.quotedAmount),
      jobStatus: JobStatus.PUBLISHED,
      assignmentStatus: customerAccepted
        ? ('CUSTOMER_ACCEPTED' as const)
        : ('WAITING_FOR_CUSTOMER' as const),
      hasSubmittedQuote: true,
      isJobRequested: true,
      isWaitingForCustomerConfirmation: !customerAccepted,
    };
  }

  const traderCurrency =
    asBriskCurrency(body?.currencyCode) ||
    asBriskCurrency(job.offer?.currencyCode) ||
    asBriskCurrency(job.customer?.preferredCurrency) ||
    currencyCodeFromCountry(job.address?.country ?? job.customer?.country) ||
    asBriskCurrency(trader.user.preferredCurrency) ||
    currencyCodeFromCountry(trader.country ?? trader.user.country) ||
    'EUR';

  const quote = existingQuote
    ? await prisma.quote.update({
        where: { id: existingQuote.id },
        data: {
          quotedAmount: amount,
          currencyCode: traderCurrency,
          notes: body?.notes ?? existingQuote.notes,
          status: QuoteStatus.PENDING,
          requestedAt: new Date(),
        },
      })
    : await prisma.quote.create({
        data: {
          jobId,
          traderId: trader.id,
          quotedAmount: amount,
          currencyCode: traderCurrency,
          notes: body?.notes,
          status: QuoteStatus.PENDING,
          requestedAt: new Date(),
        },
      });

  await notifyQuoteReceived(trader.id, jobId, quote, 'REQUESTED');

  return {
    jobId,
    quoteId: quote.id,
    amount: money(quote.quotedAmount),
    currencyCode: quote.currencyCode,
    jobStatus: JobStatus.PUBLISHED,
    assignmentStatus: 'WAITING_FOR_CUSTOMER' as const,
    hasSubmittedQuote: true,
    isJobRequested: true,
    isWaitingForCustomerConfirmation: true,
  };
};

export const acceptJob = async (
  userId: string,
  jobId: string,
  body?: { amount?: number }
) => {
  const trader = await getTraderContext(userId);

  // Marketplace / Direct open job: Request only (may not be in My Jobs yet).
  const open = await prisma.job.findFirst({
    where: {
      id: jobId,
      OR: [{ traderId: null }, { traderId: trader.id }],
      status: { in: [JobStatus.PUBLISHED, JobStatus.QUOTED] },
    },
    select: { id: true },
  });
  if (open) {
    const customerAccepted = await prisma.quote.count({
      where: { jobId, traderId: trader.id, status: QuoteStatus.ACCEPTED },
    });
    if (customerAccepted) return acceptIncomingJob(userId, jobId);

    await requestJob(userId, jobId, body);
    return {
      id: jobId,
      isJobRequested: true,
      isWaitingForCustomerConfirmation: true,
      assignmentStatus: 'WAITING_FOR_CUSTOMER',
      jobStatus: JobStatus.PUBLISHED,
      primaryAction: 'WAITING_FOR_CUSTOMER',
    };
  }

  const job = await assertMyJob(trader.id, jobId);

  if (job.traderId && job.traderId !== trader.id) {
    throw new ConflictError('Job is already assigned to another trader.');
  }

  // Already assigned to this trader (e.g. Direct Trader) — ensure booking exists.
  let quoteAmount = body?.amount;
  if (quoteAmount == null) {
    const q = job.quotes[0];
    quoteAmount = q ? money(q.quotedAmount) : money(job.serviceCharge) || undefined;
  }
  if (quoteAmount == null || quoteAmount <= 0) {
    throw new BadRequestError('Provide amount or submit a quote before accepting.');
  }

  const scheduledDate = job.scheduledDate ?? new Date();

  await prisma.$transaction(async (tx) => {
    if (job.quotes[0]) {
      await tx.quote.update({
        where: { id: job.quotes[0].id },
        data: {
          quotedAmount: quoteAmount!,
          status: QuoteStatus.ACCEPTED,
          requestedAt: job.quotes[0].requestedAt ?? new Date(),
        },
      });
    } else {
      await tx.quote.create({
        data: {
          jobId,
          traderId: trader.id,
          quotedAmount: quoteAmount!,
          status: QuoteStatus.ACCEPTED,
          requestedAt: new Date(),
        },
      });
    }

    await tx.job.update({
      where: { id: jobId },
      data: {
        traderId: trader.id,
        traderAcceptedAt: new Date(),
        status: job.scheduledDate ? JobStatus.SCHEDULED : JobStatus.ACCEPTED,
        serviceCharge: quoteAmount!,
      },
    });

    if (!job.booking) {
      await tx.booking.create({
        data: {
          jobId,
          traderId: trader.id,
          customerId: job.customerId,
          scheduledDate,
          status: BookingStatus.SCHEDULED,
        },
      });
    } else if (job.booking.traderId !== trader.id) {
      throw new ConflictError('Booking exists for another trader.');
    }
  });

  return getMyJobDetail(userId, jobId);
};

const OPEN_FOR_QUOTES: JobStatus[] = [
  JobStatus.PUBLISHED,
  JobStatus.QUOTED,
  JobStatus.PAYMENT_PENDING,
];

/**
 * Customer accepts a trader quotation. Job stays open (not assigned) until the trader taps
 * View & Accept on the `job:accept` bottom sheet. Accepting another quote moves the
 * selection to that trader (previous trader gets `job:accept_cancelled`).
 */
export const confirmQuoteAssignment = async (params: {
  customerId: string;
  jobId: string;
  quoteId: string;
}) => {
  const job = await prisma.job.findFirst({
    where: { id: params.jobId, customerId: params.customerId },
    include: {
      offer: { select: { discountType: true, discountValue: true } },
      paymentRequests: {
        where: {
          type: TraderPaymentRequestType.SITE_VISIT_FEE,
          status: TraderPaymentRequestStatus.PAID,
        },
        select: { id: true, type: true, status: true },
      },
      quotes: {
        where: { id: params.quoteId },
        take: 1,
        include: {
          trader: { select: { isVatRegistered: true, vatNumber: true } },
          milestones: { orderBy: { sortOrder: 'asc' } },
        },
      },
    },
  });
  if (!job) {
    throw new NotFoundError('Job not found.');
  }

  const quote = job.quotes[0];
  const visitReq = !quote
    ? await prisma.traderSiteVisitRequest.findFirst({
        where: {
          jobId: job.id,
          OR: [{ id: params.quoteId }, { jobId: params.quoteId }],
          status: { not: TraderSiteVisitStatus.CANCELLED },
        },
        include: { trader: { select: { isVatRegistered: true, vatNumber: true, userId: true } } },
      })
    : null;

  if (!quote && !visitReq) {
    throw new NotFoundError('Quote not found or no longer available.');
  }

  const targetTraderId = quote ? quote.traderId : visitReq!.traderId;
  if (job.traderId && job.traderId !== targetTraderId) {
    throw new ConflictError('A trader is already confirmed for this job.');
  }

  if (!OPEN_FOR_QUOTES.includes(job.status)) {
    if (job.status === JobStatus.PAYMENT_PENDING) {
      const existingBooking = await prisma.booking.findUnique({
        where: { jobId: job.id },
        include: { invoice: true },
      });
      if (existingBooking?.traderId === targetTraderId && existingBooking.invoice) {
        const payableAmt = quote
          ? resolveQuoteAcceptServiceCharge(quote)
          : money(job.siteVisitFee ?? 0);
        let invoice = existingBooking.invoice;
        // Milestone Accept: unpaid invoice must charge the current milestone, not the full quote.
        if (
          quote &&
          isMilestonePaymentType(quote.paymentType) &&
          invoice.status === InvoiceStatus.UNPAID &&
          Math.abs(money(invoice.serviceCharge) - payableAmt) > 0.009
        ) {
          const pricingRule = await resolvePricingRuleForJob({
            subcategoryId: job.subcategoryId,
            categoryId: job.categoryId,
          });
          const siteVisitPaid = isSiteVisitFeeSettled({
            siteVisitRequested: job.siteVisitRequested,
            siteVisitFee: job.siteVisitFee,
            paymentRequests: job.paymentRequests,
            bookingInvoice: existingBooking.invoice,
          });
          const siteVisitFee =
            job.siteVisitRequested && !siteVisitPaid ? money(job.siteVisitFee ?? 0) : 0;
          const traderOfferDiscount = job.offer
            ? computeTraderOfferDiscount(
                payableAmt,
                job.offer.discountType,
                money(job.offer.discountValue)
              )
            : 0;
          const breakdown = computeInvoiceBreakdown({
            serviceCharge: payableAmt,
            traderOfferDiscount,
            siteVisitFee,
            isTraderVatRegistered: resolveIsTraderVatRegistered(quote.trader),
            currencyCode: quote.currencyCode || 'EUR',
            purpose: 'SERVICE',
            pricingRule,
          });
          invoice = await prisma.invoice.update({
            where: { id: invoice.id },
            data: {
              serviceCharge: breakdown.serviceCharge,
              traderOfferDiscount: breakdown.traderOfferDiscount,
              platformFee: breakdown.platformFee,
              platformFeeVat: breakdown.platformFeeVat,
              materialsTotal: breakdown.materialsTotal,
              siteVisitFee: breakdown.siteVisitFee,
              traderVatRate: breakdown.traderVatRate,
              traderVatAmount: breakdown.traderVatAmount,
              twoThirdsRuleTriggered: breakdown.twoThirdsRuleTriggered,
              tax: breakdown.tax,
              totalAmount: breakdown.totalAmount,
              currencyCode: breakdown.currencyCode,
            },
          });
        }
        const curCode = invoice.currencyCode || 'EUR';
        return {
          jobId: job.id,
          traderId: targetTraderId,
          quoteId: quote ? quote.id : visitReq!.id,
          ...(visitReq ? { siteVisitRequestId: visitReq.id } : {}),
          invoiceId: invoice.id,
          selectionStatus: 'PAYMENT PENDING' as const,
          status: 'PAYMENT PENDING',
          assignmentStatus: 'AWAITING TRADER CONFIRMATION' as const,
          amount: payableAmt,
          totalAmount: money(invoice.totalAmount),
          currencyCode: curCode,
          originalAmount: payableAmt,
          originalCurrencyCode: curCode,
        };
      }
    }
    throw new BadRequestError('Job is not open for trader confirmation.');
  }

  if (quote && (quote.status === QuoteStatus.REJECTED || quote.status === QuoteStatus.EXPIRED)) {
    throw new NotFoundError('Quote not found or no longer available.');
  }

  const pricingRule = await resolvePricingRuleForJob({
    subcategoryId: job.subcategoryId,
    categoryId: job.categoryId,
  });

  if (!quote && visitReq) {
    const feeAmt = money(job.siteVisitFee ?? 0);
    const breakdown = computeInvoiceBreakdown({
      serviceCharge: feeAmt,
      traderOfferDiscount: 0,
      siteVisitFee: feeAmt,
      isTraderVatRegistered: resolveIsTraderVatRegistered(visitReq.trader),
      currencyCode: 'EUR',
      purpose: 'SITE_VISIT_FEE',
      pricingRule,
    });

    const inv = await prisma.$transaction(async (tx) => {
      await tx.job.updateMany({
        where: {
          id: job.id,
          OR: [{ traderId: null }, { traderId: visitReq.traderId }],
          status: { in: OPEN_FOR_QUOTES },
        },
        data: {
          status: JobStatus.PAYMENT_PENDING,
          siteVisitRequested: true,
          updatedAt: new Date(),
        },
      });

      let b = await tx.booking.findUnique({
        where: { jobId: job.id },
        include: { invoice: true },
      });
      if (!b) {
        b = await tx.booking.create({
          data: {
            bookingRef: generateBookingRef(),
            jobId: job.id,
            traderId: visitReq.traderId,
            customerId: job.customerId,
            scheduledDate: job.scheduledDate ?? new Date(),
            status: BookingStatus.SCHEDULED,
          },
          include: { invoice: true },
        });
      }

      if (!b.invoice) {
        return tx.invoice.create({
          data: {
            invoiceNumber: generateInvoiceNumber(),
            bookingId: b.id,
            serviceCharge: breakdown.serviceCharge,
            traderOfferDiscount: 0,
            promoDiscount: 0,
            platformFee: 0,
            platformFeeVat: 0,
            materialsTotal: 0,
            siteVisitFee: feeAmt,
            traderVatRate: breakdown.traderVatRate,
            traderVatAmount: breakdown.traderVatAmount,
            twoThirdsRuleTriggered: breakdown.twoThirdsRuleTriggered,
            tax: breakdown.tax,
            totalAmount: breakdown.totalAmount,
            currencyCode: breakdown.currencyCode,
            status: InvoiceStatus.UNPAID,
          },
        });
      }
      if (b.invoice.status === InvoiceStatus.UNPAID) {
        return tx.invoice.update({
          where: { id: b.invoice.id },
          data: {
            serviceCharge: breakdown.serviceCharge,
            platformFee: 0,
            platformFeeVat: 0,
            materialsTotal: 0,
            siteVisitFee: feeAmt,
            traderVatRate: breakdown.traderVatRate,
            traderVatAmount: breakdown.traderVatAmount,
            twoThirdsRuleTriggered: breakdown.twoThirdsRuleTriggered,
            tax: breakdown.tax,
            totalAmount: breakdown.totalAmount,
            currencyCode: breakdown.currencyCode,
          },
        });
      }
      return b.invoice;
    });

    return {
      jobId: job.id,
      traderId: visitReq.traderId,
      quoteId: visitReq.id,
      siteVisitRequestId: visitReq.id,
      invoiceId: inv.id,
      selectionStatus: 'PAYMENT PENDING' as const,
      status: 'PAYMENT PENDING',
      assignmentStatus: 'AWAITING TRADER CONFIRMATION' as const,
      amount: feeAmt,
      totalAmount: money(inv.totalAmount),
      currencyCode: inv.currencyCode,
      originalAmount: feeAmt,
      originalCurrencyCode: inv.currencyCode,
    };
  }

  // Row lock on the job serialises this with the trader's View & Accept (assignAcceptedQuote).
  const { previouslySelected, invoice } = await prisma.$transaction(async (tx) => {
    const open = await tx.job.updateMany({
      where: {
        id: job.id,
        OR: [{ traderId: null }, { traderId: quote.traderId }],
        status: { in: OPEN_FOR_QUOTES },
      },
      data: {
        status: JobStatus.PAYMENT_PENDING,
        serviceCharge: quote.quotedAmount,
        updatedAt: new Date(),
      },
    });
    if (open.count === 0) {
      throw new ConflictError('A trader is already confirmed for this job.');
    }
    const selected = await tx.quote.updateMany({
      where: {
        id: quote.id,
        status: { notIn: [QuoteStatus.REJECTED, QuoteStatus.EXPIRED] },
      },
      data: { status: QuoteStatus.ACCEPTED },
    });
    if (selected.count === 0) {
      throw new NotFoundError('Quote not found or no longer available.');
    }
    const previous = await tx.quote.findMany({
      where: { jobId: job.id, status: QuoteStatus.ACCEPTED, id: { not: quote.id } },
      select: { id: true, traderId: true, trader: { select: { userId: true } } },
    });
    if (previous.length) {
      await tx.quote.updateMany({
        where: { id: { in: previous.map((q) => q.id) } },
        data: { status: QuoteStatus.PENDING },
      });
    }

    let b = await tx.booking.findUnique({
      where: { jobId: job.id },
      include: { invoice: true },
    });
    if (!b) {
      b = await tx.booking.create({
        data: {
          bookingRef: generateBookingRef(),
          jobId: job.id,
          traderId: quote.traderId,
          customerId: job.customerId,
          scheduledDate: job.scheduledDate ?? new Date(),
          status: BookingStatus.SCHEDULED,
        },
        include: { invoice: true },
      });
    } else if (b.traderId !== quote.traderId) {
      b = await tx.booking.update({
        where: { id: b.id },
        data: { traderId: quote.traderId },
        include: { invoice: true },
      });
    }

    // FULL = full quote. MILESTONE = current due milestone (M1 / dueNowAmount).
    const quoteAmt = resolveQuoteAcceptServiceCharge(quote);
    const quoteCurrency = quote.currencyCode || 'EUR';
    const siteVisitPaid = isSiteVisitFeeSettled({
      siteVisitRequested: job.siteVisitRequested,
      siteVisitFee: job.siteVisitFee,
      paymentRequests: job.paymentRequests,
      bookingInvoice: b.invoice,
    });
    const siteVisitFee =
      job.siteVisitRequested && !siteVisitPaid ? money(job.siteVisitFee ?? 0) : 0;
    const traderOfferDiscount = job.offer
      ? computeTraderOfferDiscount(
          quoteAmt,
          job.offer.discountType,
          money(job.offer.discountValue)
        )
      : 0;
    const breakdown = computeInvoiceBreakdown({
      serviceCharge: quoteAmt,
      traderOfferDiscount,
      siteVisitFee,
      isTraderVatRegistered: resolveIsTraderVatRegistered(quote.trader),
      currencyCode: quoteCurrency,
      purpose: 'SERVICE',
      pricingRule,
    });

    let inv = b.invoice;
    const isPriorSiteVisitInvoice =
      Boolean(inv) &&
      inv!.status === InvoiceStatus.PAID &&
      money(inv!.platformFee) === 0 &&
      siteVisitPaid;
    if (isPriorSiteVisitInvoice && inv) {
      const paidVisitReqId = job.paymentRequests[0]?.id;
      const alreadyLinked = paidVisitReqId
        ? await tx.invoice.findUnique({
            where: { paymentRequestId: paidVisitReqId },
            select: { id: true },
          })
        : null;
      await tx.invoice.update({
        where: { id: inv.id },
        data: {
          bookingId: null,
          ...(paidVisitReqId && !alreadyLinked ? { paymentRequestId: paidVisitReqId } : {}),
        },
      });
      inv = null;
    }
    if (!inv) {
      inv = await tx.invoice.create({
        data: {
          invoiceNumber: generateInvoiceNumber(),
          bookingId: b.id,
          serviceCharge: breakdown.serviceCharge,
          traderOfferDiscount: breakdown.traderOfferDiscount,
          promoDiscount: breakdown.promoDiscount,
          platformFee: breakdown.platformFee,
          platformFeeVat: breakdown.platformFeeVat,
          materialsTotal: breakdown.materialsTotal,
          siteVisitFee: breakdown.siteVisitFee,
          traderVatRate: breakdown.traderVatRate,
          traderVatAmount: breakdown.traderVatAmount,
          twoThirdsRuleTriggered: breakdown.twoThirdsRuleTriggered,
          tax: breakdown.tax,
          totalAmount: breakdown.totalAmount,
          currencyCode: breakdown.currencyCode,
          status: InvoiceStatus.UNPAID,
        },
      });
    } else if (inv.status === InvoiceStatus.UNPAID) {
      inv = await tx.invoice.update({
        where: { id: inv.id },
        data: {
          serviceCharge: breakdown.serviceCharge,
          platformFee: breakdown.platformFee,
          platformFeeVat: breakdown.platformFeeVat,
          materialsTotal: breakdown.materialsTotal,
          siteVisitFee: breakdown.siteVisitFee,
          traderVatRate: breakdown.traderVatRate,
          traderVatAmount: breakdown.traderVatAmount,
          twoThirdsRuleTriggered: breakdown.twoThirdsRuleTriggered,
          tax: breakdown.tax,
          totalAmount: breakdown.totalAmount,
          currencyCode: breakdown.currencyCode,
        },
      });
    }

    return { previouslySelected: previous, booking: b, invoice: inv };
  });

  const at = new Date().toISOString();
  for (const prev of previouslySelected) {
    emitJobAcceptCancelled(prev.trader.userId, {
      jobId: job.id,
      quoteId: prev.id,
      customerId: job.customerId,
      traderId: prev.traderId,
      at,
    });
  }

  const alreadySelected = quote.status === QuoteStatus.ACCEPTED;
  const traderUser = alreadySelected
    ? null
    : await prisma.trader.findUnique({
        where: { id: quote.traderId },
        select: { userId: true },
      });
  if (traderUser) {
    // Industry rule: View & Accept sheet only after booking invoice is paid (or €0 / no invoice).
    // Unpaid → trader waits; finalizeInvoicePayment calls notifyTraderAcceptJobAfterPayment.
    if (isBookingUpfrontInvoiceCleared(invoice)) {
      await notifyTraderAcceptJobAfterPayment(job.id);
    } else {
      pushUserNotification([traderUser.userId], {
        type: 'JOB_QUOTE_ACCEPTED',
        title: 'Quotation selected',
        message: `A customer selected your quotation for "${job.title}". You'll get View & Accept once they complete payment.`,
        data: {
          type: 'JOB_QUOTE_ACCEPTED',
          jobId: job.id,
          quoteId: quote.id,
          awaitingPayment: true,
        },
      });
    }
  }

  const customer = await prisma.user.findUnique({
    where: { id: params.customerId },
    select: { preferredCurrency: true, country: true },
  });
  const customerCurrency =
    asBriskCurrency(customer?.preferredCurrency) ||
    currencyCodeFromCountry(customer?.country) ||
    'EUR';
  const originalAmount = resolveQuoteAcceptServiceCharge(quote);
  const originalCurrency = quote.currencyCode || 'EUR';
  let displayAmount = originalAmount;
  if (originalCurrency !== customerCurrency) {
    try {
      const converted = await convertAmount(originalAmount, originalCurrency, customerCurrency);
      displayAmount = converted.amount;
    } catch {
      // fallback
    }
  }

  return {
    jobId: job.id,
    traderId: quote.traderId,
    quoteId: quote.id,
    invoiceId: invoice?.id ?? null,
    selectionStatus: 'PAYMENT PENDING' as const,
    status: 'PAYMENT PENDING',
    assignmentStatus: 'AWAITING TRADER CONFIRMATION' as const,
    amount: displayAmount,
    totalAmount: invoice ? money(invoice.totalAmount) : displayAmount,
    currencyCode: customerCurrency,
    originalAmount,
    originalCurrencyCode: originalCurrency,
  };
};

/**
 * Verifies that the trader has all required category certificates/documents uploaded and approved
 * before they can accept or undertake a job in this category.
 */
export const getCertifiedCategoryIds = async (
  traderId: string,
  candidateCategoryIds: string[]
): Promise<string[]> => {
  if (candidateCategoryIds.length === 0) return [];
  const requiredRules = await prisma.documentRule.findMany({
    where: {
      scope: 'CATEGORY',
      categoryId: { in: candidateCategoryIds },
      required: true,
    },
    select: { id: true, categoryId: true },
  });
  if (requiredRules.length === 0) return candidateCategoryIds;

  const approvedDocs = await prisma.traderDocument.findMany({
    where: {
      traderId,
      documentRuleId: { in: requiredRules.map((r) => r.id) },
      status: 'APPROVED',
    },
    select: { documentRuleId: true },
  });
  const approvedRuleIds = new Set(approvedDocs.map((d) => d.documentRuleId));

  const missingCatIds = new Set<string>();
  for (const r of requiredRules) {
    if (r.categoryId && !approvedRuleIds.has(r.id)) {
      missingCatIds.add(r.categoryId);
    }
  }
  return candidateCategoryIds.filter((id) => !missingCatIds.has(id));
};

export const assertTraderCategoryCertified = async (traderId: string, categoryId: string) => {
  if (!categoryId) return;
  const requiredRules = await prisma.documentRule.findMany({
    where: {
      scope: 'CATEGORY',
      categoryId,
      required: true,
    },
    select: { id: true, name: true },
  });

  if (requiredRules.length === 0) return;

  const approvedDocs = await prisma.traderDocument.findMany({
    where: {
      traderId,
      documentRuleId: { in: requiredRules.map((r) => r.id) },
      status: 'APPROVED',
    },
    select: { documentRuleId: true },
  });

  const approvedRuleIds = new Set(approvedDocs.map((d) => d.documentRuleId));
  const missing = requiredRules.filter((r) => !approvedRuleIds.has(r.id));

  if (missing.length > 0) {
    const missingNames = missing.map((m) => m.name).join(', ');
    throw new BadRequestError(
      `You cannot accept or undertake jobs in this category until your required certificate(s) (${missingNames}) have been uploaded and approved by Admin.`,
      { code: 'CATEGORY_CERTIFICATES_REQUIRED', data: { categoryId, missingCertificates: missing.map((m) => m.name) } }
    );
  }
};

/**
 * Trader taps View & Accept on a customer-accepted quote → assign job, create booking,
 * reject the other open quotes, job moves to My Jobs ACTIVE.
 */
const assignAcceptedQuote = async (traderId: string, jobId: string) => {
  const job = await prisma.job.findFirst({
    where: { id: jobId },
    include: {
      booking: { include: { invoice: { select: { status: true, totalAmount: true } } } },
      quotes: { where: { traderId, status: QuoteStatus.ACCEPTED }, take: 1 },
    },
  });
  if (!job) {
    throw new NotFoundError('Job not found.');
  }
  // Enforce category certificate approval: traders must not be able to accept or undertake
  // jobs in a category until required documentation is uploaded and approved.
  await assertTraderCategoryCertified(traderId, job.categoryId);

  // Same rule as Accept sheet notify: block View & Accept until upfront invoice is paid.
  if (!isBookingUpfrontInvoiceCleared(job.booking?.invoice)) {
    throw new ConflictError(
      'Customer payment is still pending. You can accept this job after payment is completed.',
      { code: 'AWAITING_CUSTOMER_PAYMENT' }
    );
  }

  if (job.traderId && job.traderId !== traderId) {
    throw new ConflictError('Job is already assigned to another trader.');
  }
  if (traderHasConfirmedJob(job) && job.traderId === traderId) {
    return { job, alreadyAssigned: true };
  }
  const canClaimPaidWaiting =
    (job.status === JobStatus.PAYMENT_PENDING ||
      job.status === JobStatus.SCHEDULED ||
      job.status === JobStatus.ACCEPTED) &&
    jobAwaitsTraderConfirmation(job, traderId);
  const quote = job.quotes[0];
  if (!quote || (!OPEN_FOR_QUOTES.includes(job.status) && !canClaimPaidWaiting)) {
    throw new NotFoundError('This job is no longer waiting for your confirmation.', {
      code: 'NO_ACCEPTED_QUOTE',
    });
  }

  const scheduledDate = job.scheduledDate ?? new Date();
  const amount = money(quote.quotedAmount);

  await prisma.$transaction(async (tx) => {
    const claimed = await tx.job.updateMany({
      where: {
        id: job.id,
        OR: [
          {
            traderId: null,
            status: {
              in: [...OPEN_FOR_QUOTES, JobStatus.PAYMENT_PENDING, JobStatus.SCHEDULED, JobStatus.ACCEPTED],
            },
          },
          {
            traderId: quote.traderId,
            traderAcceptedAt: null,
            status: {
              in: [...OPEN_FOR_QUOTES, JobStatus.PAYMENT_PENDING, JobStatus.SCHEDULED, JobStatus.ACCEPTED],
            },
          },
        ],
      },
      data: {
        traderId: quote.traderId,
        traderAcceptedAt: new Date(),
        status:
          job.status === JobStatus.PAYMENT_PENDING
            ? JobStatus.PAYMENT_PENDING
            : job.scheduledDate
              ? JobStatus.SCHEDULED
              : JobStatus.ACCEPTED,
        serviceCharge: amount,
      },
    });
    if (claimed.count === 0) {
      throw new ConflictError('Job is no longer available.');
    }
    // Fresh read after the row lock: customer may have switched to another quote meanwhile.
    const stillSelected = await tx.quote.count({
      where: { id: quote.id, status: QuoteStatus.ACCEPTED },
    });
    if (stillSelected === 0) {
      throw new NotFoundError('This job is no longer waiting for your confirmation.', {
        code: 'NO_ACCEPTED_QUOTE',
      });
    }
    await tx.quote.updateMany({
      where: {
        jobId: job.id,
        id: { not: quote.id },
        status: { in: [QuoteStatus.PENDING, QuoteStatus.ACCEPTED] },
      },
      data: { status: QuoteStatus.REJECTED },
    });

    await tx.traderSiteVisitRequest.updateMany({
      where: {
        jobId: job.id,
        traderId: quote.traderId,
        status: TraderSiteVisitStatus.PENDING,
      },
      data: { status: TraderSiteVisitStatus.CONFIRMED },
    });

    if (!job.booking) {
      await tx.booking.create({
        data: {
          jobId: job.id,
          traderId: quote.traderId,
          customerId: job.customerId,
          scheduledDate,
          status: BookingStatus.SCHEDULED,
        },
      });
    }
  });

  const nextStatus = job.scheduledDate ? JobStatus.SCHEDULED : JobStatus.ACCEPTED;
  const traderUser = await prisma.trader.findUnique({
    where: { id: quote.traderId },
    select: { userId: true },
  });
  const booking = await prisma.booking.findUnique({
    where: { jobId: job.id },
    select: { id: true },
  });

  // Realtime: customer job detail + trader My Jobs move to Active.
  emitJobStatusChanged({
    jobId: job.id,
    jobRef: job.jobRef ?? undefined,
    status: nextStatus,
    customerId: job.customerId,
    traderId: quote.traderId,
    traderUserId: traderUser?.userId ?? null,
    bookingId: booking?.id ?? null,
    title: job.title,
    actor: 'TRADER',
    at: new Date().toISOString(),
  });

  return { job, alreadyAssigned: false };
};

const syncOpenPartialPaymentRequest = async (traderId: string, jobId: string) => {
  const openPartial = await prisma.traderPaymentRequest.findFirst({
    where: {
      jobId,
      traderId,
      type: TraderPaymentRequestType.PARTIAL,
      status: TraderPaymentRequestStatus.SENT,
    },
    select: {
      id: true,
      invoice: { select: { id: true } },
    },
  });
  if (!openPartial) return;

  const fresh = await assertMyJob(traderId, jobId);
  const fullBreakdown = await computePaymentBreakdownForJob(fresh);
  const requests = await loadJobPaymentRequests(jobId, traderId);
  const alreadyPaid = getJobPaidAmount({ ...fresh, paymentRequests: requests });
  const remainingBalance = round2(Math.max(0, fullBreakdown.totalAmount - alreadyPaid));
  const materialsNet = round2(fresh.materials.reduce((s, m) => s + money(m.price), 0));
  const materialsAlreadyAttributed = round2(
    requests
      .filter((r) => r.id !== openPartial.id)
      .reduce((s, r) => s + money(r.materialsTotal), 0)
  );
  const materialsOnOpen = round2(
    Math.min(Math.max(0, materialsNet - materialsAlreadyAttributed), remainingBalance)
  );

  if (remainingBalance > 0.001) {
    await prisma.$transaction(async (tx) => {
      await tx.traderPaymentRequest.update({
        where: { id: openPartial.id },
        data: {
          totalAmount: remainingBalance,
          materialsTotal: materialsOnOpen,
          serviceCharge: round2(Math.max(0, remainingBalance - materialsOnOpen)),
        },
      });
      if (openPartial.invoice?.id) {
        await tx.invoice.update({
          where: { id: openPartial.invoice.id },
          data: {
            totalAmount: remainingBalance,
            materialsTotal: materialsOnOpen,
            serviceCharge: round2(Math.max(0, remainingBalance - materialsOnOpen)),
          },
        });
      }
    });
    return;
  }

  // Nothing left to pay (e.g. all materials deleted) → cancel open PARTIAL so customer Pay CTA hides.
  await prisma.$transaction(async (tx) => {
    await tx.traderPaymentRequest.update({
      where: { id: openPartial.id },
      data: { status: TraderPaymentRequestStatus.CANCELLED },
    });
    await tx.payment.updateMany({
      where: {
        invoice: { paymentRequestId: openPartial.id },
        status: PaymentStatus.PENDING,
      },
      data: { status: PaymentStatus.FAILED },
    });
    if (openPartial.invoice?.id) {
      await tx.invoice.update({
        where: { id: openPartial.invoice.id },
        data: {
          totalAmount: 0,
          materialsTotal: 0,
          serviceCharge: 0,
        },
      });
    }
  });
};

export const listMaterials = async (userId: string, jobId: string) => {
  const trader = await getTraderContext(userId);
  const job = await assertMyJob(trader.id, jobId);

  const currency = await resolveDiscoverCurrency({
    customerPreferredCurrency: job.customer.preferredCurrency,
    traderPreferredCurrency: trader.user.preferredCurrency,
    jobCountry: job.address?.country ?? job.customer.country,
    traderCountry: trader.user.country ?? trader.country,
  });

  const formatPriceLabel = (amount: number) =>
    `${currency.currencySymbol}${amount.toFixed(2)}`;

  const paidMaterialsAt = latestPaidMaterialsAt({
    paymentRequests: job.paymentRequests,
    bookingInvoice: job.booking?.invoice,
    bookingPaidAt: job.booking?.invoice?.payments?.[0]?.paidAt ?? null,
  });
  const items = job.materials.map((m) => {
    const price = money(m.price);
    const locked = isPaidMaterialLocked(m.createdAt, paidMaterialsAt);
    return {
    id: m.id,
    name: m.name,
    detail: m.detail,
      price,
      priceLabel: formatPriceLabel(price),
      currencyCode: currency.currencyCode,
      currencySymbol: currency.currencySymbol,
    photoUrl: m.photoUrl,
      canDelete: !locked,
    };
  });
  const total = round2(items.reduce((s, i) => s + i.price, 0));
  const last = job.materials[0]?.updatedAt ?? job.materials[0]?.createdAt ?? null;

  return {
    items,
    count: items.length,
    total,
    totalLabel: formatPriceLabel(total),
    currencyCode: currency.currencyCode,
    currencySymbol: currency.currencySymbol,
    lastUpdatedAt: last,
  };
};

export const addMaterial = async (
  userId: string,
  jobId: string,
  body: { name: string; detail?: string; price: number; photoUrl?: string }
) => {
  const trader = await getTraderContext(userId);
  const job = await assertMyJob(trader.id, jobId);

  if (
    job.booking?.finishedAt ||
    job.status === JobStatus.COMPLETED ||
    job.status === JobStatus.CANCELLED
  ) {
    throw new BadRequestError('Cannot add materials after the job is finished or cancelled.', {
      code: 'JOB_ALREADY_FINISHED',
    });
  }

  const created = await prisma.jobMaterial.create({
    data: {
      jobId,
      traderId: trader.id,
      name: body.name,
      detail: body.detail,
      price: body.price,
      photoUrl: body.photoUrl,
    },
  });

  const traderName = trader.businessName || trader.user.fullName || 'Your trader';
  const currency = await resolveDiscoverCurrency({
    customerPreferredCurrency: job.customer?.preferredCurrency,
    traderPreferredCurrency: trader.user.preferredCurrency,
    jobCountry: job.address?.country ?? job.customer?.country,
    traderCountry: trader.user.country ?? trader.country,
  });
  const priceLabel = `${currency.currencySymbol}${Number(body.price).toFixed(2)}`;
  await pushUserNotification([job.customerId], {
    type: 'JOB_UPDATES',
    title: 'Extra material added',
    message: `${traderName} added extra material "${body.name}" (${priceLabel}) to "${job.title}".`,
    data: {
      jobId,
      jobRef: job.jobRef,
      materialId: created.id,
      materialName: body.name,
      price: body.price,
      priceLabel,
      currencyCode: currency.currencyCode,
      currencySymbol: currency.currencySymbol,
    },
  }).catch(() => undefined);

  await syncOpenPartialPaymentRequest(trader.id, jobId);

  return listMaterials(userId, jobId);
};

export const deleteMaterial = async (userId: string, jobId: string, materialId: string) => {
  const trader = await getTraderContext(userId);
  const job = await assertMyJob(trader.id, jobId);

  const material = await prisma.jobMaterial.findFirst({
    where: { id: materialId, jobId, traderId: trader.id },
  });
  if (!material) {
    throw new NotFoundError('Material not found.');
  }

  const paidMaterialsAt = latestPaidMaterialsAt({
    paymentRequests: job.paymentRequests,
    bookingInvoice: job.booking?.invoice,
    bookingPaidAt: job.booking?.invoice?.payments?.[0]?.paidAt ?? null,
  });
  if (isPaidMaterialLocked(material.createdAt, paidMaterialsAt)) {
    throw new BadRequestError('This material is already paid and cannot be deleted.', {
      code: 'MATERIAL_ALREADY_PAID',
      data: { materialId: material.id },
    });
  }

  const removedName = material.name;
  const removedPrice = money(material.price);
  const removedId = material.id;

  await prisma.jobMaterial.delete({ where: { id: materialId } });

  const traderName = trader.businessName || trader.user.fullName || 'Your trader';
  const currency = await resolveDiscoverCurrency({
    customerPreferredCurrency: job.customer?.preferredCurrency,
    traderPreferredCurrency: trader.user.preferredCurrency,
    jobCountry: job.address?.country ?? job.customer?.country,
    traderCountry: trader.user.country ?? trader.country,
  });
  const priceLabel = `${currency.currencySymbol}${removedPrice.toFixed(2)}`;
  await pushUserNotification([job.customerId], {
    type: 'JOB_UPDATES',
    title: 'Extra material removed',
    message: `${traderName} removed extra material "${removedName}" (${priceLabel}) from "${job.title}".`,
    data: {
      jobId,
      jobRef: job.jobRef,
      materialId: removedId,
      materialName: removedName,
      price: removedPrice,
      priceLabel,
      currencyCode: currency.currencyCode,
      currencySymbol: currency.currencySymbol,
    },
  }).catch(() => undefined);

  await syncOpenPartialPaymentRequest(trader.id, jobId);

  return listMaterials(userId, jobId);
};

export const addProofPhoto = async (userId: string, jobId: string, photoUrl: string) => {
  const trader = await getTraderContext(userId);
  await assertMyJob(trader.id, jobId);

  const photo = await prisma.jobPhoto.create({
    data: {
      jobId,
      photoUrl,
      kind: JobPhotoKind.PROOF,
      uploadedById: userId,
    },
  });

  return { id: photo.id, photoUrl: photo.photoUrl, kind: photo.kind };
};

/** Prefer GET /chats/{jobId}/messages — kept for existing trader app paths. */
export const listMessages = async (userId: string, jobId: string) => {
  const data = await chatService.listMessages(userId, UserRole.TRADER, jobId, {
    page: 1,
    limit: 100,
  });
  return { items: data.items };
};

/** Prefer POST /chats/{jobId}/messages — kept for existing trader app paths. */
export const sendMessage = async (
  userId: string,
  jobId: string,
  input: { message?: string; imageUrl?: string | null }
) => {
  const data = await chatService.sendMessage(userId, UserRole.TRADER, jobId, input);
  return {
    id: data.id,
    senderRole: data.senderRole,
    senderName: data.senderName,
    message: data.message,
    imageUrl: data.imageUrl,
    sentAt: data.sentAt,
    isMine: true,
  };
};

export const getPaymentSummary = async (userId: string, jobId: string) => {
  // Alias of payment-request screen for reopen after Submit.
  return getPaymentRequestScreen(userId, jobId);
};

const loadJobPaymentRequests = async (jobId: string, traderId: string) =>
  prisma.traderPaymentRequest.findMany({
    where: {
      jobId,
      traderId,
      status: { not: TraderPaymentRequestStatus.CANCELLED },
    },
    orderBy: { createdAt: 'desc' },
  });

const formatPaidDateLabel = (date: Date) => {
  const months = [
    'Jan',
    'Feb',
    'Mar',
    'Apr',
    'May',
    'Jun',
    'Jul',
    'Aug',
    'Sep',
    'Oct',
    'Nov',
    'Dec',
  ];
  return `${months[date.getMonth()]} ${date.getDate()}, ${date.getFullYear()}`;
};

const formatInstallmentPaymentDateLabel = (date: Date) => {
  const months = [
    'Jan',
    'Feb',
    'Mar',
    'Apr',
    'May',
    'Jun',
    'Jul',
    'Aug',
    'Sep',
    'Oct',
    'Nov',
    'Dec',
  ];
  let hours = date.getHours();
  const minutes = String(date.getMinutes()).padStart(2, '0');
  const ampm = hours >= 12 ? 'PM' : 'AM';
  hours = hours % 12 || 12;
  return `${months[date.getMonth()]} ${date.getDate()}, ${date.getFullYear()} • ${hours}:${minutes} ${ampm}`;
};

/**
 * Payment Request screen (partial installment) — GET details for Request Partial Payment.
 * Job amount, already paid, remaining balance, previous payments.
 */
export const getPartialPaymentScreen = async (userId: string, jobId: string) => {
  const trader = await getTraderContext(userId);
  const job = await assertMyJob(trader.id, jobId);

  if (isJobCancelled(job.status, job.booking?.status ?? null)) {
    throw new BadRequestError('This job was cancelled.');
  }
  if (!job.booking || job.booking.traderId !== trader.id) {
    throw new BadRequestError('No booking found for this job.');
  }
  if (!job.booking.arrivedAt) {
    throw new BadRequestError('Mark arrival before requesting partial payment.');
  }

  const breakdown = await computePaymentBreakdownForJob(job);
  const jobAmount = breakdown.totalAmount;
  const requests = await loadJobPaymentRequests(jobId, trader.id);
  const alreadyPaid = getJobPaidAmount({ ...job, paymentRequests: requests });
  const remainingBalance = round2(Math.max(0, jobAmount - alreadyPaid));
  const hasOpenPartial = requests.some(
    (r) =>
      r.type === TraderPaymentRequestType.PARTIAL &&
      r.status === TraderPaymentRequestStatus.SENT
  );
  const paymentStatus = resolvePartialPaymentStatus(jobAmount, alreadyPaid, hasOpenPartial);

  const currency = await resolveDiscoverCurrency({
    customerPreferredCurrency: job.customer.preferredCurrency,
    traderPreferredCurrency: trader.user.preferredCurrency,
    jobCountry: job.address?.country ?? job.customer.country,
    traderCountry: trader.user.country ?? trader.country,
  });

  const previousPayments = requests
    .filter(
      (r) =>
        r.type === TraderPaymentRequestType.PARTIAL ||
        r.type === TraderPaymentRequestType.FULL_JOB ||
        r.status === TraderPaymentRequestStatus.PAID
    )
    .map((r) => {
      const amount = round2(
        Math.max(0, money(r.totalAmount) - money(r.platformFee) - money(r.platformFeeVat))
      );
      const rowCurrencyCode = r.currencyCode || currency.currencyCode;
      const rowCurrencySymbol =
        rowCurrencyCode === currency.currencyCode
          ? currency.currencySymbol
          : rowCurrencyCode === 'GBP'
            ? '£'
            : rowCurrencyCode === 'EUR'
              ? '€'
              : currency.currencySymbol;
      const amountDisplay =
        Number.isInteger(round2(amount)) ? String(round2(amount)) : round2(amount).toFixed(2);
  return {
        id: r.id,
        title:
          r.description?.trim() ||
          (r.type === TraderPaymentRequestType.PARTIAL
            ? 'Installment'
            : r.type === TraderPaymentRequestType.SITE_VISIT_FEE
              ? 'Site Visit Fee'
              : 'Job Payment'),
        description: r.description,
        amount,
        amountLabel: `${rowCurrencySymbol} ${amountDisplay}`,
        currencyCode: rowCurrencyCode,
        currencySymbol: rowCurrencySymbol,
        status: r.status,
        statusLabel:
          r.status === TraderPaymentRequestStatus.PAID
            ? `Paid • ${formatPaidDateLabel(r.paidAt ?? r.updatedAt)}`
            : r.status === TraderPaymentRequestStatus.SENT
              ? 'Pending'
              : r.status,
        createdAt: r.createdAt,
        paidAt: r.status === TraderPaymentRequestStatus.PAID ? (r.paidAt ?? r.updatedAt) : null,
        type: r.type,
      };
    });

  const formatAmountLabel = (amount: number) => {
    const amountDisplay =
      Number.isInteger(round2(amount)) ? String(round2(amount)) : round2(amount).toFixed(2);
    return `${currency.currencySymbol} ${amountDisplay}`;
  };

  return {
    id: job.id,
    jobRef: job.jobRef,
    title: job.title,
    status: job.status,
    statusBadge: statusBadgeFor(job.status, job.booking?.status ?? null),
    progressLabel: job.booking?.finishedAt ? 'COMPLETED' : 'IN PROGRESS',
    location: {
      fullAddress: formatFullAddress(job),
    },
    jobAmount,
    jobAmountLabel: formatAmountLabel(jobAmount),
    alreadyPaid,
    alreadyPaidLabel: formatAmountLabel(alreadyPaid),
    remainingBalance,
    remainingBalanceLabel: formatAmountLabel(remainingBalance),
    currencyCode: currency.currencyCode,
    currencySymbol: currency.currencySymbol,
    paymentStatus,
    previousPayments,
    escrowNote:
      'Funds are securely held and released only upon customer confirmation of milestone completion.',
    canRequestPartialPayment:
      remainingBalance > 0 &&
      !hasOpenPartial &&
      (!job.booking.finishedAt || shouldUseMilestonePartialPayment(job.quotes[0])),
  };
};

/**
 * Part Payment History — flat list for Transaction History UI cards.
 * Used by GET .../part-payment-history and embedded preview on completed job detail.
 */
const buildInstallmentPaymentList = async (userId: string, jobId: string) => {
  const trader = await getTraderContext(userId);
  const job = await assertMyJob(trader.id, jobId);

  const currency = await resolveDiscoverCurrency({
    customerPreferredCurrency: job.customer.preferredCurrency,
    traderPreferredCurrency: trader.user.preferredCurrency,
    jobCountry: job.address?.country ?? job.customer.country,
    traderCountry: trader.user.country ?? trader.country,
  });

  const requests = await loadJobPaymentRequests(jobId, trader.id);
  const installments = requests
    .filter((r) => r.type === TraderPaymentRequestType.PARTIAL)
    .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());

  const items = installments.map((r, index) => {
    const paymentDate =
      r.status === TraderPaymentRequestStatus.PAID ? r.updatedAt : r.createdAt;
    const txnSuffix = r.id.replace(/-/g, '').slice(-6).toUpperCase();
    const transactionId = `TXN-${txnSuffix}`;
    const title =
      r.title?.trim() ||
      r.description?.trim() ||
      (index === 0
        ? 'Initial Deposit'
        : index === installments.length - 1 && installments.length > 1
          ? 'Final Installment'
          : `Installment ${index + 1}`);

    const amount = money(r.totalAmount);
    const currencyCode = r.currencyCode || currency.currencyCode;
    const currencySymbol =
      currencyCode === currency.currencyCode
        ? currency.currencySymbol
        : currencyCode === 'GBP'
          ? '£'
          : currencyCode === 'EUR'
            ? '€'
            : currency.currencySymbol;
    const amountDisplay =
      Number.isInteger(round2(amount)) ? String(round2(amount)) : round2(amount).toFixed(2);

    const isPaid = r.status === TraderPaymentRequestStatus.PAID;
    const statusLabel = isPaid
      ? `Paid • ${formatPaidDateLabel(paymentDate)}`
      : r.status === TraderPaymentRequestStatus.SENT
        ? 'Pending'
        : String(r.status);

    return {
      id: transactionId,
      title,
      amount,
      amountLabel: `${currencySymbol} ${amountDisplay}`,
      currencyCode,
      currencySymbol,
      paymentDate,
      formattedPaymentDate: formatInstallmentPaymentDateLabel(paymentDate),
      status: r.status,
      statusLabel,
      transactionId,
    };
  });

  const inv = job.booking?.invoice;
  if (inv && inv.status === InvoiceStatus.PAID && money(inv.totalAmount) > 0) {
    const invAmount = round2(
      Math.max(0, money(inv.totalAmount) - money(inv.platformFee) - money(inv.platformFeeVat))
    );
    const invDate = inv.payments?.[0]?.paidAt ?? inv.updatedAt ?? inv.createdAt;
    const invTxn = `TXN-${inv.id.replace(/-/g, '').slice(-6).toUpperCase()}`;
    const invAmountDisplay =
      Number.isInteger(round2(invAmount)) ? String(round2(invAmount)) : round2(invAmount).toFixed(2);
    items.unshift({
      id: invTxn,
      title: 'Initial Deposit',
      amount: invAmount,
      amountLabel: `${currency.currencySymbol} ${invAmountDisplay}`,
      currencyCode: currency.currencyCode,
      currencySymbol: currency.currencySymbol,
      paymentDate: invDate,
      formattedPaymentDate: formatInstallmentPaymentDateLabel(invDate),
      status: TraderPaymentRequestStatus.PAID,
      statusLabel: `Paid • ${formatPaidDateLabel(invDate)}`,
      transactionId: invTxn,
    });
  }

  return { items, total: items.length };
};

/** GET .../part-payment-history — flat installment history list. */
export const listPartPaymentHistory = async (userId: string, jobId: string) => {
  const { items } = await buildInstallmentPaymentList(userId, jobId);
  return items;
};

/**
 * Send partial installment payment request (separate from full-job request-payment).
 * Optional proof photo URL(s) can be attached (same URLs from POST /uploads) — job stays IN_PROGRESS.
 */
export const requestPartialPayment = async (
  userId: string,
  jobId: string,
  input: {
    amount?: number;
    title?: string;
    description?: string;
    photoUrl?: string;
    photoUrls?: string[];
  }
) => {
  const trader = await getTraderContext(userId);
  const job = await assertMyJob(trader.id, jobId);

  if (isJobCancelled(job.status, job.booking?.status ?? null)) {
    throw new BadRequestError('This job was cancelled.');
  }
  if (!job.booking || job.booking.traderId !== trader.id) {
    throw new BadRequestError('No booking found for this job.');
  }
  if (!job.booking.arrivedAt) {
    throw new BadRequestError('Mark arrival before requesting partial payment.');
  }

  const milestoneQuote = job.quotes[0];
  const isMilestoneJob = isMilestonePaymentType(milestoneQuote?.paymentType);

  // Milestone jobs: intermediate stages stay active (not finished). FULL partial still blocks after finish.
  if (!isMilestoneJob && job.booking.finishedAt) {
    throw new BadRequestError(
      'Job is already finished. Use full payment request instead of partial.'
    );
  }

  let unlockedMilestone: {
    id: string;
    title: string;
    description: string | null;
    amount: Prisma.Decimal | number;
  } | null = null;

  if (isMilestoneJob && milestoneQuote) {
    const paidCount = (milestoneQuote.milestones ?? []).filter((m) => m.isPaid).length;
    if (paidCount <= 0) {
      throw new BadRequestError(
        'Customer must pay Milestone 1 via Accept & Pay before requesting the next milestone.'
      );
    }
    const proofPhotos = (job.photos ?? []).filter((p) => p.kind === JobPhotoKind.PROOF);
    const proofForCurrentCycle = hasProofSinceLastPaidMilestone({
      proofPhotos,
      milestones: milestoneQuote.milestones,
      paymentRequests: job.paymentRequests,
    });
    if (!proofForCurrentCycle) {
      throw new BadRequestError(
        'Upload new job proof for this stage before requesting the next milestone payment.'
      );
    }
    unlockedMilestone = await prisma.$transaction(async (tx) => {
      // Prefer existing PENDING unpaid (retry after M1); else unlock next LOCKED.
      const pending = await tx.quoteMilestone.findFirst({
        where: {
          quoteId: milestoneQuote.id,
          isPaid: false,
          status: QuoteMilestoneStatus.PENDING,
          sortOrder: { gt: 0 },
        },
        orderBy: { sortOrder: 'asc' },
      });
      if (pending) return pending;
      return unlockNextLockedMilestone(tx, milestoneQuote.id);
    });
    if (!unlockedMilestone) {
      throw new BadRequestError('No remaining locked milestones to request payment for.');
    }
  }

  const amount = round2(
    unlockedMilestone ? money(unlockedMilestone.amount) : Number(input.amount)
  );
  if (!(amount > 0)) {
    throw new BadRequestError('Installment amount must be greater than 0.');
  }

  const title =
    input.title?.trim() ||
    unlockedMilestone?.title ||
    null;
  const description = (
    input.description?.trim() ||
    unlockedMilestone?.description ||
    unlockedMilestone?.title ||
    ''
  ).trim();
  if (!description) {
    throw new BadRequestError('Description for this installment is required.');
  }

  const currency = await resolveDiscoverCurrency({
    customerPreferredCurrency: job.customer.preferredCurrency,
    traderPreferredCurrency: trader.user.preferredCurrency,
    jobCountry: job.address?.country ?? job.customer.country,
    traderCountry: trader.user.country ?? trader.country,
  });

  let quotePrice = resolveQuotePrice(job) ?? 0;
  const quoteCurrency = job.quotes[0]?.currencyCode;
  if (quoteCurrency && quoteCurrency !== currency.currencyCode && quotePrice > 0) {
    try {
      const converted = await convertAmount(quotePrice, quoteCurrency, currency.currencyCode);
      quotePrice = converted.amount;
    } catch {
      // fallback
    }
  }

  const pricingRule = await resolvePricingRuleForJob({
    subcategoryId: job.subcategoryId,
    categoryId: job.categoryId,
  });
  const breakdown = buildJobPaymentBreakdown({
    quotePrice,
    materialsTotal: job.materials.reduce((s, m) => s + money(m.price), 0),
    siteVisitFee: money(job.siteVisitFee),
    isTraderVatRegistered: resolveIsTraderVatRegistered(trader),
    pricingRule,
    currencyCode: currency.currencyCode,
  });
  const jobAmount = breakdown.totalAmount;
  const requests = await loadJobPaymentRequests(jobId, trader.id);
  const alreadyPaid = getJobPaidAmount({ ...job, paymentRequests: requests });
  const remainingBalance = round2(Math.max(0, jobAmount - alreadyPaid));

  // Milestone stage amounts are authoritative (M1 may already be paid via Accept & Pay).
  if (!unlockedMilestone) {
    if (remainingBalance <= 0) {
      throw new ConflictError('Job is already fully paid.');
    }
    if (amount > remainingBalance) {
      throw new BadRequestError(
        `Installment amount cannot exceed remaining balance (${remainingBalance}).`
      );
    }
  }

  const openPartial = requests.find(
    (r) =>
      r.type === TraderPaymentRequestType.PARTIAL &&
      r.status === TraderPaymentRequestStatus.SENT
  );
  if (openPartial) {
    throw new ConflictError(
      'A partial payment request is already pending. Wait for the customer to pay or cancel it first.'
    );
  }

  const photoUrls = [
    ...new Set([...(input.photoUrls ?? []), ...(input.photoUrl ? [input.photoUrl] : [])]),
  ].filter(Boolean);

  // FULL installments: attribute materials first. Milestone stage requests stay materials-free
  // (extras keep the existing separate materials payment flow).
  let materialsOnThisRequest = 0;
  let serviceOnThisRequest = amount;
  if (!unlockedMilestone) {
    const materialsNet = round2(job.materials.reduce((s, m) => s + money(m.price), 0));
    const materialsAlreadyAttributed = round2(
      requests.reduce((s, r) => s + money(r.materialsTotal), 0)
    );
    const materialsOutstanding = round2(Math.max(0, materialsNet - materialsAlreadyAttributed));
    materialsOnThisRequest = round2(Math.min(materialsOutstanding, amount));
    serviceOnThisRequest = round2(Math.max(0, amount - materialsOnThisRequest));
  }

  const paymentRequest = await prisma.$transaction(async (tx) => {
    if (photoUrls.length > 0) {
      await tx.jobPhoto.createMany({
        data: photoUrls.map((photoUrl) => ({
          jobId,
          photoUrl,
          kind: JobPhotoKind.PROOF,
          uploadedById: userId,
        })),
      });
    }

    const created = await createPaymentRequest(tx, {
      jobId,
      traderId: trader.id,
      customerId: job.customerId,
      type: TraderPaymentRequestType.PARTIAL,
      status: TraderPaymentRequestStatus.SENT,
      title,
      description,
      serviceCharge: serviceOnThisRequest,
      materialsTotal: materialsOnThisRequest,
      siteVisitFee: 0,
      platformFee: 0,
      platformFeeVat: 0,
      twoThirdsRuleTriggered: false,
      vatRate: 0,
      vatAmount: 0,
      totalAmount: amount,
      currencyCode: currency.currencyCode,
    });

    if (unlockedMilestone) {
      await tx.quoteMilestone.update({
        where: { id: unlockedMilestone.id },
        data: {
          status: QuoteMilestoneStatus.PENDING,
          paymentRequestId: created.id,
        },
      });
    }

    return created;
  });

  await notifyPaymentRequested(trader.id, paymentRequest);

  const alreadyPaidAfter = alreadyPaid;
  const remainingAfter = round2(Math.max(0, jobAmount - alreadyPaidAfter));
  const paymentStatus = resolvePartialPaymentStatus(jobAmount, alreadyPaidAfter, true);
  // Dipen milestone loop: after request, stay on Request Payment until customer pays.
  const flowStatus = 'PAYMENT_REQUEST_PENDING' as FlowStatus;

  const formatAmountLabel = (value: number) => {
    const amountDisplay =
      Number.isInteger(round2(value)) ? String(round2(value)) : round2(value).toFixed(2);
    return `${currency.currencySymbol} ${amountDisplay}`;
  };
  const customerName = job.customer.fullName || 'Customer';

  return {
    paymentRequestId: paymentRequest.id,
    invoiceId: paymentRequest.invoiceId,
    jobRef: job.jobRef,
    serviceCharge: breakdown.serviceCharge,
    materialsTotal: breakdown.materialsTotal,
    siteVisitFee: breakdown.siteVisitFee,
    platformFee: breakdown.platformFee,
    vatRate: breakdown.vatRate,
    vatAmount: breakdown.vatAmount,
    totalAmount: breakdown.totalAmount,
    status: 'SENT',
    customerName,
    id: job.id,
    title: job.title,
    paymentStatus,
    isPartPayment: true,
    isPartialJob: true,
    flowStatus,
    statusLabel: 'Payment Request Pending',
    nextStep: 'PAYMENT_REQUEST_PENDING',
    proofPhotosAdded: photoUrls.length,
    canFinish: false,
    canRequestPartialPayment: false,
    primaryAction: 'AWAITING_PARTIAL_PAYMENT',
    currencyCode: currency.currencyCode,
    currencySymbol: currency.currencySymbol,
    installment: {
      title: title || description,
      amount,
      amountLabel: formatAmountLabel(amount),
      description,
      netDue: amount,
      netDueLabel: formatAmountLabel(amount),
      status: paymentRequest.status,
    },
    jobAmount,
    jobAmountLabel: formatAmountLabel(jobAmount),
    alreadyPaid: alreadyPaidAfter,
    alreadyPaidLabel: formatAmountLabel(alreadyPaidAfter),
    remainingBalance: remainingAfter,
    remainingBalanceLabel: formatAmountLabel(remainingAfter),
    duePaymentSummary: {
      installmentDueAmount: amount,
      installmentDueAmountLabel: formatAmountLabel(amount),
      netDue: amount,
      netDueLabel: formatAmountLabel(amount),
    },
  };
};

/**
 * Cancel a pending / sent payment request (partial installment or full-job payment request).
 * This unblocks the job flow if the customer rejected the request or an incorrect amount was sent.
 */
export const cancelPaymentRequest = async (
  userId: string,
  jobId: string,
  paymentRequestId?: string
) => {
  const trader = await getTraderContext(userId);
  const job = await assertMyJob(trader.id, jobId);

  const requests = await loadJobPaymentRequests(job.id, trader.id);
  const targetRequest = paymentRequestId
    ? requests.find((r) => r.id === paymentRequestId)
    : requests.find(
        (r) =>
          r.status === TraderPaymentRequestStatus.SENT ||
          r.status === TraderPaymentRequestStatus.PENDING
      );

  if (!targetRequest) {
    throw new NotFoundError('No pending payment request found to cancel.');
  }

  if (targetRequest.status === TraderPaymentRequestStatus.PAID) {
    throw new BadRequestError('Cannot cancel an already paid payment request.');
  }

  if (targetRequest.status === TraderPaymentRequestStatus.CANCELLED) {
    throw new BadRequestError('This payment request is already cancelled.');
  }

  await prisma.$transaction(async (tx) => {
    await tx.traderPaymentRequest.update({
      where: { id: targetRequest.id },
      data: { status: TraderPaymentRequestStatus.CANCELLED },
    });

    await tx.payment.updateMany({
      where: { invoice: { paymentRequestId: targetRequest.id }, status: PaymentStatus.PENDING },
      data: { status: PaymentStatus.FAILED },
    });
  });

  return {
    success: true,
    message: 'Payment request cancelled successfully.',
    paymentRequestId: targetRequest.id,
    type: targetRequest.type,
    status: 'CANCELLED',
  };
};

/** Credits the customer's BRP points once a job is COMPLETED (idempotent). */
const creditCompletionLoyaltyPoints = (customerId: string, jobId: string) => {
  void import('../../jobs/jobs.my-job.service')
    .then(({ awardCustomerJobLoyaltyPoints }) => awardCustomerJobLoyaltyPoints(customerId, jobId))
    .catch(() => undefined);
};

/** Customer inbox: trader finished work / uploaded work proof. */
const notifyCustomerWorkCompleted = (
  job: { id: string; customerId: string; title: string; jobRef?: string | null },
  traderName: string
) => {
  pushUserNotification([job.customerId], {
    type: 'WORK_COMPLETED',
    title: 'Work Completed',
    message: `${traderName} has completed the work on "${job.title}".`,
    data: {
      type: 'WORK_COMPLETED',
      jobId: job.id,
      jobRef: job.jobRef ?? null,
      jobTitle: job.title,
      status: 'WORK_COMPLETED',
    },
  });
};

/**
 * Normal (FULL) jobs: after work proof / finish, create FULL_JOB payout request for Brisk admin.
 * Idempotent. Skips milestone jobs (those still use partial / request-payment).
 * Does not change trader flowStatus to PAYOUT_PENDING.
 */
const ensureFullJobPayoutRequestForFinishedJob = async (
  trader: TraderContext,
  job: MyJobRow
): Promise<{
  paymentRequest:
    | Awaited<ReturnType<typeof createPaymentRequest>>
    | { id: string; totalAmount: Prisma.Decimal | number; status: TraderPaymentRequestStatus };
  created: boolean;
  hasRemainingCustomerBalance: boolean;
} | null> => {
  if (isMilestonePaymentType(job.quotes[0]?.paymentType)) return null;
  if (!job.booking?.finishedAt && job.status !== JobStatus.COMPLETED) return null;

  const existing = (job.paymentRequests ?? []).find(
    (p) =>
      p.type === TraderPaymentRequestType.FULL_JOB &&
      p.status !== TraderPaymentRequestStatus.CANCELLED
  );
  const requests = await loadJobPaymentRequests(job.id, trader.id);
  const alreadyPaid = getJobPaidAmount({ ...job, paymentRequests: requests });
  const fullBreakdown = await computePaymentBreakdownForJob(job);
  const remainingBalance = round2(Math.max(0, fullBreakdown.totalAmount - alreadyPaid));

  if (existing?.status === TraderPaymentRequestStatus.PAID) {
    return { paymentRequest: existing, created: false, hasRemainingCustomerBalance: false };
  }
  if (existing) {
    return {
      paymentRequest: existing,
      created: false,
      hasRemainingCustomerBalance: remainingBalance > 0.001,
    };
  }

  const openPartial = requests.find(
    (p) =>
      p.type === TraderPaymentRequestType.PARTIAL &&
      p.status === TraderPaymentRequestStatus.SENT
  );
  if (openPartial) return null;

  const { breakdown, data, alreadyPaid: paidSoFar } = await buildFullJobPaymentRequestData(
    job,
    trader
  );
  const hasRemainingCustomerBalance = round2(breakdown.totalAmount - paidSoFar) > 0.001;
  // Customer already paid in full → link paid booking invoice; Brisk still tracks trader payout.
  const upfrontPaidInvoiceId =
    !hasRemainingCustomerBalance && isPaidUpfrontInFull(job) && job.booking?.invoice?.id
      ? job.booking.invoice.id
      : null;

  const paymentRequest = await prisma.$transaction(async (tx) => {
    const pr = await createPaymentRequest(tx, data, upfrontPaidInvoiceId);
    if (hasRemainingCustomerBalance) {
      await tx.job.update({
        where: { id: job.id },
        data: { status: JobStatus.PAYMENT_PENDING },
      });
    } else {
      await tx.job.update({
        where: { id: job.id },
        data: { status: JobStatus.COMPLETED },
      });
      if (job.booking?.id) {
        await tx.booking.update({
          where: { id: job.booking.id },
          data: { status: BookingStatus.COMPLETED },
        });
      }
    }
    return pr;
  });

  if (!hasRemainingCustomerBalance) {
    creditCompletionLoyaltyPoints(job.customerId, job.id);
  }
  await notifyBriskPaymentRequest(trader.id, paymentRequest, job);
  return { paymentRequest, created: true, hasRemainingCustomerBalance };
};

export const requestPayment = async (userId: string, jobId: string) => {
  const trader = await getTraderContext(userId);
  const job = await assertMyJob(trader.id, jobId);
  const customerName = job.customer.fullName || 'Customer';

  if (isMilestonePaymentType(job.quotes[0]?.paymentType)) {
    if (allQuoteMilestonesPaid(job.quotes[0])) {
      throw new ConflictError('Payment already received for this job.');
    }
    // Compatibility: the live Request Payment screen still calls request-payment.
    // Unpaid milestone stages are sent as the next milestone request, not FULL_JOB.
    if (shouldUseMilestonePartialPayment(job.quotes[0])) {
      // Mid-job milestone loop: Arrive is enough (finishedAt only after final stage).
      if (
        job.status !== JobStatus.COMPLETED &&
        !job.booking?.finishedAt &&
        !job.booking?.arrivedAt
      ) {
        throw new BadRequestError('Mark arrival before requesting payment.');
      }
      const openPartial = (job.paymentRequests ?? []).find(
        (p) =>
          p.type === TraderPaymentRequestType.PARTIAL &&
          p.status === TraderPaymentRequestStatus.SENT
      );
      const partial = openPartial
        ? null
        : await requestPartialPayment(userId, jobId, {});
      const screenPayload = await getPaymentRequestScreen(userId, jobId);
      const milestoneAmount =
        partial?.installment?.amount ??
        resolveTraderMilestoneRequestAmount(job.quotes[0]) ??
        screenPayload.rawTotalAmount;
      return {
        ...screenPayload,
        paymentRequestId: partial?.paymentRequestId ?? openPartial?.id ?? null,
        invoiceId: partial?.invoiceId ?? screenPayload.invoiceId,
        invoiceUrl: `/traders/jobs/mine/${job.id}/invoice/download`,
        jobRef: job.jobRef,
        totalAmount: screenPayload.totalAmount,
        rawTotalAmount: milestoneAmount,
        netPayout: screenPayload.netPayout,
        rawNetPayout: screenPayload.rawNetPayout,
        alreadyPaid: screenPayload.alreadyPaid,
        remainingBalance: milestoneAmount,
        status: 'SENT',
        customerName,
        currency_symbol: screenPayload.currency_symbol,
        currency_code: screenPayload.currency_code,
        currencySymbol: screenPayload.currencySymbol,
        currencyCode: screenPayload.currencyCode,
        paymentSummaryList: screenPayload.paymentSummaryList,
        installment: partial?.installment ?? null,
      };
    }
    throw new BadRequestError('No remaining milestone payment to request.');
  }

  if (job.status !== JobStatus.COMPLETED && !job.booking?.finishedAt) {
    throw new BadRequestError('Finish the job before requesting payment.');
  }

  // Idempotent: if FULL_JOB already exists (e.g. auto-created on work proof), return it.
  const existing = job.paymentRequests.find(
    (p) =>
      p.type === TraderPaymentRequestType.FULL_JOB &&
      p.status !== TraderPaymentRequestStatus.CANCELLED
  );

  const requests = await loadJobPaymentRequests(job.id, trader.id);
  const alreadyPaid = getJobPaidAmount({ ...job, paymentRequests: requests });
  const fullBreakdown = await computePaymentBreakdownForJob(job);
  const remainingBalance = round2(Math.max(0, fullBreakdown.totalAmount - alreadyPaid));

  if (existing?.status === TraderPaymentRequestStatus.PAID || remainingBalance <= 0) {
    throw new ConflictError('Payment already received for this job.');
  }

  const openPartial = requests.find(
    (p) =>
      p.type === TraderPaymentRequestType.PARTIAL &&
      p.status === TraderPaymentRequestStatus.SENT
  );
  if (openPartial) {
    throw new ConflictError(
      'A partial payment request is already pending. Wait for the customer to pay or cancel it first.'
    );
  }

  if (existing) {
    const invoice = await prisma.invoice.findUnique({
      where: { paymentRequestId: existing.id },
      select: { id: true },
    });
    const screenPayload = await buildPaymentRequestScreenPayload(job, {
      preferredCurrency: trader.user.preferredCurrency,
      country: trader.country,
    });
    return {
      ...screenPayload,
      paymentRequestId: existing.id,
      invoiceId: invoice?.id ?? job.booking?.invoice?.id ?? null,
      invoiceUrl: `/traders/jobs/mine/${job.id}/invoice/download`,
      jobRef: job.jobRef,
      ...fullBreakdown,
      totalAmount: screenPayload.totalAmount,
      rawTotalAmount: money(existing.totalAmount),
      netPayout: screenPayload.netPayout,
      rawNetPayout: screenPayload.rawNetPayout,
      alreadyPaid,
      remainingBalance: money(existing.totalAmount),
      status: existing.status,
      customerName,
      currency_symbol: screenPayload.currency_symbol,
      currency_code: screenPayload.currency_code,
      currencySymbol: screenPayload.currencySymbol,
      currencyCode: screenPayload.currencyCode,
      paymentSummaryList: screenPayload.paymentSummaryList,
    };
  }

  const { breakdown, data, alreadyPaid: paidSoFar } = await buildFullJobPaymentRequestData(job, trader);
  const hasRemainingCustomerBalance = round2(breakdown.totalAmount - paidSoFar) > 0.001;

  const upfrontPaidInvoiceId =
    !hasRemainingCustomerBalance && isPaidUpfrontInFull(job) && job.booking?.invoice?.id
      ? job.booking.invoice.id
      : null;

  const paymentRequest = await prisma.$transaction(async (tx) => {
    const pr = await createPaymentRequest(tx, data, upfrontPaidInvoiceId);
    if (hasRemainingCustomerBalance) {
      await tx.job.update({
        where: { id: jobId },
        data: { status: JobStatus.PAYMENT_PENDING },
      });
    } else {
      // Job moves to COMPLETED immediately — Brisk is now responsible for paying the trader.
      // The customer should not be shown a "Payment Pending" screen; the job is done from their perspective.
      await tx.job.update({
        where: { id: jobId },
        data: { status: JobStatus.COMPLETED },
      });
      // Also mark booking as completed if it exists
      if (job.booking?.id) {
        await tx.booking.update({
          where: { id: job.booking.id },
          data: { status: BookingStatus.COMPLETED },
        });
      }
    }
    return pr;
  });

  if (!hasRemainingCustomerBalance) {
    creditCompletionLoyaltyPoints(job.customerId, job.id);
  }

  // Notify Brisk admin that the trader has submitted a payment request.
  await notifyBriskPaymentRequest(trader.id, paymentRequest, job);

  const screenPayload = await buildPaymentRequestScreenPayload(
    {
      ...job,
      paymentRequests: [
        ...(job.paymentRequests ?? []),
        paymentRequest as unknown as (typeof job.paymentRequests)[number],
      ],
    },
    {
      preferredCurrency: trader.user.preferredCurrency,
      country: trader.country,
    }
  );

  // If extra materials/charges created a remaining customer balance, notify the customer to pay.
  if (hasRemainingCustomerBalance) {
    pushUserNotification([job.customerId], {
      type: 'PAYMENT_REQUESTED',
      title: 'Additional Payment Requested',
      message: `Your trader requested payment of ${screenPayload.currencySymbol}${money(paymentRequest.totalAmount).toFixed(2)} for "${job.title}".`,
      data: {
        type: 'PAYMENT_REQUESTED',
        jobId: job.id,
        paymentRequestId: paymentRequest.id,
        invoiceId: paymentRequest.invoiceId ?? '',
      },
    });
  }

  return {
    ...screenPayload,
    paymentRequestId: paymentRequest.id,
    invoiceId: paymentRequest.invoiceId,
    invoiceUrl: `/traders/jobs/mine/${job.id}/invoice/download`,
    jobRef: job.jobRef,
    ...breakdown,
    totalAmount: screenPayload.totalAmount,
    rawTotalAmount: money(paymentRequest.totalAmount),
    netPayout: screenPayload.netPayout,
    rawNetPayout: screenPayload.rawNetPayout,
    alreadyPaid: paidSoFar,
    remainingBalance: money(paymentRequest.totalAmount),
    status: 'SENT',
    customerName,
    currency_symbol: screenPayload.currency_symbol,
    currency_code: screenPayload.currency_code,
    currencySymbol: screenPayload.currencySymbol,
    currencyCode: screenPayload.currencyCode,
    paymentSummaryList: screenPayload.paymentSummaryList,
  };
};

export const completeSiteVisit = async (userId: string, jobId: string) => {
  const trader = await getTraderContext(userId);
  const job = await assertMyJob(trader.id, jobId);
  const visit = job.siteVisitRequests[0];

  if (!visit) {
    throw new BadRequestError('No site visit request found for this job.');
  }
  if (visit.status === TraderSiteVisitStatus.COMPLETED) {
    throw new ConflictError('Site visit already completed.');
  }
  if (visit.status === TraderSiteVisitStatus.CANCELLED) {
    throw new BadRequestError('Site visit was cancelled.');
  }
  if (visit.status !== TraderSiteVisitStatus.CONFIRMED) {
    throw new BadRequestError(
      'Customer must confirm the site-visit schedule before you can complete it.'
    );
  }

  const now = new Date();
  const start = visit.arrivedAt ?? visit.createdAt;
  const durationMinutes = Math.max(1, Math.round((now.getTime() - start.getTime()) / 60000));

  const updated = await prisma.traderSiteVisitRequest.update({
    where: { id: visit.id },
    data: {
      status: TraderSiteVisitStatus.COMPLETED,
      completedAt: now,
      arrivedAt: visit.arrivedAt ?? now,
      durationMinutes,
    },
  });

  const fee = money(job.siteVisitFee);

  return {
    visitId: updated.id,
    status: updated.status,
    completedAt: updated.completedAt,
    durationMinutes: updated.durationMinutes,
    siteVisitFee: fee,
    isSiteVisitDone: true,
    canSubmitQuote: true,
    canUpdateQuote: true,
    /** Optional fee request; primary next step is quotation (Jobs Queue). */
    canRequestSiteVisitPayment: fee > 0,
    primaryAction: 'SUBMIT_QUOTE' as const,
    primaryActionLabel: 'Submit Quotation',
  };
};

export const requestSiteVisitPayment = async (userId: string, jobId: string) => {
  const trader = await getTraderContext(userId);
  const job = await assertMyJob(trader.id, jobId);
  const visit = job.siteVisitRequests[0];

  if (!visit || visit.status !== TraderSiteVisitStatus.COMPLETED) {
    throw new BadRequestError('Complete the site visit before requesting the fee.');
  }

  const existing = job.paymentRequests.find(
    (p) =>
      p.type === TraderPaymentRequestType.SITE_VISIT_FEE &&
      p.status !== TraderPaymentRequestStatus.CANCELLED
  );
  if (existing) {
    throw new ConflictError('Site visit payment already requested.');
  }

  const breakdown = await computePaymentBreakdownForJob(job, { siteVisitOnly: true });
  if (breakdown.siteVisitFee <= 0) {
    throw new BadRequestError('This job has no site visit fee.');
  }
  const currency = await resolveDiscoverCurrency({
    customerPreferredCurrency: job.customer.preferredCurrency,
    traderPreferredCurrency: trader.user.preferredCurrency,
    jobCountry: job.address?.country ?? job.customer.country,
    traderCountry: trader.user.country ?? trader.country,
  });

  const paymentRequest = await prisma.$transaction((tx) =>
    createPaymentRequest(tx, {
      jobId,
      traderId: trader.id,
      customerId: job.customerId,
      type: TraderPaymentRequestType.SITE_VISIT_FEE,
      status: TraderPaymentRequestStatus.SENT,
      serviceCharge: 0,
      materialsTotal: 0,
      siteVisitFee: breakdown.siteVisitFee,
      platformFee: 0,
      platformFeeVat: 0,
      twoThirdsRuleTriggered: false,
      vatRate: breakdown.vatRate,
      vatAmount: breakdown.vatAmount,
      totalAmount: breakdown.totalAmount,
      currencyCode: currency.currencyCode,
    })
  );

  await notifyPaymentRequested(trader.id, paymentRequest);

  return {
    paymentRequestId: paymentRequest.id,
    invoiceId: paymentRequest.invoiceId,
    type: TraderPaymentRequestType.SITE_VISIT_FEE,
    jobRef: job.jobRef,
    siteVisitFee: breakdown.siteVisitFee,
    vatAmount: breakdown.vatAmount,
    totalAmount: breakdown.totalAmount,
    status: 'SENT',
  };
};

const KM_PER_MILE = 1.609344;

/** Customer accepted this trader's quote; job still open until the trader taps View & Accept. */
const awaitingTraderConfirmationWhere = (traderId: string): Prisma.QuoteWhereInput => ({
  traderId,
  status: QuoteStatus.ACCEPTED,
  job: {
    AND: [
      {
        siteVisitRequests: {
          none: {
            traderId,
            status: {
              in: [
                TraderSiteVisitStatus.PENDING,
                TraderSiteVisitStatus.CONFIRMED,
                TraderSiteVisitStatus.RESCHEDULE_REQUIRED,
              ],
            },
          },
        },
      },
      traderConfirmationPendingJobWhere(traderId),
      // Do not surface View & Accept while the booking invoice is still unpaid.
      {
        booking: {
          traderId,
          OR: [
            { invoice: null },
            { invoice: { status: InvoiceStatus.PAID } },
            { invoice: { totalAmount: { lte: 0 } } },
          ],
        },
      },
    ],
  },
});

/**
 * After booking invoice is paid (or cleared), open the trader Accept Job sheet.
 * Idempotent when job already assigned or quote no longer awaiting confirmation.
 */
export const notifyTraderAcceptJobAfterPayment = async (jobId: string): Promise<void> => {
  const job = await prisma.job.findUnique({
    where: { id: jobId },
    select: {
      id: true,
      traderId: true,
      offerId: true,
      status: true,
      traderAcceptedAt: true,
      booking: {
        select: {
          traderId: true,
          arrivedAt: true,
          finishedAt: true,
          invoice: { select: { status: true, totalAmount: true } },
        },
      },
      quotes: {
        where: { status: QuoteStatus.ACCEPTED },
        select: {
          id: true,
          traderId: true,
          trader: { select: { userId: true } },
        },
        take: 1,
      },
    },
  });
  if (!job || traderHasConfirmedJob(job)) return;
  if (!isBookingUpfrontInvoiceCleared(job.booking?.invoice)) return;

  const quote = job.quotes[0];
  const traderUserId = quote?.trader?.userId;
  if (!quote || !traderUserId) return;

  const sheet = await getIncomingForQuote(traderUserId, quote.id);
  if (!sheet) return;

  emitJobAccept(traderUserId, { ...sheet, at: new Date().toISOString() });
};

const incomingQuoteInclude = {
  trader: { select: { businessName: true, user: { select: { fullName: true } } } },
  job: {
    select: {
      id: true,
      jobRef: true,
      title: true,
      description: true,
      city: true,
      postcode: true,
      latitude: true,
      longitude: true,
      siteVisitRequested: true,
      quoteType: true,
      customerId: true,
      createdAt: true,
      customer: {
        select: {
          fullName: true,
          profilePhotoUrl: true,
          mobileVerified: true,
          emailVerified: true,
          preferredCurrency: true,
          country: true,
        },
      },
      address: {
        select: { city: true, county: true, country: true, latitude: true, longitude: true },
      },
    },
  },
} satisfies Prisma.QuoteInclude;

type IncomingQuoteRow = Prisma.QuoteGetPayload<{ include: typeof incomingQuoteInclude }>;

/** Bottom-sheet payload — same shape for `job:accept` socket and GET /traders/jobs/incoming/latest. */
const buildIncomingSheet = async (
  trader: Awaited<ReturnType<typeof getTraderContext>>,
  quote: IncomingQuoteRow,
  originQuery?: OriginQuery
) => {
  const { job } = quote;
  // Prefer device lat/lng (same as Discover) so DISTANCE matches the Discover card.
  const origin = resolveOrigin(trader, originQuery?.lat, originQuery?.lng);
  void rememberTraderDeviceOrigin(trader.id, originQuery?.lat, originQuery?.lng);
  const coords = resolveJobCoords(
    {
      id: job.id,
      latitude: job.latitude ?? job.address?.latitude ?? null,
      longitude: job.longitude ?? job.address?.longitude ?? null,
    },
    origin
  );
  const distanceKm = Math.round(haversineKm(origin, coords) * 10) / 10;
  const currency = await resolveDiscoverCurrency({
    customerPreferredCurrency: job.customer.preferredCurrency,
    traderPreferredCurrency: trader.user.preferredCurrency,
    jobCountry: job.address?.country ?? job.customer.country,
    traderCountry: trader.user.country ?? trader.country,
  });
  const amount = money(quote.quotedAmount);

  return {
    id: job.id,
    jobId: job.id,
    quoteId: quote.id,
    jobRef: job.jobRef,
    title: job.title,
    description: job.description,
    distanceKm,
    distanceMiles: Math.round((distanceKm / KM_PER_MILE) * 10) / 10,
    /** Accepted quotation amount (CHARGES card). */
    charges: amount,
    quoteAmount: amount,
    currencyCode: currency.currencyCode,
    currencySymbol: currency.currencySymbol,
    customer: {
      fullName: job.customer.fullName,
      profileImage: job.customer.profilePhotoUrl,
      isVerifiedCustomer: Boolean(job.customer.mobileVerified || job.customer.emailVerified),
    },
    actions: { canAccept: true, canDecline: true },
    assignmentStatus: 'CUSTOMER_ACCEPTED' as const,
    isSiteVisit: job.siteVisitRequested || job.quoteType === JobQuoteType.ONSITE,
    areaName: job.city || job.address?.city || job.postcode || null,
    latitude: coords.lat,
    longitude: coords.lng,
    createdAt: job.createdAt,
    acceptedAt: quote.updatedAt,
  };
};

const directJobSelect = {
  id: true,
  jobRef: true,
  title: true,
  description: true,
  city: true,
  postcode: true,
  latitude: true,
  longitude: true,
  siteVisitRequested: true,
  quoteType: true,
  customerId: true,
  serviceCharge: true,
  siteVisitFee: true,
  maxBudget: true,
  createdAt: true,
  customer: {
    select: {
      fullName: true,
      profilePhotoUrl: true,
      mobileVerified: true,
      emailVerified: true,
      preferredCurrency: true,
      country: true,
    },
  },
  address: {
    select: { city: true, county: true, country: true, latitude: true, longitude: true },
  },
};

type DirectJobRow = Prisma.JobGetPayload<{ select: typeof directJobSelect }>;

const buildIncomingSheetFromDirectJob = async (
  trader: Awaited<ReturnType<typeof getTraderContext>>,
  job: DirectJobRow,
  originQuery?: OriginQuery
) => {
  const origin = resolveOrigin(trader, originQuery?.lat, originQuery?.lng);
  void rememberTraderDeviceOrigin(trader.id, originQuery?.lat, originQuery?.lng);
  const coords = resolveJobCoords(
    {
      id: job.id,
      latitude: job.latitude ?? job.address?.latitude ?? null,
      longitude: job.longitude ?? job.address?.longitude ?? null,
    },
    origin
  );
  const distanceKm = Math.round(haversineKm(origin, coords) * 10) / 10;
  const currency = await resolveDiscoverCurrency({
    customerPreferredCurrency: job.customer.preferredCurrency,
    traderPreferredCurrency: trader.user.preferredCurrency,
    jobCountry: job.address?.country ?? job.customer.country,
    traderCountry: trader.user.country ?? trader.country,
  });
  const amount = money(
    job.serviceCharge != null
      ? job.serviceCharge
      : job.siteVisitFee != null
      ? job.siteVisitFee
      : job.maxBudget != null
      ? job.maxBudget
      : 0
  );
  // Trader-priced jobs have no customer price yet. The trader quotes first.
  const readyToAccept = amount > 0;

  return {
    id: job.id,
    jobId: job.id,
    quoteId: job.id,
    jobRef: job.jobRef,
    title: job.title,
    description: job.description,
    distanceKm,
    distanceMiles: Math.round((distanceKm / KM_PER_MILE) * 10) / 10,
    charges: amount,
    quoteAmount: amount,
    currencyCode: currency.currencyCode,
    currencySymbol: currency.currencySymbol,
    customer: {
      fullName: job.customer.fullName,
      profileImage: job.customer.profilePhotoUrl,
      isVerifiedCustomer: Boolean(job.customer.mobileVerified || job.customer.emailVerified),
    },
    actions: { canAccept: readyToAccept, canDecline: true, canSubmitQuote: !readyToAccept },
    primaryAction: readyToAccept ? 'CONFIRM_JOB' : 'SUBMIT_QUOTE',
    assignmentStatus: 'CUSTOMER_ACCEPTED' as const,
    isSiteVisit: job.siteVisitRequested || job.quoteType === JobQuoteType.ONSITE,
    areaName: job.city || job.address?.city || job.postcode || null,
    latitude: coords.lat,
    longitude: coords.lng,
    createdAt: job.createdAt,
    acceptedAt: job.createdAt,
  };
};

export const getIncomingForQuote = async (
  traderUserId: string,
  quoteId: string,
  originQuery?: OriginQuery
) => {
  const trader = await getTraderContext(traderUserId);
  const quote = await prisma.quote.findFirst({
    where: { id: quoteId, ...awaitingTraderConfirmationWhere(trader.id) },
    include: incomingQuoteInclude,
  });
  return quote ? buildIncomingSheet(trader, quote, originQuery) : null;
};

/** QUOTE_ACCEPTED notification tap — same sheet for that job (`id` = jobId or quoteId). */
export const getIncomingForJob = async (
  userId: string,
  id: string,
  originQuery?: OriginQuery
) => {
  const trader = await getTraderContext(userId);
  const quote = await prisma.quote.findFirst({
    where: { ...awaitingTraderConfirmationWhere(trader.id), OR: [{ jobId: id }, { id }] },
    include: incomingQuoteInclude,
  });
  if (quote) {
    return buildIncomingSheet(trader, quote, originQuery);
  }

  const directJob = await prisma.job.findFirst({
    where: {
      id,
      traderId: trader.id,
      status: JobStatus.PUBLISHED,
    },
    select: directJobSelect,
  });
  if (directJob) {
    return buildIncomingSheetFromDirectJob(trader, directJob, originQuery);
  }

  return null;
};

/** All customer-accepted quotations awaiting this trader where no other trader is assigned. */
export const getIncomingLatest = async (userId: string, originQuery?: OriginQuery) => {
  const trader = await getTraderContext(userId);

  // 1. All quotes where customer accepted this trader's quote and job is not assigned to anyone else
  const quotes = await prisma.quote.findMany({
    where: awaitingTraderConfirmationWhere(trader.id),
    orderBy: { updatedAt: 'desc' },
    include: incomingQuoteInclude,
  });

  // 2. All direct jobs published to this trader where no other trader is assigned or booked
  const directJobs = await prisma.job.findMany({
    where: {
      traderId: trader.id,
      status: { in: OPEN_FOR_QUOTES },
      OR: [{ booking: null }, { booking: { traderId: trader.id } }],
    },
    orderBy: { createdAt: 'desc' },
    select: directJobSelect,
  });

  const quoteSheets = await Promise.all(
    quotes.map((q) => buildIncomingSheet(trader, q, originQuery))
  );

  const directJobSheets = await Promise.all(
    directJobs.map((j) => buildIncomingSheetFromDirectJob(trader, j, originQuery))
  );

  // Combine and deduplicate by jobId
  const seenJobIds = new Set<string>();
  const allEligibleJobs: Array<NonNullable<typeof quoteSheets[0]>> = [];

  for (const sheet of [...quoteSheets, ...directJobSheets]) {
    if (sheet && !seenJobIds.has(sheet.jobId)) {
      seenJobIds.add(sheet.jobId);
      allEligibleJobs.push(sheet);
    }
  }

  return allEligibleJobs;
};

/** View & Accept → job assigned to this trader and moves to My Jobs ACTIVE. */
export const acceptIncomingJob = async (userId: string, jobId: string) => {
  const trader = await getTraderContext(userId);
  const acceptedQuote = await prisma.quote.count({
    where: { jobId, traderId: trader.id, status: QuoteStatus.ACCEPTED },
  });
  if (!acceptedQuote) {
    const directJob = await prisma.job.findFirst({
      where: { id: jobId, traderId: trader.id, status: JobStatus.PUBLISHED },
      select: { serviceCharge: true, maxBudget: true, siteVisitFee: true },
    });
    const directAmount = money(
      directJob?.serviceCharge ?? directJob?.maxBudget ?? directJob?.siteVisitFee ?? 0
    );
    if (directJob && directAmount <= 0) {
      throw new BadRequestError('Submit a quotation before accepting this job.');
    }
  }
  await assignAcceptedQuote(trader.id, jobId);
  return getMyJobDetail(userId, jobId);
};

/** Decline → quote rejected; job stays open so the customer can accept another quotation. */
export const declineIncomingJob = async (userId: string, jobId: string) => {
  const trader = await getTraderContext(userId);
  const quote = await prisma.quote.findFirst({
    where: { jobId, ...awaitingTraderConfirmationWhere(trader.id) },
    include: incomingQuoteInclude,
  });
  if (!quote) {
    const directJob = await prisma.job.findFirst({
      where: { id: jobId, traderId: trader.id, status: JobStatus.PUBLISHED },
    });
    if (directJob) {
      await prisma.job.update({
        where: { id: directJob.id },
        data: { status: JobStatus.CANCELLED },
      });
      emitJobDeclined({
        jobId: directJob.id,
        quoteId: directJob.id,
        customerId: directJob.customerId,
        traderId: trader.id,
        traderName: trader.businessName || trader.user.fullName,
        amount: money(
          directJob.serviceCharge ?? directJob.siteVisitFee ?? directJob.maxBudget ?? 0
        ),
        currencyCode: 'EUR',
        at: new Date().toISOString(),
      });
      return { jobId: directJob.id, quoteId: directJob.id, declined: true };
    }
    throw new NotFoundError('This job is no longer waiting for your confirmation.', {
      code: 'NO_ACCEPTED_QUOTE',
    });
  }

  const declined = await prisma.quote.updateMany({
    where: { id: quote.id, status: QuoteStatus.ACCEPTED },
    data: { status: QuoteStatus.REJECTED },
  });
  if (declined.count > 0) {
    emitJobDeclined({
      jobId,
      quoteId: quote.id,
      customerId: quote.job.customerId,
      traderId: trader.id,
      traderName: quote.trader.businessName || quote.trader.user.fullName,
      amount: money(quote.quotedAmount),
      currencyCode: quote.currencyCode,
      at: new Date().toISOString(),
    });
  }
  return { jobId, quoteId: quote.id, declined: true };
};

/**
 * Download job invoice as PDF (completed / payment screens).
 */
export const downloadJobInvoicePdf = async (userId: string, jobId: string) => {
  const trader = await getTraderContext(userId);
  return buildJobInvoicePdf(await assertMyJob(trader.id, jobId), { forTrader: true });
};

/** Customer copy of the same invoice PDF (My Jobs `downloadUrl`). */
export const downloadCustomerJobInvoicePdf = async (customerId: string, jobId: string) => {
  const owned = await prisma.job.findFirst({
    where: { id: jobId, customerId },
    select: { traderId: true, booking: { select: { traderId: true } } },
  });
  if (!owned) throw new NotFoundError('Job not found.');
  const traderId = owned.traderId ?? owned.booking?.traderId;
  if (!traderId) throw new BadRequestError('Invoice is available after the job is finished.');
  return buildJobInvoicePdf(await assertMyJob(traderId, jobId), { forTrader: false });
};

const buildJobInvoicePdf = async (
  job: Awaited<ReturnType<typeof assertMyJob>>,
  options: { forTrader?: boolean } = {}
) => {
  if (!job.booking?.finishedAt && job.status !== JobStatus.COMPLETED && job.status !== JobStatus.PAYMENT_PENDING) {
    throw new BadRequestError('Invoice is available after the job is finished.');
  }

  const summary = await buildSubmitPaymentSummary(job);
  const invoice = job.booking?.invoice;
  const paymentStatus = await resolvePaymentStatusLabel(job);
  const invoiceNumber =
    invoice?.invoiceNumber ||
    `INV-${(job.jobRef || job.id.slice(0, 8)).replace(/^#/, '')}`;

  const promoDiscount = invoice ? money(invoice.promoDiscount) : 0;
  const customerVat = round2(summary.vatAmount + summary.platformFeeVat);

  const lines = options.forTrader
    ? [
        { label: 'Base rate', amount: summary.baseRate },
        { label: 'Materials', amount: summary.materialCost },
        { label: 'Offer applied', amount: summary.offerApplied },
        ...(summary.siteVisitFee > 0
          ? [{ label: 'Site visit fee', amount: summary.siteVisitFee }]
          : []),
        { label: `VAT (${summary.vatRate}%)`, amount: summary.vatAmount },
      ]
    : [
        { label: 'Base rate', amount: summary.baseRate },
        { label: 'Materials', amount: summary.materialCost },
        ...(summary.siteVisitFee > 0
          ? [{ label: 'Site visit fee', amount: summary.siteVisitFee }]
          : []),
        ...(summary.offerApplied !== 0
          ? [{ label: 'Offer applied', amount: summary.offerApplied }]
          : []),
        ...(promoDiscount > 0
          ? [{ label: 'Discount', amount: -promoDiscount }]
          : []),
        { label: 'Platform fee', amount: summary.platformFee },
        { label: 'VAT', amount: customerVat },
      ];

  const { buildInvoicePdfBuffer } = await import('../../../utils/invoice-pdf');
  const buffer = await buildInvoicePdfBuffer({
    invoiceNumber,
    jobRef: job.jobRef,
    title: job.title,
    completedAt: job.booking?.finishedAt ?? null,
    customerName: job.customer.fullName,
    address: formatFullAddress(job),
    currencyCode: invoice?.currencyCode || 'EUR',
    lines,
    totalAmount: options.forTrader ? summary.netPayout : summary.totalAmount,
    paymentStatus,
  });

  const filename = `${invoiceNumber}.pdf`.replace(/[^\w.-]+/g, '_');
  return { buffer, filename, invoiceNumber };
};
