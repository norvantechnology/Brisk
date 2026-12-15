/**
 * @swagger
 * tags:
 *   - name: Trader / Discover Jobs
 *     description: |
 *       Discover + site visit + quote + request-job flow. Auth trader Bearer.
 *       App owns all button/currency text. Use flags + numeric amounts only.
 *       Flow Discover → Quote → Request Job → Waiting → Customer Confirms → My Jobs.
 *
 * components:
 *   schemas:
 *     TraderDiscoverJobCard:
 *       type: object
 *       description: One card in GET /traders/jobs/discover
 *       required: [id, title, badge, distanceKm, areaName, createdAt, isBookmarked, isSiteVisit]
 *       properties:
 *         id:
 *           type: string
 *           format: uuid
 *           description: Job id for detail/quote/request/site-visit paths
 *         title:
 *           type: string
 *           example: Solar Panel Installation
 *           description: Job title
 *         badge:
 *           type: string
 *           nullable: true
 *           enum: [Site Visit, Reschedule]
 *           description: |
 *             Discover list badge only. `Reschedule` | `Site Visit` | `null`.
 *             Never `Waiting` — use `isWaitingForCustomerConfirmation` / Home Waiting APIs for that.
 *         distanceKm:
 *           type: number
 *           example: 2.5
 *           description: Distance in km
 *         areaName:
 *           type: string
 *           example: Dublin 2
 *           description: Area/city label
 *         siteVisitFee:
 *           type: number
 *           nullable: true
 *           description: Site visit fee amount (null if not applicable). App formats with currencySymbol.
 *         minBudget:
 *           type: number
 *           nullable: true
 *           description: Min budget amount if set
 *         maxBudget:
 *           type: number
 *           nullable: true
 *           description: Max budget amount if set
 *         serviceCharge:
 *           type: number
 *           nullable: true
 *           description: Service charge amount if set
 *         currencyCode:
 *           type: string
 *           enum: [EUR, GBP]
 *           example: EUR
 *           description: |
 *             Dynamic display currency (EUR or GBP only).
 *             Priority: customer preferredCurrency → trader preferredCurrency →
 *             job/address country (Ireland=EUR, UK=GBP) → trader country → platform base.
 *         currencySymbol:
 *           type: string
 *           example: €
 *           description: Symbol for price inputs / display (€ or £)
 *         createdAt:
 *           type: string
 *           format: date-time
 *           description: Draft created time (may be before publish). Prefer jobPostedAt.
 *         publishedAt:
 *           type: string
 *           format: date-time
 *           description: When the customer published the job (ISO). Falls back to createdAt for older jobs.
 *         jobPostedAt:
 *           type: string
 *           format: date-time
 *           description: Alias of publishedAt — use this for trader “job posted” date/time UI.
 *         isBookmarked:
 *           type: boolean
 *           description: true if bookmarked by this trader
 *         isSiteVisit:
 *           type: boolean
 *           description: true when site-visit APIs apply
 *         jobStatus:
 *           type: string
 *           example: PUBLISHED
 *           description: DB job status. Stays PUBLISHED until customer confirms trader.
 *         assignmentStatus:
 *           type: string
 *           enum: [NONE, QUOTED, WAITING_FOR_CUSTOMER, ASSIGNED]
 *           description: |
 *             NONE = no quote yet;
 *             QUOTED = quote submitted (not Active);
 *             WAITING_FOR_CUSTOMER = Request Job done, pending customer confirm (NOT My Jobs ACTIVE);
 *             ASSIGNED = customer confirmed (My Jobs ACTIVE; normally leaves Discover).
 *         hasSubmittedQuote:
 *           type: boolean
 *           description: |
 *             true if this trader already quoted OR proposed site-visit slots awaiting confirm
 *         canUpdateQuote:
 *           type: boolean
 *           description: |
 *             true → show Update CTA (quotation and/or site-visit slots via same flag)
 *         canSubmitQuote:
 *           type: boolean
 *           description: true → Submit Quotation via POST quotes
 *         isJobRequested:
 *           type: boolean
 *           description: true after Request Job (quote.requestedAt set)
 *         isWaitingForCustomerConfirmation:
 *           type: boolean
 *           description: |
 *             true while waiting on customer — either after Request Job, or after site-visit
 *             slots proposed (siteVisit.status=PENDING). Not My Jobs ACTIVE yet.
 *         quoteAmount:
 *           type: number
 *           nullable: true
 *           description: This trader latest quote amount
 *     TraderSiteVisitBlock:
 *       type: object
 *       description: Site-visit state on Discover Job Details
 *       properties:
 *         status:
 *           type: string
 *           enum: [NONE, PENDING, CONFIRMED, RESCHEDULE_REQUIRED, COMPLETED]
 *           description: NONE none yet; PENDING proposed (can update); CONFIRMED locked; RESCHEDULE_REQUIRED needs new slots; COMPLETED done
 *         visitDate:
 *           type: string
 *           nullable: true
 *           example: '2026-10-24'
 *           description: Primary visit date YYYY-MM-DD
 *         timeSlot:
 *           type: string
 *           nullable: true
 *           enum: [MORNING, AFTERNOON, EVENING, ANYTIME]
 *           description: Primary time window code
 *         startTime: { type: string, nullable: true, example: '12:00', description: HH:mm start }
 *         endTime: { type: string, nullable: true, example: '17:00', description: HH:mm end }
 *         requestId: { type: string, format: uuid, nullable: true, description: Site visit request id }
 *         slots:
 *           type: array
 *           description: Proposed slots list
 *           items:
 *             type: object
 *             properties:
 *               id: { type: string, description: Slot id }
 *               date: { type: string, description: YYYY-MM-DD }
 *               timeSlot: { type: string, description: MORNING|AFTERNOON|EVENING|ANYTIME }
 *               startTime: { type: string }
 *               endTime: { type: string }
 *               isSelected: { type: boolean }
 *         slotCount: { type: integer, description: Number of proposed slots }
 *         isSiteVisitDone: { type: boolean, description: true when status=COMPLETED }
 *         completedAt: { type: string, format: date-time, nullable: true }
 *         requested: { type: boolean, description: Job siteVisitRequested }
 *         isSiteVisit: { type: boolean }
 *     TraderWaitingJobCard:
 *       type: object
 *       description: Home Waiting (blue) card from GET /traders/jobs/waiting
 *       properties:
 *         id: { type: string, format: uuid, description: Job id }
 *         title: { type: string, description: Job title }
 *         customerName: { type: string, description: Customer name }
 *         areaName: { type: string, description: Area }
 *         distanceKm: { type: number, description: Distance km }
 *         quoteAmount: { type: number, description: Quote amount EUR }
 *         statusBadge: { type: string, example: Waiting, description: Badge code for waiting UI }
 *         colorHint: { type: string, example: blue, description: Suggested card colour token }
 *         isJobRequested: { type: boolean, description: Trader has requested the job }
 *         isWaitingForCustomerConfirmation: { type: boolean, description: Awaiting customer confirm }
 *         hasSubmittedQuote: { type: boolean, description: Quote exists }
 *         requestedAt: { type: string, format: date-time, description: When trader requested }
 *         primaryAction: { type: string, example: WAITING_FOR_CUSTOMER, description: CTA code for waiting UI }
 *     TraderWaitingJobsResponse:
 *       type: object
 *       properties:
 *         items:
 *           type: array
 *           items: { $ref: '#/components/schemas/TraderWaitingJobCard' }
 *         count: { type: integer, description: Waiting job count }
 *     TraderJobsQueueCard:
 *       type: object
 *       description: Jobs Queue card — customer pending or awaiting trader accept
 *       properties:
 *         id: { type: string, format: uuid }
 *         jobId: { type: string, format: uuid }
 *         jobRef: { type: string, nullable: true }
 *         title: { type: string }
 *         queueKind:
 *           type: string
 *           enum: [QUOTE_SENT, SITE_VISIT_REQUESTED, SITE_VISIT_RESCHEDULED, SITE_VISIT_CONFIRMED, SITE_VISIT_COMPLETED, AWAITING_TRADER_ACCEPT]
 *           description: |
 *             `SITE_VISIT_CONFIRMED` → Site Visit Confirmation sheet, then
 *             `POST /traders/jobs/mine/{jobId}/site-visit/complete`.
 *             `SITE_VISIT_COMPLETED` → submit quotation (job is NOT on Discover; Discover = new jobs only).
 *             Open detail via `GET /traders/jobs/discover/{jobId}` then POST quote.
 *         statusBadge:
 *           type: string
 *           description: Quote Sent | Site Visit Requested | Reschedule Requested | Site Visit Confirmed | Site Visit Completed | Awaiting Your Acceptance
 *         statusLabel:
 *           type: string
 *           description: Footer progress text
 *         visitStatus:
 *           type: string
 *           nullable: true
 *           enum: [PENDING, CONFIRMED, COMPLETED, RESCHEDULE_REQUIRED]
 *           description: Site-visit request status when the card is visit-driven; null for quote-only cards
 *         canCompleteSiteVisit:
 *           type: boolean
 *           description: true when queueKind=SITE_VISIT_CONFIRMED (customer accepted schedule)
 *         canSubmitQuote:
 *           type: boolean
 *           description: true when queueKind=SITE_VISIT_COMPLETED (visit done, no quote yet)
 *         queuedAt: { type: string, format: date-time, description: For relative time (e.g. 2 hours ago) }
 *         distanceKm: { type: number }
 *         areaName: { type: string }
 *         locationLabel: { type: string, example: '2.5 km • Dublin 4' }
 *         yourQuote: { type: number, nullable: true, description: Trader quote amount }
 *         quoteAmount: { type: number, nullable: true }
 *         currency_code: { type: string, example: EUR }
 *         currency_symbol: { type: string, example: € }
 *         scheduled:
 *           type: object
 *           nullable: true
 *           description: Present for site-visit / reschedule queue cards
 *           properties:
 *             visitDate:
 *               type: string
 *               description: |
 *                 Exact app chip label from customer-confirmed slot.
 *                 Example: "Dec 10, 06:20 PM - 09:20 PM". Use scheduledDateKey for YYYY-MM-DD only.
 *               example: 'Dec 10, 06:20 PM - 09:20 PM'
 *             scheduledDateKey: { type: string, example: '2026-10-15', description: YYYY-MM-DD only }
 *             timeSlot: { type: string, enum: [MORNING, AFTERNOON, EVENING, ANYTIME] }
 *             startTime: { type: string, example: '08:00' }
 *             endTime: { type: string, example: '12:00' }
 *         quoteId: { type: string, format: uuid, nullable: true }
 *         siteVisitRequestId: { type: string, format: uuid, nullable: true }
 *         isJobRequested: { type: boolean }
 *         isWaitingForCustomerConfirmation: { type: boolean, description: false when AWAITING_TRADER_ACCEPT, SITE_VISIT_CONFIRMED, or SITE_VISIT_COMPLETED }
 *         isSiteVisit: { type: boolean }
 *         assignmentStatus:
 *           type: string
 *           description: QUOTED | WAITING_FOR_CUSTOMER | SITE_VISIT_CONFIRMED | SITE_VISIT_COMPLETED | CUSTOMER_ACCEPTED
 *         customerName: { type: string }
 *         canRequestReschedule:
 *           type: boolean
 *           description: true when queueKind=SITE_VISIT_RESCHEDULED (customer asked for new date)
 *         primaryAction:
 *           type: string
 *           enum: [VIEW_DETAILS, COMPLETE_SITE_VISIT, SUBMIT_QUOTE, REQUEST_RESCHEDULE, CONFIRM_JOB]
 *           description: |
 *             VIEW_DETAILS for customer-pending; COMPLETE_SITE_VISIT when schedule confirmed;
 *             SUBMIT_QUOTE after site visit completed; REQUEST_RESCHEDULE when customer asked to reschedule;
 *             CONFIRM_JOB when trader must accept quote. Engaged jobs never return to Discover list.
 *         primaryActionLabel:
 *           type: string
 *           description: View Details | Complete Site Visit | Submit Quotation | Reschedule Visit | View & Accept
 *           example: View Details
 *     TraderJobsQueueResponse:
 *       type: object
 *       properties:
 *         items:
 *           type: array
 *           items: { $ref: '#/components/schemas/TraderJobsQueueCard' }
 *         meta: { $ref: '#/components/schemas/TraderListMeta' }
 *     TraderDiscoverJobDetail:
 *       allOf:
 *         - $ref: '#/components/schemas/TraderDiscoverJobCard'
 *         - type: object
 *           description: GET /traders/jobs/discover/{id} full payload
 *           properties:
 *             description: { type: string, description: Job description }
 *             photos:
 *               type: array
 *               items: { type: string, format: uri }
 *               description: Customer photo URLs
 *             photoCount: { type: integer, description: Photo count }
 *             requestedSlots:
 *               type: array
 *               description: |
 *                 Proposed site-visit slots while waiting on customer (PENDING / re-proposed RESCHEDULE).
 *                 When length > 0 with hasSubmittedQuote+canUpdateQuote, Update CTA edits slots
 *                 via POST /traders/jobs/discover/{id}/site-visit/request.
 *               items:
 *                 type: object
 *                 properties:
 *                   date: { type: string, format: date, example: '2026-12-10' }
 *                   timeSlot: { type: string, enum: [MORNING, AFTERNOON, EVENING, CUSTOM] }
 *                   startTime: { type: string, example: '13:37' }
 *                   endTime: { type: string, example: '16:37' }
 *             siteVisitFee: { type: number, nullable: true, description: Site visit fee EUR (separate from jobPriceQuotation) }
 *             siteVisitRequested: { type: boolean, description: Job marked as site-visit by customer }
 *             jobPriceQuotation:
 *               type: number
 *               nullable: true
 *               description: |
 *                 Single display price for Job Details top card. Mobile owns labels
 *                 (e.g. Site Visited / ESTIMATED BUDGET from isSiteVisit + flags).
 *                 Value = submitted quoteAmount when present; else estimated budget
 *                 (maxBudget → serviceCharge → minBudget) for normal jobs. Never siteVisitFee.
 *             jobPriceQuotationCurrencySymball:
 *               type: string
 *               example: €
 *               description: Currency symbol for jobPriceQuotation (mobile key spelling).
 *             jobPriceQuotationCurrencyCode:
 *               type: string
 *               enum: [EUR, GBP]
 *               example: EUR
 *               description: ISO currency code for jobPriceQuotation.
 *             isReschedule: { type: boolean, description: Reschedule flow (show RESCHEDULED section) }
 *             isSiteVisitDone: { type: boolean, description: true when siteVisit.status=COMPLETED }
 *             canCompleteSiteVisit: { type: boolean, description: true when status=CONFIRMED }
 *             visitStatusBadge:
 *               type: string
 *               nullable: true
 *               enum: [WAITING, CONFIRMED, RESCHEDULE REQUESTED, COMPLETED]
 *               description: |
 *                 Display-ready badge (no underscores).
 *                 CONFIRMED = customer confirmed date (not rescheduled) — show that date.
 *                 RESCHEDULE REQUESTED = customer rescheduled — show updated preferred date.
 *             visitSectionLabel:
 *               type: string
 *               nullable: true
 *               enum: [SCHEDULED_VISIT, RESCHEDULED_VISIT]
 *               description: Section title — SCHEDULED vs RESCHEDULED visit date & time
 *             canSelectDateTime: { type: boolean, description: Show Select Date & Time }
 *             canRequestSiteVisit: { type: boolean, description: Allow POST site-visit/request }
 *             canRequestReschedule: { type: boolean, description: Allow POST site-visit/reschedule }
 *             canSubmitQuote: { type: boolean, description: Show Submit Quotation }
 *             canUpdateQuote:
 *               type: boolean
 *               description: |
 *                 Show Update CTA. True after quotation submit OR after site-visit slots proposed
 *                 (PENDING / trader re-proposed RESCHEDULE). Same flag for quote and slots — no separate FE flag.
 *             canRequestJob: { type: boolean, description: Show Request Job; POST .../request }
 *             canAcceptJob: { type: boolean, description: Alias of canRequestJob — Figma Accept Job }
 *             acceptJobAmount: { type: number, nullable: true, description: Amount for Accept Job button label }
 *             hasSubmittedQuote:
 *               type: boolean
 *               description: |
 *                 True when trader submitted a quotation OR proposed site-visit slots awaiting customer confirm.
 *                 Pair with canUpdateQuote + requestedSlots for Update CTA (slots when requestedSlots length > 0).
 *             isJobRequested: { type: boolean, description: Request Job already done }
 *             isWaitingForCustomerConfirmation: { type: boolean, description: Waiting on customer }
 *             quoteId: { type: string, format: uuid, nullable: true, description: Latest quote id }
 *             quoteAmount: { type: number, nullable: true, description: Quote amount EUR }
 *             quoteNotes: { type: string, nullable: true, description: Quote notes }
 *             quoteStatus: { type: string, nullable: true, description: PENDING|ACCEPTED|REJECTED }
 *             primaryAction:
 *               type: string
 *               enum: [REQUEST_SITE_VISIT, UPDATE_SITE_VISIT, REQUEST_RESCHEDULE, BACK_TO_JOB, SUBMIT_QUOTE, UPDATE_QUOTE, REQUEST_JOB, WAITING_FOR_CUSTOMER, WAITING_FOR_CONFIRMATION]
 *               description: Main CTA code (app owns button text)
 *             siteVisit: { $ref: '#/components/schemas/TraderSiteVisitBlock' }
 *             customer:
 *               type: object
 *               properties:
 *                 id: { type: string, format: uuid }
 *                 fullName: { type: string }
 *                 profilePhotoUrl: { type: string, nullable: true }
 *                 isVerified: { type: boolean, description: Verified customer }
 *             category:
 *               type: object
 *               properties:
 *                 id: { type: string, format: uuid }
 *                 name: { type: string }
 *                 iconName: { type: string, nullable: true }
 *                 iconUrl: { type: string, nullable: true, description: Icon image URL }
 *             subcategory:
 *               type: object
 *               nullable: true
 *               properties:
 *                 id: { type: string, format: uuid }
 *                 name: { type: string }
 *                 iconUrl: { type: string, nullable: true }
 *             tags:
 *               type: array
 *               description: Category chips
 *               items:
 *                 type: object
 *                 properties:
 *                   label: { type: string, description: Chip name text }
 *                   icon: { type: string, nullable: true, description: Same as iconUrl }
 *                   iconUrl: { type: string, nullable: true }
 *                   iconName: { type: string, nullable: true }
 *             scheduledDate: { type: string, format: date-time, nullable: true }
 *             timeSlot: { type: string, nullable: true, description: Customer preferred slot text }
 *             durationLabel:
 *               type: string
 *               nullable: true
 *               example: 2-3 hours
 *               description: Customer job duration from Post Job (`jobs.duration_label`).
 *             duration:
 *               type: string
 *               nullable: true
 *               description: Alias of durationLabel
 *             estimatedDuration:
 *               type: string
 *               nullable: true
 *               description: Alias of durationLabel
 *             location:
 *               type: object
 *               properties:
 *                 fullAddress: { type: string, description: Formatted full address for map/details UI }
 *                 areaName: { type: string }
 *                 distanceKm: { type: number }
 *                 latitude: { type: number }
 *                 longitude: { type: number }
 *                 mapPreviewUrl: { type: string }
 *     TraderSiteVisitSlots:
 *       type: object
 *       description: GET .../site-visit/slots bottom sheet data
 *       properties:
 *         jobId: { type: string, format: uuid }
 *         dates:
 *           type: array
 *           description: Selectable dates
 *           items:
 *             type: object
 *             properties:
 *               date: { type: string, description: YYYY-MM-DD }
 *               month: { type: string }
 *               day: { type: integer }
 *               weekday: { type: string }
 *         timeSlots:
 *           type: array
 *           description: Fixed windows — app maps id to UI labels
 *           items:
 *             type: object
 *             properties:
 *               id: { type: string, enum: [MORNING, AFTERNOON, EVENING, ANYTIME] }
 *               startTime: { type: string }
 *               endTime: { type: string }
 *               icon: { type: string }
 *         selected:
 *           type: object
 *           nullable: true
 *           properties:
 *             date: { type: string }
 *             timeSlot: { type: string }
 *         proposedSlots:
 *           type: array
 *           description: Saved slots for this trader
 *           items:
 *             type: object
 *             properties:
 *               id: { type: string }
 *               date: { type: string }
 *               timeSlot: { type: string }
 *               startTime: { type: string }
 *               endTime: { type: string }
 *               isSelected: { type: boolean }
 *         mode: { type: string, enum: [REQUEST, RESCHEDULE], description: Flow mode }
 *     TraderSiteVisitRequestBody:
 *       type: object
 *       description: Prefer slots[]. Legacy date+timeSlot accepted.
 *       properties:
 *         slots:
 *           type: array
 *           items:
 *             type: object
 *             required: [date, timeSlot]
 *             properties:
 *               date: { type: string, example: '2026-10-24', description: YYYY-MM-DD }
 *               timeSlot: { type: string, enum: [MORNING, AFTERNOON, EVENING, ANYTIME] }
 *         date: { type: string, description: Legacy single date }
 *         timeSlot: { type: string, enum: [MORNING, AFTERNOON, EVENING, ANYTIME] }
 *     TraderQuoteRequestBody:
 *       type: object
 *       properties:
 *         isSiteVisitRequired:
 *           type: boolean
 *           default: false
 *           description: true = Only Site Visit or Site Visit + Quote; false = Only Quotation
 *         amount:
 *           type: number
 *           nullable: true
 *           example: 150
 *           description: Required when isSiteVisitRequired=false; optional/null for Only Site Visit
 *         slots:
 *           type: array
 *           maxItems: 3
 *           description: Required (1–3 slots) when isSiteVisitRequired=true
 *           items:
 *             type: object
 *             required: [date, timeSlot]
 *             properties:
 *               date: { type: string, example: '2026-12-10', description: YYYY-MM-DD }
 *               timeSlot: { type: string, enum: [MORNING, AFTERNOON, EVENING, ANYTIME] }
 *         currencyCode: { type: string, example: EUR }
 *         notes: { type: string, description: Optional notes }
 *     TraderQuoteResponse:
 *       type: object
 *       description: Unified Quote / Site Visit upsert — job moves to Jobs Queue (hidden from Discover)
 *       properties:
 *         id: { type: string, format: uuid }
 *         quoteId: { type: string, format: uuid, nullable: true }
 *         siteVisitId: { type: string, format: uuid, nullable: true }
 *         jobId: { type: string, format: uuid }
 *         isSiteVisitRequired: { type: boolean }
 *         isSiteVisit: { type: boolean }
 *         siteVisitFee: { type: number, example: 30, description: Admin-configured Site Visit Fee }
 *         amount: { type: number, nullable: true, example: 150 }
 *         slots:
 *           type: array
 *           items:
 *             type: object
 *             properties:
 *               id: { type: string, format: uuid }
 *               date: { type: string }
 *               timeSlot: { type: string, enum: [MORNING, AFTERNOON, EVENING, ANYTIME] }
 *               startTime: { type: string }
 *               endTime: { type: string }
 *               isSelected: { type: boolean }
 *         jobStatus: { type: string, example: QUOTED }
 *         notes: { type: string, nullable: true }
 *         status: { type: string, example: PENDING }
 *         hasSubmittedQuote: { type: boolean }
 *         canUpdateQuote: { type: boolean }
 *         canSubmitQuote: { type: boolean }
 *         isJobRequested: { type: boolean }
 *         isWaitingForCustomerConfirmation: { type: boolean }
 *     TraderRequestJobBody:
 *       type: object
 *       properties:
 *         amount: { type: number, description: Optional if quote exists }
 *         notes: { type: string }
 */
export {};
