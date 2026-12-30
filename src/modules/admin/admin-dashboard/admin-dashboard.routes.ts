import { Router } from 'express';
import { adminAuthMiddleware } from '../../../middlewares/admin-auth.middleware';
import { adminScopedModulePermissionMiddleware } from '../../../middlewares/admin-module-permission.middleware';
import { validate } from '../../../middlewares/validate.middleware';
import * as controller from './admin-dashboard.controller';
import { dashboardAuditQuerySchema, dashboardTrendQuerySchema } from './admin-dashboard.validation';

const router = Router();

router.use(adminAuthMiddleware);
router.use(adminScopedModulePermissionMiddleware(['/dashboard', '/audit-logs'], 'DASHBOARD_VIEW'));

/**
 * @swagger
 * tags:
 *   - name: 'Admin / Dashboard'
 *     description: Main Admin Panel dashboard — KPI cards, activity trend chart and recent activity.
 */

/**
 * @swagger
 * /admin/dashboard/stats:
 *   get:
 *     summary: Dashboard KPI cards
 *     description: |
 *       Each card has `value` (all-time total) and a month-over-month badge.
 *       `currentMonth` / `previousMonth` are the amounts added in this and last UTC month;
 *       `changePercent` compares those two.
 *
 *       - `totalSystemUsers`: all customers and traders in the `users` table. All statuses are included. Admin Panel accounts are not included.
 *       - `verifiedTraders`: traders with verificationStatus VERIFIED
 *       - `activeCustomers`: customers with status ACTIVE
 *       - `totalJobs` / `activeServiceJobs`: same counts as `GET /admin/jobs/stats`
 *       - `pendingVerification`: same count as `GET /admin/traders/stats`
 *       - `totalRevenue`: sum of COMPLETED customer payment amounts, converted to the base currency. Refunds are not subtracted. `revenueByCurrency` has the raw totals. This is gross payments received, not platform commission.
 *       - `monthlyGrowth`: revenue growth % this month vs last month
 *       - `totalTransactions`: number of completed payments
 *     tags: ['Admin / Dashboard']
 *     security: [{ bearerAuth: [] }]
 *     responses:
 *       200:
 *         description: Dashboard stats.
 *         content:
 *           application/json:
 *             example:
 *               success: true
 *               message: Dashboard stats retrieved successfully.
 *               data:
 *                 currencyCode: EUR
 *                 currencySymbol: €
 *                 period: { currentMonthFrom: '2026-12-01T00:00:00.000Z', previousMonthFrom: '2026-11-01T00:00:00.000Z', to: '2026-12-28T10:00:00.000Z' }
 *                 cards:
 *                   - { key: totalSystemUsers, label: Total System Users, value: 120, currentMonth: 30, previousMonth: 20, changePercent: 50, trend: up }
 *                   - { key: totalRevenue, label: Total Revenue, value: 5400.5, currentMonth: 1200, previousMonth: 1000, changePercent: 20, trend: up }
 *                 jobs: { totalJobs: 80, activeJobs: 12, pendingJobs: 5, completedJobs: 50, cancelledJobs: 8, paymentPendingJobs: 3, draftJobs: 2, byStatus: [] }
 *                 revenueByCurrency:
 *                   - { currencyCode: EUR, amount: 5400.5, transactions: 64 }
 */
router.get('/dashboard/stats', controller.getStats);

/**
 * @swagger
 * /admin/dashboard/activity-trend:
 *   get:
 *     summary: Transactions vs job postings by month
 *     description: Oldest month first. `growthPercent` compares this month's transaction amount with last month's. Job postings exclude drafts.
 *     tags: ['Admin / Dashboard']
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: query, name: months, schema: { type: integer, minimum: 2, maximum: 24, default: 12 } }
 *     responses:
 *       200:
 *         description: Activity trend.
 *         content:
 *           application/json:
 *             example:
 *               success: true
 *               message: Dashboard activity trend retrieved successfully.
 *               data:
 *                 months: 12
 *                 currencyCode: EUR
 *                 currencySymbol: €
 *                 growthPercent: 20
 *                 trend: up
 *                 series:
 *                   - { month: '2026-12', label: Dec 2026, transactionAmount: 1200, transactionCount: 14, jobPostings: 22 }
 */
router.get('/dashboard/activity-trend', validate(dashboardTrendQuerySchema), controller.getActivityTrend);

/**
 * @swagger
 * /admin/audit-logs:
 *   get:
 *     summary: Recent activity for the dashboard audit log widget
 *     description: Newest first. Combines audit log entries with new trader registrations and job postings.
 *     tags: ['Admin / Dashboard']
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: query, name: limit, schema: { type: integer, minimum: 1, maximum: 50, default: 10 } }
 *     responses:
 *       200:
 *         description: Recent activity.
 *         content:
 *           application/json:
 *             example:
 *               success: true
 *               message: Audit logs retrieved successfully.
 *               data:
 *                 - { id: job-89d85512-3ff7-4fc7-a44a-2e594130d71c, eventType: JOB_POSTED, title: Job Posting Published, description: 'Jane posted "Leak repair" (JOB-1EA2).', actorType: CUSTOMER, actorId: 1b2c3d4e-0000-4000-8000-000000000001, actorLabel: Jane, subjectType: Job, subjectId: 89d85512-3ff7-4fc7-a44a-2e594130d71c, createdAt: '2026-12-28T09:00:00.000Z' }
 */
router.get('/audit-logs', validate(dashboardAuditQuerySchema), controller.getAuditLogs);

export default router;
