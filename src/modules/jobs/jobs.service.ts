import {
  DiscountType,
  JobQuoteType,
  JobStatus,
  JobPhotoKind,
  OfferClaimStatus,
  OfferStatus,
  OfferType,
  Prisma,
  QuoteStatus,
  BookingStatus,
  InvoiceStatus,
  TraderPaymentRequestStatus,
  TraderPaymentRequestType,
  TraderSiteVisitStatus,
  VerificationStatus,
} from '@prisma/client';
import { randomBytes } from 'crypto';
import { prisma } from '../../config/database';
import { BadRequestError, ConflictError, NotFoundError } from '../../utils/errors';
import {
  assertScheduleNotInPast,
  toCalendarDateKey,
  toCalendarDateTime,
  formatScheduleDisplay,
} from '../../utils/calendar-date';
import { MAX_SITE_VISIT_APPLICANTS } from '../site-visits/site-visit-limits';
import { SITE_VISIT_SLOT_DEFS } from '../traders/jobs/trader-jobs.service';
import {
  buildJobFormConfig,
  buildNextJobPrefill,
  buildOfferAppliedBanner,
  resolveIncomingDurationLabel,
  resolveStoredDurationLabel,
  resolveQuoteTypeForCreate,
  customerEntersJobPrice,
  resolveSiteVisitFee,
  resolveSiteVisitIntent,
  resolveTimeSlotConfig,
  str,
} from './jobs.form-config';
import { resolveCategoryIconUrl, resolveSubcategoryIconUrl } from '../categories/categories.serializers';
import { publicTraderRating } from '../../utils/trader-rating';
import { jobAddressMatchesSaved, jobServiceAddress } from '../../utils/job-service-address';
import { getPlatformSetting } from '../settings/platform-settings.service';
import {
  assertJobLocationInsideTraderOfferRadius,
  isCustomerInsideTraderRadius,
  resolveCustomerOfferOrigin,
} from '../offers/offer-location';
import { resolvePricingRuleForJob } from '../admin/admin-pricing/pricing-resolver.service';
import type {
  CreateJobInput,
  PublishAddressObject,
  PublishJobInput,
  SetJobLocationInput,
  UpdateJobInput,
} from './jobs.validation';
import type { JobFormEntryPoint } from './jobs.form-config';
import {
  generateInvoiceNumber,
  isAwaitingUpfrontPayment,
  isSiteVisitFeeSettled,
  resolveDisplayedTraderVatPercent,
  resolveIsTraderVatRegistered,
} from './job-payment-state';
import { resolveJobPaymentDetails } from './job-payment-details';
import {
  assertRequiredQaFormAnswers,
  buildQaFormAnswerList,
  normalizeQaFormAnswers,
} from './jobs.qa-form';
import {
  getCurrencyMeta,
  asBriskCurrency,
  currencyCodeFromCountry,
  convertAmount,
  convertAmountSync,
  resolveUserCurrency,
} from '../../services/currency.service';
import { createAdminNotifications } from '../admin/admin-notifications/admin-notifications.service';
import {
  emitJobAcceptCancelled,
  emitJobCreated,
  emitJobPublished,
  emitJobStatusChanged,
  emitJobUpdated,
  emitSiteVisitUpdate,
} from '../../sockets/realtime';

export const money = (value: Prisma.Decimal | number | null | undefined): number =>
  value == null ? 0 : Number(value);

export const round2 = (n: number) => Math.round(n * 100) / 100;

/** Same badge labels as trader My Jobs — keep customer & trader UIs aligned. */
export const customerStatusBadgeFor = (
  status: JobStatus,
  bookingStatus?: string | null,
  finishedAt?: Date | null,
  opts?: { paymentRequested?: boolean; hasPendingPartial?: boolean }
): string => {
  if (status === JobStatus.CANCELLED || bookingStatus === BookingStatus.CANCELLED) {
    return 'Cancelled';
  }
  if (opts?.hasPendingPartial) {
    return 'Partial Payment';
  }
  if (isAwaitingUpfrontPayment({ status, booking: { finishedAt } })) return 'Payment Pending';
  // Work finished — in the new Brisk-pays-trader flow, job moves to COMPLETED when trader
  // submits payment request. Customer should never see "Payment Pending" for post-work payment.
  if (status === JobStatus.PAYMENT_PENDING && finishedAt) {
    return 'Work Completed';
  }
  if (status === JobStatus.PAYMENT_PENDING) return 'Payment Pending';
  if (status === JobStatus.COMPLETED) return 'Completed';
  if (
    status === JobStatus.ACCEPTED ||
    status === JobStatus.SCHEDULED ||
    status === JobStatus.IN_PROGRESS
  ) {
    return 'Active';
  }
  if (status === JobStatus.DRAFT) return 'Draft';
  return 'Open';
};

/** Final/full payment request sent (or paid) — drives Payment Pending vs Work Completed badge. */
export const customerHasFinalPaymentRequest = (job: {
  paymentRequests: { type: string; status: string }[];
}) =>
  job.paymentRequests.some(
    (p) => p.type === 'FULL_JOB' && (p.status === 'SENT' || p.status === 'PAID')
  );

/** Resolves whether a job is a Site Visit or Direct job, along with display labels. */
export const resolveJobType = (job: {
  quoteType?: JobQuoteType | string | null;
  siteVisitRequested?: boolean | null;
  siteVisitFee?: Prisma.Decimal | number | null;
  siteVisitRequests?: unknown[];
}) => {
  const isSiteVisit = Boolean(
    job.quoteType === JobQuoteType.ONSITE ||
    job.siteVisitRequested === true ||
    (job.siteVisitFee != null && Number(job.siteVisitFee) > 0) ||
    (Array.isArray(job.siteVisitRequests) && job.siteVisitRequests.length > 0)
  );

  return {
    isSiteVisit,
    jobType: isSiteVisit ? ('SITE_VISIT' as const) : ('DIRECT' as const),
    jobTypeLabel: isSiteVisit ? 'Site Visit' : 'Direct',
  };
};

export const generateJobRef = () => `JOB-${randomBytes(2).toString('hex').toUpperCase()}`;
export const generateBookingRef = () => `BKG-${randomBytes(2).toString('hex').toUpperCase()}`;

export const formatAddressLine = (address: {
  houseNumber?: string | null;
  addressLine1: string;
  addressLine2?: string | null;
}) =>
  [address.houseNumber, address.addressLine1, address.addressLine2]
    .filter(Boolean)
    .join(' ')
    .trim();

export const computeTraderOfferDiscount = (
  serviceCharge: number,
  discountType: DiscountType | null | undefined,
  discountValue: number
): number => {
  if (!discountType) return 0;
  let discount = 0;
  switch (discountType) {
    case DiscountType.FLAT:
      discount = discountValue;
      break;
    case DiscountType.PERCENTAGE:
      discount = (serviceCharge * discountValue) / 100;
      break;
    case DiscountType.FREE_SERVICE:
      // Free visit / free service — covers the full service charge
      discount = serviceCharge;
      break;
    default:
      discount = 0;
  }
  return round2(Math.min(Math.max(discount, 0), serviceCharge));
};

export const computeInvoiceBreakdown = (input: {
  serviceCharge: number;
  traderOfferDiscount: number;
  promoDiscount?: number;
  materialsTotal?: number;
  siteVisitFee?: number;
  isTraderVatRegistered?: boolean;
  currencyCode?: string;
  /** Site visit fee invoices: no platform fee markup (Figma Pay Fee = flat fee). */
  purpose?: 'SERVICE' | 'SITE_VISIT_FEE';
  /** Optional custom pricing rule (overrides default 10% / global fee and/or job VAT rate). */
  pricingRule?: {
    type?: 'PERCENTAGE' | 'FIXED';
    percentage?: number;
    fixedEur?: number;
    fixedGbp?: number;
    customVatRate?: number | null;
  } | null;
}) => {
  const serviceCharge = round2(input.serviceCharge);
  const traderOfferDiscount = round2(Math.min(input.traderOfferDiscount, serviceCharge));
  const promoDiscount = round2(input.promoDiscount ?? 0);
  const materialsTotal = round2(input.materialsTotal ?? 0);
  const siteVisitFee = round2(input.siteVisitFee ?? 0);
  const isSiteVisit =
    input.purpose === 'SITE_VISIT_FEE' ||
    (serviceCharge === 0 && materialsTotal === 0 && siteVisitFee > 0);

  // Base Labour after trader discount (discounts only apply to Base Amount per Snehal's doc)
  const discountedBase = isSiteVisit ? 0 : Math.max(serviceCharge - traderOfferDiscount, 0);
  const siteVisitPart = isSiteVisit ? (serviceCharge > 0 ? serviceCharge : siteVisitFee) : siteVisitFee;
  const jobSupplyNet = round2(discountedBase + materialsTotal);
  const traderNet = round2(jobSupplyNet + siteVisitPart);

  const hasCustomJobVat = !isSiteVisit && input.pricingRule?.customVatRate != null;

  // Two-Thirds Rule (Irish Revenue): If materials (excl. VAT) exceed two-thirds of total trader price
  // (Skipped when category/subcategory has an explicit VAT override such as 0% Solar Installation)
  const twoThirdsRuleTriggered =
    !hasCustomJobVat && traderNet > 0 && materialsTotal / traderNet > 2 / 3;

  const currencyCode = (input.currencyCode ?? 'EUR').toUpperCase();
  const isGbp = currencyCode === 'GBP';

  // Dynamic VAT Tax rates from Admin Settings (or currency/country-wise)
  const isVatReg = resolveIsTraderVatRegistered(input.isTraderVatRegistered);
  const traderStandardVatRate =
    (isGbp
      ? (getPlatformSetting('pricing.vat.uk_standard_rate') as number)
      : (getPlatformSetting('pricing.vat.trader_standard_rate') as number)) / 100;
  const traderTwoThirdsVatRate =
    (isGbp
      ? (getPlatformSetting('pricing.vat.uk_standard_rate') as number)
      : (getPlatformSetting('pricing.vat.trader_two_thirds_rate') as number)) / 100;

  const traderVatRate = !isVatReg
    ? 0
    : isSiteVisit
      ? traderTwoThirdsVatRate
      : hasCustomJobVat
        ? input.pricingRule!.customVatRate! / 100
        : twoThirdsRuleTriggered
          ? traderTwoThirdsVatRate
          : traderStandardVatRate;

  // Note: For 0%-rated jobs (e.g. Solar Installation), the job supply is 0% VAT,
  // while any Site Visit Fee still carries standard 13.5% (or UK 20%) VAT obligations.
  const traderVatAmount = !isVatReg
    ? 0
    : hasCustomJobVat
      ? round2(jobSupplyNet * traderVatRate + siteVisitPart * traderStandardVatRate)
      : round2(traderNet * traderVatRate);

  // Platform Fee: from custom pricing rule (if provided) or Admin Settings (supports PERCENTAGE or FIXED, EUR or GBP)
  const feeType =
    input.pricingRule?.type ||
    (getPlatformSetting('pricing.platform_fee.type') as string) ||
    'PERCENTAGE';
  const feePercentage =
    input.pricingRule?.percentage ??
    (Number(getPlatformSetting('pricing.platform_fee.percentage')) || 10);
  const feeFixedEur =
    input.pricingRule?.fixedEur ??
    (Number(getPlatformSetting('pricing.platform_fee.fixed_eur')) || 10);
  const feeFixedGbp =
    input.pricingRule?.fixedGbp ??
    (Number(getPlatformSetting('pricing.platform_fee.fixed_gbp')) || 8.5);

  const platformFeeGrossPart = isSiteVisit
    ? 0
    : feeType === 'FIXED'
      ? isGbp
        ? feeFixedGbp
        : feeFixedEur
      : round2(discountedBase * (feePercentage / 100));

  const platformFeeVatRate =
    (isGbp
      ? (getPlatformSetting('pricing.vat.uk_standard_rate') as number)
      : (getPlatformSetting('pricing.vat.platform_fee_rate') as number)) / 100;

  const platformFee = round2(platformFeeGrossPart);
  const platformFeeVat = isSiteVisit ? 0 : round2(platformFee * platformFeeVatRate);
  const platformFeeGross = round2(platformFee + platformFeeVat);

  const tax = round2(traderVatAmount + platformFeeVat);
  const totalAmount = round2(
    Math.max(0, traderNet + traderVatAmount + platformFeeGross - promoDiscount)
  );

  return {
    serviceCharge: isSiteVisit ? 0 : serviceCharge,
    traderOfferDiscount,
    promoDiscount,
    materialsTotal,
    siteVisitFee: siteVisitPart,
    traderNet,
    platformFee,
    platformFeeType: feeType,
    platformFeePercentage: feeType === 'PERCENTAGE' ? feePercentage : null,
    platformFeeVat,
    platformFeeVatRate,
    twoThirdsRuleTriggered,
    traderVatRate,
    traderVatAmount,
    tax,
    totalAmount,
    currencyCode: input.currencyCode ?? 'EUR',
    purpose: input.purpose ?? 'SERVICE',
  };
};

type CustomPricingMetaSource = {
  customPricingEnabled?: boolean | null;
  customPricingType?: string | null;
  customPricingPercentage?: Prisma.Decimal | number | null;
  customPricingFixedEur?: Prisma.Decimal | number | null;
  customPricingFixedGbp?: Prisma.Decimal | number | null;
} | null;

export const resolvePlatformFeeDisplayMeta = (job: {
  category?: CustomPricingMetaSource;
  subcategory?: CustomPricingMetaSource;
}): { platformFeeType: 'FIXED' | 'PERCENTAGE'; platformFeePercentage: number | null } => {
  const source = job.subcategory?.customPricingEnabled
    ? job.subcategory
    : job.category?.customPricingEnabled
      ? job.category
      : null;

  if (source) {
    const type = source.customPricingType === 'FIXED' ? 'FIXED' : 'PERCENTAGE';
    const pct =
      type === 'PERCENTAGE' && source.customPricingPercentage != null
        ? Number(source.customPricingPercentage)
        : null;
    return { platformFeeType: type, platformFeePercentage: pct };
  }

  const globalType =
    (getPlatformSetting('pricing.platform_fee.type') as string) === 'FIXED'
      ? 'FIXED'
      : 'PERCENTAGE';
  const globalPct =
    globalType === 'PERCENTAGE'
      ? Number(getPlatformSetting('pricing.platform_fee.percentage') ?? 10)
      : null;
  return { platformFeeType: globalType, platformFeePercentage: globalPct };
};

export const formatPlatformFeeLabel = (input: {
  platformFee: number;
  platformFeeType?: string | null;
  platformFeePercentage?: number | null;
  currencySymbol?: string;
}): string => {
  const sym = input.currencySymbol ?? '€';
  if (input.platformFeeType === 'FIXED') {
    const amt = Number.isInteger(input.platformFee)
      ? String(input.platformFee)
      : input.platformFee.toFixed(2);
    return `Platform Service Fee (Flat ${sym}${amt})`;
  }
  if (input.platformFeePercentage != null && Number.isFinite(input.platformFeePercentage)) {
    const pct = Number.isInteger(input.platformFeePercentage)
      ? String(input.platformFeePercentage)
      : String(Number(input.platformFeePercentage.toFixed(2)));
    return `Platform Service Fee (${pct}%)`;
  }
  return 'Platform Service Fee';
};

/** Customer-facing Payment Summary rows matching the BRISK Disclosed Agent table format. */
export const buildCustomerPaymentSummaryList = (input: {
  serviceFee: number;
  serviceLabel?: 'Service Fee' | 'Site Visit Fee';
  traderDiscount?: number;
  materialsTotal?: number;
  materials?: Array<{ name: string; description: string; price: string }>;
  siteVisitFee?: number;
  promoDiscount?: number;
  discount?: number;
  platformFee: number;
  platformFeeType?: string | null;
  platformFeePercentage?: number | null;
  currencySymbol?: string;
  traderVatAmount?: number;
  traderVatPercent?: number | null;
  platformFeeVat?: number;
  platformFeeVatPercent?: number | null;
  totalVat: number;
  formatCur: (amt: number) => string;
}): Array<{
  label: string;
  amount: string;
  isSubTotal: boolean;
  type?: string;
  materials?: Array<{ name: string; description: string; price: string }>;
}> => {
  const {
    serviceFee,
    serviceLabel = 'Service Fee',
    traderDiscount = 0,
    materialsTotal = 0,
    materials = [],
    siteVisitFee = 0,
    promoDiscount = 0,
    discount = 0,
    platformFee,
    platformFeeType,
    platformFeePercentage,
    currencySymbol = '€',
    traderVatAmount = 0,
    traderVatPercent,
    platformFeeVat = 0,
    platformFeeVatPercent,
    totalVat,
    formatCur,
  } = input;

  const pct = (v?: number | null) =>
    v != null && Number.isFinite(v) ? `${Number.isInteger(v) ? v : Number(v.toFixed(2))}%` : null;

  const isOnlySiteVisit = serviceFee === 0 && materialsTotal === 0 && siteVisitFee > 0;
  const serviceVatPct = isOnlySiteVisit ? pct(23) : pct(traderVatPercent);
  const feeVatPct = pct(platformFeeVatPercent);
  const effectiveTraderDiscount = traderDiscount > 0 ? traderDiscount : promoDiscount > 0 ? 0 : discount;
  const effectivePromoDiscount = promoDiscount;
  const round2Val = (n: number) => Math.round(n * 100) / 100;

  const rows: Array<{
    label: string;
    amount: string;
    isSubTotal: boolean;
    type?: string;
    materials?: Array<{ name: string; description: string; price: string }>;
  }> = [];
  if (serviceFee > 0) {
    rows.push({
      label: serviceLabel === 'Site Visit Fee' ? 'Site Visit Fee' : 'Base Service Amount',
      amount: formatCur(serviceFee),
      isSubTotal: false,
    });
  }
  if (effectiveTraderDiscount > 0) {
    rows.push({ label: 'Trader Discount', amount: formatCur(-effectiveTraderDiscount), isSubTotal: false });
  }
  if (materialsTotal > 0) {
    rows.push({
      label: 'Materials & Consumables',
      amount: formatCur(materialsTotal),
      isSubTotal: false,
      type: 'MATERIALS',
      materials,
    });
  }
  if (siteVisitFee > 0) {
    rows.push({ label: 'Site Visit Fee', amount: formatCur(siteVisitFee), isSubTotal: false });
  }

  const effectiveTraderVat = isOnlySiteVisit
    ? round2Val(siteVisitFee * 0.23)
    : traderVatAmount > 0
      ? traderVatAmount
      : platformFeeVat === 0
        ? totalVat
        : 0;
  if (effectiveTraderVat > 0) {
    rows.push({
      label: serviceVatPct ? `Trader VAT (${serviceVatPct})` : 'Trader VAT',
      amount: formatCur(effectiveTraderVat),
      isSubTotal: false,
    });
  }

  const traderSubtotal = round2Val(
    Math.max(0, serviceFee - effectiveTraderDiscount) +
    materialsTotal +
    siteVisitFee +
    effectiveTraderVat
  );
  if (traderSubtotal > 0 && (platformFee > 0 || serviceLabel !== 'Site Visit Fee')) {
    rows.push({ label: 'Trader Subtotal', amount: formatCur(traderSubtotal), isSubTotal: true });
  }

  if (platformFee > 0) {
    rows.push({
      label: formatPlatformFeeLabel({
        platformFee,
        platformFeeType,
        platformFeePercentage,
        currencySymbol,
      }),
      amount: formatCur(platformFee),
      isSubTotal: false,
    });
  }
  if (platformFeeVat > 0) {
    rows.push({
      label: feeVatPct ? `VAT on Platform Fee (${feeVatPct})` : 'VAT on Platform Fee',
      amount: formatCur(platformFeeVat),
      isSubTotal: false,
    });
  }
  if (effectivePromoDiscount > 0) {
    rows.push({
      label: 'Promo / Voucher Discount',
      amount: formatCur(-effectivePromoDiscount),
      isSubTotal: false,
    });
  }

  return rows;
};

const jobInclude = {
  photos: { orderBy: { createdAt: 'asc' as const } },
  offer: {
    select: {
      id: true,
      offerCode: true,
      title: true,
      discountType: true,
      discountValue: true,
      discountLabel: true,
      currencyCode: true,
      offerType: true,
      traderId: true,
      bannerImageUrl: true,
    },
  },
  address: true,
  category: {
    select: {
      id: true,
      name: true,
      customPricingEnabled: true,
      customPricingType: true,
      customPricingPercentage: true,
      customPricingFixedEur: true,
      customPricingFixedGbp: true,
    },
  },
  subcategory: {
    select: {
      id: true,
      name: true,
      siteVisitEnabled: true,
      siteVisitFee: true,
      priceEnabled: true,
      priceEnteredBy: true,
      qaFormSchema: true,
      customPricingEnabled: true,
      customPricingType: true,
      customPricingPercentage: true,
      customPricingFixedEur: true,
      customPricingFixedGbp: true,
    },
  },
  trader: {
    select: {
      id: true,
      businessName: true,
      traderType: true,
      avgRating: true,
      topRated: true,
      verificationStatus: true,
      isVatRegistered: true,
      vatNumber: true,
      profilePhotoUrl: true,
      yearsExperience: true,
      city: true,
      country: true,
      user: { select: { fullName: true, profilePhotoUrl: true } },
      _count: { select: { ratingsReceived: true } },
    },
  },
  booking: {
    select: {
      id: true,
      bookingRef: true,
      status: true,
      scheduledDate: true,
      arrivedAt: true,
      finishedAt: true,
      customerConfirmedAt: true,
      invoice: {
        select: {
          id: true,
          invoiceNumber: true,
          status: true,
          totalAmount: true,
          serviceCharge: true,
          siteVisitFee: true,
          traderOfferDiscount: true,
          promoDiscount: true,
          platformFee: true,
          platformFeeVat: true,
          traderVatRate: true,
          traderVatAmount: true,
          tax: true,
          currencyCode: true,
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
      ratingReview: {
        select: {
          stars: true,
          tags: true,
          review: true,
          createdAt: true,
        },
      },
    },
  },
  claim: { select: { id: true, status: true, claimedAt: true } },
  materials: {
    orderBy: { createdAt: 'asc' as const },
    select: {
      id: true,
      name: true,
      detail: true,
      price: true,
      createdAt: true,
    },
  },
  siteVisitRequests: {
    where: { status: { not: TraderSiteVisitStatus.CANCELLED } },
    orderBy: { updatedAt: 'desc' as const },
    select: {
      id: true,
      traderId: true,
      status: true,
      visitDate: true,
      timeSlot: true,
      updatedAt: true,
      slots: {
        orderBy: { sortOrder: 'asc' as const },
        select: {
          id: true,
          visitDate: true,
          timeSlot: true,
          startTime: true,
          endTime: true,
          sortOrder: true,
          isSelected: true,
        },
      },
      trader: {
        select: {
          id: true,
          businessName: true,
          profilePhotoUrl: true,
          avgRating: true,
          topRated: true,
          verificationStatus: true,
          user: { select: { fullName: true, profilePhotoUrl: true } },
          _count: { select: { ratingsReceived: true } },
        },
      },
    },
  },
  quotes: {
    where: { status: { in: [QuoteStatus.ACCEPTED, QuoteStatus.PENDING] } },
    orderBy: [{ status: 'asc' as const }, { updatedAt: 'desc' as const }],
    take: 10,
    select: {
      id: true,
      quotedAmount: true,
      currencyCode: true,
      status: true,
      notes: true,
      createdAt: true,
      paymentType: true,
      milestones: {
        orderBy: { sortOrder: 'asc' as const },
        select: { amount: true, status: true, isPaid: true, sortOrder: true },
      },
      trader: {
        select: {
          id: true,
          businessName: true,
          profilePhotoUrl: true,
          avgRating: true,
          user: { select: { fullName: true, profilePhotoUrl: true } },
          _count: { select: { ratingsReceived: true } },
        },
      },
    },
  },
  _count: {
    select: { quotes: true },
  },
} satisfies Prisma.JobInclude;

const formatSiteVisitDateKey = (d: Date): string => toCalendarDateKey(d);

const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "08:00" → "08:00 AM" */
export const formatSlotClock = (hhmm: string): string => {
  const [hStr, mStr = '00'] = hhmm.split(':');
  let h = Number(hStr);
  if (!Number.isFinite(h)) return hhmm;
  const ampm = h >= 12 ? 'PM' : 'AM';
  const h12 = h % 12 || 12;
  return `${String(h12).padStart(2, '0')}:${mStr.padStart(2, '0')} ${ampm}`;
};

/** Mobile slot label — e.g. "Jul 25, 08:00AM - 11:00AM". */
const formatSiteVisitSlotLabel = (visitDate: Date, startTime: string, endTime: string): string => {
  const mon = MONTH_SHORT[visitDate.getUTCMonth()] ?? '';
  const day = visitDate.getUTCDate();
  return `${mon} ${day}, ${formatSlotClock(startTime)} - ${formatSlotClock(endTime)}`;
};

type SiteVisitRequestRow = Prisma.JobGetPayload<{
  include: typeof jobInclude;
}>['siteVisitRequests'][number];

/**
 * Customer `isSelected` = customer locked this slot (confirm), not trader’s primary proposal.
 * PENDING / RESCHEDULE_REQUIRED → all false so the app can let the customer pick.
 * (Trader upsert still stores first slot as DB isSelected for their own UI.)
 */
export const customerSlotIsSelected = (
  status: TraderSiteVisitStatus | string,
  dbSelected: boolean
): boolean =>
  (status === TraderSiteVisitStatus.CONFIRMED ||
    status === TraderSiteVisitStatus.COMPLETED) &&
  dbSelected;

const buildSiteVisitSlotRows = (v: SiteVisitRequestRow) => {
  if (v.slots && v.slots.length > 0) {
    return v.slots.map((s) => {
      const def = SITE_VISIT_SLOT_DEFS[s.timeSlot];
      const startTime = s.startTime || def.startTime;
      const endTime = s.endTime || def.endTime;
      return {
        id: s.id,
        visitDate: s.visitDate,
        timeSlot: s.timeSlot,
        startTime,
        endTime,
        isSelected: customerSlotIsSelected(v.status, s.isSelected),
      };
    });
  }
  if (v.visitDate && v.timeSlot) {
    const def = SITE_VISIT_SLOT_DEFS[v.timeSlot];
    return [
      {
        id: v.id,
        visitDate: v.visitDate,
        timeSlot: v.timeSlot,
        startTime: def.startTime,
        endTime: def.endTime,
        isSelected: customerSlotIsSelected(v.status, true),
      },
    ];
  }
  return [];
};

/** Used on GET /jobs/{id} siteVisitProposals (structured slot fields). */
const serializeSiteVisitProposal = (v: SiteVisitRequestRow) => {
  const slotRows = buildSiteVisitSlotRows(v);
  const slots = slotRows.map((s) => ({
    id: s.id,
    slotId: s.id,
    date: formatSiteVisitDateKey(s.visitDate),
    timeSlot: s.timeSlot,
    startTime: s.startTime,
    endTime: s.endTime,
    isSelected: s.isSelected,
  }));
  const selected = slots.find((s) => s.isSelected) ?? slots[0] ?? null;
  const traderName = v.trader?.businessName || v.trader?.user?.fullName || null;

  return {
    requestId: v.id,
    traderId: v.traderId,
    traderName,
    trader: v.trader
      ? {
        id: v.trader.id,
        name: traderName,
        profilePhotoUrl:
          v.trader.profilePhotoUrl ?? v.trader.user?.profilePhotoUrl ?? null,
        avgRating: publicTraderRating(v.trader.avgRating, v.trader._count.ratingsReceived),
        reviewsCount: v.trader._count.ratingsReceived,
        isVerified: v.trader.verificationStatus === VerificationStatus.VERIFIED,
        topRated: v.trader.topRated,
      }
      : null,
    status: v.status,
    isRescheduled: v.status === TraderSiteVisitStatus.RESCHEDULE_REQUIRED,
    visitDate: selected?.date ?? (v.visitDate ? formatSiteVisitDateKey(v.visitDate) : null),
    timeSlot: selected?.timeSlot ?? v.timeSlot,
    startTime: selected?.startTime ?? null,
    endTime: selected?.endTime ?? null,
    slots,
    slotCount: slots.length,
    updatedAt: v.updatedAt.toISOString(),
    canConfirm:
      v.status === TraderSiteVisitStatus.PENDING ||
      v.status === TraderSiteVisitStatus.RESCHEDULE_REQUIRED,
    canReject:
      v.status === TraderSiteVisitStatus.PENDING ||
      v.status === TraderSiteVisitStatus.RESCHEDULE_REQUIRED,
  };
};

/**
 * GET /jobs/site-visit-requests trader card — matches mobile home/bottom-sheet JSON.
 * Slot `date` is a display label; use slot `id` as `slotId` on confirm.
 */
const serializeCustomerSiteVisitTrader = (
  v: SiteVisitRequestRow,
  realQuoteId?: string | null
) => {
  const slotRows = buildSiteVisitSlotRows(v);
  const traderName = v.trader?.businessName || v.trader?.user?.fullName || null;
  const isOpen =
    v.status === TraderSiteVisitStatus.PENDING ||
    v.status === TraderSiteVisitStatus.RESCHEDULE_REQUIRED;

  return {
    requestId: v.id,
    quoteId: realQuoteId ?? v.id,
    siteVisitRequestId: v.id,
    trader: v.trader
      ? {
        id: v.trader.id,
        name: traderName,
        profilePhotoUrl:
          v.trader.profilePhotoUrl ?? v.trader.user?.profilePhotoUrl ?? null,
        avgRating: publicTraderRating(v.trader.avgRating, v.trader._count.ratingsReceived),
        reviewsCount: v.trader._count.ratingsReceived,
        isVerified: v.trader.verificationStatus === VerificationStatus.VERIFIED,
        topRated: v.trader.topRated,
      }
      : null,
    status: v.status,
    isRescheduled: v.status === TraderSiteVisitStatus.RESCHEDULE_REQUIRED,
    slots: slotRows.map((s) => ({
      id: s.id,
      date: formatSiteVisitSlotLabel(s.visitDate, s.startTime, s.endTime),
      isSelected: s.isSelected,
    })),
    updatedAt: v.updatedAt.toISOString(),
    canConfirm: isOpen,
    canReject: isOpen,
  };
};

const serializeJob = (
  job: Prisma.JobGetPayload<{ include: typeof jobInclude }>
) => {
  const paymentDetails = resolveJobPaymentDetails(job);
  const postedAddress = job.address ? jobServiceAddress(job, job.address) : null;
  const offerApplied = Boolean(job.offer);
  const traderDisplayName =
    job.trader?.businessName || job.trader?.user?.fullName || null;
  const bookingInvoiceUnpaid =
    Boolean(job.booking?.invoice?.id) &&
    (isAwaitingUpfrontPayment(job) || job.booking?.invoice?.status === InvoiceStatus.UNPAID);
  const payScreen =
    job.quoteType === JobQuoteType.ONSITE || job.siteVisitRequested
      ? 'SITE_VISIT_PAY_FEE'
      : 'PAYMENT_DETAILS';

  return {
    id: job.id,
    jobRef: str(job.jobRef),
    customerId: job.customerId,
    categoryId: job.categoryId,
    subcategoryId: str(job.subcategoryId),
    offerId: str(job.offerId),
    appliedTraderOfferId: str(job.offerId),
    claimId: str(job.claimId),
    traderId: str(job.traderId),
    title: str(job.title),
    description: str(job.description),
    addressId: str(job.addressId),
    addressLine: str(job.addressLine),
    city: str(job.city),
    postcode: str(job.postcode),
    // Prefer job pin; fall back to saved address so nearby notify uses real coords.
    latitude: (() => {
      const lat = job.latitude ?? job.address?.latitude ?? null;
      return lat != null && Number.isFinite(Number(lat)) ? Number(lat) : 0;
    })(),
    longitude: (() => {
      const lng = job.longitude ?? job.address?.longitude ?? null;
      return lng != null && Number.isFinite(Number(lng)) ? Number(lng) : 0;
    })(),
    timeSlot: str(job.timeSlot),
    ...(() => {
      const durationLabel = resolveStoredDurationLabel(job) ?? '';
      return {
        durationLabel,
        duration: durationLabel,
        estimatedDuration: durationLabel,
      };
    })(),
    phoneNumber: str(job.phoneNumber),
    additionalName: str(job.additionalName),
    serviceCharge: job.serviceCharge != null ? money(job.serviceCharge) : 0,
    quoteType: job.quoteType ?? JobQuoteType.REMOTE,
    /** null when customer skipped budget — never fake 0. */
    minBudget: job.minBudget != null ? money(job.minBudget) : null,
    maxBudget: job.maxBudget != null ? money(job.maxBudget) : null,
    siteVisitRequested: job.siteVisitRequested,
    siteVisitFee: job.siteVisitFee != null ? money(job.siteVisitFee) : 0,
    ...resolveJobType(job),
    status: job.status,
    statusBadge: customerStatusBadgeFor(
      job.status,
      job.booking?.status ?? null,
      job.booking?.finishedAt ?? null
    ),
    quotesCount: (job as any)._count?.quotes ?? ((job as any).quotes ? (job as any).quotes.length : 0),
    hasQuotes: ((job as any)._count?.quotes ?? ((job as any).quotes ? (job as any).quotes.length : 0)) > 0,
    quoteAmount: (job as any).quotes?.[0] ? money((job as any).quotes[0].quotedAmount) : null,
    quotes: ((job as any).quotes ?? []).map((q: any) => ({
      id: q.id,
      quoteId: q.id,
      amount: money(q.quotedAmount),
      currencyCode: q.currencyCode,
      status: q.status,
      notes: q.notes,
      createdAt: q.createdAt,
      trader: q.trader
        ? {
          id: q.trader.id,
          displayName: q.trader.businessName || q.trader.user?.fullName || 'Trader',
          fullName: q.trader.user?.fullName || 'Trader',
          profilePhotoUrl: q.trader.profilePhotoUrl ?? q.trader.user?.profilePhotoUrl ?? null,
          avgRating: publicTraderRating(q.trader.avgRating, q.trader._count?.ratingsReceived),
        }
        : null,
    })),
    scheduledDate: job.scheduledDate ? toCalendarDateTime(job.scheduledDate).toISOString() : '',
    scheduledDateKey: job.scheduledDate ? formatSiteVisitDateKey(job.scheduledDate) : null,
    scheduleDisplay: job.scheduledDate
      ? formatScheduleDisplay(formatSiteVisitDateKey(job.scheduledDate), job.timeSlot)
      : null,
    qaFormAnswers: job.qaFormAnswers ?? {},
    qaFormAnswerList: buildQaFormAnswerList(job.subcategory?.qaFormSchema, job.qaFormAnswers),
    createdAt: job.createdAt,
    publishedAt: job.publishedAt ?? job.createdAt,
    jobPostedAt: job.publishedAt ?? job.createdAt,
    updatedAt: job.updatedAt,
    photos: job.photos.map((p) => ({ id: p.id, photoUrl: p.photoUrl, createdAt: p.createdAt })),
    coverPhotoUrl: str(job.photos[0]?.photoUrl),
    category: job.category ?? { id: '', name: '' },
    subcategory: job.subcategory
      ? {
        id: job.subcategory.id,
        name: job.subcategory.name,
        siteVisitEnabled: job.subcategory.siteVisitEnabled,
        siteVisitFee:
          job.subcategory.siteVisitFee != null
            ? money(job.subcategory.siteVisitFee)
            : 0,
        priceEnabled: job.subcategory.priceEnabled,
        priceEnteredBy: job.subcategory.priceEnteredBy,
        qaFormSchema: job.subcategory.qaFormSchema ?? [],
      }
      : {
        id: '',
        name: '',
        siteVisitEnabled: false,
        siteVisitFee: 0,
        priceEnabled: true,
        priceEnteredBy: 'CUSTOMER',
        qaFormSchema: [],
      },
    offerApplied,
    formConfig: buildJobFormConfig({
      offerApplied,
      subcategory: job.subcategory,
      entryPoint: offerApplied ? 'OFFER' : 'DIRECT',
      currencyCode: job.offer?.currencyCode,
      offerBanner: job.offer
        ? buildOfferAppliedBanner({
          discountType: job.offer.discountType,
          discountValue: money(job.offer.discountValue),
          discountLabel: job.offer.discountLabel,
          currencyCode: job.offer.currencyCode,
        })
        : null,
    }),
    offer: job.offer
      ? (() => {
        const banner = buildOfferAppliedBanner({
          discountType: job.offer.discountType,
          discountValue: money(job.offer.discountValue),
          discountLabel: job.offer.discountLabel,
          currencyCode: job.offer.currencyCode,
        });
        return {
          id: job.offer.id,
          offerCode: str(job.offer.offerCode),
          title: str(job.offer.title),
          discountType: job.offer.discountType,
          discountValue: money(job.offer.discountValue),
          discountLabel: str(job.offer.discountLabel),
          currencyCode: str(job.offer.currencyCode) || 'EUR',
          offerType: job.offer.offerType,
          traderId: str(job.offer.traderId),
          bannerImageUrl: str(job.offer.bannerImageUrl),
          bannerTitle: banner.title,
          bannerSubtitle: banner.discountLabel,
          bannerMessage: banner.message,
          offerBanner: banner,
        };
      })()
      : {
        id: '',
        offerCode: '',
        title: '',
        discountType: '',
        discountValue: 0,
        discountLabel: '',
        currencyCode: 'EUR',
        offerType: '',
        traderId: '',
        bannerImageUrl: '',
        bannerTitle: '',
        bannerSubtitle: '',
        bannerMessage: '',
        offerBanner: { title: '', message: '', discountLabel: '' },
      },
    address: postedAddress
      ? {
        id: postedAddress.id,
        label: str(postedAddress.label ?? postedAddress.addressType),
        addressType: str(postedAddress.addressType),
        houseNumber: str(postedAddress.houseNumber),
        addressLine1: str(postedAddress.addressLine1),
        addressLine2: str(postedAddress.addressLine2),
        city: str(postedAddress.city),
        county: str(postedAddress.county),
        eircode: str(postedAddress.eircode),
        country: str(postedAddress.country),
        latitude: postedAddress.latitude ?? 0,
        longitude: postedAddress.longitude ?? 0,
        isDefault: postedAddress.isDefault,
      }
      : {
        id: '',
        label: '',
        addressType: '',
        houseNumber: '',
        addressLine1: '',
        addressLine2: '',
        city: '',
        county: '',
        eircode: '',
        country: '',
        latitude: 0,
        longitude: 0,
        isDefault: false,
      },
    trader: job.trader
      ? {
        id: job.trader.id,
        businessName: str(job.trader.businessName),
        fullName: str(job.trader.user?.fullName),
        displayName: str(traderDisplayName),
        traderType: str(job.trader.traderType),
        avgRating: publicTraderRating(job.trader.avgRating, job.trader._count?.ratingsReceived),
        topRated: job.trader.topRated,
        yearsExperience: job.trader.yearsExperience ?? 0,
        experienceLabel:
          (job.trader.yearsExperience ?? 0) > 0
            ? `${job.trader.yearsExperience}+ Yrs`
            : '',
        city: str(job.trader.city),
        country: str(job.trader.country),
        location:
          [job.trader.city, job.trader.country].filter(Boolean).join(', ') || '',
        profilePhotoUrl: str(
          job.trader.profilePhotoUrl ?? job.trader.user?.profilePhotoUrl
        ),
      }
      : {
        id: '',
        businessName: '',
        fullName: '',
        displayName: '',
        traderType: '',
        avgRating: 0,
        topRated: false,
        yearsExperience: 0,
        experienceLabel: '',
        city: '',
        country: '',
        location: '',
        profilePhotoUrl: '',
      },
    claim: job.claim
      ? {
        id: job.claim.id,
        status: job.claim.status,
        claimedAt: job.claim.claimedAt ? job.claim.claimedAt.toISOString() : '',
      }
      : { id: '', status: '', claimedAt: '' },
    /**
     * Trader site-visit proposals for this job (bottom sheet).
     * Customer uses `requestId` + optional `slotId` with confirm/reject endpoints.
     * On reject, visitDate is kept so trader Discover shows it as reschedule context.
     */
    siteVisitProposals: (job.siteVisitRequests ?? []).map(serializeSiteVisitProposal),
    siteVisitRequestCount: (job.siteVisitRequests ?? []).length,
    maxSiteVisitApplicants: MAX_SITE_VISIT_APPLICANTS,
    bookingId: str(job.booking?.id),
    invoiceId: str(job.booking?.invoice?.id),
    booking: job.booking
      ? {
        id: job.booking.id,
        bookingRef: str(job.booking.bookingRef),
        status: job.booking.status,
        scheduledDate: job.booking.scheduledDate
          ? job.booking.scheduledDate.toISOString()
          : '',
        invoice: job.booking.invoice
          ? {
            id: job.booking.invoice.id,
            invoiceNumber: str(job.booking.invoice.invoiceNumber),
            status: job.booking.invoice.status,
            totalAmount: money(job.booking.invoice.totalAmount),
            paymentMethod: paymentDetails.paymentMethod,
            paymentMethodLabel: paymentDetails.paymentMethodLabel,
            isKlarna: paymentDetails.isKlarna,
            payments: paymentDetails.payments,
          }
          : { id: '', invoiceNumber: '', status: '', totalAmount: 0, paymentMethod: null, paymentMethodLabel: null, isKlarna: false, payments: [] },
      }
      : {
        id: '',
        bookingRef: '',
        status: '',
        scheduledDate: '',
        invoice: { id: '', invoiceNumber: '', status: '', totalAmount: 0 },
      },
    paymentMethod: paymentDetails.paymentMethod,
    paymentMethodLabel: paymentDetails.paymentMethodLabel,
    isKlarna: paymentDetails.isKlarna,
    paymentStatus: paymentDetails.paymentStatus,
    paymentDetails,
    nextSteps: {
      needsLocation: !job.addressId,
      serviceAddressSelected: Boolean(job.addressId),
      preselectDefaultAddress: false,
      canPublish: Boolean(job.addressId) && job.status === JobStatus.DRAFT,
      canPay: bookingInvoiceUnpaid,
      invoiceId: str(job.booking?.invoice?.id),
      bookingId: str(job.booking?.id),
      nextAfterLocation:
        offerApplied ||
          job.quoteType === JobQuoteType.ONSITE ||
          job.siteVisitRequested
          ? 'SITE_VISIT_PAY_FEE'
          : 'WAITING_FOR_QUOTES',
      paymentScreen: payScreen,
      nextScreen: !job.addressId
        ? 'CHOOSE_LOCATION'
        : bookingInvoiceUnpaid
          ? payScreen
          : job.status === JobStatus.DRAFT
            ? 'PUBLISH'
            : '',
    },
  };
};

const getOwnedJob = async (customerId: string, jobId: string) => {
  const job = await prisma.job.findFirst({
    where: { id: jobId, customerId },
    include: jobInclude,
  });
  if (!job) throw new NotFoundError('Job not found.');
  return job;
};

/** Draft always editable; published marketplace jobs editable until assigned. */
const assertJobDetailsEditable = (job: { status: JobStatus; traderId: string | null }) => {
  if (job.status === JobStatus.DRAFT) return;
  if (job.status === JobStatus.PUBLISHED && !job.traderId) return;
  throw new BadRequestError(
    'Only draft or unassigned published jobs can be updated.'
  );
};

export const createJob = async (customerId: string, input: CreateJobInput) => {
  const offerId = input.offerId ?? input.appliedTraderOfferId ?? null;
  let traderId = input.traderId ?? null;
  let claimId = input.claimId ?? null;
  let resolvedOffer: {
    id: string;
    traderId: string | null;
    title: string;
    discountType: DiscountType;
    discountValue: Prisma.Decimal;
    currencyCode: string;
  } | null = null;

  if (offerId) {
    const offer = await prisma.offer.findUnique({
      where: { id: offerId },
      include: {
        trader: {
          select: {
            serviceRadiusKm: true,
            serviceCenterLat: true,
            serviceCenterLng: true,
          },
        },
      },
    });
    if (!offer) throw new NotFoundError('Offer not found.');
    if (offer.status !== OfferStatus.ACTIVE) {
      throw new BadRequestError('This offer is not active.');
    }
    const now = new Date();
    if (offer.validFrom > now || offer.validUntil < now) {
      throw new BadRequestError('This offer is not currently valid.');
    }
    if (offer.offerType === OfferType.TRADER) {
      const origin = await resolveCustomerOfferOrigin(customerId);
      if (origin && !isCustomerInsideTraderRadius(origin, offer.trader)) {
        throw new BadRequestError('This trader offer is not available in your location.');
      }
    }
    resolvedOffer = offer;
    traderId = offer.traderId ?? traderId;

    // Soft-link offerId only. Claim is created as USED on Payment Successful — not here.
    // Ignore client claimId for trader flow (no separate claim API).
    const existingClaim = await prisma.offerClaim.findUnique({
      where: { offerId_userId: { offerId, userId: customerId } },
    });
    if (existingClaim?.status === OfferClaimStatus.USED) {
      throw new ConflictError('You have already used this offer.');
    }
    claimId = null;
  }

  if (claimId && !offerId) {
    const claim = await prisma.offerClaim.findFirst({
      where: { id: claimId, userId: customerId },
      include: { offer: true },
    });
    if (!claim) throw new NotFoundError('Offer claim not found.');
    if (claim.status === OfferClaimStatus.USED) {
      throw new BadRequestError('This offer has already been used.');
    }
  }

  const category = await prisma.category.findUnique({ where: { id: input.categoryId } });
  if (!category) throw new NotFoundError('Category not found.');

  let subcategoryFlags = null;
  if (input.subcategoryId) {
    const subcategory = await prisma.subcategory.findFirst({
      where: { id: input.subcategoryId, categoryId: input.categoryId },
    });
    if (!subcategory) throw new BadRequestError('Subcategory does not belong to the category.');
    subcategoryFlags = subcategory;
  }

  const qaFormAnswers =
    input.qaFormAnswers === undefined
      ? undefined
      : normalizeQaFormAnswers(subcategoryFlags?.qaFormSchema, input.qaFormAnswers);

  if (traderId) {
    const trader = await prisma.trader.findUnique({ where: { id: traderId } });
    if (!trader) throw new NotFoundError('Trader not found.');
  }

  const offerApplied = Boolean(offerId);
  const formConfig = buildJobFormConfig({
    offerApplied,
    subcategory: subcategoryFlags
      ? {
        ...subcategoryFlags,
        siteVisitFee:
          subcategoryFlags.siteVisitFee != null
            ? money(subcategoryFlags.siteVisitFee)
            : null,
      }
      : null,
    entryPoint: offerApplied ? 'OFFER' : 'DIRECT',
  });
  const siteVisitIntent = resolveSiteVisitIntent({
    quoteType: input.quoteType,
    siteVisitRequested: input.siteVisitRequested,
    siteVisit: (input as { siteVisit?: boolean }).siteVisit,
    isSiteVisit: (input as { isSiteVisit?: boolean }).isSiteVisit,
  });
  const quoteType = resolveQuoteTypeForCreate({
    quoteType: input.quoteType,
    formDefault: formConfig.defaultQuoteType,
    siteVisitIntent,
  });
  // Keep quoteType + flag in sync — Site Visit never stays REMOTE.
  const siteVisitRequested = siteVisitIntent || quoteType === JobQuoteType.ONSITE;

  // Direct Trader (offer / selected trader) requires traderId.
  // Marketplace ONSITE (site-visit quote type, no trader yet) is allowed — open Discover job.
  if (quoteType === JobQuoteType.ONSITE && !traderId && (input.offerId || input.claimId)) {
    throw new BadRequestError(
      'ONSITE / Direct Trader jobs with an offer require traderId (or offerId with a trader). Pass nextJobPrefill.traderId and offerId from GET /trader-offers/{id} on POST /jobs.'
    );
  }
  if (quoteType === JobQuoteType.ONSITE && !traderId && resolvedOffer) {
    throw new BadRequestError(
      'ONSITE / Direct Trader jobs require traderId (or offerId with a trader). Pass nextJobPrefill.traderId and offerId from GET /trader-offers/{id} on POST /jobs.'
    );
  }

  const siteVisitFee = siteVisitRequested
    ? resolveSiteVisitFee(
      subcategoryFlags
        ? {
          siteVisitEnabled: subcategoryFlags.siteVisitEnabled,
          siteVisitFee:
            subcategoryFlags.siteVisitFee != null
              ? money(subcategoryFlags.siteVisitFee)
              : null,
          priceEnabled: subcategoryFlags.priceEnabled,
          priceEnteredBy: subcategoryFlags.priceEnteredBy,
        }
        : { siteVisitEnabled: true, priceEnabled: true, priceEnteredBy: 'CUSTOMER' }
    )
    : null;

  if (
    input.minBudget != null &&
    input.maxBudget != null &&
    input.maxBudget < input.minBudget
  ) {
    throw new BadRequestError('maxBudget must be greater than or equal to minBudget.');
  }

  const title =
    input.title?.trim() ||
    resolvedOffer?.title ||
    category.name;

  let jobRef = generateJobRef();
  for (let i = 0; i < 5; i++) {
    const exists = await prisma.job.findUnique({ where: { jobRef } });
    if (!exists) break;
    jobRef = generateJobRef();
  }

  const isSkipDelivery = Boolean(
    subcategoryFlags?.name &&
    /skip(\s+hire|\s+delivery|\s+removal|\s+bin)?/i.test(subcategoryFlags.name)
  );
  const resolvedTimeSlot = input.timeSlot || (isSkipDelivery ? 'ANYTIME' : undefined);

  if (input.scheduledDate) {
    assertScheduleNotInPast(input.scheduledDate, resolvedTimeSlot);
  }

  const created = await prisma.$transaction(
    async (tx) => {
      const job = await tx.job.create({
        data: {
          jobRef,
          customerId,
          categoryId: input.categoryId,
          subcategoryId: input.subcategoryId ?? undefined,
          offerId: offerId ?? undefined,
          claimId: claimId ?? undefined,
          traderId: traderId ?? undefined,
          title,
          description: input.description?.trim() || title || category.name || 'Job request',
          scheduledDate: input.scheduledDate,
          timeSlot: resolvedTimeSlot,
          durationLabel:
            resolveIncomingDurationLabel({
              ...input,
              qaFormAnswers: qaFormAnswers ?? input.qaFormAnswers,
            }) ?? null,
          phoneNumber: input.phoneNumber || input.additionalPhone || input.additionalPhoneNumber || input.additionalNumber || null,
          additionalName: input.additionalName,
          serviceCharge: input.serviceCharge,
          quoteType,
          minBudget: input.minBudget ?? undefined,
          maxBudget: input.maxBudget ?? undefined,
          siteVisitRequested,
          siteVisitFee: siteVisitFee ?? undefined,
          qaFormAnswers: qaFormAnswers as Prisma.InputJsonValue | undefined,
          status: JobStatus.DRAFT,
          photos: input.photoUrls?.length
            ? {
              create: input.photoUrls.map((photoUrl) => ({ photoUrl })),
            }
            : undefined,
        },
      });

      if (claimId) {
        await tx.offerClaim.update({
          where: { id: claimId },
          data: { jobId: job.id },
        });
      }

      return job;
    },
    { timeout: 20000 }
  );

  const job = await getJob(customerId, created.id);
  emitJobCreated({
    jobId: job.id,
    jobRef: job.jobRef,
    status: job.status,
    customerId,
    traderId: job.traderId || null,
    at: new Date().toISOString(),
  });
  return job;
};

export const listJobs = async (customerId: string, status?: JobStatus) => {
  const jobs = await prisma.job.findMany({
    where: {
      customerId,
      ...(status ? { status } : {}),
    },
    include: jobInclude,
    orderBy: { createdAt: 'desc' },
  });
  return { jobs: jobs.map(serializeJob) };
};

export type CustomerJobsTab = 'ACTIVE' | 'COMPLETED' | 'OTHER' | 'ALL';

const CUSTOMER_CANCELLED_WHERE: Prisma.JobWhereInput = {
  OR: [{ status: JobStatus.CANCELLED }, { booking: { is: { status: BookingStatus.CANCELLED } } }],
};

/**
 * Customer My Jobs tabs:
 * - ACTIVE — open jobs, plus finished work still unpaid (Work Completed / Payment Pending).
 * - COMPLETED — paid / status COMPLETED only.
 * - OTHER — cancelled only.
 * - ALL — every non-draft status.
 */
const customerTabWhere = (tab: CustomerJobsTab): Prisma.JobWhereInput => {
  if (tab === 'ALL') return { status: { not: JobStatus.DRAFT } };
  if (tab === 'OTHER') return CUSTOMER_CANCELLED_WHERE;
  if (tab === 'COMPLETED') {
    return {
      NOT: CUSTOMER_CANCELLED_WHERE,
      status: JobStatus.COMPLETED,
    };
  }
  // ACTIVE: open / awaiting payment — includes reschedule-requested site visits (stay on Active).
  return {
    AND: [
      { NOT: CUSTOMER_CANCELLED_WHERE },
      { status: { notIn: [JobStatus.DRAFT, JobStatus.COMPLETED, JobStatus.CANCELLED] } },
    ],
  };
};

export const formatDisplayDay = (date: Date) =>
  date.toLocaleDateString('en-US', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });

/** Status text for customer My Job screens — no underscores (e.g. "IN PROGRESS"). */
export const toDisplayStatus = (status: string) => status.replace(/_/g, ' ');

/** Fields needed by resolveCustomerJobAmount (My Jobs card + Job Progress pricing). */
export const customerJobAmountSelect = {
  status: true,
  quoteType: true,
  traderId: true,
  siteVisitRequested: true,
  serviceCharge: true,
  minBudget: true,
  maxBudget: true,
  quotes: {
    where: { status: { in: [QuoteStatus.ACCEPTED, QuoteStatus.PENDING] } },
    orderBy: [{ status: 'asc' as const }, { updatedAt: 'desc' as const }],
    take: 1,
    select: { id: true, status: true, quotedAmount: true, currencyCode: true },
  },
  booking: {
    select: {
      status: true,
      finishedAt: true,
      invoice: {
        select: {
          id: true,
          status: true,
          totalAmount: true,
          platformFee: true,
          siteVisitFee: true,
          currencyCode: true,
          payments: {
            select: { refunds: { where: { status: 'COMPLETED' }, select: { refundAmount: true } } },
          },
        },
      },
    },
  },
  paymentRequests: {
    where: { status: { in: ['PAID', 'SENT'] } },
    orderBy: { createdAt: 'desc' as const },
    select: {
      id: true,
      type: true,
      title: true,
      description: true,
      status: true,
      totalAmount: true,
      currencyCode: true,
      paidAt: true,
      createdAt: true,
      invoice: { select: { id: true, status: true } },
    },
  },
} satisfies Prisma.JobSelect;

type CustomerJobAmountSource = Prisma.JobGetPayload<{ select: typeof customerJobAmountSelect }>;

/** Single amount shown to the customer: Refunded › Amount Due › Charges › Estimated. */
export const resolveCustomerJobAmount = (
  job: CustomerJobAmountSource,
  viewerCurrency?: string | null
) => {
  const invoice = job.booking?.invoice ?? null;
  const cancelled = job.status === JobStatus.CANCELLED || job.booking?.status === BookingStatus.CANCELLED;

  const refunded = round2(
    (invoice?.payments ?? []).reduce(
      (sum, p) => sum + p.refunds.reduce((s, r) => s + money(r.refundAmount), 0),
      0
    )
  );
  const isUpfrontInvoiceCovered = Boolean(
    invoice &&
    invoice.status !== InvoiceStatus.UNPAID &&
    invoice.status !== InvoiceStatus.REFUNDED &&
    (!job.siteVisitRequested ||
      money(invoice.platformFee) > 0 ||
      job.quotes.length > 0)
  );
  const isSiteVisitMirrorPaid = Boolean(
    invoice &&
    invoice.status !== InvoiceStatus.UNPAID &&
    (job.siteVisitRequested || money(invoice.siteVisitFee) > 0)
  );
  const paidRequests = job.paymentRequests.filter(
    (p) =>
      p.status === 'PAID' &&
      !(isUpfrontInvoiceCovered && p.type === 'FULL_JOB') &&
      !(isSiteVisitMirrorPaid && p.type === 'SITE_VISIT_FEE')
  );
  const charged = round2(
    (invoice && invoice.status !== InvoiceStatus.UNPAID ? money(invoice.totalAmount) : 0) +
    paidRequests.reduce((s, p) => s + money(p.totalAmount), 0)
  );
  const due = round2(
    job.paymentRequests
      .filter((p) => p.status === 'SENT' && !(isUpfrontInvoiceCovered && p.type === 'FULL_JOB'))
      .reduce((s, p) => s + money(p.totalAmount), 0)
  );

  let quoteEstimate = job.quotes[0] ? money(job.quotes[0].quotedAmount) : null;
  const quoteCurrency = job.quotes[0]?.currencyCode;
  if (quoteEstimate && quoteCurrency && viewerCurrency && quoteCurrency !== viewerCurrency) {
    quoteEstimate = convertAmountSync(quoteEstimate, quoteCurrency, viewerCurrency).amount;
  }

  const estimate =
    quoteEstimate ??
    (job.serviceCharge != null ? money(job.serviceCharge) : null) ??
    (job.maxBudget != null ? money(job.maxBudget) : job.minBudget != null ? money(job.minBudget) : null);

  let amount: number | null = estimate;
  let amountType: 'Charges' | 'Refunded' | 'Amount Due' | 'Estimated' | null = estimate != null ? 'Estimated' : null;
  if (refunded > 0) {
    amount = refunded;
    amountType = 'Refunded';
  } else if (due > 0 && !cancelled) {
    amount = due;
    amountType = 'Amount Due';
  } else if (charged > 0) {
    amount = charged;
    amountType = 'Charges';
  }

  const currencyCode =
    invoice?.currencyCode ??
    job.paymentRequests[0]?.currencyCode ??
    (amountType === 'Estimated' && viewerCurrency ? viewerCurrency : null) ??
    job.quotes[0]?.currencyCode ??
    'EUR';

  /** Trader billed in installments (sent or paid PARTIAL request) — customer opens the Installment Payments screen. */
  const isPartPayment = job.paymentRequests.some((p) => p.type === 'PARTIAL');
  const hasPendingPartial = job.paymentRequests.some(
    (p) => p.type === 'PARTIAL' && p.status === 'SENT'
  );

  /** Invoice to pay: the unpaid upfront invoice, else the latest sent trader request's (auto-accepted) invoice. */
  const invoiceId = cancelled
    ? null
    : invoice?.status === InvoiceStatus.UNPAID
      ? invoice.id
      : (job.paymentRequests.find(
        (p) => p.status === 'SENT' && p.invoice?.status === InvoiceStatus.UNPAID
      )?.invoice?.id ?? null);

  return {
    amount,
    amountType,
    currencyCode,
    amountDue: due,
    totalPaid: charged,
    refunded,
    isPartPayment,
    hasPendingPartial,
    invoiceId,
  };
};

/**
 * Records that the customer opened Job Details so `hasUpdate` resets to `false`.
 * Uses raw SQL so Prisma's `@updatedAt` does NOT bump `jobs.updated_at`.
 */
export const markCustomerJobViewed = async (jobId: string): Promise<void> => {
  await prisma.$executeRaw`
    UPDATE "jobs"
    SET "customer_last_viewed_at" = NOW()
    WHERE "id" = ${jobId}::uuid
  `;
};

/**
 * Returns `true` when the job has any unseen update newer than `customerLastViewedAt`.
 * Checks job, booking, quotes, site-visit requests, and payment requests timestamps.
 */
export const computeCustomerHasUpdate = (job: {
  createdAt: Date;
  updatedAt: Date;
  customerLastViewedAt?: Date | null;
  bookingUpdatedAt?: Date | null;
  latestQuoteUpdatedAt?: Date | null;
  latestSiteVisitUpdatedAt?: Date | null;
  latestPaymentRequestUpdatedAt?: Date | null;
}): boolean => {
  const latestUpdateMs = Math.max(
    job.updatedAt.getTime(),
    job.bookingUpdatedAt ? job.bookingUpdatedAt.getTime() : 0,
    job.latestQuoteUpdatedAt ? job.latestQuoteUpdatedAt.getTime() : 0,
    job.latestSiteVisitUpdatedAt ? job.latestSiteVisitUpdatedAt.getTime() : 0,
    job.latestPaymentRequestUpdatedAt ? job.latestPaymentRequestUpdatedAt.getTime() : 0
  );

  if (job.customerLastViewedAt) {
    return latestUpdateMs > job.customerLastViewedAt.getTime();
  }

  const hasRelatedActivity = Boolean(
    job.latestQuoteUpdatedAt || job.latestSiteVisitUpdatedAt || job.latestPaymentRequestUpdatedAt
  );
  return hasRelatedActivity || latestUpdateMs - job.createdAt.getTime() > 2000;
};

/** Customer My Jobs tabs — card rows (title, status, date, provider, amount, invoice link). */
export const listMyJobsByTab = async (
  customerId: string,
  query: { tab: CustomerJobsTab; page: number; limit: number }
) => {
  const where: Prisma.JobWhereInput = { customerId, ...customerTabWhere(query.tab) };
  const [total, jobs] = await Promise.all([
    prisma.job.count({ where }),
    prisma.job.findMany({
      where,
      orderBy: { updatedAt: 'desc' },
      skip: (query.page - 1) * query.limit,
      take: query.limit,
      select: {
        ...customerJobAmountSelect,
        id: true,
        jobRef: true,
        title: true,
        scheduledDate: true,
        timeSlot: true,
        createdAt: true,
        updatedAt: true,
        customerLastViewedAt: true,
        quoteType: true,
        siteVisitRequested: true,
        siteVisitFee: true,
        category: { select: { id: true, name: true } },
        subcategory: { select: { id: true, name: true } },
        trader: { select: { businessName: true, user: { select: { fullName: true } } } },
        booking: {
          select: {
            ...customerJobAmountSelect.booking.select,
            updatedAt: true,
            arrivedAt: true,
            ratingReview: { select: { id: true } },
          },
        },
        siteVisitRequests: {
          where: {
            status: {
              in: [TraderSiteVisitStatus.CONFIRMED, TraderSiteVisitStatus.RESCHEDULE_REQUIRED],
            },
          },
          select: { id: true, status: true },
          take: 1,
        },
        _count: { select: { quotes: true } },
      },
    }),
  ]);

  const jobIds = jobs.map((j) => j.id);
  const [quoteMaxRows, visitMaxRows, payReqMaxRows] = jobIds.length
    ? await Promise.all([
        prisma.quote.groupBy({
          by: ['jobId'],
          where: { jobId: { in: jobIds } },
          _max: { updatedAt: true },
        }),
        prisma.traderSiteVisitRequest.groupBy({
          by: ['jobId'],
          where: { jobId: { in: jobIds } },
          _max: { updatedAt: true },
        }),
        prisma.traderPaymentRequest.groupBy({
          by: ['jobId'],
          where: { jobId: { in: jobIds } },
          _max: { updatedAt: true },
        }),
      ])
    : [[], [], []];

  const latestQuoteByJob = new Map(quoteMaxRows.map((r) => [r.jobId, r._max.updatedAt]));
  const latestVisitByJob = new Map(
    visitMaxRows.filter((r) => r.jobId != null).map((r) => [r.jobId as string, r._max.updatedAt])
  );
  const latestPayReqByJob = new Map(payReqMaxRows.map((r) => [r.jobId, r._max.updatedAt]));

  const currencyCodes = new Set<string>(['EUR']);
  const userCurrency = await resolveUserCurrency(customerId);
  const rows = jobs.map((job) => {
    const cancelled = job.status === JobStatus.CANCELLED || job.booking?.status === BookingStatus.CANCELLED;
    const finished = job.status === JobStatus.COMPLETED || Boolean(job.booking?.finishedAt);
    const paymentRequested = customerHasFinalPaymentRequest(job);
    const { amount, amountType, currencyCode, isPartPayment, invoiceId } = resolveCustomerJobAmount(job, userCurrency);
    currencyCodes.add(currencyCode);

    const dateAt = cancelled
      ? job.updatedAt
      : finished
        ? (job.booking?.finishedAt ?? job.updatedAt)
        : (job.scheduledDate ?? job.createdAt);

    /**
     * Reschedule is allowed until the trader marks "I Have Arrived" (booking.arrivedAt).
     * Works for site visit and direct/non-site-visit jobs in any active state except PAYMENT_PENDING.
     */
    const canReschedule =
      !cancelled &&
      job.status !== JobStatus.COMPLETED &&
      job.status !== JobStatus.DRAFT &&
      job.status !== JobStatus.PAYMENT_PENDING &&
      !job.booking?.arrivedAt &&
      !job.booking?.finishedAt;

    /**
     * Only true when the customer actually moved the date (booking → RESCHEDULED).
     * A trader-proposed slot that the customer rejected also sets the visit to RESCHEDULE_REQUIRED,
     * but that is not a reschedule, so it must not show the "Rescheduled" badge.
     */
    const isRescheduled = job.booking?.status === BookingStatus.RESCHEDULED;

    const { isSiteVisit, jobType, jobTypeLabel } = resolveJobType(job);

    /** Paid + finished, no review yet → Completed tab shows Pending Rating. */
    const canReview =
      !cancelled &&
      job.status === JobStatus.COMPLETED &&
      Boolean(job.traderId) &&
      !job.booking?.ratingReview;
    const showPendingRating = canReview;

    const hasPendingPartial = job.paymentRequests.some(
      (p) => p.type === 'PARTIAL' && p.status === 'SENT'
    );

    const acceptedQuote = job.quotes.find((q) => q.status === QuoteStatus.ACCEPTED) ?? null;
    const isInvoicePaid = job.booking?.invoice?.status === InvoiceStatus.PAID;
    const isQuotationAccepted =
      !cancelled &&
      !showPendingRating &&
      !hasPendingPartial &&
      !(finished && !paymentRequested && job.status === JobStatus.PAYMENT_PENDING) &&
      !isRescheduled &&
      job.quoteType !== 'FIXED' &&
      (job.status === JobStatus.QUOTED ||
        job.status === JobStatus.PUBLISHED ||
        job.status === JobStatus.PAYMENT_PENDING) &&
      Boolean(acceptedQuote) &&
      isInvoicePaid;

    const displayStatus = cancelled
      ? JobStatus.CANCELLED
      : showPendingRating
        ? 'PENDING_RATING'
        : hasPendingPartial
          ? 'PARTIAL_PAYMENT'
          : finished && !paymentRequested && job.status === JobStatus.PAYMENT_PENDING
            ? 'WORK_COMPLETED'
            : isRescheduled
              ? 'RESCHEDULED'
              : isQuotationAccepted
                ? 'QUOTATION_ACCEPTED'
                : job.status;

    const statusLabel = showPendingRating
      ? 'Pending Rating'
      : hasPendingPartial
        ? 'Partial Payment'
        : isRescheduled
          ? 'Rescheduled'
          : isQuotationAccepted
            ? 'Quotation Accepted'
            : customerStatusBadgeFor(
              job.status,
              job.booking?.status ?? null,
              job.booking?.finishedAt ?? null,
              { paymentRequested, hasPendingPartial }
            );

    const isDirectOpen = job.traderId != null && job.status === JobStatus.PUBLISHED;
    const hasQuotes =
      (!job.traderId || isDirectOpen) &&
      (job._count?.quotes ?? 0) > 0 &&
      (job.status === JobStatus.PUBLISHED || job.status === JobStatus.QUOTED);
    const isPaymentCompleted =
      job.status === JobStatus.COMPLETED ||
      job.booking?.invoice?.status === InvoiceStatus.PAID ||
      job.paymentRequests.some((p) => p.type === 'FULL_JOB' && p.status === 'PAID');
    const isQuotedPendingPayment =
      !cancelled &&
      ((!isPaymentCompleted && (hasQuotes || (job._count?.quotes ?? 0) > 0)) ||
        (hasQuotes && !acceptedQuote));

    return {
      id: job.id,
      jobRef: job.jobRef,
      title: job.title,
      status: toDisplayStatus(displayStatus),
      statusLabel,
      date: formatDisplayDay(dateAt),
      dateAt,
      /** Reschedule Job bottom sheet — Service Category / Sub-Category (read-only display). */
      categoryId: job.category?.id ?? null,
      categoryName: job.category?.name ?? null,
      subcategoryId: job.subcategory?.id ?? null,
      subcategoryName: job.subcategory?.name ?? null,
      timeSlot: job.timeSlot ?? null,
      fixedTimeSlotLabel: resolveTimeSlotConfig(
        job.subcategory?.name,
        job.category?.name,
        job.timeSlot
      ).fixedTimeSlotLabel,
      /** true → open Reschedule Job sheet; submit via POST /jobs/{id}/reschedule (allowed until trader arrives) */
      canReschedule,
      /** Job classification requested by mobile (Dipen): Site Visit vs Direct */
      jobType,
      jobTypeLabel,
      isSiteVisit,
      /** true → open rating bottom sheet; submit via POST /jobs/{id}/review */
      canReview,
      provider: job.trader ? job.trader.businessName || job.trader.user.fullName : null,
      amount,
      amountType,
      currencyCode,
      isPartPayment,
      hasPendingPartial,
      flowType: hasPendingPartial
        ? 'INSTALLMENT_PAYMENT'
        : isQuotedPendingPayment
          ? 'QUOTED'
          : '',
      hasQuotes,
      quotesCount: job._count?.quotes ?? 0,
      quoteId: acceptedQuote?.id ?? null,
      quoteAmount: job.quotes[0] ? money(job.quotes[0].quotedAmount) : null,
      invoiceId,
      downloadUrl: finished && job.traderId ? `/jobs/${job.id}/invoice/download` : null,
      hasUpdate: computeCustomerHasUpdate({
        createdAt: job.createdAt,
        updatedAt: job.updatedAt,
        customerLastViewedAt: job.customerLastViewedAt,
        bookingUpdatedAt: job.booking?.updatedAt ?? null,
        latestQuoteUpdatedAt: latestQuoteByJob.get(job.id) ?? null,
        latestSiteVisitUpdatedAt: latestVisitByJob.get(job.id) ?? null,
        latestPaymentRequestUpdatedAt: latestPayReqByJob.get(job.id) ?? null,
      }),
    };
  });

  const symbols = new Map(
    await Promise.all([...currencyCodes].map(async (c) => [c, (await getCurrencyMeta(c)).symbol] as const))
  );

  return {
    tab: query.tab,
    items: rows.map((r) => ({ ...r, currencySymbol: symbols.get(r.currencyCode) ?? r.currencyCode })),
    meta: { total, page: query.page, limit: query.limit, totalPages: Math.ceil(total / query.limit) },
  };
};

export const getJob = async (customerId: string, jobId: string) => {
  const job = await getOwnedJob(customerId, jobId);
  await markCustomerJobViewed(jobId);
  const serialized = serializeJob(job);
  const pendingPartial = await prisma.traderPaymentRequest.findFirst({
    where: {
      jobId,
      customerId,
      type: TraderPaymentRequestType.PARTIAL,
      status: TraderPaymentRequestStatus.SENT,
    },
    select: {
      invoice: { select: { id: true, status: true } },
    },
    orderBy: { createdAt: 'desc' },
  });
  const pendingPartialInvoiceId =
    pendingPartial?.invoice?.id && pendingPartial.invoice.status !== InvoiceStatus.PAID
      ? pendingPartial.invoice.id
      : null;
  if (!pendingPartialInvoiceId) return serialized;

  return {
    ...serialized,
    nextSteps: {
      ...serialized.nextSteps,
      canPay: true,
      invoiceId: pendingPartialInvoiceId,
      paymentScreen: 'INSTALLMENT_PAYMENT',
      nextScreen: serialized.nextSteps.nextScreen === 'CHOOSE_LOCATION'
        ? 'CHOOSE_LOCATION'
        : 'INSTALLMENT_PAYMENT',
    },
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

/**
 * Quotations traders sent for the customer's job (compare + accept).
 * selectionStatus: PENDING → customer can accept; AWAITING TRADER CONFIRMATION → customer accepted,
 * trader has not tapped View & Accept yet; CONFIRMED → trader assigned; REJECTED / EXPIRED.
 */
export const listJobQuotes = async (customerId: string, jobId: string) => {
  const job = await prisma.job.findFirst({
    where: { id: jobId, customerId },
    select: {
      id: true,
      jobRef: true,
      title: true,
      description: true,
      status: true,
      traderId: true,
      siteVisitFee: true,
      category: { select: { id: true, name: true } },
      subcategory: { select: { id: true, name: true } },
      booking: { select: { invoice: { select: { status: true } } } },
    },
  });
  if (!job) throw new NotFoundError('Job not found.');

  const quotes = await prisma.quote.findMany({
    where: { jobId },
    orderBy: [{ requestedAt: { sort: 'desc', nulls: 'last' } }, { createdAt: 'desc' }],
    include: {
      trader: {
        select: {
          id: true,
          businessName: true,
          profilePhotoUrl: true,
          avgRating: true,
          topRated: true,
          verificationStatus: true,
          yearsExperience: true,
          city: true,
          user: { select: { fullName: true, profilePhotoUrl: true } },
          _count: { select: { ratingsReceived: true } },
        },
      },
    },
  });

  const siteVisitRequests = await prisma.traderSiteVisitRequest.findMany({
    where: {
      jobId,
      status: { not: TraderSiteVisitStatus.CANCELLED },
    },
    orderBy: [{ updatedAt: 'desc' }, { createdAt: 'desc' }],
    include: {
      slots: {
        orderBy: [{ sortOrder: 'asc' }, { visitDate: 'asc' }],
        take: 3,
      },
      trader: {
        select: {
          id: true,
          businessName: true,
          profilePhotoUrl: true,
          avgRating: true,
          topRated: true,
          verificationStatus: true,
          yearsExperience: true,
          city: true,
          user: { select: { fullName: true, profilePhotoUrl: true } },
          _count: { select: { ratingsReceived: true } },
        },
      },
    },
  });

  const visitByTraderId = new Map<string, (typeof siteVisitRequests)[number]>();
  for (const visit of siteVisitRequests) {
    if (!visitByTraderId.has(visit.traderId)) {
      visitByTraderId.set(visit.traderId, visit);
    }
  }

  const customer = await prisma.user.findUnique({
    where: { id: customerId },
    select: { preferredCurrency: true, country: true },
  });
  const customerCurrency =
    asBriskCurrency(customer?.preferredCurrency) ||
    currencyCodeFromCountry(customer?.country) ||
    'EUR';
  const customerMeta = await getCurrencyMeta(customerCurrency);

  const symbols = new Map<string, string>();
  for (const code of new Set([...quotes.map((q) => q.currencyCode), customerCurrency])) {
    symbols.set(code, (await getCurrencyMeta(code)).symbol);
  }
  const isOpen =
    job.status === JobStatus.PUBLISHED || job.status === JobStatus.QUOTED;
  const isJobInvoicePaid = job.booking?.invoice?.status === InvoiceStatus.PAID;
  const isUnpaidPending =
    job.status === JobStatus.PAYMENT_PENDING && !isJobInvoicePaid;

  const items = await Promise.all(
    quotes.map(async (q) => {
      const isInvoicePaid = job.booking?.invoice?.status === InvoiceStatus.PAID;
      const selectionStatus =
        q.status === QuoteStatus.ACCEPTED
          ? isInvoicePaid
            ? 'COMPLETED'
            : 'PAYMENT PENDING'
          : 'ACCEPT QUOTE';

      const originalAmount = money(q.quotedAmount);
      const originalCurrency = q.currencyCode || 'EUR';
      const originalSymbol = symbols.get(originalCurrency) ?? originalCurrency;

      let displayAmount = originalAmount;
      let exchangeRate = 1;

      if (originalCurrency !== customerCurrency) {
        try {
          const converted = await convertAmount(originalAmount, originalCurrency, customerCurrency);
          displayAmount = converted.amount;
          exchangeRate = converted.rate;
        } catch {
          // fallback
        }
      }

      const displayPriceLabel =
        originalCurrency !== customerCurrency
          ? `${customerMeta.symbol}${displayAmount} (approx ${originalSymbol}${originalAmount})`
          : `${customerMeta.symbol}${displayAmount}`;

      const traderVisit = visitByTraderId.get(q.traderId) ?? null;
      const visitCompleted = traderVisit?.status === TraderSiteVisitStatus.COMPLETED;

      return {
        id: q.id,
        quoteId: q.id,
        siteVisitRequestId: visitCompleted ? null : (traderVisit?.id ?? null),
        jobId: q.jobId,
        isSiteVisitRequired: Boolean(traderVisit) && !visitCompleted,
        isSiteVisit: false,
        siteVisitFee: job.siteVisitFee != null ? money(job.siteVisitFee) : null,
        amount: displayAmount,
        quoteAmount: displayAmount,
        currencyCode: customerCurrency,
        currencySymbol: customerMeta.symbol,
        originalAmount,
        originalCurrencyCode: originalCurrency,
        originalCurrencySymbol: originalSymbol,
        exchangeRate,
        displayPriceLabel,
        notes: q.notes,
        estimatedDays: q.estimatedDays,
        status: q.status,
        selectionStatus: toDisplayStatus(selectionStatus),
        canAccept:
          (isOpen && q.status === QuoteStatus.PENDING) ||
          (isUnpaidPending && q.status === QuoteStatus.ACCEPTED),
        availableSlots: traderVisit
          ? traderVisit.slots.map((s) => ({
            id: s.id,
            date: formatSiteVisitSlotLabel(s.visitDate, s.startTime, s.endTime),
            isSelected: customerSlotIsSelected(traderVisit.status, s.isSelected),
          }))
          : [],
        requestedAt: q.requestedAt,
        createdAt: q.createdAt,
        trader: {
          id: q.trader.id,
          displayName: q.trader.businessName || q.trader.user.fullName,
          fullName: q.trader.user.fullName,
          profilePhotoUrl: q.trader.profilePhotoUrl ?? q.trader.user.profilePhotoUrl ?? null,
          avgRating: publicTraderRating(q.trader.avgRating, q.trader._count.ratingsReceived),
          reviewsCount: q.trader._count.ratingsReceived,
          topRated: q.trader.topRated,
          isVerified: q.trader.verificationStatus === 'VERIFIED',
          yearsExperience: q.trader.yearsExperience ?? 0,
          city: q.trader.city,
        },
      };
    })
  );

  const quotedTraderIds = new Set(quotes.map((q) => q.traderId));
  const siteVisitFeeAmount = job.siteVisitFee != null ? money(job.siteVisitFee) : null;
  const siteVisitOnlyItems = siteVisitRequests
    .filter((visit) => !quotedTraderIds.has(visit.traderId))
    .map((visit) => {
      const isVisitOpen =
        visit.status === TraderSiteVisitStatus.PENDING ||
        visit.status === TraderSiteVisitStatus.RESCHEDULE_REQUIRED;
      const selectionStatus = isUnpaidPending
        ? 'PAYMENT PENDING'
        : visit.status === TraderSiteVisitStatus.CONFIRMED
          ? 'SITE VISIT CONFIRMED'
          : visit.status === TraderSiteVisitStatus.COMPLETED
            ? 'SITE VISIT COMPLETED'
            : 'SITE VISIT REQUESTED';
      const displayPriceLabel =
        siteVisitFeeAmount != null
          ? `${customerMeta.symbol}${siteVisitFeeAmount}`
          : 'Site Visit';

      return {
        id: visit.id,
        quoteId: visit.id,
        siteVisitRequestId: visit.id,
        jobId: visit.jobId,
        isSiteVisitRequired: true,
        isSiteVisit: true,
        siteVisitFee: siteVisitFeeAmount,
        amount: null as number | null,
        quoteAmount: null as number | null,
        currencyCode: customerCurrency,
        currencySymbol: customerMeta.symbol,
        originalAmount: siteVisitFeeAmount ?? 0,
        originalCurrencyCode: customerCurrency,
        originalCurrencySymbol: customerMeta.symbol,
        exchangeRate: 1,
        displayPriceLabel,
        notes: null as string | null,
        estimatedDays: null as number | null,
        status:
          visit.status === TraderSiteVisitStatus.CONFIRMED ||
          visit.status === TraderSiteVisitStatus.COMPLETED
            ? 'ACCEPTED'
            : visit.status,
        selectionStatus,
        canAccept:
          (isOpen && isVisitOpen) ||
          (isUnpaidPending && visit.status !== TraderSiteVisitStatus.COMPLETED),
        availableSlots: visit.slots.map((s) => ({
          id: s.id,
          date: formatSiteVisitSlotLabel(s.visitDate, s.startTime, s.endTime),
          isSelected: customerSlotIsSelected(visit.status, s.isSelected),
        })),
        requestedAt: visit.createdAt,
        createdAt: visit.createdAt,
        trader: {
          id: visit.trader.id,
          displayName: visit.trader.businessName || visit.trader.user.fullName,
          fullName: visit.trader.user.fullName,
          profilePhotoUrl: visit.trader.profilePhotoUrl ?? visit.trader.user.profilePhotoUrl ?? null,
          avgRating: publicTraderRating(visit.trader.avgRating, visit.trader._count.ratingsReceived),
          reviewsCount: visit.trader._count.ratingsReceived,
          topRated: visit.trader.topRated,
          isVerified: visit.trader.verificationStatus === 'VERIFIED',
          yearsExperience: visit.trader.yearsExperience ?? 0,
          city: visit.trader.city,
        },
      };
    });

  const allItems = [...items, ...siteVisitOnlyItems];

  return {
    jobId: job.id,
    jobStatus: toDisplayStatus(job.status),
    assignedTraderId: job.traderId,
    awaitingTraderConfirmation: allItems.some(
      (i) => i.selectionStatus === 'PAYMENT PENDING' || i.selectionStatus === 'AWAITING TRADER CONFIRMATION'
    ),
    job: {
      id: job.id,
      jobRef: job.jobRef,
      title: job.title,
      description: job.description,
      status: toDisplayStatus(job.status),
      category: job.category,
      subcategory: job.subcategory,
    },
    quotes: allItems,
  };
};

/** Shared by Completed / Cancelled screens and the compact Job Details API. `expected` enforces the status. */
const buildCustomerJobView = async (
  customerId: string,
  jobId: string,
  expected?: 'COMPLETED' | 'CANCELLED'
) => {
  const job = await getOwnedJob(customerId, jobId);
  const cancelled =
    job.status === JobStatus.CANCELLED || job.booking?.status === BookingStatus.CANCELLED;
  const invoice = job.booking?.invoice ?? null;
  const review = job.booking?.ratingReview ?? null;
  const proofPhotos = job.photos.filter((p) => p.kind === JobPhotoKind.PROOF);
  const traderName =
    job.trader?.businessName || job.trader?.user?.fullName || 'Trader';
  const traderLocation = [job.trader?.city, job.trader?.country].filter(Boolean).join(', ');

  const [requests, lastCardPayment, activeDisputes, quotesCount] = await Promise.all([
    prisma.traderPaymentRequest.findMany({
      where: { jobId, status: { in: ['SENT', 'PAID'] } },
      select: {
        id: true,
        type: true,
        title: true,
        description: true,
        status: true,
        serviceCharge: true,
        materialsTotal: true,
        siteVisitFee: true,
        platformFee: true,
        platformFeeVat: true,
        vatAmount: true,
        totalAmount: true,
        currencyCode: true,
        cardBrand: true,
        cardLast4: true,
        paidAt: true,
        createdAt: true,
        invoice: { select: { id: true, invoiceNumber: true, status: true } },
      },
    }),
    invoice
      ? prisma.payment.findFirst({
        where: { invoiceId: invoice.id, status: 'COMPLETED' },
        orderBy: { paidAt: 'desc' },
        select: { id: true, cardBrand: true, cardLast4: true, paidAt: true },
      })
      : null,
    prisma.jobDispute.count({ where: { jobId, status: { in: ['OPEN', 'IN REVIEW'] } } }),
    prisma.quote.count({ where: { jobId } }),
  ]);

  const paymentRequested = customerHasFinalPaymentRequest({ paymentRequests: requests });
  // Completed screen only after the customer has paid (job status COMPLETED).
  const completedLike = job.status === JobStatus.COMPLETED;

  if (expected === 'COMPLETED' && !completedLike) {
    throw new BadRequestError('Job is not completed.');
  }
  if (expected === 'CANCELLED' && !cancelled) {
    throw new BadRequestError('Job is not cancelled.');
  }
  const kind = expected ?? (cancelled ? 'CANCELLED' : 'COMPLETED');
  const eventAt =
    kind === 'COMPLETED'
      ? (job.booking?.finishedAt ?? job.updatedAt)
      : (job.cancelledAt ?? job.updatedAt);

  const { isSiteVisit, jobType, jobTypeLabel } = resolveJobType(job);

  const hasPaymentRequests = requests.length > 0;
  const invoiceMatchesRequest = Boolean(invoice && requests.some((r) => r.invoice?.id === invoice.id));
  const upfrontInvoice = invoice && !invoiceMatchesRequest && invoice.status === InvoiceStatus.PAID ? invoice : null;
  const unpaidInvoice = invoice && !invoiceMatchesRequest && invoice.status === InvoiceStatus.UNPAID ? invoice : null;

  const fallbackPricingRule =
    !invoice &&
      !hasPaymentRequests &&
      (job.serviceCharge != null || (isSiteVisit && job.siteVisitFee != null))
      ? await resolvePricingRuleForJob({
        subcategoryId: job.subcategoryId,
        categoryId: job.categoryId,
      })
      : null;

  const invoiceData = invoice
    ? {
      serviceCharge: money(invoice.serviceCharge),
      siteVisitFee: money(invoice.siteVisitFee),
      platformFee: money(invoice.platformFee),
      platformFeeType: null as string | null,
      platformFeePercentage: null as number | null,
      platformFeeVat: money(invoice.platformFeeVat),
      traderVatAmount: money(invoice.traderVatAmount),
      traderVatRate: invoice.traderVatRate != null ? money(invoice.traderVatRate) : null,
      discount: round2(money(invoice.traderOfferDiscount) + money(invoice.promoDiscount)),
      tax: money(invoice.tax),
      totalAmount: money(invoice.totalAmount),
      isPaid: invoice.status === InvoiceStatus.PAID,
    }
    : (!hasPaymentRequests && (job.serviceCharge != null || (isSiteVisit && job.siteVisitFee != null)))
      ? (() => {
        const bd = computeInvoiceBreakdown({
          serviceCharge: isSiteVisit ? money(job.siteVisitFee ?? 0) : money(job.serviceCharge ?? 0),
          traderOfferDiscount: 0,
          siteVisitFee: isSiteVisit ? money(job.siteVisitFee ?? 0) : 0,
          isTraderVatRegistered: resolveIsTraderVatRegistered(job.trader),
          purpose: isSiteVisit ? 'SITE_VISIT_FEE' : 'SERVICE',
          currencyCode: job.offer?.currencyCode || 'EUR',
          pricingRule: fallbackPricingRule,
        });
        return {
          serviceCharge: bd.serviceCharge,
          siteVisitFee: bd.siteVisitFee,
          platformFee: bd.platformFee,
          platformFeeType: bd.platformFeeType as string | null,
          platformFeePercentage: bd.platformFeePercentage as number | null,
          platformFeeVat: bd.platformFeeVat,
          traderVatAmount: bd.traderVatAmount,
          traderVatRate: bd.traderVatRate as number | null,
          discount: 0,
          tax: bd.tax,
          totalAmount: bd.totalAmount,
          isPaid: false,
        };
      })()
      : null;

  const sum = (rows: typeof requests, pick: (r: (typeof requests)[number]) => Prisma.Decimal) =>
    rows.reduce((s, r) => s + money(pick(r)), 0);

  const isQuotedServiceInvoice = Boolean(
    invoice &&
    (money(invoice.platformFee) > 0 ||
      money(invoice.siteVisitFee) > 0 ||
      (job as any).quotes?.some((q: { status: string }) => q.status === 'ACCEPTED'))
  );

  const fullJobRequest = requests.find((r) => r.type === 'FULL_JOB');
  const isUpfrontPaidBooking = Boolean(
    invoice &&
    invoice.status === InvoiceStatus.PAID &&
    (!isSiteVisit || isQuotedServiceInvoice)
  );
  const isUpfrontFullCovered = Boolean(
    (upfrontInvoice || (isUpfrontPaidBooking && fullJobRequest)) &&
    (!isSiteVisit || isQuotedServiceInvoice) &&
    fullJobRequest
  );

  const nonFullMaterials = sum(
    requests.filter((r) => r.type !== 'FULL_JOB'),
    (r) => r.materialsTotal
  );
  const requestMaterialsNet = fullJobRequest
    ? round2(Math.max(money(fullJobRequest.materialsTotal), nonFullMaterials))
    : round2(sum(requests, (r) => r.materialsTotal));
  // Trader Job Materials is source of truth (net). Do not use scaled payment-request nets (€147 vs €150).
  const jobMaterialsNet = round2(
    (job.materials ?? []).reduce((s, m) => s + money(m.price), 0)
  );
  const materialsTotal = jobMaterialsNet > 0 ? jobMaterialsNet : requestMaterialsNet;

  const jobSiteVisitFee = isSiteVisit ? money(job.siteVisitFee ?? 0) : 0;
  const siteVisitSettled = isSiteVisitFeeSettled({
    siteVisitRequested: isSiteVisit,
    siteVisitFee: job.siteVisitFee,
    paymentRequests: requests,
    bookingInvoice: invoice,
  });

  // Site Visit Fee is charged at most ONCE per job — never sum across booking invoice + payment requests.
  const maxRequestSiteVisit = requests.reduce(
    (max, r) => Math.max(max, money(r.siteVisitFee)),
    0
  );
  const siteVisitFeePart = siteVisitSettled
    ? 0
    : round2(
        Math.max(
          invoice ? money(invoice.siteVisitFee) : 0,
          maxRequestSiteVisit,
          jobSiteVisitFee,
          upfrontInvoice && isSiteVisit && !isQuotedServiceInvoice
            ? money(upfrontInvoice.serviceCharge)
            : 0,
          !invoice && isSiteVisit && invoiceData ? invoiceData.siteVisitFee : 0
        )
      );

  const nonFullServiceFee = sum(
    requests.filter((r) => r.type !== 'FULL_JOB'),
    (r) => r.serviceCharge
  );
  const serviceFee = hasPaymentRequests
    ? (isUpfrontFullCovered
      ? round2(
        money(invoice?.serviceCharge ?? fullJobRequest?.serviceCharge) ||
        nonFullServiceFee
      )
      : round2(
        sum(requests, (r) => r.serviceCharge) +
        (upfrontInvoice && (!isSiteVisit || isQuotedServiceInvoice)
          ? money(upfrontInvoice.serviceCharge)
          : 0)
      ))
    : round2(invoiceData ? invoiceData.serviceCharge : 0);

  // Platform Fee is flat €10.00 (+VAT) per job — deduplicate across requests and booking invoice
  const processingFee = (hasPaymentRequests || invoice)
    ? Math.max(
      invoice ? money(invoice.platformFee) : 0,
      ...requests.map((r) => money(r.platformFee))
    )
    : (invoiceData ? invoiceData.platformFee : 0);

  const discount = invoice
    ? round2(money(invoice.traderOfferDiscount) + money(invoice.promoDiscount))
    : (invoiceData ? invoiceData.discount : 0);

  // Paid / settled visit rows must not stack VAT or totals again on the service invoice.
  const isDuplicateSiteVisitReq = (r: (typeof requests)[number]) =>
    r.type === 'SITE_VISIT_FEE' &&
    (siteVisitSettled ||
      Boolean(
        invoice &&
          invoice.status === InvoiceStatus.PAID &&
          (money(invoice.siteVisitFee) > 0 || !isQuotedServiceInvoice)
      ));
  const nonDuplicateRequests = requests.filter((r) => !isDuplicateSiteVisitReq(r));

  const vatAmount = hasPaymentRequests
    ? (isUpfrontFullCovered
      ? round2(
        Math.max(
          money(fullJobRequest?.vatAmount),
          round2(
            money(invoice?.tax) +
            sum(nonDuplicateRequests.filter((r) => r.type !== 'FULL_JOB'), (r) => r.vatAmount)
          )
        )
      )
      : round2(sum(nonDuplicateRequests, (r) => r.vatAmount) + (upfrontInvoice ? money(upfrontInvoice.tax) : 0)))
    : round2(invoice ? money(invoice.tax) : (invoiceData ? invoiceData.tax : 0));

  const paidRequests = requests.filter((r) => r.status === 'PAID');
  const sentRequests = requests.filter((r) => r.status === 'SENT');

  const paidBookingAmount =
    invoice && invoice.status === InvoiceStatus.PAID && (Boolean(upfrontInvoice) || isUpfrontFullCovered || !hasPaymentRequests)
      ? money(invoice.totalAmount)
      : 0;
  const unpaidBookingAmount =
    invoice && invoice.status === InvoiceStatus.UNPAID && (Boolean(unpaidInvoice) || !hasPaymentRequests)
      ? money(invoice.totalAmount)
      : 0;

  const totalPaid = round2(
    paidBookingAmount +
    sum(
      paidRequests.filter(
        (r) => !(isUpfrontFullCovered && r.type === 'FULL_JOB') && !isDuplicateSiteVisitReq(r)
      ),
      (r) => r.totalAmount
    )
  );
  const amountDue = round2(
    unpaidBookingAmount +
    sum(
      sentRequests.filter(
        (r) => !(isUpfrontFullCovered && r.type === 'FULL_JOB') && !isDuplicateSiteVisitReq(r)
      ),
      (r) => r.totalAmount
    )
  );
  const vatBase = serviceFee + materialsTotal + processingFee - discount;
  const vatPercentage = vatBase > 0 ? round2((vatAmount / vatBase) * 100) : 0;

  let paymentStatus = 'UNPAID';
  if (invoice?.status === InvoiceStatus.REFUNDED) paymentStatus = 'REFUNDED';
  else if (amountDue > 0) paymentStatus = cancelled ? 'CANCELLED' : 'PENDING';
  else if (totalPaid > 0) paymentStatus = 'PAID';
  else if (cancelled) paymentStatus = 'CANCELLED';
  else if (isAwaitingUpfrontPayment(job)) paymentStatus = 'PENDING';

  const card =
    [
      lastCardPayment && { brand: lastCardPayment.cardBrand, last4: lastCardPayment.cardLast4, at: lastCardPayment.paidAt },
      ...paidRequests.map((r) => ({ brand: r.cardBrand, last4: r.cardLast4, at: r.paidAt })),
    ]
      .filter((c): c is { brand: string | null; last4: string | null; at: Date | null } => Boolean(c?.last4))
      .sort((a, b) => (b.at?.getTime() ?? 0) - (a.at?.getTime() ?? 0))[0] ?? null;

  const currencyCode = invoice?.currencyCode ?? requests[0]?.currencyCode ?? 'EUR';
  const currencySymbol = (await getCurrencyMeta(currencyCode)).symbol;

  const startedAt = job.booking?.arrivedAt ?? null;
  const finishedAt = job.booking?.finishedAt ?? null;
  const durationMinutes =
    startedAt && finishedAt ? Math.max(Math.round((finishedAt.getTime() - startedAt.getTime()) / 60000), 0) : null;
  const finished = Boolean(finishedAt) || job.status === JobStatus.COMPLETED;
  const canReview =
    kind === 'COMPLETED' && finished && Boolean(job.trader) && !review && !cancelled;
  const showPendingRating = canReview;

  const categoryLabel = (
    job.subcategory?.name ||
    job.category?.name ||
    'SERVICE'
  ).toUpperCase();

  const hasPendingPartial = requests.some(
    (r) => r.type === 'PARTIAL' && r.status === 'SENT'
  );
  const pendingPartialRequest = requests.find((r) => r.type === 'PARTIAL' && r.status === 'SENT');

  const upfrontPaidPayments =
    upfrontInvoice && upfrontInvoice.payments
      ? upfrontInvoice.payments
        .filter((p) => p.status === 'COMPLETED' || p.paidAt != null)
        .map((p) => {
          const amt = money(p.amount);
          const paidDate = p.paidAt ?? p.createdAt;
          return {
            id: p.id,
            transactionId: p.transactionRef || `TXN-${p.id.replace(/-/g, '').slice(-6).toUpperCase()}`,
            type: 'UPFRONT',
            title: isSiteVisit ? 'Site Visit Fee' : 'Booking Deposit',
            description: isSiteVisit ? 'Upfront site visit confirmation fee' : 'Initial booking payment',
            amount: amt,
            currencyCode: p.currencyCode || currencyCode,
            currencySymbol,
            formattedAmount: `${currencySymbol}${amt.toFixed(2)}`,
            status: 'CONFIRMED',
            paidAt: paidDate,
            confirmedAt: paidDate,
            confirmedDateLabel: paidDate ? `Confirmed on ${formatDisplayDay(paidDate)}` : null,
            cardBrand: p.cardBrand,
            cardLast4: p.cardLast4,
          };
        })
      : [];

  const requestConfirmedPayments = paidRequests
    .filter((r) => !isDuplicateSiteVisitReq(r))
    .map((r) => {
      const amt = money(r.totalAmount);
      const paidDate = r.paidAt ?? r.createdAt;
      return {
        id: r.id,
        transactionId: `TXN-${r.id.replace(/-/g, '').slice(-6).toUpperCase()}`,
        type: r.type,
        title: r.title?.trim() || r.description?.trim() || (r.type === 'PARTIAL' ? 'Installment Payment' : 'Payment'),
        description: r.description,
        amount: amt,
        currencyCode: r.currencyCode,
        currencySymbol,
        formattedAmount: `${currencySymbol}${amt.toFixed(2)}`,
        status: 'CONFIRMED',
        paidAt: paidDate,
        confirmedAt: paidDate,
        confirmedDateLabel: paidDate ? `Confirmed on ${formatDisplayDay(paidDate)}` : null,
        cardBrand: r.cardBrand,
        cardLast4: r.cardLast4,
      };
    });

  const confirmedPayments = [...upfrontPaidPayments, ...requestConfirmedPayments];

  const canReschedule =
    !cancelled &&
    job.status !== JobStatus.COMPLETED &&
    job.status !== JobStatus.DRAFT &&
    job.status !== JobStatus.PAYMENT_PENDING &&
    !startedAt &&
    !finished;

  const hasAcceptedQuote = ((job as any).quotes ?? []).some(
    (q: { status: string }) => q.status === 'ACCEPTED'
  );
  const isAwaitingQuoteAcceptance =
    !hasAcceptedQuote &&
    !hasPaymentRequests &&
    !invoice &&
    (job.quoteType === 'REMOTE' ||
      job.quoteType === 'ONSITE' ||
      job.status === JobStatus.QUOTED ||
      quotesCount > 0);

  const quoteEstimateAmount = (job as any).quotes?.[0] ? money((job as any).quotes[0].quotedAmount) : null;
  const computedTotal = round2(serviceFee + materialsTotal + (isSiteVisit ? siteVisitFeePart : 0) + processingFee + vatAmount - discount);
  const totalAmount = isAwaitingQuoteAcceptance
    ? 0
    : round2(totalPaid + amountDue) ||
    (computedTotal > 0 ? computedTotal : null) ||
    quoteEstimateAmount ||
    0;
  const formatCur = (amt: number) => {
    const isNegative = amt < 0;
    const abs = Math.abs(amt);
    return `${isNegative ? '-' : ''}${currencySymbol} ${abs.toFixed(2)}`;
  };

  const showSiteVisitAsService =
    isSiteVisit &&
    !hasPaymentRequests &&
    !isQuotedServiceInvoice &&
    siteVisitFeePart === 0 &&
    processingFee === 0;
  // Full job Payment Summary (same idea as Installment): show live materials + site visit nets.
  // Do not hide the visit line on Job Details while total still includes it.
  let shownSiteVisitFee =
    jobSiteVisitFee > 0 ? jobSiteVisitFee : siteVisitFeePart > 0 ? siteVisitFeePart : 0;

  const isGbpJob = currencyCode.toUpperCase() === 'GBP';
  const defaultServiceVatPct = isGbpJob
    ? Number(getPlatformSetting('pricing.vat.uk_standard_rate') ?? 20)
    : Number(getPlatformSetting('pricing.vat.trader_standard_rate') ?? 13.5);
  const defaultFeeVatPct = isGbpJob
    ? Number(getPlatformSetting('pricing.vat.uk_standard_rate') ?? 20)
    : Number(getPlatformSetting('pricing.vat.platform_fee_rate') ?? 23);

  const invFeeVat = invoice ? money(invoice.platformFeeVat) : (invoiceData ? invoiceData.platformFeeVat ?? 0 : 0);
  const invTraderDiscount = invoice ? money(invoice.traderOfferDiscount) : 0;
  const invPromoDiscount = invoice ? money(invoice.promoDiscount) : 0;

  // Canonical trader VAT on Base + Materials + Site Visit (matches Installment Payments).
  const summaryPricingRule = await resolvePricingRuleForJob({
    subcategoryId: job.subcategoryId,
    categoryId: job.categoryId,
  });
  const summaryBd = computeInvoiceBreakdown({
    serviceCharge: serviceFee,
    traderOfferDiscount: invTraderDiscount,
    promoDiscount: invPromoDiscount,
    materialsTotal,
    siteVisitFee: shownSiteVisitFee,
    isTraderVatRegistered: resolveIsTraderVatRegistered(job.trader),
    currencyCode,
    pricingRule: summaryPricingRule,
  });
  let invTraderVat = summaryBd.traderVatAmount;

  const invTraderVatPct = resolveDisplayedTraderVatPercent({
    storedRate: summaryBd.traderVatRate,
    vatAmount: invTraderVat,
    taxableBase: round2(Math.max(0, serviceFee - invTraderDiscount) + materialsTotal + shownSiteVisitFee),
    standardPercent: defaultServiceVatPct,
  });
  const resolvedFeeMeta = resolvePlatformFeeDisplayMeta(job);
  const feeTypeForLabel =
    invoiceData?.platformFeeType ?? resolvedFeeMeta.platformFeeType;
  const feePct =
    feeTypeForLabel === 'FIXED'
      ? null
      : invoiceData?.platformFeePercentage != null
        ? invoiceData.platformFeePercentage
        : resolvedFeeMeta.platformFeePercentage != null
          ? resolvedFeeMeta.platformFeePercentage
          : processingFee > 0 && serviceFee - discount > 0
            ? round2((processingFee / (serviceFee - discount)) * 100)
            : null;

  // Prefer invoice platform fee when present; otherwise use category breakdown (Installment-style).
  const summaryPlatformFee = processingFee > 0 ? processingFee : summaryBd.platformFee;
  const summaryPlatformFeeVat = processingFee > 0 ? invFeeVat : summaryBd.platformFeeVat;
  const summaryLineTotal = round2(
    Math.max(0, serviceFee - invTraderDiscount) +
      materialsTotal +
      shownSiteVisitFee +
      invTraderVat +
      summaryPlatformFee +
      summaryPlatformFeeVat -
      invPromoDiscount
  );

  const paymentSummaryList = isAwaitingQuoteAcceptance
    ? []
    : buildCustomerPaymentSummaryList({
      serviceFee,
      serviceLabel: showSiteVisitAsService ? 'Site Visit Fee' : 'Service Fee',
      traderDiscount: invTraderDiscount,
      materialsTotal,
      materials: (job.materials ?? []).map((m) => ({
        name: m.name,
        description: m.detail ?? '',
        price: formatCur(money(m.price)),
      })),
      siteVisitFee: shownSiteVisitFee,
      promoDiscount: invPromoDiscount,
      discount,
      platformFee: summaryPlatformFee,
      platformFeeType: feeTypeForLabel,
      platformFeePercentage: feePct,
      currencySymbol,
      traderVatAmount: invTraderVat,
      traderVatPercent: invTraderVatPct,
      platformFeeVat: summaryPlatformFeeVat,
      platformFeeVatPercent: defaultFeeVatPct,
      totalVat: round2(invTraderVat + summaryPlatformFeeVat),
      formatCur,
    });

  if (!isAwaitingQuoteAcceptance && paymentSummaryList.length === 0 && quoteEstimateAmount != null) {
    paymentSummaryList.push({
      label: 'Quotation',
      amount: formatCur(quoteEstimateAmount),
      isSubTotal: false,
    });
  }

  // Milestone M2+: Job Details Payment Summary shows only the current due stage.
  // FULL / materials / completed history stay on the existing combined totals.
  const acceptedMilestoneQuote = ((job as any).quotes ?? []).find(
    (q: { status: string; paymentType?: string | null }) =>
      q.status === 'ACCEPTED' && String(q.paymentType ?? '').toUpperCase() === 'MILESTONE'
  );
  const pendingMilestoneStage =
    acceptedMilestoneQuote && kind !== 'COMPLETED' && !cancelled
      ? sentRequests.find(
          (r) =>
            r.type === 'PARTIAL' &&
            money(r.materialsTotal) <= 0 &&
            money(r.serviceCharge) > 0
        ) ?? null
      : null;

  let displayServiceFee = serviceFee;
  let displayMaterialsTotal = materialsTotal;
  let displaySiteVisitFee = shownSiteVisitFee;
  let displayPlatformFee = summaryPlatformFee;
  let displayTraderVat = invTraderVat;
  let displayFeeVat = summaryPlatformFeeVat;
  let displayDiscount = discount;
  let displayTraderDiscount = invTraderDiscount;
  let displayPromoDiscount = invPromoDiscount;
  let displayVatAmount = round2(invTraderVat + summaryPlatformFeeVat);
  let displayVatPercentage = vatPercentage;
  // Keep Total Amount equal to visible Payment Summary rows (not a hidden visit/materials remnant).
  let displayTotalAmount =
    !isAwaitingQuoteAcceptance && summaryLineTotal > 0 ? summaryLineTotal : totalAmount;
  if (pendingMilestoneStage) {
    displayServiceFee = money(pendingMilestoneStage.serviceCharge);
    displayMaterialsTotal = money(pendingMilestoneStage.materialsTotal);
    displaySiteVisitFee = money(pendingMilestoneStage.siteVisitFee);
    displayPlatformFee = money(pendingMilestoneStage.platformFee);
    displayFeeVat = money(pendingMilestoneStage.platformFeeVat);
    displayTraderVat = round2(Math.max(0, money(pendingMilestoneStage.vatAmount) - displayFeeVat));
    displayDiscount = 0;
    displayTraderDiscount = 0;
    displayPromoDiscount = 0;
    displayVatAmount = money(pendingMilestoneStage.vatAmount);
    displayVatPercentage =
      displayServiceFee > 0 ? round2((displayVatAmount / displayServiceFee) * 100) : 0;
    displayTotalAmount = money(pendingMilestoneStage.totalAmount);
    paymentSummaryList.length = 0;
    paymentSummaryList.push(
      ...buildCustomerPaymentSummaryList({
        serviceFee: displayServiceFee,
        materialsTotal: displayMaterialsTotal,
        siteVisitFee: displaySiteVisitFee,
        platformFee: displayPlatformFee,
        platformFeeType: feeTypeForLabel,
        platformFeePercentage: feeTypeForLabel === 'FIXED' ? null : feePct,
        currencySymbol,
        traderVatAmount: displayTraderVat,
        traderVatPercent: invTraderVatPct,
        platformFeeVat: displayFeeVat,
        platformFeeVatPercent: defaultFeeVatPct,
        totalVat: displayVatAmount,
        formatCur,
      })
    );
  }

  const activeSiteVisit =
    ((job as any).siteVisitRequests ?? []).find((v: any) => v.status !== 'CANCELLED') ?? null;
  const hasPendingSiteVisit = Boolean(activeSiteVisit && activeSiteVisit.status === 'PENDING');
  const isRescheduleSiteVisit = Boolean(
    activeSiteVisit && activeSiteVisit.status === 'RESCHEDULE_REQUIRED'
  );
  const effectiveQuotesCount = Math.max(
    quotesCount,
    ((job as any).siteVisitRequests ?? []).filter((v: any) => v.status !== 'CANCELLED').length
  );

  const isDirectOpen = job.traderId != null && job.status === JobStatus.PUBLISHED;
  const hasQuotes =
    (!job.traderId || isDirectOpen) &&
    effectiveQuotesCount > 0 &&
    (job.status === JobStatus.PUBLISHED || job.status === JobStatus.QUOTED);
  const acceptedQuote =
    ((job as any).quotes ?? []).find((q: { id: string; status: string }) => q.status === 'ACCEPTED') ??
    null;
  const isPaymentCompleted = paymentStatus === 'PAID' || job.status === JobStatus.COMPLETED;
  const isQuotedPendingPayment =
    !cancelled &&
    ((!isPaymentCompleted && (hasQuotes || effectiveQuotesCount > 0)) ||
      (hasQuotes && !acceptedQuote));
  const isQuotationAccepted =
    !cancelled &&
    !showPendingRating &&
    !hasPendingPartial &&
    !(finished && !paymentRequested && job.status === JobStatus.PAYMENT_PENDING) &&
    job.quoteType !== 'FIXED' &&
    (job.status === JobStatus.QUOTED ||
      job.status === JobStatus.PUBLISHED ||
      job.status === JobStatus.PAYMENT_PENDING ||
      job.status === JobStatus.ACCEPTED ||
      job.status === JobStatus.SCHEDULED) &&
    Boolean(acceptedQuote) &&
    isPaymentCompleted;
  const effectiveQuoteId =
    acceptedQuote?.id ??
    (isRescheduleSiteVisit || activeSiteVisit?.status === 'CONFIRMED'
      ? activeSiteVisit.id
      : null);

  const view = {
    id: job.id,
    jobRef: job.jobRef ? (job.jobRef.startsWith('#') ? job.jobRef : `#${job.jobRef}`) : null,
    title: job.title,
    description: job.description,
    category: categoryLabel,
    jobType,
    jobTypeLabel,
    isSiteVisit,
    canReschedule,
    photos: job.photos.filter((p) => p.kind !== JobPhotoKind.PROOF).map((p) => p.photoUrl),
    status: toDisplayStatus(
      cancelled
        ? JobStatus.CANCELLED
        : showPendingRating
          ? 'PENDING_RATING'
          : hasPendingPartial
            ? 'PARTIAL_PAYMENT'
            : finished && !paymentRequested && job.status === JobStatus.PAYMENT_PENDING
              ? 'WORK_COMPLETED'
              : isQuotationAccepted
                ? 'QUOTATION_ACCEPTED'
                : (hasPendingSiteVisit || effectiveQuotesCount > 0) && job.status === JobStatus.PUBLISHED
                  ? JobStatus.QUOTED
                  : job.status
    ),
    statusBadge: showPendingRating
      ? 'Pending Rating'
      : isQuotationAccepted
        ? 'Quotation Accepted'
        : customerStatusBadgeFor(
          job.status,
          job.booking?.status ?? null,
          job.booking?.finishedAt ?? null,
          { paymentRequested, hasPendingPartial }
        ),
    hasPendingPartial,
    isPartPayment: requests.some((r) => r.type === 'PARTIAL'),
    flowType: hasPendingPartial
      ? 'INSTALLMENT_PAYMENT'
      : isQuotedPendingPayment
        ? 'QUOTED'
        : '',
    hasQuotes,
    quotesCount: effectiveQuotesCount,
    quoteId: effectiveQuoteId,
    quoteAmount: quoteEstimateAmount,
    quotes: ((job as any).quotes ?? []).map((q: any) => ({
      id: q.id,
      quoteId: q.id,
      amount: money(q.quotedAmount),
      currencyCode: q.currencyCode,
      status: q.status,
      notes: q.notes,
      createdAt: q.createdAt,
      trader: q.trader
        ? {
          id: q.trader.id,
          displayName: q.trader.businessName || q.trader.user?.fullName,
          fullName: q.trader.user?.fullName,
          profilePhotoUrl: q.trader.profilePhotoUrl ?? q.trader.user?.profilePhotoUrl ?? null,
          avgRating: publicTraderRating(q.trader.avgRating, q.trader._count?.ratingsReceived),
        }
        : null,
    })),
    completedAt: kind === 'COMPLETED' ? eventAt : null,
    cancelledAt: kind === 'CANCELLED' ? eventAt : null,
    cancellationReason: kind === 'CANCELLED' ? job.cancellationReason : null,
    formattedCompletedDate: formatOutcomeDateLabel(eventAt, kind),
    startedAt,
    durationMinutes,
    /** Customer-entered estimate from Post Job (e.g. "2-3 hours"). */
    ...(() => {
      const durationLabel = resolveStoredDurationLabel(job);
      return {
        estimatedDuration: durationLabel,
        durationLabel,
        duration: durationLabel,
      };
    })(),
    /** Appointment the job was booked for (header date/time). */
    scheduledDate: job.booking?.scheduledDate ?? job.scheduledDate,
    timeSlot: job.timeSlot,
    address: {
      fullAddress: job.addressLine || (job.address ? formatAddressLine(job.address) : job.addressLine),
      city: job.city || (job.address?.city ?? job.city),
      county: job.address ? jobServiceAddress(job, job.address).county : null,
      eircode: job.address ? jobServiceAddress(job, job.address).eircode : job.postcode,
      latitude: job.latitude ?? job.address?.latitude ?? null,
      longitude: job.longitude ?? job.address?.longitude ?? null,
      mapImageUrl: job.address?.mapImageUrl ?? null,
    },
    trader: job.trader
      ? {
        id: job.trader.id,
        name: traderName,
        location: traderLocation || job.city || '',
        avatar: job.trader.profilePhotoUrl || job.trader.user?.profilePhotoUrl || null,
        rating: publicTraderRating(job.trader.avgRating, job.trader._count.ratingsReceived),
        reviewsCount: job.trader._count.ratingsReceived,
        isVerified: job.trader.verificationStatus === 'VERIFIED',
        conversationId: job.id,
      }
      : null,
    review: review
      ? {
        rating: review.stars,
        tags: review.tags ?? [],
        comment: review.review,
        createdAt: review.createdAt,
      }
      : null,
    completionPhotos: proofPhotos.map((p) => p.photoUrl),
    totalAmount: displayTotalAmount,
    formattedTotalAmount: formatCur(displayTotalAmount),
    paymentSummary: {
      serviceFee: isAwaitingQuoteAcceptance
        ? 0
        : pendingMilestoneStage
          ? displayServiceFee
          : showSiteVisitAsService
            ? 0
            : displayServiceFee,
      traderDiscount: isAwaitingQuoteAcceptance ? 0 : displayTraderDiscount,
      materialsTotal: isAwaitingQuoteAcceptance ? 0 : displayMaterialsTotal,
      siteVisitFee: isAwaitingQuoteAcceptance
        ? 0
        : pendingMilestoneStage
          ? displaySiteVisitFee
          : showSiteVisitAsService && displaySiteVisitFee <= 0
            ? displayServiceFee
            : displaySiteVisitFee,
      traderVat: isAwaitingQuoteAcceptance ? 0 : displayTraderVat,
      traderSubtotal: isAwaitingQuoteAcceptance
        ? 0
        : round2(
          Math.max(0, displayServiceFee - displayTraderDiscount) +
          displayMaterialsTotal +
          displaySiteVisitFee +
          displayTraderVat
        ),
      processingFee: isAwaitingQuoteAcceptance ? 0 : displayPlatformFee,
      vatOnPlatformFee: isAwaitingQuoteAcceptance ? 0 : displayFeeVat,
      platformFeeVat: isAwaitingQuoteAcceptance ? 0 : displayFeeVat,
      promoDiscount: isAwaitingQuoteAcceptance ? 0 : displayPromoDiscount,
      discount: isAwaitingQuoteAcceptance ? 0 : displayDiscount,
      vatPercentage: isAwaitingQuoteAcceptance ? 0 : displayVatPercentage,
      vatAmount: isAwaitingQuoteAcceptance ? 0 : displayVatAmount,
      totalPaid,
      amountDue,
      totalAmount: displayTotalAmount,
      formattedTotalAmount: formatCur(displayTotalAmount),
      paymentStatus,
      currencyCode,
      currencySymbol,
      cardBrand: card?.brand ?? null,
      cardLast4: card?.last4 ?? null,
      /** Legacy keys — same values as serviceFee / processingFee / -discount / billed total. */
      baseRate: isAwaitingQuoteAcceptance
        ? 0
        : pendingMilestoneStage
          ? displayServiceFee
          : showSiteVisitAsService
            ? 0
            : displayServiceFee,
      platformFee: isAwaitingQuoteAcceptance ? 0 : displayPlatformFee,
      offerApplied: !isAwaitingQuoteAcceptance && displayDiscount > 0 ? -displayDiscount : 0,
      netPayout: displayTotalAmount,
      confirmedPayments,
    },
    paymentSummaryList,
    confirmedPayments,
    ...(() => {
      const pendingSentRequest =
        pendingPartialRequest ??
        sentRequests.find((r) => r.invoice && r.invoice.status !== InvoiceStatus.PAID) ??
        sentRequests[0] ??
        null;
      return {
        invoiceId: pendingSentRequest?.invoice?.id ?? invoice?.id ?? null,
        invoiceNumber: pendingSentRequest?.invoice?.invoiceNumber ?? invoice?.invoiceNumber ?? null,
      };
    })(),
    downloadUrl: finished && job.traderId ? `/jobs/${job.id}/invoice/download` : null,
    invoiceUrl: finished && job.traderId ? `/jobs/${job.id}/invoice/download` : null,
    receiptUrl: lastCardPayment ? `/payments/${lastCardPayment.id}/receipt` : null,
    canReview,
    completionConfirmedAt: job.booking?.customerConfirmedAt ?? null,
    canConfirmCompletion:
      kind === 'COMPLETED' && finished && Boolean(job.booking) && !job.booking?.customerConfirmedAt && activeDisputes === 0,
    /** Whether the customer can cancel this job (no payment made yet). */
    canCancel: !cancelled && !finished && totalPaid === 0,
  };
  return { job, view };
};

/** Completed / cancelled history screens for customer app. */
export const getJobOutcomeDetail = async (
  customerId: string,
  jobId: string,
  expected: 'COMPLETED' | 'CANCELLED'
) => {
  const { view } = await buildCustomerJobView(customerId, jobId, expected);
  await markCustomerJobViewed(jobId);
  return view;
};

const SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** Dedicated Payment Summary screen — same numbers as Job Details, separate endpoint. */
export const getCustomerPaymentSummary = async (customerId: string, jobId: string) => {
  const { job, view } = await buildCustomerJobView(customerId, jobId);
  const invoiceId = view.invoiceId ?? job.booking?.invoice?.id ?? null;
  return {
    jobId: view.id,
    jobRef: view.jobRef,
    title: view.title,
    status: view.status,
    statusLabel: view.statusBadge,
    invoiceId,
    canPay: Boolean(
      view.hasPendingPartial && invoiceId && Number(view.paymentSummary?.amountDue ?? 0) > 0.001
    ),
    hasPendingPartial: view.hasPendingPartial,
    isPartPayment: view.isPartPayment,
    flowType: view.flowType,
    totalAmount: view.totalAmount,
    formattedTotalAmount: view.formattedTotalAmount,
    paymentSummary: view.paymentSummary,
    paymentSummaryList: view.paymentSummaryList,
    currencyCode: view.paymentSummary?.currencyCode ?? null,
    currencySymbol: view.paymentSummary?.currencySymbol ?? null,
  };
};

/** Compact Job Details screen (any status) — only the fields the screen renders. */
export const getJobDetailsSummary = async (customerId: string, jobId: string) => {
  const { job, view } = await buildCustomerJobView(customerId, jobId);
  await markCustomerJobViewed(jobId);
  const dateAt = view.scheduledDate;

  return {
    jobId: view.id,
    jobRef: view.jobRef,
    title: view.title,
    description: view.description,
    status: view.status,
    statusLabel: view.statusBadge,
    invoiceId: view.invoiceId ?? job.booking?.invoice?.id ?? null,
    canPay: Boolean(
      view.hasPendingPartial &&
        (view.invoiceId ?? job.booking?.invoice?.id) &&
        Number(view.paymentSummary?.amountDue ?? 0) > 0.001
    ),
    jobType: view.jobType,
    jobTypeLabel: view.jobTypeLabel,
    isSiteVisit: view.isSiteVisit,
    canReschedule: view.canReschedule,
    date: dateAt
      ? `${SHORT_MONTHS[dateAt.getMonth()]} ${dateAt.getDate()}${view.timeSlot ? `, ${view.timeSlot}` : ''}`
      : null,
    dateAt,
    estimatedDuration: view.estimatedDuration,
    category: [job.category?.name, job.subcategory?.name].filter(Boolean).join(' / ') || null,
    /** Customer post-job photos (excludes trader work-proof). */
    mediaUrls: view.photos,
    /** Trader work-proof URLs from Submit & Next — full list, not just the first. */
    photoUrls: view.completionPhotos,
    completionPhotos: view.completionPhotos,
    /** Alias for mobile: all trader-uploaded job media (PROOF). Never null — empty array if none. */
    traderMediaUrls: view.completionPhotos ?? [],
    provider: view.trader
      ? {
        id: view.trader.id,
        name: view.trader.name,
        role: job.subcategory?.name || job.category?.name || null,
        profilePhotoUrl: view.trader.avatar,
        rating: view.trader.rating,
        reviewsCount: view.trader.reviewsCount,
        isVerified: view.trader.isVerified,
      }
      : null,
    serviceAddress: {
      address: view.address.fullAddress,
      lat: view.address.latitude,
      lng: view.address.longitude,
      mapImageUrl: view.address.mapImageUrl,
    },
    totalAmount: view.totalAmount,
    formattedTotalAmount: view.formattedTotalAmount,
    paymentSummary: view.paymentSummary,
    paymentSummaryList: view.paymentSummaryList,
    isPartPayment: view.isPartPayment,
    hasPendingPartial: view.hasPendingPartial,
    flowType: view.flowType,
    hasQuotes: view.hasQuotes,
    quotesCount: view.quotesCount,
    quoteId: view.quoteId,
    quoteAmount: view.quoteAmount,
    quotes: view.quotes,
    downloadUrl: view.downloadUrl,
    receiptUrl: view.receiptUrl,
    canReview: view.canReview,
    canCancel: view.canCancel,
    timeSlot: view.timeSlot,
    timeSlotConfig: resolveTimeSlotConfig(
      job.subcategory?.name,
      job.category?.name,
      job.timeSlot
    ).timeSlotConfig,
    timeSlotOptions: resolveTimeSlotConfig(
      job.subcategory?.name,
      job.category?.name,
      job.timeSlot
    ).timeSlotOptions,
    fixedTimeSlotLabel: resolveTimeSlotConfig(
      job.subcategory?.name,
      job.category?.name,
      job.timeSlot
    ).fixedTimeSlotLabel,
    phoneNumber: job.phoneNumber ?? null,
    additionalPhone: job.phoneNumber ?? null,
    additionalName: job.additionalName ?? null,
  };
};

export const updateJob = async (customerId: string, jobId: string, input: UpdateJobInput) => {
  const existing = await getOwnedJob(customerId, jobId);
  assertJobDetailsEditable(existing);

  if (input.categoryId) {
    const category = await prisma.category.findUnique({ where: { id: input.categoryId } });
    if (!category) throw new NotFoundError('Category not found.');
  }

  const categoryId = input.categoryId ?? existing.categoryId;
  let nextQaFormSchema: unknown = existing.subcategory?.qaFormSchema;
  if (input.subcategoryId) {
    const subcategory = await prisma.subcategory.findFirst({
      where: { id: input.subcategoryId, categoryId },
    });
    if (!subcategory) throw new BadRequestError('Subcategory does not belong to the category.');
    nextQaFormSchema = subcategory.qaFormSchema;
  } else if (input.subcategoryId === null) {
    nextQaFormSchema = null;
  }

  // Answers belong to one sub-category form — reset them when the form changes without new answers.
  const subcategoryChanged =
    input.subcategoryId !== undefined && input.subcategoryId !== existing.subcategoryId;
  let nextQaFormAnswers: Prisma.InputJsonValue | typeof Prisma.JsonNull | undefined;
  if (input.qaFormAnswers === null) {
    nextQaFormAnswers = Prisma.JsonNull;
  } else if (input.qaFormAnswers !== undefined) {
    nextQaFormAnswers = normalizeQaFormAnswers(nextQaFormSchema, input.qaFormAnswers);
  } else if (subcategoryChanged) {
    nextQaFormAnswers = {};
  }

  if (input.traderId) {
    const trader = await prisma.trader.findUnique({ where: { id: input.traderId } });
    if (!trader) throw new NotFoundError('Trader not found.');
  }

  const siteVisitIntentOnUpdate = resolveSiteVisitIntent({
    quoteType: input.quoteType,
    siteVisitRequested: input.siteVisitRequested,
    siteVisit: (input as { siteVisit?: boolean }).siteVisit,
    isSiteVisit: (input as { isSiteVisit?: boolean }).isSiteVisit,
  });
  const nextQuoteType =
    input.quoteType !== undefined || siteVisitIntentOnUpdate
      ? siteVisitIntentOnUpdate
        ? JobQuoteType.ONSITE
        : input.quoteType
      : undefined;
  const nextSiteVisitRequested =
    input.siteVisitRequested !== undefined ||
      (input as { siteVisit?: boolean }).siteVisit !== undefined ||
      (input as { isSiteVisit?: boolean }).isSiteVisit !== undefined ||
      siteVisitIntentOnUpdate
      ? Boolean(siteVisitIntentOnUpdate || nextQuoteType === JobQuoteType.ONSITE)
      : undefined;

  const nextScheduledDate =
    input.scheduledDate === undefined ? existing.scheduledDate : input.scheduledDate;
  const nextTimeSlot = input.timeSlot === undefined ? existing.timeSlot : input.timeSlot;
  if (nextScheduledDate) {
    assertScheduleNotInPast(nextScheduledDate, nextTimeSlot);
  }

  const job = await prisma.$transaction(async (tx) => {
    if (input.photoUrls) {
      await tx.jobPhoto.deleteMany({ where: { jobId } });
      if (input.photoUrls.length) {
        await tx.jobPhoto.createMany({
          data: input.photoUrls.map((photoUrl) => ({ jobId, photoUrl })),
        });
      }
    }

    return tx.job.update({
      where: { id: jobId },
      data: {
        categoryId: input.categoryId,
        subcategoryId: input.subcategoryId === undefined ? undefined : input.subcategoryId,
        title: input.title,
        description: input.description,
        scheduledDate: input.scheduledDate === undefined ? undefined : input.scheduledDate,
        timeSlot: input.timeSlot === undefined ? undefined : input.timeSlot,
        durationLabel: (() => {
          const next = resolveIncomingDurationLabel({
            ...input,
            qaFormAnswers:
              nextQaFormAnswers !== undefined
                ? nextQaFormAnswers
                : input.qaFormAnswers,
          });
          return next === undefined ? undefined : next;
        })(),
        phoneNumber:
          input.phoneNumber !== undefined
            ? input.phoneNumber
            : input.additionalPhone !== undefined
              ? input.additionalPhone
              : input.additionalPhoneNumber !== undefined
                ? input.additionalPhoneNumber
                : input.additionalNumber !== undefined
                  ? input.additionalNumber
                  : undefined,
        additionalName: input.additionalName === undefined ? undefined : input.additionalName,
        serviceCharge: input.serviceCharge === undefined ? undefined : input.serviceCharge,
        quoteType: nextQuoteType,
        minBudget: input.minBudget === undefined ? undefined : input.minBudget,
        maxBudget: input.maxBudget === undefined ? undefined : input.maxBudget,
        siteVisitRequested: nextSiteVisitRequested,
        traderId: input.traderId === undefined ? undefined : input.traderId,
        qaFormAnswers: nextQaFormAnswers,
      },
      include: jobInclude,
    });
  });

  const serialized = serializeJob(job);
  emitJobUpdated({
    jobId: serialized.id,
    jobRef: serialized.jobRef,
    status: serialized.status,
    customerId,
    traderId: serialized.traderId || null,
    title: serialized.title,
    city: serialized.city,
    categoryId: serialized.categoryId,
    subcategoryId: serialized.subcategoryId,
    latitude: serialized.latitude,
    longitude: serialized.longitude,
    siteVisitRequested: serialized.siteVisitRequested,
    at: new Date().toISOString(),
  });
  return serialized;
};

/**
 * Select Location screen. Saved addresses are suggestions.
 * selectedAddress and map stay empty until the customer confirms a service address.
 */
export const getJobLocationSelection = async (customerId: string, jobId: string) => {
  const { listAddresses } = await import('../property/property.service');
  const job = await getOwnedJob(customerId, jobId);
  const suggestedAddresses = await listAddresses(customerId);
  const saved = job.addressId ? suggestedAddresses.find((address) => address.id === job.addressId) : undefined;
  const selectedAddress = saved
    ? (() => {
        const address = jobServiceAddress(job, saved);
        if (jobAddressMatchesSaved(job, saved)) return address;
        return {
          ...address,
          formattedAddress: [address.addressLine1, address.city, address.eircode].filter(Boolean).join(', '),
          fullAddress: address.addressLine1,
        };
      })()
    : null;
  const latitude = selectedAddress?.latitude;
  const longitude = selectedAddress?.longitude;
  const hasMapPin =
    Boolean(selectedAddress) &&
    latitude != null &&
    longitude != null &&
    Number.isFinite(Number(latitude)) &&
    Number.isFinite(Number(longitude));

  return {
    jobId: job.id,
    serviceAddressSelected: Boolean(selectedAddress),
    preselectDefaultAddress: false,
    currentLocationRequiresConfirmation: true,
    selectedAddress,
    suggestedAddresses,
    map: hasMapPin
      ? { latitude: Number(latitude), longitude: Number(longitude) }
      : null,
  };
};

export const setJobLocation = async (
  customerId: string,
  jobId: string,
  input: SetJobLocationInput
) => {
  const existing = await getOwnedJob(customerId, jobId);
  // Allow address change while unpaid (user went back from Payment Details).
  if (
    existing.status !== JobStatus.DRAFT &&
    existing.status !== JobStatus.PAYMENT_PENDING
  ) {
    throw new BadRequestError('Only draft or unpaid jobs can update location.');
  }
  if (
    existing.status === JobStatus.PAYMENT_PENDING &&
    existing.booking?.invoice?.status &&
    existing.booking.invoice.status !== InvoiceStatus.UNPAID
  ) {
    throw new BadRequestError('Cannot change address after payment.');
  }

  const address = await resolveJobAddressForPublish(customerId, existing, input);
  await assertJobLocationInsideTraderOfferRadius({
    offerId: existing.offerId,
    latitude: address.latitude,
    longitude: address.longitude,
  });

  const job = await prisma.job.update({
    where: { id: jobId },
    data: {
      addressId: address.id,
      addressLine: formatAddressLine(address),
      city: address.city,
      postcode: address.eircode,
      latitude: address.latitude,
      longitude: address.longitude,
    },
    include: jobInclude,
  });

  // Going back from Payment Details → location update always resets promo
  // (even if the same address is kept) so totals cannot keep a stale discount.
  if (existing.status === JobStatus.PAYMENT_PENDING && existing.booking?.invoice?.id) {
    const { clearInvoicePromoIfApplied } = await import('../checkout/checkout.service');
    await clearInvoicePromoIfApplied(existing.booking.invoice.id);
  }

  const serialized = serializeJob(job);
  emitJobUpdated({
    jobId: serialized.id,
    jobRef: serialized.jobRef,
    status: serialized.status,
    customerId,
    traderId: serialized.traderId || null,
    invoiceId: existing.booking?.invoice?.id ?? null,
    at: new Date().toISOString(),
  });
  return serialized;
};

const resolveOwnedAddress = async (customerId: string, addressId: string) => {
  const address = await prisma.address.findFirst({
    where: { id: addressId, userId: customerId },
  });
  if (!address) throw new NotFoundError('Address not found.');
  return address;
};

/**
 * Resolve address for publish / location:
 * 1) top-level addressId if provided
 * 2) inline address/location.id | addressId if provided
 * 3) inline address/location → reuse matching saved address, else create
 * 4) existing job.addressId
 */
const resolveJobAddressForPublish = async (
  customerId: string,
  job: {
    addressId: string | null;
    addressLine: string | null;
    city: string | null;
    postcode: string | null;
    latitude: number | null;
    longitude: number | null;
  },
  input: {
    addressId?: string;
    address?: PublishAddressObject;
    location?: PublishAddressObject;
  }
) => {
  const inline = input.address ?? input.location;
  const inlinePin =
    inline?.latitude != null &&
    inline.longitude != null &&
    Number.isFinite(inline.latitude) &&
    Number.isFinite(inline.longitude)
      ? { latitude: inline.latitude, longitude: inline.longitude }
      : null;

  const selectSaved = async (addressId: string) => {
    const saved = await resolveOwnedAddress(customerId, addressId);
    // The pin sent with this same address wins.
    if (
      inline &&
      inlinePin &&
      jobAddressMatchesSaved(
        { addressLine: formatAddressLine(inline), city: inline.city, postcode: inline.eircode ?? saved.eircode },
        saved
      )
    ) {
      return { ...saved, ...inlinePin };
    }
    // Re-sending the address already on the job keeps the pin stored for this job.
    if (addressId === job.addressId && jobAddressMatchesSaved(job, saved)) {
      return jobServiceAddress(job, saved);
    }
    return saved;
  };

  if (input.addressId) {
    return selectSaved(input.addressId);
  }

  if (inline) {
    const nestedId = inline.addressId || inline.id;
    if (nestedId) {
      return selectSaved(nestedId);
    }

    const { findOrCreateAddress } = await import('../property/property.service');
    const resolved = await findOrCreateAddress(customerId, {
      addressType: inline.addressType ?? 'Custom',
      label: inline.label,
      houseNumber: inline.houseNumber,
      addressLine1: inline.addressLine1,
      addressLine2: inline.addressLine2,
      city: inline.city,
      county: inline.county,
      eircode: inline.eircode,
      country: inline.country ?? 'Ireland',
      latitude: inline.latitude,
      longitude: inline.longitude,
      mapImageUrl: inline.mapImageUrl,
      isDefault: inline.isDefault ?? false,
    });
    const saved = await resolveOwnedAddress(customerId, resolved.id);
    return inlinePin ? { ...saved, ...inlinePin } : saved;
  }

  if (job.addressId) {
    return jobServiceAddress(job, await resolveOwnedAddress(customerId, job.addressId));
  }

  throw new BadRequestError(
    'Address is required. Pass addressId, or address/location object with the searched place details.'
  );
};

const buildPublishSuccessPayload = async (
  customerId: string,
  job: Prisma.JobGetPayload<{ include: typeof jobInclude }>,
  invoiceId: string
) => {
  const { getInvoice } = await import('../checkout/checkout.service');
  const fullInvoice = await getInvoice(customerId, invoiceId);
  const serialized = serializeJob(job);
  return {
    job: serialized,
    booking: job.booking
      ? {
        id: job.booking.id,
        bookingRef: str(job.booking.bookingRef),
        status: job.booking.status,
        scheduledDate: job.booking.scheduledDate
          ? job.booking.scheduledDate.toISOString()
          : '',
        traderId: '',
        jobId: job.id,
      }
      : {
        id: '',
        bookingRef: '',
        status: '',
        scheduledDate: '',
        traderId: '',
        jobId: job.id,
      },
    /** Prefer these for Payment Details navigation */
    invoiceId,
    invoice: fullInvoice,
  };
};

const notifyAdminsJobPosted = (job: { id: string; jobRef: string | null; title: string; city: string | null }) =>
  createAdminNotifications({
    type: 'NEW_JOB_POSTED',
    title: `New job posted ${job.jobRef ?? ''}`.trim(),
    message: `"${job.title}"${job.city ? ` in ${job.city}` : ''} was published.`,
    actionUrl: `/jobs/${job.id}`,
    payload: { jobId: job.id, jobRef: job.jobRef },
  }).catch(() => undefined);

/**
 * @deprecated Do not reintroduce — unfiltered category fan-out notified Dublin traders
 * about Surat jobs. Marketplace nearby push lives only in
 * `broadcastMarketplaceJobToTraders` → `findNearbyDiscoverTraderUserIds` (radius + coords).
 */

export const publishJob = async (
  customerId: string,
  jobId: string,
  input: PublishJobInput
) => {
  const existing = await getOwnedJob(customerId, jobId);
  const firstPublish = existing.status === JobStatus.DRAFT;

  // addressId OR inline address/location (map search) OR address already on job.
  const address = await resolveJobAddressForPublish(customerId, existing, input);
  await assertJobLocationInsideTraderOfferRadius({
    offerId: existing.offerId,
    latitude: address.latitude,
    longitude: address.longitude,
  });

  // Unpaid checkout: allow back → change address → publish again (same invoiceId).
  if (existing.status === JobStatus.PAYMENT_PENDING && existing.booking?.invoice?.id) {
    if (existing.booking.invoice.status !== InvoiceStatus.UNPAID) {
      throw new BadRequestError(
        'Job already has a paid invoice. Use GET /invoices/{invoiceId} for Payment Details.'
      );
    }

    let job = existing;
    if (
      existing.addressId !== address.id ||
      existing.latitude !== address.latitude ||
      existing.longitude !== address.longitude ||
      existing.addressLine !== formatAddressLine(address) ||
      existing.city !== address.city ||
      existing.postcode !== address.eircode
    ) {
      job = await prisma.job.update({
        where: { id: jobId },
        data: {
          addressId: address.id,
          addressLine: formatAddressLine(address),
          city: address.city,
          postcode: address.eircode,
          latitude: address.latitude,
          longitude: address.longitude,
        },
        include: jobInclude,
      });
    }

    // Republish from location (same or new address) resets promo so Payment Details
    // never stacks a previous discount on the same invoice.
    const { clearInvoicePromoIfApplied } = await import('../checkout/checkout.service');
    await clearInvoicePromoIfApplied(existing.booking.invoice.id);

    const republish = await buildPublishSuccessPayload(
      customerId,
      job,
      existing.booking.invoice.id
    );
    emitJobUpdated({
      jobId: republish.job.id,
      jobRef: republish.job.jobRef,
      status: republish.job.status,
      customerId,
      traderId: republish.job.traderId || null,
      invoiceId: republish.invoiceId,
      bookingId: republish.booking?.id || null,
      at: new Date().toISOString(),
    });
    return republish;
  }

  if (existing.status !== JobStatus.DRAFT) {
    if (existing.status === JobStatus.PUBLISHED && !existing.booking?.invoice?.id) {
      throw new BadRequestError(
        'This job is already live with no payment step (e.g. Remote / waiting for quotes). Payment Details + address change only apply when publish returns invoiceId and status PAYMENT_PENDING (Site Visit / Direct Trader with fee). Create a new ONSITE job with traderId/offerId for that flow.'
      );
    }
    throw new BadRequestError(
      existing.booking?.invoice?.id
        ? 'Job already has an invoice. Use GET /invoices/{invoiceId} for Payment Details. While unpaid (PAYMENT_PENDING), call publish again with a new addressId to change address.'
        : 'Only draft jobs can be published.'
    );
  }

  assertRequiredQaFormAnswers(existing.subcategory?.qaFormSchema, existing.qaFormAnswers);

  const traderId = existing.traderId;
  const isSiteVisit =
    existing.quoteType === JobQuoteType.ONSITE || existing.siteVisitRequested;

  const siteVisitFeeRaw =
    existing.siteVisitFee != null
      ? money(existing.siteVisitFee)
      : resolveSiteVisitFee(
        existing.subcategory
          ? {
            siteVisitEnabled: existing.subcategory.siteVisitEnabled,
            siteVisitFee:
              existing.subcategory.siteVisitFee != null
                ? money(existing.subcategory.siteVisitFee)
                : null,
            priceEnabled: existing.subcategory.priceEnabled,
            priceEnteredBy: existing.subcategory.priceEnteredBy,
          }
          : null
      );

  const serviceChargeRaw = isSiteVisit
    ? siteVisitFeeRaw
    : input.serviceCharge ??
    (existing.serviceCharge != null ? money(existing.serviceCharge) : null) ??
    (existing.maxBudget != null ? money(existing.maxBudget) : null);

  // Marketplace ONSITE (no trader) publishes open for Discover / site-visit requests.
  // Direct Trader ONSITE (offer / selected trader) still requires traderId.
  if (existing.quoteType === JobQuoteType.ONSITE && !traderId && existing.offerId) {
    throw new BadRequestError(
      'A trader is required to publish an ONSITE / Direct Trader job (from offer or trader selection).'
    );
  }

  // Customer-priced offer jobs still need a price before payment.
  // Trader-priced jobs publish with no customer price; the trader quotes later.
  if (
    existing.offerId &&
    traderId &&
    !isSiteVisit &&
    customerEntersJobPrice(existing.subcategory) &&
    (serviceChargeRaw == null || Number.isNaN(serviceChargeRaw))
  ) {
    throw new BadRequestError('Service charge is required for Direct Trader offer jobs.');
  }

  if (isSiteVisit && (siteVisitFeeRaw == null || Number.isNaN(siteVisitFeeRaw))) {
    throw new BadRequestError('Site visit fee is required to publish.');
  }

  const result = await prisma.$transaction(
    async (tx) => {
      // Pay path → PAYMENT_PENDING until Payment Successful.
      // Direct hire or open marketplace → PUBLISHED (live).
      const willCreateInvoice = Boolean(
        traderId &&
        ((isSiteVisit && (siteVisitFeeRaw ?? 0) > 0) ||
          (existing.offerId && serviceChargeRaw != null))
      );
      const job = await tx.job.update({
        where: { id: jobId },
        data: {
          status: willCreateInvoice ? JobStatus.PAYMENT_PENDING : JobStatus.PUBLISHED,
          addressId: address.id,
          addressLine: formatAddressLine(address),
          city: address.city,
          postcode: address.eircode,
          latitude: address.latitude,
          longitude: address.longitude,
          ...(firstPublish ? { publishedAt: new Date() } : {}),
          ...(isSiteVisit
            ? {
              siteVisitFee: siteVisitFeeRaw,
              siteVisitRequested: true,
              serviceCharge: siteVisitFeeRaw,
            }
            : serviceChargeRaw != null
              ? { serviceCharge: serviceChargeRaw }
              : {}),
        },
        include: jobInclude,
      });

      let booking = null;
      let invoice = null;

      // Soft-link offerId only. Do NOT claim here — claim → USED on payment confirm
      // (or immediately below when this publish has no invoice / no pay step).
      if (job.offerId) {
        const existingClaim = await tx.offerClaim.findUnique({
          where: { offerId_userId: { offerId: job.offerId, userId: customerId } },
        });
        if (existingClaim?.status === OfferClaimStatus.USED) {
          throw new ConflictError('You have already used this offer.');
        }
      }

      if (willCreateInvoice && traderId && serviceChargeRaw != null) {
        const offer = job.offerId
          ? await tx.offer.findUnique({ where: { id: job.offerId } })
          : null;

        /**
         * Site Visit Pay Fee: charge flat visit fee. Job offer (€5 etc.) applies to
         * the eventual service — not this facilitation fee (matches Figma).
         * FREE_SERVICE (free visit) still zeros the visit fee.
         */
        const traderOfferDiscount = isSiteVisit
          ? offer?.discountType === DiscountType.FREE_SERVICE
            ? serviceChargeRaw
            : 0
          : computeTraderOfferDiscount(
            serviceChargeRaw,
            offer?.discountType,
            offer ? money(offer.discountValue) : 0
          );

        const pricingRule = await resolvePricingRuleForJob({
          subcategoryId: job.subcategoryId,
          categoryId: job.categoryId,
        });

        const breakdown = computeInvoiceBreakdown({
          serviceCharge: serviceChargeRaw,
          traderOfferDiscount,
          promoDiscount: 0,
          currencyCode: offer?.currencyCode ?? 'EUR',
          purpose: isSiteVisit ? 'SITE_VISIT_FEE' : 'SERVICE',
          pricingRule,
        });

        await tx.quote.create({
          data: {
            jobId: job.id,
            traderId,
            quotedAmount: breakdown.serviceCharge,
            currencyCode: breakdown.currencyCode,
            status: QuoteStatus.ACCEPTED,
            notes: isSiteVisit
              ? 'Site visit fee — auto-accepted on publish.'
              : 'Direct Trader offer — auto-accepted on publish.',
          },
        });

        const scheduledDate = job.scheduledDate ?? new Date();
        const createdBooking = await tx.booking.create({
          data: {
            bookingRef: generateBookingRef(),
            jobId: job.id,
            traderId,
            customerId,
            scheduledDate,
            status: BookingStatus.SCHEDULED,
          },
        });

        const createdInvoice = await tx.invoice.create({
          data: {
            invoiceNumber: generateInvoiceNumber(),
            bookingId: createdBooking.id,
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

        // Stay PAYMENT_PENDING until Payment Successful (confirmPayment → SCHEDULED).
        // Claim stays unset until then.

        booking = {
          id: createdBooking.id,
          bookingRef: createdBooking.bookingRef,
          status: createdBooking.status,
          scheduledDate: createdBooking.scheduledDate,
          traderId: createdBooking.traderId,
          jobId: createdBooking.jobId,
        };

        invoice = {
          id: createdInvoice.id,
          invoiceNumber: createdInvoice.invoiceNumber,
          bookingId: createdInvoice.bookingId,
          status: createdInvoice.status,
          ...breakdown,
          purpose: isSiteVisit ? 'SITE_VISIT_FEE' : 'SERVICE',
        };
      } else if (job.offerId) {
        // No payment step (e.g. waiting for quotes) — claim offer as USED when job goes live.
        const existingClaim = await tx.offerClaim.findUnique({
          where: { offerId_userId: { offerId: job.offerId, userId: customerId } },
        });
        if (existingClaim?.status === OfferClaimStatus.USED) {
          throw new ConflictError('You have already used this offer.');
        }
        const claimId = existingClaim
          ? (
            await tx.offerClaim.update({
              where: { id: existingClaim.id },
              data: {
                status: OfferClaimStatus.USED,
                usedAt: new Date(),
                claimedAt: existingClaim.claimedAt ?? new Date(),
                jobId: job.id,
              },
            })
          ).id
          : (
            await tx.offerClaim.create({
              data: {
                offerId: job.offerId,
                userId: customerId,
                status: OfferClaimStatus.USED,
                claimedAt: new Date(),
                usedAt: new Date(),
                jobId: job.id,
              },
            })
          ).id;
        if (!existingClaim) {
          await tx.offer.update({
            where: { id: job.offerId },
            data: { claimsCount: { increment: 1 } },
          });
        }
        await tx.job.update({
          where: { id: job.id },
          data: { claimId },
        });
      }

      const refreshed = await tx.job.findUniqueOrThrow({
        where: { id: job.id },
        include: jobInclude,
      });

      return {
        job: refreshed,
        booking,
        invoiceId: invoice?.id ?? '',
        invoice,
      };
    },
    { timeout: 30000 }
  );

  // Reload full invoice payload for Payment Details UI.
  if (result.invoiceId) {
    const payload = await buildPublishSuccessPayload(customerId, result.job, result.invoiceId);
    const traderUserId = result.job.traderId
      ? (
        await prisma.trader.findUnique({
          where: { id: result.job.traderId },
          select: { userId: true },
        })
      )?.userId
      : null;
    emitJobPublished({
      jobId: payload.job.id,
      jobRef: payload.job.jobRef,
      status: payload.job.status,
      customerId,
      traderId: payload.job.traderId || null,
      traderUserId: traderUserId ?? null,
      invoiceId: payload.invoiceId,
      bookingId: payload.booking?.id || null,
      title: payload.job.title,
      city: payload.job.city,
      categoryId: payload.job.categoryId,
      subcategoryId: payload.job.subcategoryId,
      latitude: payload.job.latitude,
      longitude: payload.job.longitude,
      siteVisitRequested: payload.job.siteVisitRequested,
      at: new Date().toISOString(),
    });
    if (firstPublish) void notifyAdminsJobPosted(payload.job);
    return payload;
  }

  const publishedJob = serializeJob(result.job);
  const traderUserId = result.job.traderId
    ? (
      await prisma.trader.findUnique({
        where: { id: result.job.traderId },
        select: { userId: true },
      })
    )?.userId
    : null;
  emitJobPublished({
    jobId: publishedJob.id,
    jobRef: publishedJob.jobRef,
    status: publishedJob.status,
    customerId,
    traderId: publishedJob.traderId || null,
    traderUserId: traderUserId ?? null,
    invoiceId: null,
    bookingId: result.booking?.id ?? null,
    title: publishedJob.title,
    city: publishedJob.city,
    categoryId: publishedJob.categoryId,
    subcategoryId: publishedJob.subcategoryId,
    latitude: publishedJob.latitude,
    longitude: publishedJob.longitude,
    siteVisitRequested: publishedJob.siteVisitRequested,
    at: new Date().toISOString(),
  });
  // Nearby trader push is handled only by emitJobPublished → broadcastMarketplaceJobToTraders
  // (radius-filtered). Do not add a second category-wide notify here.
  if (firstPublish) {
    void notifyAdminsJobPosted(publishedJob);
  }

  return {
    job: publishedJob,
    booking: result.booking ?? {
      id: '',
      bookingRef: '',
      status: '',
      scheduledDate: '',
      traderId: '',
      jobId: '',
    },
    invoiceId: '',
    invoice: {
      id: '',
      invoiceNumber: '',
      bookingId: '',
      status: '',
      purpose: '',
      totalAmount: 0,
      siteVisitFee: 0,
    },
  };
};

/**
 * Customer cancels a job. Sets job (+ booking if any) to CANCELLED.
 * Blocked once completed or already cancelled, or after successful payment.
 */
export const cancelJob = async (
  customerId: string,
  jobId: string,
  reason?: string,
  actor: 'CUSTOMER' | 'ADMIN' = 'CUSTOMER'
) => {
  const existing = await getOwnedJob(customerId, jobId);

  if (existing.status === JobStatus.CANCELLED || existing.booking?.status === BookingStatus.CANCELLED) {
    throw new ConflictError('Job is already cancelled.');
  }
  if (existing.status === JobStatus.COMPLETED || existing.booking?.finishedAt) {
    throw new BadRequestError('Finished jobs cannot be cancelled. Use Report an Issue instead.');
  }
  if (existing.booking?.invoice?.status === InvoiceStatus.PAID) {
    throw new BadRequestError('Paid jobs cannot be cancelled here. Contact support for refunds.');
  }
  const paidRequests = await prisma.traderPaymentRequest.count({ where: { jobId, status: 'PAID' } });
  if (paidRequests > 0) {
    throw new BadRequestError('Jobs with a completed payment cannot be cancelled here. Contact support for refunds.');
  }

  const traderUserId = existing.traderId
    ? (
      await prisma.trader.findUnique({
        where: { id: existing.traderId },
        select: { userId: true },
      })
    )?.userId
    : null;

  const awaitingTrader = existing.traderId
    ? []
    : await prisma.quote.findMany({
      where: { jobId, status: QuoteStatus.ACCEPTED },
      select: { id: true, traderId: true, trader: { select: { userId: true } } },
    });

  await prisma.$transaction(async (tx) => {
    await tx.job.update({
      where: { id: jobId },
      data: {
        status: JobStatus.CANCELLED,
        cancellationReason: reason?.trim() || null,
        cancelledAt: new Date(),
      },
    });
    await tx.traderPaymentRequest.updateMany({
      where: { jobId, status: { in: ['PENDING', 'SENT'] } },
      data: { status: 'CANCELLED' },
    });
    if (existing.booking?.id) {
      await tx.booking.update({
        where: { id: existing.booking.id },
        data: { status: BookingStatus.CANCELLED },
      });
    }
  });

  const job = await getJob(customerId, jobId);
  emitJobStatusChanged({
    jobId: job.id,
    jobRef: job.jobRef,
    status: job.status,
    customerId,
    traderId: job.traderId || null,
    traderUserId: traderUserId ?? null,
    bookingId: existing.booking?.id ?? null,
    invoiceId: existing.booking?.invoice?.id ?? null,
    title: job.title,
    actor,
    at: new Date().toISOString(),
  });
  for (const q of awaitingTrader) {
    emitJobAcceptCancelled(q.trader.userId, {
      jobId,
      quoteId: q.id,
      customerId,
      traderId: q.traderId,
      at: new Date().toISOString(),
    });
  }
  return job;
};

const getOwnedPendingSiteVisitRequest = async (
  customerId: string,
  jobId: string,
  requestId: string
) => {
  const job = await getOwnedJob(customerId, jobId);
  const request = await prisma.traderSiteVisitRequest.findFirst({
    where: {
      id: requestId,
      jobId: job.id,
      status: { not: TraderSiteVisitStatus.CANCELLED },
    },
    select: {
      id: true,
      jobId: true,
      traderId: true,
      status: true,
      visitDate: true,
      timeSlot: true,
      slots: {
        orderBy: { sortOrder: 'asc' as const },
        select: {
          id: true,
          visitDate: true,
          timeSlot: true,
          startTime: true,
          endTime: true,
          isSelected: true,
        },
      },
    },
  });
  if (!request) {
    throw new NotFoundError('Site visit proposal not found for this job.');
  }
  return { job, request };
};

/**
 * Customer home + bottom sheet — `data` is a job array (mobile JSON shape).
 * Each job includes `traders[]` with display slots for Accept/Decline.
 * Includes complete address and property references so mobile never loops to My Property.
 */
export const listCustomerSiteVisitRequestJobs = async (customerId: string) => {
  const jobs = await prisma.job.findMany({
    where: {
      customerId,
      status: { notIn: [JobStatus.CANCELLED, JobStatus.COMPLETED] },
      siteVisitRequests: {
        some: {
          status: {
            in: [
              TraderSiteVisitStatus.PENDING,
              TraderSiteVisitStatus.RESCHEDULE_REQUIRED,
            ],
          },
        },
      },
    },
    orderBy: { updatedAt: 'desc' },
    include: {
      address: {
        include: {
          property: true,
        },
      },
      category: { select: { id: true, name: true } },
      subcategory: {
        select: {
          id: true,
          name: true,
          siteVisitEnabled: true,
          siteVisitFee: true,
          priceEnabled: true,
          priceEnteredBy: true,
          qaFormSchema: true,
        },
      },
      siteVisitRequests: jobInclude.siteVisitRequests,
      quotes: {
        where: { status: { notIn: [QuoteStatus.REJECTED, QuoteStatus.EXPIRED] } },
        orderBy: { createdAt: 'desc' },
        select: { id: true, traderId: true },
      },
    },
  });

  return jobs.map((job) => {
    const activeRequests = (job.siteVisitRequests ?? []).filter(
      (r) =>
        r.status === TraderSiteVisitStatus.PENDING ||
        r.status === TraderSiteVisitStatus.RESCHEDULE_REQUIRED
    );
    const quoteByTrader = new Map<string, string>();
    for (const q of job.quotes ?? []) {
      if (!quoteByTrader.has(q.traderId)) quoteByTrader.set(q.traderId, q.id);
    }
    const traders = activeRequests.map((r) =>
      serializeCustomerSiteVisitTrader(r, quoteByTrader.get(r.traderId) ?? null)
    );
    const pendingCount = traders.length;
    const subtitle =
      job.description?.trim().split(/\n/)[0]?.trim().slice(0, 120) || null;

    const property = job.address?.property ?? null;
    const postedAddress = job.address ? jobServiceAddress(job, job.address) : null;
    const formattedAddress = postedAddress
      ? formatAddressLine(postedAddress)
      : [job.addressLine, job.city, job.postcode].filter(Boolean).join(', ') || null;

    const addressPayload = postedAddress
      ? {
        id: postedAddress.id,
        label: str(postedAddress.label ?? postedAddress.addressType),
        addressType: str(postedAddress.addressType),
        houseNumber: str(postedAddress.houseNumber),
        addressLine1: str(postedAddress.addressLine1),
        addressLine2: str(postedAddress.addressLine2),
        city: str(postedAddress.city),
        county: str(postedAddress.county),
        eircode: str(postedAddress.eircode),
        country: str(postedAddress.country),
        latitude: postedAddress.latitude ?? 0,
        longitude: postedAddress.longitude ?? 0,
        isDefault: postedAddress.isDefault,
        propertyId: property?.id ?? null,
        property: property
          ? {
            id: property.id,
            propertyName: property.propertyName,
            fullAddress: formatAddressLine(property),
          }
          : null,
      }
      : job.addressLine || job.city
        ? {
          id: job.addressId ?? '',
          label: 'Home',
          addressType: 'Home',
          houseNumber: '',
          addressLine1: str(job.addressLine),
          addressLine2: '',
          city: str(job.city),
          county: '',
          eircode: str(job.postcode),
          country: 'Ireland',
          latitude: job.latitude ?? 0,
          longitude: job.longitude ?? 0,
          isDefault: false,
          propertyId: null,
          property: null,
        }
        : null;

    const propertyPayload = property
      ? {
        id: property.id,
        propertyName: property.propertyName,
        fullAddress: formatAddressLine(property),
        city: property.city,
        county: property.county,
        eircode: property.eircode,
      }
      : null;

    const serviceAddress = {
      address: formattedAddress,
      lat: job.latitude ?? job.address?.latitude ?? null,
      lng: job.longitude ?? job.address?.longitude ?? null,
      mapImageUrl: job.address?.mapImageUrl ?? null,
    };

    return {
      id: job.id,
      jobId: job.id,
      jobRef: job.jobRef ?? null,
      title: job.title,
      subtitle,
      description: job.description,
      status: job.status,
      jobType: 'SITE_VISIT',
      jobTypeLabel: 'Site Visit',
      isSiteVisit: true,
      requestCount: pendingCount,
      maxApplicants: MAX_SITE_VISIT_APPLICANTS,
      updatedAt: job.updatedAt.toISOString(),
      scheduledDate: job.scheduledDate ? job.scheduledDate.toISOString() : null,
      timeSlot: job.timeSlot ?? null,
      siteVisitFee: job.siteVisitFee != null ? money(job.siteVisitFee) : 0,
      quoteType: job.quoteType ?? JobQuoteType.ONSITE,
      categoryId: job.categoryId,
      categoryName: job.category?.name ?? null,
      category: job.category ? { id: job.category.id, name: job.category.name } : null,
      subcategoryId: job.subcategoryId ?? null,
      subcategoryName: job.subcategory?.name ?? null,
      subcategory: job.subcategory
        ? {
          id: job.subcategory.id,
          name: job.subcategory.name,
          siteVisitEnabled: job.subcategory.siteVisitEnabled,
          siteVisitFee:
            job.subcategory.siteVisitFee != null ? money(job.subcategory.siteVisitFee) : 0,
        }
        : null,
      addressId: job.addressId ?? job.address?.id ?? null,
      propertyId: property?.id ?? null,
      addressLine: job.addressLine ?? job.address?.addressLine1 ?? null,
      city: job.city ?? job.address?.city ?? null,
      postcode: job.postcode ?? job.address?.eircode ?? null,
      latitude: job.latitude ?? job.address?.latitude ?? 0,
      longitude: job.longitude ?? job.address?.longitude ?? 0,
      address: addressPayload,
      property: propertyPayload,
      serviceAddress,
      traders,
    };
  });
};

const notifyTraderSiteVisit = async (
  type: 'SITE_VISIT_CONFIRMED' | 'SITE_VISIT_RESCHEDULE_REQUESTED',
  request: {
    id: string;
    jobId: string | null;
    traderId: string;
    visitDate: Date | null;
    timeSlot: string | null;
  }
) => {
  if (!request.jobId) return;
  const trader = await prisma.trader.findUnique({
    where: { id: request.traderId },
    select: { userId: true },
  });
  if (!trader) return;
  emitSiteVisitUpdate({
    type,
    recipientUserId: trader.userId,
    jobId: request.jobId,
    requestId: request.id,
    visitDate: request.visitDate,
    timeSlot: request.timeSlot,
  });
};

/**
 * Customer confirms a trader's proposed site-visit slot.
 * Pass `slotId` from `slots[]` (required when the trader proposed slots).
 * PENDING / RESCHEDULE_REQUIRED → CONFIRMED; chosen slot becomes `isSelected: true`.
 */
export const confirmSiteVisitProposal = async (
  customerId: string,
  jobId: string,
  requestId: string,
  body?: { slotId?: string }
) => {
  const { request } = await getOwnedPendingSiteVisitRequest(customerId, jobId, requestId);
  if (request.status === TraderSiteVisitStatus.CONFIRMED) {
    throw new ConflictError('Site visit is already confirmed.');
  }
  if (request.status === TraderSiteVisitStatus.COMPLETED) {
    throw new ConflictError('Site visit is already completed.');
  }
  if (
    request.status !== TraderSiteVisitStatus.PENDING &&
    request.status !== TraderSiteVisitStatus.RESCHEDULE_REQUIRED
  ) {
    throw new BadRequestError('Only a pending or rescheduled site-visit proposal can be confirmed.');
  }

  const visitFeeCheck = await prisma.job.findUnique({
    where: { id: jobId },
    select: {
      siteVisitFee: true,
      booking: { select: { invoice: { select: { status: true } } } },
      paymentRequests: {
        where: {
          type: TraderPaymentRequestType.SITE_VISIT_FEE,
          status: TraderPaymentRequestStatus.PAID,
        },
        select: { id: true },
        take: 1,
      },
    },
  });
  const requiresSiteVisitPayment = money(visitFeeCheck?.siteVisitFee ?? 0) > 0;
  const siteVisitPaid =
    (visitFeeCheck?.paymentRequests?.length ?? 0) > 0 ||
    visitFeeCheck?.booking?.invoice?.status === InvoiceStatus.PAID;
  const shouldMarkConfirmed = !requiresSiteVisitPayment || siteVisitPaid;

  const slots = request.slots ?? [];
  let visitDate = request.visitDate;
  let timeSlot = request.timeSlot;
  let selectedSlotId: string | null = null;

  if (slots.length > 0) {
    if (!body?.slotId) {
      throw new BadRequestError('Please select a time slot (slotId) before confirming.');
    }
    const slot = slots.find((s) => s.id === body.slotId);
    if (!slot) {
      throw new BadRequestError('Selected slot does not belong to this site-visit request.');
    }
    visitDate = slot.visitDate;
    timeSlot = slot.timeSlot;
    selectedSlotId = slot.id;
  }

  if (!visitDate || !timeSlot) {
    throw new BadRequestError('Site visit proposal has no date/time to confirm.');
  }

  // Calendar day only — do not bake slot startTime as UTC clock (causes IST off-by-one).
  const scheduledDateKey = formatSiteVisitDateKey(visitDate);
  const scheduledDateCalendar = toCalendarDateTime(visitDate);

  const updated = await prisma.$transaction(async (tx) => {
    if (selectedSlotId && slots.length > 0) {
      await tx.traderSiteVisitSlot.updateMany({
        where: { requestId: request.id },
        data: { isSelected: false },
      });
      await tx.traderSiteVisitSlot.update({
        where: { id: selectedSlotId },
        data: { isSelected: true },
      });
    }

    const row = await tx.traderSiteVisitRequest.update({
      where: { id: request.id },
      data: {
        ...(shouldMarkConfirmed ? { status: TraderSiteVisitStatus.CONFIRMED } : {}),
        visitDate: scheduledDateCalendar,
        timeSlot,
      },
      select: {
        id: true,
        jobId: true,
        traderId: true,
        status: true,
        visitDate: true,
        timeSlot: true,
      },
    });

    await tx.job.update({
      where: { id: jobId },
      data: {
        scheduledDate: scheduledDateCalendar,
        timeSlot: timeSlot,
      },
    });

    const existingBooking = await tx.booking.findUnique({
      where: { jobId },
      select: { id: true, status: true },
    });
    if (existingBooking) {
      await tx.booking.update({
        where: { id: existingBooking.id },
        data: {
          scheduledDate: scheduledDateCalendar,
          status:
            existingBooking.status === BookingStatus.RESCHEDULED
              ? BookingStatus.SCHEDULED
              : existingBooking.status,
        },
      });
    }

    return row;
  });

  if (shouldMarkConfirmed) {
    await notifyTraderSiteVisit('SITE_VISIT_CONFIRMED', updated);
  }

  return {
    requestId: updated.id,
    jobId: updated.jobId,
    traderId: updated.traderId,
    status: updated.status,
    visitDate: scheduledDateKey,
    timeSlot: updated.timeSlot,
    slotId: selectedSlotId,
    scheduledDate: scheduledDateCalendar.toISOString(),
    scheduledDateKey,
    scheduleDisplay: formatScheduleDisplay(scheduledDateKey, updated.timeSlot),
    visitStatusBadge: shouldMarkConfirmed ? 'Confirmed' : 'Payment Pending',
  };
};

/**
 * Customer rejects a trader's proposed site-visit date/time.
 * PENDING / RESCHEDULE_REQUIRED → RESCHEDULE_REQUIRED.
 * Keeps visitDate/timeSlot so trader Discover shows the rejected date as reschedule context.
 */
export const rejectSiteVisitProposal = async (
  customerId: string,
  jobId: string,
  requestId: string
) => {
  const { request } = await getOwnedPendingSiteVisitRequest(customerId, jobId, requestId);
  if (request.status === TraderSiteVisitStatus.CONFIRMED) {
    throw new BadRequestError(
      'Confirmed site visits cannot be rejected here. Ask trader to reschedule.'
    );
  }
  if (request.status === TraderSiteVisitStatus.COMPLETED) {
    throw new ConflictError('Site visit is already completed.');
  }
  if (
    request.status !== TraderSiteVisitStatus.PENDING &&
    request.status !== TraderSiteVisitStatus.RESCHEDULE_REQUIRED
  ) {
    throw new BadRequestError('Only a pending or rescheduled site-visit proposal can be rejected.');
  }

  const updated = await prisma.$transaction(async (tx) => {
    await tx.traderSiteVisitSlot.deleteMany({
      where: { requestId: request.id },
    });
    return tx.traderSiteVisitRequest.update({
      where: { id: request.id },
      data: {
        status: TraderSiteVisitStatus.RESCHEDULE_REQUIRED,
        // Keep visitDate + timeSlot = rejected schedule for trader UI.
      },
      select: {
        id: true,
        jobId: true,
        traderId: true,
        status: true,
        visitDate: true,
        timeSlot: true,
      },
    });
  });
  await notifyTraderSiteVisit('SITE_VISIT_RESCHEDULE_REQUESTED', updated);

  return {
    requestId: updated.id,
    jobId: updated.jobId,
    traderId: updated.traderId,
    status: updated.status,
    /** Rejected date/time — trader should see this as current reschedule context. */
    rejectedVisitDate: updated.visitDate,
    rejectedTimeSlot: updated.timeSlot,
    visitDate: updated.visitDate,
    timeSlot: updated.timeSlot,
  };
};

/**
 * Single site visit proposal detail for Customer app navigation & deep links.
 * Returns proposal slots + trader details + full parent job address/property context.
 */
export const getCustomerSiteVisitProposal = async (
  customerId: string,
  jobId: string,
  requestId: string
) => {
  const { job, request } = await getOwnedPendingSiteVisitRequest(customerId, jobId, requestId);
  const fullJob = await prisma.job.findUnique({
    where: { id: jobId },
    include: {
      address: {
        include: { property: true },
      },
      category: { select: { id: true, name: true } },
      subcategory: {
        select: {
          id: true,
          name: true,
          siteVisitEnabled: true,
          siteVisitFee: true,
        },
      },
      siteVisitRequests: {
        where: { id: requestId },
        include: {
          slots: { orderBy: { sortOrder: 'asc' } },
          trader: {
            select: {
              id: true,
              businessName: true,
              bio: true,
              traderType: true,
              profilePhotoUrl: true,
              coverImageUrl: true,
              yearsExperience: true,
              avgRating: true,
              topRated: true,
              verificationStatus: true,
              city: true,
              county: true,
              country: true,
              createdAt: true,
              user: { select: { fullName: true, profilePhotoUrl: true } },
              _count: { select: { ratingsReceived: true } },
            },
          },
        },
      },
    },
  });

  const visit = fullJob?.siteVisitRequests?.[0] ?? request;
  const traderSerialized = serializeCustomerSiteVisitTrader(visit as any);
  const property = fullJob?.address?.property ?? null;
  const postedAddress = fullJob?.address ? jobServiceAddress(job, fullJob.address) : null;
  const formattedAddress = postedAddress
    ? formatAddressLine(postedAddress)
    : [fullJob?.addressLine, fullJob?.city, fullJob?.postcode].filter(Boolean).join(', ') || null;

  const siteVisitFeeAmt = job.siteVisitFee != null ? money(job.siteVisitFee) : 0;
  const siteVisitCurrency = job.offer?.currencyCode || 'EUR';
  const sym = (await getCurrencyMeta(siteVisitCurrency)).symbol;
  const fmtCur = (amt: number) => `${amt < 0 ? '-' : ''}${sym} ${Math.abs(amt).toFixed(2)}`;
  const siteVisitBd = computeInvoiceBreakdown({
    serviceCharge: siteVisitFeeAmt,
    traderOfferDiscount: 0,
    siteVisitFee: siteVisitFeeAmt,
    isTraderVatRegistered: true,
    purpose: 'SITE_VISIT_FEE',
    currencyCode: siteVisitCurrency,
  });
  const visitSummaryList = buildCustomerPaymentSummaryList({
    serviceFee: siteVisitFeeAmt,
    serviceLabel: 'Site Visit Fee',
    platformFee: 0,
    currencySymbol: sym,
    traderVatAmount: siteVisitBd.traderVatAmount,
    traderVatPercent: round2(siteVisitBd.traderVatRate * 100),
    platformFeeVat: 0,
    totalVat: siteVisitBd.tax,
    formatCur: fmtCur,
  });
  const availableSlots = (traderSerialized.slots ?? []).slice(0, 3);
  const isReschedule = visit.status === TraderSiteVisitStatus.RESCHEDULE_REQUIRED;

  const visitTrader = (visit as any).trader;
  const enrichedTrader = traderSerialized.trader
    ? {
      ...traderSerialized.trader,
      displayName:
        visitTrader?.businessName ||
        visitTrader?.user?.fullName ||
        traderSerialized.trader.name,
      fullName: visitTrader?.user?.fullName ?? null,
      businessName: visitTrader?.businessName ?? null,
      traderType: visitTrader?.traderType ?? null,
      coverImageUrl: visitTrader?.coverImageUrl ?? null,
      bio: visitTrader?.bio ?? null,
      location: [visitTrader?.city, visitTrader?.county, visitTrader?.country]
        .filter(Boolean)
        .join(', '),
      yearsExperience: visitTrader?.yearsExperience ?? 0,
      isTopRated: Boolean(visitTrader?.topRated),
      memberSince: visitTrader?.createdAt ?? null,
    }
    : null;

  return {
    ...traderSerialized,
    trader: enrichedTrader,
    reviews: [],
    quoteId: null,
    siteVisitRequestId: visit.id,
    canAccept: traderSerialized.canConfirm,
    jobId: job.id,
    jobRef: job.jobRef ?? null,
    title: job.title,
    description: job.description,
    status: job.status,
    jobType: 'SITE_VISIT',
    jobTypeLabel: 'Site Visit',
    isSiteVisitRequired: true,
    isSiteVisit: true,
    availableSlots,
    quoteAmount: null,
    siteVisitFee: siteVisitFeeAmt,
    totalAmount: siteVisitBd.totalAmount,
    totalPayable: siteVisitBd.totalAmount,
    formattedTotalAmount: fmtCur(siteVisitBd.totalAmount),
    paymentSummaryList: visitSummaryList,
    isReschedule,
    scheduledDate: job.scheduledDate ? job.scheduledDate.toISOString() : null,
    timeSlot: job.timeSlot ?? null,
    quoteType: job.quoteType ?? JobQuoteType.ONSITE,
    categoryId: job.categoryId,
    categoryName: fullJob?.category?.name ?? null,
    category: fullJob?.category ?? null,
    subcategoryId: job.subcategoryId ?? null,
    subcategoryName: fullJob?.subcategory?.name ?? null,
    subcategory: fullJob?.subcategory ?? null,
    addressId: job.addressId ?? fullJob?.address?.id ?? null,
    propertyId: property?.id ?? null,
    addressLine: job.addressLine ?? fullJob?.address?.addressLine1 ?? null,
    city: job.city ?? fullJob?.address?.city ?? null,
    postcode: job.postcode ?? fullJob?.address?.eircode ?? null,
    latitude: job.latitude ?? fullJob?.address?.latitude ?? 0,
    longitude: job.longitude ?? fullJob?.address?.longitude ?? 0,
    address: postedAddress
      ? {
        id: postedAddress.id,
        label: str(postedAddress.label ?? postedAddress.addressType),
        addressType: str(postedAddress.addressType),
        houseNumber: str(postedAddress.houseNumber),
        addressLine1: str(postedAddress.addressLine1),
        addressLine2: str(postedAddress.addressLine2),
        city: str(postedAddress.city),
        county: str(postedAddress.county),
        eircode: str(postedAddress.eircode),
        country: str(postedAddress.country),
        latitude: postedAddress.latitude ?? 0,
        longitude: postedAddress.longitude ?? 0,
        isDefault: postedAddress.isDefault,
        propertyId: property?.id ?? null,
        property: property
          ? {
            id: property.id,
            propertyName: property.propertyName,
            fullAddress: formatAddressLine(property),
          }
          : null,
      }
      : null,
    property: property
      ? {
        id: property.id,
        propertyName: property.propertyName,
        fullAddress: formatAddressLine(property),
        city: property.city,
        county: property.county,
        eircode: property.eircode,
      }
      : null,
    serviceAddress: {
      address: formattedAddress,
      lat: job.latitude ?? fullJob?.address?.latitude ?? null,
      lng: job.longitude ?? fullJob?.address?.longitude ?? null,
      mapImageUrl: fullJob?.address?.mapImageUrl ?? null,
    },
  };
};

/**
 * Customer lookup for a site visit proposal by requestId alone.
 */
export const getCustomerSiteVisitProposalById = async (
  customerId: string,
  requestId: string
) => {
  const reqRow = await prisma.traderSiteVisitRequest.findFirst({
    where: {
      id: requestId,
      job: { customerId },
      status: { not: TraderSiteVisitStatus.CANCELLED },
    },
    select: { jobId: true },
  });
  if (!reqRow || !reqRow.jobId) {
    throw new NotFoundError('Site visit proposal not found.');
  }
  return getCustomerSiteVisitProposal(customerId, reqRow.jobId, requestId);
};

/**
 * Unified Post a New Job form config for every entry point
 * (home category, offer accept, trader profile).
 */
export const getJobFormConfig = async (
  customerId: string,
  query: {
    categoryId?: string;
    subcategoryId?: string;
    offerId?: string;
    traderId?: string;
    entryPoint?: JobFormEntryPoint;
  }
) => {
  let offerApplied = false;
  let categoryId = query.categoryId ?? null;
  let subcategoryId = query.subcategoryId ?? null;
  let traderId: string | null = query.traderId ?? null;
  let offerMeta: {
    id: string;
    title: string;
    discountLabel: string | null;
    bannerImageUrl: string | null;
    discountType: DiscountType;
    discountValue: number;
    currencyCode: string;
  } | null = null;

  if (query.offerId) {
    const offer = await prisma.offer.findUnique({
      where: { id: query.offerId },
      include: {
        categories: { select: { categoryId: true }, take: 1 },
        subcategories: { select: { subcategoryId: true }, take: 1 },
      },
    });
    if (!offer) throw new NotFoundError('Offer not found.');

    const claim = await prisma.offerClaim.findUnique({
      where: { offerId_userId: { offerId: offer.id, userId: customerId } },
    });
    if (claim?.status === OfferClaimStatus.USED) {
      throw new ConflictError('You have already used this offer.');
    }

    offerApplied = true;
    traderId = offer.traderId;
    categoryId = categoryId ?? offer.categories[0]?.categoryId ?? null;
    subcategoryId = subcategoryId ?? offer.subcategories[0]?.subcategoryId ?? null;
    offerMeta = {
      id: offer.id,
      title: offer.title,
      discountLabel: offer.discountLabel,
      bannerImageUrl: offer.bannerImageUrl,
      discountType: offer.discountType,
      discountValue: money(offer.discountValue),
      currencyCode: offer.currencyCode,
    };
  }

  let subcategoryFlags = null;
  if (subcategoryId) {
    const subcategory = await prisma.subcategory.findUnique({ where: { id: subcategoryId } });
    if (!subcategory) throw new NotFoundError('Subcategory not found.');
    if (categoryId && subcategory.categoryId !== categoryId) {
      throw new BadRequestError('Subcategory does not belong to the category.');
    }
    categoryId = categoryId ?? subcategory.categoryId;
    subcategoryFlags = subcategory;
  }

  let category = null;
  if (categoryId) {
    category = await prisma.category.findUnique({ where: { id: categoryId } });
    if (!category) throw new NotFoundError('Category not found.');
  }

  const entryPoint: JobFormEntryPoint =
    query.entryPoint ??
    (offerApplied
      ? 'OFFER'
      : query.subcategoryId
        ? 'HOME_SUBCATEGORY'
        : query.categoryId
          ? 'HOME_CATEGORY'
          : 'DIRECT');

  const offerBanner = offerMeta
    ? buildOfferAppliedBanner({
      discountType: offerMeta.discountType,
      discountValue: offerMeta.discountValue,
      discountLabel: offerMeta.discountLabel,
      currencyCode: offerMeta.currencyCode,
    })
    : { title: '', message: '', discountLabel: '' };

  const formConfig = buildJobFormConfig({
    offerApplied,
    subcategory: subcategoryFlags,
    entryPoint,
    currencyCode: offerMeta?.currencyCode,
    offerBanner: offerApplied ? offerBanner : null,
  });

  const emptyOffer = {
    id: '',
    title: '',
    discountLabel: '',
    bannerImageUrl: '',
    bannerTitle: '',
    bannerSubtitle: '',
    bannerMessage: '',
    offerBanner: { title: '', message: '', discountLabel: '' },
  };

  return {
    entryPoint,
    categoryId: categoryId || null,
    subcategoryId: subcategoryId || null,
    traderId: traderId || null,
    offerId: offerMeta?.id || null,
    offerApplied,
    category: category
      ? { id: category.id, name: str(category.name) }
      : { id: '', name: '' },
    subcategory: subcategoryFlags
      ? {
        id: subcategoryFlags.id,
        name: str(subcategoryFlags.name),
        imageUrl: subcategoryFlags.imageUrl ?? null,
        iconUrl: resolveSubcategoryIconUrl(subcategoryFlags),
        siteVisitEnabled: subcategoryFlags.siteVisitEnabled,
        siteVisitFee: resolveSiteVisitFee(subcategoryFlags),
        priceEnabled: subcategoryFlags.priceEnabled,
        priceEnteredBy: subcategoryFlags.priceEnteredBy,
      }
      : {
        id: '',
        name: '',
        imageUrl: null,
        iconUrl: null,
        siteVisitEnabled: false,
        siteVisitFee: 0,
        priceEnabled: true,
        priceEnteredBy: 'CUSTOMER',
      },
    offer: offerMeta
      ? {
        id: offerMeta.id,
        title: str(offerMeta.title),
        discountLabel: str(offerMeta.discountLabel),
        bannerImageUrl: str(offerMeta.bannerImageUrl),
        bannerTitle: str(offerBanner.title),
        bannerSubtitle: str(offerBanner.discountLabel),
        bannerMessage: str(offerBanner.message),
        offerBanner,
      }
      : emptyOffer,
    prefill: offerMeta
      ? buildNextJobPrefill({
        offerId: offerMeta.id,
        traderId,
        categoryId,
        subcategoryId,
        offerApplied: true,
        bannerTitle: offerBanner.title,
        bannerSubtitle: offerBanner.discountLabel,
        bannerMessage: offerBanner.message,
        discountLabel: offerMeta.discountLabel,
        bannerImageUrl: offerMeta.bannerImageUrl,
        title: offerMeta.title,
        quoteType: formConfig.defaultQuoteType,
        formConfig,
      })
      : buildNextJobPrefill({
        offerId: '',
        traderId,
        categoryId,
        subcategoryId,
        offerApplied: false,
        quoteType: formConfig.defaultQuoteType,
        formConfig,
      }),
    formConfig,
    navigation: {
      nextScreen: 'POST_NEW_JOB',
      afterJobForm: formConfig.nextAfterJobForm,
      afterLocation: formConfig.nextAfterLocation,
      afterPublish: formConfig.nextAfterLocation,
      afterPayment: 'SUCCESS',
    },
  };
};

/**
 * Simplified Post a New Job form config API for new screen designs.
 * Returns a flat, lightweight payload with only the 11 required fields.
 */
export const getSimpleJobFormConfig = async (
  customerId: string,
  query: {
    categoryId?: string;
    subcategoryId?: string;
    offerId?: string;
    traderId?: string;
  }
) => {
  let offerApplied = false;
  let categoryId = query.categoryId ?? null;
  let subcategoryId = query.subcategoryId ?? null;
  let traderId: string | null = query.traderId ?? null;
  let offerId = '';
  let offerDiscount = '';

  type SimpleCategoryWithSubs = {
    id: string;
    name: string;
    iconUrl: string | null;
    subcategories: Array<{
      id: string;
      name: string;
      iconUrl: string | null;
    }>;
  };

  let traderCategories: SimpleCategoryWithSubs[] = [];

  if (traderId) {
    const trader = await prisma.trader.findFirst({
      where: {
        OR: [{ id: traderId }, { userId: traderId }],
      },
      include: {
        category: {
          include: {
            subcategories: {
              where: { status: 'active' },
              orderBy: { name: 'asc' },
            },
          },
        },
        categories: {
          where: { isActive: true },
          include: {
            category: {
              include: {
                subcategories: {
                  where: { status: 'active' },
                  orderBy: { name: 'asc' },
                },
              },
            },
          },
        },
      },
    });

    if (trader) {
      const catMap = new Map<string, SimpleCategoryWithSubs>();

      if (trader.category && trader.category.status === 'active') {
        const catIcon = resolveCategoryIconUrl(trader.category);
        catMap.set(trader.category.id, {
          id: trader.category.id,
          name: trader.category.name,
          iconUrl: catIcon,
          subcategories: trader.category.subcategories.map((sub) => ({
            id: sub.id,
            name: sub.name,
            iconUrl: resolveSubcategoryIconUrl(sub) || catIcon,
          })),
        });
      }

      for (const tc of trader.categories) {
        if (tc.category && tc.category.status === 'active' && !catMap.has(tc.category.id)) {
          const catIcon = resolveCategoryIconUrl(tc.category);
          catMap.set(tc.category.id, {
            id: tc.category.id,
            name: tc.category.name,
            iconUrl: catIcon,
            subcategories: tc.category.subcategories.map((sub) => ({
              id: sub.id,
              name: sub.name,
              iconUrl: resolveSubcategoryIconUrl(sub) || catIcon,
            })),
          });
        }
      }

      traderCategories = Array.from(catMap.values());
    }
  }

  // If no categories found for the trader (or trader has none assigned yet), fallback to all active categories
  if (traderId && traderCategories.length === 0) {
    const allCategories = await prisma.category.findMany({
      where: { status: 'active' },
      orderBy: { displayOrder: 'asc' },
      include: {
        subcategories: {
          where: { status: 'active' },
          orderBy: { name: 'asc' },
        },
      },
    });
    traderCategories = allCategories.map((cat) => {
      const catIcon = resolveCategoryIconUrl(cat);
      return {
        id: cat.id,
        name: cat.name,
        iconUrl: catIcon,
        subcategories: cat.subcategories.map((sub) => ({
          id: sub.id,
          name: sub.name,
          iconUrl: resolveSubcategoryIconUrl(sub) || catIcon,
        })),
      };
    });
  }

  if (query.offerId) {
    const offer = await prisma.offer.findUnique({
      where: { id: query.offerId },
      include: {
        categories: { select: { categoryId: true }, take: 1 },
        subcategories: { select: { subcategoryId: true }, take: 1 },
      },
    });
    if (!offer) throw new NotFoundError('Offer not found.');

    const claim = await prisma.offerClaim.findUnique({
      where: { offerId_userId: { offerId: offer.id, userId: customerId } },
    });
    if (claim?.status === OfferClaimStatus.USED) {
      throw new ConflictError('You have already used this offer.');
    }

    offerApplied = true;
    offerId = offer.id;
    traderId = offer.traderId;
    categoryId = categoryId ?? offer.categories[0]?.categoryId ?? null;
    subcategoryId = subcategoryId ?? offer.subcategories[0]?.subcategoryId ?? null;

    const offerBanner = buildOfferAppliedBanner({
      discountType: offer.discountType,
      discountValue: offer.discountValue ? Number(offer.discountValue) : null,
      discountLabel: offer.discountLabel,
      currencyCode: offer.currencyCode,
    });
    offerDiscount = offerBanner.discountLabel || (offer.discountLabel ? str(offer.discountLabel) : '');
  }

  let subcategoryFlags = null;
  if (subcategoryId) {
    const subcategory = await prisma.subcategory.findUnique({ where: { id: subcategoryId } });
    if (!subcategory) throw new NotFoundError('Subcategory not found.');
    if (categoryId && subcategory.categoryId !== categoryId) {
      throw new BadRequestError('Subcategory does not belong to the category.');
    }
    categoryId = categoryId ?? subcategory.categoryId;
    subcategoryFlags = subcategory;
  }

  let category = null;
  if (categoryId) {
    category = await prisma.category.findUnique({ where: { id: categoryId } });
    if (!category) throw new NotFoundError('Category not found.');
  }

  const siteVisitEnabled = Boolean(subcategoryFlags?.siteVisitEnabled);
  const siteVisitFeeAmount = subcategoryFlags ? resolveSiteVisitFee(subcategoryFlags) : 0;
  const siteVisitFee = siteVisitFeeAmount > 0 ? `€${siteVisitFeeAmount.toFixed(2)}` : '';
  const qaFormSchema = Array.isArray(subcategoryFlags?.qaFormSchema) ? subcategoryFlags!.qaFormSchema : [];

  const { fixedTimeSlotLabel } = resolveTimeSlotConfig(
    subcategoryFlags?.name,
    category?.name
  );



  return {
    categoryId: categoryId || null,
    categoryName: str(category?.name),
    subcategoryId: subcategoryId || null,
    subcategoryName: str(subcategoryFlags?.name),
    traderId: traderId || null,
    offerApplied,
    offerId: offerId || null,
    offerDiscount: str(offerDiscount),
    siteVisitEnabled,
    siteVisitFee,
    qaFormSchema,
    quoteType: siteVisitEnabled ? 'ONSITE' : 'REMOTE',
    fixedTimeSlotLabel,
    categories: traderCategories,
    locationSelection: {
      required: true,
      preselectDefaultAddress: false,
      savedAddressesAreSuggestions: true,
      currentLocationRequiresConfirmation: true,
      mapUsesSelectedServiceAddress: true,
      locationPathTemplate: '/jobs/{jobId}/location',
    },
  };
};

