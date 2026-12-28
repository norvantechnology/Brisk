import { ActorType, JobStatus, PaymentStatus, Prisma, UserRole, UserStatus, VerificationStatus } from '@prisma/client';
import { prisma } from '../../../config/database';
import { convertAmount, getBaseCurrencyCode, getCurrencyMeta } from '../../../services/currency.service';
import { getAdminJobsStats } from '../admin-jobs/admin-jobs.service';
import type { AdminJobFilters } from '../admin-jobs/admin-jobs.validation';

const round2 = (n: number) => Math.round(n * 100) / 100;

const monthStart = (now: Date, offset = 0) =>
  new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + offset, 1));

const monthKey = (d: Date) => d.toISOString().slice(0, 7);

/** Percentage change from `previous` to `current`. Growth from 0 is reported as 100. */
const changePercent = (current: number, previous: number) => {
  if (previous === 0) return current > 0 ? 100 : 0;
  return round2(((current - previous) / previous) * 100);
};

const trendOf = (change: number) => (change > 0 ? 'up' : change < 0 ? 'down' : 'flat');

const kpi = (key: string, label: string, value: number, currentMonth: number, previousMonth: number) => {
  const change = changePercent(currentMonth, previousMonth);
  return { key, label, value, currentMonth, previousMonth, changePercent: change, trend: trendOf(change) };
};

/** Converts amounts in any currency into the platform base currency. */
const baseConverter = async () => {
  const base = (await getBaseCurrencyCode()).toUpperCase();
  const rates = new Map<string, number>([[base, 1]]);
  const toBase = async (amount: number, currency: string) => {
    const code = (currency || base).toUpperCase();
    let rate = rates.get(code);
    if (rate === undefined) {
      rate = await convertAmount(1, code, base)
        .then((r) => r.rate)
        .catch(() => 1);
      rates.set(code, rate);
    }
    return amount * rate;
  };
  const meta = await getCurrencyMeta(base);
  return { currencyCode: base, currencySymbol: meta.symbol, toBase };
};

type Converter = Awaited<ReturnType<typeof baseConverter>>;

const paidAtRange = (gte: Date, lt?: Date): Prisma.PaymentWhereInput => {
  const range = { gte, ...(lt ? { lt } : {}) };
  return { OR: [{ paidAt: range }, { paidAt: null, createdAt: range }] };
};

const paymentTotals = async (converter: Converter, where: Prisma.PaymentWhereInput = {}) => {
  const rows = await prisma.payment.groupBy({
    by: ['currencyCode'],
    where: { status: PaymentStatus.COMPLETED, ...where },
    _sum: { amount: true },
    _count: { _all: true },
  });
  let revenue = 0;
  let count = 0;
  for (const row of rows) {
    revenue += await converter.toBase(Number(row._sum.amount ?? 0), row.currencyCode);
    count += row._count._all;
  }
  return {
    revenue: round2(revenue),
    count,
    byCurrency: rows.map((r) => ({
      currencyCode: r.currencyCode,
      amount: round2(Number(r._sum.amount ?? 0)),
      transactions: r._count._all,
    })),
  };
};

const ACTIVE_JOB_STATUSES: JobStatus[] = [JobStatus.ACCEPTED, JobStatus.SCHEDULED, JobStatus.IN_PROGRESS];

export const getDashboardStats = async () => {
  const now = new Date();
  const thisMonth = monthStart(now);
  const lastMonth = monthStart(now, -1);
  const current = { gte: thisMonth };
  const previous = { gte: lastMonth, lt: thisMonth };

  const converter = await baseConverter();

  const usersWhere: Prisma.UserWhereInput = {};
  const customersWhere: Prisma.UserWhereInput = { role: UserRole.CUSTOMER, status: UserStatus.ACTIVE };
  const verifiedWhere: Prisma.TraderWhereInput = {
    verificationStatus: VerificationStatus.VERIFIED,
    status: { not: 'deleted' },
  };
  // Same rule as GET /admin/traders/stats pendingVerification.
  const pendingWhere: Prisma.TraderWhereInput = { verificationStatus: VerificationStatus.PENDING };
  const activeJobsWhere: Prisma.JobWhereInput = { status: { in: ACTIVE_JOB_STATUSES } };

  const userCounts = (where: Prisma.UserWhereInput) =>
    Promise.all([
      prisma.user.count({ where }),
      prisma.user.count({ where: { ...where, createdAt: current } }),
      prisma.user.count({ where: { ...where, createdAt: previous } }),
    ]);
  const traderCounts = (where: Prisma.TraderWhereInput) =>
    Promise.all([
      prisma.trader.count({ where }),
      prisma.trader.count({ where: { ...where, createdAt: current } }),
      prisma.trader.count({ where: { ...where, createdAt: previous } }),
    ]);

  const [
    users,
    customers,
    verified,
    pending,
    jobs,
    jobsCurrent,
    jobsPrevious,
    activeCurrent,
    activePrevious,
    paymentsAll,
    paymentsCurrent,
    paymentsPrevious,
  ] = await Promise.all([
    userCounts(usersWhere),
    userCounts(customersWhere),
    traderCounts(verifiedWhere),
    traderCounts(pendingWhere),
    getAdminJobsStats({} as AdminJobFilters),
    prisma.job.count({ where: { createdAt: current } }),
    prisma.job.count({ where: { createdAt: previous } }),
    prisma.job.count({ where: { ...activeJobsWhere, createdAt: current } }),
    prisma.job.count({ where: { ...activeJobsWhere, createdAt: previous } }),
    paymentTotals(converter),
    paymentTotals(converter, paidAtRange(thisMonth)),
    paymentTotals(converter, paidAtRange(lastMonth, thisMonth)),
  ]);

  const growth = changePercent(paymentsCurrent.revenue, paymentsPrevious.revenue);

  const cards = [
    kpi('totalSystemUsers', 'Total System Users', ...users),
    kpi('verifiedTraders', 'Verified Traders', ...verified),
    kpi('activeCustomers', 'Active Customers', ...customers),
    kpi('totalJobs', 'Total Jobs', jobs.totalJobs, jobsCurrent, jobsPrevious),
    kpi('activeServiceJobs', 'Active Service Jobs', jobs.activeJobs, activeCurrent, activePrevious),
    kpi('pendingVerification', 'Pending Verification', ...pending),
    kpi('totalRevenue', 'Total Revenue', paymentsAll.revenue, paymentsCurrent.revenue, paymentsPrevious.revenue),
    kpi('monthlyGrowth', 'Monthly Growth', growth, paymentsCurrent.revenue, paymentsPrevious.revenue),
    kpi('totalTransactions', 'Total Transactions', paymentsAll.count, paymentsCurrent.count, paymentsPrevious.count),
  ];

  return {
    currencyCode: converter.currencyCode,
    currencySymbol: converter.currencySymbol,
    period: {
      currentMonthFrom: thisMonth.toISOString(),
      previousMonthFrom: lastMonth.toISOString(),
      to: now.toISOString(),
    },
    cards,
    jobs,
    revenueByCurrency: paymentsAll.byCurrency,
  };
};

export const getDashboardActivityTrend = async (months: number) => {
  const now = new Date();
  const from = monthStart(now, -(months - 1));
  const converter = await baseConverter();

  const [paymentRows, jobRows] = await Promise.all([
    prisma.$queryRaw<Array<{ month: string; currency: string; amount: number; count: number }>>`
      SELECT to_char(COALESCE(paid_at, created_at), 'YYYY-MM') AS month,
             currency_code AS currency,
             SUM(amount)::float8 AS amount,
             COUNT(*)::int AS count
      FROM payments
      WHERE status = 'COMPLETED' AND COALESCE(paid_at, created_at) >= ${from}
      GROUP BY 1, 2`,
    prisma.$queryRaw<Array<{ month: string; count: number }>>`
      SELECT to_char(COALESCE(published_at, created_at), 'YYYY-MM') AS month,
             COUNT(*)::int AS count
      FROM jobs
      WHERE status <> 'DRAFT' AND COALESCE(published_at, created_at) >= ${from}
      GROUP BY 1`,
  ]);

  const series = Array.from({ length: months }, (_, i) => {
    const start = monthStart(now, i - (months - 1));
    return {
      month: monthKey(start),
      label: start.toLocaleString('en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' }),
      transactionAmount: 0,
      transactionCount: 0,
      jobPostings: 0,
    };
  });
  const byMonth = new Map(series.map((s) => [s.month, s]));

  for (const row of paymentRows) {
    const bucket = byMonth.get(row.month);
    if (!bucket) continue;
    bucket.transactionAmount = round2(
      bucket.transactionAmount + (await converter.toBase(Number(row.amount), row.currency))
    );
    bucket.transactionCount += Number(row.count);
  }
  for (const row of jobRows) {
    const bucket = byMonth.get(row.month);
    if (bucket) bucket.jobPostings = Number(row.count);
  }

  const latest = series[series.length - 1];
  const prior = series[series.length - 2];
  const growth = changePercent(latest.transactionAmount, prior.transactionAmount);

  return {
    months,
    currencyCode: converter.currencyCode,
    currencySymbol: converter.currencySymbol,
    growthPercent: growth,
    trend: trendOf(growth),
    series,
  };
};

const NOISY_AUDIT_EVENTS = [
  'ADMIN_LOGIN',
  'CUSTOMER_ADDRESS_VIEWED',
  'CUSTOMER_ADDRESS_REVEALED',
  'CUSTOMER_PROPERTY_VIEWED',
  'CUSTOMER_PROPERTY_REVEALED',
  // Already shown as "New Trader Registered".
  'TRADER_CREATED',
];

const EVENT_TITLES: Record<string, string> = {
  TRADER_JOB_PAYOUT_RECORDED: 'Payout Processed',
  TRADER_JOB_PAYOUT_APPROVED: 'Payout Processed',
  TRADER_JOB_PAYOUT_REQUESTED: 'Payout Requested',
  TRADER_JOB_PAYOUT_REJECTED: 'Payout Rejected',
};

const titleFromEvent = (eventType: string) =>
  EVENT_TITLES[eventType] ??
  eventType
    .toLowerCase()
    .split('_')
    .filter(Boolean)
    .map((w) => w[0].toUpperCase() + w.slice(1))
    .join(' ');

/** Recent platform activity: audit log entries plus trader sign-ups and job postings. */
export const getDashboardAuditLogs = async (limit: number) => {
  const [logs, traders, jobs] = await Promise.all([
    prisma.auditLog.findMany({
      where: { eventType: { notIn: NOISY_AUDIT_EVENTS } },
      orderBy: { createdAt: 'desc' },
      take: limit,
    }),
    prisma.trader.findMany({
      where: { status: { not: 'deleted' } },
      orderBy: { createdAt: 'desc' },
      take: limit,
      select: {
        id: true,
        businessName: true,
        createdAt: true,
        user: { select: { id: true, fullName: true } },
      },
    }),
    prisma.job.findMany({
      where: { status: { not: JobStatus.DRAFT } },
      orderBy: { createdAt: 'desc' },
      take: limit,
      select: {
        id: true,
        jobRef: true,
        title: true,
        createdAt: true,
        customer: { select: { id: true, fullName: true } },
      },
    }),
  ]);

  const items = [
    ...logs.map((log) => ({
      id: log.id,
      eventType: log.eventType,
      title: titleFromEvent(log.eventType),
      description: log.description,
      actorType: log.actorType,
      actorId: log.actorId,
      actorLabel: log.actorLabel,
      subjectType: log.subjectType,
      subjectId: log.subjectId,
      createdAt: log.createdAt,
    })),
    ...traders.map((t) => ({
      id: `trader-${t.id}`,
      eventType: 'TRADER_REGISTERED',
      title: 'New Trader Registered',
      description: `${t.businessName || t.user.fullName} joined BRISK as a trader.`,
      actorType: ActorType.TRADER,
      actorId: t.user.id,
      actorLabel: t.user.fullName,
      subjectType: 'Trader',
      subjectId: t.id,
      createdAt: t.createdAt,
    })),
    ...jobs.map((j) => ({
      id: `job-${j.id}`,
      eventType: 'JOB_POSTED',
      title: 'Job Posting Published',
      description: `${j.customer.fullName} posted "${j.title}"${j.jobRef ? ` (${j.jobRef})` : ''}.`,
      actorType: ActorType.CUSTOMER,
      actorId: j.customer.id,
      actorLabel: j.customer.fullName,
      subjectType: 'Job',
      subjectId: j.id,
      createdAt: j.createdAt,
    })),
  ];

  return items.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime()).slice(0, limit);
};
