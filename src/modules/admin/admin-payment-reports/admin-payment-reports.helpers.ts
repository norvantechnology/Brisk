import { PaymentMethod, PaymentStatus, Prisma } from '@prisma/client';
import { convertAmount, getBaseCurrencyCode } from '../../../services/currency.service';
import { dateRangeWhere } from '../../../utils/list-filters';

export const round2 = (n: number) => Math.round(n * 100) / 100;

export const money = (value: Prisma.Decimal | number | null | undefined) =>
  value == null ? 0 : Number(value);

export type PaymentReportFilters = {
  from?: string;
  to?: string;
  status?: PaymentStatus;
  customerId?: string;
  traderId?: string;
  currency?: string;
  method?: PaymentMethod;
  search?: string;
  page?: number | string;
  limit?: number | string;
  sortBy?: string;
  sortOrder?: string;
  groupBy?: 'date' | 'customer' | 'trader' | 'method';
};

export const invoiceOwnerWhere = (filter: {
  traderId?: string;
  customerId?: string;
}): Prisma.InvoiceWhereInput => ({
  OR: [
    {
      booking: {
        ...(filter.traderId ? { traderId: filter.traderId } : {}),
        ...(filter.customerId ? { customerId: filter.customerId } : {}),
      },
    },
    {
      paymentRequest: {
        ...(filter.traderId ? { traderId: filter.traderId } : {}),
        ...(filter.customerId ? { customerId: filter.customerId } : {}),
      },
    },
  ],
});

export const paymentDateWhere = (from?: string, to?: string): Prisma.PaymentWhereInput | undefined => {
  const range = dateRangeWhere(from, to);
  if (!range) return undefined;
  return { OR: [{ paidAt: range }, { paidAt: null, createdAt: range }] };
};

export const paymentReportWhere = (
  filters: PaymentReportFilters,
  extra: Prisma.PaymentWhereInput = {}
): Prisma.PaymentWhereInput => {
  const and: Prisma.PaymentWhereInput[] = [extra];
  if (filters.customerId) and.push({ userId: filters.customerId });
  if (filters.traderId) and.push({ invoice: invoiceOwnerWhere({ traderId: filters.traderId }) });
  if (filters.currency) and.push({ currencyCode: filters.currency.toUpperCase() });
  if (filters.method) and.push({ method: filters.method });
  if (filters.status) and.push({ status: filters.status });
  const dateWhere = paymentDateWhere(filters.from, filters.to);
  if (dateWhere) and.push(dateWhere);
  if (filters.search?.trim()) {
    const search = filters.search.trim();
    and.push({
      OR: [
        { transactionRef: { contains: search, mode: 'insensitive' } },
        { user: { fullName: { contains: search, mode: 'insensitive' } } },
        { user: { email: { contains: search, mode: 'insensitive' } } },
        { invoice: { invoiceNumber: { contains: search, mode: 'insensitive' } } },
      ],
    });
  }
  return { AND: and.filter((item) => Object.keys(item).length > 0) };
};

export const reportCurrency = async (filters: PaymentReportFilters) =>
  (filters.currency || (await getBaseCurrencyCode())).toUpperCase();

export const convertRows = async (
  rows: Array<{ currencyCode: string; amount: number; count?: number }>,
  targetCurrency: string
) => {
  let amount = 0;
  let count = 0;
  const byCurrency = [];
  for (const row of rows) {
    const code = (row.currencyCode || targetCurrency).toUpperCase();
    const converted =
      code === targetCurrency ? row.amount : (await convertAmount(row.amount, code, targetCurrency)).amount;
    amount += converted;
    count += row.count ?? 0;
    byCurrency.push({
      currencyCode: code,
      amount: round2(row.amount),
      convertedAmount: round2(converted),
      count: row.count ?? 0,
    });
  }
  return { amount: round2(amount), count, byCurrency };
};

export const dateKey = (value: Date) => value.toISOString().slice(0, 10);
