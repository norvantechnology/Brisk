/**
 * @swagger
 * components:
 *   schemas:
 *     JobStatus:
 *       type: string
 *       enum: [DRAFT, PUBLISHED, QUOTED, ACCEPTED, SCHEDULED, IN_PROGRESS, COMPLETED, CANCELLED, PAYMENT_PENDING]
 *     JobQuoteType:
 *       type: string
 *       enum: [REMOTE, ONSITE, FIXED, BUDGET_RANGE, OPEN_QUOTE]
 *       description: |
 *         Figma Quote Type cards (primary):
 *         REMOTE = Remote Quote Based on photos & details.
 *         ONSITE = On-site quote (when subcategory.siteVisitEnabled).
 *         FIXED / BUDGET_RANGE / OPEN_QUOTE = legacy (still accepted).
 *     JobFormConfig:
 *       type: object
 *       description: |
 *         Show/hide rules for Post a New Job — same shape for every entry point
 *         (OFFER / HOME_CATEGORY / HOME_SUBCATEGORY / DIRECT / TRADER_PROFILE).
 *         Sources: GET /jobs/form-config, Accept Offer (data.jobFormConfig), Job (data.formConfig).
 *         Contract: all keys always present; prefer "" / 0 / [] / false over null.
 *         Bind Min/Max Budget + fee badge to selected quoteType via visibilityByQuoteType.
 *       properties:
 *         entryPoint:
 *           type: string
 *           enum: [OFFER, HOME_CATEGORY, HOME_SUBCATEGORY, DIRECT, TRADER_PROFILE]
 *         offerApplied: { type: boolean }
 *         showOfferBanner: { type: boolean }
 *         offerBanner:
 *           type: object
 *           properties:
 *             title: { type: string }
 *             message: { type: string }
 *             discountLabel: { type: string }
 *         showQuoteType: { type: boolean, description: Always true — REMOTE/ONSITE cards }
 *         quoteTypeOptions:
 *           type: array
 *           items:
 *             type: object
 *             properties:
 *               key: { $ref: '#/components/schemas/JobQuoteType' }
 *               label: { type: string }
 *               description: { type: string }
 *               icon: { type: string, enum: [remote, onsite] }
 *               available: { type: boolean }
 *               feeAmount: { type: number }
 *               feeFormatted: { type: string, description: Formatted from amount+currency when amount > 0; else empty }
 *               feeCurrency: { type: string }
 *               showMinBudget: { type: boolean }
 *               showMaxBudget: { type: boolean }
 *               showSiteVisitFee: { type: boolean }
 *         defaultQuoteType: { $ref: '#/components/schemas/JobQuoteType' }
 *         quoteTypeLocked: { type: string, description: Empty string when not locked }
 *         showBudgetRange: { type: boolean, description: Default paint for REMOTE }
 *         showMinBudget: { type: boolean }
 *         showMaxBudget: { type: boolean }
 *         budgetRequired: { type: boolean }
 *         budgetCurrencyCode: { type: string }
 *         budgetCurrencySymbol: { type: string }
 *         budgetVisibleForQuoteTypes:
 *           type: array
 *           items: { $ref: '#/components/schemas/JobQuoteType' }
 *         visibilityByQuoteType:
 *           type: object
 *           description: Mobile MUST use this when user switches REMOTE ↔ ONSITE
 *           properties:
 *             REMOTE:
 *               type: object
 *               properties:
 *                 showMinBudget: { type: boolean }
 *                 showMaxBudget: { type: boolean }
 *                 showBudgetRange: { type: boolean }
 *                 showSiteVisitFee: { type: boolean }
 *                 nextAfterLocation: { type: string }
 *             ONSITE:
 *               type: object
 *               properties:
 *                 showMinBudget: { type: boolean }
 *                 showMaxBudget: { type: boolean }
 *                 showBudgetRange: { type: boolean }
 *                 showSiteVisitFee: { type: boolean }
 *                 nextAfterLocation: { type: string }
 *         showSiteVisitFee: { type: boolean }
 *         siteVisitFee:
 *           type: object
 *           properties:
 *             amount: { type: number, description: From subcategory.siteVisitFee only; 0 if unset }
 *             currencyCode: { type: string }
 *             formatted: { type: string }
 *             label: { type: string, description: Empty — mobile owns copy }
 *             note: { type: string, description: Empty — mobile owns copy }
 *             enabled: { type: boolean }
 *         showServiceCharge: { type: boolean }
 *         serviceChargeRequired: { type: boolean }
 *         showSiteVisit: { type: boolean }
 *         siteVisitEnabled: { type: boolean }
 *         showQaForm: { type: boolean }
 *         qaFormSchema: { type: array, items: { type: object } }
 *         showImageUpload: { type: boolean, example: true }
 *         imageUploadPurpose: { type: string, example: job_photo }
 *         maxImages: { type: integer, example: 10 }
 *         timeSlotOptions: { type: array, items: { type: object } }
 *         durationOptions: { type: array, items: { type: object } }
 *         priceEnabled: { type: boolean }
 *         priceEnteredBy: { type: string, enum: [CUSTOMER, TRADER] }
 *         flowSteps: { type: array, items: { type: object } }
 *         nextAfterJobForm: { type: string, example: CHOOSE_LOCATION }
 *         nextAfterLocation:
 *           type: string
 *           enum: [SITE_VISIT_PAY_FEE, WAITING_FOR_QUOTES]
 *         addressesPath: { type: string }
 *         createAddressPath: { type: string }
 *         payScreen: { type: object }
 *     JobOfferBanner:
 *       type: object
 *       description: Offer Applied banner on Post a New Job / job detail. Empty strings when no offer.
 *       properties:
 *         id: { type: string, format: uuid }
 *         offerCode: { type: string }
 *         title: { type: string }
 *         discountType: { type: string, enum: [FLAT, PERCENTAGE, FREE_SERVICE] }
 *         discountValue: { type: number, example: 5 }
 *         discountLabel: { type: string, example: "5%" }
 *         currencyCode: { type: string, example: EUR }
 *         offerType: { type: string, enum: [TRADER, PLATFORM] }
 *         traderId: { type: string }
 *         bannerImageUrl: { type: string }
 *         bannerTitle: { type: string, description: Primary banner text (offer title) }
 *         bannerSubtitle: { type: string, description: Discount chip text }
 *         bannerMessage: { type: string }
 *         offerBanner:
 *           type: object
 *           properties:
 *             title: { type: string }
 *             message: { type: string }
 *             discountLabel: { type: string }
 *     JobTrader:
 *       type: object
 *       description: Empty-string / 0 defaults when job has no trader yet.
 *       properties:
 *         id: { type: string }
 *         businessName: { type: string }
 *         fullName: { type: string }
 *         displayName: { type: string }
 *         traderType: { type: string, enum: [SOLO, COMPANY] }
 *         avgRating: { type: number, example: 4.8 }
 *         topRated: { type: boolean }
 *         yearsExperience: { type: integer, example: 10 }
 *         experienceLabel: { type: string, example: "10+ Yrs" }
 *         city: { type: string }
 *         country: { type: string }
 *         location: { type: string, example: "Dublin, Ireland" }
 *         profilePhotoUrl: { type: string }
 *     JobAddress:
 *       type: object
 *       description: Empty-string / 0 defaults when location not set.
 *       properties:
 *         id: { type: string }
 *         label: { type: string }
 *         addressType: { type: string }
 *         houseNumber: { type: string }
 *         addressLine1: { type: string }
 *         addressLine2: { type: string }
 *         city: { type: string }
 *         county: { type: string }
 *         eircode: { type: string }
 *         country: { type: string }
 *         latitude: { type: number }
 *         longitude: { type: number }
 *         isDefault: { type: boolean }
 *     JobNextSteps:
 *       type: object
 *       properties:
 *         needsLocation: { type: boolean, description: "True until PUT /jobs/{id}/location is called" }
 *         canPublish: { type: boolean, description: "True when draft has addressId" }
 *         canPay: { type: boolean, description: "True after publish creates an invoice" }
 *         invoiceId: { type: string, description: Empty string when no invoice yet }
 *         bookingId: { type: string, description: Empty string when no booking yet }
 *         nextAfterLocation: { type: string }
 *         paymentScreen: { type: string }
 *         nextScreen: { type: string }
 *     Job:
 *       type: object
 *       description: Nested objects always present (empty string / 0 / [] when unused — no null holes for mobile models).
 *       properties:
 *         id: { type: string, format: uuid }
 *         jobRef: { type: string, example: JOB-A1B2 }
 *         customerId: { type: string, format: uuid }
 *         categoryId: { type: string, format: uuid }
 *         subcategoryId: { type: string }
 *         offerId: { type: string }
 *         appliedTraderOfferId:
 *           type: string
 *           description: Alias of offerId for Direct Trader flow (from claim nextJobPrefill).
 *         claimId: { type: string }
 *         traderId: { type: string }
 *         title: { type: string }
 *         description: { type: string }
 *         addressId: { type: string }
 *         addressLine: { type: string }
 *         city: { type: string }
 *         postcode: { type: string }
 *         latitude: { type: number }
 *         longitude: { type: number }
 *         timeSlot: { type: string, example: Morning }
 *         durationLabel: { type: string, example: "1 Hours" }
 *         phoneNumber: { type: string }
 *         serviceCharge: { type: number, example: 125 }
 *         quoteType: { $ref: '#/components/schemas/JobQuoteType' }
 *         minBudget: { type: number, nullable: true, description: Optional. null when customer skipped budget. }
 *         maxBudget: { type: number, nullable: true, description: Optional. null when customer skipped budget. }
 *         siteVisitRequested: { type: boolean }
 *         siteVisitFee: { type: number }
 *         status: { $ref: '#/components/schemas/JobStatus' }
 *         paymentMethod:
 *           type: string
 *           nullable: true
 *           example: KLARNA
 *           description: Payment method used (KLARNA, CARD, APPLE_PAY, GOOGLE_PAY).
 *         paymentMethodLabel:
 *           type: string
 *           nullable: true
 *           example: Klarna
 *           description: Human-readable label for payment method.
 *         isKlarna:
 *           type: boolean
 *           example: true
 *           description: Explicit flag indicating whether Klarna was used.
 *         paymentStatus:
 *           type: string
 *           nullable: true
 *           example: PAID
 *           description: Overall payment status (PAID, PARTIALLY_PAID, UNPAID, NOT_INVOICED).
 *         paymentDetails:
 *           type: object
 *           description: Complete job payment breakdown and transaction history.
 *           properties:
 *             paymentMethod: { type: string, nullable: true, example: KLARNA }
 *             paymentMethodLabel: { type: string, nullable: true, example: Klarna }
 *             isKlarna: { type: boolean, example: true }
 *             paymentStatus: { type: string, example: PAID }
 *             amountPaid: { type: number, example: 120 }
 *             totalAmount: { type: number, example: 120 }
 *             currencyCode: { type: string, example: EUR }
 *             payments:
 *               type: array
 *               items:
 *                 type: object
 *                 properties:
 *                   id: { type: string }
 *                   method: { type: string, example: KLARNA }
 *                   paymentMethod: { type: string, example: KLARNA }
 *                   paymentMethodLabel: { type: string, example: Klarna }
 *                   isKlarna: { type: boolean, example: true }
 *                   amount: { type: number, example: 120 }
 *                   currencyCode: { type: string, example: EUR }
 *                   status: { type: string, example: COMPLETED }
 *                   paidAt: { type: string, format: date-time, nullable: true }
 *                   cardBrand: { type: string, nullable: true, example: Visa }
 *                   cardLast4: { type: string, nullable: true, example: '4242' }
 *                   transactionRef: { type: string, nullable: true }
 *         statusBadge:
 *           type: string
 *           enum: [Draft, Open, Active, Completed, Payment Pending, Cancelled]
 *           description: UI badge aligned with trader My Jobs
 *         scheduledDate: { type: string, format: date-time, description: Empty string when unset }
 *         qaFormAnswers: { type: object, description: Raw answers keyed by qaFormSchema field id }
 *         qaFormAnswerList:
 *           type: array
 *           description: |
 *             Full questionnaire in admin form order (same on trader Discover/My Jobs + admin).
 *             Unanswered rows have value/displayValue null.
 *           items:
 *             type: object
 *             properties:
 *               fieldId: { type: string }
 *               label: { type: string, example: Where is the Boiler located }
 *               required: { type: boolean }
 *               type: { type: string, enum: [text, textarea, number, dropdown, single_choice, multi_choice, date, boolean] }
 *               value:
 *                 description: |
 *                   Display value. For dropdown / single_choice / multi_choice this is the admin
 *                   option **label**(s) (readable text), not the snake_case option key.
 *               optionValue:
 *                 description: Raw stored option key(s) for choice fields (snake_case); null otherwise.
 *               displayValue: { type: string, example: Kitchen, description: Same labels joined for single-line UI }
 *         createdAt: { type: string, format: date-time }
 *         updatedAt: { type: string, format: date-time }
 *         photos:
 *           type: array
 *           items:
 *             type: object
 *             properties:
 *               id: { type: string, format: uuid }
 *               photoUrl: { type: string, format: uri }
 *               createdAt: { type: string, format: date-time }
 *         coverPhotoUrl: { type: string }
 *         category:
 *           type: object
 *           properties:
 *             id: { type: string, format: uuid }
 *             name: { type: string }
 *         subcategory:
 *           type: object
 *           properties:
 *             id: { type: string }
 *             name: { type: string }
 *             siteVisitEnabled: { type: boolean }
 *             siteVisitFee: { type: number }
 *             priceEnabled: { type: boolean }
 *             priceEnteredBy: { type: string, enum: [CUSTOMER, TRADER] }
 *             qaFormSchema: { type: array, items: { type: object } }
 *         offerApplied: { type: boolean, description: Show Offer Applied chip when true }
 *         formConfig: { $ref: '#/components/schemas/JobFormConfig' }
 *         offer: { $ref: '#/components/schemas/JobOfferBanner' }
 *         address: { $ref: '#/components/schemas/JobAddress' }
 *         trader: { $ref: '#/components/schemas/JobTrader' }
 *         claim:
 *           type: object
 *           properties:
 *             id: { type: string }
 *             status: { type: string }
 *             claimedAt: { type: string }
 *         bookingId: { type: string }
 *         invoiceId: { type: string }
 *         booking:
 *           type: object
 *           properties:
 *             id: { type: string }
 *             bookingRef: { type: string }
 *             status: { type: string }
 *             scheduledDate: { type: string }
 *             invoice:
 *               type: object
 *               properties:
 *                 id: { type: string }
 *                 invoiceNumber: { type: string }
 *                 status: { type: string }
 *                 totalAmount: { type: number }
 *         nextSteps: { $ref: '#/components/schemas/JobNextSteps' }
 *     CreateJobRequest:
 *       type: object
 *       required: [categoryId, description]
 *       description: |
 *         Body for Post a New Job. Same schema for home category and Accept Offer paths.
 *         Show/hide fields using jobFormConfig — do not assume every field is always visible.
 *       properties:
 *         categoryId:
 *           type: string
 *           format: uuid
 *           description: |
 *             **Required.** Service category UUID.
 *             Sources: GET /categories, home tap, or Accept `nextJobPrefill.categoryId`.
 *         subcategoryId:
 *           type: string
 *           format: uuid
 *           nullable: true
 *           description: |
 *             Sub-category UUID (Solar, Appliance Repair, …).
 *             Sources: GET /sub-categories?categoryId=… or Accept `nextJobPrefill.subcategoryId`.
 *             Drives Site Visit fee + budget + QA form via subcategory flags.
 *         title:
 *           type: string
 *           description: |
 *             Job title (placeholder e.g. "Fix Leaking Kitchen sink").
 *             Optional — defaults to offer title or category name if omitted.
 *         description:
 *           type: string
 *           description: |
 *             **Required.** Specific requirements text area
 *             (parking, access, model numbers, etc.).
 *         scheduledDate:
 *           type: string
 *           format: date-time
 *           description: |
 *             Selected date chip as ISO-8601 (use local date at midnight UTC or with offset).
 *             Example for OCT 24: "2026-10-24T00:00:00.000Z".
 *         timeSlot:
 *           type: string
 *           example: Afternoon
 *           description: |
 *             Exact key from `formConfig.timeSlotOptions[].key`:
 *             `Morning` | `Afternoon` | `Evening` | `Any time`.
 *             Ranges: 08:00-12:00 / 12:00-17:00 / 17:00-21:00 / 08:00-21:00.
 *         durationLabel:
 *           type: string
 *           example: "1 Hours"
 *           description: |
 *             Job Duration / Size dropdown. Prefer values from `formConfig.durationOptions`
 *             (e.g. "1 Hours", "2 Hours", "Half Day"). Aliases `duration` and `estimatedDuration` are also accepted.
 *         phoneNumber:
 *           type: string
 *           example: "+353871234567"
 *           description: Additional contact phone (E.164 preferred).
 *         photoUrls:
 *           type: array
 *           items: { type: string, format: uri }
 *           description: |
 *             Media URLs from `POST /uploads` with purpose=`job_photo` (or formConfig.imageUploadPurpose).
 *             Max count: formConfig.maxImages (default 10). Empty array allowed.
 *         qaFormAnswers:
 *           type: object
 *           additionalProperties: true
 *           description: |
 *             Answers keyed by field `id` from `formConfig.qaFormSchema` (when `formConfig.showQaForm`).
 *             Value per field type:
 *             - `text` / `textarea` → string
 *             - `number` → number (respects field `min` / `max`)
 *             - `dropdown` / `single_choice` → one option `value` (string)
 *             - `multi_choice` → array of option `value`s
 *             - `date` → date string e.g. `2026-10-24`
 *             - `boolean` → true / false
 *             Invalid type or option → 400. Unknown field ids are ignored.
 *             `required` fields are enforced on `POST /jobs/{id}/publish` (400 lists the missing question labels).
 *           example:
 *             boiler_type: combi
 *             issues: [no_heat, noise]
 *             smell_gas: false
 *             preferred_date: '2026-10-24'
 *         offerId:
 *           type: string
 *           format: uuid
 *           nullable: true
 *           description: |
 *             Soft-link trader/platform offer. Alias of appliedTraderOfferId.
 *             From Accept `nextJobPrefill.offerId`. Does not claim/lock.
 *             **Optional / null** for Sub-category / Home flow (no offer selected).
 *         appliedTraderOfferId:
 *           type: string
 *           format: uuid
 *           nullable: true
 *           description: Same as offerId (Accept prefill name). Either field is enough. Null allowed.
 *         claimId:
 *           type: string
 *           format: uuid
 *           nullable: true
 *           description: |
 *             Optional legacy. Prefer offerId only. Soft CLAIMED rows may be reused;
 *             USED claims are rejected. Null allowed for Sub-category flow.
 *         traderId:
 *           type: string
 *           format: uuid
 *           nullable: true
 *           description: |
 *             From Accept `nextJobPrefill.traderId`. **Required later to publish Site Visit**
 *             (Pay Fee needs a trader). Usually auto-filled from offer.traderId.
 *             **Optional / null** when creating a job from Sub-category without a trader.
 *         serviceCharge:
 *           type: number
 *           minimum: 0
 *           example: 125
 *           description: |
 *             Optional SERVICE path amount. Site Visit uses subcategory siteVisitFee instead
 *             (do not send serviceCharge for ONSITE unless overriding).
 *         quoteType:
 *           type: string
 *           enum: [REMOTE, ONSITE, FIXED, BUDGET_RANGE, OPEN_QUOTE]
 *           description: |
 *             Figma Quote Type card selection.
 *             - REMOTE — Remote Quote (photos & details); may show min/max budget
 *             - ONSITE — Site Visit (fee badge); hides budget; pay siteVisitFee after publish
 *             FIXED/BUDGET_RANGE/OPEN_QUOTE = legacy compatibility.
 *         minBudget:
 *           type: number
 *           nullable: true
 *           description: |
 *             Optional. Min Budget (€) when formConfig.showMinBudget and quoteType is REMOTE.
 *             Omit or send null to skip. Must be ≤ maxBudget when both set.
 *         maxBudget:
 *           type: number
 *           nullable: true
 *           description: |
 *             Optional. Max Budget (€) when formConfig.showMaxBudget.
 *             Omit or send null to skip. Also used as SERVICE publish fallback if serviceCharge omitted.
 *         siteVisitRequested:
 *           type: boolean
 *           description: |
 *             Preferred Site Visit flag. Also accepts aliases `siteVisit` / `isSiteVisit`
 *             and string `"true"`/`"false"`. If any is true, backend forces `quoteType=ONSITE`.
 *             **Do not rely on UI-only state** — must send one of these (or `quoteType=ONSITE`).
 *         siteVisit:
 *           type: boolean
 *           description: Alias of siteVisitRequested
 *         isSiteVisit:
 *           type: boolean
 *           description: Alias of siteVisitRequested
 *             Optional. Defaults true when quoteType=ONSITE.
 *             Keep in sync with Site Visit card selection.
 *     UpdateJobRequest:
 *       type: object
 *       properties:
 *         categoryId: { type: string, format: uuid }
 *         subcategoryId: { type: string, format: uuid, nullable: true }
 *         title: { type: string }
 *         description: { type: string }
 *         scheduledDate: { type: string, format: date-time, nullable: true }
 *         timeSlot: { type: string, nullable: true }
 *         durationLabel: { type: string, nullable: true }
 *         phoneNumber: { type: string, nullable: true }
 *         photoUrls: { type: array, items: { type: string, format: uri } }
 *         qaFormAnswers:
 *           type: object
 *           nullable: true
 *           description: Same format as CreateJobRequest.qaFormAnswers (replaces all answers). Changing subcategoryId without answers clears them.
 *         serviceCharge: { type: number, minimum: 0, nullable: true }
 *         traderId: { type: string, format: uuid, nullable: true }
 *         quoteType: { type: string, enum: [REMOTE, ONSITE, FIXED, BUDGET_RANGE, OPEN_QUOTE], description: Same as CreateJobRequest.quoteType }
 *         minBudget: { type: number, nullable: true, description: Update min budget when budget fields are shown }
 *         maxBudget: { type: number, nullable: true, description: Update max budget }
 *         siteVisitRequested: { type: boolean, description: Keep true when Site Visit card selected }
 *     SetJobLocationRequest:
 *       type: object
 *       description: |
 *         Prefer **`addressId`** when the user picks a saved location from GET /addresses.
 *         If you send inline `address` / `location` for a place that already exists, the backend
 *         **reuses** the matching saved address (same eircode / street+city / nearby lat-lng)
 *         instead of creating a duplicate. You may also put `id` or `addressId` inside `location`.
 *       properties:
 *         addressId:
 *           type: string
 *           format: uuid
 *           description: Saved address UUID from GET /addresses (preferred).
 *           example: e60ca842-e86a-4825-abcf-2e79a9ff8e4d
 *         address:
 *           $ref: '#/components/schemas/InlineJobAddress'
 *         location:
 *           $ref: '#/components/schemas/InlineJobAddress'
 *       example:
 *         addressId: e60ca842-e86a-4825-abcf-2e79a9ff8e4d
 *     InlineJobAddress:
 *       type: object
 *       required: [addressLine1, city]
 *       description: |
 *         Map-search / place payload. If it matches an existing saved address for this customer,
 *         that `addressId` is reused. Otherwise a new Address is created.
 *         When re-selecting a saved place, send top-level `addressId` or `location.id`.
 *       properties:
 *         id:
 *           type: string
 *           format: uuid
 *           description: Saved address id when selecting an existing location.
 *         addressId:
 *           type: string
 *           format: uuid
 *           description: Alias of `id`.
 *         addressType:
 *           type: string
 *           enum: [Home, Work, Custom]
 *           default: Custom
 *         label:
 *           type: string
 *           example: Selected location
 *         houseNumber:
 *           type: string
 *           example: "12"
 *         addressLine1:
 *           type: string
 *           example: 12 Grafton Street
 *         addressLine2:
 *           type: string
 *           nullable: true
 *         city:
 *           type: string
 *           example: Dublin
 *         county:
 *           type: string
 *           example: Dublin
 *         eircode:
 *           type: string
 *           example: D02 XY45
 *         country:
 *           type: string
 *           example: Ireland
 *           default: Ireland
 *         latitude:
 *           type: number
 *           format: double
 *           example: 53.342
 *         longitude:
 *           type: number
 *           format: double
 *           example: -6.259
 *         mapImageUrl:
 *           type: string
 *           format: uri
 *           nullable: true
 *         isDefault:
 *           type: boolean
 *           default: false
 *       example:
 *         label: Grafton Street
 *         addressLine1: 12 Grafton Street
 *         city: Dublin
 *         county: Dublin
 *         eircode: D02 XY45
 *         country: Ireland
 *         latitude: 53.342
 *         longitude: -6.259
 *     PublishJobRequest:
 *       type: object
 *       description: |
 *         **Request body for POST /jobs/{id}/publish** — pass **one of**:
 *         1. `addressId` — existing saved address from GET /addresses
 *         2. `address` or `location` — searched place; backend creates address, attaches to job, publishes
 *         3. `{}` empty — only if job already has `addressId`
 *
 *         Optional: `serviceCharge` for non–site-visit Direct Trader path.
 *       properties:
 *         addressId:
 *           type: string
 *           format: uuid
 *           nullable: true
 *           description: |
 *             Saved address UUID from GET /addresses.
 *             Optional when `address`/`location` is sent, or when job already has an address.
 *             While PAYMENT_PENDING, send again to change address before pay (same invoiceId).
 *           example: e60ca842-e86a-4825-abcf-2e79a9ff8e4d
 *         address:
 *           allOf:
 *             - $ref: '#/components/schemas/InlineJobAddress'
 *           description: Inline map-search place (same as `location`).
 *         location:
 *           allOf:
 *             - $ref: '#/components/schemas/InlineJobAddress'
 *           description: Alias of `address` for map-search payloads when there is no addressId yet.
 *         serviceCharge:
 *           type: number
 *           minimum: 0
 *           example: 125
 *           description: |
 *             Optional SERVICE-path override. Ignored for Site Visit (uses siteVisitFee).
 *             For non-ONSITE Direct Trader, required if job has no serviceCharge/maxBudget.
 *       example:
 *         location:
 *           label: Grafton Street
 *           addressLine1: 12 Grafton Street
 *           city: Dublin
 *           county: Dublin
 *           eircode: D02 XY45
 *           country: Ireland
 *           latitude: 53.342
 *           longitude: -6.259
 *     PublishJobResponse:
 *       type: object
 *       properties:
 *         invoiceId:
 *           type: string
 *           format: uuid
 *           description: Use this for GET /invoices/{invoiceId} and payments.
 *         job: { $ref: '#/components/schemas/Job' }
 *         booking:
 *           type: object
 *           nullable: true
 *           description: Created when pay path runs (traderId + fee/charge).
 *           properties:
 *             id: { type: string, format: uuid }
 *             bookingRef: { type: string }
 *             status: { type: string, example: SCHEDULED }
 *             scheduledDate: { type: string, format: date-time }
 *             traderId: { type: string, format: uuid }
 *             jobId: { type: string, format: uuid }
 *         invoice:
 *           allOf:
 *             - $ref: '#/components/schemas/Invoice'
 *           nullable: true
 *           description: Full invoice for Payment Details when pay is required.
 *     JobListResponse:
 *       type: object
 *       properties:
 *         jobs:
 *           type: array
 *           items: { $ref: '#/components/schemas/Job' }
 */
