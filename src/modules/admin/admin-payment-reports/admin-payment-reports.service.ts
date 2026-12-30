import {
  InvoiceStatus,
  PaymentStatus,
  PayoutStatus,
  Prisma,
  RefundStatus,
} from '@prisma/client';
import { prisma } from '../../../config/database';
import { serializeHistoricalMoney } from '../../../services/currency.service';
import { NotFoundError } from '../../../utils/errors';
import { dateRangeWhere } from '../../../utils/list-filters';
import { buildListOrderBy, type SortDir } from '../../../utils/list-sort';
import { buildJobPayoutBalance, jobPayoutSelect } from '../../jobs/job-payout-balance';
import {
  convertRows,
  dateKey,
  invoiceOwnerWhere,
  money,
  paymentReportWhere,
  reportCurrency,
  round2,
  type PaymentReportFilters,
} from './admin-payment-reports.helpers';

const invoiceRelationsInclude = {
  booking: {
    include: {
      job: { include: { category: true } },
      customer: true,
      trader: { include: { user: true } },
    },
  },
  paymentRequest: {
    include: {
      job: {
        include: {
          category: true,
          customer: true,
          booking: { select: { bookingRef: true } },
        },
      },
      trader: { include: { user: true } },
    },
  },
} satisfies Prisma.InvoiceInclude;

type InvoiceWithRelations = Prisma.InvoiceGetPayload<{ include: typeof invoiceRelationsInclude }>;

const resolveInvoiceRelations = (invoice: InvoiceWithRelations | null | undefined) => {
  const booking = invoice?.booking ?? null;
  const request = invoice?.paymentRequest ?? null;
  return {
    job: booking?.job ?? request?.job ?? null,
    customer: booking?.customer ?? request?.job.customer ?? null,
    trader: booking?.trader ?? request?.trader ?? null,
    bookingRef: booking?.bookingRef ?? request?.job.booking?.bookingRef ?? null,
  };
};

const groupAmount = async (
  rows: Array<{ currencyCode: string; _sum: { amount?: Prisma.Decimal | null; refundAmount?: Prisma.Decimal | null; totalAmount?: Prisma.Decimal | null; platformFee?: Prisma.Decimal | null; platformFeeVat?: Prisma.Decimal | null }; _count: { _all: number } }>,
  targetCurrency: string,
  amountKey: 'amount' | 'refundAmount' | 'totalAmount' | 'platformFee' | 'platformFeeVat' = 'amount'
) =>
  convertRows(
    rows.map((row) => ({
      currencyCode: row.currencyCode,
      amount: money(row._sum[amountKey]),
      count: row._count._all,
    })),
    targetCurrency
  );

const invoiceWhere = (filters: PaymentReportFilters, status?: InvoiceStatus): Prisma.InvoiceWhereInput => {
  const and: Prisma.InvoiceWhereInput[] = [];
  if (status) and.push({ status });
  if (filters.currency) and.push({ currencyCode: filters.currency.toUpperCase() });
  if (filters.customerId || filters.traderId) {
    and.push(invoiceOwnerWhere({ customerId: filters.customerId, traderId: filters.traderId }));
  }
  const createdAt = dateRangeWhere(filters.from, filters.to);
  if (createdAt) and.push({ createdAt });
  if (filters.method) {
    and.push({ payments: { some: { method: filters.method } } });
  }
  return and.length ? { AND: and } : {};
};

const refundWhere = (filters: PaymentReportFilters): Prisma.RefundWhereInput => {
  const and: Prisma.RefundWhereInput[] = [{ status: RefundStatus.COMPLETED }];
  if (filters.customerId) and.push({ userId: filters.customerId });
  if (filters.currency) and.push({ currencyCode: filters.currency.toUpperCase() });
  if (filters.traderId) and.push({ payment: { invoice: invoiceOwnerWhere({ traderId: filters.traderId }) } });
  const range = dateRangeWhere(filters.from, filters.to);
  if (range) and.push({ OR: [{ processedAt: range }, { processedAt: null, createdAt: range }] });
  return { AND: and };
};

const payoutWhere = (filters: PaymentReportFilters, statuses: PayoutStatus[]): Prisma.PayoutWhereInput => {
  const and: Prisma.PayoutWhereInput[] = [{ status: { in: statuses } }];
  if (filters.traderId) and.push({ traderId: filters.traderId });
  if (filters.currency) and.push({ currencyCode: filters.currency.toUpperCase() });
  if (filters.customerId) and.push({ job: { customerId: filters.customerId } });
  const range = dateRangeWhere(filters.from, filters.to);
  if (range) {
    and.push({
      OR: [{ processedAt: range }, { processedAt: null, createdAt: range }],
    });
  }
  return { AND: and };
};

const remainingPayoutTotal = async (filters: PaymentReportFilters, targetCurrency: string) => {
  const jobs = await prisma.job.findMany({
    where: {
      ...(filters.customerId ? { customerId: filters.customerId } : {}),
      ...(filters.traderId
        ? { OR: [{ traderId: filters.traderId }, { booking: { traderId: filters.traderId } }] }
        : {}),
    },
    select: jobPayoutSelect,
  });

  const rows = jobs
    .map(buildJobPayoutBalance)
    .filter((balance) => balance.remainingBalance > 0)
    .filter((balance) => !filters.currency || balance.currencyCode.toUpperCase() === filters.currency.toUpperCase());

  const converted = await convertRows(
    Object.values(
      rows.reduce<Record<string, { currencyCode: string; amount: number; count: number }>>((acc, row) => {
        const code = row.currencyCode.toUpperCase();
        acc[code] = acc[code] || { currencyCode: code, amount: 0, count: 0 };
        acc[code].amount = round2(acc[code].amount + row.remainingBalance);
        acc[code].count += 1;
        return acc;
      }, {})
    ),
    targetCurrency
  );

  return { ...converted, jobsCount: rows.length };
};

export const getPaymentReportSummary = async (filters: PaymentReportFilters) => {
  const currencyCode = await reportCurrency(filters);
  const paymentBase = { ...filters, status: undefined };

  const [completed, pending, failed, refunds, outstanding, paidInvoices, payoutPaid, payoutPending, payoutRemaining] =
    await Promise.all([
      prisma.payment.groupBy({
        by: ['currencyCode'],
        where: paymentReportWhere(paymentBase, { status: PaymentStatus.COMPLETED }),
        _sum: { amount: true },
        _count: { _all: true },
      }),
      prisma.payment.groupBy({
        by: ['currencyCode'],
        where: paymentReportWhere(paymentBase, { status: PaymentStatus.PENDING }),
        _sum: { amount: true },
        _count: { _all: true },
      }),
      prisma.payment.groupBy({
        by: ['currencyCode'],
        where: paymentReportWhere(paymentBase, { status: PaymentStatus.FAILED }),
        _sum: { amount: true },
        _count: { _all: true },
      }),
      prisma.refund.groupBy({
        by: ['currencyCode'],
        where: refundWhere(filters),
        _sum: { refundAmount: true },
        _count: { _all: true },
      }),
      prisma.invoice.groupBy({
        by: ['currencyCode'],
        where: invoiceWhere(filters, InvoiceStatus.UNPAID),
        _sum: { totalAmount: true },
        _count: { _all: true },
      }),
      prisma.invoice.findMany({
        where: invoiceWhere(filters, InvoiceStatus.PAID),
        select: { currencyCode: true, platformFee: true, platformFeeVat: true },
      }),
      prisma.payout.groupBy({
        by: ['currencyCode'],
        where: payoutWhere(filters, [PayoutStatus.COMPLETED]),
        _sum: { amount: true },
        _count: { _all: true },
      }),
      prisma.payout.groupBy({
        by: ['currencyCode'],
        where: payoutWhere(filters, [PayoutStatus.PENDING, PayoutStatus.PROCESSING]),
        _sum: { amount: true },
        _count: { _all: true },
      }),
      remainingPayoutTotal(filters, currencyCode),
    ]);

  const platformRows = Object.values(
    paidInvoices.reduce<Record<string, { currencyCode: string; amount: number; count: number }>>((acc, invoice) => {
      const code = invoice.currencyCode.toUpperCase();
      acc[code] = acc[code] || { currencyCode: code, amount: 0, count: 0 };
      acc[code].amount = round2(acc[code].amount + money(invoice.platformFee) + money(invoice.platformFeeVat));
      acc[code].count += 1;
      return acc;
    }, {})
  );

  const [
    totalPaymentsReceived,
    pendingPayments,
    failedPayments,
    totalRefundedAmount,
    remainingOutstandingPayments,
    totalPlatformRevenue,
    traderPayoutsPaid,
    traderPayoutsPending,
  ] = await Promise.all([
    groupAmount(completed, currencyCode, 'amount'),
    groupAmount(pending, currencyCode, 'amount'),
    groupAmount(failed, currencyCode, 'amount'),
    groupAmount(refunds, currencyCode, 'refundAmount'),
    groupAmount(outstanding, currencyCode, 'totalAmount'),
    convertRows(platformRows, currencyCode),
    groupAmount(payoutPaid, currencyCode, 'amount'),
    groupAmount(payoutPending, currencyCode, 'amount'),
  ]);

  return {
    currencyCode,
    filters: {
      from: filters.from ?? null,
      to: filters.to ?? null,
      status: filters.status ?? null,
      customerId: filters.customerId ?? null,
      traderId: filters.traderId ?? null,
      currency: filters.currency ?? null,
      method: filters.method ?? null,
    },
    calculation: {
      totalPaymentsReceived: 'Sum of COMPLETED customer payments.',
      pendingPayments: 'Sum of PENDING customer payments.',
      failedPayments: 'Sum of FAILED customer payments.',
      totalRefundedAmount: 'Sum of COMPLETED refunds returned to customers.',
      remainingOutstandingPayments: 'Sum of UNPAID invoice totals still owed by customers.',
      totalPlatformRevenue: 'Platform fee + platform fee VAT on PAID invoices. This is BRISK commission, not gross payments.',
      traderPayoutsPaid: 'Sum of COMPLETED trader payouts.',
      traderPayoutsPending: 'Sum of PENDING and PROCESSING trader payouts.',
      traderPayoutsRemaining: 'Remaining trader payout balance on jobs after completed payouts. This is a current balance.',
      dashboardTotalRevenue:
        'GET /admin/dashboard/stats totalRevenue is the same completed customer payments total, converted to the base currency. Refunds are not subtracted.',
    },
    totalPaymentsReceived,
    pendingPayments,
    failedPayments,
    totalRefundedAmount,
    remainingOutstandingPayments,
    totalPlatformRevenue,
    traderPayouts: {
      paid: traderPayoutsPaid,
      pending: traderPayoutsPending,
      remaining: payoutRemaining,
    },
  };
};

const TRANSACTION_SORT_MAP: Record<string, (dir: SortDir) => Prisma.PaymentOrderByWithRelationInput | Prisma.PaymentOrderByWithRelationInput[]> = {
  date: (dir) => [{ paidAt: dir }, { createdAt: dir }],
  transactionRef: (dir) => ({ transactionRef: dir }),
  customerName: (dir) => ({ user: { fullName: dir } }),
  traderName: (dir) => ({ invoice: { booking: { trader: { user: { fullName: dir } } } } }),
  amount: (dir) => ({ amount: dir }),
  status: (dir) => ({ status: dir }),
  method: (dir) => ({ method: dir }),
  createdAt: (dir) => ({ createdAt: dir }),
};

const serializeTransaction = async (
  payment: Prisma.PaymentGetPayload<{
    include: { user: { select: { id: true; customerCode: true; fullName: true; email: true } }; invoice: { include: typeof invoiceRelationsInclude } };
  }>
) => {
  const { job, trader, bookingRef } = resolveInvoiceRelations(payment.invoice);
  return {
    id: payment.id,
    transactionRef: payment.transactionRef || `TXN-${payment.id.substring(0, 8).toUpperCase()}`,
    date: payment.paidAt || payment.createdAt,
    currencyCode: payment.currencyCode,
    customer: {
      id: payment.user.id,
      customerCode: payment.user.customerCode,
      fullName: payment.user.fullName,
      email: payment.user.email,
    },
    trader: trader
      ? {
          id: trader.id,
          traderCode: trader.traderCode,
          fullName: trader.user?.fullName ?? trader.businessName ?? null,
        }
      : null,
    job: job ? { id: job.id, jobRef: job.jobRef, title: job.title, categoryName: job.category?.name ?? null } : null,
    bookingRef,
    invoice: payment.invoice
      ? {
          id: payment.invoice.id,
          invoiceNumber: payment.invoice.invoiceNumber,
          totalAmount: money(payment.invoice.totalAmount),
          platformFee: money(payment.invoice.platformFee),
          platformFeeVat: money(payment.invoice.platformFeeVat),
          status: payment.invoice.status,
        }
      : null,
    amount: money(payment.amount),
    amountMoney: await serializeHistoricalMoney(payment.amount, payment.currencyCode),
    platformFee: money(payment.feeAmount),
    method: payment.method,
    cardBrand: payment.cardBrand,
    cardLast4: payment.cardLast4,
    status: payment.status,
    paidAt: payment.paidAt,
    createdAt: payment.createdAt,
  };
};

export const listPaymentReportTransactions = async (filters: PaymentReportFilters) => {
  const page = Math.max(1, Number(filters.page) || 1);
  const limit = Math.max(1, Math.min(100, Number(filters.limit) || 20));
  const where = paymentReportWhere(filters);
  const orderBy = buildListOrderBy<Prisma.PaymentOrderByWithRelationInput>(
    filters.sortBy,
    filters.sortOrder,
    TRANSACTION_SORT_MAP,
    { sortBy: 'date', sortOrder: 'desc' },
    { id: 'asc' }
  );

  const [total, payments] = await Promise.all([
    prisma.payment.count({ where }),
    prisma.payment.findMany({
      where,
      skip: (page - 1) * limit,
      take: limit,
      orderBy,
      include: {
        user: { select: { id: true, customerCode: true, fullName: true, email: true } },
        invoice: { include: invoiceRelationsInclude },
      },
    }),
  ]);

  return {
    meta: { total, page, limit, totalPages: Math.ceil(total / limit) || 1 },
    transactions: await Promise.all(payments.map(serializeTransaction)),
  };
};

export const getPaymentReportTransaction = async (id: string) => {
  const payment = await prisma.payment.findUnique({
    where: { id },
    include: {
      user: { select: { id: true, customerCode: true, fullName: true, email: true } },
      invoice: { include: invoiceRelationsInclude },
      refunds: {
        select: {
          id: true,
          refundRef: true,
          refundAmount: true,
          status: true,
          reason: true,
          processedAt: true,
        },
      },
    },
  });
  if (!payment) throw new NotFoundError('Payment transaction not found.');
  return {
    ...(await serializeTransaction(payment)),
    refunds: payment.refunds.map((refund) => ({
      ...refund,
      refundAmount: money(refund.refundAmount),
    })),
  };
};

export const getPaymentReportDaily = async (filters: PaymentReportFilters) => {
  const currencyCode = await reportCurrency(filters);
  const payments = await prisma.payment.findMany({
    where: paymentReportWhere({ ...filters, status: undefined }),
    select: {
      amount: true,
      currencyCode: true,
      status: true,
      paidAt: true,
      createdAt: true,
    },
  });

  const days = new Map<
    string,
    {
      date: string;
      completedAmount: number;
      pendingAmount: number;
      failedAmount: number;
      completedCount: number;
      pendingCount: number;
      failedCount: number;
    }
  >();

  for (const payment of payments) {
    const key = dateKey(payment.paidAt || payment.createdAt);
    const row = days.get(key) || {
      date: key,
      completedAmount: 0,
      pendingAmount: 0,
      failedAmount: 0,
      completedCount: 0,
      pendingCount: 0,
      failedCount: 0,
    };
    const converted =
      payment.currencyCode.toUpperCase() === currencyCode
        ? money(payment.amount)
        : (await convertRows([{ currencyCode: payment.currencyCode, amount: money(payment.amount) }], currencyCode)).amount;
    if (payment.status === PaymentStatus.COMPLETED) {
      row.completedAmount = round2(row.completedAmount + converted);
      row.completedCount += 1;
    } else if (payment.status === PaymentStatus.PENDING) {
      row.pendingAmount = round2(row.pendingAmount + converted);
      row.pendingCount += 1;
    } else {
      row.failedAmount = round2(row.failedAmount + converted);
      row.failedCount += 1;
    }
    days.set(key, row);
  }

  return {
    currencyCode,
    days: [...days.values()].sort((a, b) => a.date.localeCompare(b.date)),
  };
};

export const getPaymentReportBreakdown = async (filters: PaymentReportFilters) => {
  const currencyCode = await reportCurrency(filters);
  const groupBy = filters.groupBy || 'date';
  const payments = await prisma.payment.findMany({
    where: paymentReportWhere(filters),
    include: {
      user: { select: { id: true, fullName: true, customerCode: true } },
      invoice: { include: invoiceRelationsInclude },
    },
  });

  const groups = new Map<
    string,
    { key: string; label: string; amount: number; count: number; completedAmount: number; pendingAmount: number; failedAmount: number }
  >();

  for (const payment of payments) {
    const { trader } = resolveInvoiceRelations(payment.invoice);
    let key = 'unknown';
    let label = 'Unknown';
    if (groupBy === 'date') {
      key = dateKey(payment.paidAt || payment.createdAt);
      label = key;
    } else if (groupBy === 'customer') {
      key = payment.user.id;
      label = payment.user.fullName;
    } else if (groupBy === 'trader') {
      key = trader?.id || 'unassigned';
      label = trader?.user?.fullName || trader?.businessName || 'Unassigned';
    } else {
      key = payment.method;
      label = payment.method;
    }

    const converted =
      payment.currencyCode.toUpperCase() === currencyCode
        ? money(payment.amount)
        : (await convertRows([{ currencyCode: payment.currencyCode, amount: money(payment.amount) }], currencyCode)).amount;

    const row = groups.get(key) || {
      key,
      label,
      amount: 0,
      count: 0,
      completedAmount: 0,
      pendingAmount: 0,
      failedAmount: 0,
    };
    row.amount = round2(row.amount + converted);
    row.count += 1;
    if (payment.status === PaymentStatus.COMPLETED) row.completedAmount = round2(row.completedAmount + converted);
    if (payment.status === PaymentStatus.PENDING) row.pendingAmount = round2(row.pendingAmount + converted);
    if (payment.status === PaymentStatus.FAILED) row.failedAmount = round2(row.failedAmount + converted);
    groups.set(key, row);
  }

  return {
    currencyCode,
    groupBy,
    rows: [...groups.values()].sort((a, b) => b.amount - a.amount || a.label.localeCompare(b.label)),
  };
};
