import {
  Prisma,
  QuoteMilestoneStatus,
  QuotePaymentType,
} from '@prisma/client';
import { prisma } from '../../config/database';
import { BadRequestError, ConflictError } from '../../utils/errors';
import { money, round2 } from './jobs.service';

export const MILESTONE_MIN = 2;
export const MILESTONE_MAX = 10;

export type MilestoneInput = {
  id?: string;
  title: string;
  description?: string | null;
  amount: number;
};

export type MilestoneApiRow = {
  id: string;
  title: string;
  description: string | null;
  amount: number;
  status: 'PENDING' | 'LOCKED' | 'COMPLETED';
  isPaid: boolean;
};

const roundMoney = (n: number) => round2(n);

export const isMilestonePaymentType = (
  value: string | QuotePaymentType | null | undefined
): boolean => String(value ?? QuotePaymentType.FULL).toUpperCase() === QuotePaymentType.MILESTONE;

const ACCEPTED_MILESTONE_CLOSED_JOB_STATUSES = new Set(['COMPLETED', 'CANCELLED']);

/**
 * After the customer accepts a MILESTONE quotation, the trader may still edit
 * unpaid milestones and add new ones until the job is completed or cancelled.
 * FULL accepted quotations stay locked.
 */
export const canEditAcceptedMilestoneQuote = (params: {
  paymentType?: string | null;
  quoteStatus?: string | null;
  jobStatus?: string | null;
}): boolean => {
  if (!isMilestonePaymentType(params.paymentType)) return false;
  if (String(params.quoteStatus ?? '') !== 'ACCEPTED') return false;
  if (!params.jobStatus) return false;
  return !ACCEPTED_MILESTONE_CLOSED_JOB_STATUSES.has(String(params.jobStatus));
};

export const hasUnpaidMilestones = (
  milestones?: Array<{ isPaid?: boolean; status?: string | null }> | null
): boolean =>
  (milestones ?? []).some(
    (m) => !m.isPaid && String(m.status ?? '') !== QuoteMilestoneStatus.COMPLETED
  );

/** Milestone jobs with unpaid stages must use request-partial-payment, including after finish. */
export const shouldUseMilestonePartialPayment = (quote?: {
  paymentType?: string | null;
  milestones?: Array<{ isPaid?: boolean; status?: string | null }> | null;
} | null): boolean =>
  Boolean(quote && isMilestonePaymentType(quote.paymentType) && hasUnpaidMilestones(quote.milestones));

/** True when a milestone quote has stages and every stage is paid. FULL quotes stay false. */
export const allQuoteMilestonesPaid = (quote?: {
  paymentType?: string | null;
  milestones?: Array<{ isPaid?: boolean; status?: string | null }> | null;
} | null): boolean => {
  if (!quote || !isMilestonePaymentType(quote.paymentType)) return false;
  const rows = quote.milestones ?? [];
  return rows.length > 0 && !hasUnpaidMilestones(rows);
};

const isCompletedMilestone = (m: { isPaid?: boolean; status?: string | null }) =>
  Boolean(m.isPaid) ||
  String(m.status ?? '') === QuoteMilestoneStatus.COMPLETED ||
  String(m.status ?? '') === 'COMPLETED';

/** Next unpaid stage: PENDING first, otherwise the first remaining unpaid milestone. */
export const resolveNextUnpaidMilestone = <
  T extends {
    isPaid?: boolean;
    status?: QuoteMilestoneStatus | string | null;
    amount?: Prisma.Decimal | number;
    sortOrder?: number;
  },
>(
  milestones?: T[] | null
): T | null => {
  const rows = [...(milestones ?? [])].sort(
    (a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0)
  );
  const unpaid = rows.filter((m) => !isCompletedMilestone(m));
  return (
    unpaid.find(
      (m) =>
        String(m.status ?? '') === QuoteMilestoneStatus.PENDING ||
        String(m.status ?? '') === 'PENDING'
    ) ??
    unpaid[0] ??
    null
  );
};

/**
 * Trader Request Payment amount for the current unpaid milestone.
 * Later stages use the existing partial-payment style: stage amount only.
 */
export const resolveTraderMilestoneRequestAmount = (
  quote?: {
    paymentType?: string | null;
    milestones?: Array<{
      amount: Prisma.Decimal | number;
      status: QuoteMilestoneStatus | string;
      isPaid: boolean;
      sortOrder?: number;
    }> | null;
  } | null
): number | null => {
  if (!shouldUseMilestonePartialPayment(quote)) return null;
  const next = resolveNextUnpaidMilestone(quote?.milestones);
  if (!next) return null;
  const amount = money(next.amount);
  return amount > 0 ? amount : null;
};

/** Paid milestone service total for trader completed summary / invoice. FULL quotes stay 0. */
export const sumPaidMilestoneAmount = (
  quote?: {
    paymentType?: string | null;
    milestones?: Array<{
      amount?: Prisma.Decimal | number | null;
      isPaid?: boolean;
      status?: string | null;
    }> | null;
  } | null
): number => {
  if (!quote || !isMilestonePaymentType(quote.paymentType)) return 0;
  return roundMoney(
    (quote.milestones ?? [])
      .filter(
        (m) =>
          Boolean(m.isPaid) ||
          String(m.status ?? '') === QuoteMilestoneStatus.COMPLETED ||
          String(m.status ?? '') === 'COMPLETED'
      )
      .reduce((sum, m) => sum + money(m.amount ?? 0), 0)
  );
};

/** Customer invoice total from the same rows shown on the PDF. */
export const sumCustomerInvoiceDisplayTotal = (parts: {
  baseRate: number;
  materialsTotal?: number;
  siteVisitFee?: number;
  offerApplied?: number;
  promoDiscount?: number;
  platformFee?: number;
  vatAmount?: number;
}): number =>
  roundMoney(
    Math.max(0, parts.baseRate) +
      (parts.materialsTotal ?? 0) +
      (parts.siteVisitFee ?? 0) +
      (parts.offerApplied ?? 0) -
      (parts.promoDiscount ?? 0) +
      (parts.platformFee ?? 0) +
      (parts.vatAmount ?? 0)
  );

/** Unpaid milestone already sent for payment (SENT/PENDING/PAID). Cancelled requests stay editable. */
export const isUnpaidMilestoneBilled = (m: {
  isPaid: boolean;
  status: QuoteMilestoneStatus | string;
  paymentRequestId?: string | null;
  paymentRequestStatus?: string | null;
}): boolean => {
  if (m.isPaid || m.status === QuoteMilestoneStatus.COMPLETED || m.status === 'COMPLETED') {
    return false;
  }
  if (!m.paymentRequestId) return false;
  if (!m.paymentRequestStatus) return true;
  return String(m.paymentRequestStatus) !== 'CANCELLED';
};

export const toMilestoneApiRow = (m: {
  id: string;
  title: string;
  description: string | null;
  amount: Prisma.Decimal | number;
  status: QuoteMilestoneStatus;
  isPaid: boolean;
}): MilestoneApiRow => ({
  id: m.id,
  title: m.title,
  description: m.description,
  amount: money(m.amount),
  status: m.status,
  isPaid: m.isPaid || m.status === QuoteMilestoneStatus.COMPLETED,
});

/** API payload when paymentType is FULL (or legacy quote). */
export const emptyMilestonePaymentFields = (): {
  paymentType: 'FULL';
  milestones: MilestoneApiRow[];
} => ({
  paymentType: 'FULL',
  milestones: [],
});

export const buildMilestonePaymentFields = (
  paymentType: QuotePaymentType | string | null | undefined,
  milestones: Parameters<typeof toMilestoneApiRow>[0][] | null | undefined
): {
  paymentType: 'FULL' | 'MILESTONE';
  milestones: MilestoneApiRow[];
} => {
  if (!isMilestonePaymentType(paymentType)) {
    return emptyMilestonePaymentFields();
  }
  const rows = [...(milestones ?? [])]
    .sort((a, b) => {
      const ao = (a as { sortOrder?: number }).sortOrder ?? 0;
      const bo = (b as { sortOrder?: number }).sortOrder ?? 0;
      return ao - bo;
    })
    .map(toMilestoneApiRow);
  return {
    paymentType: 'MILESTONE',
    milestones: rows,
  };
};

export const customerMilestoneSummary = (
  paymentType: QuotePaymentType | string | null | undefined,
  milestones: Array<{
    amount: Prisma.Decimal | number;
    status: QuoteMilestoneStatus;
    isPaid: boolean;
  }> | null | undefined
) => {
  if (!isMilestonePaymentType(paymentType)) {
    return {
      amountPaid: 0,
      dueNowAmount: 0,
      fundedPercentage: 0,
    };
  }
  const rows = milestones ?? [];
  const total = roundMoney(rows.reduce((s, m) => s + money(m.amount), 0));
  const amountPaid = roundMoney(
    rows
      .filter((m) => m.isPaid || m.status === QuoteMilestoneStatus.COMPLETED)
      .reduce((s, m) => s + money(m.amount), 0)
  );
  const due = rows.find(
    (m) =>
      !m.isPaid &&
      m.status !== QuoteMilestoneStatus.COMPLETED &&
      m.status === QuoteMilestoneStatus.PENDING
  );
  const dueNowAmount = due ? money(due.amount) : 0;
  const fundedPercentage =
    total > 0 ? Math.min(100, Math.round((amountPaid / total) * 100)) : 0;
  return { amountPaid, dueNowAmount, fundedPercentage };
};

/**
 * Customer Trader Details Due Now amount.
 * Stage due from customerMilestoneSummary stays the billing base.
 * Before the booking invoice is paid, Due Now matches Accept & Pay total
 * (current milestone + unpaid site visit + platform fee + VAT).
 * After that invoice is paid, a later pending milestone is the stage charge.
 */
export const resolveCustomerQuoteDueNowAmount = (input: {
  isMilestoneQuote: boolean;
  stageDueAmount: number;
  bookingInvoicePaid: boolean;
  payableTotal: number;
  laterStageAmount: number;
}): number => {
  if (!input.isMilestoneQuote || input.stageDueAmount <= 0) return 0;
  if (!input.bookingInvoicePaid) {
    const payable = roundMoney(input.payableTotal);
    return payable > 0 ? payable : roundMoney(input.laterStageAmount);
  }
  return roundMoney(input.laterStageAmount);
};

/**
 * Customer Installment Payments totals.
 * FULL keeps the full job total and remaining balance.
 * MILESTONE shows only the current payable request. With nothing due, total is amount already paid.
 */
export const resolveMilestoneInstallmentTotals = (input: {
  isMilestoneJob: boolean;
  pendingCurrentTotal: number | null;
  fullJobTotal: number;
  amountPaid: number;
}): { totalJobAmount: number; dueBalance: number } => {
  if (!input.isMilestoneJob) {
    return {
      totalJobAmount: roundMoney(input.fullJobTotal),
      dueBalance: roundMoney(Math.max(0, input.fullJobTotal - input.amountPaid)),
    };
  }
  if (input.pendingCurrentTotal != null && input.pendingCurrentTotal > 0) {
    const due = roundMoney(input.pendingCurrentTotal);
    return { totalJobAmount: due, dueBalance: due };
  }
  return {
    totalJobAmount: roundMoney(input.amountPaid),
    dueBalance: 0,
  };
};

/**
 * Customer Payment Summary base:
 * FULL = full quote. MILESTONE = current unpaid PENDING stage (fallback first unpaid).
 * Fully paid milestone quotes return 0 so callers can keep the paid invoice.
 */
export const resolveQuoteSummaryServiceCharge = (
  paymentType: QuotePaymentType | string | null | undefined,
  quotedAmount: Prisma.Decimal | number,
  milestones: Array<{
    amount: Prisma.Decimal | number;
    status: QuoteMilestoneStatus;
    isPaid: boolean;
  }> | null | undefined
): number => {
  const quoteAmt = money(quotedAmount);
  if (!isMilestonePaymentType(paymentType)) return quoteAmt;
  const summary = customerMilestoneSummary(paymentType, milestones);
  if (summary.dueNowAmount > 0) return summary.dueNowAmount;
  // Before any payment, statuses can drift; still bill the first unpaid stage (M1).
  if (summary.amountPaid <= 0) {
    const firstUnpaid = (milestones ?? []).find(
      (m) => !m.isPaid && m.status !== QuoteMilestoneStatus.COMPLETED
    );
    return firstUnpaid ? money(firstUnpaid.amount) : quoteAmt;
  }
  return 0;
};

export const validateMilestonePayload = (input: {
  paymentType?: string | null;
  amount?: number | null;
  milestones?: MilestoneInput[] | null;
  isSiteVisitOnly?: boolean;
}) => {
  const paymentType = isMilestonePaymentType(input.paymentType)
    ? QuotePaymentType.MILESTONE
    : QuotePaymentType.FULL;

  if (paymentType === QuotePaymentType.FULL) {
    return { paymentType, milestones: [] as MilestoneInput[], amount: input.amount ?? null };
  }

  if (input.isSiteVisitOnly) {
    throw new BadRequestError('Milestone payment requires a quote amount and milestone plan.');
  }

  const milestones = input.milestones ?? [];
  if (milestones.length < MILESTONE_MIN || milestones.length > MILESTONE_MAX) {
    throw new BadRequestError(
      `Milestone quotes require between ${MILESTONE_MIN} and ${MILESTONE_MAX} milestones.`
    );
  }

  const normalized: MilestoneInput[] = milestones.map((m, index) => {
    const title = String(m.title ?? '').trim();
    const amount = roundMoney(Number(m.amount));
    if (!title) {
      throw new BadRequestError(`Milestone ${index + 1}: title is required.`);
    }
    if (!(amount > 0)) {
      throw new BadRequestError(`Milestone ${index + 1}: amount must be greater than 0.`);
    }
    return {
      id: m.id,
      title,
      description: m.description?.trim() ? m.description.trim() : null,
      amount,
    };
  });

  const sum = roundMoney(normalized.reduce((s, m) => s + m.amount, 0));
  const amount = input.amount != null ? roundMoney(Number(input.amount)) : sum;
  if (Math.abs(amount - sum) > 0.009) {
    throw new BadRequestError(
      `Quote amount (${amount}) must equal the sum of milestone amounts (${sum}).`
    );
  }

  return { paymentType, milestones: normalized, amount };
};

type Tx = Prisma.TransactionClient;

export const syncQuoteMilestones = async (
  tx: Tx,
  args: {
    quoteId: string;
    jobId: string;
    paymentType: QuotePaymentType;
    milestones: MilestoneInput[];
  }
) => {
  const existing = await tx.quoteMilestone.findMany({
    where: { quoteId: args.quoteId },
    orderBy: { sortOrder: 'asc' },
    include: { paymentRequest: { select: { status: true } } },
  });
  const paid = existing.filter(
    (m) => m.isPaid || m.status === QuoteMilestoneStatus.COMPLETED
  );
  const billedUnpaid = existing.filter((m) =>
    isUnpaidMilestoneBilled({
      isPaid: m.isPaid,
      status: m.status,
      paymentRequestId: m.paymentRequestId,
      paymentRequestStatus: m.paymentRequest?.status ?? null,
    })
  );
  const paidSum = roundMoney(paid.reduce((s, m) => s + money(m.amount), 0));

  if (args.paymentType === QuotePaymentType.FULL) {
    if (paid.length > 0) {
      throw new ConflictError(
        'Cannot switch to Full & Final after a milestone has been paid.',
        { code: 'MILESTONE_PAYMENT_MODE_LOCKED' }
      );
    }
    // Keep draft rows in DB (Dipen: switching modes must not clear configured milestones).
    return existing;
  }

  if (paid.length > 0) {
    const incomingPaidIds = new Set(
      args.milestones.map((m) => m.id).filter(Boolean) as string[]
    );
    for (const p of paid) {
      if (!incomingPaidIds.has(p.id)) {
        throw new BadRequestError('Paid milestones cannot be removed.');
      }
      const incoming = args.milestones.find((m) => m.id === p.id);
      if (
        incoming &&
        (incoming.title !== p.title ||
          roundMoney(incoming.amount) !== money(p.amount) ||
          (incoming.description ?? null) !== (p.description ?? null))
      ) {
        throw new BadRequestError('Paid milestones cannot be edited.');
      }
    }
    const newTotal = roundMoney(args.milestones.reduce((s, m) => s + m.amount, 0));
    if (newTotal + 0.009 < paidSum) {
      throw new BadRequestError(
        `Updated quote total (${newTotal}) cannot be less than paid milestones (${paidSum}).`
      );
    }
  }

  if (billedUnpaid.length > 0) {
    const incomingIds = new Set(
      args.milestones.map((m) => m.id).filter(Boolean) as string[]
    );
    for (const billed of billedUnpaid) {
      if (!incomingIds.has(billed.id)) {
        throw new BadRequestError('Milestones with a payment request cannot be removed.');
      }
      const incoming = args.milestones.find((m) => m.id === billed.id);
      if (
        incoming &&
        (incoming.title !== billed.title ||
          roundMoney(incoming.amount) !== money(billed.amount) ||
          (incoming.description ?? null) !== (billed.description ?? null))
      ) {
        throw new BadRequestError('Milestones with a payment request cannot be edited.');
      }
    }
  }

  const unpaidExisting = existing.filter(
    (m) => !m.isPaid && m.status !== QuoteMilestoneStatus.COMPLETED
  );
  const unpaidIncoming = args.milestones.filter(
    (m) => !paid.some((p) => p.id === m.id)
  );

  const paidSorted = [...paid].sort((a, b) => a.sortOrder - b.sortOrder);
  let sortOrder = 0;
  for (const p of paidSorted) {
    await tx.quoteMilestone.update({
      where: { id: p.id },
      data: { sortOrder: sortOrder++ },
    });
  }

  const existingUnpaidById = new Map(unpaidExisting.map((m) => [m.id, m]));
  const keptUnpaidIds = new Set<string>();

  for (let i = 0; i < unpaidIncoming.length; i++) {
    const m = unpaidIncoming[i];
    const order = sortOrder + i;
    // No paid yet: M1 PENDING, rest LOCKED. After paid: new/updated unpaid stay LOCKED
    // (or keep PENDING if that row was already PENDING).
    let status: QuoteMilestoneStatus = QuoteMilestoneStatus.LOCKED;
    if (paid.length === 0) {
      status = i === 0 ? QuoteMilestoneStatus.PENDING : QuoteMilestoneStatus.LOCKED;
    } else if (m.id && existingUnpaidById.get(m.id)?.status === QuoteMilestoneStatus.PENDING) {
      status = QuoteMilestoneStatus.PENDING;
    }

    if (m.id && existingUnpaidById.has(m.id)) {
      keptUnpaidIds.add(m.id);
      await tx.quoteMilestone.update({
        where: { id: m.id },
        data: {
          title: m.title,
          description: m.description ?? null,
          amount: m.amount,
          sortOrder: order,
          status,
          isPaid: false,
        },
      });
    } else {
      const created = await tx.quoteMilestone.create({
        data: {
          quoteId: args.quoteId,
          jobId: args.jobId,
          title: m.title,
          description: m.description ?? null,
          amount: m.amount,
          sortOrder: order,
          status,
          isPaid: false,
        },
      });
      keptUnpaidIds.add(created.id);
    }
  }

  // Drop unpaid rows removed from the plan (never delete paid).
  const toDelete = unpaidExisting.filter((m) => !keptUnpaidIds.has(m.id)).map((m) => m.id);
  if (toDelete.length > 0) {
    await tx.quoteMilestone.deleteMany({
      where: { quoteId: args.quoteId, id: { in: toDelete } },
    });
  }

  // Re-assert M1 PENDING / rest LOCKED when nothing paid yet.
  if (paid.length === 0) {
    const rows = await tx.quoteMilestone.findMany({
      where: { quoteId: args.quoteId },
      orderBy: { sortOrder: 'asc' },
    });
    for (let i = 0; i < rows.length; i++) {
      await tx.quoteMilestone.update({
        where: { id: rows[i].id },
        data: {
          sortOrder: i,
          status: i === 0 ? QuoteMilestoneStatus.PENDING : QuoteMilestoneStatus.LOCKED,
        },
      });
    }
  }

  return tx.quoteMilestone.findMany({
    where: { quoteId: args.quoteId },
    orderBy: { sortOrder: 'asc' },
  });
};

export const markMilestonePaid = async (
  tx: Tx,
  milestoneId: string,
  opts?: { paymentRequestId?: string | null; paidAt?: Date }
) => {
  const paidAt = opts?.paidAt ?? new Date();
  return tx.quoteMilestone.update({
    where: { id: milestoneId },
    data: {
      status: QuoteMilestoneStatus.COMPLETED,
      isPaid: true,
      paidAt,
      ...(opts?.paymentRequestId
        ? { paymentRequestId: opts.paymentRequestId }
        : {}),
    },
  });
};

/** Mark first unpaid PENDING milestone paid (Accept & Pay / M1). */
export const markFirstPendingMilestonePaidForQuote = async (
  tx: Tx,
  quoteId: string,
  opts?: { paymentRequestId?: string | null; paidAt?: Date }
) => {
  const first = await tx.quoteMilestone.findFirst({
    where: {
      quoteId,
      isPaid: false,
      status: { in: [QuoteMilestoneStatus.PENDING, QuoteMilestoneStatus.LOCKED] },
    },
    orderBy: { sortOrder: 'asc' },
  });
  if (!first) return null;
  // Only the current PENDING (or first if statuses drifted) should be marked.
  const target =
    first.status === QuoteMilestoneStatus.PENDING
      ? first
      : await tx.quoteMilestone.findFirst({
          where: { quoteId, status: QuoteMilestoneStatus.PENDING, isPaid: false },
          orderBy: { sortOrder: 'asc' },
        });
  if (!target) return null;
  return markMilestonePaid(tx, target.id, opts);
};

export const unlockNextLockedMilestone = async (tx: Tx, quoteId: string) => {
  const next = await tx.quoteMilestone.findFirst({
    where: {
      quoteId,
      isPaid: false,
      status: QuoteMilestoneStatus.LOCKED,
    },
    orderBy: { sortOrder: 'asc' },
  });
  if (!next) return null;
  return tx.quoteMilestone.update({
    where: { id: next.id },
    data: { status: QuoteMilestoneStatus.PENDING },
  });
};

export const loadQuoteMilestones = (quoteId: string) =>
  prisma.quoteMilestone.findMany({
    where: { quoteId },
    orderBy: { sortOrder: 'asc' },
  });

export const allMilestonesPaid = async (tx: Tx, quoteId: string) => {
  // Count only unpaid rows — do not OR with status (that double-counted inconsistencies).
  const open = await tx.quoteMilestone.count({
    where: {
      quoteId,
      isPaid: false,
    },
  });
  return open === 0;
};

export const findMilestoneQuoteForJob = async (
  jobId: string,
  traderId?: string
) => {
  return prisma.quote.findFirst({
    where: {
      jobId,
      paymentType: QuotePaymentType.MILESTONE,
      ...(traderId ? { traderId } : {}),
      status: { in: ['ACCEPTED', 'PENDING'] },
    },
    orderBy: { updatedAt: 'desc' },
    include: {
      milestones: { orderBy: { sortOrder: 'asc' } },
    },
  });
};

/** True when a PARTIAL request is tied to a quote milestone. */
export const isMilestoneLinkedPartial = async (
  tx: Tx,
  paymentRequestId: string
) => {
  const linked = await tx.quoteMilestone.findFirst({
    where: { paymentRequestId },
    select: { id: true, quoteId: true },
  });
  return linked;
};
