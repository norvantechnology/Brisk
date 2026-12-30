import { Router } from 'express';
import * as surveyAdminController from './admin-surveys.controller';
import { validate } from '../../../middlewares/validate.middleware';
import { adminAuthMiddleware } from '../../../middlewares/admin-auth.middleware';
import { adminModulePermissionMiddleware } from '../../../middlewares/admin-module-permission.middleware';
import {
  surveyConsumerFilterSchema,
  surveyTraderFilterSchema,
  updateSurveyConsumerSchema,
  updateSurveyTraderSchema,
  bulkDeleteSurveyRegistrationsSchema,
  idParamSchema,
} from '../admin-cms/admin-cms.validation';

const router = Router();

router.use(adminAuthMiddleware);
router.use(adminModulePermissionMiddleware('CMS_VIEW', 'CMS_MANAGE'));

/**
 * @swagger
 * /admin/surveys/consumer/stats:
 *   get:
 *     summary: Consumer survey — dashboard numbers (KPI cards)
 *     tags: ['Admin / Surveys']
 *     description: |
 *       **Who uses this:** Admin Panel → Survey Management → Consumer tab (top KPI cards).
 *
 *       **What it returns:** Counts — total signups, today's signups, and how many are NEW / PENDING / REVIEWED / CONTACTED / REJECTED.
 *
 *       **Login needed?** Yes — Admin JWT token required.
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: KPI numbers for consumer survey registrations.
 *       401:
 *         description: Admin not logged in or token expired.
 */
router.get('/consumer/stats', surveyAdminController.getConsumerStats);

/**
 * @swagger
 * /admin/surveys/consumer/export:
 *   get:
 *     summary: Consumer survey — download all signups as CSV
 *     tags: ['Admin / Surveys']
 *     description: |
 *       **Who uses this:** Admin Panel → Consumer tab → **Export CSV** button.
 *
 *       **What it does:** Downloads a spreadsheet file with all matching consumer signups (name, email, phone, country, consents, status, etc.).
 *
 *       **Login needed?** Yes — Admin JWT token required.
 *
 *       Supports the same filters as the list endpoint (search, status, country, age range, consent flags).
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: search
 *         schema: { type: string }
 *         description: Search by name, email, phone, or registration code (CS-####)
 *       - in: query
 *         name: status
 *         schema: { type: string, enum: [NEW, PENDING, REVIEWED, CONTACTED, REJECTED] }
 *         description: Filter by CRM status
 *       - in: query
 *         name: country
 *         schema: { type: string }
 *         description: Filter by country
 *       - in: query
 *         name: county
 *         schema: { type: string }
 *         description: Filter by county (legacy / optional field)
 *       - in: query
 *         name: ageRange
 *         schema: { type: string }
 *         description: Filter by age range e.g. 18-29
 *       - in: query
 *         name: dateFilter
 *         schema: { type: string, enum: [all, today, thisWeek, thisMonth] }
 *         description: Admin All Dates dropdown (all / today / thisWeek / thisMonth)
 *       - in: query
 *         name: consentLaunchUpdates
 *         schema: { type: string, enum: [true, false] }
 *       - in: query
 *         name: consentMarketing
 *         schema: { type: string, enum: [true, false] }
 *       - in: query
 *         name: consentPartnerComm
 *         schema: { type: string, enum: [true, false] }
 *       - in: query
 *         name: sort
 *         schema: { type: string, enum: [newest, oldest] }
 *         description: Sort by submission date (default newest first)
 *       - in: query
 *         name: sortBy
 *         schema: { type: string, enum: [name, status, submittedAt] }
 *       - in: query
 *         name: sortOrder
 *         schema: { type: string, enum: [asc, desc] }
 *       - in: query
 *         name: dateFrom
 *         schema: { type: string, format: date, example: '2026-08-28' }
 *         description: Filter by submission date from (inclusive). Use with dateTo.
 *       - in: query
 *         name: dateTo
 *         schema: { type: string, format: date, example: '2026-09-10' }
 *         description: Filter by submission date to (inclusive). Use with dateFrom.
 *       - in: query
 *         name: submittedFrom
 *         schema: { type: string, format: date-time }
 *         description: Legacy alias for dateFrom (ISO date or datetime)
 *       - in: query
 *         name: submittedTo
 *         schema: { type: string, format: date-time }
 *         description: Legacy alias for dateTo (ISO date or datetime)
 *     responses:
 *       200:
 *         description: CSV file download.
 *       401:
 *         description: Admin not logged in or token expired.
 */
router.get('/consumer/export', validate(surveyConsumerFilterSchema), surveyAdminController.exportConsumers);

/**
 * @swagger
 * /admin/surveys/consumer:
 *   get:
 *     summary: Consumer survey — list all signups (table view)
 *     tags: ['Admin / Surveys']
 *     description: |
 *       **Who uses this:** Admin Panel → Survey Management → Consumer tab (main table).
 *
 *       **What it does:** Shows paginated list of everyone who submitted the consumer survey on the website.
 *       Each row has code CS-####, name, email, phone, country, consents, status, and submission date.
 *
 *       **Login needed?** Yes — Admin JWT token required.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: page
 *         schema: { type: integer, default: 1 }
 *         description: Page number for pagination
 *       - in: query
 *         name: limit
 *         schema: { type: integer, default: 10 }
 *         description: Rows per page (max 100)
 *       - in: query
 *         name: search
 *         schema: { type: string }
 *         description: Search by name, email, phone, or CS-#### code
 *       - in: query
 *         name: status
 *         schema: { type: string, enum: [NEW, PENDING, REVIEWED, CONTACTED, REJECTED] }
 *       - in: query
 *         name: country
 *         schema: { type: string }
 *       - in: query
 *         name: county
 *         schema: { type: string }
 *       - in: query
 *         name: ageRange
 *         schema: { type: string }
 *         description: e.g. 18-29 or 18–29 (en-dash and hyphen both match)
 *       - in: query
 *         name: dateFilter
 *         schema: { type: string, enum: [all, today, thisWeek, thisMonth] }
 *         description: |
 *           Admin "All Dates" dropdown:
 *           - all = no date limit
 *           - today = submitted today
 *           - thisWeek = from Monday of current week
 *           - thisMonth = from 1st of current month
 *           Example: /admin/surveys/consumer?dateFilter=today
 *       - in: query
 *         name: consentLaunchUpdates
 *         schema: { type: string, enum: [true, false] }
 *       - in: query
 *         name: consentMarketing
 *         schema: { type: string, enum: [true, false] }
 *       - in: query
 *         name: consentPartnerComm
 *         schema: { type: string, enum: [true, false] }
 *       - in: query
 *         name: sortBy
 *         schema: { type: string, enum: [registrationCode, name, email, phone, country, county, ageRange, consentLaunchUpdates, consentMarketing, consentPartnerComm, status, reviewedBy, submittedAt, updatedAt] }
 *         description: |
 *           Any table column (`name` = full name, `reviewedBy` = admin full name). Empty values are listed last.
 *           Example: /admin/surveys/consumer?sortBy=name&sortOrder=asc
 *       - in: query
 *         name: sortOrder
 *         schema: { type: string, enum: [asc, desc] }
 *         description: Default `desc` for submittedAt/updatedAt, `asc` for other columns.
 *       - in: query
 *         name: sort
 *         schema: { type: string, enum: [newest, oldest] }
 *         description: Legacy date sort (used only when sortBy is not provided)
 *       - in: query
 *         name: dateFrom
 *         schema: { type: string, format: date, example: '2026-08-28' }
 *         description: |
 *           Custom date range start (filters `submittedAt`, inclusive).
 *           Example: `/admin/surveys/consumer?dateFrom=2026-08-28&dateTo=2026-09-10`
 *       - in: query
 *         name: dateTo
 *         schema: { type: string, format: date, example: '2026-09-10' }
 *         description: Custom date range end (filters `submittedAt`, inclusive through end of day)
 *       - in: query
 *         name: submittedFrom
 *         schema: { type: string, format: date-time }
 *         description: Legacy alias for dateFrom (ISO date or datetime)
 *       - in: query
 *         name: submittedTo
 *         schema: { type: string, format: date-time }
 *         description: Legacy alias for dateTo (ISO date or datetime)
 *     responses:
 *       200:
 *         description: Paginated list of consumer survey registrations.
 *         content:
 *           application/json:
 *             example:
 *               success: true
 *               message: Survey consumer registrations retrieved successfully.
 *               data:
 *                 meta: { total: 120, page: 1, limit: 10, totalPages: 12 }
 *                 registrations:
 *                   - id: a3b4c5d6-0000-4000-8000-000000000091
 *                     registrationCode: CS-0120
 *                     fullName: Ciara Walsh
 *                     email: ciara@example.com
 *                     phone: '+353861112223'
 *                     country: Ireland
 *                     county: Cork
 *                     ageRange: 30-44
 *                     consentLaunchUpdates: true
 *                     consentMarketing: false
 *                     consentPartnerComm: false
 *                     agreementAccepted: true
 *                     status: NEW
 *                     notes: null
 *                     submittedAt: '2026-09-30T09:00:00.000Z'
 *                     reviewedById: null
 *                     createdAt: '2026-09-30T09:00:00.000Z'
 *                     updatedAt: '2026-09-30T09:00:00.000Z'
 *                     reviewedBy: null
 *       400: { $ref: '#/components/responses/AdminListValidationError' }
 *       401: { $ref: '#/components/responses/AdminUnauthorized' }
 */
router.get('/consumer', validate(surveyConsumerFilterSchema), surveyAdminController.listConsumers);

/**
 * @swagger
 * /admin/surveys/consumer/{id}:
 *   get:
 *     summary: Consumer survey — view one signup (detail popup)
 *     tags: ['Admin / Surveys']
 *     description: |
 *       **Who uses this:** Admin Panel → Consumer tab → click **View** on a row.
 *
 *       **What it does:** Returns full details for one consumer signup by database ID (UUID).
 *
 *       **Login needed?** Yes — Admin JWT token required.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string, format: uuid }
 *         description: Registration UUID from the list response
 *     responses:
 *       200:
 *         description: Full registration detail including admin notes and reviewer info.
 *       404:
 *         description: Registration not found.
 */
router.get('/consumer/:id', validate(idParamSchema), surveyAdminController.getConsumer);

/**
 * @swagger
 * /admin/surveys/consumer/bulk-delete:
 *   post:
 *     summary: Consumer survey — bulk delete registrations
 *     tags: ['Admin / Surveys']
 *     description: Delete multiple consumer survey registrations by ID array.
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [ids]
 *             properties:
 *               ids:
 *                 type: array
 *                 items: { type: string, format: uuid }
 *                 example: ['11111111-1111-1111-1111-111111111111']
 *     responses:
 *       200:
 *         description: Deleted count returned.
 */
router.post(
  '/consumer/bulk-delete',
  validate(bulkDeleteSurveyRegistrationsSchema),
  surveyAdminController.bulkDeleteConsumers
);

/**
 * @swagger
 * /admin/surveys/consumer/{id}:
 *   patch:
 *     summary: Consumer survey — update status or add notes
 *     tags: ['Admin / Surveys']
 *     description: |
 *       **Who uses this:** Admin Panel → Consumer tab → **Edit** / status change on a row.
 *
 *       **What it does:** Lets admin staff mark a signup as REVIEWED, CONTACTED, REJECTED, etc. and add internal CRM notes.
 *
 *       **Login needed?** Yes — Admin JWT token required.
 *     security:
 *       - bearerAuth: []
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
 *               status:
 *                 type: string
 *                 enum: [NEW, PENDING, REVIEWED, CONTACTED, REJECTED]
 *                 description: CRM follow-up status
 *               notes:
 *                 type: string
 *                 description: Internal admin notes (not shown to the user)
 *     responses:
 *       200:
 *         description: Registration updated successfully.
 *       404:
 *         description: Registration not found.
 *   delete:
 *     summary: Consumer survey — delete one registration
 *     tags: ['Admin / Surveys']
 *     description: Single delete by unique registration ID.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string, format: uuid }
 *     responses:
 *       200:
 *         description: Registration deleted.
 *       404:
 *         description: Registration not found.
 */
router.patch('/consumer/:id', validate(updateSurveyConsumerSchema), surveyAdminController.updateConsumer);
router.delete('/consumer/:id', validate(idParamSchema), surveyAdminController.deleteConsumer);

/**
 * @swagger
 * /admin/surveys/trader/stats:
 *   get:
 *     summary: Trader survey — dashboard numbers (KPI cards)
 *     tags: ['Admin / Surveys']
 *     description: |
 *       **Who uses this:** Admin Panel → Survey Management → Trader tab (top KPI cards).
 *
 *       **What it returns:** Counts — total trader signups, today's signups, and status breakdown (NEW / PENDING / REVIEWED / CONTACTED / REJECTED).
 *
 *       **Login needed?** Yes — Admin JWT token required.
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: KPI numbers for trader survey registrations.
 *       401:
 *         description: Admin not logged in or token expired.
 */
router.get('/trader/stats', surveyAdminController.getTraderStats);

/**
 * @swagger
 * /admin/surveys/trader/export:
 *   get:
 *     summary: Trader survey — download all signups as CSV
 *     tags: ['Admin / Surveys']
 *     description: |
 *       **Who uses this:** Admin Panel → Trader tab → **Export CSV** button.
 *
 *       **What it does:** Downloads a spreadsheet with all matching trader signups (name, company, email, phone, country, website, consents, status).
 *
 *       **Login needed?** Yes — Admin JWT token required.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: search
 *         schema: { type: string }
 *         description: Search by name, company, email, phone, or TS-#### code
 *       - in: query
 *         name: status
 *         schema: { type: string, enum: [NEW, PENDING, REVIEWED, CONTACTED, REJECTED] }
 *       - in: query
 *         name: country
 *         schema: { type: string }
 *       - in: query
 *         name: consentLaunchUpdates
 *         schema: { type: string, enum: [true, false] }
 *       - in: query
 *         name: consentMarketing
 *         schema: { type: string, enum: [true, false] }
 *       - in: query
 *         name: consentPartnerComm
 *         schema: { type: string, enum: [true, false] }
 *       - in: query
 *         name: sort
 *         schema: { type: string, enum: [newest, oldest] }
 *       - in: query
 *         name: dateFrom
 *         schema: { type: string, format: date, example: '2026-08-28' }
 *         description: Filter by submission date from (inclusive). Use with dateTo.
 *       - in: query
 *         name: dateTo
 *         schema: { type: string, format: date, example: '2026-09-10' }
 *         description: Filter by submission date to (inclusive). Use with dateFrom.
 *       - in: query
 *         name: submittedFrom
 *         schema: { type: string, format: date-time }
 *         description: Legacy alias for dateFrom
 *       - in: query
 *         name: submittedTo
 *         schema: { type: string, format: date-time }
 *         description: Legacy alias for dateTo
 *     responses:
 *       200:
 *         description: CSV file download.
 *       401:
 *         description: Admin not logged in or token expired.
 */
router.get('/trader/export', validate(surveyTraderFilterSchema), surveyAdminController.exportTraders);

/**
 * @swagger
 * /admin/surveys/trader:
 *   get:
 *     summary: Trader survey — list all signups (table view)
 *     tags: ['Admin / Surveys']
 *     description: |
 *       **Who uses this:** Admin Panel → Survey Management → Trader tab (main table).
 *
 *       **What it does:** Shows paginated list of tradespersons who submitted the trader survey on the website.
 *       Each row has code TS-####, name, company, email, phone, country, consents, status.
 *
 *       **Login needed?** Yes — Admin JWT token required.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: page
 *         schema: { type: integer, default: 1 }
 *       - in: query
 *         name: limit
 *         schema: { type: integer, default: 10 }
 *       - in: query
 *         name: search
 *         schema: { type: string }
 *         description: Search by name, company, email, phone, or TS-#### code
 *       - in: query
 *         name: status
 *         schema: { type: string, enum: [NEW, PENDING, REVIEWED, CONTACTED, REJECTED] }
 *       - in: query
 *         name: country
 *         schema: { type: string }
 *       - in: query
 *         name: consentLaunchUpdates
 *         schema: { type: string, enum: [true, false] }
 *       - in: query
 *         name: consentMarketing
 *         schema: { type: string, enum: [true, false] }
 *       - in: query
 *         name: consentPartnerComm
 *         schema: { type: string, enum: [true, false] }
 *       - in: query
 *         name: sort
 *         schema: { type: string, enum: [newest, oldest] }
 *       - in: query
 *         name: sortBy
 *         schema: { type: string, enum: [registrationCode, name, companyName, email, phone, country, companyWebsite, consentLaunchUpdates, consentMarketing, consentPartnerComm, status, reviewedBy, submittedAt, updatedAt] }
 *         description: Any table column (`name` = full name, `reviewedBy` = admin full name). Empty values are listed last.
 *       - in: query
 *         name: sortOrder
 *         schema: { type: string, enum: [asc, desc] }
 *         description: Default `desc` for submittedAt/updatedAt, `asc` for other columns.
 *       - in: query
 *         name: dateFrom
 *         schema: { type: string, format: date, example: '2026-08-28' }
 *         description: |
 *           Custom date range start (filters `submittedAt`, inclusive).
 *           Example: `/admin/surveys/trader?dateFrom=2026-08-28&dateTo=2026-09-10`
 *       - in: query
 *         name: dateTo
 *         schema: { type: string, format: date, example: '2026-09-10' }
 *         description: Custom date range end (filters `submittedAt`, inclusive through end of day)
 *       - in: query
 *         name: submittedFrom
 *         schema: { type: string, format: date-time }
 *         description: Legacy alias for dateFrom
 *       - in: query
 *         name: submittedTo
 *         schema: { type: string, format: date-time }
 *         description: Legacy alias for dateTo
 *     responses:
 *       200:
 *         description: Paginated list of trader survey registrations.
 *         content:
 *           application/json:
 *             example:
 *               success: true
 *               message: Survey trader registrations retrieved successfully.
 *               data:
 *                 meta: { total: 45, page: 1, limit: 10, totalPages: 5 }
 *                 registrations:
 *                   - id: b4c5d6e7-0000-4000-8000-000000000092
 *                     registrationCode: TS-0045
 *                     fullName: Liam Byrne
 *                     companyName: Byrne Electrical Ltd
 *                     email: liam@byrne-electrical.ie
 *                     phone: '+353871234000'
 *                     country: Ireland
 *                     companyWebsite: 'https://byrne-electrical.ie'
 *                     consentLaunchUpdates: true
 *                     consentMarketing: true
 *                     consentPartnerComm: false
 *                     agreementAccepted: true
 *                     status: CONTACTED
 *                     notes: Interested in launch pricing.
 *                     submittedAt: '2026-09-29T14:00:00.000Z'
 *                     reviewedById: 0f1e2d3c-0000-4000-8000-000000000001
 *                     createdAt: '2026-09-29T14:00:00.000Z'
 *                     updatedAt: '2026-10-01T09:00:00.000Z'
 *                     reviewedBy: { id: 0f1e2d3c-0000-4000-8000-000000000001, fullName: Snehal Patel, email: admin@brisk.ie }
 *       400: { $ref: '#/components/responses/AdminListValidationError' }
 *       401: { $ref: '#/components/responses/AdminUnauthorized' }
 */
router.get('/trader', validate(surveyTraderFilterSchema), surveyAdminController.listTraders);

/**
 * @swagger
 * /admin/surveys/trader/{id}:
 *   get:
 *     summary: Trader survey — view one signup (detail popup)
 *     tags: ['Admin / Surveys']
 *     description: |
 *       **Who uses this:** Admin Panel → Trader tab → click **View** on a row.
 *
 *       **What it does:** Returns full details for one trader signup by database ID (UUID).
 *
 *       **Login needed?** Yes — Admin JWT token required.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string, format: uuid }
 *     responses:
 *       200:
 *         description: Full registration detail including company info and admin notes.
 *       404:
 *         description: Registration not found.
 */
router.get('/trader/:id', validate(idParamSchema), surveyAdminController.getTrader);

/**
 * @swagger
 * /admin/surveys/trader/bulk-delete:
 *   post:
 *     summary: Trader survey — bulk delete registrations
 *     tags: ['Admin / Surveys']
 *     description: Delete multiple trader survey registrations by ID array.
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [ids]
 *             properties:
 *               ids:
 *                 type: array
 *                 items: { type: string, format: uuid }
 *     responses:
 *       200:
 *         description: Deleted count returned.
 */
router.post(
  '/trader/bulk-delete',
  validate(bulkDeleteSurveyRegistrationsSchema),
  surveyAdminController.bulkDeleteTraders
);

/**
 * @swagger
 * /admin/surveys/trader/{id}:
 *   patch:
 *     summary: Trader survey — update status or add notes
 *     tags: ['Admin / Surveys']
 *     description: |
 *       **Who uses this:** Admin Panel → Trader tab → **Edit** / status change on a row.
 *
 *       **What it does:** Lets admin mark a trader signup as REVIEWED, CONTACTED, REJECTED, etc. and add internal notes.
 *
 *       **Login needed?** Yes — Admin JWT token required.
 *     security:
 *       - bearerAuth: []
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
 *               status:
 *                 type: string
 *                 enum: [NEW, PENDING, REVIEWED, CONTACTED, REJECTED]
 *               notes:
 *                 type: string
 *                 description: Internal admin notes
 *     responses:
 *       200:
 *         description: Registration updated successfully.
 *       404:
 *         description: Registration not found.
 *   delete:
 *     summary: Trader survey — delete one registration
 *     tags: ['Admin / Surveys']
 *     description: Single delete by unique registration ID.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string, format: uuid }
 *     responses:
 *       200:
 *         description: Registration deleted.
 *       404:
 *         description: Registration not found.
 */
router.patch('/trader/:id', validate(updateSurveyTraderSchema), surveyAdminController.updateTrader);
router.delete('/trader/:id', validate(idParamSchema), surveyAdminController.deleteTrader);

export default router;
