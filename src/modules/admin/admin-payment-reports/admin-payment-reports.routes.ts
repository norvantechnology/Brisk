import { Router } from 'express';
import { adminAuthMiddleware, adminPermissionMiddleware } from '../../../middlewares/admin-auth.middleware';
import { adminScopedModulePermissionMiddleware } from '../../../middlewares/admin-module-permission.middleware';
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
router.use(
  adminScopedModulePermissionMiddleware(['/payments', '/reports/payments'], 'PAYMENTS_VIEW', 'PAYMENTS_MANAGE')
);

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
 *                 pendingPayments: { amount: 4075.06, count: 8 }
 *                 failedPayments: { amount: 3019.08, count: 11 }
 *                 totalRefundedAmount: { amount: 0, count: 0 }
 *                 remainingOutstandingPayments: { amount: 60706.6, count: 267 }
 *                 totalPlatformRevenue: { amount: 2867.43, count: 222 }
 *                 traderPayouts:
 *                   paid: { amount: 3703.4, count: 13 }
 *                   pending: { amount: 254.55, count: 3 }
 *                   remaining: { amount: 88449.33, jobsCount: 401 }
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
 *       200:
 *         description: Paginated transaction report.
 *         content:
 *           application/json:
 *             example:
 *               success: true
 *               message: Payment report transactions retrieved successfully.
 *               data:
 *                 meta: { total: 222, page: 1, limit: 20, totalPages: 12 }
 *                 transactions:
 *                   - id: 565ce72c-450a-4298-b450-5cbf1ee0f3b4
 *                     transactionRef: TXN-1E18C4B6
 *                     date: '2026-12-30T07:34:35.135Z'
 *                     currencyCode: EUR
 *                     customer: { id: 3033aa30-eb21-403e-bf38-276bbbbc9b08, fullName: Brisk Customer 1, email: customer@example.com }
 *                     trader: { id: adabc55c-6d7d-4b12-8597-6d26366c26bf, fullName: Brisk Trader }
 *                     job: { jobRef: JOB-FEF3, title: Kitchen tap replacement, categoryName: Plumbing }
 *                     amount: 115.43
 *                     method: GOOGLE_PAY
 *                     status: COMPLETED
 *       401: { description: Missing or invalid admin token. }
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
 *       200:
 *         description: Transaction detail with refunds.
 *         content:
 *           application/json:
 *             example:
 *               success: true
 *               message: Payment report transaction retrieved successfully.
 *               data:
 *                 id: 565ce72c-450a-4298-b450-5cbf1ee0f3b4
 *                 transactionRef: TXN-1E18C4B6
 *                 amount: 115.43
 *                 method: GOOGLE_PAY
 *                 status: COMPLETED
 *                 invoice: { invoiceNumber: INV-2026-BB97, platformFee: 10.8, platformFeeVat: 2.48, status: PAID }
 *                 refunds: []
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
 *       200:
 *         description: Date-wise payment rows.
 *         content:
 *           application/json:
 *             example:
 *               success: true
 *               message: Date-wise payment report retrieved successfully.
 *               data:
 *                 currencyCode: EUR
 *                 days:
 *                   - { date: '2026-12-29', completedAmount: 1249.3, pendingAmount: 0, failedAmount: 159.85, completedCount: 16, pendingCount: 0, failedCount: 3 }
 *                   - { date: '2026-12-30', completedAmount: 115.43, pendingAmount: 0, failedAmount: 0, completedCount: 1, pendingCount: 0, failedCount: 0 }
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
 *       200:
 *         description: Breakdown rows.
 *         content:
 *           application/json:
 *             example:
 *               success: true
 *               message: Payment report breakdown retrieved successfully.
 *               data:
 *                 currencyCode: EUR
 *                 groupBy: method
 *                 rows:
 *                   - { key: CARD, label: CARD, amount: 18012.29, count: 137, completedAmount: 18012.29, pendingAmount: 0, failedAmount: 0 }
 *                   - { key: APPLE_PAY, label: APPLE_PAY, amount: 13437.73, count: 51, completedAmount: 13437.73, pendingAmount: 0, failedAmount: 0 }
 *                   - { key: GOOGLE_PAY, label: GOOGLE_PAY, amount: 9311.16, count: 34, completedAmount: 9311.16, pendingAmount: 0, failedAmount: 0 }
 */
router.get(
  '/payments/reports/breakdown',
  adminPermissionMiddleware('PAYMENTS_VIEW'),
  validate(paymentReportBreakdownSchema),
  controller.getBreakdown
);

export default router;
