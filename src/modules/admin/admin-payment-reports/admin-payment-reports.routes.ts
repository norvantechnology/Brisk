import { Router } from 'express';
import { adminAuthMiddleware, adminPermissionMiddleware } from '../../../middlewares/admin-auth.middleware';
import { validate } from '../../../middlewares/validate.middleware';
import * as controller from './admin-payment-reports.controller';
import {
  paymentReportBreakdownSchema,
  paymentReportFilterSchema,
  paymentReportIdSchema,
  paymentReportTransactionsSchema,
} from './admin-payment-reports.validation';

const router = Router();
router.use(adminAuthMiddleware);

/**
 * @swagger
 * tags:
 *   - name: 'Admin / Payment Reports'
 *     description: Admin payment summary, transaction reports, date-wise reports and breakdowns.
 */

/**
 * @swagger
 * /admin/payments/reports/summary:
 *   get:
 *     summary: Payment reports summary KPIs
 *     tags: ['Admin / Payment Reports']
 *     security: [{ bearerAuth: [] }]
 *     description: |
 *       Requires `PAYMENTS_VIEW`.
 *       Filters: `from`, `to`, `status`, `customerId`, `traderId`, `currency`, `method`.
 *       If `currency` is omitted, amounts are converted to the platform base currency.
 *       Calculation:
 *       - totalPaymentsReceived = COMPLETED payments
 *       - pendingPayments = PENDING payments
 *       - failedPayments = FAILED payments
 *       - totalRefundedAmount = COMPLETED refunds
 *       - remainingOutstandingPayments = UNPAID invoices
 *       - totalPlatformRevenue = platform fee + platform fee VAT on PAID invoices
 *       - traderPayouts.paid / pending / remaining
 *       Dashboard `totalRevenue` uses the same COMPLETED payments total.
 *     parameters:
 *       - { in: query, name: from, schema: { type: string, example: '2026-12-01' } }
 *       - { in: query, name: to, schema: { type: string, example: '2026-12-31' } }
 *       - { in: query, name: status, schema: { type: string, enum: [PENDING, COMPLETED, FAILED] } }
 *       - { in: query, name: customerId, schema: { type: string, format: uuid } }
 *       - { in: query, name: traderId, schema: { type: string, format: uuid } }
 *       - { in: query, name: currency, schema: { type: string, example: EUR } }
 *       - { in: query, name: method, schema: { type: string, enum: [CARD, APPLE_PAY, GOOGLE_PAY, KLARNA] } }
 *     responses:
 *       200:
 *         description: Payment report summary.
 *         content:
 *           application/json:
 *             example:
 *               success: true
 *               message: Payment report summary retrieved successfully.
 *               data:
 *                 currencyCode: EUR
 *                 totalPaymentsReceived: { amount: 40761.18, count: 222 }
 *                 pendingPayments: { amount: 120, count: 2 }
 *                 failedPayments: { amount: 50, count: 1 }
 *                 totalRefundedAmount: { amount: 80, count: 1 }
 *                 remainingOutstandingPayments: { amount: 300, count: 4 }
 *                 totalPlatformRevenue: { amount: 2100, count: 180 }
 *                 traderPayouts:
 *                   paid: { amount: 15000, count: 40 }
 *                   pending: { amount: 800, count: 3 }
 *                   remaining: { amount: 2400, jobsCount: 12 }
 * /admin/reports/payments:
 *   get:
 *     summary: Alias of payment reports summary
 *     tags: ['Admin / Payment Reports']
 *     security: [{ bearerAuth: [] }]
 *     responses:
 *       200: { description: Same payload as GET /admin/payments/reports/summary. }
 */
router.get(
  '/payments/reports/summary',
  adminPermissionMiddleware('PAYMENTS_VIEW'),
  validate(paymentReportFilterSchema),
  controller.getSummary
);
router.get(
  '/reports/payments',
  adminPermissionMiddleware('PAYMENTS_VIEW'),
  validate(paymentReportFilterSchema),
  controller.getSummary
);

/**
 * @swagger
 * /admin/payments/reports/transactions:
 *   get:
 *     summary: Detailed payment transaction report
 *     tags: ['Admin / Payment Reports']
 *     security: [{ bearerAuth: [] }]
 *     description: Requires `PAYMENTS_VIEW`. Paginated transactions with customer, trader, job, invoice and payment method.
 *     parameters:
 *       - { in: query, name: page, schema: { type: integer, default: 1 } }
 *       - { in: query, name: limit, schema: { type: integer, default: 20, maximum: 100 } }
 *       - { in: query, name: search, schema: { type: string } }
 *       - { in: query, name: from, schema: { type: string, example: '2026-12-01' } }
 *       - { in: query, name: to, schema: { type: string, example: '2026-12-31' } }
 *       - { in: query, name: status, schema: { type: string, enum: [PENDING, COMPLETED, FAILED] } }
 *       - { in: query, name: customerId, schema: { type: string, format: uuid } }
 *       - { in: query, name: traderId, schema: { type: string, format: uuid } }
 *       - { in: query, name: currency, schema: { type: string, example: EUR } }
 *       - { in: query, name: method, schema: { type: string, enum: [CARD, APPLE_PAY, GOOGLE_PAY, KLARNA] } }
 *       - { in: query, name: sortBy, schema: { type: string, enum: [date, transactionRef, customerName, traderName, amount, status, method, createdAt] } }
 *       - { in: query, name: sortOrder, schema: { type: string, enum: [asc, desc] } }
 *     responses:
 *       200: { description: Paginated transaction report. }
 */
router.get(
  '/payments/reports/transactions',
  adminPermissionMiddleware('PAYMENTS_VIEW'),
  validate(paymentReportTransactionsSchema),
  controller.listTransactions
);

/**
 * @swagger
 * /admin/payments/reports/transactions/{id}:
 *   get:
 *     summary: One payment transaction report detail
 *     tags: ['Admin / Payment Reports']
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: id, required: true, schema: { type: string, format: uuid } }
 *     responses:
 *       200: { description: Transaction detail with refunds. }
 *       404: { description: Payment not found. }
 */
router.get(
  '/payments/reports/transactions/:id',
  adminPermissionMiddleware('PAYMENTS_VIEW'),
  validate(paymentReportIdSchema),
  controller.getTransaction
);

/**
 * @swagger
 * /admin/payments/reports/daily:
 *   get:
 *     summary: Date-wise payment report
 *     tags: ['Admin / Payment Reports']
 *     security: [{ bearerAuth: [] }]
 *     description: Requires `PAYMENTS_VIEW`. One row per UTC date with completed, pending and failed totals.
 *     parameters:
 *       - { in: query, name: from, schema: { type: string, example: '2026-12-01' } }
 *       - { in: query, name: to, schema: { type: string, example: '2026-12-31' } }
 *       - { in: query, name: customerId, schema: { type: string, format: uuid } }
 *       - { in: query, name: traderId, schema: { type: string, format: uuid } }
 *       - { in: query, name: currency, schema: { type: string, example: EUR } }
 *       - { in: query, name: method, schema: { type: string, enum: [CARD, APPLE_PAY, GOOGLE_PAY, KLARNA] } }
 *     responses:
 *       200: { description: Date-wise payment rows. }
 */
router.get(
  '/payments/reports/daily',
  adminPermissionMiddleware('PAYMENTS_VIEW'),
  validate(paymentReportFilterSchema),
  controller.getDaily
);

/**
 * @swagger
 * /admin/payments/reports/breakdown:
 *   get:
 *     summary: Payment breakdown by date, customer, trader or payment method
 *     tags: ['Admin / Payment Reports']
 *     security: [{ bearerAuth: [] }]
 *     description: Requires `PAYMENTS_VIEW`. `groupBy=date|customer|trader|method`.
 *     parameters:
 *       - { in: query, name: groupBy, schema: { type: string, enum: [date, customer, trader, method], default: date } }
 *       - { in: query, name: from, schema: { type: string } }
 *       - { in: query, name: to, schema: { type: string } }
 *       - { in: query, name: status, schema: { type: string, enum: [PENDING, COMPLETED, FAILED] } }
 *       - { in: query, name: customerId, schema: { type: string, format: uuid } }
 *       - { in: query, name: traderId, schema: { type: string, format: uuid } }
 *       - { in: query, name: currency, schema: { type: string, example: EUR } }
 *       - { in: query, name: method, schema: { type: string, enum: [CARD, APPLE_PAY, GOOGLE_PAY, KLARNA] } }
 *     responses:
 *       200: { description: Breakdown rows. }
 */
router.get(
  '/payments/reports/breakdown',
  adminPermissionMiddleware('PAYMENTS_VIEW'),
  validate(paymentReportBreakdownSchema),
  controller.getBreakdown
);

export default router;
