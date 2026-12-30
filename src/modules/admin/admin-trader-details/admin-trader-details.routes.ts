import { Router } from 'express';
import { adminAuthMiddleware } from '../../../middlewares/admin-auth.middleware';
import {
  adminScopedResolvedPermissionMiddleware,
  resolveTraderDetailsAdminPermission,
} from '../../../middlewares/admin-module-permission.middleware';
import { validate } from '../../../middlewares/validate.middleware';
import * as controller from './admin-trader-details.controller';
import { adminTraderSiteVisitsSchema } from '../../site-visits/site-visits.validation';
import {
  createTraderPayoutSchema,
  reviewTraderPayoutSchema,
  traderDetailsIdParamSchema,
  traderDocumentsQuerySchema,
  traderDocumentIdParamSchema,
  adminUploadTraderDocumentSchema,
  adminUpdateTraderDocumentSchema,
  traderJobPayoutSummarySchema,
  traderJobsQuerySchema,
  traderOffersQuerySchema,
  traderPayoutJobsQuerySchema,
  traderPayoutsQuerySchema,
  traderReviewsQuerySchema,
} from './admin-trader-details.validation';

const router = Router();

router.use(adminAuthMiddleware);
router.use(adminScopedResolvedPermissionMiddleware(['/traders'], resolveTraderDetailsAdminPermission));

/**
 * @swagger
 * tags:
 *   - name: Admin / Trader Details
 *     description: |
 *       Nested APIs for **Trader Details** tabs (**Profile Overview excluded** — use `GET /admin/traders/{id}`).
 *
 *       **Base path:** `/admin/traders/{id}/...` · **Auth:** admin Bearer
 *
 *       | Tab | Stats / Summary | List |
 *       |-----|-----------------|------|
 *       | Documents | `GET .../documents/stats` | `GET .../documents` |
 *       | Jobs | `GET .../jobs/stats` | `GET .../jobs` |
 *       | Reviews | `GET .../reviews/stats` | `GET .../reviews` |
 *       | Payouts & Earnings | `GET .../earnings/summary` | `GET .../payout-jobs` + `GET .../payouts` · `POST .../payouts` (job installment) |
 *       | Offers | `GET .../offers/stats` | `GET .../offers` |
 *
 *       **Document approve/reject (same screen):**
 *       `PATCH /admin/trader-verification/{traderId}/documents/{documentId}`
 *       with `{ "status": "APPROVED" }` or `{ "status": "REJECTED", "rejectionReason": "..." }`.
 *       After approve/reject, refresh trader status from the API response (`data.trader`) — do not calculate it on the frontend.
 *
 *       **Document statuses:** `PENDING`, `APPROVED`, `REJECTED`, `EXPIRED`
 *
 *       **Common list query params:** `page`, `limit`, `search`, `sortBy`, `sortOrder` (`asc`|`desc`), `from`, `to` (`YYYY-MM-DD` or ISO datetime).
 */

/**
 * @swagger
 * /admin/traders/{id}/documents/stats:
 *   get:
 *     summary: Documents tab — compliance KPIs
 *     description: |
 *       KPI cards for the Documents tab: compliance %, required vs approved, pending/rejected counts, last verified.
 *     tags: ['Admin / Trader Details']
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string, format: uuid }
 *         description: Trader UUID
 *     responses:
 *       200:
 *         description: Document compliance stats.
 *         content:
 *           application/json:
 *             example:
 *               success: true
 *               message: Trader document stats retrieved successfully.
 *               data:
 *                 documentCompliancePercent: 66.67
 *                 requiredTotal: 3
 *                 approvedRequired: 2
 *                 approvedLabel: 2 of 3 documents approved
 *                 activeCredentials: 2
 *                 filesSubmitted: 3
 *                 pendingFiles: 1
 *                 rejectedFiles: 0
 *                 lastVerifiedAt: '2026-09-14T12:00:00.000Z'
 *       401:
 *         description: Unauthorized.
 *       404:
 *         description: Trader not found.
 */
router.get(
  '/traders/:id/documents/stats',
  validate(traderDetailsIdParamSchema),
  controller.getDocumentsStats
);

/**
 * @swagger
 * /admin/traders/{id}/documents:
 *   get:
 *     summary: Documents tab — list verification documents
 *     description: |
 *       Paginated **checklist** for the Documents tab: every applicable document rule for this
 *       trader, merged with uploads. Rules without a file return `status: MISSING` and
 *       `uploadStatus: NOT_UPLOADED`. After admin upload, the same rule returns `PENDING` /
 *       `APPROVED` / etc. with `fileUrl` and `uploadStatus: UPLOADED`.
 *
 *       **Filters:** `status` (`MISSING`|`PENDING`|`APPROVED`|`REJECTED`|`EXPIRED`), `scope`
 *       (`ENTITY`|`CATEGORY`|`ALL`), `search`, `sortBy`, `sortOrder`, `from`, `to`, `page`, `limit`
 *
 *       **Approve/reject:** `PATCH /admin/trader-verification/{traderId}/documents/{documentId}`
 *       — existing admin FE can keep using checklist row `id` (uploaded rows = trader document id).
 *       Backend also accepts `traderDocumentId` / `documentRuleId`. Then refresh `data.trader`.
 *
 *       **No FE contract break:** Missing rows no longer return `id: null` (that blocked upload);
 *       uploaded rows still use trader document `id` for review/delete as before.
 *     tags: ['Admin / Trader Details']
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string, format: uuid }
 *         description: Trader UUID
 *       - in: query
 *         name: page
 *         schema: { type: integer, default: 1, minimum: 1 }
 *       - in: query
 *         name: limit
 *         schema: { type: integer, default: 10, minimum: 1, maximum: 100 }
 *       - in: query
 *         name: search
 *         schema: { type: string }
 *         description: Search document name, documentKey, or file name
 *       - in: query
 *         name: status
 *         schema: { type: string, enum: [MISSING, PENDING, APPROVED, REJECTED, EXPIRED] }
 *         description: Checklist status filter (`MISSING` = required/applicable rule with no upload yet)
 *       - in: query
 *         name: scope
 *         schema: { type: string, enum: [ENTITY, CATEGORY, ALL] }
 *         description: Entity-level vs category-level documents (`ALL` or omit = no scope filter)
 *       - in: query
 *         name: sortBy
 *         description: "Column to sort by (default `uploadedAt`). Unknown values return 400. `name` = document name; `scope` = Entity/Company vs Category doc."
 *         schema: { type: string, enum: [name, documentKey, required, scope, categoryName, fileName, status, expiryDate, reviewedAt, uploadedAt], default: name }
 *       - in: query
 *         name: sortOrder
 *         schema: { type: string, enum: [asc, desc], default: asc }
 *       - in: query
 *         name: from
 *         schema: { type: string, example: '2026-01-01' }
 *         description: Filter uploadedAt from (YYYY-MM-DD or ISO datetime)
 *       - in: query
 *         name: to
 *         schema: { type: string, example: '2026-12-31' }
 *         description: Filter uploadedAt to (YYYY-MM-DD or ISO datetime)
 *     responses:
 *       200:
 *         description: Paginated documents list (`data` = array, `meta` = pagination).
 *         content:
 *           application/json:
 *             example:
 *               success: true
 *               message: Trader documents retrieved successfully.
 *               data:
 *                 - id: 33333333-3333-3333-3333-333333333333
 *                   traderDocumentId: 11111111-1111-1111-1111-111111111111
 *                   traderId: 22222222-2222-2222-2222-222222222222
 *                   documentRuleId: 33333333-3333-3333-3333-333333333333
 *                   name: Trade License
 *                   documentKey: trade_license
 *                   required: true
 *                   scope: CATEGORY
 *                   scopeLabel: Category Doc
 *                   category: { id: aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa, name: Plumbing }
 *                   fileUrl: https://cdn.example.com/docs/license.webp
 *                   fileName: license.webp
 *                   status: PENDING
 *                   statusLabel: Pending
 *                   isMissing: false
 *                   uploadStatus: UPLOADED
 *                   rejectionReason: null
 *                   expiryDate: '2027-05-31'
 *                   uploadedAt: '2026-09-10T10:00:00.000Z'
 *                   reviewedAt: null
 *                   reviewedById: null
 *               meta: { total: 1, page: 1, limit: 10, totalPages: 1 }
 *       400: { $ref: '#/components/responses/AdminListValidationError' }
 *       401: { $ref: '#/components/responses/AdminUnauthorized' }
 *       404:
 *         description: Trader not found.
 */
router.get(
  '/traders/:id/documents',
  validate(traderDocumentsQuerySchema),
  controller.listDocuments
);

/**
 * @swagger
 * /admin/traders/{id}/documents:
 *   post:
 *     summary: Upload or replace a document for an individual trader
 *     tags: ['Admin / Trader Details']
 *     security: [{ bearerAuth: [] }]
 *     description: |
 *       Links a file to a trader document rule (after `POST /uploads` with `purpose=trader_document`).
 *
 *       **Required 2-step flow:**
 *       1. `POST /uploads` → get `url`
 *       2. `POST /admin/traders/{id}/documents` with `{ documentRuleId, fileUrl }` —
 *          for Missing rows send checklist `id` or `documentRuleId` (both are the rule id).
 *
 *       Step 1 alone only stores the file; Trade License stays **Missing** until step 2 runs.
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string, format: uuid }
 *         description: Trader UUID
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [documentRuleId, fileUrl]
 *             properties:
 *               documentRuleId:
 *                 type: string
 *                 format: uuid
 *                 example: '33333333-3333-3333-3333-333333333333'
 *               fileUrl:
 *                 type: string
 *                 format: uri
 *                 example: 'https://cdn.example.com/docs/new-insurance.pdf'
 *               fileName:
 *                 type: string
 *                 example: 'new-insurance.pdf'
 *               expiryDate:
 *                 type: string
 *                 format: date
 *                 example: '2027-12-31'
 *               status:
 *                 type: string
 *                 enum: [PENDING, APPROVED, REJECTED]
 *                 default: PENDING
 *     responses:
 *       201:
 *         description: Document uploaded/replaced successfully.
 *       400: { $ref: '#/components/responses/AdminListValidationError' }
 *       404:
 *         description: Trader or document rule not found.
 */
router.post(
  '/traders/:id/documents',
  validate(adminUploadTraderDocumentSchema),
  controller.uploadDocument
);

/**
 * @swagger
 * /admin/traders/{id}/documents/{documentId}:
 *   patch:
 *     summary: Edit an individual trader's document
 *     tags: ['Admin / Trader Details']
 *     security: [{ bearerAuth: [] }]
 *     description: |
 *       Allows an administrator to edit document properties (status, rejection reason, expiry date, fileUrl, fileName)
 *       for an individual trader.
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string, format: uuid }
 *         description: Trader UUID
 *       - in: path
 *         name: documentId
 *         required: true
 *         schema: { type: string, format: uuid }
 *         description: Trader document UUID
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               status:
 *                 type: string
 *                 enum: [PENDING, APPROVED, REJECTED]
 *               rejectionReason:
 *                 type: string
 *                 example: 'Document expired'
 *               expiryDate:
 *                 type: string
 *                 format: date
 *                 example: '2028-06-30'
 *               fileUrl:
 *                 type: string
 *                 format: uri
 *               fileName:
 *                 type: string
 *     responses:
 *       200:
 *         description: Document updated successfully.
 *       404:
 *         description: Trader or document not found.
 */
router.patch(
  '/traders/:id/documents/:documentId',
  validate(adminUpdateTraderDocumentSchema),
  controller.updateDocument
);

/**
 * @swagger
 * /admin/traders/{id}/documents/{documentId}:
 *   delete:
 *     summary: Delete an individual trader's document
 *     tags: ['Admin / Trader Details']
 *     security: [{ bearerAuth: [] }]
 *     description: |
 *       Permanently deletes an uploaded document for an individual trader and recalculates their compliance status.
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string, format: uuid }
 *         description: Trader UUID
 *       - in: path
 *         name: documentId
 *         required: true
 *         schema: { type: string, format: uuid }
 *         description: Trader document UUID
 *     responses:
 *       200:
 *         description: Document deleted successfully.
 *       404:
 *         description: Trader or document not found.
 */
router.delete(
  '/traders/:id/documents/:documentId',
  validate(traderDocumentIdParamSchema),
  controller.deleteDocument
);

/**
 * @swagger
 * /admin/traders/{id}/jobs/stats:
 *   get:
 *     summary: Jobs tab — KPI cards
 *     description: |
 *       Jobs KPIs for the trader: totals, completed, visit fees, selection rate, revenue.
 *     tags: ['Admin / Trader Details']
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string, format: uuid }
 *     responses:
 *       200:
 *         description: Jobs stats.
 *         content:
 *           application/json:
 *             example:
 *               success: true
 *               message: Trader jobs stats retrieved successfully.
 *               data:
 *                 totalJobs: 42
 *                 completedJobs: 28
 *                 visitFeesEarned: 350
 *                 visitsCompleted: 10
 *                 visitsTotal: 14
 *                 materialsAdded: 0
 *                 selectionRatePercent: 45.5
 *                 jobRevenue: 12850.5
 *                 currencyCode: EUR
 *       401:
 *         description: Unauthorized.
 *       404:
 *         description: Trader not found.
 */
router.get(
  '/traders/:id/jobs/stats',
  validate(traderDetailsIdParamSchema),
  controller.getJobsStats
);

/**
 * @swagger
 * /admin/traders/{id}/jobs:
 *   get:
 *     summary: Jobs tab — assigned & completed jobs
 *     description: |
 *       Paginated jobs for the trader.
 *
 *       **Filters:** `status`, `categoryId`, `search`, `sortBy`, `sortOrder`, `from`, `to`, `page`, `limit`
 *     tags: ['Admin / Trader Details']
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string, format: uuid }
 *       - in: query
 *         name: page
 *         schema: { type: integer, default: 1 }
 *       - in: query
 *         name: limit
 *         schema: { type: integer, default: 10 }
 *       - in: query
 *         name: search
 *         schema: { type: string }
 *         description: Search jobRef, title, customer name, category, subcategory
 *       - in: query
 *         name: status
 *         schema:
 *           type: string
 *           enum: [DRAFT, PUBLISHED, QUOTED, ACCEPTED, SCHEDULED, IN_PROGRESS, COMPLETED, CANCELLED, PAYMENT_PENDING]
 *       - in: query
 *         name: categoryId
 *         schema: { type: string, format: uuid }
 *       - in: query
 *         name: sortBy
 *         description: "Column to sort by (default `createdAt`). Unknown values return 400. `amount` and `date` sort by the displayed values (invoice total / service charge / visit fee; scheduled date else created date)."
 *         schema: { type: string, enum: [jobRef, title, customerName, categoryName, subcategoryName, date, scheduledDate, amount, status, siteVisitFee, siteVisitStatus, bookingRef, createdAt], default: createdAt }
 *       - in: query
 *         name: sortOrder
 *         schema: { type: string, enum: [asc, desc], default: desc }
 *       - in: query
 *         name: from
 *         schema: { type: string, example: '2026-01-01' }
 *         description: Filter createdAt from
 *       - in: query
 *         name: to
 *         schema: { type: string, example: '2026-12-31' }
 *         description: Filter createdAt to
 *     responses:
 *       200:
 *         description: |
 *           Paginated jobs (`data` array, pagination in `meta`).
 *           Includes `paymentMethod`, `paymentMethodLabel`, `isKlarna`, `paymentStatus`, and `paymentDetails`.
 *           `siteVisitStatus` is null when no site visit, else one of Visit Pending / Visit Scheduled / Visit In Progress / Visit Completed / Visit Cancelled.
 *         content:
 *           application/json:
 *             examples:
 *               klarnaPayment:
 *                 summary: Trader job paid via Klarna
 *                 value:
 *                   success: true
 *                   message: Trader jobs retrieved successfully.
 *                   data:
 *                     - id: d3738495-0000-4000-8000-000000000007
 *                       jobRef: JOB-0001
 *                       paymentMethod: KLARNA
 *                       paymentMethodLabel: Klarna
 *                       isKlarna: true
 *                       paymentStatus: PAID
 *                       paymentDetails:
 *                         paymentMethod: KLARNA
 *                         paymentMethodLabel: Klarna
 *                         isKlarna: true
 *                         paymentStatus: PAID
 *                         paidAt: '2026-09-01T10:00:00.000Z'
 *                         transactionRef: TXN-KLARNA-0001
 *                         cardBrand: null
 *                         cardLast4: null
 *                         amountPaid: 180
 *                         totalAmount: 180
 *                         currencyCode: EUR
 *                         payments:
 *                           - id: b7c8d9e0-0000-4000-8000-000000000088
 *                             transactionRef: TXN-KLARNA-0001
 *                             stripePaymentIntentId: pi_3KlarnaTrader0001
 *                             method: KLARNA
 *                             paymentMethod: KLARNA
 *                             paymentMethodLabel: Klarna
 *                             isKlarna: true
 *                             amount: 180
 *                             currencyCode: EUR
 *                             status: COMPLETED
 *                             paidAt: '2026-09-01T10:00:00.000Z'
 *                             cardBrand: null
 *                             cardLast4: null
 *                             createdAt: '2026-09-01T09:55:00.000Z'
 *                       title: Boiler repair
 *                       customer: { id: 0a1b2c3d-0000-4000-8000-000000000020, fullName: Jane Doe, email: jane@example.com }
 *                       service: Boiler repair
 *                       category: { id: f5a6b7c8-0000-4000-8000-000000000009, name: Plumbing }
 *                       subcategory: { id: a6b7c8d9-0000-4000-8000-000000000010, name: Boilers }
 *                       date: '2026-09-01T09:00:00.000Z'
 *                       createdAt: '2026-08-28T12:00:00.000Z'
 *                       scheduledDate: '2026-09-01T09:00:00.000Z'
 *                       amount: 180
 *                       currencyCode: EUR
 *                       status: COMPLETED
 *                       siteVisitRequested: true
 *                       siteVisitFee: 40
 *                       siteVisitStatus: Visit Completed
 *                       bookingId: b7c8d9e0-0000-4000-8000-000000000011
 *                       bookingRef: BK-0001
 *                       invoiceId: c8d9e0f1-0000-4000-8000-000000000012
 *                   meta: { total: 1, page: 1, limit: 10, totalPages: 1 }
 *               cardPayment:
 *                 summary: Trader job paid via Credit/Debit Card
 *                 value:
 *                   success: true
 *                   message: Trader jobs retrieved successfully.
 *                   data:
 *                     - id: d3738495-0000-4000-8000-000000000008
 *                       jobRef: JOB-0002
 *                       paymentMethod: CARD
 *                       paymentMethodLabel: Credit / Debit Card
 *                       isKlarna: false
 *                       paymentStatus: PAID
 *                       paymentDetails:
 *                         paymentMethod: CARD
 *                         paymentMethodLabel: Credit / Debit Card
 *                         isKlarna: false
 *                         paymentStatus: PAID
 *                         paidAt: '2026-09-02T11:00:00.000Z'
 *                         transactionRef: TXN-CARD-0002
 *                         cardBrand: Mastercard
 *                         cardLast4: '5555'
 *                         amountPaid: 220
 *                         totalAmount: 220
 *                         currencyCode: EUR
 *                         payments:
 *                           - id: b7c8d9e0-0000-4000-8000-000000000089
 *                             transactionRef: TXN-CARD-0002
 *                             stripePaymentIntentId: pi_3CardTrader0002
 *                             method: CARD
 *                             paymentMethod: CARD
 *                             paymentMethodLabel: Credit / Debit Card
 *                             isKlarna: false
 *                             amount: 220
 *                             currencyCode: EUR
 *                             status: COMPLETED
 *                             paidAt: '2026-09-02T11:00:00.000Z'
 *                             cardBrand: Mastercard
 *                             cardLast4: '5555'
 *                             createdAt: '2026-09-02T10:55:00.000Z'
 *                       title: Pipe installation
 *                       customer: { id: 0a1b2c3d-0000-4000-8000-000000000020, fullName: Jane Doe, email: jane@example.com }
 *                       service: Pipe installation
 *                       category: { id: f5a6b7c8-0000-4000-8000-000000000009, name: Plumbing }
 *                       subcategory: { id: a6b7c8d9-0000-4000-8000-000000000010, name: Piping }
 *                       date: '2026-09-02T09:00:00.000Z'
 *                       createdAt: '2026-08-29T12:00:00.000Z'
 *                       scheduledDate: '2026-09-02T09:00:00.000Z'
 *                       amount: 220
 *                       currencyCode: EUR
 *                       status: COMPLETED
 *                       siteVisitRequested: false
 *                       siteVisitFee: null
 *                       siteVisitStatus: null
 *                       bookingId: b7c8d9e0-0000-4000-8000-000000000013
 *                       bookingRef: BK-0002
 *                       invoiceId: c8d9e0f1-0000-4000-8000-000000000014
 *                   meta: { total: 1, page: 1, limit: 10, totalPages: 1 }
 *       400: { $ref: '#/components/responses/AdminListValidationError' }
 *       401: { $ref: '#/components/responses/AdminUnauthorized' }
 *       404:
 *         description: Trader not found.
 */
router.get(
  '/traders/:id/jobs',
  validate(traderJobsQuerySchema),
  controller.listJobs
);

/**
 * @swagger
 * /admin/traders/{id}/site-visits:
 *   get:
 *     summary: Jobs this trader requested a site visit on
 *     description: |
 *       Paginated list of the trader's site-visit requests (one per job), newest activity first.
 *       Same item shape and statuses as `GET /admin/customers/{id}/jobs/{jobId}/site-visits`
 *       and the Trader Portal `GET /traders/site-visits`.
 *
 *       `summary` counts cover all of this trader's requests matching `search` / `categoryId` / dates
 *       (not affected by `group`, `status` or pagination).
 *     tags: ['Admin / Trader Details']
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: id, required: true, schema: { type: string, format: uuid } }
 *       - in: query
 *         name: group
 *         schema: { type: string, enum: [REQUESTED, UPCOMING, VISITED, CLOSED] }
 *         description: |
 *           Tab filter. REQUESTED = PENDING/RESCHEDULE_REQUIRED, UPCOMING = CONFIRMED,
 *           VISITED = COMPLETED, CLOSED = CANCELLED/CLOSED.
 *       - in: query
 *         name: status
 *         schema: { type: string, enum: [PENDING, CONFIRMED, RESCHEDULE_REQUIRED, COMPLETED, CANCELLED, CLOSED] }
 *       - in: query
 *         name: search
 *         schema: { type: string }
 *         description: Job ref, job title or customer name.
 *       - { in: query, name: categoryId, schema: { type: string, format: uuid } }
 *       - { in: query, name: from, schema: { type: string, example: '2026-10-01' }, description: Visit date from (YYYY-MM-DD) }
 *       - { in: query, name: to, schema: { type: string, example: '2026-10-31' }, description: Visit date to (YYYY-MM-DD) }
 *       - { in: query, name: sortBy, schema: { type: string, enum: [updatedAt, requestedAt, visitDate, jobRef, jobTitle, customerName, categoryName], default: updatedAt }, description: "visitDate = displayed visit date (selected slot, else requested date); requestedAt = request created date" }
 *       - { in: query, name: sortOrder, schema: { type: string, enum: [asc, desc], default: desc } }
 *       - { in: query, name: page, schema: { type: integer, default: 1 } }
 *       - { in: query, name: limit, schema: { type: integer, default: 20, maximum: 100 } }
 *     responses:
 *       200:
 *         description: Trader site visits.
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success: { type: boolean, example: true }
 *                 message: { type: string, example: Trader site visits retrieved successfully. }
 *                 data:
 *                   type: object
 *                   properties:
 *                     items:
 *                       type: array
 *                       items: { $ref: '#/components/schemas/SiteVisitItem' }
 *                     summary: { $ref: '#/components/schemas/SiteVisitSummary' }
 *                     meta:
 *                       type: object
 *                       example: { total: 4, page: 1, limit: 20, totalPages: 1 }
 *       404:
 *         description: Trader not found.
 */
router.get(
  '/traders/:id/site-visits',
  validate(adminTraderSiteVisitsSchema),
  controller.listSiteVisits
);

/**
 * @swagger
 * /admin/traders/{id}/reviews/stats:
 *   get:
 *     summary: Reviews tab — average + star distribution
 *     description: Average rating, total count, and 1–5 star distribution for the Reviews tab.
 *     tags: ['Admin / Trader Details']
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string, format: uuid }
 *     responses:
 *       200:
 *         description: Review stats.
 *         content:
 *           application/json:
 *             example:
 *               success: true
 *               message: Trader reviews stats retrieved successfully.
 *               data:
 *                 average: 4.6
 *                 total: 25
 *                 distribution: { '1': 0, '2': 1, '3': 2, '4': 6, '5': 16 }
 *       401:
 *         description: Unauthorized.
 *       404:
 *         description: Trader not found.
 */
router.get(
  '/traders/:id/reviews/stats',
  validate(traderDetailsIdParamSchema),
  controller.getReviewsStats
);

/**
 * @swagger
 * /admin/traders/{id}/reviews:
 *   get:
 *     summary: Reviews tab — customer reviews list
 *     description: |
 *       Paginated customer reviews for the trader.
 *
 *       **Filters:** `stars` (1–5), `search`, `sortBy`, `sortOrder`, `from`, `to`, `page`, `limit`
 *     tags: ['Admin / Trader Details']
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string, format: uuid }
 *       - in: query
 *         name: page
 *         schema: { type: integer, default: 1 }
 *       - in: query
 *         name: limit
 *         schema: { type: integer, default: 10 }
 *       - in: query
 *         name: search
 *         schema: { type: string }
 *         description: Search review text, customer name, bookingRef, jobRef
 *       - in: query
 *         name: stars
 *         schema: { type: string, enum: ['1', '2', '3', '4', '5'] }
 *         description: Filter by exact star rating (1–5)
 *       - in: query
 *         name: sortBy
 *         description: "Column to sort by (default `createdAt`). Unknown values return 400."
 *         schema: { type: string, enum: [stars, review, customerName, bookingRef, jobRef, jobTitle, categoryName, createdAt], default: createdAt }
 *       - in: query
 *         name: sortOrder
 *         schema: { type: string, enum: [asc, desc], default: desc }
 *       - in: query
 *         name: from
 *         schema: { type: string, example: '2026-01-01' }
 *       - in: query
 *         name: to
 *         schema: { type: string, example: '2026-12-31' }
 *     responses:
 *       200:
 *         description: Paginated reviews list.
 *         content:
 *           application/json:
 *             example:
 *               success: true
 *               message: Trader reviews retrieved successfully.
 *               data:
 *                 - id: uuid
 *                   stars: 5
 *                   review: Great service
 *                   createdAt: '2026-09-01T18:00:00.000Z'
 *                   customer:
 *                     id: uuid
 *                     fullName: Jane Doe
 *                     email: jane@example.com
 *                     profilePhotoUrl: null
 *                   bookingId: uuid
 *                   bookingRef: BK-0001
 *                   job:
 *                     id: uuid
 *                     jobRef: JOB-0001
 *                     title: Boiler repair
 *                     category: { id: uuid, name: Plumbing }
 *               meta: { total: 1, page: 1, limit: 10, totalPages: 1 }
 *       400: { $ref: '#/components/responses/AdminListValidationError' }
 *       401: { $ref: '#/components/responses/AdminUnauthorized' }
 *       404:
 *         description: Trader not found.
 */
router.get(
  '/traders/:id/reviews',
  validate(traderReviewsQuerySchema),
  controller.listReviews
);

/**
 * @swagger
 * /admin/traders/{id}/earnings/summary:
 *   get:
 *     summary: Payouts & Earnings — summary cards
 *     description: |
 *       Gross earnings, platform commission, net paid out to trader, and **pendingPayout** =
 *       sum of `remainingBalance` across jobs still eligible (`eligibleJobsCount`).
 *       Bank details are for manual transfer (not Stripe auto-payout).
 *     tags: ['Admin / Trader Details']
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string, format: uuid }
 *     responses:
 *       200:
 *         description: Earnings summary.
 *         content:
 *           application/json:
 *             example:
 *               success: true
 *               message: Trader earnings summary retrieved successfully.
 *               data:
 *                 grossEarnings: 10000
 *                 platformCommission: 1000
 *                 platformCommissionPercent: 10
 *                 netPaidOut: 8200
 *                 pendingPayout: 800
 *                 eligibleJobsCount: 3
 *                 currencyCode: EUR
 *                 bank:
 *                   bankName: AIB
 *                   bankHolderName: Acme Plumbing Ltd
 *                   accountNumberMasked: '****1234'
 *       401:
 *         description: Unauthorized.
 *       404:
 *         description: Trader not found.
 */
router.get(
  '/traders/:id/earnings/summary',
  validate(traderDetailsIdParamSchema),
  controller.getEarningsSummary
);

/**
 * @swagger
 * /admin/traders/{id}/payout-jobs:
 *   get:
 *     summary: Payouts & Earnings — jobs with payout balances
 *     description: |
 *       Job-wise payout queue for admin. Customer must pay first; then admin records manual bank
 *       transfers in installments via `POST /admin/traders/{id}/payouts`.
 *
 *       **FE eligibility / balances (per job row):**
 *       - `eligibleForPayout` — `true` when `remainingBalance > 0` (enable Send Payout)
 *       - `payoutStatus` — `UNPAID` | `PARTIALLY_PAID` | `PAID` (job-level)
 *       - `totalPayable` — trader share from customer **PAID** amounts (ex platform fee & VAT)
 *       - `amountPaid` — sum of **COMPLETED** payout installments for this job
 *       - `remainingBalance` — `totalPayable − amountPaid`
 *
 *       Use `eligibleOnly=true` to list only jobs that still need a payout.
 *     tags: ['Admin / Trader Details']
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string, format: uuid }
 *       - in: query
 *         name: page
 *         schema: { type: integer, default: 1 }
 *       - in: query
 *         name: limit
 *         schema: { type: integer, default: 10 }
 *       - in: query
 *         name: search
 *         schema: { type: string }
 *         description: jobRef or title
 *       - in: query
 *         name: payoutStatus
 *         schema: { type: string, enum: [UNPAID, PARTIALLY_PAID, PAID] }
 *       - in: query
 *         name: eligibleOnly
 *         schema: { type: string, enum: [true, false] }
 *       - in: query
 *         name: sortBy
 *         schema: { type: string, enum: [jobRef, title, totalPayable, amountPaid, remainingBalance, payoutStatus, updatedAt], default: updatedAt }
 *       - in: query
 *         name: sortOrder
 *         schema: { type: string, enum: [asc, desc], default: desc }
 *     responses:
 *       200:
 *         description: Paginated job payout balances
 *         content:
 *           application/json:
 *             example:
 *               success: true
 *               message: Trader payout jobs retrieved successfully.
 *               data:
 *                 - jobId: 60501fbc-1da5-44fc-9f06-6f6fd69fa456
 *                   jobRef: JOB-D681
 *                   title: Sample Cat 1 Job
 *                   jobStatus: PAYMENT_PENDING
 *                   currencyCode: EUR
 *                   totalPayable: 200
 *                   amountPaid: 50
 *                   remainingBalance: 150
 *                   payoutStatus: PARTIALLY_PAID
 *                   eligibleForPayout: true
 *               meta: { total: 1, page: 1, limit: 10, totalPages: 1 }
 */
router.get(
  '/traders/:id/payout-jobs',
  validate(traderPayoutJobsQuerySchema),
  controller.listPayoutJobs
);

/**
 * @swagger
 * /admin/traders/{id}/jobs/{jobId}/payout-summary:
 *   get:
 *     summary: Payouts & Earnings — one job balance + installment history
 *     description: |
 *       Open this when admin selects a job to pay. Returns the same balance fields as
 *       `GET .../payout-jobs` plus `installments[]` (prior `POST .../payouts` rows) and `bank`.
 *
 *       **FE:** allow another payout only when `eligibleForPayout === true`; max amount =
 *       `remainingBalance`.
 *     tags: ['Admin / Trader Details']
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string, format: uuid }
 *       - in: path
 *         name: jobId
 *         required: true
 *         schema: { type: string, format: uuid }
 *     responses:
 *       200:
 *         description: Job payout summary
 *       404:
 *         description: Job not found for this trader
 */
router.get(
  '/traders/:id/jobs/:jobId/payout-summary',
  validate(traderJobPayoutSummarySchema),
  controller.getJobPayoutSummary
);

/**
 * @swagger
 * /admin/traders/{id}/payouts:
 *   get:
 *     summary: Payouts & Earnings — payout installment transactions
 *     description: |
 *       Paginated **installment** rows (each admin bank transfer for a job).
 *
 *       Filter by `jobId` to see one job's history. Job-level balances live on
 *       `GET /admin/traders/{id}/payout-jobs` (`payoutStatus` UNPAID / PARTIALLY_PAID / PAID).
 *
 *       **Row `status`:** `PENDING` | `PROCESSING` | `COMPLETED` | `FAILED`
 *       (manual bank payouts are recorded as `COMPLETED`).
 *     tags: ['Admin / Trader Details']
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string, format: uuid }
 *       - in: query
 *         name: page
 *         schema: { type: integer, default: 1 }
 *       - in: query
 *         name: limit
 *         schema: { type: integer, default: 10 }
 *       - in: query
 *         name: jobId
 *         schema: { type: string, format: uuid }
 *       - in: query
 *         name: search
 *         schema: { type: string }
 *         description: bankReference, note, jobRef, title, or payout/job UUID
 *       - in: query
 *         name: status
 *         schema: { type: string, enum: [PENDING, PROCESSING, COMPLETED, FAILED] }
 *       - in: query
 *         name: sortBy
 *         schema: { type: string, enum: [payoutRef, amount, currencyCode, status, stripeTransferId, processedAt, createdAt, jobRef], default: createdAt }
 *       - in: query
 *         name: sortOrder
 *         schema: { type: string, enum: [asc, desc], default: desc }
 *       - in: query
 *         name: from
 *         schema: { type: string, example: '2026-01-01' }
 *       - in: query
 *         name: to
 *         schema: { type: string, example: '2026-12-31' }
 *     responses:
 *       200:
 *         description: Paginated payout installments
 *         content:
 *           application/json:
 *             example:
 *               success: true
 *               message: Trader payouts retrieved successfully.
 *               data:
 *                 - id: uuid
 *                   payoutRef: PO-ABCD1234
 *                   jobId: 60501fbc-1da5-44fc-9f06-6f6fd69fa456
 *                   jobRef: JOB-D681
 *                   jobTitle: Sample Cat 1 Job
 *                   amount: 50
 *                   currencyCode: EUR
 *                   status: COMPLETED
 *                   note: First installment
 *                   bankReference: TXN-99821
 *                   processedAt: '2026-10-13T10:00:00.000Z'
 *                   createdAt: '2026-10-13T10:00:00.000Z'
 *                   bank:
 *                     bankName: AIB
 *                     bankHolderName: Acme Plumbing Ltd
 *                     accountNumberMasked: '****1234'
 *                   jobPayout: null
 *               meta: { total: 1, page: 1, limit: 10, totalPages: 1 }
 *       400: { $ref: '#/components/responses/AdminListValidationError' }
 *       401: { $ref: '#/components/responses/AdminUnauthorized' }
 *       404:
 *         description: Trader not found.
 */
router.get(
  '/traders/:id/payouts',
  validate(traderPayoutsQuerySchema),
  controller.listPayouts
);

/**
 * @swagger
 * /admin/traders/{id}/payouts:
 *   post:
 *     summary: Payouts & Earnings — record job payout installment (manual bank)
 *     description: |
 *       Records that admin **manually** transferred money to the trader's bank for a **specific job**.
 *       Not a Stripe/payment-gateway transfer.
 *
 *       **Rules**
 *       - `jobId` required; job must belong to this trader
 *       - Customer must have PAID amount(s) on the job (`totalPayable > 0`)
 *       - `amount` must be ≤ `remainingBalance` (partial installments allowed)
 *       - Creates a `COMPLETED` payout row; updates job balance to UNPAID → PARTIALLY_PAID → PAID
 *       - Sends a payment confirmation notification (`PAYOUT_APPROVED`) to the trader
 *
 *       **FE flow**
 *       1. `GET .../payout-jobs?eligibleOnly=true` — pick job (`eligibleForPayout`, `remainingBalance`)
 *       2. Optional `GET .../jobs/{jobId}/payout-summary` — confirm balances + history
 *       3. `POST .../payouts` with `{ jobId, amount, bankReference?, note? }`
 *       4. Use response `jobPayout.payoutStatus` / `remainingBalance` to refresh UI
 *     tags: ['Admin / Trader Details']
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string, format: uuid }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [jobId, amount]
 *             properties:
 *               jobId: { type: string, format: uuid, example: 60501fbc-1da5-44fc-9f06-6f6fd69fa456 }
 *               amount: { type: number, example: 50 }
 *               currencyCode: { type: string, example: EUR }
 *               bankReference: { type: string, example: TXN-99821 }
 *               note: { type: string, example: First installment after customer paid }
 *           example:
 *             jobId: 60501fbc-1da5-44fc-9f06-6f6fd69fa456
 *             amount: 50
 *             currencyCode: EUR
 *             bankReference: TXN-99821
 *             note: First installment
 *     responses:
 *       201:
 *         description: Installment recorded (includes updated `jobPayout` balance)
 *         content:
 *           application/json:
 *             example:
 *               success: true
 *               message: Job payout installment recorded successfully.
 *               data:
 *                 id: uuid
 *                 payoutRef: PO-ABCD1234
 *                 jobId: 60501fbc-1da5-44fc-9f06-6f6fd69fa456
 *                 jobRef: JOB-D681
 *                 amount: 50
 *                 currencyCode: EUR
 *                 status: COMPLETED
 *                 bankReference: TXN-99821
 *                 jobPayout:
 *                   totalPayable: 200
 *                   amountPaid: 50
 *                   remainingBalance: 150
 *                   payoutStatus: PARTIALLY_PAID
 *                   eligibleForPayout: true
 *       400:
 *         description: |
 *           `JOB_NOT_ELIGIBLE_FOR_PAYOUT` | `JOB_PAYOUT_ALREADY_COMPLETE` | `PAYOUT_EXCEEDS_REMAINING`
 *       404:
 *         description: Trader or job not found
 */
router.post(
  '/traders/:id/payouts',
  validate(createTraderPayoutSchema),
  controller.createPayout
);

/**
 * @swagger
 * /admin/traders/{id}/payouts/{payoutId}:
 *   patch:
 *     summary: Approve or reject a trader payout request
 *     tags: ['Admin / Trader Details']
 *     security: [{ bearerAuth: [] }]
 *     description: |
 *       Reviews a trader-submitted `PENDING` payout from `POST /traders/payouts`.
 *       - `approve` → `COMPLETED` (record bank transfer; optional `bankReference`; sends `PAYOUT_APPROVED` notification to trader)
 *       - `reject` → `FAILED` (frees `availableToRequest` for the trader; sends `PAYOUT_REJECTED` notification to trader)
 *       List pending via `GET .../payouts?status=PENDING`.
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string, format: uuid }
 *       - in: path
 *         name: payoutId
 *         required: true
 *         schema: { type: string, format: uuid }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [action]
 *             properties:
 *               action: { type: string, enum: [approve, reject] }
 *               bankReference: { type: string }
 *               note: { type: string }
 *           example:
 *             action: approve
 *             bankReference: TXN-99821
 *     responses:
 *       200:
 *         description: Updated payout row + jobPayout balance
 *       400:
 *         description: Not pending / exceeds remaining
 *       404:
 *         description: Payout not found
 */
router.patch(
  '/traders/:id/payouts/:payoutId',
  validate(reviewTraderPayoutSchema),
  controller.reviewPayout
);

/**
 * @swagger
 * /admin/traders/{id}/offers/stats:
 *   get:
 *     summary: Offers tab — KPI cards
 *     description: Totals for trader-owned offers (active / expired / disabled / claims / views / revenue).
 *     tags: ['Admin / Trader Details']
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string, format: uuid }
 *     responses:
 *       200:
 *         description: Offers stats.
 *         content:
 *           application/json:
 *             example:
 *               success: true
 *               message: Trader offers stats retrieved successfully.
 *               data:
 *                 totalOffers: 8
 *                 activeOffers: 3
 *                 expiredOffers: 4
 *                 disabledOffers: 1
 *                 totalClaims: 120
 *                 totalViews: 900
 *                 revenueGenerated: 2450.75
 *       401:
 *         description: Unauthorized.
 *       404:
 *         description: Trader not found.
 */
router.get(
  '/traders/:id/offers/stats',
  validate(traderDetailsIdParamSchema),
  controller.getOffersStats
);

/**
 * @swagger
 * /admin/traders/{id}/offers:
 *   get:
 *     summary: Offers tab — list trader offers
 *     description: |
 *       Paginated trader offers (`offerType=TRADER` only).
 *
 *       **Filters:** `status`, `categoryId`, `search`, `sortBy`, `sortOrder`, `from`, `to`, `page`, `limit`
 *
 *       **Offer statuses:** `ACTIVE`, `EXPIRED`, `DISABLED`
 *     tags: ['Admin / Trader Details']
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string, format: uuid }
 *       - in: query
 *         name: page
 *         schema: { type: integer, default: 1 }
 *       - in: query
 *         name: limit
 *         schema: { type: integer, default: 10 }
 *       - in: query
 *         name: search
 *         schema: { type: string }
 *         description: Search title, offerCode, couponCode
 *       - in: query
 *         name: status
 *         schema: { type: string, enum: [ACTIVE, EXPIRED, DISABLED] }
 *         description: Effective status. `EXPIRED` includes ACTIVE offers whose `validUntil` is in the past; `ACTIVE` excludes them.
 *       - in: query
 *         name: categoryId
 *         schema: { type: string, format: uuid }
 *       - in: query
 *         name: sortBy
 *         description: "Column to sort by (default `createdAt`). Unknown values return 400. `status` = effective status (ACTIVE past validUntil sorts as EXPIRED)."
 *         schema: { type: string, enum: [offerCode, title, couponCode, discountType, discountValue, categoryName, validFrom, validUntil, status, claimsCount, revenueGenerated, viewsCount, createdAt, updatedAt], default: createdAt }
 *       - in: query
 *         name: sortOrder
 *         schema: { type: string, enum: [asc, desc], default: desc }
 *       - in: query
 *         name: from
 *         schema: { type: string, example: '2026-01-01' }
 *       - in: query
 *         name: to
 *         schema: { type: string, example: '2026-12-31' }
 *     responses:
 *       200:
 *         description: Paginated offers list (same shape as admin offers serializer).
 *         content:
 *           application/json:
 *             example:
 *               success: true
 *               message: Trader offers retrieved successfully.
 *               data:
 *                 - id: 0d6b1f6e-0000-4000-8000-000000000060
 *                   offerId: 0d6b1f6e-0000-4000-8000-000000000060
 *                   offerCode: OFF-1004
 *                   offerType: TRADER
 *                   title: 10% off Pest Control
 *                   badgeTag: special_local_promo
 *                   couponCode: PEST10BRISK
 *                   shortDescription: Save on pest control this month
 *                   fullDescription: Valid for residential properties only.
 *                   description: Valid for residential properties only.
 *                   bannerImageUrl: 'https://api.brisk.ie/uploads/offers/pest.jpg'
 *                   discountType: PERCENTAGE
 *                   discountValue: 10
 *                   currencyCode: EUR
 *                   discountLabel: 10% off
 *                   validFrom: '2026-08-01T00:00:00.000Z'
 *                   validUntil: '2026-12-31T23:59:59.000Z'
 *                   status: ACTIVE
 *                   storedStatus: ACTIVE
 *                   claimsCount: 8
 *                   revenueGenerated: 960
 *                   viewsCount: 240
 *                   ctaLabel: Claim Offer
 *                   ctaAction: CLAIM
 *                   createdAt: '2026-07-28T09:00:00.000Z'
 *                   updatedAt: '2026-08-02T12:00:00.000Z'
 *                   createdBy: null
 *                   traderId: 4d5e6f70-0000-4000-8000-000000000030
 *                   trader:
 *                     id: 4d5e6f70-0000-4000-8000-000000000030
 *                     businessName: Byrne Pest Control
 *                     traderType: COMPANY
 *                     fullName: John Byrne
 *                     displayName: Byrne Pest Control
 *                     avgRating: 4.7
 *                     reviewsCount: 23
 *                     topRated: true
 *                     isVerified: true
 *                     yearsExperience: 10
 *                     experienceLabel: 10+ Yrs
 *                     jobsDoneCount: 54
 *                     city: Dublin
 *                     country: Ireland
 *                     location: 'Dublin, Ireland'
 *                     profilePhotoUrl: null
 *                     imageUrl: null
 *                   termsAndConditions: Valid for residential properties only.
 *                   expiresOn: '2026-12-31T23:59:59.000Z'
 *                   categoryLabel: Pest Control
 *                   primaryCategory: { id: e076d231-b0da-46cb-b60d-8aa9fbb8ce26, name: Pest Control, categoryCode: CAT-0007, iconName: pest, iconUrl: 'https://api.brisk.ie/uploads/categories/pest.svg' }
 *                   categories:
 *                     - { id: e076d231-b0da-46cb-b60d-8aa9fbb8ce26, name: Pest Control, categoryCode: CAT-0007, iconName: pest, iconUrl: 'https://api.brisk.ie/uploads/categories/pest.svg' }
 *                   subcategories:
 *                     - { id: 8a44f8fb-1598-40c9-a658-7f3db5748f14, name: Rodent Control, categoryId: e076d231-b0da-46cb-b60d-8aa9fbb8ce26, siteVisitEnabled: false, siteVisitFee: 0, priceEnabled: true, priceEnteredBy: TRADER }
 *                   siteVisitEnabled: false
 *                   priceEnabled: true
 *                   siteVisitFee: 0
 *                   priceEnteredBy: TRADER
 *               meta: { total: 1, page: 1, limit: 10, totalPages: 1 }
 *       400: { $ref: '#/components/responses/AdminListValidationError' }
 *       401: { $ref: '#/components/responses/AdminUnauthorized' }
 *       404:
 *         description: Trader not found.
 */
router.get(
  '/traders/:id/offers',
  validate(traderOffersQuerySchema),
  controller.listOffers
);

export default router;
