import { resolveJobPaymentDetails, formatPaymentMethodLabel, isKlarnaMethod } from '../jobs/job-payment-details';
import { publicTraderRating } from '../../utils/trader-rating';
import { jobServiceAddress } from '../../utils/job-service-address';
import {
  resolveCategoryIconUrl,
  resolveSubcategoryIconUrl,
} from '../categories/categories.serializers';
import {
  BookingStatus,
  DiscountType,
  InvoiceStatus,
  JobQuoteType,
  JobStatus,
  OfferClaimStatus,
  PaymentStatus,
  Prisma,
  QuotePaymentType,
  QuoteStatus,
  RefundStatus,
  TraderPaymentRequestStatus,
  TraderPaymentRequestType,
  TraderSiteVisitStatus,
} from '@prisma/client';
import {
  isMilestonePaymentType,
  markFirstPendingMilestonePaidForQuote,
  resolveQuoteSummaryServiceCharge,
} from '../jobs/quote-milestones';
import { randomBytes } from 'crypto';
import { prisma } from '../../config/database';
import { env } from '../../config/env';
import { BadRequestError, ConflictError, ForbiddenError, NotFoundError } from '../../utils/errors';
import {
  toCalendarDateKey,
  toCalendarDateTime,
  formatScheduleDisplay,
} from '../../utils/calendar-date';
import { pageIdsByComputedKey } from '../../utils/list-sort';
import { buildPaginationMeta, parsePageLimit } from '../../utils/pagination';
import { getPublicApiBase, resolveDateRange } from '../traders/payments/trader-payments.service';
import {
  type ChargeDetails,
  STRIPE_KIND_INVOICE,
  assertIntentMatches,
  buildClientPaymentConfig,
  cancelPaymentIntentQuietly,
  ensureStripeCustomer,
  getChargeDetails,
  getStripe,
  isStripeConfigured,
  paymentMethodFromCharge,
  retrieveSucceededIntent,
  toMinorUnits,
  toPaymentError,
} from '../../services/stripe.service';
import {
  buildCustomerPaymentSummaryList,
  computeInvoiceBreakdown,
  generateBookingRef,
  resolvePlatformFeeDisplayMeta,
} from '../jobs/jobs.service';
import { getPlatformSetting } from '../settings/platform-settings.service';
import { resolvePricingRuleForJob } from '../admin/admin-pricing/pricing-resolver.service';
import {
  generateInvoiceNumber,
  isSiteVisitFeeSettled,
  resolveDisplayedTraderVatPercent,
  resolveIsTraderVatRegistered,
} from '../jobs/job-payment-state';
import { getUsedOffersAndPromoCodesForUser } from '../offers/public-offers.service';
import { isPromoRedeemable, livePromoWhere } from '../offers/promo-eligibility';
import {
  emitPaymentRequestPaidEvent,
  markPaymentRequestPaid,
} from '../payment-requests/payment-requests.service';
import type {
  ApplyPromoInput,
  CreatePaymentIntentInput,
  FailPaymentInput,
  PaymentHistoryQuery,
} from './checkout.validation';
import {
  emitInvoiceUpdated,
  emitPaymentCompleted,
  emitPaymentFailed,
} from '../../sockets/realtime';

const money = (value: Prisma.Decimal | number | null | undefined): number =>
  value == null ? 0 : Number(value);

const round2 = (n: number) => Math.round(n * 100) / 100;

const generateTransactionRef = () => `TXN-${randomBytes(4).toString('hex').toUpperCase()}`;

const computePromoDiscount = (
  baseAmount: number,
  discountType: DiscountType,
  discountValue: number
): number => {
  let discount = 0;
  switch (discountType) {
    case DiscountType.FLAT:
      discount = discountValue;
      break;
    case DiscountType.PERCENTAGE:
      discount = (baseAmount * discountValue) / 100;
      break;
    case DiscountType.FREE_SERVICE:
      discount = baseAmount;
      break;
    default:
      discount = 0;
  }
  return round2(Math.min(Math.max(discount, 0), baseAmount));
};

const invoiceJobInclude = {
  category: {
    select: {
      id: true,
      name: true,
      iconName: true,
      urlSlug: true,
      bannerImageUrl: true,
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
      urlSlug: true,
      iconUrl: true,
      imageUrl: true,
      bannerImageUrl: true,
      customPricingEnabled: true,
      customPricingType: true,
      customPricingPercentage: true,
      customPricingFixedEur: true,
      customPricingFixedGbp: true,
    },
  },
  offer: {
    select: {
      id: true,
      title: true,
      discountType: true,
      discountValue: true,
      discountLabel: true,
      currencyCode: true,
    },
  },
  claim: { select: { id: true, status: true } },
  photos: { take: 1, orderBy: { createdAt: 'asc' as const } },
  quotes: {
    where: { status: QuoteStatus.ACCEPTED },
    select: {
      id: true,
      paymentType: true,
      quotedAmount: true,
      milestones: {
        orderBy: { sortOrder: 'asc' as const },
        select: { amount: true, status: true, isPaid: true, sortOrder: true },
      },
    },
    take: 1,
  },
} satisfies Prisma.JobInclude;

const invoiceTraderSelect = {
  id: true,
  userId: true,
  businessName: true,
  isVatRegistered: true,
  vatNumber: true,
  avgRating: true,
  topRated: true,
  verificationStatus: true,
  yearsExperience: true,
  profilePhotoUrl: true,
  _count: { select: { ratingsReceived: true } },
  user: { select: { fullName: true, profilePhotoUrl: true } },
} satisfies Prisma.TraderSelect;

const invoiceBookingSelect = {
  id: true,
  bookingRef: true,
  status: true,
  scheduledDate: true,
} satisfies Prisma.BookingSelect;

const invoiceOwnershipInclude = {
  booking: {
    include: {
      job: { include: invoiceJobInclude },
      trader: { select: invoiceTraderSelect },
      customer: {
        select: { id: true, fullName: true, email: true },
      },
    },
  },
  payments: { orderBy: { createdAt: 'desc' as const } },
  paymentRequest: {
    select: {
      id: true,
      type: true,
      status: true,
      title: true,
      description: true,
      customerId: true,
      materialsTotal: true,
      siteVisitFee: true,
      vatRate: true,
      job: { include: { ...invoiceJobInclude, booking: { select: invoiceBookingSelect } } },
      trader: { select: invoiceTraderSelect },
    },
  },
} satisfies Prisma.InvoiceInclude;

type InvoiceWithRelations = Prisma.InvoiceGetPayload<{ include: typeof invoiceOwnershipInclude }>;

/** Upfront invoice → its booking; payment-request invoice → the request's job / trader / customer. */
const invoiceContext = (invoice: InvoiceWithRelations) => {
  if (invoice.booking) {
    const { job, trader, customerId } = invoice.booking;
    return { job, trader, customerId, booking: invoice.booking };
  }
  const request = invoice.paymentRequest;
  if (!request) throw new NotFoundError('Invoice not found.');
  return {
    job: request.job,
    trader: request.trader,
    customerId: request.customerId,
    booking: request.job.booking,
  };
};

const assertInvoiceOwner = (invoice: InvoiceWithRelations, userId: string) => {
  if (invoiceContext(invoice).customerId !== userId) {
    throw new ForbiddenError('You do not have access to this invoice.');
  }
};

const serializeInvoiceBreakdown = (
  invoice: {
    serviceCharge: Prisma.Decimal;
    traderOfferDiscount: Prisma.Decimal;
    promoDiscount: Prisma.Decimal;
    platformFee: Prisma.Decimal;
    platformFeeVat?: Prisma.Decimal | null;
    materialsTotal?: Prisma.Decimal | null;
    siteVisitFee?: Prisma.Decimal | null;
    traderVatRate?: Prisma.Decimal | null;
    traderVatAmount?: Prisma.Decimal | null;
    twoThirdsRuleTriggered?: boolean | null;
    tax: Prisma.Decimal;
    totalAmount: Prisma.Decimal;
    currencyCode: string;
  },
  purpose: 'SERVICE' | 'SITE_VISIT_FEE' = 'SERVICE'
) => {
  const isSiteVisit = purpose === 'SITE_VISIT_FEE';
  const rawService = money(invoice.serviceCharge);
  const rawSiteVisit = invoice.siteVisitFee != null ? money(invoice.siteVisitFee) : 0;
  return {
    serviceCharge: isSiteVisit ? 0 : rawService,
    traderOfferDiscount: money(invoice.traderOfferDiscount),
    promoDiscount: money(invoice.promoDiscount),
    platformFee: money(invoice.platformFee),
    platformFeeVat: invoice.platformFeeVat != null ? money(invoice.platformFeeVat) : 0,
    materialsTotal: invoice.materialsTotal != null ? money(invoice.materialsTotal) : 0,
    siteVisitFee: isSiteVisit ? (rawSiteVisit > 0 ? rawSiteVisit : rawService) : rawSiteVisit,
    traderVatRate: invoice.traderVatRate != null ? money(invoice.traderVatRate) : 0.135,
    traderVatAmount: invoice.traderVatAmount != null ? money(invoice.traderVatAmount) : 0,
    twoThirdsRuleTriggered: Boolean(invoice.twoThirdsRuleTriggered),
    tax: money(invoice.tax),
    totalAmount: money(invoice.totalAmount),
    currencyCode: invoice.currencyCode,
  };
};

const buildLineItems = (
  invoice: {
    serviceCharge: Prisma.Decimal;
    siteVisitFee?: Prisma.Decimal | null;
    traderOfferDiscount: Prisma.Decimal;
    promoDiscount: Prisma.Decimal;
    platformFee: Prisma.Decimal;
    platformFeeVat?: Prisma.Decimal | null;
    traderVatAmount?: Prisma.Decimal | null;
    tax: Prisma.Decimal;
  },
  purpose: 'SERVICE' | 'SITE_VISIT_FEE' = 'SERVICE'
) => {
  /** Keys identify the row — mobile owns display copy. */
  const items: Array<{ key: string; amount: number; type: 'charge' | 'discount' | 'fee' }> = [
    {
      key: purpose === 'SITE_VISIT_FEE' ? 'siteVisitFee' : 'serviceCharge',
      amount: money(invoice.serviceCharge),
      type: 'charge',
    },
  ];
  if (purpose === 'SERVICE' && invoice.siteVisitFee != null && money(invoice.siteVisitFee) > 0) {
    items.push({
      key: 'siteVisitFee',
      amount: money(invoice.siteVisitFee),
      type: 'charge',
    });
  }
  if (money(invoice.traderOfferDiscount) > 0) {
    items.push({
      key: 'traderOfferDiscount',
      amount: -money(invoice.traderOfferDiscount),
      type: 'discount',
    });
  }
  if (money(invoice.platformFee) > 0) {
    items.push({
      key: 'platformFee',
      amount: money(invoice.platformFee),
      type: 'fee',
    });
  }
  if (invoice.traderVatAmount != null && money(invoice.traderVatAmount) > 0) {
    items.push({
      key: 'traderVat',
      amount: money(invoice.traderVatAmount),
      type: 'fee',
    });
  }
  if (invoice.platformFeeVat != null && money(invoice.platformFeeVat) > 0) {
    items.push({
      key: 'platformFeeVat',
      amount: money(invoice.platformFeeVat),
      type: 'fee',
    });
  } else if (money(invoice.tax) > 0 && (!invoice.traderVatAmount || money(invoice.traderVatAmount) === 0)) {
    items.push({ key: 'tax', amount: money(invoice.tax), type: 'fee' });
  }
  if (money(invoice.promoDiscount) > 0) {
    items.push({
      key: 'promoDiscount',
      amount: -money(invoice.promoDiscount),
      type: 'discount',
    });
  }
  return items;
};

const resolveInvoicePurpose = (
  job: {
    quoteType?: JobQuoteType | null;
    siteVisitRequested?: boolean;
    quotes?: Array<{ id: string }>;
  },
  invoice?: {
    siteVisitFee?: Prisma.Decimal | null;
    materialsTotal?: Prisma.Decimal | null;
  } | null
): 'SERVICE' | 'SITE_VISIT_FEE' => {
  if (
    (job.quotes && job.quotes.length > 0) ||
    (invoice?.siteVisitFee != null && money(invoice.siteVisitFee) > 0) ||
    (invoice?.materialsTotal != null && money(invoice.materialsTotal) > 0)
  ) {
    return 'SERVICE';
  }
  return job.quoteType === JobQuoteType.ONSITE || job.siteVisitRequested
    ? 'SITE_VISIT_FEE'
    : 'SERVICE';
};

/** Payment-request invoices: a trader site-visit fee request bills the visit, every other request the service. */
const invoicePurposeOf = (invoice: InvoiceWithRelations): 'SERVICE' | 'SITE_VISIT_FEE' =>
  invoice.paymentRequest
    ? invoice.paymentRequest.type === TraderPaymentRequestType.SITE_VISIT_FEE
      ? 'SITE_VISIT_FEE'
      : 'SERVICE'
    : resolveInvoicePurpose(invoiceContext(invoice).job, invoice);

const invoiceLineItems = (invoice: InvoiceWithRelations, purpose: 'SERVICE' | 'SITE_VISIT_FEE') => {
  const request = invoice.paymentRequest;
  if (!request) return buildLineItems(invoice, purpose);
  const [, ...feesAndDiscounts] = buildLineItems(invoice);
  const charges = [
    { key: 'serviceCharge', amount: money(invoice.serviceCharge), type: 'charge' as const },
    { key: 'materialsTotal', amount: money(request.materialsTotal), type: 'charge' as const },
    { key: 'siteVisitFee', amount: money(request.siteVisitFee), type: 'charge' as const },
  ].filter((item) => item.amount > 0);
  return [...charges, ...feesAndDiscounts];
};

const formatTimeSlotRange = (timeSlot?: string | null) => {
  // No static slot ranges — return the stored timeSlot value only.
  return timeSlot?.trim() || null;
};

const currencySymbol = (code: string) =>
  ({ EUR: '€', GBP: '£', USD: '$', INR: '₹' }[code] ?? code);

const buildPromoTitle = (input: {
  discountType: DiscountType;
  discountValue: number;
  currencyCode: string;
  offerTitle?: string | null;
  categoryName?: string | null;
}) => {
  if (input.offerTitle?.trim()) return input.offerTitle.trim();
  const cat = input.categoryName?.trim() || 'All Category';
  const sym = currencySymbol(input.currencyCode);
  if (input.discountType === DiscountType.PERCENTAGE) {
    return `${input.discountValue}% OFF ${cat}`;
  }
  if (input.discountType === DiscountType.FREE_SERVICE) {
    return `Free Service — ${cat}`;
  }
  return `${sym}${input.discountValue} Off ${cat}`;
};

/** Payment Details → Brisk Offers bottom sheet items (promo codes). */
const loadBriskOffersSheet = async (jobCategoryId?: string | null, userId?: string | null) => {
  const now = new Date();
  let codes = await prisma.promoCode.findMany({
    where: livePromoWhere(now),
    orderBy: { createdAt: 'desc' },
    include: {
      offer: { select: { id: true, title: true, status: true, validFrom: true, validUntil: true } },
    },
    take: 50,
  });
  codes = codes.filter((code) => isPromoRedeemable(code, now));

  if (userId) {
    const { usedOfferIds, usedPromoCodes } = await getUsedOffersAndPromoCodesForUser(userId);
    if (usedOfferIds.size > 0 || usedPromoCodes.size > 0) {
      codes = codes.filter((code) => {
        const codeUpper = code.code.trim().toUpperCase();
        if (usedPromoCodes.has(codeUpper)) return false;
        if (code.offerId && usedOfferIds.has(code.offerId)) return false;
        return true;
      });
    }
  }

  const categoryIds = Array.from(
    new Set(
      codes
        .flatMap((c) => (c.categoryScope ? c.categoryScope.split(',').map((s) => s.trim()) : []))
        .filter(Boolean)
    )
  );
  const categories = categoryIds.length
    ? await prisma.category.findMany({
        where: { id: { in: categoryIds } },
        select: { id: true, name: true },
      })
    : [];
  const categoryNameById = new Map(categories.map((c) => [c.id, c.name]));

  const items = codes.map((code) => {
    const scopeIds = code.categoryScope
      ? code.categoryScope.split(',').map((s) => s.trim()).filter(Boolean)
      : [];
    const primaryCategoryId = scopeIds[0] ?? null;
    const categoryName = primaryCategoryId
      ? categoryNameById.get(primaryCategoryId) ?? null
      : null;
    const discountValue = money(code.discountValue);
    const title = buildPromoTitle({
      discountType: code.discountType,
      discountValue,
      currencyCode: code.currencyCode,
      offerTitle: code.offer?.title,
      categoryName,
    });

    return {
      id: code.id,
      title,
      code: code.code,
      couponCode: code.code,
      discountType: code.discountType,
      discountValue,
      currencyCode: code.currencyCode,
      categoryId: primaryCategoryId ?? '',
      categoryIds: scopeIds,
      categoryName: categoryName ?? (scopeIds.length ? '' : 'All'),
      categoryScope: code.categoryScope ?? '',
      validFrom: code.validFrom,
      validUntil: code.validUntil,
      offerId: code.offerId ?? '',
      appliesToJobCategory:
        !jobCategoryId ||
        scopeIds.length === 0 ||
        scopeIds.includes(jobCategoryId),
    };
  });

  // Prefer codes that apply to this job category first, then others for browsing.
  items.sort((a, b) => Number(b.appliesToJobCategory) - Number(a.appliesToJobCategory));

  const categoryFilters = [
    { key: 'ALL', categoryId: '' },
    ...categories.map((c) => ({ key: c.id, name: c.name, categoryId: c.id })),
  ];

  return {
    applyPath: '/invoices/{invoiceId}/apply-promo',
    categoryFilters,
    items,
    /** Alias — same list for mobile models that expect promoCodes */
    promoCodes: items,
  };
};

const serializeBooking = (booking: ReturnType<typeof invoiceContext>['booking']) =>
  booking
    ? {
        id: booking.id,
        bookingRef: booking.bookingRef,
        status: booking.status,
        scheduledDate: booking.scheduledDate
          ? toCalendarDateTime(booking.scheduledDate)
          : null,
        scheduledDateKey: booking.scheduledDate
          ? toCalendarDateKey(booking.scheduledDate)
          : null,
      }
    : null;

const serializeScheduleFields = (
  scheduledDate: Date | null | undefined,
  timeSlot?: string | null
) => {
  if (!scheduledDate) {
    return {
      scheduledDate: null as Date | null,
      scheduledDateKey: null as string | null,
      scheduleDisplay: null as string | null,
      timeSlot: timeSlot ?? null,
    };
  }
  const key = toCalendarDateKey(scheduledDate);
  return {
    scheduledDate: toCalendarDateTime(scheduledDate),
    scheduledDateKey: key,
    scheduleDisplay: formatScheduleDisplay(key, timeSlot),
    timeSlot: timeSlot ?? null,
  };
};

const serializeInvoice = (invoice: InvoiceWithRelations) => {
  const { job, trader, booking } = invoiceContext(invoice);
  const paymentDetails = resolveJobPaymentDetails({
    serviceCharge: invoice.serviceCharge,
    booking: { invoice },
    paymentRequests: invoice.paymentRequest ? [invoice.paymentRequest] : null,
  });
  const purpose = invoicePurposeOf(invoice);
  const breakdown = serializeInvoiceBreakdown(invoice, purpose);
  const request = invoice.paymentRequest;
  const serviceProvider =
    trader?.businessName || trader?.user?.fullName || null;
  const orderId = invoice.invoiceNumber || booking?.bookingRef || invoice.id;
  const slotRange = formatTimeSlotRange(job.timeSlot);
  const sym = currencySymbol(invoice.currencyCode);
  const isGbp = invoice.currencyCode.toUpperCase() === 'GBP';
  const defaultServiceVatPct = isGbp
    ? Number(getPlatformSetting('pricing.vat.uk_standard_rate') ?? 20)
    : Number(getPlatformSetting('pricing.vat.trader_standard_rate') ?? 13.5);
  const feeVatPct = isGbp
    ? Number(getPlatformSetting('pricing.vat.uk_standard_rate') ?? 20)
    : Number(getPlatformSetting('pricing.vat.platform_fee_rate') ?? 23);
  const effectiveMaterials = request ? money(request.materialsTotal) : breakdown.materialsTotal;
  const effectiveSiteVisit = request ? money(request.siteVisitFee) : breakdown.siteVisitFee;
  const serviceVatPct = resolveDisplayedTraderVatPercent({
    storedRate:
      invoice.traderVatRate != null
        ? money(invoice.traderVatRate)
        : request?.vatRate != null
          ? money(request.vatRate)
          : defaultServiceVatPct / 100,
    vatAmount: breakdown.traderVatAmount,
    taxableBase: round2(
      Math.max(0, breakdown.serviceCharge - breakdown.traderOfferDiscount - breakdown.promoDiscount) +
        effectiveMaterials +
        (purpose === 'SITE_VISIT_FEE' ? breakdown.siteVisitFee : effectiveSiteVisit)
    ),
    standardPercent: defaultServiceVatPct,
  });

  const formatCur = (amt: number) => {
    const isNegative = amt < 0;
    const abs = Math.abs(amt);
    return `${isNegative ? '-' : ''}${sym} ${abs.toFixed(2)}`;
  };

  const feeMeta = resolvePlatformFeeDisplayMeta(job);
  const paymentSummaryList = buildCustomerPaymentSummaryList({
    serviceFee: purpose === 'SITE_VISIT_FEE' ? breakdown.siteVisitFee : breakdown.serviceCharge,
    serviceLabel: purpose === 'SITE_VISIT_FEE' ? 'Site Visit Fee' : 'Service Fee',
    traderDiscount: breakdown.traderOfferDiscount,
    materialsTotal: effectiveMaterials,
    siteVisitFee: purpose === 'SITE_VISIT_FEE' ? 0 : effectiveSiteVisit,
    promoDiscount: breakdown.promoDiscount,
    platformFee: breakdown.platformFee,
    platformFeeType: feeMeta.platformFeeType,
    platformFeePercentage: feeMeta.platformFeePercentage,
    currencySymbol: sym,
    traderVatAmount: breakdown.traderVatAmount,
    traderVatPercent: serviceVatPct,
    platformFeeVat: breakdown.platformFeeVat,
    platformFeeVatPercent: feeVatPct,
    totalVat: breakdown.tax,
    formatCur,
  });

  return {
    id: invoice.id,
    invoiceNumber: invoice.invoiceNumber,
    orderId,
    status: invoice.status,
    createdAt: invoice.createdAt,
    updatedAt: invoice.updatedAt,
    paymentMethod: paymentDetails.paymentMethod,
    paymentMethodLabel: paymentDetails.paymentMethodLabel,
    isKlarna: paymentDetails.isKlarna,
    paymentStatus: paymentDetails.paymentStatus,
    paymentDetails,
    ...breakdown,
    materialsTotal: effectiveMaterials,
    siteVisitFee: effectiveSiteVisit,
    vatRate: request ? money(request.vatRate) : 0,
    currencySymbol: sym,
    formattedTotalAmount: formatCur(breakdown.totalAmount),
    paymentSummaryList,
    serviceSummary: {
      categoryName: job.category?.name ?? '',
      subcategoryName: job.subcategory?.name ?? '',
      title: job.title,
      paymentRequestTitle: request?.title ?? null,
      paymentRequestDescription: request?.description ?? null,
      orderId,
      jobRef: job.jobRef,
      serviceProvider: serviceProvider ?? '',
      ...serializeScheduleFields(job.scheduledDate, job.timeSlot),
      timeSlotRange: slotRange ?? '',
    },
    job: {
      id: job.id,
      jobRef: job.jobRef,
      title: job.title,
      description: job.description,
      status: job.status,
      quoteType: job.quoteType,
      siteVisitRequested: job.siteVisitRequested,
      siteVisitFee: job.siteVisitFee != null ? money(job.siteVisitFee) : null,
      ...serializeScheduleFields(job.scheduledDate, job.timeSlot),
      durationLabel: job.durationLabel,
      addressLine: job.addressLine,
      city: job.city,
      postcode: job.postcode,
      category: job.category
        ? {
            id: job.category.id,
            name: job.category.name,
            iconUrl: resolveCategoryIconUrl(job.category),
          }
        : null,
      subcategory: job.subcategory
        ? {
            id: job.subcategory.id,
            name: job.subcategory.name,
            iconUrl: resolveSubcategoryIconUrl(job.subcategory),
          }
        : null,
      offer: job.offer
        ? {
            id: job.offer.id,
            title: job.offer.title,
            discountType: job.offer.discountType,
            discountValue: money(job.offer.discountValue),
            discountLabel: job.offer.discountLabel,
            currencyCode: job.offer.currencyCode,
          }
        : null,
      offerApplied: Boolean(job.offer),
      coverPhotoUrl: job.photos[0]?.photoUrl ?? null,
    },
    trader: trader
      ? {
          id: trader.id,
          businessName: trader.businessName,
          fullName: trader.user?.fullName ?? null,
          displayName: trader.businessName || trader.user?.fullName || null,
          avgRating: publicTraderRating(trader.avgRating, trader._count?.ratingsReceived),
          reviewsCount: trader._count?.ratingsReceived ?? 0,
          topRated: trader.topRated,
          isVerified: trader.verificationStatus === 'VERIFIED',
          yearsExperience: trader.yearsExperience ?? 0,
          profilePhotoUrl:
            trader.profilePhotoUrl ?? trader.user?.profilePhotoUrl ?? null,
        }
      : null,
    billingTypes: [
      { key: 'INDIVIDUAL' },
      { key: 'COMPANY' },
    ],
    /** True when a promo discount is on the invoice. */
    promoApplied: money(invoice.promoDiscount) > 0 || Boolean(invoice.appliedPromoCode?.trim()),
    /** Currently applied promo code (uppercase), or null if none. */
    promoCode: invoice.appliedPromoCode ?? null,
    alreadyApplied: money(invoice.promoDiscount) > 0 || Boolean(invoice.appliedPromoCode?.trim()),
    canApplyPromo: !(money(invoice.promoDiscount) > 0 || Boolean(invoice.appliedPromoCode?.trim())),
  };
};

const buildReceipt = async (paymentId: string, userId: string) => {
  const payment = await prisma.payment.findFirst({
    where: { id: paymentId, userId },
    include: {
      invoice: {
        include: invoiceOwnershipInclude,
      },
    },
  });
  if (!payment) throw new NotFoundError('Payment not found.');

  const invoice = payment.invoice;
  const { job, trader, booking } = invoiceContext(invoice);
  const amountPaid = money(payment.amount);
  const isPaid = payment.status === PaymentStatus.COMPLETED;
  const purpose = invoicePurposeOf(invoice);

  const isPartialPayment = invoice.paymentRequest?.type === TraderPaymentRequestType.PARTIAL;

  /** Final payment success → allow rating trader when full job is completed, final payment made, and unrated. */
  let canRate = false;
  if (isPaid && trader && job.status === JobStatus.COMPLETED && !isPartialPayment) {
    const hasPendingRequests = await prisma.traderPaymentRequest.count({
      where: {
        jobId: job.id,
        status: { in: [TraderPaymentRequestStatus.SENT, TraderPaymentRequestStatus.PENDING] },
      },
    });

    if (hasPendingRequests === 0) {
      const bookingId = booking?.id;
      const hasReview = bookingId
        ? await prisma.ratingReview.findUnique({ where: { bookingId }, select: { id: true } })
        : await prisma.ratingReview.findFirst({
            where: { booking: { jobId: job.id } },
            select: { id: true },
          });
      canRate = !hasReview;
    }
  }

  return {
    paymentId: payment.id,
    transactionId: payment.transactionRef,
    transactionRef: payment.transactionRef,
    status: payment.status,
    method: payment.method,
    paymentMethod: payment.method,
    paymentMethodLabel: formatPaymentMethodLabel(payment.method),
    isKlarna: isKlarnaMethod(payment.method),
    amount: amountPaid,
    amountPaid,
    currencyCode: payment.currencyCode,
    currencySymbol: currencySymbol(payment.currencyCode),
    paidAt: payment.paidAt,
    cardLast4: payment.cardLast4,
    cardBrand: payment.cardBrand,
    billingType: payment.billingType,
    companyName: payment.companyName,
    purpose,
    /** true → user can rate trader; false during partial payments until full completion & final payment */
    canRate,
    /** true → open rating bottom sheet; submit POST /jobs/{jobId}/review */
    openRatingSheet: canRate,
    jobId: job.id,
    /** Success screen steps — keys only; labels owned by mobile. */
    timeline: [
      { key: 'PAID', completed: isPaid, at: payment.paidAt },
      {
        key: 'CONFIRMED',
        completed: isPaid,
        at: isPaid ? payment.paidAt : null,
      },
      { key: 'SERVICE', completed: false, at: null },
    ],
    receiptSummary: {
      transactionId: payment.transactionRef,
      date: payment.paidAt,
      amountPaid,
    },
    actions: {
      viewJob: {
        method: 'GET',
        path: `/jobs/${job.id}`,
      },
      ...(canRate
        ? {
            submitRating: {
              method: 'POST',
              path: `/jobs/${job.id}/review`,
            },
          }
        : {}),
      backToHome: { path: '/' },
    },
    invoice: {
      id: invoice.id,
      invoiceNumber: invoice.invoiceNumber,
      orderId: invoice.invoiceNumber || booking?.bookingRef || invoice.id,
      status: invoice.status,
      purpose,
      ...serializeInvoiceBreakdown(invoice),
      lineItems: invoiceLineItems(invoice, purpose),
    },
    booking: serializeBooking(booking),
    job: {
      id: job.id,
      jobRef: job.jobRef,
      title: job.title,
      status: job.status,
      canRate,
      quoteType: job.quoteType,
      siteVisitRequested: job.siteVisitRequested,
      ...serializeScheduleFields(job.scheduledDate, job.timeSlot),
      durationLabel: job.durationLabel,
      addressLine: job.addressLine,
      city: job.city,
      postcode: job.postcode,
      category: job.category
        ? {
            id: job.category.id,
            name: job.category.name,
            iconUrl: resolveCategoryIconUrl(job.category),
          }
        : null,
      subcategory: job.subcategory
        ? {
            id: job.subcategory.id,
            name: job.subcategory.name,
            iconUrl: resolveSubcategoryIconUrl(job.subcategory),
          }
        : null,
    },
    trader: trader
      ? {
          id: trader.id,
          businessName: trader.businessName,
          fullName: trader.user?.fullName ?? null,
          displayName: trader.businessName || trader.user?.fullName || null,
          avgRating: publicTraderRating(trader.avgRating, trader._count?.ratingsReceived),
          reviewsCount: trader._count?.ratingsReceived ?? 0,
          isVerified: trader.verificationStatus === 'VERIFIED',
        }
      : null,
  };
};

/** Recompute fee/total from stored line amounts so GET never drifts. */
const ensureInvoiceTotalsConsistent = async (invoice: InvoiceWithRelations) => {
  // Payment-request invoices keep the trader's billed totals (materials, site visit, VAT).
  if (invoice.status !== InvoiceStatus.UNPAID || invoice.paymentRequestId) return invoice;

  const { trader, job } = invoiceContext(invoice);
  const purpose = resolveInvoicePurpose(job, invoice);
  const pricingRule = await resolvePricingRuleForJob({
    subcategoryId: (job as any)?.subcategory?.id ?? (job as any)?.subcategoryId,
    categoryId: (job as any)?.category?.id ?? (job as any)?.categoryId,
  });

  const acceptedQuote = (job as { quotes?: Array<{
    paymentType?: string | null;
    quotedAmount?: Prisma.Decimal | number;
    milestones?: Array<{ amount: Prisma.Decimal | number; status: any; isPaid: boolean }>;
  }> }).quotes?.[0];
  const dueMilestone =
    acceptedQuote && isMilestonePaymentType(acceptedQuote.paymentType)
      ? resolveQuoteSummaryServiceCharge(
          acceptedQuote.paymentType,
          acceptedQuote.quotedAmount ?? 0,
          acceptedQuote.milestones
        )
      : 0;
  const serviceCharge =
    dueMilestone > 0 && Math.abs(money(invoice.serviceCharge) - dueMilestone) > 0.009
      ? dueMilestone
      : money(invoice.serviceCharge);

  const breakdown = computeInvoiceBreakdown({
    serviceCharge,
    traderOfferDiscount: money(invoice.traderOfferDiscount),
    promoDiscount: money(invoice.promoDiscount),
    materialsTotal: money(invoice.materialsTotal),
    siteVisitFee: money(invoice.siteVisitFee),
    isTraderVatRegistered: resolveIsTraderVatRegistered(trader),
    currencyCode: invoice.currencyCode,
    purpose,
    pricingRule,
  });

  const drift =
    money(invoice.serviceCharge) !== breakdown.serviceCharge ||
    money(invoice.platformFee) !== breakdown.platformFee ||
    money(invoice.tax) !== breakdown.tax ||
    money(invoice.totalAmount) !== breakdown.totalAmount ||
    money(invoice.promoDiscount) !== breakdown.promoDiscount ||
    money(invoice.platformFeeVat) !== breakdown.platformFeeVat ||
    money(invoice.traderVatAmount) !== breakdown.traderVatAmount;

  if (!drift) return invoice;

  return prisma.invoice.update({
    where: { id: invoice.id },
    data: {
      serviceCharge: breakdown.serviceCharge,
      promoDiscount: breakdown.promoDiscount,
      platformFee: breakdown.platformFee,
      platformFeeVat: breakdown.platformFeeVat,
      traderVatRate: breakdown.traderVatRate,
      traderVatAmount: breakdown.traderVatAmount,
      twoThirdsRuleTriggered: breakdown.twoThirdsRuleTriggered,
      tax: breakdown.tax,
      totalAmount: breakdown.totalAmount,
    },
    include: invoiceOwnershipInclude,
  });
};

export const getInvoice = async (userId: string, invoiceId: string) => {
  const invoice = await prisma.invoice.findUnique({
    where: { id: invoiceId },
    include: invoiceOwnershipInclude,
  });
  if (!invoice) throw new NotFoundError('Invoice not found.');
  assertInvoiceOwner(invoice, userId);
  const consistent = await ensureInvoiceTotalsConsistent(invoice);
  const base = serializeInvoice(consistent);
  const briskOffers = base.alreadyApplied
    ? {
        applyPath: '/invoices/{invoiceId}/apply-promo',
        categoryFilters: [],
        items: [],
        promoCodes: [],
      }
    : await loadBriskOffersSheet(invoiceContext(consistent).job.categoryId, userId);
  return {
    ...base,
    briskOffers,
    promoCodes: briskOffers.items,
  };
};

/** Clear promo when customer revisits location / republish while still unpaid. */
export const clearInvoicePromoIfApplied = async (invoiceId: string) => {
  const invoice = await prisma.invoice.findUnique({
    where: { id: invoiceId },
    include: {
      booking: {
        include: {
          job: {
            select: {
              quoteType: true,
              siteVisitRequested: true,
              quotes: { where: { status: QuoteStatus.ACCEPTED }, select: { id: true }, take: 1 },
            },
          },
          trader: { select: { isVatRegistered: true } },
        },
      },
    },
  });
  if (!invoice?.booking || invoice.status !== InvoiceStatus.UNPAID) return;
  if (money(invoice.promoDiscount) <= 0 && !invoice.appliedPromoCode) return;

  const purpose = resolveInvoicePurpose(invoice.booking.job, invoice);
  const trader = invoice.booking.trader;
  const pricingRule = await resolvePricingRuleForJob({
    subcategoryId: (invoice.booking.job as any)?.subcategory?.id ?? (invoice.booking.job as any)?.subcategoryId,
    categoryId: (invoice.booking.job as any)?.category?.id ?? (invoice.booking.job as any)?.categoryId,
  });
  const breakdown = computeInvoiceBreakdown({
    serviceCharge: money(invoice.serviceCharge),
    traderOfferDiscount: money(invoice.traderOfferDiscount),
    promoDiscount: 0,
    materialsTotal: money(invoice.materialsTotal),
    siteVisitFee: money(invoice.siteVisitFee),
    isTraderVatRegistered: resolveIsTraderVatRegistered(trader),
    currencyCode: invoice.currencyCode,
    purpose,
    pricingRule,
  });

  const previousPromoCode = invoice.appliedPromoCode?.trim() || null;

  await prisma.$transaction(async (tx) => {
    await tx.invoice.update({
      where: { id: invoiceId },
      data: {
        promoDiscount: breakdown.promoDiscount,
        appliedPromoCode: null,
        platformFee: breakdown.platformFee,
        platformFeeVat: breakdown.platformFeeVat,
        traderVatRate: breakdown.traderVatRate,
        traderVatAmount: breakdown.traderVatAmount,
        twoThirdsRuleTriggered: breakdown.twoThirdsRuleTriggered,
        tax: breakdown.tax,
        totalAmount: breakdown.totalAmount,
      },
    });

    if (previousPromoCode) {
      await tx.loyaltyRedemption.updateMany({
        where: {
          redeemCode: { equals: previousPromoCode, mode: 'insensitive' },
          status: 'used',
        },
        data: { status: 'claimed' },
      });
    }
  });
};

const resolveLoyaltyOfferDiscount = (
  offer: { title: string; description?: string | null },
  pointsSpent: number
): { discountType: DiscountType; discountValue: number } => {
  const text = `${offer.title} ${offer.description ?? ''}`;

  const pctMatch = text.match(/(\d+(?:\.\d+)?)\s*%/);
  if (pctMatch) {
    const val = Number(pctMatch[1]);
    if (Number.isFinite(val) && val > 0 && val <= 100) {
      return { discountType: DiscountType.PERCENTAGE, discountValue: val };
    }
  }

  const fixedMatch =
    text.match(/[€£$]\s*(\d+(?:\.\d+)?)/) ||
    text.match(/(\d+(?:\.\d+)?)\s*(?:eur|euro|euros|gbp|pounds?)\b/i) ||
    text.match(/\b(?:eur|gbp)\s*(\d+(?:\.\d+)?)/i);
  if (fixedMatch) {
    const val = Number(fixedMatch[1]);
    if (Number.isFinite(val) && val > 0) {
      return { discountType: DiscountType.FLAT, discountValue: val };
    }
  }

  // Fallback: 100 BRP = 1 currency unit (minimum 1)
  return {
    discountType: DiscountType.FLAT,
    discountValue: Math.max(1, Math.round((pointsSpent / 100) * 100) / 100),
  };
};

export const applyPromo = async (userId: string, invoiceId: string, input: ApplyPromoInput) => {
  const invoice = await prisma.invoice.findUnique({
    where: { id: invoiceId },
    include: invoiceOwnershipInclude,
  });
  if (!invoice) throw new NotFoundError('Invoice not found.');
  assertInvoiceOwner(invoice, userId);

  if (invoice.status !== InvoiceStatus.UNPAID) {
    throw new BadRequestError('Promo codes can only be applied to unpaid invoices.');
  }
  if (invoice.paymentRequestId) {
    throw new BadRequestError('Promo codes cannot be applied to a trader payment request.');
  }
  if (money(invoice.promoDiscount) > 0 || Boolean(invoice.appliedPromoCode?.trim())) {
    throw new BadRequestError(
      'A promo code has already been applied to this invoice and cannot be reapplied or replaced.'
    );
  }

  const code = input.code.trim().toUpperCase();
  const now = new Date();
  const promo = await prisma.promoCode.findFirst({
    where: {
      code: { equals: code, mode: 'insensitive' },
    },
    include: {
      offer: { select: { status: true, validFrom: true, validUntil: true } },
    },
  });

  let discountType: DiscountType;
  let discountValue: number;
  let resolvedCode: string;
  let loyaltyRedemptionId: string | null = null;

  if (promo) {
    if (!promo.active) {
      throw new BadRequestError('Invalid or inactive promo code.');
    }
    if (promo.validFrom.getTime() > now.getTime() || promo.validUntil.getTime() < now.getTime()) {
      throw new BadRequestError('This promo code is not currently valid.');
    }
    if (!isPromoRedeemable(promo, now)) {
      throw new BadRequestError('This promo code is not linked to an active offer.');
    }

    if (promo.categoryScope) {
      const jobCategoryId = invoiceContext(invoice).job.categoryId;
      const jobCategoryName = invoiceContext(invoice).job.category.name;
      const scope = promo.categoryScope.trim();
      const matchesId = scope.toLowerCase() === jobCategoryId.toLowerCase();
      const matchesName = scope.toLowerCase() === jobCategoryName.toLowerCase();
      if (!matchesId && !matchesName) {
        throw new BadRequestError('This promo code does not apply to this job category.');
      }
    }

    discountType = promo.discountType;
    discountValue = money(promo.discountValue);
    resolvedCode = promo.code.toUpperCase();
  } else {
    const redemption = await prisma.loyaltyRedemption.findFirst({
      where: {
        redeemCode: { equals: code, mode: 'insensitive' },
      },
      include: {
        loyaltyAccount: { select: { userId: true } },
        loyaltyOffer: { select: { title: true, description: true } },
      },
    });

    if (!redemption) {
      throw new BadRequestError('Invalid or inactive promo code.');
    }
    if (redemption.loyaltyAccount.userId !== userId) {
      throw new BadRequestError('This reward code does not belong to your account.');
    }
    if (redemption.status === 'used') {
      throw new BadRequestError('This reward code has already been used.');
    }
    if (redemption.status !== 'claimed') {
      throw new BadRequestError('This reward code is no longer active.');
    }
    if (redemption.validUntil.getTime() < now.getTime()) {
      throw new BadRequestError('This reward code has expired.');
    }

    const loyaltyDiscount = resolveLoyaltyOfferDiscount(
      redemption.loyaltyOffer,
      redemption.pointsSpent
    );
    discountType = loyaltyDiscount.discountType;
    discountValue = loyaltyDiscount.discountValue;
    resolvedCode = redemption.redeemCode.toUpperCase();
    loyaltyRedemptionId = redemption.id;
  }

  const serviceCharge = money(invoice.serviceCharge);
  const traderOfferDiscount = money(invoice.traderOfferDiscount);
  const postOffer = Math.max(serviceCharge - traderOfferDiscount, 0);
  const promoDiscount = computePromoDiscount(postOffer, discountType, discountValue);

  // Must preserve SITE_VISIT_FEE (platformFee = 0). Omitting purpose defaulted to SERVICE
  // and added 10% fee, cancelling the promo (e.g. €30 − €3 + €3 = €30).
  const { trader, job } = invoiceContext(invoice);
  const purpose = resolveInvoicePurpose(job, invoice);
  const pricingRule = await resolvePricingRuleForJob({
    subcategoryId: (job as any)?.subcategory?.id ?? (job as any)?.subcategoryId,
    categoryId: (job as any)?.category?.id ?? (job as any)?.categoryId,
  });
  const breakdown = computeInvoiceBreakdown({
    serviceCharge,
    traderOfferDiscount,
    promoDiscount,
    materialsTotal: money(invoice.materialsTotal),
    siteVisitFee: money(invoice.siteVisitFee),
    isTraderVatRegistered: resolveIsTraderVatRegistered(trader),
    currencyCode: invoice.currencyCode,
    purpose,
    pricingRule,
  });

  const promoCode = resolvedCode;

  const updated = await prisma.$transaction(async (tx) => {
    const inv = await tx.invoice.update({
      where: { id: invoiceId },
      data: {
        promoDiscount: breakdown.promoDiscount,
        appliedPromoCode: promoCode,
        platformFee: breakdown.platformFee,
        platformFeeVat: breakdown.platformFeeVat,
        traderVatRate: breakdown.traderVatRate,
        traderVatAmount: breakdown.traderVatAmount,
        twoThirdsRuleTriggered: breakdown.twoThirdsRuleTriggered,
        tax: breakdown.tax,
        totalAmount: breakdown.totalAmount,
      },
    });

    if (loyaltyRedemptionId) {
      await tx.loyaltyRedemption.update({
        where: { id: loyaltyRedemptionId },
        data: { status: 'used' },
      });
    }

    return inv;
  });

  emitInvoiceUpdated({
    invoiceId: updated.id,
    jobId: invoiceContext(invoice).job.id,
    status: updated.status,
    totalAmount: money(updated.totalAmount),
    promoDiscount: money(updated.promoDiscount),
    promoApplied: money(updated.promoDiscount) > 0,
    customerId: userId,
    at: new Date().toISOString(),
  });

  return {
    invoiceId,
    promoApplied: true,
    alreadyApplied: false,
    promoCode,
  };
};

export const createPaymentIntent = async (userId: string, input: CreatePaymentIntentInput) => {
  let targetInvoiceId = input.invoiceId;
  if (!targetInvoiceId && input.quoteId) {
    const quote = await prisma.quote.findUnique({
      where: { id: input.quoteId },
      include: {
        milestones: { orderBy: { sortOrder: 'asc' } },
        job: {
          include: {
            booking: {
              include: { invoice: true },
            },
            paymentRequests: {
              where: {
                type: TraderPaymentRequestType.SITE_VISIT_FEE,
                status: TraderPaymentRequestStatus.PAID,
              },
              select: { id: true, type: true, status: true },
              take: 1,
            },
          },
        },
      },
    });
    if (!quote) throw new NotFoundError('Quote not found.');
    if (quote.job?.customerId !== userId) {
      throw new ForbiddenError('You do not have access to this quote.');
    }
    const existingInvoice = quote.job?.booking?.invoice ?? null;
    targetInvoiceId =
      existingInvoice && existingInvoice.status === InvoiceStatus.PAID
        ? existingInvoice.id
        : existingInvoice?.id ?? undefined;

    if (quote.job) {
      const pricingRule = await resolvePricingRuleForJob({
        subcategoryId: (quote.job as any)?.subcategory?.id ?? (quote.job as any)?.subcategoryId,
        categoryId: (quote.job as any)?.category?.id ?? (quote.job as any)?.categoryId,
      });
      const isMilestone = String(quote.paymentType) === 'MILESTONE';
      const firstMilestone = isMilestone
        ? quote.milestones.find((m) => !m.isPaid) ?? quote.milestones[0]
        : null;
      const serviceCharge = firstMilestone
        ? money(firstMilestone.amount)
        : money(quote.quotedAmount);
      const siteVisitAlreadyPaid = isSiteVisitFeeSettled({
        siteVisitRequested: quote.job.siteVisitRequested,
        siteVisitFee: quote.job.siteVisitFee,
        paymentRequests: quote.job.paymentRequests,
        bookingInvoice: quote.job.booking?.invoice ?? null,
      });
      const uncollectedSiteVisitFee =
        Boolean(quote.job.siteVisitRequested) && !siteVisitAlreadyPaid
          ? money(quote.job.siteVisitFee ?? 0)
          : 0;
      const breakdown = computeInvoiceBreakdown({
        serviceCharge,
        siteVisitFee: uncollectedSiteVisitFee,
        traderOfferDiscount: 0,
        currencyCode: quote.currencyCode || 'EUR',
        purpose: 'SERVICE',
        pricingRule,
      });

      // Milestone Accept & Pay: rebuild unpaid booking invoice if service amount is wrong
      // (e.g. old invoice used full quote instead of M1).
      const existingUnpaid =
        existingInvoice && existingInvoice.status !== InvoiceStatus.PAID ? existingInvoice : null;
      const needsMilestoneInvoiceFix =
        Boolean(isMilestone && existingUnpaid) &&
        Math.abs(money(existingUnpaid!.serviceCharge) - serviceCharge) > 0.009;

      if ((!targetInvoiceId || needsMilestoneInvoiceFix) && existingInvoice?.status !== InvoiceStatus.PAID) {
        let bookingId = quote.job.booking?.id;
        if (!bookingId) {
          const b = await prisma.booking.create({
            data: {
              bookingRef: generateBookingRef(),
              jobId: quote.job.id,
              traderId: quote.traderId,
              customerId: userId,
              scheduledDate: quote.job.scheduledDate ?? new Date(),
              status: BookingStatus.SCHEDULED,
            },
          });
          bookingId = b.id;
        }
        if (needsMilestoneInvoiceFix && existingUnpaid) {
          const updated = await prisma.invoice.update({
            where: { id: existingUnpaid.id },
            data: {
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
          targetInvoiceId = updated.id;
        } else if (!targetInvoiceId) {
          const inv = await prisma.invoice.create({
            data: {
              invoiceNumber: generateInvoiceNumber(),
              bookingId,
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
          targetInvoiceId = inv.id;
        }
      }
    }
  }
  if (!targetInvoiceId) throw new NotFoundError('Invoice not found.');

  const invoice = await prisma.invoice.findUnique({
    where: { id: targetInvoiceId },
    include: invoiceOwnershipInclude,
  });
  if (!invoice) throw new NotFoundError('Invoice not found.');
  assertInvoiceOwner(invoice, userId);
  const context = invoiceContext(invoice);

  if (invoice.status === InvoiceStatus.PAID) {
    throw new BadRequestError('This invoice is already paid.');
  }
  if (invoice.status === InvoiceStatus.REFUNDED) {
    throw new BadRequestError('Cannot pay a refunded invoice.');
  }
  if (
    invoice.paymentRequest &&
    invoice.paymentRequest.status !== TraderPaymentRequestStatus.SENT &&
    invoice.paymentRequest.status !== TraderPaymentRequestStatus.PENDING
  ) {
    throw new BadRequestError(
      `Payment request cannot be paid from status ${invoice.paymentRequest.status}.`
    );
  }

  const existingCompleted = invoice.payments.find((p) => p.status === PaymentStatus.COMPLETED);
  if (existingCompleted) {
    throw new BadRequestError('A completed payment already exists for this invoice.');
  }

  const amount = money(invoice.totalAmount);
  const requiresPayment = amount > 0;
  if (requiresPayment) getStripe();

  // New Pay Now attempt: supersede older pending/failed intents so mobile uses this paymentId,
  // and cancel their Stripe intents so an old sheet can never charge twice.
  const stale = invoice.payments.filter(
    (p) => p.status === PaymentStatus.PENDING || p.status === PaymentStatus.FAILED
  );
  await Promise.all(stale.map((p) => cancelPaymentIntentQuietly(p.stripePaymentIntentId)));
  await prisma.payment.updateMany({
    where: {
      invoiceId: invoice.id,
      status: { in: [PaymentStatus.PENDING, PaymentStatus.FAILED] },
    },
    data: { status: PaymentStatus.FAILED },
  });

  const payment = await prisma.payment.create({
    data: {
      transactionRef: generateTransactionRef(),
      invoiceId: invoice.id,
      userId,
      method: input.method,
      billingType: input.billingType,
      companyName: input.companyName,
      tinNumber: input.tinNumber,
      serviceCharge: money(invoice.serviceCharge),
      feeAmount: money(invoice.platformFee),
      discountAmount: round2(
        money(invoice.traderOfferDiscount) + money(invoice.promoDiscount)
      ),
      amount,
      currencyCode: invoice.currencyCode,
      status: PaymentStatus.PENDING,
    },
  });

  const base = {
    paymentId: payment.id,
    transactionId: payment.transactionRef,
    transactionRef: payment.transactionRef,
    amount: money(payment.amount),
    currencyCode: payment.currencyCode,
    currencySymbol: currencySymbol(payment.currencyCode),
    method: payment.method,
    status: payment.status,
    billingAddress: input.billingAddress ?? null,
    invoiceId: invoice.id,
    orderId: invoice.invoiceNumber || context.booking?.bookingRef || invoice.id,
  };

  // Fully discounted invoice (e.g. free site visit): nothing to charge — confirm completes it.
  if (!requiresPayment) {
    return {
      ...base,
      requiresPayment: false,
      paymentIntentId: null,
      clientSecret: null,
      customerId: null,
      ephemeralKey: null,
      publishableKey: env.STRIPE_PUBLISHABLE_KEY ?? null,
      stripeMerchantIdentifier: env.STRIPE_MERCHANT_IDENTIFIER ?? null,
    };
  }

  try {
    const customerId = await ensureStripeCustomer(userId);
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { fullName: true },
    });

    const isUk = (payment.currencyCode || 'GBP').toUpperCase() === 'GBP';
    const shipping = {
      name: (user?.fullName || invoice.booking?.customer?.fullName || 'Customer').trim(),
      address: {
        line1: context.job.addressLine || 'Property Address',
        city: context.job.city || 'London',
        postal_code: context.job.postcode || 'SW1A 1AA',
        country: isUk ? 'GB' : 'GB',
      },
    };

    const intent = await getStripe().paymentIntents.create(
      {
        amount: toMinorUnits(amount, payment.currencyCode),
        currency: payment.currencyCode.toLowerCase(),
        customer: customerId,
        payment_method_types: ['card', 'klarna'],
        shipping,
        description: `Brisk ${base.orderId} — ${context.job.title}`,
        metadata: {
          kind: STRIPE_KIND_INVOICE,
          paymentId: payment.id,
          invoiceId: invoice.id,
          jobId: context.job.id,
          userId,
        },
      },
      { idempotencyKey: `invoice-payment-${payment.id}` }
    );
    console.log('PaymentIntent ID:', intent.id);
    console.log('Payment Methods:', intent.payment_method_types);
    console.log('Currency:', intent.currency);
    console.log('Amount:', intent.amount);
    console.log('Status:', intent.status);
    console.log('Automatic Payment Methods:', intent.automatic_payment_methods);
    await prisma.payment.update({
      where: { id: payment.id },
      data: { stripePaymentIntentId: intent.id },
    });
    return {
      ...base,
      requiresPayment: true,
      ...(await buildClientPaymentConfig(customerId, intent)),
    };
  } catch (error) {
    await prisma.payment.update({
      where: { id: payment.id },
      data: { status: PaymentStatus.FAILED },
    });
    throw toPaymentError(error);
  }
};

export const confirmPayment = async (userId: string, paymentId: string) => {
  const payment = await prisma.payment.findFirst({
    where: { id: paymentId, userId },
    include: { invoice: true },
  });
  if (!payment) throw new NotFoundError('Payment not found.');

  if (payment.status === PaymentStatus.COMPLETED) {
    return buildReceipt(payment.id, userId);
  }

  // Invoice already paid via another intent (fail-test → new intent → success, then
  // retry confirm on old FAILED paymentId). Return that success receipt — no 400.
  if (payment.invoice.status === InvoiceStatus.PAID) {
    const completed = await prisma.payment.findFirst({
      where: {
        invoiceId: payment.invoiceId,
        userId,
        status: PaymentStatus.COMPLETED,
      },
      orderBy: { paidAt: 'desc' },
    });
    if (completed) {
      return buildReceipt(completed.id, userId);
    }
    throw new BadRequestError('Invoice is already paid.');
  }

  // FAILED is retriable while invoice is still UNPAID.
  if (
    payment.status !== PaymentStatus.PENDING &&
    payment.status !== PaymentStatus.FAILED
  ) {
    throw new BadRequestError(`Payment cannot be confirmed from status ${payment.status}.`);
  }

  if (money(payment.amount) > 0) {
    if (!payment.stripePaymentIntentId) {
      throw new BadRequestError('This payment was not started. Please tap Pay Now again.', {
        code: 'PAYMENT_INTENT_MISSING',
      });
    }
    try {
      const intent = await retrieveSucceededIntent(
        payment.stripePaymentIntentId,
        money(payment.amount),
        payment.currencyCode
      );
      await finalizeInvoicePayment(payment.id, await getChargeDetails(intent));
    } catch (error) {
      throw toPaymentError(error);
    }
  } else {
    await finalizeInvoicePayment(payment.id, null);
  }

  return buildReceipt(payment.id, userId);
};

/**
 * Marks an invoice payment as successful (invoice PAID, offer claim USED, job SCHEDULED).
 * Payment-request invoice: marks the linked trader request PAID instead (FULL_JOB → job COMPLETED).
 * Idempotent — called by both the confirm API and the Stripe webhook; returns false if
 * the payment was already finalized.
 */
export const finalizeInvoicePayment = async (
  paymentId: string,
  charge: ChargeDetails | null
): Promise<boolean> => {
  const payment = await prisma.payment.findUnique({
    where: { id: paymentId },
    include: { invoice: { include: { paymentRequest: { select: { jobId: true } } } } },
  });
  if (!payment || payment.status === PaymentStatus.COMPLETED) return false;

  const userId = payment.userId;
  const paidAt = new Date();
  const method = paymentMethodFromCharge(charge);

  const finalized = await prisma.$transaction(async (tx) => {
    const claimed = await tx.payment.updateMany({
      where: { id: payment.id, status: { not: PaymentStatus.COMPLETED } },
      data: {
        status: PaymentStatus.COMPLETED,
        paidAt,
        cardLast4: charge?.cardLast4 ?? null,
        cardBrand: charge?.cardBrand ?? null,
        ...(method ? { method } : {}),
      },
    });
    if (claimed.count === 0) return null;

    await tx.payment.updateMany({
      where: {
        invoiceId: payment.invoiceId,
        id: { not: payment.id },
        status: { in: [PaymentStatus.PENDING, PaymentStatus.FAILED] },
      },
      data: { status: PaymentStatus.FAILED },
    });

    await tx.invoice.update({
      where: { id: payment.invoiceId },
      data: { status: InvoiceStatus.PAID },
    });

    if (payment.invoice.paymentRequestId) {
      const paidRequest = await markPaymentRequestPaid(tx, payment.invoice.paymentRequestId, {
        paidAt,
        intentId: payment.stripePaymentIntentId,
        details: charge,
        method,
      });
      return { paidRequest };
    }
    if (!payment.invoice.bookingId) return { paidRequest: null };

    // Claim / apply offer only on Payment Successful — create or update → USED.
    // Job goes live (SCHEDULED) only after payment succeeds.
    const booking = await tx.booking.findUnique({
      where: { id: payment.invoice.bookingId },
      include: {
        job: {
          select: {
            id: true,
            claimId: true,
            offerId: true,
            quoteType: true,
            siteVisitRequested: true,
            quotes: {
              where: { status: QuoteStatus.ACCEPTED },
              select: { id: true, paymentType: true },
              take: 1,
            },
          },
        },
      },
    });
    const job = booking?.job;
    if (job) {
      const milestoneQuote =
        job.quotes?.find((q) => q.paymentType === QuotePaymentType.MILESTONE) ??
        (await tx.quote.findFirst({
          where: { jobId: job.id, paymentType: QuotePaymentType.MILESTONE },
          orderBy: { updatedAt: 'desc' },
          select: { id: true },
        }));
      if (milestoneQuote) {
        await markFirstPendingMilestonePaidForQuote(tx, milestoneQuote.id, { paidAt });
      }

      const isOnlySiteVisitFeePayment =
        Boolean(job.siteVisitRequested) &&
        (job.quotes?.length ?? 0) === 0 &&
        money(payment.invoice.platformFee) === 0;

      if (isOnlySiteVisitFeePayment && booking?.traderId) {
        const existingVisitPaid = await tx.traderPaymentRequest.findFirst({
          where: {
            jobId: job.id,
            type: TraderPaymentRequestType.SITE_VISIT_FEE,
            status: TraderPaymentRequestStatus.PAID,
          },
          select: { id: true },
        });
        if (!existingVisitPaid) {
          await tx.traderPaymentRequest.create({
            data: {
              jobId: job.id,
              traderId: booking.traderId,
              customerId: userId,
              type: TraderPaymentRequestType.SITE_VISIT_FEE,
              status: TraderPaymentRequestStatus.PAID,
              title: 'Site Visit Fee',
              description: 'Paid site visit fee',
              serviceCharge: 0,
              materialsTotal: 0,
              siteVisitFee: money(payment.invoice.serviceCharge),
              platformFee: 0,
              platformFeeVat: 0,
              twoThirdsRuleTriggered: Boolean(payment.invoice.twoThirdsRuleTriggered),
              vatRate: money(payment.invoice.traderVatRate),
              vatAmount: money(payment.invoice.traderVatAmount),
              totalAmount: money(payment.invoice.totalAmount),
              currencyCode: payment.invoice.currencyCode || 'EUR',
              paidAt,
            },
          });
        }
      }

      if (booking?.traderId && (job.siteVisitRequested || isOnlySiteVisitFeePayment)) {
        await tx.traderSiteVisitRequest.updateMany({
          where: {
            jobId: job.id,
            traderId: booking.traderId,
            status: {
              in: [
                TraderSiteVisitStatus.PENDING,
                TraderSiteVisitStatus.RESCHEDULE_REQUIRED,
              ],
            },
          },
          data: { status: TraderSiteVisitStatus.CONFIRMED },
        });
      }

      const nextStatus = isOnlySiteVisitFeePayment
        ? JobStatus.QUOTED
        : JobStatus.SCHEDULED;

      if (job.offerId) {
        const existingClaim = await tx.offerClaim.findUnique({
          where: { offerId_userId: { offerId: job.offerId, userId } },
        });
        if (existingClaim?.status === OfferClaimStatus.USED && existingClaim.jobId !== job.id) {
          throw new ConflictError('You have already used this offer.');
        }
        const claimId = existingClaim
          ? (
              await tx.offerClaim.update({
                where: { id: existingClaim.id },
                data: {
                  status: OfferClaimStatus.USED,
                  usedAt: paidAt,
                  claimedAt: existingClaim.claimedAt ?? paidAt,
                  jobId: job.id,
                },
              })
            ).id
          : (
              await tx.offerClaim.create({
                data: {
                  offerId: job.offerId,
                  userId,
                  status: OfferClaimStatus.USED,
                  claimedAt: paidAt,
                  usedAt: paidAt,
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
          data: {
            status: nextStatus,
            ...(job.claimId !== claimId ? { claimId } : {}),
          },
        });
      } else {
        await tx.job.update({
          where: { id: job.id },
          data: { status: nextStatus },
        });
      }
    }
    return { paidRequest: null };
  });
  if (!finalized) return false;

  const requestJobId = payment.invoice.paymentRequest?.jobId;
  const bookingWhere: Prisma.BookingWhereInput | null = payment.invoice.bookingId
    ? { id: payment.invoice.bookingId }
    : requestJobId
      ? { jobId: requestJobId }
      : null;
  const booking = bookingWhere
    ? await prisma.booking.findFirst({
        where: bookingWhere,
        select: {
          id: true,
          jobId: true,
          traderId: true,
          trader: { select: { userId: true } },
          job: { select: { customerId: true, status: true } },
        },
      })
    : null;
  emitPaymentCompleted({
    paymentId: payment.id,
    invoiceId: payment.invoiceId,
    jobId: booking?.jobId ?? requestJobId ?? null,
    bookingId: booking?.id ?? null,
    status: PaymentStatus.COMPLETED,
    amount: money(payment.amount),
    customerId: userId,
    traderId: booking?.traderId ?? null,
    traderUserId: booking?.trader?.userId ?? null,
    at: paidAt.toISOString(),
    ...(payment.invoice.paymentRequestId ? { jobStatus: null, notifyTrader: false } : {}),
  });
  if (finalized.paidRequest) emitPaymentRequestPaidEvent(finalized.paidRequest, paidAt);

  // Booking invoice paid (quote Accept & Pay) → open trader View & Accept sheet.
  // Skip payment-request invoices (materials / installments / full job settle).
  if (!payment.invoice.paymentRequestId && booking?.jobId) {
    void import('../traders/jobs/trader-my-jobs.service')
      .then(({ notifyTraderAcceptJobAfterPayment }) =>
        notifyTraderAcceptJobAfterPayment(booking.jobId)
      )
      .catch(() => undefined);
  }
  return true;
};

export const failPayment = async (
  userId: string,
  paymentId: string,
  input: FailPaymentInput
) => {
  const payment = await prisma.payment.findFirst({
    where: { id: paymentId, userId },
    include: { invoice: { include: invoiceOwnershipInclude } },
  });
  if (!payment) throw new NotFoundError('Payment not found.');

  if (payment.status === PaymentStatus.COMPLETED) {
    throw new BadRequestError('This payment is already completed.');
  }

  // The sheet can report an error after Stripe already captured (e.g. network drop) —
  // never mark a captured payment as failed.
  if (payment.stripePaymentIntentId && isStripeConfigured()) {
    const intent = await getStripe()
      .paymentIntents.retrieve(payment.stripePaymentIntentId)
      .catch(() => null);
    if (intent?.status === 'succeeded') {
      assertIntentMatches(intent, money(payment.amount), payment.currencyCode);
      await finalizeInvoicePayment(payment.id, await getChargeDetails(intent));
      throw new ConflictError('This payment has already succeeded.', {
        code: 'PAYMENT_ALREADY_SUCCEEDED',
        data: { receipt: await buildReceipt(payment.id, userId) },
      });
    }
  }

  if (payment.status !== PaymentStatus.FAILED) {
    await prisma.payment.update({
      where: { id: payment.id },
      data: { status: PaymentStatus.FAILED },
    });
  }

  const invoice = payment.invoice;
  const context = invoiceContext(invoice);
  const amount = money(payment.amount);

  emitPaymentFailed({
    paymentId: payment.id,
    invoiceId: payment.invoiceId,
    jobId: context.job.id,
    bookingId: context.booking?.id ?? null,
    status: PaymentStatus.FAILED,
    amount,
    customerId: userId,
    traderId: context.trader?.id ?? null,
    at: new Date().toISOString(),
  });

  return {
    paymentId: payment.id,
    transactionId: payment.transactionRef,
    transactionRef: payment.transactionRef,
    status: PaymentStatus.FAILED,
    method: payment.method,
    amount,
    currencyCode: payment.currencyCode,
    currencySymbol: currencySymbol(payment.currencyCode),
    title: 'Payment Failed',
    message: input.reason || 'Your payment could not be completed. Please try again.',
    reason: input.reason ?? null,
    timeline: [
      { key: 'PAID', completed: false, at: null },
      { key: 'CONFIRMED', completed: false, at: null },
      { key: 'SERVICE', completed: false, at: null },
    ],
    actions: {
      retryPayment: {
        method: 'POST',
        path: '/payments/intent',
        invoiceId: payment.invoiceId,
      },
      viewInvoice: { method: 'GET', path: `/invoices/${payment.invoiceId}` },
      backToHome: { path: '/' },
    },
    invoice: {
      id: invoice.id,
      invoiceNumber: invoice.invoiceNumber,
      orderId: invoice.invoiceNumber || context.booking?.bookingRef || invoice.id,
      status: invoice.status,
      totalAmount: money(invoice.totalAmount),
    },
  };
};

export const getPaymentReceipt = async (userId: string, paymentId: string) => {
  const payment = await prisma.payment.findFirst({
    where: { id: paymentId, userId },
  });
  if (!payment) throw new NotFoundError('Payment not found.');
  if (payment.status !== PaymentStatus.COMPLETED) {
    throw new BadRequestError('Receipt is available after payment is completed.');
  }
  return buildReceipt(paymentId, userId);
};

const customerInvoiceWhere = (userId: string): Prisma.InvoiceWhereInput => ({
  OR: [{ booking: { customerId: userId } }, { paymentRequest: { customerId: userId } }],
});

const invoiceSearchWhere = (search: string): Prisma.InvoiceWhereInput => {
  const contains = { contains: search, mode: 'insensitive' as const };
  const party = {
    OR: [
      { trader: { businessName: contains } },
      { trader: { user: { fullName: contains } } },
      { job: { title: contains } },
      { job: { jobRef: contains } },
      { job: { category: { name: contains } } },
    ],
  };
  return { OR: [{ invoiceNumber: contains }, { booking: party }, { paymentRequest: party }] };
};

const settledPaymentSelect = {
  where: { status: PaymentStatus.COMPLETED },
  orderBy: { paidAt: 'desc' as const },
  take: 1,
} as const;

/** When the money moved: Stripe payment, else the request settled outside invoice checkout, else last invoice update. */
const invoiceSettledAt = (invoice: {
  updatedAt: Date;
  payments: { paidAt: Date | null }[];
  paymentRequest: { paidAt: Date | null } | null;
}) => invoice.payments[0]?.paidAt ?? invoice.paymentRequest?.paidAt ?? invoice.updatedAt;

const OPEN_REFUND_STATUSES: RefundStatus[] = [RefundStatus.PENDING, RefundStatus.APPROVED];

/** Customer Transaction History — paid / refunded invoices (upfront + trader payment requests), newest first. */
export const listPaymentHistory = async (userId: string, query: PaymentHistoryQuery) => {
  const { page, limit, skip } = parsePageLimit(query, { defaultLimit: 10, maxLimit: 50 });
  const range = resolveDateRange(query.filter, query.startDate, query.endDate);
  const search = query.search?.trim();

  const candidates = await prisma.invoice.findMany({
    where: {
      AND: [
        customerInvoiceWhere(userId),
        { status: { in: [InvoiceStatus.PAID, InvoiceStatus.REFUNDED] } },
        ...(search ? [invoiceSearchWhere(search)] : []),
      ],
    },
    select: {
      id: true,
      createdAt: true,
      updatedAt: true,
      payments: { ...settledPaymentSelect, select: { paidAt: true } },
      paymentRequest: { select: { paidAt: true } },
    },
  });

  const inRange = range
    ? candidates.filter((row) => {
        const at = invoiceSettledAt(row);
        return (!range.gte || at >= range.gte) && (!range.lte || at <= range.lte);
      })
    : candidates;
  const pageIds = pageIdsByComputedKey(
    inRange,
    (row) => invoiceSettledAt(row).getTime(),
    'desc',
    skip,
    limit
  );

  const invoices = await prisma.invoice.findMany({
    where: { id: { in: pageIds } },
    include: {
      ...invoiceOwnershipInclude,
      payments: {
        ...settledPaymentSelect,
        include: { refunds: { select: { status: true } } },
      },
      paymentRequest: {
        select: {
          ...invoiceOwnershipInclude.paymentRequest.select,
          paidAt: true,
          paymentMethod: true,
          cardBrand: true,
          cardLast4: true,
        },
      },
    },
  });
  const byId = new Map(invoices.map((invoice) => [invoice.id, invoice]));
  const apiBase = getPublicApiBase();

  const data = pageIds.flatMap((id) => {
    const invoice = byId.get(id);
    if (!invoice) return [];
    const { job, trader } = invoiceContext(invoice);
    const payment = invoice.payments[0] ?? null;
    const request = invoice.paymentRequest;
    const refundOpen = payment?.refunds.some((r) => OPEN_REFUND_STATUSES.includes(r.status)) ?? false;

    return [
      {
        id: invoice.id,
        invoiceId: invoice.id,
        invoiceNumber: invoice.invoiceNumber,
        paymentId: payment?.id ?? null,
        transactionRef: payment?.transactionRef ?? null,
        /** PAID | PROCESSING (refund under review) | REFUNDED */
        status:
          invoice.status === InvoiceStatus.REFUNDED ? 'REFUNDED' : refundOpen ? 'PROCESSING' : 'PAID',
        /** UPFRONT (job publish) or the trader request type: FULL_JOB | PARTIAL | SITE_VISIT_FEE */
        paymentType: request?.type ?? 'UPFRONT',
        purpose: invoicePurposeOf(invoice),
        date: invoiceSettledAt(invoice).toISOString(),
        totalAmount: money(payment?.amount ?? invoice.totalAmount),
        currencyCode: invoice.currencyCode,
        currencySymbol: currencySymbol(invoice.currencyCode),
        method: payment?.method ?? request?.paymentMethod ?? null,
        paymentMethod: payment?.method ?? request?.paymentMethod ?? null,
        paymentMethodLabel: formatPaymentMethodLabel(payment?.method ?? request?.paymentMethod ?? null),
        isKlarna: isKlarnaMethod(payment?.method ?? request?.paymentMethod ?? null),
        cardBrand: payment?.cardBrand ?? request?.cardBrand ?? null,
        cardLast4: payment?.cardLast4 ?? request?.cardLast4 ?? null,
        serviceCategory: job.category,
        serviceSubcategory: job.subcategory,
        job: { id: job.id, jobRef: job.jobRef, title: job.title },
        trader: trader
          ? {
              id: trader.id,
              displayName: trader.businessName || trader.user?.fullName || null,
              profilePhotoUrl: trader.profilePhotoUrl || trader.user?.profilePhotoUrl || null,
            }
          : null,
        receiptUrl: `${apiBase}/invoices/${invoice.id}/receipt/download`,
      },
    ];
  });

  return { data, meta: buildPaginationMeta(inRange.length, page, limit) };
};

const RECEIPT_LINE_LABELS: Record<string, string> = {
  serviceCharge: 'Service charge',
  materialsTotal: 'Materials',
  siteVisitFee: 'Site visit fee',
  platformFee: 'Platform fee',
  traderOfferDiscount: 'Trader offer',
  promoDiscount: 'Promo discount',
  tax: 'VAT',
};

/** "Download PDF Receipt" — one paid invoice, for its customer or its trader. */
export const downloadInvoiceReceiptPdf = async (
  user: { id: string; role: 'CUSTOMER' | 'TRADER' },
  invoiceId: string
) => {
  const invoice = await prisma.invoice.findUnique({
    where: { id: invoiceId },
    include: invoiceOwnershipInclude,
  });
  if (!invoice) throw new NotFoundError('Invoice not found.');
  const { job, trader, customerId } = invoiceContext(invoice);
  const isParty = user.role === 'TRADER' ? trader?.userId === user.id : customerId === user.id;
  if (!isParty) throw new ForbiddenError('You do not have access to this invoice.');
  if (invoice.status === InvoiceStatus.UNPAID) {
    throw new BadRequestError('Receipt is available after payment is completed.');
  }

  const customer = await prisma.user.findUnique({ where: { id: customerId }, select: { fullName: true } });
  const invoiceNumber = invoice.invoiceNumber || `INV-${invoice.id.slice(0, 8).toUpperCase()}`;

  const { buildInvoicePdfBuffer } = await import('../../utils/invoice-pdf');
  const buffer = await buildInvoicePdfBuffer({
    invoiceNumber,
    jobRef: job.jobRef,
    title: job.title,
    completedAt: null,
    customerName: customer?.fullName || '',
    address: [job.addressLine, job.city, job.postcode].filter(Boolean).join(', '),
    currencyCode: invoice.currencyCode,
    lines: invoiceLineItems(invoice, invoicePurposeOf(invoice)).map((item) => ({
      label: RECEIPT_LINE_LABELS[item.key] ?? item.key,
      amount: item.amount,
    })),
    totalAmount: money(invoice.totalAmount),
    paymentStatus: invoice.status,
  });

  return { buffer, filename: `${invoiceNumber}.pdf` };
};

export const getBooking = async (userId: string, bookingId: string) => {
  const booking = await prisma.booking.findFirst({
    where: { id: bookingId, customerId: userId },
    include: {
      job: {
        include: {
          category: { select: { id: true, name: true } },
          subcategory: { select: { id: true, name: true } },
          photos: { orderBy: { createdAt: 'asc' } },
          offer: {
            select: {
              id: true,
              title: true,
              discountLabel: true,
              discountType: true,
              discountValue: true,
            },
          },
          address: true,
          quotes: { where: { status: QuoteStatus.ACCEPTED }, select: { id: true }, take: 1 },
        },
      },
      trader: {
        select: {
          id: true,
          businessName: true,
          profilePhotoUrl: true,
          user: { select: { fullName: true } },
        },
      },
      invoice: {
        include: {
          payments: { orderBy: { createdAt: 'desc' }, take: 1 },
        },
      },
    },
  });

  if (!booking) throw new NotFoundError('Booking not found.');

  const latestPayment = booking.invoice?.payments[0] ?? null;

  const traderDisplayName =
    booking.trader.businessName || booking.trader.user?.fullName || null;

  return {
    id: booking.id,
    bookingRef: booking.bookingRef,
    status: booking.status,
    ...serializeScheduleFields(booking.scheduledDate, booking.job.timeSlot),
    createdAt: booking.createdAt,
    job: {
      id: booking.job.id,
      jobRef: booking.job.jobRef,
      title: booking.job.title,
      description: booking.job.description,
      status: booking.job.status,
      ...serializeScheduleFields(booking.job.scheduledDate, booking.job.timeSlot),
      durationLabel: booking.job.durationLabel,
      phoneNumber: booking.job.phoneNumber,
      addressLine: booking.job.addressLine,
      city: booking.job.city,
      postcode: booking.job.postcode,
      latitude: booking.job.latitude,
      longitude: booking.job.longitude,
      serviceCharge:
        booking.job.serviceCharge != null ? money(booking.job.serviceCharge) : null,
      category: booking.job.category,
      subcategory: booking.job.subcategory,
      offerApplied: Boolean(booking.job.offer),
      offer: booking.job.offer
        ? {
            id: booking.job.offer.id,
            title: booking.job.offer.title,
            discountLabel: booking.job.offer.discountLabel,
            discountType: booking.job.offer.discountType,
            discountValue: money(booking.job.offer.discountValue),
            bannerTitle: booking.job.offer.title,
            bannerSubtitle: booking.job.offer.discountLabel,
          }
        : null,
      photos: booking.job.photos.map((p) => ({
        id: p.id,
        photoUrl: p.photoUrl,
      })),
      coverPhotoUrl: booking.job.photos[0]?.photoUrl ?? null,
      address: booking.job.address
        ? (() => {
            const address = jobServiceAddress(booking.job, booking.job.address);
            return {
              id: address.id,
              label: address.label ?? address.addressType,
              addressLine1: address.addressLine1,
              city: address.city,
              eircode: address.eircode,
            };
          })()
        : null,
    },
    trader: {
      id: booking.trader.id,
      businessName: booking.trader.businessName,
      profilePhotoUrl: booking.trader.profilePhotoUrl,
      fullName: booking.trader.user?.fullName ?? null,
      displayName: traderDisplayName,
    },
    invoice: booking.invoice
      ? {
          id: booking.invoice.id,
          invoiceNumber: booking.invoice.invoiceNumber,
          orderId: booking.invoice.invoiceNumber || booking.bookingRef,
          status: booking.invoice.status,
          ...serializeInvoiceBreakdown(
            booking.invoice,
            resolveInvoicePurpose(booking.job, booking.invoice)
          ),
          lineItems: buildLineItems(
            booking.invoice,
            resolveInvoicePurpose(booking.job, booking.invoice)
          ),
        }
      : null,
    payment: latestPayment
      ? {
          id: latestPayment.id,
          transactionId: latestPayment.transactionRef,
          transactionRef: latestPayment.transactionRef,
          status: latestPayment.status,
          method: latestPayment.method,
          amount: money(latestPayment.amount),
          amountPaid: money(latestPayment.amount),
          paidAt: latestPayment.paidAt,
        }
      : null,
  };
};
