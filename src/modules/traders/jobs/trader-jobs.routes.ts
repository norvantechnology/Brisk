import { Router } from 'express';
import { validate } from '../../../middlewares/validate.middleware';
import * as controller from './trader-jobs.controller';
import {
  discoverJobDetailQuerySchema,
  discoverJobIdParamSchema,
  discoverJobsQuerySchema,
  siteVisitRequestBodySchema,
  discoverQuoteBodySchema,
  discoverRequestJobBodySchema,
  jobsQueueQuerySchema,
} from './trader-jobs.validation';

const router = Router();

/**
 * @swagger
 * /traders/jobs/discover:
 *   get:
 *     summary: Nearby Opportunities job list (Discover tab)
 *     tags: ['Trader / Discover Jobs']
 *     security: [{ bearerAuth: [] }]
 *     description: |
 *       Discover feed cards. `data` is the job array for this page (unchanged for mobile);
 *       top-level `meta` has pagination — use `meta.total` for "X jobs found".
 *       badge Site Visit | Reschedule | null. Format Posted ago from createdAt on app.
 *       Default order: newest first (`createdAt` desc). Use `sortBy=distanceKm` for nearest-first.
 *       Empty values are always listed last.
 *
 *       Discover = **new** jobs only:
 *       - Once a job is on **Jobs Queue** for this trader (any quote / non-cancelled site visit),
 *         it stays off Discover until the consumer removes or completes the job
 *       - Includes PENDING / CONFIRMED / COMPLETED / RESCHEDULE_REQUIRED site visits + any quote status
 *       - CONFIRMED/COMPLETED site-visit jobs locked for all traders (not new)
 *       - Site-visit jobs at the **3**-applicant cap → hidden for traders who have not applied
 *       - My Jobs ACTIVE only after quotation accepted + trader assigned
 *
 *       Example: `GET /traders/jobs/discover?page=1&limit=10&search=solar&categoryId=3f0f23dd-1c2b-4a5e-9f10-6a7b8c9d0e1f&siteVisit=true&from=2026-09-01&to=2026-09-30&sortBy=distanceKm&sortOrder=asc`
 *     parameters:
 *       - in: query
 *         name: search
 *         schema: { type: string, example: Solar }
 *         description: Matches job title, city or description.
 *       - $ref: '#/components/parameters/TraderPage'
 *       - in: query
 *         name: limit
 *         schema: { type: integer, minimum: 1, default: 20, maximum: 50 }
 *       - $ref: '#/components/parameters/TraderDateFrom'
 *       - $ref: '#/components/parameters/TraderDateTo'
 *       - in: query
 *         name: sortBy
 *         schema: { type: string, enum: [distanceKm, createdAt, updatedAt, scheduledDate, title, areaName, minBudget, maxBudget, serviceCharge, siteVisitFee], default: createdAt }
 *         description: Sort field. Default `createdAt` (newest first). Empty values sort last.
 *       - in: query
 *         name: sortOrder
 *         schema: { type: string, enum: [asc, desc], default: desc }
 *         description: Sort direction (default desc; use asc with `distanceKm` for nearest).
 *       - in: query
 *         name: radiusKm
 *         schema: { type: number, example: 10 }
 *       - in: query
 *         name: lat
 *         schema: { type: number }
 *       - in: query
 *         name: lng
 *         schema: { type: number }
 *       - in: query
 *         name: categoryId
 *         schema: { type: string, format: uuid }
 *       - in: query
 *         name: siteVisit
 *         schema: { type: boolean }
 *         description: When true, only site-visit jobs
 *       - in: query
 *         name: urgent
 *         schema: { type: boolean }
 *     responses:
 *       200:
 *         description: Job card array + pagination meta
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success: { type: boolean, example: true }
 *                 message: { type: string }
 *                 data:
 *                   type: array
 *                   items: { $ref: '#/components/schemas/TraderDiscoverJobCard' }
 *                 meta: { $ref: '#/components/schemas/TraderListMeta' }
 *             example:
 *               success: true
 *               message: Nearby opportunities retrieved successfully.
 *               data:
 *                 - id: 8a8fb0e5-a330-4c62-8e76-a358bd792b84
 *                   title: Solar Panel Installation
 *                   badge: Site Visit
 *                   distanceKm: 2.5
 *                   areaName: Dublin 2
 *                   siteVisitFee: 30
 *                   minBudget: null
 *                   maxBudget: null
 *                   serviceCharge: null
 *                   currencyCode: EUR
 *                   currencySymbol: €
 *                   createdAt: '2026-09-15T10:00:00.000Z'
 *                   updatedAt: '2026-09-15T10:00:00.000Z'
 *                   isBookmarked: false
 *                   isSiteVisit: true
 *                   jobStatus: PUBLISHED
 *                   assignmentStatus: NONE
 *                   hasSubmittedQuote: false
 *                   canUpdateQuote: false
 *                   canSubmitQuote: false
 *                   isJobRequested: false
 *                   isWaitingForCustomerConfirmation: false
 *                   quoteAmount: null
 *                 - id: 11111111-1111-1111-1111-111111111112
 *                   title: Full Bathroom Re-tiling
 *                   badge: null
 *                   distanceKm: 5.1
 *                   areaName: Rathmines
 *                   siteVisitFee: null
 *                   minBudget: 800
 *                   maxBudget: 1200
 *                   serviceCharge: null
 *                   currencyCode: EUR
 *                   currencySymbol: €
 *                   createdAt: '2026-09-15T09:00:00.000Z'
 *                   updatedAt: '2026-09-15T09:30:00.000Z'
 *                   isBookmarked: false
 *                   isSiteVisit: false
 *                   jobStatus: PUBLISHED
 *                   assignmentStatus: QUOTED
 *                   hasSubmittedQuote: true
 *                   canUpdateQuote: true
 *                   canSubmitQuote: false
 *                   isJobRequested: false
 *                   isWaitingForCustomerConfirmation: false
 *                   quoteAmount: 420
 *               meta: { total: 2, page: 1, limit: 20, totalPages: 1 }
 *       400:
 *         $ref: '#/components/responses/TraderListValidationError'
 *       401:
 *         $ref: '#/components/responses/TraderUnauthorized'
 *       403:
 *         $ref: '#/components/responses/TraderForbidden'
 */
router.get('/discover', validate(discoverJobsQuerySchema), controller.listDiscoverJobs);

/**
 * @swagger
 * /traders/jobs/queue:
 *   get:
 *     summary: Jobs Queue — customer pending + trader accept
 *     tags: ['Trader / Discover Jobs']
 *     security: [{ bearerAuth: [] }]
 *     description: |
 *       **Jobs Queue** (clipboard icon): jobs in flight between quote/visit and assignment.
 *       These jobs are **excluded from Discover** Nearby so they only appear here.
 *
 *       Included:
 *       - `QUOTE_SENT` — PENDING quote awaiting customer
 *       - `SITE_VISIT_REQUESTED` / `SITE_VISIT_RESCHEDULED` — PENDING visit awaiting customer
 *       - `SITE_VISIT_CONFIRMED` — customer accepted the trader's schedule (`visitStatus: CONFIRMED`);
 *         open Site Visit Confirmation sheet → `POST /traders/jobs/mine/{id}/site-visit/complete`
 *         (`assignmentStatus: SITE_VISIT_CONFIRMED`, `primaryAction: COMPLETE_SITE_VISIT`,
 *         `canCompleteSiteVisit: true`)
 *       - `AWAITING_TRADER_ACCEPT` — customer accepted quote or sent direct job request; trader must **View & Accept**
 *         (`assignmentStatus: CUSTOMER_ACCEPTED`, `primaryAction: CONFIRM_JOB`, `statusBadge: Direct Request` or `Awaiting Your Acceptance`)
 *
 *       Excluded: assigned My Jobs (`traderId` set), completed visits (back on Discover to quote).
 *       - Customer-pending → `primaryAction: VIEW_DETAILS` → `GET /traders/jobs/discover/{id}`
 *       - Confirmed visit → `primaryAction: COMPLETE_SITE_VISIT` →
 *         `POST /traders/jobs/mine/{id}/site-visit/complete` (then quote on Discover)
 *       - Trader-accept → `primaryAction: CONFIRM_JOB` → accept flow → My Jobs ACTIVE
 *
 *       `distanceKm` uses trader service centre (or last Discover GPS). No `lat`/`lng` on this API.
 *     parameters:
 *       - in: query
 *         name: page
 *         schema: { type: string, example: '1' }
 *       - in: query
 *         name: limit
 *         schema: { type: string, example: '20' }
 *       - in: query
 *         name: search
 *         schema: { type: string }
 *         description: Filter by title / jobRef / city
 *     responses:
 *       200:
 *         description: Queued job cards
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success: { type: boolean, example: true }
 *                 message: { type: string }
 *                 data: { $ref: '#/components/schemas/TraderJobsQueueResponse' }
 *             example:
 *               success: true
 *               message: Jobs queue retrieved successfully.
 *               data:
 *                 items:
 *                   - id: 8a8fb0e5-a330-4c62-8e76-a358bd792b84
 *                     title: Commercial Boiler Installation & Pipe Check
 *                     queueKind: QUOTE_SENT
 *                     statusBadge: Quote Sent
 *                     statusLabel: Awaiting Customer Confirmation
 *                     queuedAt: '2026-10-13T10:00:00.000Z'
 *                     distanceKm: 2.5
 *                     areaName: Dublin 4
 *                     locationLabel: 2.5 km • Dublin 4
 *                     yourQuote: 480
 *                     currency_symbol: €
 *                     currency_code: EUR
 *                     scheduled: null
 *                     primaryAction: VIEW_DETAILS
 *                   - id: 9b9a352d-8a4e-4905-929e-b6085c514476
 *                     title: Emergency Gas Leak Inspection & Repair
 *                     queueKind: SITE_VISIT_REQUESTED
 *                     statusBadge: Site Visit Requested
 *                     statusLabel: Site Visit Pending Confirmation
 *                     visitStatus: PENDING
 *                     distanceKm: 3.8
 *                     areaName: Rathmines, Dublin
 *                     yourQuote: 220
 *                     scheduled:
 *                       visitDate: 'Oct 15, 08:00 AM - 12:00 PM'
 *                       scheduledDateKey: '2026-10-15'
 *                       timeSlot: MORNING
 *                       startTime: '08:00'
 *                       endTime: '12:00'
 *                     primaryAction: VIEW_DETAILS
 *                   - id: f3c13eb1-8408-41f1-9418-a771046f321e
 *                     title: Sample Site Visit job
 *                     queueKind: SITE_VISIT_CONFIRMED
 *                     statusBadge: Site Visit Confirmed
 *                     statusLabel: Customer confirmed schedule — complete site visit
 *                     visitStatus: CONFIRMED
 *                     assignmentStatus: SITE_VISIT_CONFIRMED
 *                     canCompleteSiteVisit: true
 *                     isWaitingForCustomerConfirmation: false
 *                     scheduled:
 *                       visitDate: 'Oct 19, 08:00 AM - 12:00 PM'
 *                       scheduledDateKey: '2026-10-19'
 *                       timeSlot: MORNING
 *                       startTime: '08:00'
 *                       endTime: '12:00'
 *                     primaryAction: COMPLETE_SITE_VISIT
 *                     primaryActionLabel: Complete Site Visit
 *                   - id: a1b2c3d4-e5f6-7890-abcd-ef1234567890
 *                     title: Kitchen Sink Repair
 *                     queueKind: AWAITING_TRADER_ACCEPT
 *                     statusBadge: Awaiting Your Acceptance
 *                     statusLabel: Customer accepted — tap View & Accept
 *                     assignmentStatus: CUSTOMER_ACCEPTED
 *                     isWaitingForCustomerConfirmation: false
 *                     yourQuote: 350
 *                     primaryAction: CONFIRM_JOB
 *                     primaryActionLabel: View & Accept
 *                 meta: { total: 4, page: 1, limit: 20, totalPages: 1 }
 */
router.get('/queue', validate(jobsQueueQuerySchema), controller.listJobsQueue);

/**
 * @swagger
 * /traders/jobs/waiting:
 *   get:
 *     summary: Home Active/Waiting cards (awaiting customer confirmation)
 *     tags: ['Trader / Discover Jobs']
 *     security: [{ bearerAuth: [] }]
 *     description: |
 *       Blue Waiting cards for Home. Jobs this trader requested via Request Job
 *       that are still PUBLISHED and unassigned (customer has not confirmed yet).
 *       After customer confirms, job leaves this list and appears in My Jobs ACTIVE.
 *     responses:
 *       200:
 *         description: Waiting job cards
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success: { type: boolean, example: true }
 *                 message: { type: string }
 *                 data: { $ref: '#/components/schemas/TraderWaitingJobsResponse' }
 *             example:
 *               success: true
 *               message: Waiting jobs retrieved successfully.
 *               data:
 *                 count: 1
 *                 items:
 *                   - id: 8a8fb0e5-a330-4c62-8e76-a358bd792b84
 *                     title: Full Bathroom Re-tiling
 *                     customerName: Jane Customer
 *                     areaName: Dublin
 *                     distanceKm: 2.1
 *                     quoteAmount: 420
 *                     statusBadge: Waiting
 *                     colorHint: blue
 *                     isJobRequested: true
 *                     isWaitingForCustomerConfirmation: true
 *                     hasSubmittedQuote: true
 *                     requestedAt: '2026-09-15T12:00:00.000Z'
 *                     primaryAction: WAITING_FOR_CUSTOMER
 */
router.get('/waiting', controller.listWaitingJobs);

/**
 * @swagger
 * /traders/jobs/discover/{id}/site-visit/slots:
 *   get:
 *     summary: Site Visit Date and Time bottom sheet
 *     tags: ['Trader / Discover Jobs']
 *     security: [{ bearerAuth: [] }]
 *     description: |
 *       Opens from Select Date and Time.
 *       dates = horizontal strip. timeSlots = Morning Afternoon Evening Any time.
 *       Use mode REQUEST | RESCHEDULE; button copy is owned by the app.
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string, format: uuid }
 *     responses:
 *       200:
 *         description: Dates and slots for bottom sheet
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success: { type: boolean }
 *                 message: { type: string }
 *                 data: { $ref: '#/components/schemas/TraderSiteVisitSlots' }
 *             example:
 *               success: true
 *               message: Site visit slots retrieved successfully.
 *               data:
 *                 jobId: 8a8fb0e5-a330-4c62-8e76-a358bd792b84
 *                 title: Site Visit Date & Time
 *                 dates:
 *                   - { date: '2026-09-15', month: SEP, day: 15, weekday: TUE }
 *                   - { date: '2026-09-16', month: SEP, day: 16, weekday: WED }
 *                 timeSlots:
 *                   - { id: MORNING, startTime: '08:00', endTime: '12:00', icon: sun }
 *                   - { id: AFTERNOON, startTime: '12:00', endTime: '17:00', icon: sun_cloud }
 *                   - { id: EVENING, startTime: '17:00', endTime: '21:00', icon: moon }
 *                   - { id: ANYTIME, startTime: '08:00', endTime: '21:00', icon: clock }
 *                 selected: null
 *                 mode: REQUEST
 *       400:
 *         description: Job is not a site-visit job
 *       404:
 *         description: Job not found
 */
router.get(
  '/discover/:id/site-visit/slots',
  validate(discoverJobIdParamSchema),
  controller.getSiteVisitSlots
);

/**
 * @swagger
 * /traders/jobs/discover/{id}/site-visit/request:
 *   post:
 *     summary: Request For Site Visit
 *     tags: ['Trader / Discover Jobs']
 *     security: [{ bearerAuth: [] }]
 *     description: |
 *       Submit date + timeSlot (or slots[]) from bottom sheet.
 *       Creates/updates visit as **PENDING** (waiting for customer to confirm).
 *       Same endpoint updates proposed slots while still PENDING (before customer confirms).
 *       Response: `siteVisit.status=PENDING`, `hasSubmittedQuote=true`, `canUpdateQuote=true`,
 *       `requestedSlots=[...]`, `primaryAction=UPDATE_QUOTE` (same Update CTA as quotation).
 *       After customer confirms → `CONFIRMED` + `primaryAction=BACK_TO_JOB` (Confirmed Job Details screen).
 *       Already `CONFIRMED` → 409 — use reschedule endpoint.
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string, format: uuid }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema: { $ref: '#/components/schemas/TraderSiteVisitRequestBody' }
 *           example:
 *             slots:
 *               - { date: '2026-09-16', timeSlot: AFTERNOON }
 *               - { date: '2026-09-17', timeSlot: MORNING }

 *     responses:
 *       200:
 *         description: Slots proposed — status PENDING, waiting for customer confirmation
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success: { type: boolean }
 *                 message: { type: string }
 *                 data: { $ref: '#/components/schemas/TraderDiscoverJobDetail' }
 *       409:
 *         description: Already confirmed — use reschedule endpoint
 *       400:
 *         description: Validation or not a site-visit job
 *       404:
 *         description: Job not found
 */
router.post(
  '/discover/:id/site-visit/request',
  validate(siteVisitRequestBodySchema),
  controller.requestSiteVisit
);

/**
 * @swagger
 * /traders/jobs/discover/{id}/site-visit/reschedule:
 *   post:
 *     summary: Request For Reschedule Site Visit
 *     tags: ['Trader / Discover Jobs']
 *     security: [{ bearerAuth: [] }]
 *     description: |
 *       Propose 1–3 new slots for an existing site visit in `CONFIRMED` or `RESCHEDULE_REQUIRED` state.
 *       Updates visit to `RESCHEDULE_REQUIRED` (`visitStatusBadge: "RESCHEDULE REQUESTED"`), notifies customer,
 *       and allows customer to confirm a new slot without re-payment.
 *       After customer confirms → `visitStatusBadge: "Confirmed"`.
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string, format: uuid }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema: { $ref: '#/components/schemas/TraderSiteVisitRequestBody' }
 *           example:
 *             slots:
 *               - { date: '2026-09-18', timeSlot: MORNING }
 *               - { date: '2026-09-19', timeSlot: EVENING }

 *     responses:
 *       200:
 *         description: New slots proposed — PENDING, waiting for customer confirmation
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success: { type: boolean }
 *                 message: { type: string }
 *                 data: { $ref: '#/components/schemas/TraderDiscoverJobDetail' }
 *       400:
 *         description: No existing site visit to reschedule
 *       404:
 *         description: Job not found
 */
router.post(
  '/discover/:id/site-visit/reschedule',
  validate(siteVisitRequestBodySchema),
  controller.rescheduleSiteVisit
);

/**
 * @swagger
 * /traders/jobs/discover/{id}/quotes:
 *   post:
 *     summary: Submit Quote from Job Details
 *     tags: ['Trader / Discover Jobs']
 *     security: [{ bearerAuth: [] }]
 *     description: |
 *       Use when Discover Job Details has canSubmitQuote or canUpdateQuote.
 *       Job stays PUBLISHED on Discover (does not move to My Jobs).
 *       Response includes hasSubmittedQuote / canUpdateQuote flags.
 *       Alias: POST /traders/jobs/mine/{id}/quotes
 *       After customer accept, FULL quotes stay locked. MILESTONE unpaid stages can still be edited.
 *
 *       When `isSiteVisitRequired: false` and this trader still has a **PENDING**
 *       (or RESCHEDULE_REQUIRED) site-visit proposal, that visit is cancelled and
 *       slots are cleared. **CONFIRMED** / **COMPLETED** visits are never removed.
 *       Job Details then returns `isSiteVisit=false`, `siteVisitRequested=false`,
 *       `requestedSlots=[]`, `siteVisit=null`.
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string, format: uuid }
 *         description: Job id from Discover Job Details
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/TraderQuoteRequestBody'
 *           example:
 *             amount: 450
 *             notes: Includes parts and labour
 *     responses:
 *       200:
 *         description: Quote submitted (PENDING). Job moves to Jobs Queue (hidden from Discover).
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success: { type: boolean, example: true }
 *                 message: { type: string, example: Quote submitted successfully. }
 *                 data:
 *                   allOf:
 *                     - { $ref: '#/components/schemas/TraderQuoteResponse' }
 *                     - type: object
 *                       properties:
 *                         hasSubmittedQuote: { type: boolean, example: true }
 *                         canUpdateQuote: { type: boolean, example: true }
 *                         isJobRequested: { type: boolean, example: false }
 *                         isWaitingForCustomerConfirmation: { type: boolean, example: false }
 *             example:
 *               success: true
 *               message: Quote submitted successfully.
 *               data:
 *                 id: a1b2c3d4-e5f6-7890-abcd-ef1234567890
 *                 jobId: 8a8fb0e5-a330-4c62-8e76-a358bd792b84
 *                 amount: 450
 *                 notes: Includes parts and labour
 *                 status: PENDING
 *                 hasSubmittedQuote: true
 *                 canUpdateQuote: true
 *                 isJobRequested: false
 *                 isWaitingForCustomerConfirmation: false
 *       400:
 *         description: Invalid amount
 *       404:
 *         description: Job not found or no longer available for quoting
 *       409:
 *         description: Job already assigned to another trader
 */
router.post(
  '/discover/:id/quotes',
  validate(discoverQuoteBodySchema),
  controller.submitDiscoverQuote
);

/**
 * @swagger
 * /traders/jobs/discover/{id}/request:
 *   post:
 *     summary: Request / Accept Job (wait for customer confirmation)
 *     tags: ['Trader / Discover Jobs']
 *     security: [{ bearerAuth: [] }]
 *     description: |
 *       After quotation (and site-visit slots if required), trader requests the job.
 *       Does NOT assign the trader. Job moves to Jobs Queue with
 *       isJobRequested / isWaitingForCustomerConfirmation = true.
 *       App should return to Home and show blue Waiting card (GET /traders/jobs/waiting).
 *       Only customer confirm moves the job to My Jobs ACTIVE.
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
 *               amount: { type: number, description: Optional if quote already submitted }
 *               notes: { type: string }
 *     responses:
 *       200:
 *         description: Job requested — waiting for customer
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success: { type: boolean, example: true }
 *                 message: { type: string, example: Job requested. Waiting for customer confirmation. }
 *                 data: { $ref: '#/components/schemas/TraderDiscoverJobDetail' }
 *             example:
 *               success: true
 *               message: Job requested. Waiting for customer confirmation.
 *               data:
 *                 id: 8a8fb0e5-a330-4c62-8e76-a358bd792b84
 *                 title: Full Bathroom Re-tiling
 *                 hasSubmittedQuote: true
 *                 canUpdateQuote: true
 *                 canSubmitQuote: false
 *                 canRequestJob: false
 *                 isJobRequested: true
 *                 isWaitingForCustomerConfirmation: true
 *                 quoteAmount: 420
 *                 primaryAction: WAITING_FOR_CUSTOMER
 *       400:
 *         description: Missing quote amount or site-visit slots
 */
router.post(
  '/discover/:id/request',
  validate(discoverRequestJobBodySchema),
  controller.requestDiscoverJob
);

/**
 * @swagger
 * /traders/jobs/discover/{id}:
 *   get:
 *     summary: Job Details (Site Visit / Quote / Request / Waiting)
 *     tags: ['Trader / Discover Jobs']
 *     security: [{ bearerAuth: [] }]
 *     description: |
 *       **Purpose:** Single Discover Job Details API for marketplace jobs (not yet fully assigned
 *       in My Jobs progress). Powers Site Visit / Quote / Accept / Waiting screens from Figma.
 *
 *       Drive UI from `primaryAction` + `siteVisit.status` + flags below — do not invent local state.
 *
 *       | primaryAction | Screen / CTA |
 *       |---|---|
 *       | REQUEST_SITE_VISIT | Select Date & Time + Request For Site Visit |
 *       | UPDATE_QUOTE | Quotation update OR site-visit slots update (see flags) |
 *       | REQUEST_RESCHEDULE | RESCHEDULE REQUESTED + Request For Reschedule |
 *       | BACK_TO_JOB | CONFIRMED visit — Back to Job |
 *       | SUBMIT_QUOTE | First quotation submit |
 *       | REQUEST_JOB / WAITING_FOR_CUSTOMER | Accept / Request Job + waiting |
 *
 *       **Update CTA (quote or slots):** `hasSubmittedQuote` + `canUpdateQuote`.
 *       When `requestedSlots.length > 0` → update site-visit slots via POST .../site-visit/request;
 *       otherwise update quotation. No separate site-visit Update flag.
 *
 *       Key flags: `isSiteVisit`, `isSiteVisitDone`, `isReschedule`, `visitStatusBadge`,
 *       `visitSectionLabel`, `canSelectDateTime`, `canRequestSiteVisit`, `canRequestReschedule`,
 *       `canSubmitQuote`, `canUpdateQuote`, `hasSubmittedQuote`, `requestedSlots`,
 *       `canAcceptJob` (= `canRequestJob`), `isWaitingForCustomerConfirmation`.
 *
 *       **Price card:** use `jobPriceQuotation` + `jobPriceQuotationCurrencySymball` +
 *       `jobPriceQuotationCurrencyCode` only. Labels (Site Visited / ESTIMATED BUDGET) are client-side.
 *       Do not use `priceCard` (removed). `quoteAmount` is still returned as the raw submitted quote.
 *
 *       After customer assigns trader → use My Jobs (`/traders/jobs/mine/{id}`).
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string, format: uuid }
 *       - in: query
 *         name: lat
 *         schema: { type: number }
 *       - in: query
 *         name: lng
 *         schema: { type: number }
 *     responses:
 *       200:
 *         description: Full job detail
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success: { type: boolean }
 *                 message: { type: string }
 *                 data: { $ref: '#/components/schemas/TraderDiscoverJobDetail' }
 *             example:
 *               success: true
 *               message: Job details retrieved successfully.
 *               data:
 *                 id: 8a8fb0e5-a330-4c62-8e76-a358bd792b84
 *                 title: Solar Panel Installation
 *                 badge: Site Visit
 *                 distanceKm: 1.8
 *                 areaName: Dublin 6
 *                 siteVisitFee: null
 *                 minBudget: null
 *                 maxBudget: null
 *                 serviceCharge: null
 *                 currencyCode: EUR
 *                 currencySymbol: €
 *                 createdAt: '2026-09-15T10:00:00.000Z'
 *                 isBookmarked: false
 *                 isSiteVisit: false
 *                 hasSubmittedQuote: true
 *                 canUpdateQuote: true
 *                 canSubmitQuote: false
 *                 canRequestJob: true
 *                 isJobRequested: false
 *                 isWaitingForCustomerConfirmation: false
 *                 quoteId: a1b2c3d4-e5f6-7890-abcd-ef1234567890
 *                 quoteAmount: 420
 *                 jobPriceQuotation: 420
 *                 jobPriceQuotationCurrencySymball: €
 *                 jobPriceQuotationCurrencyCode: EUR
 *                 quoteNotes: Includes parts and labour
 *                 quoteStatus: PENDING
 *                 description: Looking for a professional to install solar panels.
 *                 photos: ['https://cdn.example.com/roof1.jpg']
 *                 photoCount: 1
 *                 isReschedule: false
 *                 canSelectDateTime: false
 *                 canRequestSiteVisit: false
 *                 canRequestReschedule: false
 *                 primaryAction: REQUEST_JOB
 *                 siteVisit:
 *                   status: NONE
 *                   visitDate: null
 *                   timeSlot: null
 *                   startTime: null
 *                   endTime: null
 *                   requestId: null
 *                   slots: []
 *                   slotCount: 0
 *                 customer:
 *                   id: uuid
 *                   fullName: Sarah Jenkins
 *                   profilePhotoUrl: null
 *                   isVerified: true
 *                 category: { id: uuid, name: Solar, iconName: sun }
 *                 subcategory: null
 *                 categoryName: Solar
 *                 subcategoryName: null
 *                 tags: [{ label: Solar, icon: sun }]
 *                 scheduledDate: null
 *                 timeSlot: null
 *                 durationLabel: null
 *                 location:
 *                   fullAddress: 8 Bypass Circle, Idar Road, 383110
 *                   areaName: Dublin 6
 *                   distanceKm: 1.8
 *                   latitude: 53.34
 *                   longitude: -6.27
 *                   mapPreviewUrl: https://www.openstreetmap.org/export/embed.html?...
 *       404:
 *         description: Job not found or no longer available
 */
router.get(
  '/discover/:id',
  validate(discoverJobDetailQuerySchema),
  controller.getDiscoverJob
);

/**
 * @swagger
 * /traders/jobs/discover/{id}/bookmark:
 *   post:
 *     summary: Bookmark a nearby job
 *     tags: ['Trader / Discover Jobs']
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string, format: uuid }
 *     responses:
 *       200:
 *         description: Bookmarked
 *         content:
 *           application/json:
 *             example:
 *               success: true
 *               message: Job bookmarked successfully.
 *               data: { id: '8a8fb0e5-a330-4c62-8e76-a358bd792b84', isBookmarked: true }
 *   delete:
 *     summary: Remove job bookmark
 *     tags: ['Trader / Discover Jobs']
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string, format: uuid }
 *     responses:
 *       200:
 *         description: Bookmark removed
 *         content:
 *           application/json:
 *             example:
 *               success: true
 *               message: Job bookmark removed successfully.
 *               data: { id: '8a8fb0e5-a330-4c62-8e76-a358bd792b84', isBookmarked: false }
 */
router.post(
  '/discover/:id/bookmark',
  validate(discoverJobIdParamSchema),
  controller.bookmarkDiscoverJob
);
router.delete(
  '/discover/:id/bookmark',
  validate(discoverJobIdParamSchema),
  controller.unbookmarkDiscoverJob
);

export default router;
