import {
  BookingStatus,
  InvoiceStatus,
  JobStatus,
  Prisma,
  QuoteStatus,
  SiteVisitTimeSlot,
  TraderPaymentRequestStatus,
  TraderPaymentRequestType,
  TraderSiteVisitStatus,
} from '@prisma/client';
import { randomBytes } from 'crypto';
import { prisma } from '../../config/database';
import { BadRequestError, ConflictError, ForbiddenError, NotFoundError } from '../../utils/errors';
import {
  assertScheduleNotInPast,
  toCalendarDateKey,
  calendarDateFromKey,
} from '../../utils/calendar-date';
import { publicTraderRating } from '../../utils/trader-rating';
import { syncJobPinToServiceAddress } from '../property/property.service';
import {
  getCurrencyMeta,
  asBriskCurrency,
  currencyCodeFromCountry,
  convertAmount,
  resolveUserCurrency,
} from '../../services/currency.service';
import { emitSiteVisitUpdate, pushUserNotification } from '../../sockets/realtime';
import { createAdminNotifications } from '../admin/admin-notifications/admin-notifications.service';
import { getPlatformSetting } from '../settings/platform-settings.service';
import { resolvePricingRuleForJob } from '../admin/admin-pricing/pricing-resolver.service';
import { logger } from '../../utils/logger';
import { resolveTimeSlotConfig } from './jobs.form-config';
import { isSiteVisitFeeSettled, resolveIsTraderVatRegistered } from './job-payment-state';
import {
  buildMilestonePaymentFields,
  customerMilestoneSummary,
  hasUnpaidMilestones,
  isMilestonePaymentType,
  isUnpaidMilestoneBilled,
  resolveQuoteSummaryServiceCharge,
  resolveCustomerQuoteDueNowAmount,
} from './quote-milestones';
import {
  buildCustomerPaymentSummaryList,
  customerJobAmountSelect,
  customerHasFinalPaymentRequest,
  customerSlotIsSelected,
  customerStatusBadgeFor,
  computeInvoiceBreakdown,
  computeTraderOfferDiscount,
  formatAddressLine,
  formatDisplayDay,
  money,
  resolveCustomerJobAmount,
  resolveJobType,
  round2,
  toDisplayStatus,
} from './jobs.service';
import type {
  CreateJobDisputeInput,
  JobReviewInput,
  RescheduleJobInput,
} from './jobs.validation';
import { DISPUTE_MAX_EVIDENCE_PHOTOS, DISPUTE_REASONS } from './jobs.validation';

export const DISPUTE_STATUSES = ['OPEN', 'IN REVIEW', 'RESOLVED', 'REJECTED'] as const;
const ACTIVE_DISPUTE_STATUSES = ['OPEN', 'IN REVIEW'];

const RESCHEDULABLE_STATUSES: JobStatus[] = [
  JobStatus.PUBLISHED,
  JobStatus.QUOTED,
  JobStatus.ACCEPTED,
  JobStatus.SCHEDULED,
  JobStatus.IN_PROGRESS,
];

const traderName = (t: { businessName: string | null; user: { fullName: string | null } }) =>
  t.businessName || t.user.fullName || 'Trader';

/** "Sarah C." — reviewer name shown to other customers. */
const shortName = (fullName: string | null | undefined) => {
  const parts = (fullName ?? '').trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return 'Customer';
  return parts.length > 1 ? `${parts[0]} ${parts[parts.length - 1][0].toUpperCase()}.` : parts[0];
};

const formatDateTime = (date: Date) =>
  date.toLocaleString('en-US', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZone: 'UTC',
  });

const isJobCancelled = (job: { status: JobStatus; booking?: { status: BookingStatus } | null }) =>
  job.status === JobStatus.CANCELLED || job.booking?.status === BookingStatus.CANCELLED;

// ---------------------------------------------------------------------------
// Quote detail (Trader Profile & Quote Details screen)
// ---------------------------------------------------------------------------

const SLOT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const formatSlotClock12h = (hhmm: string): string => {
  const [hRaw, mRaw] = hhmm.split(':');
  const h = Number(hRaw ?? 0);
  const m = Number(mRaw ?? 0);
  const suffix = h >= 12 ? 'PM' : 'AM';
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${String(h12).padStart(2, '0')}:${String(m).padStart(2, '0')} ${suffix}`;
};
const formatSlotDateLabel = (visitDate: Date, startTime: string, endTime: string): string => {
  const mon = SLOT_MONTHS[visitDate.getUTCMonth()] ?? '';
  const day = visitDate.getUTCDate();
  return `${mon} ${day}, ${formatSlotClock12h(startTime)} - ${formatSlotClock12h(endTime)}`;
};

export const getJobQuoteDetail = async (
  customerId: string,
  jobId: string,
  quoteId: string,
  query: { reviewsLimit: number }
) => {
  const quote = await prisma.quote.findFirst({
    where: { id: quoteId, jobId, job: { customerId } },
    include: {
      milestones: {
        orderBy: { sortOrder: 'asc' },
        include: { paymentRequest: { select: { status: true } } },
      },
      job: {
        select: {
          id: true,
          jobRef: true,
          title: true,
          status: true,
          traderId: true,
          siteVisitRequested: true,
          siteVisitFee: true,
          categoryId: true,
          subcategoryId: true,
          offerId: true,
          offer: {
            select: {
              discountType: true,
              discountValue: true,
            },
          },
          booking: {
            select: {
              invoice: {
                select: {
                  id: true,
                  serviceCharge: true,
                  siteVisitFee: true,
                  platformFee: true,
                  platformFeeVat: true,
                  traderVatRate: true,
                  traderVatAmount: true,
                  traderOfferDiscount: true,
                  promoDiscount: true,
                  tax: true,
                  totalAmount: true,
                  status: true,
                },
              },
            },
          },
          paymentRequests: {
            where: {
              OR: [
                { type: 'SITE_VISIT_FEE', status: 'PAID' },
                { type: 'PARTIAL', status: 'SENT' },
              ],
            },
            select: { id: true, type: true, status: true },
          },
        },
      },
      trader: {
        select: {
          id: true,
          userId: true,
          businessName: true,
          bio: true,
          traderType: true,
          profilePhotoUrl: true,
          coverImageUrl: true,
          yearsExperience: true,
          avgRating: true,
          topRated: true,
          verificationStatus: true,
          isVatRegistered: true,
          vatNumber: true,
          city: true,
          county: true,
          country: true,
          createdAt: true,
          user: { select: { fullName: true, profilePhotoUrl: true } },
          _count: { select: { ratingsReceived: true } },
        },
      },
    },
  });
  if (!quote) {
    const visitReq = await prisma.traderSiteVisitRequest.findFirst({
      where: {
        jobId,
        job: { customerId },
        status: { not: 'CANCELLED' },
        OR: [{ id: quoteId }, { jobId: quoteId }],
      },
      orderBy: { updatedAt: 'desc' },
      include: {
        slots: { orderBy: { sortOrder: 'asc' }, take: 3 },
        job: {
          select: {
            id: true,
            jobRef: true,
            title: true,
            status: true,
            siteVisitFee: true,
            categoryId: true,
            subcategoryId: true,
            booking: {
              select: {
                traderId: true,
                invoice: { select: { id: true, status: true } },
              },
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
        trader: {
          select: {
            id: true,
            userId: true,
            businessName: true,
            bio: true,
            traderType: true,
            profilePhotoUrl: true,
            coverImageUrl: true,
            yearsExperience: true,
            avgRating: true,
            topRated: true,
            verificationStatus: true,
            isVatRegistered: true,
            vatNumber: true,
            city: true,
            county: true,
            country: true,
            createdAt: true,
            user: { select: { fullName: true, profilePhotoUrl: true } },
            _count: { select: { ratingsReceived: true } },
          },
        },
      },
    });
    if (!visitReq || !visitReq.job) {
      throw new NotFoundError('Quotation not found for this job.');
    }

    const vJob = visitReq.job;
    const vt = visitReq.trader;
    const [vJobsCompleted, vReviews, vLastChat] = await Promise.all([
      prisma.booking.count({ where: { traderId: vt.id, finishedAt: { not: null } } }),
      prisma.ratingReview.findMany({
        where: { traderId: vt.id },
        orderBy: { createdAt: 'desc' },
        take: query.reviewsLimit,
        include: { customer: { select: { fullName: true, profilePhotoUrl: true } } },
      }),
      prisma.chatMessage.findFirst({
        where: { jobId, senderId: { in: [customerId, vt.userId] } },
        orderBy: { sentAt: 'desc' },
        select: { message: true, imageUrl: true },
      }),
    ]);

    const feeAmt = vJob.siteVisitFee != null ? money(vJob.siteVisitFee) : 0;
    const vPricingRule = await resolvePricingRuleForJob({
      subcategoryId: vJob.subcategoryId,
      categoryId: vJob.categoryId,
    });
    const vBd = computeInvoiceBreakdown({
      serviceCharge: feeAmt,
      traderOfferDiscount: 0,
      siteVisitFee: feeAmt,
      isTraderVatRegistered: resolveIsTraderVatRegistered(vt),
      currencyCode: 'EUR',
      purpose: 'SITE_VISIT_FEE',
      pricingRule: vPricingRule,
    });
    const vSym = '€';
    const vFormatCur = (amt: number) => `${amt < 0 ? '-' : ''}${vSym} ${Math.abs(amt).toFixed(2)}`;
    const vSummaryList = buildCustomerPaymentSummaryList({
      serviceFee: feeAmt,
      serviceLabel: 'Site Visit Fee',
      platformFee: 0,
      currencySymbol: vSym,
      traderVatAmount: vBd.traderVatAmount,
      traderVatPercent: round2(vBd.traderVatRate * 100),
      platformFeeVat: 0,
      totalVat: vBd.tax,
      formatCur: vFormatCur,
    });
    const vAvailableSlots = (visitReq.slots ?? []).map((s) => ({
      id: s.id,
      date: toCalendarDateKey(s.visitDate),
      timeSlot: s.timeSlot,
      startTime: s.startTime,
      endTime: s.endTime,
      isSelected: customerSlotIsSelected(visitReq.status, s.isSelected),
    }));
    const vInv = vJob.booking?.invoice;
    const vIsPaid =
      (vJob.paymentRequests?.length ?? 0) > 0 ||
      vInv?.status === InvoiceStatus.PAID;
    const vIsUnpaidPending =
      vJob.status === JobStatus.PAYMENT_PENDING && !vIsPaid;
    const vRequiresPayment = feeAmt > 0 && !vIsPaid;
    const vIsOpen = visitReq.status === 'PENDING' || visitReq.status === 'RESCHEDULE_REQUIRED';
    const vSlotsFormatted = (visitReq.slots ?? []).map((s) => ({
      id: s.id,
      date: formatSlotDateLabel(s.visitDate, s.startTime, s.endTime),
      isSelected: customerSlotIsSelected(visitReq.status, s.isSelected),
    }));
    const vSelectionStatus =
      visitReq.status === 'RESCHEDULE_REQUIRED'
        ? 'RESCHEDULE'
        : vIsUnpaidPending
          ? 'PAYMENT PENDING'
          : (visitReq.status === 'CONFIRMED' || visitReq.status === 'COMPLETED') &&
            !vRequiresPayment
            ? 'COMPLETED'
            : 'ACCEPT QUOTE';
    const vChatMsg = vLastChat ? (vLastChat.message?.trim() || (vLastChat.imageUrl ? 'Photo' : null)) : null;

    return {
      quoteId: null,
      jobId: vJob.id,
      jobRef: vJob.jobRef,
      jobTitle: vJob.title,
      jobStatus: toDisplayStatus(vJob.status),
      hasSiteVisit: true,
      isSiteVisitRequired: true,
      isSiteVisit: true,
      siteVisitRequestId: visitReq.id,
      requestId: visitReq.id,
      slots: vSlotsFormatted,
      availableSlots: vAvailableSlots,
      quoteAmount: null,
      siteVisitFee: feeAmt,
      totalPayable: vBd.totalAmount,
      isReschedule: visitReq.status === 'RESCHEDULE_REQUIRED',
      amount: null,
      currencyCode: 'EUR',
      currencySymbol: vSym,
      originalAmount: null,
      originalCurrencyCode: 'EUR',
      originalCurrencySymbol: vSym,
      exchangeRate: 1,
      displayPriceLabel: vFormatCur(feeAmt),
      totalAmount: vBd.totalAmount,
      formattedTotalAmount: vFormatCur(vBd.totalAmount),
      paymentSummaryList: vSummaryList,
      notes: null,
      estimatedDays: null,
      status: visitReq.status,
      selectionStatus: vSelectionStatus,
      invoiceId: vInv?.id ?? null,
      canAccept:
        vIsOpen ||
        vIsUnpaidPending ||
        (visitReq.status === 'CONFIRMED' && vRequiresPayment),
      requestedAt: visitReq.createdAt,
      createdAt: visitReq.createdAt,
      trader: {
        id: vt.id,
        displayName: traderName(vt),
        fullName: vt.user.fullName,
        businessName: vt.businessName,
        traderType: vt.traderType,
        profilePhotoUrl: vt.profilePhotoUrl ?? vt.user.profilePhotoUrl ?? null,
        coverImageUrl: vt.coverImageUrl,
        bio: vt.bio,
        location: [vt.city, vt.county, vt.country].filter(Boolean).join(', '),
        yearsExperience: vt.yearsExperience ?? 0,
        avgRating: publicTraderRating(vt.avgRating, vt._count.ratingsReceived),
        reviewsCount: vt._count.ratingsReceived,
        jobsCompleted: vJobsCompleted,
        isTopRated: vt.topRated,
        isVerified: vt.verificationStatus === 'VERIFIED',
        chatMsg: vChatMsg,
        memberSince: vt.createdAt,
      },
      reviews: vReviews.map((r) => ({
        id: r.id,
        rating: r.stars,
        review: r.review,
        createdAt: r.createdAt,
        date: formatDisplayDay(r.createdAt),
        customerName: shortName(r.customer.fullName),
        customerPhotoUrl: r.customer.profilePhotoUrl,
      })),
    };
  }

  const [jobsCompleted, reviews, currency, lastChat, traderVisit] = await Promise.all([
    prisma.booking.count({ where: { traderId: quote.traderId, finishedAt: { not: null } } }),
    prisma.ratingReview.findMany({
      where: { traderId: quote.traderId },
      orderBy: { createdAt: 'desc' },
      take: query.reviewsLimit,
      include: { customer: { select: { fullName: true, profilePhotoUrl: true } } },
    }),
    getCurrencyMeta(quote.currencyCode),
    prisma.chatMessage.findFirst({
      where: {
        jobId,
        senderId: { in: [customerId, quote.trader.userId] },
      },
      orderBy: { sentAt: 'desc' },
      select: { message: true, imageUrl: true },
    }),
    prisma.traderSiteVisitRequest.findFirst({
      where: {
        jobId,
        traderId: quote.traderId,
        status: { not: 'CANCELLED' },
      },
      include: {
        slots: { orderBy: { sortOrder: 'asc' }, take: 3 },
      },
    }),
  ]);

  const chatMsg = lastChat ? (lastChat.message?.trim() || (lastChat.imageUrl ? 'Photo' : null)) : null;

  const job = quote.job;
  const isOpen = job.status === JobStatus.PUBLISHED || job.status === JobStatus.QUOTED;
  const inv = job.booking?.invoice;
  const isInvoicePaid = inv?.status === InvoiceStatus.PAID;
  const isJobCompleted = job.status === JobStatus.COMPLETED;
  const isMilestoneQuote = isMilestonePaymentType(quote.paymentType);
  const hasBilledMilestoneRequest =
    (quote.milestones ?? []).some((m) =>
      isUnpaidMilestoneBilled({
        isPaid: m.isPaid,
        status: m.status,
        paymentRequestId: m.paymentRequestId,
        paymentRequestStatus: m.paymentRequest?.status ?? null,
      })
    ) ||
    job.paymentRequests.some((p) => p.type === 'PARTIAL' && p.status === 'SENT');
  const hasMilestonePaymentDue =
    isMilestoneQuote &&
    !isJobCompleted &&
    hasUnpaidMilestones(quote.milestones) &&
    (!isInvoicePaid || hasBilledMilestoneRequest);
  const selectionStatus =
    traderVisit?.status === 'RESCHEDULE_REQUIRED'
      ? 'RESCHEDULE'
      : quote.status === QuoteStatus.ACCEPTED
        ? hasMilestonePaymentDue
          ? 'PARTIAL PAYMENT'
          : isInvoicePaid || isJobCompleted
            ? 'COMPLETED'
            : 'PAYMENT PENDING'
        : 'ACCEPT QUOTE';
  const invoiceId = quote.status === QuoteStatus.ACCEPTED && inv ? inv.id : null;
  const t = quote.trader;
  const isVerified = t.verificationStatus === 'VERIFIED';

  const customer = await prisma.user.findUnique({
    where: { id: customerId },
    select: { preferredCurrency: true, country: true },
  });
  const customerCurrency =
    asBriskCurrency(customer?.preferredCurrency) ||
    currencyCodeFromCountry(customer?.country) ||
    'EUR';
  const customerMeta = await getCurrencyMeta(customerCurrency);

  const originalAmount = money(quote.quotedAmount);
  const originalCurrency = quote.currencyCode || 'EUR';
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
      ? `${customerMeta.symbol}${displayAmount} (approx ${currency.symbol}${originalAmount})`
      : `${customerMeta.symbol}${displayAmount}`;

  const isSiteVisit = Boolean(job.siteVisitRequested);
  const siteVisitPaid = isSiteVisitFeeSettled({
    siteVisitRequested: isSiteVisit,
    siteVisitFee: job.siteVisitFee,
    paymentRequests: job.paymentRequests,
    bookingInvoice: job.booking?.invoice ?? null,
  });
  const uncollectedSiteVisitFee = isSiteVisit && !siteVisitPaid ? money(job.siteVisitFee ?? 0) : 0;
  const milestoneSummary = customerMilestoneSummary(quote.paymentType, quote.milestones);
  const payableOriginal = resolveQuoteSummaryServiceCharge(
    quote.paymentType,
    originalAmount,
    quote.milestones
  );
  let payableDisplayAmount = payableOriginal;
  if (isMilestoneQuote && originalCurrency !== customerCurrency) {
    try {
      const converted = await convertAmount(payableOriginal, originalCurrency, customerCurrency);
      payableDisplayAmount = converted.amount;
    } catch {
      payableDisplayAmount = round2(payableOriginal * exchangeRate);
    }
  } else if (!isMilestoneQuote) {
    payableDisplayAmount = displayAmount;
  }

  // FULL: discount on full quote. MILESTONE: discount on the current due stage only.
  const discountBase = isMilestoneQuote ? payableDisplayAmount : displayAmount;
  const traderOfferDiscount = job.offer
    ? computeTraderOfferDiscount(
      discountBase,
      job.offer.discountType,
      money(job.offer.discountValue)
    )
    : 0;

  const quoteInv = quote.status === QuoteStatus.ACCEPTED ? inv : null;
  const invoiceMatchesCurrentMilestone =
    !isMilestoneQuote ||
    !quoteInv ||
    isInvoicePaid ||
    payableOriginal <= 0 ||
    Math.abs(money(quoteInv.serviceCharge) - payableOriginal) <= 0.009;
  const useQuoteInvoice = Boolean(quoteInv && invoiceMatchesCurrentMilestone);
  // Always resolve category fee (Painting 12% etc.) so labels match Installment + Job Details.
  const pricingRule = await resolvePricingRuleForJob({
    subcategoryId: job.subcategoryId,
    categoryId: job.categoryId,
  });

  const isGbpCust = customerCurrency.toUpperCase() === 'GBP';
  const defaultFeeVatPct = isGbpCust
    ? Number(getPlatformSetting('pricing.vat.uk_standard_rate') ?? 20)
    : Number(getPlatformSetting('pricing.vat.platform_fee_rate') ?? 23);

  const bd = useQuoteInvoice && quoteInv
    ? {
      serviceCharge: money(quoteInv.serviceCharge),
      siteVisitFee: money(quoteInv.siteVisitFee),
      platformFee: money(quoteInv.platformFee),
      platformFeePercentage:
        pricingRule?.type === 'FIXED'
          ? null
          : pricingRule?.percentage ??
          (money(quoteInv.platformFee) > 0 &&
            money(quoteInv.serviceCharge) - money(quoteInv.traderOfferDiscount) > 0
            ? round2(
              (money(quoteInv.platformFee) /
                (money(quoteInv.serviceCharge) - money(quoteInv.traderOfferDiscount))) *
              100
            )
            : null),
      platformFeeVat: money(quoteInv.platformFeeVat),
      traderVatAmount: money(quoteInv.traderVatAmount),
      traderVatPercent:
        quoteInv.traderVatRate != null
          ? round2(money(quoteInv.traderVatRate) * 100)
          : Number(getPlatformSetting(isGbpCust ? 'pricing.vat.uk_standard_rate' : 'pricing.vat.trader_standard_rate') ?? (isGbpCust ? 20 : 13.5)),
      traderDiscount: money(quoteInv.traderOfferDiscount),
      promoDiscount: money(quoteInv.promoDiscount),
      discount: round2(money(quoteInv.traderOfferDiscount) + money(quoteInv.promoDiscount)),
      tax: money(quoteInv.tax),
      totalAmount: money(quoteInv.totalAmount),
    }
    : (() => {
      const calculated = computeInvoiceBreakdown({
        serviceCharge: payableDisplayAmount,
        traderOfferDiscount,
        promoDiscount: 0,
        materialsTotal: 0,
        siteVisitFee: uncollectedSiteVisitFee,
        isTraderVatRegistered: resolveIsTraderVatRegistered(t),
        currencyCode: customerCurrency,
        purpose: 'SERVICE',
        pricingRule,
      });
      return {
        serviceCharge: calculated.serviceCharge,
        siteVisitFee: calculated.siteVisitFee,
        platformFee: calculated.platformFee,
        platformFeePercentage: calculated.platformFeePercentage,
        platformFeeVat: calculated.platformFeeVat,
        traderVatAmount: calculated.traderVatAmount,
        traderVatPercent: round2(calculated.traderVatRate * 100),
        traderDiscount: calculated.traderOfferDiscount,
        promoDiscount: calculated.promoDiscount,
        discount: round2(calculated.traderOfferDiscount + calculated.promoDiscount),
        tax: calculated.tax,
        totalAmount: calculated.totalAmount,
      };
    })();

  const serviceFee = bd.serviceCharge;
  const siteVisitFee = bd.siteVisitFee;
  const processingFee = bd.platformFee;
  const discount = bd.discount;
  const vatAmount = bd.tax;
  const totalAmount = bd.totalAmount;

  const formatCur = (amt: number) => {
    const isNegative = amt < 0;
    const abs = Math.abs(amt);
    return `${isNegative ? '-' : ''}${customerMeta.symbol} ${abs.toFixed(2)}`;
  };

  const resolvedFeeMeta = await resolvePricingRuleForJob({
    subcategoryId: job.subcategoryId,
    categoryId: job.categoryId,
  });
  const activePricingRule = pricingRule ?? resolvedFeeMeta;
  const feeTypeForLabel =
    activePricingRule?.type ??
    ((getPlatformSetting('pricing.platform_fee.type') as string) === 'FIXED'
      ? 'FIXED'
      : 'PERCENTAGE');

  const paymentSummaryList = buildCustomerPaymentSummaryList({
    serviceFee,
    traderDiscount: bd.traderDiscount,
    siteVisitFee,
    promoDiscount: bd.promoDiscount,
    discount,
    platformFee: processingFee,
    platformFeeType: feeTypeForLabel,
    platformFeePercentage:
      feeTypeForLabel === 'FIXED'
        ? null
        : activePricingRule?.percentage ??
        bd.platformFeePercentage ??
        Number(getPlatformSetting('pricing.platform_fee.percentage') ?? 10),
    currencySymbol: customerMeta.symbol,
    traderVatAmount: bd.traderVatAmount,
    traderVatPercent: bd.traderVatPercent,
    platformFeeVat: bd.platformFeeVat,
    platformFeeVatPercent: defaultFeeVatPct,
    totalVat: vatAmount,
    formatCur,
  });

  const visitAlreadySettled =
    siteVisitPaid || traderVisit?.status === 'COMPLETED';
  const availableSlots = visitAlreadySettled
    ? []
    : (traderVisit?.slots ?? []).slice(0, 3).map((s) => ({
        id: s.id,
        date: toCalendarDateKey(s.visitDate),
        timeSlot: s.timeSlot,
        startTime: s.startTime,
        endTime: s.endTime,
        isSelected: customerSlotIsSelected(traderVisit?.status ?? 'PENDING', s.isSelected),
      }));
  const slots = visitAlreadySettled
    ? []
    : (traderVisit?.slots ?? []).slice(0, 3).map((s) => ({
        id: s.id,
        date: formatSlotDateLabel(s.visitDate, s.startTime, s.endTime),
        isSelected: customerSlotIsSelected(traderVisit?.status ?? 'PENDING', s.isSelected),
      }));
  const isSiteVisitRequired =
    (Boolean(traderVisit) || isSiteVisit) && !visitAlreadySettled;
  const isReschedule = traderVisit?.status === 'RESCHEDULE_REQUIRED';

  return {
    quoteId: quote.id,
    jobId: job.id,
    jobRef: job.jobRef,
    jobTitle: job.title,
    jobStatus: toDisplayStatus(job.status),
    hasSiteVisit: isSiteVisitRequired,
    isSiteVisitRequired,
    isSiteVisit: isSiteVisitRequired,
    siteVisitRequestId: visitAlreadySettled ? null : (traderVisit?.id ?? null),
    requestId: visitAlreadySettled ? null : (traderVisit?.id ?? null),
    slots,
    availableSlots,
    quoteAmount: displayAmount,
    siteVisitFee: uncollectedSiteVisitFee,
    totalPayable: totalAmount,
    isReschedule,
    amount: displayAmount,
    currencyCode: customerCurrency,
    currencySymbol: customerMeta.symbol,
    originalAmount,
    originalCurrencyCode: originalCurrency,
    originalCurrencySymbol: currency.symbol,
    exchangeRate,
    displayPriceLabel,
    totalAmount,
    formattedTotalAmount: formatCur(totalAmount),
    paymentSummaryList,
    notes: quote.notes,
    estimatedDays: quote.estimatedDays,
    status: quote.status,
    selectionStatus,
    invoiceId,
    ...buildMilestonePaymentFields(quote.paymentType, quote.milestones),
    ...milestoneSummary,
    // Due Now matches the amount the customer pays now. Stage billing still uses payableDisplayAmount.
    dueNowAmount: resolveCustomerQuoteDueNowAmount({
      isMilestoneQuote,
      stageDueAmount: milestoneSummary.dueNowAmount,
      bookingInvoicePaid: isInvoicePaid,
      payableTotal: totalAmount,
      laterStageAmount: payableDisplayAmount,
    }),
    canAccept:
      (isOpen && quote.status === QuoteStatus.PENDING) ||
      (job.status === JobStatus.PAYMENT_PENDING &&
        !isInvoicePaid &&
        !isJobCompleted &&
        quote.status === QuoteStatus.ACCEPTED),
    requestedAt: quote.requestedAt,
    createdAt: quote.createdAt,
    trader: {
      id: t.id,
      displayName: traderName(t),
      fullName: t.user.fullName,
      businessName: t.businessName,
      traderType: t.traderType,
      profilePhotoUrl: t.profilePhotoUrl ?? t.user.profilePhotoUrl ?? null,
      coverImageUrl: t.coverImageUrl,
      bio: t.bio,
      location: [t.city, t.county, t.country].filter(Boolean).join(', '),
      yearsExperience: t.yearsExperience ?? 0,
      avgRating: publicTraderRating(t.avgRating, t._count.ratingsReceived),
      reviewsCount: t._count.ratingsReceived,
      jobsCompleted,
      isTopRated: t.topRated,
      isVerified,
      chatMsg,
      memberSince: t.createdAt,
    },
    reviews: reviews.map((r) => ({
      id: r.id,
      rating: r.stars,
      review: r.review,
      createdAt: r.createdAt,
      date: formatDisplayDay(r.createdAt),
      customerName: shortName(r.customer.fullName),
      customerPhotoUrl: r.customer.profilePhotoUrl,
    })),
  };
};

// ---------------------------------------------------------------------------
// Job progress (Booking Confirmed & Details screen)
// ---------------------------------------------------------------------------

type MilestoneStatus = 'COMPLETED' | 'CURRENT' | 'PENDING' | 'CANCELLED';

export const getJobProgress = async (customerId: string, jobId: string) => {
  let job = await prisma.job.findFirst({
    where: { id: jobId, customerId },
    select: {
      ...customerJobAmountSelect,
      id: true,
      jobRef: true,
      title: true,
      description: true,
      scheduledDate: true,
      timeSlot: true,
      addressId: true,
      addressLine: true,
      city: true,
      postcode: true,
      latitude: true,
      longitude: true,
      cancellationReason: true,
      cancelledAt: true,
      createdAt: true,
      updatedAt: true,
      quoteType: true,
      siteVisitRequested: true,
      siteVisitFee: true,
      siteVisitRequests: {
        where: { status: { not: TraderSiteVisitStatus.CANCELLED } },
        select: { id: true, status: true },
        take: 1,
      },
      category: { select: { id: true, name: true } },
      subcategory: { select: { id: true, name: true } },
      address: true,
      trader: {
        select: {
          id: true,
          businessName: true,
          profilePhotoUrl: true,
          avgRating: true,
          topRated: true,
          user: { select: { fullName: true, profilePhotoUrl: true, mobileNumber: true } },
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
          createdAt: true,
          ratingReview: { select: { stars: true, tags: true, review: true, createdAt: true } },
          traderCustomerReview: {
            select: { stars: true, tags: true, review: true, createdAt: true },
          },
          invoice: {
            select: {
              id: true,
              status: true,
              totalAmount: true,
              currencyCode: true,
              payments: {
                select: { refunds: { where: { status: 'COMPLETED' }, select: { refundAmount: true } } },
              },
            },
          },
        },
      },
      disputes: {
        where: { status: { in: ACTIVE_DISPUTE_STATUSES } },
        select: { id: true },
      },
    },
  });
  if (!job) throw new NotFoundError('Job not found.');
  job = await syncJobPinToServiceAddress(customerId, job);

  const [acceptedQuote, lastInvoicePayment, lastPaidRequest] = await Promise.all([
    prisma.quote.findFirst({
      where: { jobId, status: QuoteStatus.ACCEPTED },
      orderBy: { updatedAt: 'desc' },
      select: { updatedAt: true },
    }),
    prisma.payment.findFirst({
      where: { invoice: { booking: { jobId } }, status: 'COMPLETED' },
      orderBy: { paidAt: 'desc' },
      select: { paidAt: true },
    }),
    prisma.traderPaymentRequest.findFirst({
      where: { jobId, status: 'PAID' },
      orderBy: { paidAt: 'desc' },
      select: { paidAt: true },
    }),
  ]);

  const booking = job.booking;
  const cancelled = isJobCancelled(job);
  const finished = Boolean(booking?.finishedAt) || job.status === JobStatus.COMPLETED;
  const paymentRequested = customerHasFinalPaymentRequest(job);
  const customerCurrency = await resolveUserCurrency(customerId);
  const pricing = resolveCustomerJobAmount(job, customerCurrency);
  const paid = finished && pricing.amountDue === 0 && pricing.totalPaid > 0;
  const paidAt =
    [lastInvoicePayment?.paidAt, lastPaidRequest?.paidAt]
      .filter((d): d is Date => Boolean(d))
      .sort((a, b) => b.getTime() - a.getTime())[0] ?? null;

  const steps: Array<{ key: string; title: string; done: boolean; at: Date | null }> = [
    {
      key: 'QUOTE ACCEPTED',
      title: 'Quote Accepted',
      done: Boolean(acceptedQuote || job.traderId),
      at: acceptedQuote?.updatedAt ?? null,
    },
    { key: 'BOOKING CONFIRMED', title: 'Booking Confirmed', done: Boolean(booking), at: booking?.createdAt ?? null },
    { key: 'TRADER ARRIVED', title: 'Trader Arrived', done: Boolean(booking?.arrivedAt), at: booking?.arrivedAt ?? null },
    { key: 'WORK COMPLETED', title: 'Work Completed', done: finished, at: booking?.finishedAt ?? null },
    {
      key: 'COMPLETION CONFIRMED',
      title: 'Completion Confirmed',
      done: Boolean(booking?.customerConfirmedAt),
      at: booking?.customerConfirmedAt ?? null,
    },
    {
      key: 'PAYMENT COMPLETED',
      title: 'Payment Completed',
      done: paid && job.status === JobStatus.COMPLETED,
      at: paid && job.status === JobStatus.COMPLETED ? paidAt : null,
    },
  ];
  let currentAssigned = false;
  const milestones = steps.map((s): {
    key: string;
    title: string;
    subtitle: string;
    status: MilestoneStatus;
    at: Date | null;
  } => {
    let status: MilestoneStatus;
    if (s.done) status = 'COMPLETED';
    else if (!cancelled && !currentAssigned) {
      status = 'CURRENT';
      currentAssigned = true;
    } else status = 'PENDING';
    return { key: s.key, title: s.title, subtitle: s.at ? formatDateTime(s.at) : '', status, at: s.at };
  });
  // Cancelled: one red "Job Cancelled" step right after the last completed step; the rest stay grey.
  if (cancelled) {
    const cancelledAt = job.cancelledAt ?? job.updatedAt;
    const lastDoneIndex = milestones.reduce((last, m, i) => (m.status === 'COMPLETED' ? i : last), -1);
    milestones.splice(lastDoneIndex + 1, 0, {
      key: 'JOB CANCELLED',
      title: 'Job Cancelled',
      subtitle: formatDateTime(cancelledAt),
      status: 'CANCELLED',
      at: cancelledAt,
    });
  }

  const currencyMeta = await getCurrencyMeta(pricing.currencyCode);
  const scheduledDate = booking?.scheduledDate ?? job.scheduledDate;
  const hasActiveDispute = job.disputes.length > 0;
  const hasPendingPartial = job.paymentRequests.some(
    (p) => p.type === 'PARTIAL' && p.status === 'SENT'
  );

  const confirmedPayments = job.paymentRequests
    .filter((p) => p.status === 'PAID')
    .map((p) => {
      const amt = money(p.totalAmount);
      const paidDate = p.paidAt ?? p.createdAt;
      return {
        id: p.id,
        transactionId: `TXN-${p.id.replace(/-/g, '').slice(-6).toUpperCase()}`,
        type: p.type,
        title: p.title?.trim() || p.description?.trim() || (p.type === 'PARTIAL' ? 'Installment Payment' : 'Payment'),
        description: p.description,
        amount: amt,
        currencyCode: p.currencyCode,
        currencySymbol: currencyMeta.symbol,
        formattedAmount: `${currencyMeta.symbol}${amt.toFixed(2)}`,
        status: 'CONFIRMED',
        paidAt: paidDate,
        confirmedAt: paidDate,
        confirmedDateLabel: paidDate ? `Confirmed on ${formatDisplayDay(paidDate)}` : null,
      };
    });

  const pendingPayments = job.paymentRequests
    .filter((p) => p.status === 'SENT')
    .map((p) => {
      const amt = money(p.totalAmount);
      const title = p.title?.trim() || p.description?.trim() || (p.type === 'PARTIAL' ? 'Installment Payment' : 'Payment');
      return {
        id: p.id,
        invoiceId: p.invoice?.id ?? null,
        type: p.type,
        title: `${title} Pending`,
        rawTitle: title,
        description: p.description,
        amount: amt,
        currencyCode: p.currencyCode,
        currencySymbol: currencyMeta.symbol,
        formattedAmount: `${currencyMeta.symbol}${amt.toFixed(2)}`,
        status: 'PENDING',
        dueDate: p.createdAt,
        dueDateLabel: `Due: ${formatDisplayDay(p.createdAt)}`,
        canPay: amt > 0 && Boolean(p.invoice?.id),
      };
    });

  return {
    jobId: job.id,
    jobRef: job.jobRef,
    bookingId: booking?.id ?? null,
    bookingRef: booking?.bookingRef ?? null,
    title: job.title,
    description: job.description,
    status: toDisplayStatus(
      cancelled
        ? JobStatus.CANCELLED
        : hasPendingPartial
          ? 'PARTIAL_PAYMENT'
          : finished && !paymentRequested && job.status === JobStatus.PAYMENT_PENDING
            ? 'WORK_COMPLETED'
            : job.status
    ),
    statusLabel: hasPendingPartial
      ? 'Partial Payment'
      : customerStatusBadgeFor(job.status, booking?.status ?? null, booking?.finishedAt ?? null, {
        paymentRequested,
        hasPendingPartial,
      }),
    category: job.category,
    subcategory: job.subcategory,
    ...resolveJobType(job),
    scheduledDate,
    date: scheduledDate ? formatDisplayDay(scheduledDate) : null,
    timeSlot: job.timeSlot,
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
    address: {
      fullAddress: job.address ? formatAddressLine(job.address) : job.addressLine,
      city: job.city,
      eircode: job.postcode,
      latitude: job.latitude,
      longitude: job.longitude,
    },
    trader: job.trader
      ? {
        id: job.trader.id,
        name: traderName(job.trader),
        profilePhotoUrl: job.trader.profilePhotoUrl ?? job.trader.user.profilePhotoUrl ?? null,
        phone: booking && !cancelled ? job.trader.user.mobileNumber : null,
        avgRating: publicTraderRating(job.trader.avgRating, job.trader._count.ratingsReceived),
        reviewsCount: job.trader._count.ratingsReceived,
        isTopRated: job.trader.topRated,
      }
      : null,
    milestones,
    isPartPayment: pricing.isPartPayment,
    hasPendingPartial,
    flowType: hasPendingPartial
      ? 'INSTALLMENT_PAYMENT'
      : !cancelled &&
        job.status !== JobStatus.COMPLETED &&
        job.booking?.invoice?.status !== InvoiceStatus.PAID &&
        pricing.totalPaid <= 0 &&
        !job.siteVisitRequested &&
        Boolean(acceptedQuote)
        ? 'QUOTED'
        : '',
    confirmedPayments,
    pendingPayments,
    paymentProgress: {
      confirmed: confirmedPayments,
      pending: pendingPayments,
    },
    pricing: {
      amount: pricing.amount,
      amountType: pricing.amountType,
      amountDue: pricing.amountDue,
      totalPaid: pricing.totalPaid,
      refunded: pricing.refunded,
      invoiceId: pricing.invoiceId,
      currencyCode: pricing.currencyCode,
      currencySymbol: currencyMeta.symbol,
    },
    /** Customer → trader review (your rating of the trader). */
    review: booking?.ratingReview
      ? {
        rating: booking.ratingReview.stars,
        tags: booking.ratingReview.tags ?? [],
        comment: booking.ratingReview.review,
        review: booking.ratingReview.review,
        createdAt: booking.ratingReview.createdAt,
      }
      : null,
    /** Trader → customer review (how the trader rated you). */
    traderReview: booking?.traderCustomerReview
      ? {
        rating: booking.traderCustomerReview.stars,
        tags: booking.traderCustomerReview.tags ?? [],
        comment: booking.traderCustomerReview.review,
        review: booking.traderCustomerReview.review,
        createdAt: booking.traderCustomerReview.createdAt,
      }
      : null,
    completionConfirmedAt: booking?.customerConfirmedAt ?? null,
    cancellationReason: job.cancellationReason,
    cancelledAt: cancelled ? (job.cancelledAt ?? job.updatedAt) : null,
    downloadUrl: finished && job.traderId ? `/jobs/${job.id}/invoice/download` : null,
    actions: {
      canConfirmCompletion: finished && !cancelled && !booking?.customerConfirmedAt && !hasActiveDispute,
      canCancel: !cancelled && !finished && pricing.totalPaid === 0,
      canReschedule:
        !cancelled &&
        job.status !== JobStatus.COMPLETED &&
        job.status !== JobStatus.DRAFT &&
        job.status !== JobStatus.PAYMENT_PENDING &&
        !booking?.arrivedAt &&
        !booking?.finishedAt,
      /** true → rate the trader via POST /jobs/{id}/review */
      canReview: finished && !cancelled && Boolean(job.trader) && !booking?.ratingReview,
      canReportIssue: Boolean(job.traderId) && !hasActiveDispute,
      hasActiveDispute,
    },
  };
};

// ---------------------------------------------------------------------------
// Reschedule
// ---------------------------------------------------------------------------

const asSiteVisitTimeSlot = (value: string): SiteVisitTimeSlot | null => {
  const key = value.trim().toUpperCase().replace(/\s+/g, '_');
  if (key === 'MORNING' || key === 'AFTERNOON' || key === 'EVENING' || key === 'ANYTIME') {
    return key;
  }
  return null;
};

export const rescheduleJob = async (
  userId: string,
  jobId: string,
  input: RescheduleJobInput,
  actor: 'CUSTOMER' | 'TRADER' | 'ADMIN' = 'CUSTOMER'
) => {
  let trader = null;
  if (actor === 'TRADER') {
    trader = await prisma.trader.findUnique({
      where: { userId },
      select: {
        id: true,
        businessName: true,
        user: { select: { fullName: true } },
      },
    });
    if (!trader) {
      throw new ForbiddenError('Trader profile not found.');
    }
  }

  const job = await prisma.job.findFirst({
    where: {
      id: jobId,
      ...(actor === 'CUSTOMER' ? { customerId: userId } : {}),
      ...(actor === 'TRADER' && trader
        ? {
          OR: [
            { traderId: trader.id },
            { siteVisitRequests: { some: { traderId: trader.id } } },
          ],
        }
        : {}),
    },
    select: {
      id: true,
      jobRef: true,
      title: true,
      status: true,
      timeSlot: true,
      categoryId: true,
      subcategoryId: true,
      customerId: true,
      traderId: true,
      siteVisitRequested: true,
      customer: { select: { fullName: true } },
      trader: { select: { id: true, userId: true, businessName: true, user: { select: { fullName: true } } } },
      booking: { select: { id: true, status: true, arrivedAt: true, finishedAt: true } },
      siteVisitRequests: {
        where: {
          status: {
            in: [
              TraderSiteVisitStatus.PENDING,
              TraderSiteVisitStatus.CONFIRMED,
              TraderSiteVisitStatus.RESCHEDULE_REQUIRED,
            ],
          },
        },
        orderBy: { updatedAt: 'desc' },
        select: {
          id: true,
          traderId: true,
          status: true,
          visitDate: true,
          timeSlot: true,
        },
      },
      _count: { select: { quotes: true } },
    },
  });
  if (!job) throw new NotFoundError('Job not found.');
  if (isJobCancelled(job)) throw new BadRequestError('Cancelled jobs cannot be rescheduled.');
  if (job.status === JobStatus.COMPLETED || job.booking?.finishedAt) {
    throw new BadRequestError('Completed jobs cannot be rescheduled.');
  }
  if (job.booking?.arrivedAt) {
    throw new BadRequestError('The trader has already started this job, so it can no longer be rescheduled.');
  }
  if (job.status === JobStatus.PAYMENT_PENDING) {
    throw new BadRequestError('Please complete the pending payment before rescheduling this job.');
  }
  if (!RESCHEDULABLE_STATUSES.includes(job.status)) {
    throw new BadRequestError('This job cannot be rescheduled in its current status.');
  }

  const rawDateStr =
    input.date ||
    input.scheduledDate ||
    (input as Record<string, unknown>).newDate ||
    (input as Record<string, unknown>).rescheduledDate ||
    (input as Record<string, unknown>).preferredDate ||
    (input as Record<string, unknown>).visitDate;

  if (!rawDateStr) {
    throw new BadRequestError('Please provide a date or scheduledDate.');
  }

  // Calendar day only (UTC noon) — same as site-visit confirm; avoids IST off-by-one.
  let dateStr: string;
  if (typeof rawDateStr === 'string' && /^\d{4}-\d{2}-\d{2}/.test(rawDateStr.trim())) {
    dateStr = rawDateStr.trim().slice(0, 10);
  } else {
    const parsed = new Date(rawDateStr as string);
    if (isNaN(parsed.getTime())) {
      throw new BadRequestError('Invalid date format. Expected YYYY-MM-DD or ISO date string.');
    }
    dateStr = toCalendarDateKey(parsed);
  }

  let scheduledDate: Date;
  try {
    scheduledDate = calendarDateFromKey(dateStr);
  } catch {
    throw new BadRequestError('Invalid date format. Expected YYYY-MM-DD or ISO date string.');
  }
  const rawSlot =
    input.timeSlot ||
    (input as Record<string, unknown>).slot ||
    (input as Record<string, unknown>).newTimeSlot ||
    job.timeSlot ||
    'ANYTIME';
  const finalTimeSlot = String(rawSlot).trim() || 'ANYTIME';
  assertScheduleNotInPast(dateStr, finalTimeSlot);

  /** Prefer assigned trader's visit; else matching trader's visit if trader actor; else latest open visit on the job. */
  const siteVisit =
    (actor === 'TRADER' && trader
      ? job.siteVisitRequests.find((v) => v.traderId === trader.id)
      : null) ??
    (job.traderId
      ? job.siteVisitRequests.find((v) => v.traderId === job.traderId)
      : null) ??
    job.siteVisitRequests[0] ??
    null;

  /**
   * Site-visit path: preferred date/time on job; visit → RESCHEDULE_REQUIRED (trader Jobs Queue).
   * Non–site-visit path: update job/booking date/time; notify other party JOB_RESCHEDULED.
   * Both stay on Active with RESCHEDULE badge.
   */
  const siteVisitReschedule =
    Boolean(siteVisit) &&
    (siteVisit!.status === TraderSiteVisitStatus.CONFIRMED ||
      siteVisit!.status === TraderSiteVisitStatus.PENDING ||
      siteVisit!.status === TraderSiteVisitStatus.RESCHEDULE_REQUIRED);

  await prisma.$transaction(async (tx) => {
    await tx.job.update({
      where: { id: jobId },
      data: {
        scheduledDate,
        timeSlot: finalTimeSlot,
        ...(job.status === JobStatus.ACCEPTED && job.booking && !siteVisitReschedule
          ? { status: JobStatus.SCHEDULED }
          : {}),
      },
    });
    if (job.booking) {
      await tx.booking.update({
        where: { id: job.booking.id },
        data: {
          scheduledDate,
          status: BookingStatus.RESCHEDULED,
        },
      });
    }
    if (siteVisitReschedule && siteVisit) {
      // Keep previous visitDate/timeSlot as Discover reschedule context; preferred date is on the job.
      await tx.traderSiteVisitRequest.update({
        where: { id: siteVisit.id },
        data: {
          visitDate: scheduledDate,
          timeSlot: asSiteVisitTimeSlot(finalTimeSlot) ?? siteVisit.timeSlot,
          status: TraderSiteVisitStatus.RESCHEDULE_REQUIRED,
        },
      });
    }
  });

  const isTraderActor = actor === 'TRADER';
  const byLabel =
    actor === 'ADMIN'
      ? 'BRISK support'
      : isTraderActor
        ? trader?.businessName || trader?.user?.fullName || 'The trader'
        : job.customer.fullName || 'The customer';

  if (siteVisitReschedule && siteVisit) {
    const targetUserId = isTraderActor
      ? job.customerId
      : job.trader?.userId ??
      (
        await prisma.trader.findUnique({
          where: { id: siteVisit.traderId },
          select: { userId: true },
        })
      )?.userId ??
      null;

    if (targetUserId) {
      const slot = asSiteVisitTimeSlot(siteVisit.timeSlot ?? '') ?? asSiteVisitTimeSlot(finalTimeSlot);
      emitSiteVisitUpdate({
        type: 'SITE_VISIT_RESCHEDULE_REQUESTED',
        recipientUserId: targetUserId,
        jobId,
        requestId: siteVisit.id,
        visitDate: scheduledDate,
        timeSlot: slot,
      });
    }
  } else {
    const recipients =
      actor === 'ADMIN'
        ? [job.customerId, job.trader?.userId].filter(Boolean)
        : isTraderActor
          ? [job.customerId].filter(Boolean)
          : [job.trader?.userId].filter(Boolean);

    if (recipients.length > 0) {
      await pushUserNotification(recipients as string[], {
        type: 'JOB_RESCHEDULED',
        title: 'Job rescheduled',
        message: `${byLabel} moved "${job.title}" to ${formatDisplayDay(scheduledDate)} (${finalTimeSlot}).`,
        data: {
          jobId,
          jobRef: job.jobRef,
          bookingId: job.booking?.id ?? null,
          scheduledDate: scheduledDate.toISOString(),
          timeSlot: finalTimeSlot,
        },
      });
    }
  }

  return getJobProgress(job.customerId, jobId);
};

// ---------------------------------------------------------------------------
// Rating & review
// ---------------------------------------------------------------------------

export const submitJobReview = async (customerId: string, jobId: string, input: JobReviewInput) => {
  const job = await prisma.job.findFirst({
    where: { id: jobId, customerId },
    select: {
      id: true,
      jobRef: true,
      title: true,
      status: true,
      customer: { select: { fullName: true } },
      trader: { select: { id: true, userId: true } },
      booking: { select: { id: true, status: true, finishedAt: true, ratingReview: { select: { id: true } } } },
    },
  });
  if (!job) throw new NotFoundError('Job not found.');
  if (!job.trader || !job.booking) throw new BadRequestError('This job has no booked trader to review.');
  if (isJobCancelled(job)) throw new BadRequestError('Cancelled jobs cannot be reviewed.');
  if (!job.booking.finishedAt && job.status !== JobStatus.COMPLETED) {
    throw new BadRequestError('You can rate the trader once the job is finished.');
  }
  if (job.booking.ratingReview) throw new ConflictError('You have already reviewed this job.');

  const traderId = job.trader.id;
  const bookingId = job.booking.id;
  const comment = input.comment?.trim() || null;
  const tags = (input.tags ?? []).map((t) => t.trim()).filter(Boolean);
  const { created, avgRating, reviewsCount } = await prisma.$transaction(async (tx) => {
    const created = await tx.ratingReview.create({
      data: {
        bookingId,
        customerId,
        traderId,
        stars: input.rating,
        tags,
        review: comment,
      },
    });
    const agg = await tx.ratingReview.aggregate({
      where: { traderId },
      _avg: { stars: true },
      _count: { _all: true },
    });
    const avgRating = round2(agg._avg.stars ?? 0);
    await tx.trader.update({ where: { id: traderId }, data: { avgRating } });
    return { created, avgRating, reviewsCount: agg._count._all };
  });

  await pushUserNotification([job.trader.userId], {
    type: 'NEW_REVIEW',
    title: 'New review',
    message: `${job.customer.fullName || 'A customer'} rated "${job.title}" ${input.rating}/5.`,
    data: { jobId, jobRef: job.jobRef, reviewId: created.id, rating: input.rating },
  });

  return {
    reviewId: created.id,
    jobId,
    rating: created.stars,
    tags: created.tags,
    comment: created.review,
    /** @deprecated Use `comment`. */
    review: created.review,
    createdAt: created.createdAt,
    trader: { id: traderId, avgRating, reviewsCount },
  };
};

// ---------------------------------------------------------------------------
// Confirm completion
// ---------------------------------------------------------------------------

/** Customer confirms the finished work — signals BRISK admin that the trader payout can be released. */
export const confirmJobCompletion = async (customerId: string, jobId: string) => {
  const job = await prisma.job.findFirst({
    where: { id: jobId, customerId },
    select: {
      id: true,
      jobRef: true,
      title: true,
      status: true,
      customer: { select: { fullName: true } },
      trader: { select: { id: true, userId: true, businessName: true } },
      booking: { select: { id: true, status: true, finishedAt: true, customerConfirmedAt: true } },
      disputes: { where: { status: { in: ACTIVE_DISPUTE_STATUSES } }, select: { id: true } },
    },
  });
  if (!job) throw new NotFoundError('Job not found.');
  if (!job.trader || !job.booking) throw new BadRequestError('This job has no booked trader.');
  if (isJobCancelled(job)) throw new BadRequestError('Cancelled jobs cannot be confirmed.');
  if (!job.booking.finishedAt && job.status !== JobStatus.COMPLETED) {
    throw new BadRequestError('You can confirm completion once the trader has finished the work.');
  }
  if (job.booking.customerConfirmedAt) throw new ConflictError('You have already confirmed this job.');
  if (job.disputes.length) {
    throw new ConflictError('You have an open issue on this job. BRISK support will resolve it before completion is confirmed.');
  }

  const confirmedAt = new Date();
  const updated = await prisma.booking.updateMany({
    where: { id: job.booking.id, customerConfirmedAt: null },
    data: { customerConfirmedAt: confirmedAt },
  });
  if (updated.count === 0) throw new ConflictError('You have already confirmed this job.');

  const data = { jobId, jobRef: job.jobRef, bookingId: job.booking.id, confirmedAt: confirmedAt.toISOString() };
  await pushUserNotification([job.trader.userId], {
    type: 'JOB_COMPLETION_CONFIRMED',
    title: 'Completion confirmed',
    message: `${job.customer.fullName || 'The customer'} confirmed "${job.title}" is complete.`,
    data,
  });
  await createAdminNotifications({
    type: 'JOB_COMPLETION_CONFIRMED',
    title: `Completion confirmed ${job.jobRef ?? ''}`.trim(),
    message: `${job.customer.fullName || 'Customer'} confirmed "${job.title}" (trader ${job.trader.businessName ?? ''}) is complete — review and release the trader payout.`,
    actionUrl: `/jobs/${jobId}`,
    payload: { ...data, traderId: job.trader.id },
  }).catch(() => undefined);

  return getJobProgress(customerId, jobId);
};

/** Credits BRP points once per job after it reaches COMPLETED. Never throws. */
export const awardCustomerJobLoyaltyPoints = async (customerId: string, jobId: string) => {
  try {
    const jobTag = `[job:${jobId}]`;
    // Prevent duplicate points award for the same completed job
    const existingTx = await prisma.loyaltyTransaction.findFirst({
      where: { reason: { contains: jobTag } },
    });
    if (existingTx) return;

    const job = await prisma.job.findUnique({
      where: { id: jobId },
      select: { id: true, title: true, status: true },
    });
    if (!job || job.status !== JobStatus.COMPLETED) return;

    // Every paid invoice of the job (upfront, remaining balance, milestones), counted once.
    const paidInvoices = await prisma.invoice.findMany({
      where: {
        status: InvoiceStatus.PAID,
        OR: [{ booking: { jobId } }, { paymentRequest: { jobId } }],
      },
      select: {
        totalAmount: true,
        currencyCode: true,
        payments: {
          select: { refunds: { where: { status: 'COMPLETED' }, select: { refundAmount: true } } },
        },
      },
    });
    const currencyCode = (paidInvoices[0]?.currencyCode || 'EUR').toUpperCase();
    const jobTotal = round2(
      paidInvoices.reduce(
        (sum, invoice) =>
          sum +
          money(invoice.totalAmount) -
          invoice.payments.reduce(
            (r, p) => r + p.refunds.reduce((s, refund) => s + money(refund.refundAmount), 0),
            0
          ),
        0
      )
    );
    if (jobTotal <= 0) return;

    const pointsPerUnit =
      currencyCode === 'GBP'
        ? Number(getPlatformSetting('pricing.loyalty.points_per_gbp'))
        : Number(getPlatformSetting('pricing.loyalty.points_per_eur'));

    const pointsEarned = Math.round(jobTotal * pointsPerUnit);
    if (pointsEarned <= 0) return;

    const account = await prisma.loyaltyAccount.upsert({
      where: { userId: customerId },
      update: {},
      create: { userId: customerId, pointsBalance: 0 },
    });

    const awarded = await prisma.$transaction(async (tx) => {
      // Lock the account row so concurrent completion hooks cannot award twice.
      await tx.$queryRaw`SELECT id FROM loyalty_accounts WHERE id = ${account.id}::uuid FOR UPDATE`;
      const alreadyAwarded = await tx.loyaltyTransaction.findFirst({
        where: { loyaltyAccountId: account.id, reason: { contains: jobTag } },
        select: { id: true },
      });
      if (alreadyAwarded) return false;

      await tx.loyaltyAccount.update({
        where: { id: account.id },
        data: { pointsBalance: { increment: pointsEarned } },
      });
      await tx.loyaltyTransaction.create({
        data: {
          loyaltyAccountId: account.id,
          pointsChange: pointsEarned,
          reason: `Earned ${pointsEarned} BRISK loyalty points for completed job "${job.title}" ${jobTag}`,
        },
      });
      return true;
    });
    if (!awarded) return;

    await pushUserNotification([customerId], {
      type: 'LOYALTY_POINTS_EARNED',
      title: 'Loyalty Points Earned!',
      message: `You earned ${pointsEarned} BRISK loyalty points for completing "${job.title}".`,
      data: { jobId, pointsEarned },
    });
  } catch (error) {
    logger.error(`Failed to award loyalty points for job ${jobId}:`, error);
  }
};

// ---------------------------------------------------------------------------
// Report an issue (disputes)
// ---------------------------------------------------------------------------

const generateDisputeRef = () => `DSP-${randomBytes(3).toString('hex').toUpperCase()}`;

export const serializeDispute = (d: Prisma.JobDisputeGetPayload<{ include: { job: { select: { id: true; jobRef: true; title: true } } } }>) => ({
  id: d.id,
  disputeId: d.id,
  disputeRef: d.disputeRef,
  jobId: d.jobId,
  jobRef: d.job.jobRef,
  jobTitle: d.job.title,
  reason: d.reason,
  description: d.description,
  evidenceUrls: d.evidenceUrls,
  status: d.status,
  adminNote: d.adminNote,
  resolvedAt: d.resolvedAt,
  createdAt: d.createdAt,
  updatedAt: d.updatedAt,
});

export const createJobDispute = async (customerId: string, jobId: string, input: CreateJobDisputeInput) => {
  const job = await prisma.job.findFirst({
    where: { id: jobId, customerId },
    select: {
      id: true,
      jobRef: true,
      title: true,
      status: true,
      traderId: true,
      customer: { select: { fullName: true } },
      disputes: { where: { status: { in: ACTIVE_DISPUTE_STATUSES } }, select: { id: true } },
    },
  });
  if (!job) throw new NotFoundError('Job not found.');
  if (!job.traderId) throw new BadRequestError('You can report an issue once a trader is assigned to this job.');
  if (job.disputes.length) {
    throw new ConflictError('You already have an open issue for this job. BRISK support will update you soon.');
  }

  let disputeRef = generateDisputeRef();
  for (let i = 0; i < 5 && (await prisma.jobDispute.findUnique({ where: { disputeRef } })); i++) {
    disputeRef = generateDisputeRef();
  }

  const dispute = await prisma.jobDispute.create({
    data: {
      disputeRef,
      jobId,
      customerId,
      traderId: job.traderId,
      reason: input.reason,
      description: input.description.trim(),
      evidenceUrls: input.evidenceUrls ?? [],
    },
    include: { job: { select: { id: true, jobRef: true, title: true } } },
  });

  await createAdminNotifications({
    type: 'JOB_DISPUTE',
    title: 'New job dispute',
    message: `${job.customer.fullName || 'A customer'} reported "${input.reason}" on ${job.jobRef ?? job.title}.`,
    actionUrl: `/disputes/${dispute.id}`,
    payload: { disputeId: dispute.id, disputeRef, jobId, jobRef: job.jobRef, reason: input.reason },
  }).catch(() => undefined);

  return serializeDispute(dispute);
};

/** Report an Issue screen: reasons dropdown + latest submitted issue; app shows read-only once submitted. */
export const listJobDisputes = async (customerId: string, jobId: string) => {
  const job = await prisma.job.findFirst({
    where: { id: jobId, customerId },
    select: { id: true, traderId: true },
  });
  if (!job) throw new NotFoundError('Job not found.');
  const rows = await prisma.jobDispute.findMany({
    where: { jobId },
    orderBy: { createdAt: 'desc' },
    include: { job: { select: { id: true, jobRef: true, title: true } } },
  });

  const disputes = rows.map(serializeDispute);
  const dispute = disputes[0] ?? null;
  const hasActiveDispute = disputes.some((d) => ACTIVE_DISPUTE_STATUSES.includes(d.status));
  const canSubmit = Boolean(job.traderId) && !hasActiveDispute;

  return {
    reasons: DISPUTE_REASONS.map((r) => ({ value: r, label: r })),
    maxEvidencePhotos: DISPUTE_MAX_EVIDENCE_PHOTOS,
    isSubmitted: Boolean(dispute),
    isEditable: !dispute && canSubmit,
    canSubmit,
    dispute,
    disputes,
  };
};
