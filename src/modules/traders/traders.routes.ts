import { Router } from 'express';
import * as tradersController from './traders.controller';
import { validate } from '../../middlewares/validate.middleware';
import { authMiddleware } from '../../middlewares/auth.middleware';
import { roleMiddleware } from '../../middlewares/role.middleware';
import { traderVerifiedMiddleware } from '../../middlewares/trader-verified.middleware';
import {
  expiringDocumentsQuerySchema,
  featuredTradersQuerySchema,
  myReviewsQuerySchema,
  updateTraderAccountSchema,
  updateTraderBankDetailsSchema,
  updateTraderProfileSchema,
} from './traders.validation';
import {
  categoriesSchema,
  categoryActiveSchema,
  companyProfileSchema,
  documentRuleIdParamSchema,
  soloProfileSchema,
  uploadDocumentSchema,
} from './onboarding/onboarding.validation';
import onboardingRoutes from './onboarding/onboarding.routes';
import traderOffersRoutes from './offers/trader-offers.routes';
import traderJobsRoutes from './jobs/trader-jobs.routes';
import traderMyJobsRoutes from './jobs/trader-my-jobs.routes';
import traderPaymentsRoutes from './payments/trader-payments.routes';
import traderEarningsRoutes from './earnings/trader-earnings.routes';
import traderPayoutsRoutes from './payouts/trader-payouts.routes';
import traderSiteVisitsRoutes from './site-visits/trader-site-visits.routes';

const router = Router();

router.use('/onboarding', onboardingRoutes);

/**
 * @swagger
 * /traders/featured:
 *   get:
 *     summary: Customer Home — Featured Trader card + Trending Now cards
 *     tags: ['Customer / Home']
 *     security:
 *       - bearerAuth: []
 *     description: |
 *       Two separate arrays, no pagination.
 *
 *       **`data.featuredTraders` (Featured Trader)** — top verified, active traders ranked by real data:
 *       `avgRating` first, then `reviewsCount`, `topRated`, `jobsDoneCount`, newest. Size = `traderLimit`.
 *       Card mapping: name → `displayName`, categories → `categories` list (each with `id`, `name`, `iconUrl`, `subcategories`),
 *       stars → `avgRating`, "(128)" → `reviewsCount`, "NEW TODAY" badge → `isNew` (joined today).
 *       No hourly / "starts from" price is stored for traders, so none is returned.
 *       "Hire Now" → direct-trader job flow with `id` as `traderId`.
 *
 *       **`data.trendingJobs` (Trending Now)** — services (sub-categories) shown in Trending Now:
 *       if Admin enabled any service with `isTrendingNow: true` (alias `featured`), only those are returned.
 *       If none are enabled, falls back to top services by real jobs posted (last 30 days, then all-time).
 *       Size = `trendingLimit`. Each item includes `isTrendingNow`.
 *       Card mapping: image → `imageUrl` (category banner, may be null), title → `title`.
 *       Tap → Post a Job with `category.id` + `subcategoryId`. No customer job data is exposed.
 *
 *       **`data.pendingRating`** — Home top banner counter only:
 *       `{ showBanner, count }` where `count` = COMPLETED jobs with no rating yet.
 *       Tap banner → Completed Jobs (jobs with `canReview` / Pending Rating).
 *     parameters:
 *       - in: query
 *         name: categoryId
 *         schema: { type: string, format: uuid }
 *         description: Optional — only traders / trending services in this category.
 *       - in: query
 *         name: traderLimit
 *         schema: { type: integer, default: 5, maximum: 20 }
 *         description: Number of Featured Trader items.
 *       - in: query
 *         name: trendingLimit
 *         schema: { type: integer, default: 5, maximum: 20 }
 *         description: Number of Trending Now items.
 *     responses:
 *       200:
 *         description: Featured traders + trending services.
 *         content:
 *           application/json:
 *             example:
 *               success: true
 *               message: Featured traders retrieved successfully.
 *               data:
 *                 featuredTraders:
 *                   - id: 1b0c9d2e-1111-4a2b-9c3d-123456789abc
 *                     displayName: Isaac Evans
 *                     fullName: Isaac Evans
 *                     businessName: null
 *                     profilePhotoUrl: https://api.brisk.ie/uploads/profile/isaac.jpg
 *                     categories:
 *                       - id: 7d3e9f10-2222-4b3c-8d4e-abcdef123456
 *                         name: Electrical & Wiring
 *                         iconUrl: https://api.brisk.ie/uploads/files/category_icon/7d3e9f10/icon.svg
 *                         subcategories:
 *                           - id: 9f8e7d6c-5555-4a3b-2c1d-123456abcdef
 *                             name: Lighting Installation
 *                             urlSlug: lighting-installation
 *                             iconUrl: https://api.brisk.ie/uploads/files/sub_icon/9f8e7d6c/icon.svg
 *                     avgRating: 4.9
 *                     reviewsCount: 128
 *                     topRated: true
 *                     isVerified: true
 *                     yearsExperience: 10
 *                     jobsDoneCount: 240
 *                     city: Dublin
 *                     isNew: false
 *                     joinedAt: '2026-08-01T10:00:00.000Z'
 *                 trendingJobs:
 *                   - id: 5c1a2b3d-3333-4c5d-9e6f-abcdef654321
 *                     subcategoryId: 5c1a2b3d-3333-4c5d-9e6f-abcdef654321
 *                     title: Spring Garden Refresh
 *                     imageUrl: https://api.brisk.ie/uploads/files/subcategory_trending/gardening-trending.jpg
 *                     trendingImageUrl: https://api.brisk.ie/uploads/files/subcategory_trending/gardening-trending.jpg
 *                     bannerImageUrl: https://api.brisk.ie/uploads/files/subcategory_banner/gardening-banner.jpg
 *                     iconUrl: https://api.brisk.ie/uploads/files/category_icon/gardening.svg
 *                     category:
 *                       id: 8e4f0a21-4444-4d6e-8f70-abcdef987654
 *                       name: Gardening
 *                       imageUrl: https://api.brisk.ie/uploads/files/category_banner/gardening.jpg
 *                       iconUrl: https://api.brisk.ie/category-icons/gardening.svg
 *                     recentJobsCount: 14
 *                     totalJobsCount: 52
 *                     featured: false
 *                 pendingRating:
 *                   showBanner: true
 *                   count: 3
 */
router.get(
  '/featured',
  authMiddleware,
  roleMiddleware(['CUSTOMER']),
  validate(featuredTradersQuerySchema),
  tradersController.getFeaturedTraders
);

router.use(authMiddleware, roleMiddleware(['TRADER']));

// Marketplace APIs require VERIFIED — PENDING/REJECTED/SUSPENDED traders get 403 TRADER_NOT_VERIFIED.
// Profile (/me*) stays available so portal can show "Pending Verification" and allow limited edits.
router.use('/offers', traderVerifiedMiddleware, traderOffersRoutes);
router.use('/jobs', traderVerifiedMiddleware, traderMyJobsRoutes);
router.use('/jobs', traderVerifiedMiddleware, traderJobsRoutes);
router.use('/payments', traderVerifiedMiddleware, traderPaymentsRoutes);
router.use('/earnings', traderVerifiedMiddleware, traderEarningsRoutes);
router.use('/payouts', traderVerifiedMiddleware, traderPayoutsRoutes);
router.use('/site-visits', traderVerifiedMiddleware, traderSiteVisitsRoutes);

/**
 * @swagger
 * /traders/me:
 *   get:
 *     summary: Get authenticated Trader profile (Profile screen)
 *     tags: ['Trader / Profile']
 *     security:
 *       - bearerAuth: []
 *     description: |
 *       **Use on:** Trader app Profile tab.
 *
 *       `data` is a flat object (plus nested `user`, `bankDetails`, `certifications`, `offers`, `notifications`).
 *
 *       **Header card:** `fullName`, `profilePhotoUrl`, `preferredCurrency`, `email`, `country`, `mobileCountryCode` + `mobileNumber`
 *       **Completion card:** `profileCompletionPercent`, `profileCompletionHint`, `missingProfileItems`
 *       **Verification badge:** `verificationStatus` (`VERIFIED` / `PENDING` / `REJECTED`)
 *       **Email / phone verify flags:** `emailVerified`, `mobileVerified` (booleans)
 *       **Country:** `country` (and `user.country`) — set at signup, editable via `PATCH /traders/me/account`
 *       **Support WebViews:** `supportLinks[]` with `key`, `title`, `url` for Help Center, Terms, Privacy
 *       **Bank Details:** `bankDetails` — `status` (`VERIFIED` / `MISSING` / `SKIPPED`), `bankHolderName`,
 *       `bankName`, `accountNumber` (full), `accountNumberMasked` (e.g. `****1234` for display), `ifscCode`
 *       **Business info (Sole/Company):** `businessInfo` — fullLegalName, ppsNumber, companyName, croNumber, etc.
 *       Edit account: `PATCH /traders/me/account` (`fullName`, `mobileNumber`, `profilePhotoUrl`, `preferredCurrency`, `country`). Edit business: `PUT /traders/me/personal-info` or `/company-info`.
 *       **Certifications row:** `certifications.activeDocumentsCount` ("4 Active Documents")
 *       **Categories row:** `selectedCategories` / `categoriesCount`
 *       **Offers row:** `offers.activeCount` — list via `GET /traders/offers`
 *
 *       Menu rows (Personal Information, Payouts, Tax, Earnings) are navigation only.
 *       Help / Terms / Privacy → open `supportLinks[].url` in WebView.
 *     responses:
 *       200:
 *         description: Profile payload for the Profile screen.
 *       403:
 *         description: User is not a trader.
 */
router.get('/me', tradersController.getMyTraderProfile);

/**
 * @swagger
 * /traders/me:
 *   patch:
 *     summary: Update authenticated Trader profile (bio, business info, category)
 *     tags: ['Trader / Profile']
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               traderType: { type: string, enum: [SOLO, COMPANY] }
 *               businessName: { type: string, example: Metro Plumbing Ltd }
 *               bio: { type: string, example: Experienced plumber serving Dublin area. }
 *               profilePhotoUrl: { type: string }
 *               coverImageUrl: { type: string }
 *               yearsExperience: { type: integer, example: 8 }
 *               serviceRadius: { type: string, example: 25km }
 *               categoryId: { type: string, format: uuid }
 *     responses:
 *       200:
 *         description: Trader profile updated successfully.
 */
router.patch('/me', validate(updateTraderProfileSchema), tradersController.updateMyTraderProfile);

/**
 * @swagger
 * /traders/me/account:
 *   patch:
 *     summary: Edit account (full name, phone, photo, country, currency) from Profile
 *     tags: ['Trader / Profile']
 *     security:
 *       - bearerAuth: []
 *     description: |
 *       **Use on:** Profile → Edit your account.
 *
 *       Editable: `fullName`, `mobileNumber` (E.164 e.g. `+353212121212`), `profilePhotoUrl`,
 *       `preferredCurrency` (EUR/GBP), **`country`** (same field as signup `POST /auth/register`).
 *       **Profile photo update:** After login → `POST /uploads` (`purpose: profile_photo`) → pass returned `url` as `profilePhotoUrl` here (JSON only, no file on this endpoint).
 *
 *       **Profile photo clear / omit rules:**
 *       - `profilePhotoUrl: "https://..."` → save/replace photo
 *       - `profilePhotoUrl: null` → clear photo (DB NULL); response returns `profilePhotoUrl: null`
 *       - `profilePhotoUrl: ""` → treated as clear (same as null)
 *       - field omitted → keep existing photo unchanged
 *
 *       **Email is locked** (`emailLocked: true` on GET /traders/me) — do not send `email`.
 *       Changing phone sets `mobileVerified: false` and `mobileReverificationRequired: true`.
 *
 *       `GET /traders/me` returns `country` (and `user.country`) for the edit form prefill.
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               fullName: { type: string, example: Brisk Trader }
 *               mobileNumber: { type: string, example: "+353212121212" }
 *               profilePhotoUrl:
 *                 oneOf:
 *                   - { type: string, format: uri }
 *                   - { type: string, enum: [""], description: Clears photo (same as null) }
 *                   - { type: "null", description: Clears photo }
 *                 nullable: true
 *                 description: |
 *                   URL to set photo; `null` or `""` to clear; omit to keep existing.
 *               preferredCurrency: { type: string, example: "EUR", description: "ISO 4217 — active currencies only (e.g. EUR, GBP)." }
 *               country: { type: string, example: Ireland, description: "Country from signup country picker — editable here too." }
 *           examples:
 *             updateCountry:
 *               value: { country: Ireland }
 *             updateAccount:
 *               value:
 *                 fullName: John Trader
 *                 mobileNumber: "+353871234567"
 *                 country: Ireland
 *                 preferredCurrency: EUR
 *             setPhoto:
 *               summary: Set / replace profile photo
 *               value:
 *                 fullName: Sarah Mur
 *                 profilePhotoUrl: https://api.brisk.ie/uploads/files/profile_photo/example.png
 *             clearPhoto:
 *               summary: Remove profile photo
 *               value:
 *                 fullName: Sarah Mur
 *                 profilePhotoUrl: null
 *     responses:
 *       200:
 *         description: Account updated. Full profile in `data` (includes `country`). After clear, `profilePhotoUrl` is null.
 *       400:
 *         description: Validation error (e.g. email change attempted).
 *       409:
 *         description: Mobile number already registered.
 */
router.patch(
  '/me/account',
  validate(updateTraderAccountSchema),
  tradersController.updateMyAccount
);
router.put(
  '/me/account',
  validate(updateTraderAccountSchema),
  tradersController.updateMyAccount
);

/**
 * @swagger
 * /traders/me/personal-info:
 *   put:
 *     summary: Edit Sole Trader business/personal info from Profile
 *     tags: ['Trader / Profile']
 *     security:
 *       - bearerAuth: []
 *     description: |
 *       **Use on:** Profile → Personal / Sole Trader information (after onboarding).
 *
 *       Same body as `PUT /traders/onboarding/personal-info`.
 *       Do **not** use the onboarding path after submit — that returns 403.
 *       Only for `traderType: SOLO`.
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [fullLegalName, addressLine1, city, postcode, country, county]
 *             description: Send `ppsNumber` (Ireland, e.g. 1234567FA) or `niNumber` (UK, e.g. QQ123456C). Format is checked against `country`.
 *             properties:
 *               fullLegalName: { type: string }
 *               ppsNumber: { type: string, example: '1234567FA' }
 *               niNumber: { type: string, example: 'QQ123456C' }
 *               bio: { type: string }
 *               yearsExperience: { type: integer }
 *               addressLine1: { type: string }
 *               addressLine2: { type: string }
 *               city: { type: string }
 *               postcode: { type: string }
 *               country: { type: string, example: Ireland, description: 'Name or ISO code from GET /locations/countries (stored as name)' }
 *               county: { type: string, example: Dublin, description: 'Name or code from GET /locations/counties for the country (stored as name). 400 INVALID_COUNTY if not enabled for that country.' }
 *     responses:
 *       200:
 *         description: Updated. Full profile in `data` (includes `businessInfo`).
 */
router.put(
  '/me/personal-info',
  validate(soloProfileSchema),
  tradersController.updateMyPersonalInfo
);

/**
 * @swagger
 * /traders/me/company-info:
 *   put:
 *     summary: Edit Company trader info from Profile
 *     tags: ['Trader / Profile']
 *     security:
 *       - bearerAuth: []
 *     description: |
 *       **Use on:** Profile → Company information (after onboarding).
 *
 *       Same body as `PUT /traders/onboarding/company-info`.
 *       Do **not** use the onboarding path after submit — that returns 403.
 *       Only for `traderType: COMPANY`.
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [companyName, croNumber, directorFullName, addressLine1, city, postcode, country, county]
 *             properties:
 *               companyName: { type: string }
 *               croNumber: { type: string, example: "12345678" }
 *               vatNumber: { type: string }
 *               directorFullName: { type: string }
 *               bio: { type: string }
 *               yearsExperience: { type: integer }
 *               addressLine1: { type: string }
 *               addressLine2: { type: string }
 *               city: { type: string }
 *               postcode: { type: string }
 *               country: { type: string, example: Ireland, description: 'Name or ISO code from GET /locations/countries (stored as name)' }
 *               county: { type: string, example: Dublin, description: 'Name or code from GET /locations/counties for the country (stored as name). 400 INVALID_COUNTY if not enabled for that country.' }
 *     responses:
 *       200:
 *         description: Updated. Full profile in `data` (includes `businessInfo`).
 */
router.put(
  '/me/company-info',
  validate(companyProfileSchema),
  tradersController.updateMyCompanyInfo
);

/**
 * @swagger
 * /traders/me/bank-details:
 *   put:
 *     summary: Update bank details from Profile (after onboarding)
 *     tags: ['Trader / Profile']
 *     security:
 *       - bearerAuth: []
 *     description: |
 *       **Use on:** Profile → Bank Details (edit/save).
 *
 *       Do **not** use `PUT /traders/onboarding/bank-details` after submit — that returns 403
 *       (`Onboarding has already been submitted and cannot be edited.`).
 *
 *       This endpoint works for submitted / pending / approved traders.
 *       Response is the full profile (`data.bankDetails` refreshed).
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [bankHolderName, bankName, accountNumber, ifscCode]
 *             properties:
 *               bankHolderName: { type: string, example: Brisk Trader Holder }
 *               bankName: { type: string, example: BRISK BANK }
 *               accountNumber: { type: string, example: AC123456789011 }
 *               ifscCode: { type: string, example: IFSC1234 }
 *     responses:
 *       200:
 *         description: Bank details updated. Full profile in `data`.
 */
router.put(
  '/me/bank-details',
  validate(updateTraderBankDetailsSchema),
  tradersController.updateMyBankDetails
);

/**
 * @swagger
 * /traders/me/documents:
 *   put:
 *     summary: Upload/replace a document from Profile (after onboarding)
 *     tags: ['Trader / Profile']
 *     security:
 *       - bearerAuth: []
 *     description: |
 *       **Use on:** Profile → Certifications / Documents (after submit/approval).
 *
 *       Do **not** use `PUT /traders/onboarding/documents` after submit — that returns 403.
 *       List docs with `GET /traders/onboarding` (`documentRequirements.*.uploadStatus`).
 *
 *       Category documents can be uploaded for **active and inactive** trades on the profile
 *       (e.g. before reactivating). For inactive trades, refresh with
 *       `GET /traders/onboarding/document-requirements` (`categoryRules[].isActive`).
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [documentRuleId, fileUrl]
 *             properties:
 *               documentRuleId: { type: string, format: uuid }
 *               fileUrl: { type: string, format: uri }
 *               fileName: { type: string }
 *               expiryDate:
 *                 type: string
 *                 format: date
 *                 nullable: true
 *                 example: '2030-05-31'
 *                 description: Optional expiry date (`YYYY-MM-DD`). Send again when replacing the file.
 *     responses:
 *       200:
 *         description: Document saved. Same onboarding snapshot shape in `data`.
 */
router.put('/me/documents', validate(uploadDocumentSchema), tradersController.updateMyDocuments);

/**
 * @swagger
 * /traders/me/documents/expiring:
 *   get:
 *     summary: Trader Dashboard — documents expired or expiring soon
 *     tags: ['Trader / Profile']
 *     security:
 *       - bearerAuth: []
 *     description: |
 *       Uploaded documents (not REJECTED) whose `expiryDate` has passed or falls within `withinDays`
 *       (default 30 — same window as the expiry reminders). Soonest first. Dates use Ireland time.
 *       Empty `items` = nothing to show. Re-upload via `PUT /traders/me/documents` (`documentRuleId`).
 *     parameters:
 *       - in: query
 *         name: withinDays
 *         schema: { type: integer, minimum: 0, maximum: 365, default: 30 }
 *     responses:
 *       200:
 *         description: Expiring documents.
 *         content:
 *           application/json:
 *             example:
 *               success: true
 *               message: Expiring documents retrieved.
 *               data:
 *                 items:
 *                   - id: '8f0c2a1e-1111-4a5b-9c3d-2e4f5a6b7c8d'
 *                     documentRuleId: 'a1b2c3d4-2222-4e5f-8a9b-0c1d2e3f4a5b'
 *                     documentKey: 'public_liability_insurance'
 *                     documentName: 'Public Liability Insurance'
 *                     scope: 'CATEGORY'
 *                     categoryId: 'c1d2e3f4-3333-4a5b-8c9d-0e1f2a3b4c5d'
 *                     required: true
 *                     fileUrl: 'https://api.brisk.ie/uploads/files/trader_document/insurance.pdf'
 *                     fileName: 'insurance.pdf'
 *                     status: 'APPROVED'
 *                     expiryDate: '2026-10-05'
 *                     daysLeft: 7
 *                     expiryStatus: 'EXPIRING_SOON'
 *                     uploadedAt: '2026-01-10T09:30:00.000Z'
 *                 total: 1
 *                 expiredCount: 0
 *                 expiringSoonCount: 1
 *                 withinDays: 30
 *       404:
 *         description: Trader profile not found.
 */
router.get(
  '/me/documents/expiring',
  validate(expiringDocumentsQuerySchema),
  tradersController.getMyExpiringDocuments
);

/**
 * @swagger
 * /traders/me/reviews:
 *   get:
 *     summary: My ratings & reviews (summary + paginated list)
 *     description: |
 *       Ratings left by customers after job completion (`POST /jobs/{id}/review`).
 *       `summary` is always computed over **all** reviews; `stars`, `search`, `from`/`to` only affect `items` + `meta`.
 *       Default order: `createdAt` desc.
 *
 *       Example: `GET /traders/me/reviews?page=1&limit=10&stars=5&search=drain&from=2026-09-01&to=2026-09-30&sortBy=rating&sortOrder=desc`
 *     tags: ['Trader / Profile']
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - $ref: '#/components/parameters/TraderPage'
 *       - in: query
 *         name: limit
 *         schema: { type: integer, minimum: 1, default: 20, maximum: 100 }
 *       - in: query
 *         name: stars
 *         schema: { type: integer, minimum: 1, maximum: 5 }
 *         description: Filter list by star rating.
 *       - in: query
 *         name: search
 *         schema: { type: string, maxLength: 100, example: drain }
 *         description: Matches review comment, customer name, job ref, job title or category name.
 *       - $ref: '#/components/parameters/TraderDateFrom'
 *       - $ref: '#/components/parameters/TraderDateTo'
 *       - in: query
 *         name: sortBy
 *         schema: { type: string, enum: [createdAt, rating, comment, customerName, jobRef, jobTitle, categoryName], default: createdAt }
 *         description: '`from`/`to` and `createdAt` = date the review was posted.'
 *       - $ref: '#/components/parameters/TraderSortOrder'
 *     responses:
 *       200:
 *         description: Reviews retrieved.
 *         content:
 *           application/json:
 *             example:
 *               success: true
 *               message: Reviews retrieved successfully.
 *               data:
 *                 summary:
 *                   averageRating: 4.7
 *                   totalReviews: 12
 *                   distribution: { '1': 0, '2': 0, '3': 1, '4': 2, '5': 9 }
 *                 items:
 *                   - id: 9b1c2d3e-0000-4000-8000-000000000001
 *                     rating: 5
 *                     comment: Quick and tidy work, highly recommend.
 *                     createdAt: '2026-10-01T14:20:00.000Z'
 *                     customer:
 *                       id: 99a96a2f-bd59-4dbd-ba1a-e5f04412946d
 *                       name: John Murphy
 *                       avatar: https://cdn.brisk.ie/avatars/john.jpg
 *                     job:
 *                       id: 5f2a1b3c-0000-4000-8000-000000000002
 *                       jobRef: BRK-J-000123
 *                       title: Fix leaking kitchen drain
 *                       category: { id: 3f0f23dd-0000-4000-8000-000000000003, name: Plumbing }
 *               meta: { total: 12, page: 1, limit: 20, totalPages: 1 }
 *       400:
 *         $ref: '#/components/responses/TraderListValidationError'
 *       401:
 *         $ref: '#/components/responses/TraderUnauthorized'
 *       403:
 *         $ref: '#/components/responses/TraderForbidden'
 *       404:
 *         description: Trader profile not found.
 *         content:
 *           application/json:
 *             example: { success: false, message: 'Trader profile not found.' }
 */
router.get('/me/reviews', validate(myReviewsQuerySchema), tradersController.getMyReviews);

/**
 * @swagger
 * /traders/me/documents/{documentRuleId}:
 *   delete:
 *     summary: Remove a document from Profile (after onboarding)
 *     tags: ['Trader / Profile']
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: documentRuleId
 *         required: true
 *         schema: { type: string, format: uuid }
 *     responses:
 *       200:
 *         description: Document removed.
 */
router.delete(
  '/me/documents/:documentRuleId',
  validate(documentRuleIdParamSchema),
  tradersController.removeMyDocument
);

/**
 * @swagger
 * /traders/me/categories:
 *   put:
 *     summary: Update trade categories from Profile (after onboarding)
 *     tags: ['Trader / Profile']
 *     security:
 *       - bearerAuth: []
 *     description: |
 *       **Use on:** Profile → Categories.
 *
 *       Do **not** use `PUT /traders/onboarding/categories` after submit — that returns 403.
 *
 *       Trades are **never deleted** from Profile — they are activated / deactivated.
 *       To toggle one trade use `PATCH /traders/me/categories/{categoryId}`.
 *
 *       **Replace by default:** `categoryIds` become the active trades; any omitted trades on the profile become **inactive**
 *       (documents are kept). Set `replace: false` for merge mode. At least one trade must stay active.
 *       Inactive trades get no Discover jobs, incoming jobs, or realtime job alerts.
 *       `selectedCategories` = active trades only; `allCategories[]` = every trade with `isActive`.
 *       Trades being switched off must have no active jobs (`CATEGORY_HAS_ACTIVE_JOBS`).
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [categoryIds]
 *             properties:
 *               categoryIds:
 *                 type: array
 *                 items: { type: string, format: uuid }
 *               replace:
 *                 type: boolean
 *                 description: |
 *                   Profile only. Default true = replace active list. false = merge/add.
 *     responses:
 *       200:
 *         description: Categories updated. Onboarding snapshot in `data` (includes documentRequirements).
 */
router.put('/me/categories', validate(categoriesSchema), tradersController.updateMyCategories);

/**
 * @swagger
 * /traders/me/categories/{categoryId}:
 *   patch:
 *     summary: Activate / deactivate one trade category (Profile → Categories)
 *     tags: ['Trader / Profile']
 *     security:
 *       - bearerAuth: []
 *     description: |
 *       Inactive trade = no Discover jobs, incoming jobs or realtime alerts for it; documents are kept.
 *       The last active trade cannot be deactivated (`LAST_ACTIVE_CATEGORY`).
 *       **Deactivate** is blocked while the trader has running jobs in that trade (My Jobs → Active):
 *       400 `CATEGORY_HAS_ACTIVE_JOBS` with `data.activeJobsCount` and `data.activeJobs[] = { id, jobRef, title, status, categoryId }`.
 *       **Reactivate** (`isActive: true`) requires every required document of that trade to be uploaded
 *       and not rejected — otherwise 400 `CATEGORY_DOCUMENTS_REQUIRED` with
 *       `data.missingDocuments[] = { documentRuleId, name, categoryId, categoryName, reason: NOT_UPLOADED | REJECTED }`.
 *     parameters:
 *       - in: path
 *         name: categoryId
 *         required: true
 *         schema: { type: string, format: uuid }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [isActive]
 *             properties:
 *               isActive: { type: boolean, example: false }
 *     responses:
 *       200:
 *         description: Onboarding snapshot in `data`; `selectedCategories` = active trades, `allCategories[].isActive` = on/off state.
 *       400: { description: 'LAST_ACTIVE_CATEGORY, CATEGORY_HAS_ACTIVE_JOBS, CATEGORY_INACTIVE or CATEGORY_DOCUMENTS_REQUIRED' }
 *       404: { description: Category is not on this trader profile. }
 */
router.patch(
  '/me/categories/:categoryId',
  validate(categoryActiveSchema),
  tradersController.setMyCategoryActive
);

export default router;
