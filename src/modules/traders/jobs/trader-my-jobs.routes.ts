import { Router } from 'express';
import { validate } from '../../../middlewares/validate.middleware';
import * as controller from './trader-my-jobs.controller';
import {
  incomingJobIdParamSchema,
  incomingLatestQuerySchema,
  myJobAcceptBodySchema,
  myJobIdParamSchema,
  myJobMaterialBodySchema,
  myJobMaterialIdParamSchema,
  myJobMessageBodySchema,
  myJobProofPhotoBodySchema,
  myJobPartialPaymentBodySchema,
  myJobQuoteBodySchema,
  myJobReviewBodySchema,
  myJobSubmitCompletionBodySchema,
  myJobsListQuerySchema,
} from './trader-my-jobs.validation';
import { rescheduleJobSchema } from '../../jobs/jobs.validation';

const router = Router();

/**
 * @swagger
 * /traders/jobs/mine:
 *   get:
 *     summary: My Jobs list (Active / Completed / Other)
 *     description: |
 *       Filters combine with `tab`. Default order: `updatedAt` desc (unchanged for mobile).
 *       Computed sorts (`quotePrice`, `scheduledDate`, `distanceKm`, `areaName`, `statusLabel`, `flowStatus`, `paymentStatus`)
 *       use the same values shown on the card. Empty values are always listed last.
 *
 *       Example: `GET /traders/jobs/mine?tab=ACTIVE&page=1&limit=10&search=sink&categoryId=3f0f23dd-1c2b-4a5e-9f10-6a7b8c9d0e1f&siteVisit=false&from=2026-09-01&to=2026-09-30&sortBy=scheduledDate&sortOrder=asc`
 *     tags: ['Trader / My Jobs']
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - in: query
 *         name: tab
 *         schema: { type: string, enum: [ACTIVE, COMPLETED, OTHER], default: ACTIVE }
 *         description: |
 *           ACTIVE = in-progress / site-visit / Payment Request Pending / Awaiting Customer Payment.
 *           COMPLETED = paid jobs only (`status=COMPLETED`).
 *           OTHER = cancelled jobs only.
 *       - $ref: '#/components/parameters/TraderPage'
 *       - in: query
 *         name: limit
 *         schema: { type: integer, minimum: 1, default: 20, maximum: 50 }
 *       - in: query
 *         name: search
 *         schema: { type: string, maxLength: 100, example: sink }
 *         description: Matches job ref, title, city, postcode, customer name or category name.
 *       - in: query
 *         name: status
 *         schema: { type: string, enum: [DRAFT, PUBLISHED, QUOTED, ACCEPTED, SCHEDULED, IN_PROGRESS, COMPLETED, CANCELLED, PAYMENT_PENDING] }
 *         description: Job status (combined with `tab`).
 *       - in: query
 *         name: categoryId
 *         schema: { type: string, format: uuid }
 *       - in: query
 *         name: siteVisit
 *         schema: { type: boolean }
 *         description: true = site-visit jobs only, false = jobs without a site visit (same rule as card `siteVisit`).
 *       - $ref: '#/components/parameters/TraderDateFrom'
 *       - $ref: '#/components/parameters/TraderDateTo'
 *       - in: query
 *         name: sortBy
 *         schema:
 *           type: string
 *           enum: [updatedAt, createdAt, jobRef, title, status, customerName, categoryName, quotePrice, scheduledDate, distanceKm, areaName, statusLabel, flowStatus, paymentStatus]
 *           default: updatedAt
 *         description: '`from`/`to` filter on `createdAt` (job posted date).'
 *       - $ref: '#/components/parameters/TraderSortOrder'
 *     responses:
 *       200:
 *         description: Paginated my-jobs cards
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success: { type: boolean }
 *                 message: { type: string }
 *                 data: { $ref: '#/components/schemas/TraderMyJobsList' }
 *             examples:
 *               klarnaPayment:
 *                 summary: Trader job paid via Klarna
 *                 value:
 *                   success: true
 *                   message: My jobs retrieved successfully.
 *                   data:
 *                     tab: ACTIVE
 *                     items:
 *                       - id: 8a8fb0e5-a330-4c62-8e76-a358bd792b84
 *                         jobRef: JOB-1119
 *                         title: Kitchen sink leaking
 *                         status: COMPLETED
 *                         statusBadge: Completed
 *                         statusLabel: Completed
 *                         flowStatus: COMPLETED
 *                         paymentStatus: PAID
 *                         paymentMethod: KLARNA
 *                         paymentMethodLabel: Klarna
 *                         isKlarna: true
 *                         paymentDetails:
 *                           paymentMethod: KLARNA
 *                           paymentMethodLabel: Klarna
 *                           isKlarna: true
 *                           paymentStatus: PAID
 *                           amountPaid: 156
 *                           totalAmount: 156
 *                           currencyCode: EUR
 *                           payments:
 *                             - id: b7c8d9e0-0000-4000-8000-000000000088
 *                               transactionRef: TXN-KLARNA-1119
 *                               stripePaymentIntentId: pi_3KlarnaTrader1119
 *                               method: KLARNA
 *                               paymentMethod: KLARNA
 *                               paymentMethodLabel: Klarna
 *                               isKlarna: true
 *                               amount: 156
 *                               currencyCode: EUR
 *                               status: COMPLETED
 *                               paidAt: '2026-09-18T10:00:00.000Z'
 *                         isPartPayment: false
 *                         isPartialJob: false
 *                         siteVisit: false
 *                         siteVisitRequested: false
 *                         isSiteVisitDone: false
 *                         siteVisitLabel: null
 *                         arrivalStatus: ARRIVED
 *                         siteVisitedBadge: false
 *                         customerName: John Murphy
 *                         customerProfilePhotoUrl: https://cdn.brisk.ie/avatars/john.jpg
 *                         areaName: Dublin
 *                         distanceKm: 4.2
 *                         quotePrice: 120
 *                         paymentSummary:
 *                           baseRate: 120
 *                           materialCost: 0
 *                           materialsTotal: 0
 *                           platformFee: 10
 *                           offerApplied: 0
 *                           siteVisitFee: 0
 *                           vatRate: 20
 *                           vatPercentage: 20
 *                           vatAmount: 26
 *                           totalAmount: 156
 *                           netPayout: 156
 *                         scheduledDate: '2026-09-18T09:00:00.000Z'
 *                         createdAt: '2026-09-10T11:30:00.000Z'
 *                         primaryAction: VIEW_DETAILS
 *                     meta: { total: 1, page: 1, limit: 10, totalPages: 1 }
 *               cardPayment:
 *                 summary: Trader job paid via Credit/Debit Card
 *                 value:
 *                   success: true
 *                   message: My jobs retrieved successfully.
 *                   data:
 *                     tab: ACTIVE
 *                     items:
 *                       - id: 8a8fb0e5-a330-4c62-8e76-a358bd792b85
 *                         jobRef: JOB-1120
 *                         title: Pipe installation
 *                         status: COMPLETED
 *                         statusBadge: Completed
 *                         statusLabel: Completed
 *                         flowStatus: COMPLETED
 *                         paymentStatus: PAID
 *                         paymentMethod: CARD
 *                         paymentMethodLabel: Credit / Debit Card
 *                         isKlarna: false
 *                         paymentDetails:
 *                           paymentMethod: CARD
 *                           paymentMethodLabel: Credit / Debit Card
 *                           isKlarna: false
 *                           paymentStatus: PAID
 *                           amountPaid: 180
 *                           totalAmount: 180
 *                           currencyCode: EUR
 *                           payments:
 *                             - id: b7c8d9e0-0000-4000-8000-000000000089
 *                               transactionRef: TXN-CARD-1120
 *                               stripePaymentIntentId: pi_3CardTrader1120
 *                               method: CARD
 *                               paymentMethod: CARD
 *                               paymentMethodLabel: Credit / Debit Card
 *                               isKlarna: false
 *                               cardBrand: Visa
 *                               cardLast4: '4242'
 *                               amount: 180
 *                               currencyCode: EUR
 *                               status: COMPLETED
 *                               paidAt: '2026-09-19T10:00:00.000Z'
 *                         isPartPayment: false
 *                         isPartialJob: false
 *                         siteVisit: false
 *                         siteVisitRequested: false
 *                         isSiteVisitDone: false
 *                         siteVisitLabel: null
 *                         arrivalStatus: ARRIVED
 *                         siteVisitedBadge: false
 *                         customerName: John Murphy
 *                         customerProfilePhotoUrl: https://cdn.brisk.ie/avatars/john.jpg
 *                         areaName: Dublin
 *                         distanceKm: 4.2
 *                         quotePrice: 150
 *                         paymentSummary:
 *                           baseRate: 150
 *                           materialCost: 0
 *                           materialsTotal: 0
 *                           platformFee: 10
 *                           offerApplied: 0
 *                           siteVisitFee: 0
 *                           vatRate: 20
 *                           vatPercentage: 20
 *                           vatAmount: 20
 *                           totalAmount: 180
 *                           netPayout: 180
 *                         scheduledDate: '2026-09-19T09:00:00.000Z'
 *                         createdAt: '2026-09-11T11:30:00.000Z'
 *                         primaryAction: VIEW_DETAILS
 *                     meta: { total: 1, page: 1, limit: 10, totalPages: 1 }
 *       400:
 *         $ref: '#/components/responses/TraderListValidationError'
 *       401:
 *         $ref: '#/components/responses/TraderUnauthorized'
 *       403:
 *         $ref: '#/components/responses/TraderForbidden'
 */
router.get('/mine', validate(myJobsListQuerySchema), controller.listMyJobs);

/**
 * @swagger
 * /traders/jobs/incoming/latest:
 *   get:
 *     summary: Latest customer-accepted quotation awaiting my confirmation (bottom sheet)
 *     description: |
 *       Bottom sheet (Kitchen Sink Leak style) is opened by socket event **`job:accept`**
 *       (same payload) when a customer accepts this trader's quotation. Call this on app
 *       launch / reconnect to re-open a sheet that was missed. `null` when nothing is waiting.
 *       Notification tap (`QUOTE_ACCEPTED`) → `GET /traders/jobs/incoming/{jobId}` for that exact job.
 *       New marketplace jobs (`job:created` / `job:published`) must NOT open this sheet —
 *       they only refresh Discover.
 *
 *       **View & Accept:** `POST /traders/jobs/incoming/{id}/accept` → job moves to My Jobs ACTIVE
 *       **Decline:** `POST /traders/jobs/incoming/{id}/decline`
 *       Close the sheet on `job:accept_cancelled` (customer picked another trader).
 *
 *       Fields: `jobId`, `quoteId`, `title`, `description` (note), `distanceKm`, `distanceMiles`,
 *       `charges` (accepted quote amount), `currencyCode`, `currencySymbol`,
 *       `customer{fullName, profileImage, isVerifiedCustomer}`, `actions`, `acceptedAt`.
 *
 *       **Distance:** pass the same `lat`/`lng` as Discover so `distanceKm` matches the Discover card.
 *       If omitted, uses the trader's last Discover device GPS (48h), then service centre.
 *       (Wrong service-centre pins — e.g. India while testing near the job — caused ~13000 km.)
 *     tags: ['Trader / My Jobs']
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - in: query
 *         name: lat
 *         schema: { type: string }
 *         description: Device latitude (same as Discover)
 *       - in: query
 *         name: lng
 *         schema: { type: string }
 *         description: Device longitude (same as Discover)
 *     responses:
 *       200:
 *         description: Incoming job payload or null
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success: { type: boolean, example: true }
 *                 message: { type: string }
 *                 data:
 *                   type: array
 *                   items:
 *                     $ref: '#/components/schemas/TraderIncomingJob'
 *             example:
 *               success: true
 *               message: Incoming jobs retrieved successfully.
 *               data:
 *                 - id: 0100839a-7364-4d00-9323-a2b6e44d81bc
 *                   jobId: 0100839a-7364-4d00-9323-a2b6e44d81bc
 *                   quoteId: 6c6f92ce-1da9-401b-8722-95ccac9f8dd2
 *                   jobRef: BRK-1042
 *                   title: Kitchen Sink Leak
 *                   description: Water leaking under the sink, needs urgent fix.
 *                   distanceKm: 2.4
 *                   distanceMiles: 1.5
 *                   charges: 120
 *                   quoteAmount: 120
 *                   currencyCode: EUR
 *                   currencySymbol: €
 *                   customer: { fullName: Sarah Jenkins, profileImage: null, isVerifiedCustomer: true }
 *                   actions: { canAccept: true, canDecline: true }
 *                   assignmentStatus: CUSTOMER_ACCEPTED
 *                   isSiteVisit: false
 *                   areaName: Dublin
 *                   latitude: 53.36
 *                   longitude: -6.25
 *                   createdAt: '2026-10-02T09:00:00.000Z'
 *                   acceptedAt: '2026-10-02T10:15:00.000Z'
 */
router.get('/incoming/latest', validate(incomingLatestQuerySchema), controller.getIncomingLatest);

/**
 * @swagger
 * /traders/jobs/incoming/{id}:
 *   get:
 *     summary: Re-open the accepted-quotation bottom sheet for one job (notification tap)
 *     description: |
 *       Second way to open the same sheet as socket **`job:accept`** — e.g. several events arrived
 *       at once and the live popup was missed. Call it when the trader taps a **`QUOTE_ACCEPTED`**
 *       notification (FCM push `data.type` or inbox row `type`), using `data.jobId` (`data.quoteId` also works).
 *
 *       Same payload as `GET /traders/jobs/incoming/latest`. `data: null` when the job is no longer
 *       waiting for this trader (already accepted / declined, customer picked another trader or
 *       cancelled) — then open `GET /traders/jobs/mine/{jobId}` or show the message instead.
 *
 *       Pass `lat`/`lng` (same as Discover) so the DISTANCE card matches Discover.
 *     tags: ['Trader / My Jobs']
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         description: Job id from the notification (`data.jobId`); the quote id is accepted too.
 *         schema: { type: string, format: uuid }
 *       - in: query
 *         name: lat
 *         schema: { type: string }
 *         description: Device latitude (same as Discover)
 *       - in: query
 *         name: lng
 *         schema: { type: string }
 *         description: Device longitude (same as Discover)
 *     responses:
 *       200:
 *         description: Incoming job payload, or null when no longer waiting
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success: { type: boolean, example: true }
 *                 message: { type: string }
 *                 data:
 *                   $ref: '#/components/schemas/TraderIncomingJob'
 *             examples:
 *               waiting:
 *                 value: { success: true, message: Incoming job retrieved successfully., data: { jobId: 0100839a-7364-4d00-9323-a2b6e44d81bc, quoteId: 6c6f92ce-1da9-401b-8722-95ccac9f8dd2, title: Kitchen Sink Leak, charges: 120, currencySymbol: €, actions: { canAccept: true, canDecline: true } } }
 *               notWaiting:
 *                 value: { success: true, message: This job is no longer waiting for your confirmation., data: null }
 *       400:
 *         description: Invalid id
 *       401:
 *         description: Unauthorized
 */
router.get('/incoming/:id', validate(incomingJobIdParamSchema), controller.getIncomingJob);

/**
 * @swagger
 * /traders/jobs/incoming/{id}/accept:
 *   post:
 *     summary: View & Accept — confirm customer-accepted job (moves to My Jobs ACTIVE)
 *     description: |
 *       Call when the trader taps **View & Accept** on the `job:accept` sheet (`id` = `jobId`).
 *
 *       **What happens**
 *       - Job is assigned to this trader → `ACCEPTED` (or `SCHEDULED` when the job has a date).
 *       - Booking is created, other open quotations are rejected, pending site visit is confirmed.
 *       - Job appears in `GET /traders/jobs/mine?tab=ACTIVE`.
 *       - Customer receives socket `job:status_changed` + inbox notification `JOB_STATUS_CHANGED` ("Job confirmed").
 *
 *       **Safe to retry** — returns 200 again if the job is already assigned to this trader.
 *       Same result as `POST /traders/jobs/mine/{id}/accept` for a customer-accepted quote.
 *
 *       Response `data` = same payload as `GET /traders/jobs/mine/{id}` (open My Job detail).
 *
 *       **404 `NO_ACCEPTED_QUOTE`** → close the sheet: the customer switched to another trader,
 *       cancelled the job, or never accepted this quote.
 *     tags: ['Trader / My Jobs']
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         description: Job id (`jobId` from the job:accept sheet)
 *         schema: { type: string, format: uuid }
 *     responses:
 *       200:
 *         description: My Job detail (now ACTIVE)
 *         content:
 *           application/json:
 *             example:
 *               success: true
 *               message: Job accepted. It is now in your active jobs.
 *               data:
 *                 id: 0100839a-7364-4d00-9323-a2b6e44d81bc
 *                 jobRef: BRK-1042
 *                 title: Kitchen Sink Leak
 *                 status: ACCEPTED
 *                 '...': Same fields as GET /traders/jobs/mine/{id}
 *       404:
 *         description: Nothing waiting for this trader on this job — close the sheet.
 *         content:
 *           application/json:
 *             example:
 *               success: false
 *               message: This job is no longer waiting for your confirmation.
 *               data: { code: NO_ACCEPTED_QUOTE }
 *       409:
 *         description: Job already assigned to another trader.
 *         content:
 *           application/json:
 *             example:
 *               success: false
 *               message: Job is already assigned to another trader.
 */
router.post(
  '/incoming/:id/accept',
  validate(incomingJobIdParamSchema),
  controller.acceptIncomingJob
);

/**
 * @swagger
 * /traders/jobs/incoming/{id}/decline:
 *   post:
 *     summary: Decline customer-accepted job
 *     description: |
 *       Trader taps **Decline** on the `job:accept` sheet (`id` = `jobId`).
 *
 *       **What happens**
 *       - This trader's quotation → `REJECTED`; job stays open (not assigned).
 *       - Customer receives socket `job:declined` + inbox notification `JOB_DECLINED`
 *         and can accept another trader's quotation.
 *       - Trader can still send a new quotation later from Discover.
 *
 *       **404 `NO_ACCEPTED_QUOTE`** → close the sheet (customer switched trader / cancelled).
 *     tags: ['Trader / My Jobs']
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         description: Job id (`jobId` from the job:accept sheet)
 *         schema: { type: string, format: uuid }
 *     responses:
 *       200:
 *         description: Declined
 *         content:
 *           application/json:
 *             example:
 *               success: true
 *               message: Job declined. The customer has been notified.
 *               data:
 *                 jobId: 0100839a-7364-4d00-9323-a2b6e44d81bc
 *                 quoteId: 6c6f92ce-1da9-401b-8722-95ccac9f8dd2
 *                 declined: true
 *       404:
 *         description: Nothing waiting for this trader on this job — close the sheet.
 *         content:
 *           application/json:
 *             example:
 *               success: false
 *               message: This job is no longer waiting for your confirmation.
 *               data: { code: NO_ACCEPTED_QUOTE }
 */
router.post(
  '/incoming/:id/decline',
  validate(incomingJobIdParamSchema),
  controller.declineIncomingJob
);

/**
 * @swagger
 * /traders/jobs/mine/{id}:
 *   get:
 *     summary: My Job detail
 *     description: |
 *       Full Job Details payload for the logged-in trader.
 *
 *       **Site visit done flag:**
 *       - Top-level `isSiteVisitDone` — `true` only after trader completes site visit (`visit.status=COMPLETED`)
 *       - Also on `siteVisit.isSiteVisitDone` + `siteVisit.completedAt`
 *       - `isSiteVisit` / `siteVisit.isSiteVisit` = this job is a site-visit job (may still be pending)
 *     tags: ['Trader / My Jobs']
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string, format: uuid }
 *     responses:
 *       200:
 *         description: Full my-job detail payload (includes isSiteVisitDone)
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success: { type: boolean, example: true }
 *                 message: { type: string, example: Job details retrieved successfully. }
 *                 data: { $ref: '#/components/schemas/TraderMyJobDetail' }
 *             examples:
 *               klarnaPayment:
 *                 summary: Trader job detail paid via Klarna
 *                 value:
 *                   success: true
 *                   message: Job details retrieved successfully.
 *                   data:
 *                     id: 8a8fb0e5-a330-4c62-8e76-a358bd792b84
 *                     jobRef: JOB-1119
 *                     title: Kitchen sink leaking
 *                     description: Water leaking under the kitchen sink since yesterday.
 *                     status: COMPLETED
 *                     statusBadge: Completed
 *                     statusLabel: Completed
 *                     flowStatus: COMPLETED
 *                     paymentStatus: PAID
 *                     paymentMethod: KLARNA
 *                     paymentMethodLabel: Klarna
 *                     isKlarna: true
 *                     paymentDetails:
 *                       paymentMethod: KLARNA
 *                       paymentMethodLabel: Klarna
 *                       isKlarna: true
 *                       paymentStatus: PAID
 *                       paidAt: '2026-07-29T13:00:00.000Z'
 *                       transactionRef: TXN-KLARNA-1119
 *                       cardBrand: null
 *                       cardLast4: null
 *                       amountPaid: 1500
 *                       totalAmount: 1500
 *                       currencyCode: EUR
 *                       payments:
 *                         - id: b1718293-0000-4000-8000-000000000070
 *                           transactionRef: TXN-KLARNA-1119
 *                           stripePaymentIntentId: pi_3KlarnaTrader1119
 *                           method: KLARNA
 *                           paymentMethod: KLARNA
 *                           paymentMethodLabel: Klarna
 *                           isKlarna: true
 *                           amount: 1500
 *                           currencyCode: EUR
 *                           status: COMPLETED
 *                           paidAt: '2026-07-29T13:00:00.000Z'
 *                     customer:
 *                       id: 1f2e3d4c-0000-4000-8000-000000000001
 *                       fullName: John Murphy
 *                       name: John Murphy
 *                       phoneNumber: '+353871234567'
 *                     quotePrice: 1500
 *                     scheduledDate: '2026-07-29T00:00:00.000Z'
 *                     createdAt: '2026-07-20T10:00:00.000Z'
 *               cardPayment:
 *                 summary: Trader job detail paid via Card
 *                 value:
 *                   success: true
 *                   message: Job details retrieved successfully.
 *                   data:
 *                     id: 8a8fb0e5-a330-4c62-8e76-a358bd792b85
 *                     jobRef: JOB-1120
 *                     title: Electrical fuse replacement
 *                     description: Fuse blown in utility room.
 *                     status: COMPLETED
 *                     statusBadge: Completed
 *                     statusLabel: Completed
 *                     flowStatus: COMPLETED
 *                     paymentStatus: PAID
 *                     paymentMethod: CARD
 *                     paymentMethodLabel: Credit / Debit Card
 *                     isKlarna: false
 *                     paymentDetails:
 *                       paymentMethod: CARD
 *                       paymentMethodLabel: Credit / Debit Card
 *                       isKlarna: false
 *                       paymentStatus: PAID
 *                       paidAt: '2026-07-29T13:00:00.000Z'
 *                       transactionRef: TXN-CARD-1120
 *                       cardBrand: Visa
 *                       cardLast4: '4242'
 *                       amountPaid: 250
 *                       totalAmount: 250
 *                       currencyCode: EUR
 *                       payments:
 *                         - id: b1718293-0000-4000-8000-000000000072
 *                           transactionRef: TXN-CARD-1120
 *                           stripePaymentIntentId: pi_3CardTrader1120
 *                           method: CARD
 *                           paymentMethod: CARD
 *                           paymentMethodLabel: Credit / Debit Card
 *                           isKlarna: false
 *                           amount: 250
 *                           currencyCode: EUR
 *                           status: COMPLETED
 *                           paidAt: '2026-07-29T13:00:00.000Z'
 *                     customer:
 *                       id: 1f2e3d4c-0000-4000-8000-000000000001
 *                       fullName: John Murphy
 *                       name: John Murphy
 *                       phoneNumber: '+353871234567'
 *                     quotePrice: 250
 *                     scheduledDate: '2026-07-29T00:00:00.000Z'
 *                     createdAt: '2026-07-20T10:00:00.000Z'
 *       404:
 *         description: Job not found
 */
router.get('/mine/:id', validate(myJobIdParamSchema), controller.getMyJobDetail);

/**
 * @swagger
 * /traders/jobs/mine/{id}/process:
 *   get:
 *     summary: Process / in-progress job screen detail
 *     tags: ['Trader / My Jobs']
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string, format: uuid }
 *     responses:
 *       200:
 *         description: Active process payload (materials items, proof, canFinish, arrivalStatus)
 *       400:
 *         description: Job not in active process state
 */
router.get('/mine/:id/process', validate(myJobIdParamSchema), controller.getProcessJobDetail);

/**
 * @swagger
 * /traders/jobs/mine/{id}/completed:
 *   get:
 *     summary: Completed job history screen detail
 *     tags: ['Trader / My Jobs']
 *     security: [{ bearerAuth: [] }]
 *     description: |
 *       **Only after the customer has paid** (`job.status=COMPLETED`).
 *
 *       After trader finishes work + requests payment, the job stays on **Active** as
 *       `PAYMENT_PENDING` / `flowStatus=AWAITING_PAYMENT` until the customer pays.
 *       Do **not** call this endpoint yet — use `GET /traders/jobs/mine/{id}` instead.
 *
 *       Includes `previousPayments` — full installment list (same shape as part-payment-history).
 *       Image fields:
 *       - `customerPhotos` — images the customer attached when creating the job (`[]` if none)
 *       - `completionPhotos` — trader work-proof images from Job Progress submit (`[]` if none)
 *       Rating fields:
 *       - `review` / `ratingStatus` / `hasReview` = **customer → trader** (what the customer rated you)
 *       - `canReview` = true when you can still rate the customer (`POST .../review`)
 *       - `myReview` = **trader → customer** (null until you submit)
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string, format: uuid }
 *     responses:
 *       200:
 *         description: |
 *           Completed job outcome (review, photos, paymentSummary, invoice,
 *           previousPayments full list).
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success: { type: boolean }
 *                 data:
 *                   type: object
 *                   properties:
 *                     netPayout:
 *                       type: string
 *                       example: '£ 300.00'
 *                       description: Global field for Net Payout amount formatted with currency
 *                     paymentSummaryList:
 *                       type: array
 *                       description: Line-item breakdown list without Net Payout
 *                       items:
 *                         type: object
 *                         properties:
 *                           label: { type: string, example: 'Service Fee' }
 *                           amount: { type: string, example: '£ 300.00' }
 *                     previousPayments:
 *                       type: array
 *                       description: All part-payment history items (same shape as part-payment-history)
 *                       items:
 *                         type: object
 *                         properties:
 *                           id: { type: string, example: TXN-A1B2C3 }
 *                           title: { type: string, example: Initial Deposit }
 *                           amount: { type: number, example: 481.5 }
 *                           amountLabel: { type: string, example: '€ 481.50' }
 *                           currencyCode: { type: string, example: EUR }
 *                           currencySymbol: { type: string, example: € }
 *                           paymentDate: { type: string, format: date-time }
 *                           formattedPaymentDate: { type: string, example: 'Jul 10, 2026 • 2:30 PM' }
 *                           status: { type: string, example: PAID }
 *                           statusLabel: { type: string, example: 'Paid • Jul 10, 2026' }
 *                           transactionId: { type: string, example: TXN-A1B2C3 }
 *                     previousPaymentsTotal: { type: integer, example: 5 }
 *                     customerPhotos:
 *                       type: array
 *                       description: Images the customer attached when creating the job
 *                       items: { type: string }
 *                       example: ['https://api.brisk.ie/uploads/files/job_photo/customer/photo-1.jpg']
 *                     completionPhotos:
 *                       type: array
 *                       description: Trader work-proof images
 *                       items: { type: string }
 *                       example: ['https://api.brisk.ie/uploads/files/job_proof/trader/proof-1.jpg']
 *       400:
 *         description: |
 *           Not paid yet — `code=JOB_AWAITING_CUSTOMER_PAYMENT` when work finished and payment
 *           requested (`PAYMENT_PENDING`). Stay on Active; use GET /traders/jobs/mine/{id}.
 */
router.get('/mine/:id/completed', validate(myJobIdParamSchema), controller.getCompletedJobDetail);

/**
 * @swagger
 * /traders/jobs/mine/{id}/review:
 *   post:
 *     summary: Rate the customer (mutual reviews)
 *     tags: ['Trader / My Jobs']
 *     security: [{ bearerAuth: [] }]
 *     description: |
 *       Trader rates the customer after the job is finished (same body as customer
 *       `POST /jobs/{id}/review`). One submit per job.
 *       When `canReview` is true on list / detail / completed / payment-request, call this.
 *     parameters:
 *       - { in: path, name: id, required: true, schema: { type: string, format: uuid }, description: jobId }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [rating]
 *             properties:
 *               rating: { type: integer, minimum: 1, maximum: 5, example: 5 }
 *               tags: { type: array, items: { type: string }, example: [Friendly, Clear brief] }
 *               comment: { type: string, example: Great customer, clear instructions. }
 *     responses:
 *       201:
 *         description: Review saved
 *         content:
 *           application/json:
 *             example:
 *               success: true
 *               message: Thank you! Your review has been submitted.
 *               data:
 *                 reviewId: 0b1c2d3e-0000-4000-8000-000000000002
 *                 jobId: b8499d07-e1c9-4009-b774-82d6690e015b
 *                 rating: 5
 *                 tags: [Friendly]
 *                 comment: Great customer
 *                 customer: { id: adabc55c-6d7d-4b12-8597-6d26366c26bf, avgRating: 4.8, reviewsCount: 3 }
 *                 myReview: { rating: 5, tags: [Friendly], comment: Great customer, createdAt: '2026-10-20T12:00:00.000Z' }
 *       400: { description: Job not finished, cancelled, or no booking }
 *       409: { description: Already reviewed }
 */
router.post(
  '/mine/:id/review',
  validate(myJobReviewBodySchema),
  controller.submitCustomerReview
);

/**
 * @swagger
 * /traders/jobs/mine/{id}/cancelled:
 *   get:
 *     summary: Cancelled job history screen detail
 *     tags: ['Trader / My Jobs']
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string, format: uuid }
 *     responses:
 *       200:
 *         description: Cancelled job outcome (same shape as completed)
 *       400:
 *         description: Job is not cancelled
 */
router.get('/mine/:id/cancelled', validate(myJobIdParamSchema), controller.getCancelledJobDetail);

/**
 * @swagger
 * /traders/jobs/mine/{id}/arrive:
 *   post:
 *     summary: Mark arrived on site
 *     tags: ['Trader / My Jobs']
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string, format: uuid }
 *     responses:
 *       200:
 *         description: Arrival recorded; job IN_PROGRESS
 *       400:
 *         description: No booking
 *       409:
 *         description: Already arrived or finished
 */
router.post('/mine/:id/arrive', validate(myJobIdParamSchema), controller.arriveAtJob);

/**
 * @swagger
 * /traders/jobs/mine/{id}/finish:
 *   post:
 *     summary: Finish job
 *     description: |
 *       Marks the work finished. Job becomes `PAYMENT_PENDING` with `flowStatus=PAYMENT_REQUEST_PENDING`
 *       until the trader calls `POST .../request-payment` (does **not** auto-create FULL_JOB).
 *       `COMPLETED` only if already fully paid (e.g. Direct Trader upfront).
 *     tags: ['Trader / My Jobs']
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string, format: uuid }
 *     responses:
 *       200:
 *         description: Job completed
 *       400:
 *         description: Must arrive first
 *       409:
 *         description: Already finished
 */
router.post('/mine/:id/finish', validate(myJobIdParamSchema), controller.finishJob);

/**
 * @swagger
 * /traders/jobs/mine/{id}/submit:
 *   post:
 *     summary: Submit job proof + finish (Job Progress → Submit & Next)
 *     tags: ['Trader / My Jobs']
 *     security: [{ bearerAuth: [] }]
 *     description: |
 *       **Mobile screen:** Job Progress (materials + Job Proof + **Submit & Next**).
 *
 *       Single API for Submit & Next — saves work-proof photo URL(s) and marks the job completed.
 *       Prefer this over calling `POST .../proof-photos` then `POST .../finish` separately.
 *
 *       **Client flow:**
 *       1. User picks image(s) on device
 *       2. Upload file(s) via `POST /uploads` → get URL(s)
 *       3. On Submit & Next → call this endpoint once with those URL(s)
 *
 *       Body accepts either `photoUrl` (single) or `photoUrls` (array). At least one is required.
 *
 *       **`isPartPayment`:**
 *       - `false` → Mark as Finished: save proof + finish job. Job stays trader ACTIVE as
 *         `PAYMENT_REQUEST_PENDING` until `POST .../request-payment` (does **not** auto-create FULL_JOB).
 *         Customer sees timeline **Work Completed** and cannot cancel; **Payment Pending** only after request.
 *       - `true` → Partial path: save proof only; job stays ACTIVE → then call
 *         `POST .../request-partial-payment` with `amount` + `description`
 *         (images already on Submit screen; Partial Payment screen needs no upload)
 *
 *       Response includes `paymentStatus`, `flowStatus`, `isPartPayment`, `nextStep` for screen routing.
 *
 *       **Response** is shaped for the Payment Request screen (no extra GET needed):
 *       `id`, `jobRef`, `title`, `completedAt`, `location.fullAddress`, `paymentSummary`, `paymentStatus`, `flowStatus=PAYMENT_REQUEST_PENDING`, `primaryAction=REQUEST_PAYMENT`.
 *
 *       `paymentStatus` is a **string** (not boolean) for future part-payment support, e.g.
 *       `UNPAID` | `PENDING` | `PARTIALLY_PAID` | `PAID` | `FAILED` | `REFUNDED` | `CANCELLED`.
 *       After submit (before payment request) it is typically `UNPAID`.
 *       `flowStatus` on list/detail also returns `PARTIAL_PAYMENT_PENDING` / `PARTIALLY_PAID` after part payment.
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
 *             properties:
 *               photoUrl: { type: string, format: uri, description: Single proof image URL }
 *               photoUrls:
 *                 type: array
 *                 items: { type: string, format: uri }
 *                 description: One or more proof image URLs
 *               isPartPayment:
 *                 type: boolean
 *                 default: false
 *                 description: false = finish job; true = save proof only then use request-partial-payment
 *           examples:
 *             markFinished:
 *               value:
 *                 photoUrls:
 *                   - https://api.brisk.ie/uploads/files/job_proof/a.jpg
 *                 isPartPayment: false
 *             partialProofOnly:
 *               value:
 *                 photoUrls:
 *                   - https://api.brisk.ie/uploads/files/job_proof/a.jpg
 *                 isPartPayment: true
 *             single:
 *               value:
 *                 photoUrl: https://api.brisk.ie/uploads/files/job_proof/example.jpg
 *                 isPartPayment: false
 *     responses:
 *       200:
 *         description: Proof saved. Finished (false) or ready for partial request (true).
 *         content:
 *           application/json:
 *             example:
 *               success: true
 *               message: Proof uploaded successfully
 *               data:
 *                 id: uuid
 *                 jobRef: BRK-99281
 *                 title: Emergency Pipe Repair
 *                 completedAt: '2026-10-24T14:30:00.000Z'
 *                 location:
 *                   fullAddress: 24 Windsor Terrace, SE1 7PB
 *                 paymentSummary:
 *                   baseRate: 120
 *                   materialCost: 0
 *                   platformFee: 10
 *                   offerApplied: 0
 *                   vatRate: 20
 *                   vatAmount: 26
 *                   totalAmount: 156
 *                 paymentStatus: UNPAID
 *                 flowStatus: COMPLETED
 *                 isPartPayment: false
 *       400:
 *         description: Missing photos, not arrived, or cancelled
 *       409:
 *         description: Already finished
 */
router.post(
  '/mine/:id/submit',
  validate(myJobSubmitCompletionBodySchema),
  controller.submitJobCompletion
);

/**
 * @swagger
 * /traders/jobs/mine/{id}/quotes:
 *   post:
 *     summary: Unified Submit Quote / Site Visit (Only Quote, Only Site Visit, Site Visit + Quote)
 *     tags: ['Trader / My Jobs']
 *     security: [{ bearerAuth: [] }]
 *     description: |
 *       Unified endpoint handling all three trader submission options:
 *       1. **Only Quotation** (`isSiteVisitRequired: false`, `amount` required)
 *       2. **Only Site Visit** (`isSiteVisitRequired: true`, `amount: null`/omitted, 1–3 `slots` required; sets job status `QUOTED`)
 *       3. **Site Visit + Quotation** (`isSiteVisitRequired: true`, `amount` required, 1–3 `slots` required)
 *       `siteVisitFee` is automatically resolved from Brisk Admin configuration (never sent by client).
 *       Discover alias: `POST /traders/jobs/discover/{id}/quotes`
 *       After customer accept: FULL quotes stay locked (`QUOTE_ALREADY_ACCEPTED`).
 *       MILESTONE quotes may still edit unpaid milestones and add new ones until the job is completed.
 *       Paid milestones and unpaid milestones with a sent payment request stay locked.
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
 *             $ref: '#/components/schemas/TraderQuoteRequestBody'
 *           examples:
 *             onlyQuote:
 *               summary: Case 1 — Only Quotation
 *               value:
 *                 isSiteVisitRequired: false
 *                 amount: 150
 *                 notes: Includes parts and labour
 *             onlySiteVisit:
 *               summary: Case 2 — Only Site Visit
 *               value:
 *                 isSiteVisitRequired: true
 *                 amount: null
 *                 slots:
 *                   - { date: '2026-12-10', timeSlot: MORNING }
 *                   - { date: '2026-12-11', timeSlot: AFTERNOON }
 *             siteVisitAndQuote:
 *               summary: Case 3 — Site Visit + Quotation
 *               value:
 *                 isSiteVisitRequired: true
 *                 amount: 150
 *                 slots:
 *                   - { date: '2026-12-10', timeSlot: MORNING }
 *     responses:
 *       200:
 *         description: Quote and/or Site Visit submitted successfully
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success: { type: boolean, example: true }
 *                 message: { type: string }
 *                 data: { $ref: '#/components/schemas/TraderQuoteResponse' }
 *             example:
 *               success: true
 *               message: Quote submitted successfully.
 *               data:
 *                 id: a1b2c3d4-e5f6-7890-abcd-ef1234567890
 *                 quoteId: a1b2c3d4-e5f6-7890-abcd-ef1234567890
 *                 siteVisitId: b2c3d4e5-f6a7-8901-bcde-f12345678901
 *                 jobId: 8a8fb0e5-a330-4c62-8e76-a358bd792b84
 *                 isSiteVisitRequired: true
 *                 isSiteVisit: true
 *                 siteVisitFee: 30
 *                 amount: 150
 *                 slots:
 *                   - { id: '...', date: '2026-12-10', timeSlot: MORNING, startTime: '08:00', endTime: '12:00', isSelected: false }
 *                 jobStatus: QUOTED
 *                 hasSubmittedQuote: true
 *                 canUpdateQuote: true
 *                 canSubmitQuote: false
 *                 isWaitingForCustomerConfirmation: true
 *       400:
 *         description: Validation error (missing slots when isSiteVisitRequired=true, >3 slots, or missing amount when isSiteVisitRequired=false)
 *       404:
 *         description: Job not found or no longer available for quoting
 *       409:
 *         description: Job already assigned to another trader
 */
router.post('/mine/:id/quotes', validate(myJobQuoteBodySchema), controller.upsertQuote);

/**
 * @swagger
 * /traders/jobs/mine/{id}/accept:
 *   post:
 *     summary: Request job (marketplace), confirm customer-accepted quote, or confirm Direct Trader job
 *     tags: ['Trader / My Jobs']
 *     security: [{ bearerAuth: [] }]
 *     description: |
 *       - **Customer already accepted this trader's quote:** same as
 *         `POST /traders/jobs/incoming/{id}/accept` (View & Accept) → job ACTIVE, returns My Job detail.
 *       - **Marketplace (PUBLISHED, unassigned), not accepted yet:** same as
 *         `POST /traders/jobs/discover/{id}/request` — waiting for customer; does NOT assign trader.
 *         Prefer the Discover request endpoint from Job Details.
 *       - **Already-assigned Direct Trader job:** ensures booking / ACCEPTED state.
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string, format: uuid }
 *     requestBody:
 *       required: false
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               amount: { type: number }
 *     responses:
 *       200:
 *         description: Job accepted; booking ensured
 *       409:
 *         description: Assigned to another trader
 */
router.post('/mine/:id/accept', validate(myJobAcceptBodySchema), controller.acceptJob);

/**
 * @swagger
 * /traders/jobs/mine/{id}/materials:
 *   get:
 *     summary: List job materials
 *     tags: ['Trader / My Jobs']
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string, format: uuid }
 *     responses:
 *       200:
 *         description: Materials list with running total
 *   post:
 *     summary: Add material / part
 *     tags: ['Trader / My Jobs']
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
 *             required: [name, price]
 *             properties:
 *               name: { type: string }
 *               detail: { type: string }
 *               price: { type: number }
 *               photoUrl: { type: string, format: uri }
 *     responses:
 *       201:
 *         description: Material added
 */
router.get('/mine/:id/materials', validate(myJobIdParamSchema), controller.listMaterials);
router.post('/mine/:id/materials', validate(myJobMaterialBodySchema), controller.addMaterial);

/**
 * @swagger
 * /traders/jobs/mine/{id}/materials/{materialId}:
 *   delete:
 *     summary: Delete a material
 *     tags: ['Trader / My Jobs']
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string, format: uuid }
 *       - in: path
 *         name: materialId
 *         required: true
 *         schema: { type: string, format: uuid }
 *     responses:
 *       200:
 *         description: Material removed
 *       400:
 *         description: Material payment is already done, so this material cannot be deleted.
 *       404:
 *         description: Material not found
 */
router.delete(
  '/mine/:id/materials/:materialId',
  validate(myJobMaterialIdParamSchema),
  controller.deleteMaterial
);

/**
 * @swagger
 * /traders/jobs/mine/{id}/proof-photos:
 *   post:
 *     summary: Upload proof photo URL
 *     tags: ['Trader / My Jobs']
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
 *             required: [photoUrl]
 *             properties:
 *               photoUrl: { type: string, format: uri }
 *     responses:
 *       201:
 *         description: Proof photo created
 */
router.post(
  '/mine/:id/proof-photos',
  validate(myJobProofPhotoBodySchema),
  controller.addProofPhoto
);

/**
 * @swagger
 * /traders/jobs/mine/{id}/messages:
 *   get:
 *     summary: List negotiation messages
 *     tags: ['Trader / My Jobs']
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string, format: uuid }
 *     responses:
 *       200:
 *         description: Chat messages
 *   post:
 *     summary: Send negotiation message
 *     tags: ['Trader / My Jobs']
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
 *             required: [message]
 *             properties:
 *               message: { type: string }
 *     responses:
 *       201:
 *         description: Message sent
 */
router.get('/mine/:id/messages', validate(myJobIdParamSchema), controller.listMessages);
router.post('/mine/:id/messages', validate(myJobMessageBodySchema), controller.sendMessage);

/**
 * @swagger
 * /traders/jobs/mine/{id}/payment-request:
 *   get:
 *     summary: Payment Request screen details (re-open after Submit / app relaunch)
 *     tags: ['Trader / My Jobs']
 *     security: [{ bearerAuth: [] }]
 *     description: |
 *       Use when trader already submitted proof (`POST .../submit`), closed the app,
 *       then opens the job again → Payment Request screen.
 *
 *       Flat `data` shape for mobile (no nested `location` / `paymentSummary`):
 *       `fullAddress`, `totalAmount`, `currency_symbol`, `currency_code`,
 *       `paymentDetails[]` (`label`, `amount`, `currency_*`, optional `percentage`),
 *       `paymentStatus`, `isPartPayment`, `canRequestPayment`, `primaryAction`,
 *       `invoiceId`, `invoiceUrl`, plus job status fields.
 *
 *       Same core shape as `POST /traders/jobs/mine/{id}/submit` (submit also adds
 *       `proofPhotosAdded`, `nextStep`, `isPartialJob`).
 *
 *       Success screen data comes from `POST .../request-payment` (not this GET).
 *
 *       Alias: `GET /traders/jobs/mine/{id}/payment-summary`
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string, format: uuid }
 *     responses:
 *       200:
 *         description: Flat Payment Request screen payload
 *       400:
 *         description: Job not finished / cancelled
 */
router.get(
  '/mine/:id/payment-request',
  validate(myJobIdParamSchema),
  controller.getPaymentRequestScreen
);

/**
 * @swagger
 * /traders/jobs/mine/{id}/payment-summary:
 *   get:
 *     summary: Payment Request screen details (alias of payment-request)
 *     tags: ['Trader / My Jobs']
 *     security: [{ bearerAuth: [] }]
 *     description: Same response as GET /traders/jobs/mine/{id}/payment-request
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string, format: uuid }
 *     responses:
 *       200:
 *         description: Fee breakdown / payment request payload
 */
router.get(
  '/mine/:id/payment-summary',
  validate(myJobIdParamSchema),
  controller.getPaymentSummary
);

/**
 * @swagger
 * /traders/jobs/mine/{id}/request-payment:
 *   post:
 *     summary: Request full job payment
 *     tags: ['Trader / My Jobs']
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string, format: uuid }
 *     responses:
 *       200:
 *         description: |
 *           FULL jobs: creates the FULL_JOB payment request + invoice.
 *           Milestone jobs with unpaid stages: sends the next milestone request
 *           (same current Request Payment screen). Idempotent if that milestone
 *           request is already pending, or if a FULL_JOB request already exists.
 *         content:
 *           application/json:
 *             example:
 *               success: true
 *               message: Payment request sent successfully.
 *               data:
 *                 paymentRequestId: 8219c2d6-063f-41a7-95fc-24e68b26bc85
 *                 invoiceId: 559955d3-bf76-441e-a837-abae8e5dd0cd
 *                 jobRef: JOB-E1CF
 *                 serviceCharge: 1500
 *                 materialsTotal: 500
 *                 siteVisitFee: 30
 *                 platformFee: 10
 *                 vatRate: 0.2
 *                 vatAmount: 408
 *                 totalAmount: 2448
 *                 status: SENT
 *                 customerName: John Doe
 *       409:
 *         description: The full-job payment was already received
 */
router.post(
  '/mine/:id/request-payment',
  validate(myJobIdParamSchema),
  controller.requestPayment
);

/**
 * @swagger
 * /traders/jobs/mine/{id}/partial-payment:
 *   get:
 *     summary: Partial payment screen (Request Partial Payment details)
 *     tags: ['Trader / My Jobs']
 *     security: [{ bearerAuth: [] }]
 *     description: |
 *       Returns Job Amount, Already Paid, remaining balance, previous payments, and `paymentStatus`
 *       for the Payment Request (installment) screen.
 *
 *       `paymentStatus` is a string: `UNPAID` | `PENDING` | `PARTIALLY_PAID` | `PAID` | …
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string, format: uuid }
 *     responses:
 *       200:
 *         description: Partial payment screen payload
 *       400:
 *         description: Not arrived / cancelled
 */
router.get(
  '/mine/:id/partial-payment',
  validate(myJobIdParamSchema),
  controller.getPartialPaymentScreen
);

/**
 * @swagger
 * /traders/jobs/mine/{id}/part-payment-history:
 *   get:
 *     summary: Part Payment History (flat list)
 *     tags: ['Trader / My Jobs']
 *     security: [{ bearerAuth: [] }]
 *     description: |
 *       **Screen:** Installment / Part Payment History → Transaction History list.
 *       Returns flat `data[]` with title, amount, amountLabel, statusLabel,
 *       formattedPaymentDate, transactionId (same item shape as completed.previousPayments).
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string, format: uuid }
 *     responses:
 *       200:
 *         description: Flat installment history list
 */
router.get(
  '/mine/:id/part-payment-history',
  validate(myJobIdParamSchema),
  controller.listPartPaymentHistory
);

/**
 * @swagger
 * /traders/jobs/mine/{id}/request-partial-payment:
 *   post:
 *     summary: Send partial installment payment request
 *     tags: ['Trader / My Jobs']
 *     security: [{ bearerAuth: [] }]
 *     description: |
 *       **Screen:** Payment Request → Send Payment Request.
 *       Separate from full-job `POST .../request-payment`.
 *
 *       Allowed while job is in progress (arrived, not finished).
 *       Body: `amount` (installment), `title`, and `description`.
 *       Optional: `photoUrls` / `photoUrl` — proof images (upload via `POST /uploads` first).
 *       Job stays `IN_PROGRESS` (does not move to PAYMENT_PENDING).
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
 *             required: [amount, title, description]
 *             properties:
 *               amount: { type: number, example: 420 }
 *               title:
 *                 type: string
 *                 example: First Installment
 *               description:
 *                 type: string
 *                 example: Electrical wiring and mounting hardware completed.
 *               photoUrl: { type: string, format: uri }
 *               photoUrls:
 *                 type: array
 *                 items: { type: string, format: uri }
 *           example:
 *             amount: 420
 *             title: First Installment
 *             description: Electrical wiring and mounting hardware completed.
 *     responses:
 *       200:
 *         description: Partial payment request sent
 *         content:
 *           application/json:
 *             example:
 *               success: true
 *               message: Partial payment request sent successfully.
 *               data:
 *                 paymentRequestId: 8219c2d6-063f-41a7-95fc-24e68b26bc85
 *                 invoiceId: 559955d3-bf76-441e-a837-abae8e5dd0cd
 *                 jobRef: JOB-E1CF
 *                 serviceCharge: 1500
 *                 materialsTotal: 500
 *                 siteVisitFee: 30
 *                 platformFee: 10
 *                 vatRate: 0.2
 *                 vatAmount: 408
 *                 totalAmount: 2448
 *                 status: SENT
 *                 customerName: John Doe
 *                 paymentStatus: PENDING
 *                 installment:
 *                   amount: 420
 *                   title: First Installment
 *                   description: Electrical wiring and mounting hardware completed.
 *                   netDue: 420
 *                 jobAmount: 931.5
 *                 alreadyPaid: 511.5
 *                 remainingBalance: 420
 *                 duePaymentSummary:
 *                   installmentDueAmount: 420
 *                   netDue: 420
 *       400:
 *         description: Invalid amount / not arrived / exceeds remaining
 *       409:
 *         description: Open partial request already pending / fully paid
 */
router.post(
  '/mine/:id/request-partial-payment',
  validate(myJobPartialPaymentBodySchema),
  controller.requestPartialPayment
);

/**
 * @swagger
 * /traders/jobs/mine/{id}/cancel-payment-request:
 *   post:
 *     summary: Cancel pending payment request (partial installment or full-job payment request)
 *     tags: ['Trader / My Jobs']
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string, format: uuid }
 *     requestBody:
 *       required: false
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               paymentRequestId:
 *                 type: string
 *                 format: uuid
 *                 description: Optional specific payment request ID to cancel. If omitted, cancels the open pending request.
 *     responses:
 *       200:
 *         description: Payment request cancelled successfully
 *       400:
 *         description: Cannot cancel already paid request
 *       404:
 *         description: No pending payment request found
 */
router.post(
  '/mine/:id/cancel-payment-request',
  controller.cancelPaymentRequest
);

router.post(
  '/mine/:id/cancel-partial-payment',
  controller.cancelPaymentRequest
);

/**
 * @swagger
 * /traders/jobs/mine/{id}/site-visit/complete:
 *   post:
 *     summary: Complete site visit
 *     tags: ['Trader / My Jobs']
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string, format: uuid }
 *     responses:
 *       200:
 *         description: Site Visit Completed — returns `isSiteVisitDone=true`, `canSubmitQuote=true`, `canUpdateQuote=true` so trader can submit/update final quote
 *       409:
 *         description: Already completed
 */
router.post(
  '/mine/:id/site-visit/complete',
  validate(myJobIdParamSchema),
  controller.completeSiteVisit
);

/**
 * @swagger
 * /traders/jobs/mine/{id}/site-visit/request-payment:
 *   post:
 *     summary: Request site visit fee payment
 *     tags: ['Trader / My Jobs']
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string, format: uuid }
 *     responses:
 *       200:
 *         description: Site visit fee payment sent
 *       400:
 *         description: Visit not completed or no fee
 */
router.post(
  '/mine/:id/site-visit/request-payment',
  validate(myJobIdParamSchema),
  controller.requestSiteVisitPayment
);

/**
 * @swagger
 * /traders/jobs/mine/{id}/invoice/download:
 *   get:
 *     summary: Download job invoice as PDF
 *     tags: ['Trader / My Jobs']
 *     security: [{ bearerAuth: [] }]
 *     description: |
 *       Returns `application/pdf` attachment for finished / payment-pending / completed jobs.
 *       Use `invoiceUrl` from job outcome / payment screens:
 *       `GET /traders/jobs/mine/{id}/invoice/download`
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string, format: uuid }
 *     responses:
 *       200:
 *         description: PDF file
 *         content:
 *           application/pdf:
 *             schema:
 *               type: string
 *               format: binary
 *       400:
 *         description: Job not finished yet
 */
router.get(
  '/mine/:id/invoice/download',
  validate(myJobIdParamSchema),
  controller.downloadJobInvoice
);

router.post(
  '/mine/:id/reschedule',
  validate(rescheduleJobSchema),
  controller.rescheduleMyJob
);

export default router;
