import { z } from 'zod';
import { PaymentMethod, PaymentStatus } from '@prisma/client';
import { sortByParam, sortOrderParam } from '../../../utils/list-sort';
import { isoDateParam } from '../../../utils/list-filters';

const reportFilterQuery = {
  from: isoDateParam,
  to: isoDateParam,
  status: z.nativeEnum(PaymentStatus).optional(),
  customerId: z.string().uuid('Invalid customer ID format.').optional(),
  traderId: z.string().uuid('Invalid trader ID format.').optional(),
  currency: z.string().trim().length(3).transform((value) => value.toUpperCase()).optional(),
  method: z.string().trim().toUpperCase().pipe(z.nativeEnum(PaymentMethod)).optional(),
};

export const paymentReportFilterSchema = z.object({
  query: z.object(reportFilterQuery),
});

export const TRANSACTION_SORT_FIELDS = [
  'date',
  'transactionRef',
  'customerName',
  'traderName',
  'amount',
  'status',
  'method',
  'createdAt',
] as const;

export const paymentReportTransactionsSchema = z.object({
  query: z.object({
    ...reportFilterQuery,
    page: z.coerce.number().int().min(1).optional().default(1),
    limit: z.coerce.number().int().min(1).max(100).optional().default(20),
    search: z.string().optional(),
    sortBy: sortByParam(TRANSACTION_SORT_FIELDS),
    sortOrder: sortOrderParam,
  }),
});

export const paymentReportBreakdownSchema = z.object({
  query: z.object({
    ...reportFilterQuery,
    groupBy: z.enum(['date', 'customer', 'trader', 'method']).optional().default('date'),
  }),
});

export const paymentReportIdSchema = z.object({
  params: z.object({ id: z.string().uuid('Invalid payment ID format.') }),
});
