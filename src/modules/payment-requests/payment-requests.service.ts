import { formatPaymentMethodLabel, isKlarnaMethod } from '../jobs/job-payment-details';
import {
  BookingStatus,
  InvoiceStatus,
  JobStatus,
  PaymentMethod,
  PaymentStatus,
  Prisma,
  QuoteMilestoneStatus,
  TraderPaymentRequestStatus,
  TraderPaymentRequestType,
  type TraderPaymentRequest,
} from '@prisma/client';
import type Stripe from 'stripe';
import { buildCustomerPaymentSummaryList as buildPaymentSummary, computeInvoiceBreakdown as calculateJobPaymentBreakdown } from '../jobs/jobs.service';
import { prisma } from '../../config/database';
import { getCurrencyMeta } from '../../services/currency.service';
import { type ChargeDetails, getChargeDetails, paymentMethodFromCharge } from '../../services/stripe.service';
import { emitPaymentRequestPaid } from '../../sockets/realtime';
import { formatDisplayDay } from '../jobs/jobs.service';
import { NotFoundError } from '../../utils/errors';
import { buildPaginationMeta, parsePageLimit, type PaginationQuery } from '../../utils/pagination';
import { resolveDisplayedTraderVatPercent, resolveIsTraderVatRegistered } from '../jobs/job-payment-state';
import { resolveMilestoneInstallmentTotals } from '../jobs/quote-milestones';
import { resolvePricingRuleForJob } from '../admin/admin-pricing/pricing-resolver.service';

const PAYABLE_STATUSES: TraderPaymentRequestStatus[] = [
  TraderPaymentRequestStatus.SENT,
  TraderPaymentRequestStatus.PENDING,
];

const TYPE_TITLES: Record<TraderPaymentRequestType, string> = {
  FULL_JOB: 'Job Payment',
  SITE_VISIT_FEE: 'Site Visit Fee',
  PARTIAL: 'Installment',
};

const money = (value: Prisma.Decimal | number | null | undefined): number =>
  value == null ? 0 : Number(value);

const isPayable = (r: Pick<TraderPaymentRequest, 'status'>) => PAYABLE_STATUSES.includes(r.status);

const round2 = (n: number) => Math.round(n * 100) / 100;

/**
 * Installment Payments screen — one call: job breakdown, totals (paid / due), every request
 * (progress timeline + Pay Now via `canPay`), PAID rows = transaction history.
 */
export const listJobPaymentRequests = async (customerId: string, jobId: string) => {
  const job = await prisma.job.findFirst({
    where: { id: jobId, customerId },
    select: {
      id: true,
      title: true,
      status: true,
      traderId: true,
      categoryId: true,
      subcategoryId: true,
      serviceCharge: true,
      siteVisitFee: true,
      materials: { select: { name: true, detail: true, price: true } },
      trader: { select: { isVatRegistered: true, vatNumber: true } },
      category: { select: { name: true } },
      subcategory: { select: { name: true } },
      offer: {
        select: {
          id: true,
          title: true,
          discountType: true,
          discountValue: true,
        },
      },
      booking: {
        select: {
          id: true,
          invoice: {
            select: {
              id: true,
              totalAmount: true,
              serviceCharge: true,
              platformFee: true,
              traderOfferDiscount: true,
              promoDiscount: true,
              payments: {
                where: { status: 'COMPLETED' },
                orderBy: { paidAt: 'desc' },
                take: 1,
                select: { id: true, amount: true, paidAt: true, stripePaymentIntentId: true, transactionRef: true, method: true },
              },
            },
          },
        },
      },
    },
  });
  if (!job) throw new NotFoundError('Job not found.');

  const [requests, quote] = await Promise.all([
    prisma.traderPaymentRequest.findMany({
      where: { jobId, customerId, status: { not: TraderPaymentRequestStatus.CANCELLED } },
      orderBy: { createdAt: 'desc' },
      include: { invoice: { select: { id: true } } },
    }),
    job.traderId
      ? prisma.quote.findFirst({
          where: { jobId, traderId: job.traderId },
          orderBy: { createdAt: 'desc' },
          select: { quotedAmount: true, currencyCode: true, paymentType: true },
        })
      : null,
  ]);

  const currencyCode = requests[0]?.currencyCode ?? quote?.currencyCode ?? 'EUR';
  const symbols = new Map<string, string>();
  for (const code of new Set([currencyCode, ...requests.map((r) => r.currencyCode)])) {
    symbols.set(code, (await getCurrencyMeta(code)).symbol);
  }
  const currencySymbol = symbols.get(currencyCode) ?? currencyCode;

  const pendingRequest = requests.find((r) => isPayable(r) && r.invoice?.id);
  const invoiceId = pendingRequest?.invoice?.id ?? null;
  const jobCategory = job.subcategory?.name || job.category?.name || 'Service';

  const quotePrice = quote ? money(quote.quotedAmount) : job.serviceCharge != null ? money(job.serviceCharge) : null;
  const rawSiteVisitFee = money(job.siteVisitFee);
  const invoice = job.booking?.invoice;
  const offerDiscountVal = round2(money(invoice?.traderOfferDiscount) + money(invoice?.promoDiscount));
  const offerDiscount = offerDiscountVal > 0 ? -offerDiscountVal : 0;
  const offerLabel = job.offer
    ? (job.offer.discountType === 'PERCENTAGE'
        ? `Offer Applied (${job.offer.discountValue}% OFF)`
        : `Offer Applied (${currencySymbol}${money(job.offer.discountValue)} OFF)`)
    : (offerDiscountVal > 0 ? 'Offer Applied' : null);

  const materialsTotal = round2(
    (job.materials ?? []).reduce((s, m) => s + money(m.price), 0)
  );
  const pricingRule = await resolvePricingRuleForJob({
    subcategoryId: job.subcategoryId,
    categoryId: job.categoryId,
  });
  const calc = calculateJobPaymentBreakdown({
    serviceCharge: quotePrice ?? 0,
    traderOfferDiscount: money(invoice?.traderOfferDiscount),
    promoDiscount: money(invoice?.promoDiscount),
    materialsTotal,
    siteVisitFee: rawSiteVisitFee,
    isTraderVatRegistered: resolveIsTraderVatRegistered(job.trader),
    currencyCode,
    pricingRule,
  });
  const totalPayment = calc.totalAmount;
  const totalJobAmount = totalPayment;

  const paidRequestsAmount = round2(
    requests.filter((r) => r.status === TraderPaymentRequestStatus.PAID).reduce((s, r) => s + money(r.totalAmount), 0)
  );
  // Always include Initial Deposit / booking invoice payment when present.
  // Do not gate on paidRequestsAmount === 0 — that dropped the deposit after the first materials pay.
  const invoicePaidAmount =
    (invoice?.payments?.length ?? 0) > 0 ? money(invoice?.totalAmount) : 0;
  const amountPaid = round2(paidRequestsAmount + invoicePaidAmount);

  const isMilestoneJob = String(quote?.paymentType ?? '').toUpperCase() === 'MILESTONE';
  const pendingMilestoneStage =
    isMilestoneJob &&
    pendingRequest &&
    pendingRequest.type === TraderPaymentRequestType.PARTIAL &&
    money(pendingRequest.materialsTotal) <= 0 &&
    money(pendingRequest.serviceCharge) > 0
      ? pendingRequest
      : null;
  const pendingMaterialsPayment =
    isMilestoneJob && pendingRequest && money(pendingRequest.materialsTotal) > 0
      ? pendingRequest
      : null;
  const pendingCurrentPayment = pendingMilestoneStage ?? pendingMaterialsPayment;
  const installmentTotals = resolveMilestoneInstallmentTotals({
    isMilestoneJob,
    pendingCurrentTotal: pendingCurrentPayment ? money(pendingCurrentPayment.totalAmount) : null,
    fullJobTotal: totalJobAmount,
    amountPaid,
  });

  // Full Payment Summary always uses category pricing (same as Job Details / normal pay).
  // Pending milestone/materials rows stay in paymentProgress + due cards only.
  const summaryServiceFee = calc.serviceCharge;
  const summaryMaterialsTotal = calc.materialsTotal;
  const summarySiteVisitFee = calc.siteVisitFee;
  const summaryPlatformFee = calc.platformFee;
  const summaryPlatformFeeVat = calc.platformFeeVat;
  const summaryTraderVat = calc.traderVatAmount;
  const standardTraderVatPercent = currencyCode.toUpperCase() === 'GBP' ? 20 : 13.5;
  const summaryTraderVatPct = resolveDisplayedTraderVatPercent({
    storedRate: calc.traderVatRate,
    vatAmount: summaryTraderVat,
    taxableBase: round2(summaryServiceFee + summaryMaterialsTotal + summarySiteVisitFee),
    standardPercent: standardTraderVatPercent,
  });
  const summaryTax = calc.tax;
  const paymentSummaryList = buildPaymentSummary({
    serviceFee: summaryServiceFee,
    traderDiscount: calc.traderOfferDiscount,
    materialsTotal: summaryMaterialsTotal,
    materials: (job.materials ?? []).map((m) => ({
      name: m.name,
      description: m.detail ?? '',
      price: `${currencySymbol} ${money(m.price).toFixed(2)}`,
    })),
    siteVisitFee: summarySiteVisitFee,
    promoDiscount: calc.promoDiscount,
    platformFee: summaryPlatformFee,
    platformFeeType: calc.platformFeeType,
    platformFeePercentage: calc.platformFeePercentage,
    currencySymbol,
    traderVatAmount: summaryTraderVat,
    traderVatPercent: summaryTraderVatPct,
    platformFeeVat: summaryPlatformFeeVat,
    platformFeeVatPercent: Math.round(calc.platformFeeVatRate * 10000) / 100,
    totalVat: summaryTax,
    formatCur: (n: number) => `${currencySymbol} ${n.toFixed(2)}`,
  });

  const formatAmountString = (val: number, symbol: string) => {
    if (val < 0) return `-${symbol} ${Math.abs(val)}`;
    return `${symbol} ${val}`;
  };

  const dueServiceFee = pendingCurrentPayment
    ? money(pendingCurrentPayment.serviceCharge)
    : calc.serviceCharge;
  const dueMaterialsTotal = pendingCurrentPayment
    ? money(pendingCurrentPayment.materialsTotal)
    : calc.materialsTotal;
  const duePlatformFee = pendingMilestoneStage ? 0 : summaryPlatformFee;
  const duePlatformFeeVat = pendingMilestoneStage ? 0 : summaryPlatformFeeVat;
  const dueTraderVat = pendingCurrentPayment
    ? round2(Math.max(0, money(pendingCurrentPayment.vatAmount) - money(pendingCurrentPayment.platformFeeVat)))
    : summaryTraderVat;
  const dueTraderVatPct = resolveDisplayedTraderVatPercent({
    storedRate: pendingCurrentPayment ? money(pendingCurrentPayment.vatRate) : calc.traderVatRate,
    vatAmount: dueTraderVat,
    taxableBase: round2(dueServiceFee + dueMaterialsTotal),
    standardPercent: standardTraderVatPercent,
  });

  const breakdownList: Array<{ title: string; amount: string; label?: string }> = pendingMilestoneStage
    ? [
        {
          title: pendingMilestoneStage.title?.trim() || 'Current Milestone',
          amount: `${currencySymbol} ${dueServiceFee}`,
        },
        ...(dueTraderVat > 0
          ? [{ title: `Trader VAT (${dueTraderVatPct}%)`, amount: `${currencySymbol} ${dueTraderVat}` }]
          : []),
        ...(duePlatformFee > 0
          ? [{ title: 'Platform Fee', amount: `${currencySymbol} ${duePlatformFee}` }]
          : []),
        ...(duePlatformFeeVat > 0
          ? [{ title: 'VAT on Platform Fee', amount: `${currencySymbol} ${duePlatformFeeVat}` }]
          : []),
      ]
    : pendingMaterialsPayment
      ? [
          {
            title: 'Materials & Consumables',
            amount: `${currencySymbol} ${dueMaterialsTotal}`,
          },
          ...(dueTraderVat > 0
            ? [{ title: `Trader VAT (${dueTraderVatPct}%)`, amount: `${currencySymbol} ${dueTraderVat}` }]
            : []),
        ]
      : isMilestoneJob
        ? []
        : [
        {
          title: 'Quote Price',
          amount: `${currencySymbol} ${calc.serviceCharge}`,
        },
        ...(calc.materialsTotal > 0
          ? [{ title: 'Materials & Consumables', amount: `${currencySymbol} ${calc.materialsTotal}` }]
          : []),
        ...(calc.siteVisitFee > 0
          ? [{ title: 'Site Visit Fee', amount: `${currencySymbol} ${calc.siteVisitFee}` }]
          : []),
        ...(calc.traderVatAmount > 0
          ? [{ title: `Trader VAT (${Math.round(calc.traderVatRate * 10000) / 100}%)`, amount: `${currencySymbol} ${calc.traderVatAmount}` }]
          : []),
        {
          title: 'Platform Fee',
          amount: `${currencySymbol} ${calc.platformFee}`,
        },
        ...(calc.platformFeeVat > 0
          ? [{ title: `VAT on Platform Fee (${Math.round(calc.platformFeeVatRate * 10000) / 100}%)`, amount: `${currencySymbol} ${calc.platformFeeVat}` }]
          : []),
        {
          title: 'Offer Discount',
          amount: offerDiscount !== 0
            ? formatAmountString(offerDiscount, currencySymbol)
            : `${currencySymbol} 0`,
          ...(offerLabel ? { label: offerLabel } : {}),
        },
      ];

  // paymentProgress array as specified by Dipen
  const paidProgress = requests
    .filter((r) => r.status === TraderPaymentRequestStatus.PAID)
    .map((r) => {
      const isSiteVisit = r.type === TraderPaymentRequestType.SITE_VISIT_FEE;
      const paidDate = r.paidAt ?? r.updatedAt;
      const sym = symbols.get(r.currencyCode) ?? currencySymbol;
      return {
        title: r.title?.trim() || r.description?.trim() || TYPE_TITLES[r.type],
        description: paidDate ? `Confirmed on ${formatDisplayDay(paidDate)}` : (r.description?.trim() || 'Payment confirmed'),
        isCompleted: true,
        formattedAmount: isSiteVisit ? null : `${sym}${money(r.totalAmount).toFixed(2)}`,
        dueDate: null,
      };
    });

  if (!requests.some((r) => r.type === TraderPaymentRequestType.SITE_VISIT_FEE) && rawSiteVisitFee > 0) {
    const upfrontPaid = job.booking?.invoice?.payments?.[0];
    const visitDate = upfrontPaid?.paidAt ?? null;
    paidProgress.unshift({
      title: 'Site Visit Fee',
      description: visitDate ? `Confirmed on ${formatDisplayDay(visitDate)}` : 'Site visit fee confirmed',
      isCompleted: true,
      formattedAmount: null,
      dueDate: null,
    });
  }

  const pendingProgress = requests
    .filter(isPayable)
    .map((r) => {
      const sym = symbols.get(r.currencyCode) ?? currencySymbol;
      const rawTitle = r.title?.trim() || r.description?.trim() || TYPE_TITLES[r.type];
      const titleWithPending = rawTitle.toLowerCase().endsWith('pending') ? rawTitle : `${rawTitle} Pending`;
      return {
        title: titleWithPending,
        description: r.description?.trim() || 'Advance payment is pending.',
        isCompleted: false,
        formattedAmount: `${sym}${money(r.totalAmount).toFixed(2)}`,
        dueDate: r.createdAt.toISOString(),
      };
    });

  const paymentProgress = [...paidProgress, ...pendingProgress];

  // transactionHistory array as specified by Dipen
  const transactionHistory: Array<{
    id: string;
    title: string;
    date: string;
    formattedAmount: string;
    status?: string;
    paymentMethod?: string | null;
    paymentMethodLabel?: string | null;
    isKlarna?: boolean;
  }> = requests
    .filter((r) => r.status === TraderPaymentRequestStatus.PAID)
    .map((r) => {
      const sym = symbols.get(r.currencyCode) ?? currencySymbol;
      const paidDate = r.paidAt ?? r.updatedAt;
      return {
        id: `TXN-${r.id.replace(/-/g, '').slice(-6).toUpperCase()}`,
        title: r.title?.trim() || r.description?.trim() || TYPE_TITLES[r.type],
        date: paidDate.toISOString(),
        formattedAmount: `${sym}${money(r.totalAmount).toFixed(2)}`,
        status: 'PAID',
        paymentMethod: r.paymentMethod,
        paymentMethodLabel: formatPaymentMethodLabel(r.paymentMethod),
        isKlarna: isKlarnaMethod(r.paymentMethod),
      };
    });

  const upfrontPayment = job.booking?.invoice?.payments?.[0];
  if (upfrontPayment && money(upfrontPayment.amount) > 0) {
    transactionHistory.unshift({
      id: upfrontPayment.transactionRef ?? upfrontPayment.stripePaymentIntentId ?? `TXN-${upfrontPayment.id.slice(-6).toUpperCase()}`,
      title: 'Initial Deposit',
      date: upfrontPayment.paidAt ? upfrontPayment.paidAt.toISOString() : new Date().toISOString(),
      formattedAmount: `${currencySymbol}${money(upfrontPayment.amount).toFixed(2)}`,
      status: 'PAID',
      paymentMethod: upfrontPayment.method,
      paymentMethodLabel: formatPaymentMethodLabel(upfrontPayment.method),
      isKlarna: isKlarnaMethod(upfrontPayment.method),
    });
  }

  return {
    jobId: job.id,
    title: job.title,
    invoiceId,
    jobCategory,
    totalJobAmount: installmentTotals.totalJobAmount,
    amountPaid,
    dueBalance: installmentTotals.dueBalance,
    currencyCode,
    currencySymbol,
    breakdown: breakdownList,
    paymentSummaryList,
    paymentProgress,
    transactionHistory: transactionHistory.slice(0, 3),
  };
};

/**
 * Installment Payments History screen — paginated transaction list for a job.
 */
export const getJobPaymentHistory = async (
  customerId: string,
  jobId: string,
  query: PaginationQuery
) => {
  const job = await prisma.job.findFirst({
    where: { id: jobId, customerId },
    select: {
      id: true,
      booking: {
        select: {
          invoice: {
            select: {
              payments: {
                where: { status: 'COMPLETED' },
                orderBy: { paidAt: 'desc' },
                select: { id: true, amount: true, paidAt: true, stripePaymentIntentId: true, transactionRef: true, method: true },
              },
            },
          },
        },
      },
    },
  });
  if (!job) throw new NotFoundError('Job not found.');

  const requests = await prisma.traderPaymentRequest.findMany({
    where: { jobId, customerId, status: { not: TraderPaymentRequestStatus.CANCELLED } },
    orderBy: { createdAt: 'desc' },
  });

  const currencyCode = requests[0]?.currencyCode ?? 'EUR';
  const currencySymbol = (await getCurrencyMeta(currencyCode)).symbol;

  const history: Array<{
    id: string;
    title: string;
    date: string;
    formattedAmount: string;
    status: string;
    paymentMethod?: string | null;
    paymentMethodLabel?: string | null;
    isKlarna?: boolean;
  }> = requests
    .filter((r) => r.status === TraderPaymentRequestStatus.PAID)
    .map((r) => {
      const sym = currencySymbol;
      const paidDate = r.paidAt ?? r.updatedAt;
      return {
        id: `TXN-${r.id.replace(/-/g, '').slice(-6).toUpperCase()}`,
        title: r.title?.trim() || r.description?.trim() || TYPE_TITLES[r.type],
        date: paidDate.toISOString(),
        formattedAmount: `${sym}${money(r.totalAmount).toFixed(2)}`,
        status: 'PAID',
        paymentMethod: r.paymentMethod,
        paymentMethodLabel: formatPaymentMethodLabel(r.paymentMethod),
        isKlarna: isKlarnaMethod(r.paymentMethod),
      };
    });

  const upfrontPayment = job.booking?.invoice?.payments?.[0];
  if (upfrontPayment && money(upfrontPayment.amount) > 0) {
    history.unshift({
      id: upfrontPayment.transactionRef ?? upfrontPayment.stripePaymentIntentId ?? `TXN-${upfrontPayment.id.slice(-6).toUpperCase()}`,
      title: 'Initial Deposit',
      date: upfrontPayment.paidAt ? upfrontPayment.paidAt.toISOString() : new Date().toISOString(),
      formattedAmount: `${currencySymbol}${money(upfrontPayment.amount).toFixed(2)}`,
      status: 'PAID',
      paymentMethod: upfrontPayment.method,
      paymentMethodLabel: formatPaymentMethodLabel(upfrontPayment.method),
      isKlarna: isKlarnaMethod(upfrontPayment.method),
    });
  }

  const { page, limit, skip } = parsePageLimit(query, { defaultLimit: 10, maxLimit: 50 });
  const total = history.length;
  const paginatedItems = history.slice(skip, skip + limit);
  const meta = buildPaginationMeta(total, page, limit);

  return {
    data: paginatedItems,
    meta,
  };
};

/**
 * PAID transition inside a transaction. FULL_JOB also completes the job (PAYMENT_PENDING → COMPLETED)
 * and its linked invoice. Returns null if the request is no longer payable.
 */
export const markPaymentRequestPaid = async (
  tx: Prisma.TransactionClient,
  id: string,
  paid: {
    paidAt: Date;
    intentId: string | null;
    details: ChargeDetails | null;
    method: PaymentMethod | null;
  }
) => {
  const claimed = await tx.traderPaymentRequest.updateMany({
    where: { id, status: { in: PAYABLE_STATUSES } },
    data: {
      status: TraderPaymentRequestStatus.PAID,
      paidAt: paid.paidAt,
      ...(paid.intentId ? { stripePaymentIntentId: paid.intentId } : {}),
      cardBrand: paid.details?.cardBrand ?? null,
      cardLast4: paid.details?.cardLast4 ?? null,
      ...(paid.method ? { paymentMethod: paid.method } : {}),
    },
  });
  if (claimed.count === 0) return null;

  const request = await tx.traderPaymentRequest.findUniqueOrThrow({
    where: { id },
    include: { trader: { select: { userId: true } } },
  });
  let jobStatus: JobStatus | null = null;
  if (request.type === TraderPaymentRequestType.FULL_JOB) {
    const moved = await tx.job.updateMany({
      where: { id: request.jobId, status: JobStatus.PAYMENT_PENDING },
      data: { status: JobStatus.COMPLETED },
    });
    if (moved.count > 0) jobStatus = JobStatus.COMPLETED;
  } else if (request.type === TraderPaymentRequestType.PARTIAL) {
    const linkedMilestone = await tx.quoteMilestone.findFirst({
      where: { paymentRequestId: id },
      select: { id: true, quoteId: true },
    });
    if (linkedMilestone) {
      await tx.quoteMilestone.update({
        where: { id: linkedMilestone.id },
        data: {
          status: QuoteMilestoneStatus.COMPLETED,
          isPaid: true,
          paidAt: paid.paidAt,
        },
      });
      const openMilestones = await tx.quoteMilestone.count({
        where: {
          quoteId: linkedMilestone.quoteId,
          isPaid: false,
        },
      });
      const job = await tx.job.findUnique({
        where: { id: request.jobId },
        select: {
          status: true,
          booking: { select: { id: true, finishedAt: true } },
        },
      });
      if (openMilestones === 0) {
        // Final milestone paid → COMPLETED (Dipen loop). finishedAt optional.
        const moved = await tx.job.updateMany({
          where: {
            id: request.jobId,
            status: { notIn: [JobStatus.COMPLETED, JobStatus.CANCELLED] },
          },
          data: { status: JobStatus.COMPLETED },
        });
        if (job?.booking?.id && !job.booking.finishedAt) {
          await tx.booking.update({
            where: { id: job.booking.id },
            data: {
              finishedAt: paid.paidAt,
              status: BookingStatus.COMPLETED,
            },
          });
        }
        jobStatus = moved.count > 0 || job?.status === JobStatus.COMPLETED
          ? JobStatus.COMPLETED
          : job?.status ?? JobStatus.COMPLETED;
      } else if (
        job &&
        job.status !== JobStatus.IN_PROGRESS &&
        job.status !== JobStatus.COMPLETED &&
        job.status !== JobStatus.CANCELLED
      ) {
        // More milestones pending → back to in-progress / WORK_PROOF_PENDING.
        await tx.job.update({
          where: { id: request.jobId },
          data: { status: JobStatus.IN_PROGRESS },
        });
        jobStatus = JobStatus.IN_PROGRESS;
      } else if (job) {
        jobStatus = job.status;
      }
    } else {
      const job = await tx.job.findUnique({
        where: { id: request.jobId },
        select: {
          status: true,
          booking: { select: { finishedAt: true } },
        },
      });
      if (
        job &&
        !job.booking?.finishedAt &&
        job.status !== JobStatus.IN_PROGRESS &&
        job.status !== JobStatus.COMPLETED &&
        job.status !== JobStatus.CANCELLED
      ) {
        await tx.job.update({
          where: { id: request.jobId },
          data: { status: JobStatus.IN_PROGRESS },
        });
        jobStatus = JobStatus.IN_PROGRESS;
      } else if (job) {
        jobStatus = job.status;
      }
    }
  }
  await tx.invoice.updateMany({
    where: { paymentRequestId: id, status: InvoiceStatus.UNPAID },
    data: { status: InvoiceStatus.PAID },
  });
  await tx.payment.updateMany({
    where: { invoice: { paymentRequestId: id }, status: PaymentStatus.PENDING },
    data: { status: PaymentStatus.FAILED },
  });
  return { request, jobStatus };
};

type PaidPaymentRequest = NonNullable<Awaited<ReturnType<typeof markPaymentRequestPaid>>>;

export const emitPaymentRequestPaidEvent = (result: PaidPaymentRequest, paidAt: Date) => {
  if (result.jobStatus === JobStatus.COMPLETED) {
    void import('../jobs/jobs.my-job.service')
      .then(({ awardCustomerJobLoyaltyPoints }) =>
        awardCustomerJobLoyaltyPoints(result.request.customerId, result.request.jobId)
      )
      .catch(() => undefined);
  }
  return emitPaymentRequestPaid({
    paymentRequestId: result.request.id,
    type: result.request.type,
    jobId: result.request.jobId,
    jobStatus: result.jobStatus,
    status: TraderPaymentRequestStatus.PAID,
    amount: money(result.request.totalAmount),
    currencyCode: result.request.currencyCode,
    customerId: result.request.customerId,
    traderId: result.request.traderId,
    traderUserId: result.request.trader.userId,
    at: paidAt.toISOString(),
  });
};

/** Idempotent PAID transition (confirm API + Stripe webhook). Returns false if already finalized. */
export const finalizePaymentRequest = async (
  id: string,
  intent: Stripe.PaymentIntent,
  charge?: ChargeDetails
): Promise<boolean> => {
  const details = charge ?? (await getChargeDetails(intent));
  const paidAt = new Date();
  const method = paymentMethodFromCharge(details);

  const result = await prisma.$transaction((tx) =>
    markPaymentRequestPaid(tx, id, { paidAt, intentId: intent.id, details, method })
  );
  if (!result) return false;

  emitPaymentRequestPaidEvent(result, paidAt);
  return true;
};
