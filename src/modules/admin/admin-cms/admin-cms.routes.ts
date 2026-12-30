import { Router } from 'express';
import * as cmsAdminController from './admin-cms.controller';
import * as pageSectionsAdminController from './page-sections.controller';
import { validate } from '../../../middlewares/validate.middleware';
import { adminAuthMiddleware } from '../../../middlewares/admin-auth.middleware';
import { adminModulePermissionMiddleware } from '../../../middlewares/admin-module-permission.middleware';
import {
  listCmsPagesSchema,
  listCmsSocialLinksSchema,
  listCmsFaqCategoriesSchema,
  listCmsFaqsSchema,
  listCmsTestimonialsSchema,
  listCmsLegalPoliciesSchema,
  idParamSchema,
  createPageSchema,
  updatePageSchema,
  createSocialLinkSchema,
  updateSocialLinkSchema,
  createFaqCategorySchema,
  createFaqSchema,
  updateFaqSchema,
  reorderFaqsSchema,
  createTestimonialSchema,
  updateTestimonialSchema,
  testimonialStatusSchema,
  testimonialSortOrderSchema,
  createLegalPolicySchema,
  updateLegalPolicySchema,
  publishLegalVersionSchema,
  updateSeoSchema,
  updateContactSettingsSchema,
  upsertEmailSettingsSchema,
  testEmailSettingsSchema,
  dashboardAuditSchema,
} from './admin-cms.validation';
import {
  upsertPageSectionSchema,
  updatePageSectionSchema,
  pageSlugSectionKeyParamsSchema,
  pageSlugParamSchema,
  createMarketingPageSchema,
  sectionIdParamSchema,
  createSectionItemSchema,
  updateSectionItemSchema,
  sectionItemIdParamSchema,
  sectionItemSortOrderSchema,
  sectionStatusSchema,
  sectionSortOrderSchema,
  sectionItemStatusSchema,
  updateSectionByIdSchema,
} from '../../cms/page-sections.validation';

import homeAdminRoutes from './home-admin.routes';

const router = Router();

// Apply Admin Auth Middleware across all CMS admin routes
router.use(adminAuthMiddleware);
router.use(adminModulePermissionMiddleware('CMS_VIEW', 'CMS_MANAGE'));

// ==========================================
// CMS DASHBOARD
// ==========================================

/**
 * @swagger
 * /admin/cms/dashboard/stats:
 *   get:
 *     summary: Retrieve CMS Dashboard KPI Stat Cards
 *     tags: ['Admin / Website / Dashboard']
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: CMS dashboard stats retrieved successfully.
 *       401:
 *         description: Missing or invalid Admin JWT token.
 */
router.get('/dashboard/stats', cmsAdminController.getCmsDashboardStats);

/**
 * @swagger
 * /admin/cms/dashboard/audit:
 *   get:
 *     summary: Retrieve Recent CMS Audit Activity Log
 *     tags: ['Admin / Website / Dashboard']
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - $ref: '#/components/parameters/AdminPage'
 *       - in: query
 *         name: limit
 *         schema: { type: integer, minimum: 1, maximum: 100, default: 20 }
 *       - in: query
 *         name: search
 *         description: Description, event type or actor label contains.
 *         schema: { type: string }
 *       - in: query
 *         name: eventType
 *         schema: { type: string, example: CMS_PAGE_UPDATED }
 *       - in: query
 *         name: actorType
 *         schema: { type: string, enum: [ADMIN, TRADER, CUSTOMER, SYSTEM] }
 *       - in: query
 *         name: subjectType
 *         schema: { type: string, example: CmsStaticPage }
 *       - $ref: '#/components/parameters/AdminDateFrom'
 *       - $ref: '#/components/parameters/AdminDateTo'
 *       - in: query
 *         name: sortBy
 *         schema: { type: string, enum: [eventType, actorType, actorLabel, subjectType, description, createdAt], default: createdAt }
 *       - $ref: '#/components/parameters/AdminSortOrder'
 *     responses:
 *       200:
 *         description: CMS audit page.
 *         content:
 *           application/json:
 *             example:
 *               success: true
 *               message: CMS dashboard audit activity retrieved successfully.
 *               data:
 *                 items:
 *                   - id: 1a2b3c4d-0000-4000-8000-000000000080
 *                     eventType: CMS_PAGE_UPDATED
 *                     actorType: ADMIN
 *                     actorId: 0f1e2d3c-0000-4000-8000-000000000001
 *                     actorLabel: Snehal Patel (SUPER_ADMIN)
 *                     subjectType: CmsStaticPage
 *                     subjectId: 2b3c4d5e-0000-4000-8000-000000000081
 *                     description: 'Updated page: "About Us".'
 *                     createdAt: '2026-10-01T10:00:00.000Z'
 *                 meta: { total: 35, page: 1, limit: 20, totalPages: 2 }
 *       400: { $ref: '#/components/responses/AdminListValidationError' }
 *       401: { $ref: '#/components/responses/AdminUnauthorized' }
 */
router.get('/dashboard/audit', validate(dashboardAuditSchema), cmsAdminController.getCmsDashboardAudit);

// ==========================================
// WEBSITE PAGES
// ==========================================

/**
 * @swagger
 * /admin/cms/pages:
 *   get:
 *     summary: List Website Pages (Paginated, Search, Status & Audience Filters)
 *     tags: ['Admin / Website / Pages']
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: page
 *         schema: { type: integer, default: 1 }
 *         description: Page number for pagination.
 *       - in: query
 *         name: limit
 *         schema: { type: integer, default: 10 }
 *         description: Number of items per page.
 *       - in: query
 *         name: search
 *         schema: { type: string }
 *         description: Search by page title or slug.
 *       - in: query
 *         name: status
 *         schema: { type: string, enum: [DRAFT, PUBLISHED, ARCHIVED] }
 *         description: Filter by publish status.
 *       - in: query
 *         name: audience
 *         schema: { type: string, enum: [BOTH, CUSTOMER, TRADER] }
 *         description: Filter by target audience.
 *       - $ref: '#/components/parameters/AdminDateFrom'
 *       - $ref: '#/components/parameters/AdminDateTo'
 *       - in: query
 *         name: sortBy
 *         description: '`updatedBy` = admin full name. `from`/`to` filter updatedAt (Last Updated).'
 *         schema: { type: string, enum: [title, slug, targetAudience, status, isActive, updatedBy, createdAt, updatedAt], default: updatedAt }
 *       - $ref: '#/components/parameters/AdminSortOrder'
 *       - in: query
 *         name: sort
 *         schema: { type: string, enum: [newest, oldest] }
 *         description: Legacy updatedAt order — ignored when `sortBy` is sent.
 *     responses:
 *       200:
 *         description: Website pages page.
 *         content:
 *           application/json:
 *             example:
 *               success: true
 *               message: Website pages retrieved successfully.
 *               data:
 *                 meta: { total: 6, page: 1, limit: 10, totalPages: 1 }
 *                 pages:
 *                   - id: 2b3c4d5e-0000-4000-8000-000000000081
 *                     title: About Us
 *                     slug: about-us
 *                     content: '<p>Brisk connects customers with trusted local trades.</p>'
 *                     targetAudience: BOTH
 *                     status: PUBLISHED
 *                     isActive: true
 *                     updatedById: 0f1e2d3c-0000-4000-8000-000000000001
 *                     createdAt: '2026-06-01T09:00:00.000Z'
 *                     updatedAt: '2026-10-01T10:00:00.000Z'
 *                     updatedBy: { id: 0f1e2d3c-0000-4000-8000-000000000001, fullName: Snehal Patel, email: admin@brisk.ie }
 *       400: { $ref: '#/components/responses/AdminListValidationError' }
 *       401: { $ref: '#/components/responses/AdminUnauthorized' }
 */
router.get('/pages', validate(listCmsPagesSchema), cmsAdminController.listPages);

/**
 * @swagger
 * /admin/cms/pages:
 *   post:
 *     summary: Create new Website Page
 *     tags: ['Admin / Website / Pages']
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - title
 *               - slug
 *             properties:
 *               title: { type: string, example: 'About BRISK' }
 *               slug: { type: string, example: 'about-brisk' }
 *               content: { type: string, example: '<p>About BRISK content...</p>' }
 *               targetAudience: { type: string, enum: [BOTH, CUSTOMER, TRADER], example: 'BOTH' }
 *               status: { type: string, enum: [DRAFT, PUBLISHED, ARCHIVED], example: 'DRAFT' }
 *               isActive: { type: boolean, example: true }
 *     responses:
 *       201:
 *         description: Website page created successfully.
 *       400:
 *         description: Validation error.
 *       409:
 *         description: Page slug conflict.
 */
router.post('/pages', validate(createPageSchema), cmsAdminController.createPage);

/**
 * @swagger
 * /admin/cms/pages/{id}:
 *   get:
 *     summary: Get Website Page detail by ID
 *     tags: ['Admin / Website / Pages']
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string, format: uuid }
 *     responses:
 *       200:
 *         description: Website page retrieved successfully.
 *       404:
 *         description: Website page not found.
 */
router.get('/pages/:id', validate(idParamSchema), cmsAdminController.getPage);

/**
 * @swagger
 * /admin/cms/pages/{id}:
 *   patch:
 *     summary: Update Website Page
 *     tags: ['Admin / Website / Pages']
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
 *               title: { type: string }
 *               slug: { type: string }
 *               content: { type: string }
 *               targetAudience: { type: string, enum: [BOTH, CUSTOMER, TRADER] }
 *               status: { type: string, enum: [DRAFT, PUBLISHED, ARCHIVED] }
 *               isActive: { type: boolean }
 *     responses:
 *       200:
 *         description: Website page updated successfully.
 *       404:
 *         description: Website page not found.
 */
router.patch('/pages/:id', validate(updatePageSchema), cmsAdminController.updatePage);

/**
 * @swagger
 * /admin/cms/pages/{id}/toggle:
 *   patch:
 *     summary: Toggle Website Page active status
 *     tags: ['Admin / Website / Pages']
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string, format: uuid }
 *     responses:
 *       200:
 *         description: Website page active status toggled successfully.
 *       404:
 *         description: Website page not found.
 */
router.patch('/pages/:id/toggle', validate(idParamSchema), cmsAdminController.togglePageActive);

/**
 * @swagger
 * /admin/cms/pages/{id}/duplicate:
 *   post:
 *     summary: Duplicate Website Page
 *     tags: ['Admin / Website / Pages']
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string, format: uuid }
 *     responses:
 *       201:
 *         description: Website page duplicated successfully.
 *       404:
 *         description: Website page not found.
 */
router.post('/pages/:id/duplicate', validate(idParamSchema), cmsAdminController.duplicatePage);

/**
 * @swagger
 * /admin/cms/pages/{id}:
 *   delete:
 *     summary: Delete Website Page
 *     tags: ['Admin / Website / Pages']
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string, format: uuid }
 *     responses:
 *       200:
 *         description: Website page deleted successfully.
 *       404:
 *         description: Website page not found.
 */
router.delete('/pages/:id', validate(idParamSchema), cmsAdminController.deletePage);

// ==========================================
// SOCIAL LINKS
// ==========================================

/**
 * @swagger
 * /admin/cms/social-links:
 *   get:
 *     summary: List Social Links (Paginated, Search & Status Filters)
 *     tags: ['Admin / Website / Social Links']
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
 *         description: Search by platform name or profile URL.
 *       - in: query
 *         name: status
 *         schema: { type: string, enum: [ACTIVE, INACTIVE] }
 *       - $ref: '#/components/parameters/AdminDateFrom'
 *       - $ref: '#/components/parameters/AdminDateTo'
 *       - in: query
 *         name: sortBy
 *         description: Omit for display order (sortOrder ascending). `from`/`to` filter createdAt.
 *         schema: { type: string, enum: [platform, profileUrl, sortOrder, status, createdAt, updatedAt] }
 *       - $ref: '#/components/parameters/AdminSortOrder'
 *     responses:
 *       200:
 *         description: Social links page.
 *         content:
 *           application/json:
 *             example:
 *               success: true
 *               message: Social links retrieved successfully.
 *               data:
 *                 meta: { total: 4, page: 1, limit: 10, totalPages: 1 }
 *                 socialLinks:
 *                   - id: 3c4d5e6f-0000-4000-8000-000000000082
 *                     platform: LinkedIn
 *                     profileUrl: 'https://linkedin.com/company/brisk'
 *                     sortOrder: 0
 *                     status: ACTIVE
 *                     createdAt: '2026-06-01T09:00:00.000Z'
 *                     updatedAt: '2026-06-01T09:00:00.000Z'
 *       400: { $ref: '#/components/responses/AdminListValidationError' }
 *       401: { $ref: '#/components/responses/AdminUnauthorized' }
 */
router.get('/social-links', validate(listCmsSocialLinksSchema), cmsAdminController.listSocialLinks);

/**
 * @swagger
 * /admin/cms/social-links:
 *   post:
 *     summary: Create new Social Link
 *     tags: ['Admin / Website / Social Links']
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - platform
 *               - profileUrl
 *             properties:
 *               platform: { type: string, example: 'LinkedIn' }
 *               profileUrl: { type: string, example: 'https://linkedin.com/company/brisk' }
 *               sortOrder: { type: integer, example: 0 }
 *               status: { type: string, enum: [ACTIVE, INACTIVE], example: 'ACTIVE' }
 *     responses:
 *       201:
 *         description: Social link created successfully.
 *       400:
 *         description: Validation error.
 */
router.post('/social-links', validate(createSocialLinkSchema), cmsAdminController.createSocialLink);

/**
 * @swagger
 * /admin/cms/social-links/{id}:
 *   patch:
 *     summary: Update Social Link
 *     tags: ['Admin / Website / Social Links']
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
 *               platform: { type: string }
 *               profileUrl: { type: string }
 *               sortOrder: { type: integer }
 *               status: { type: string, enum: [ACTIVE, INACTIVE] }
 *     responses:
 *       200:
 *         description: Social link updated successfully.
 *       404:
 *         description: Social link not found.
 */
router.patch('/social-links/:id', validate(updateSocialLinkSchema), cmsAdminController.updateSocialLink);

/**
 * @swagger
 * /admin/cms/social-links/{id}:
 *   delete:
 *     summary: Delete Social Link
 *     tags: ['Admin / Website / Social Links']
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string, format: uuid }
 *     responses:
 *       200:
 *         description: Social link deleted successfully.
 *       404:
 *         description: Social link not found.
 */
router.delete('/social-links/:id', validate(idParamSchema), cmsAdminController.deleteSocialLink);

// ==========================================
// FAQ CATEGORIES & FAQS
// ==========================================

/**
 * @swagger
 * /admin/cms/faq-categories:
 *   get:
 *     summary: List FAQ Categories
 *     tags: ['Admin / Website / FAQ']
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
 *         description: Name or slug.
 *         schema: { type: string }
 *       - $ref: '#/components/parameters/AdminDateFrom'
 *       - $ref: '#/components/parameters/AdminDateTo'
 *       - in: query
 *         name: sortBy
 *         description: Omit for name A→Z. `faqsCount` = FAQs in the category. `from`/`to` filter createdAt.
 *         schema: { type: string, enum: [name, slug, faqsCount, createdAt, updatedAt] }
 *       - $ref: '#/components/parameters/AdminSortOrder'
 *     responses:
 *       200:
 *         description: FAQ categories page.
 *         content:
 *           application/json:
 *             example:
 *               success: true
 *               message: FAQ categories retrieved successfully.
 *               data:
 *                 meta: { total: 3, page: 1, limit: 10, totalPages: 1 }
 *                 faqCategories:
 *                   - id: 4d5e6f70-0000-4000-8000-000000000083
 *                     name: Payments
 *                     slug: payments
 *                     createdAt: '2026-06-01T09:00:00.000Z'
 *                     updatedAt: '2026-06-01T09:00:00.000Z'
 *                     _count: { faqs: 5 }
 *       400: { $ref: '#/components/responses/AdminListValidationError' }
 *       401: { $ref: '#/components/responses/AdminUnauthorized' }
 */
router.get('/faq-categories', validate(listCmsFaqCategoriesSchema), cmsAdminController.listFaqCategories);

/**
 * @swagger
 * /admin/cms/faq-categories:
 *   post:
 *     summary: Create FAQ Category
 *     tags: ['Admin / Website / FAQ']
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - name
 *               - slug
 *             properties:
 *               name: { type: string, example: 'Payments' }
 *               slug: { type: string, example: 'payments' }
 *     responses:
 *       201:
 *         description: FAQ category created successfully.
 *       409:
 *         description: FAQ category slug conflict.
 */
router.post('/faq-categories', validate(createFaqCategorySchema), cmsAdminController.createFaqCategory);

/**
 * @swagger
 * /admin/cms/faqs:
 *   get:
 *     summary: List FAQs (Paginated, Search, Category, Audience & Status Filters)
 *     tags: ['Admin / Website / FAQ']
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
 *         description: Search by question or answer.
 *       - in: query
 *         name: status
 *         schema: { type: string, enum: [DRAFT, PUBLISHED, ARCHIVED] }
 *       - in: query
 *         name: audience
 *         schema: { type: string, enum: [BOTH, CUSTOMER, TRADER] }
 *       - in: query
 *         name: categoryId
 *         schema: { type: string, format: uuid }
 *       - in: query
 *         name: pageType
 *         schema: { type: string, enum: [CUSTOMER, TRADER, HOME, ABOUT_US, aboutUs] }
 *         description: Filter by page. Use `aboutUs` for About Us FAQs.
 *       - $ref: '#/components/parameters/AdminDateFrom'
 *       - $ref: '#/components/parameters/AdminDateTo'
 *       - in: query
 *         name: sortBy
 *         description: Omit for display order (displayOrder, then newest). `categoryName` = FAQ category. `from`/`to` filter createdAt.
 *         schema: { type: string, enum: [question, categoryName, pageType, targetAudience, status, displayOrder, createdAt, updatedAt] }
 *       - $ref: '#/components/parameters/AdminSortOrder'
 *       - in: query
 *         name: sort
 *         schema: { type: string, enum: [newest, oldest] }
 *         description: Legacy createdAt order inside the default display order — ignored when `sortBy` is sent.
 *     responses:
 *       200:
 *         description: FAQs page.
 *         content:
 *           application/json:
 *             example:
 *               success: true
 *               message: FAQs retrieved successfully.
 *               data:
 *                 meta: { total: 12, page: 1, limit: 10, totalPages: 2 }
 *                 faqs:
 *                   - id: 5e6f7081-0000-4000-8000-000000000084
 *                     question: How do I pay for a job?
 *                     answer: Pay securely by card, Apple Pay or Google Pay once the job is complete.
 *                     categoryId: 4d5e6f70-0000-4000-8000-000000000083
 *                     pageType: CUSTOMER
 *                     targetAudience: CUSTOMER
 *                     status: PUBLISHED
 *                     displayOrder: 1
 *                     createdAt: '2026-06-01T09:00:00.000Z'
 *                     updatedAt: '2026-06-01T09:00:00.000Z'
 *                     category: { id: 4d5e6f70-0000-4000-8000-000000000083, name: Payments, slug: payments, createdAt: '2026-06-01T09:00:00.000Z', updatedAt: '2026-06-01T09:00:00.000Z' }
 *       400: { $ref: '#/components/responses/AdminListValidationError' }
 *       401: { $ref: '#/components/responses/AdminUnauthorized' }
 */
router.get('/faqs', validate(listCmsFaqsSchema), cmsAdminController.listFaqs);

/**
 * @swagger
 * /admin/cms/faqs:
 *   post:
 *     summary: Create FAQ Item
 *     tags: ['Admin / Website / FAQ']
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - question
 *               - answer
 *             properties:
 *               question: { type: string, example: 'How does escrow work?' }
 *               answer: { type: string, example: 'Funds are held securely until milestones are approved.' }
 *               categoryId: { type: string, format: uuid }
 *               targetAudience: { type: string, enum: [BOTH, CUSTOMER, TRADER], example: 'BOTH' }
 *               status: { type: string, enum: [DRAFT, PUBLISHED, ARCHIVED], example: 'PUBLISHED' }
 *               displayOrder: { type: integer, example: 0 }
 *     responses:
 *       201:
 *         description: FAQ created successfully.
 */
router.post('/faqs', validate(createFaqSchema), cmsAdminController.createFaq);

/**
 * @swagger
 * /admin/cms/faqs/reorder:
 *   patch:
 *     summary: Bulk Reorder FAQ Items by displayOrder
 *     tags: ['Admin / Website / FAQ']
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - items
 *             properties:
 *               items:
 *                 type: array
 *                 items:
 *                   type: object
 *                   required: [id, displayOrder]
 *                   properties:
 *                     id: { type: string, format: uuid }
 *                     displayOrder: { type: integer }
 *     responses:
 *       200:
 *         description: FAQs reordered successfully.
 *       400:
 *         description: Reorder items are required.
 */
router.patch('/faqs/reorder', validate(reorderFaqsSchema), cmsAdminController.reorderFaqs);

/**
 * @swagger
 * /admin/cms/faqs/{id}:
 *   get:
 *     summary: Get FAQ detail by ID
 *     tags: ['Admin / Website / FAQ']
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string, format: uuid }
 *     responses:
 *       200:
 *         description: FAQ retrieved successfully.
 *       404:
 *         description: FAQ not found.
 */
router.get('/faqs/:id', validate(idParamSchema), cmsAdminController.getFaq);

/**
 * @swagger
 * /admin/cms/faqs/{id}:
 *   patch:
 *     summary: Update FAQ Item
 *     tags: ['Admin / Website / FAQ']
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
 *               question: { type: string }
 *               answer: { type: string }
 *               categoryId: { type: string, format: uuid, nullable: true }
 *               targetAudience: { type: string, enum: [BOTH, CUSTOMER, TRADER] }
 *               status: { type: string, enum: [DRAFT, PUBLISHED, ARCHIVED] }
 *               displayOrder: { type: integer }
 *     responses:
 *       200:
 *         description: FAQ updated successfully.
 *       404:
 *         description: FAQ not found.
 */
router.patch('/faqs/:id', validate(updateFaqSchema), cmsAdminController.updateFaq);

/**
 * @swagger
 * /admin/cms/faqs/{id}:
 *   delete:
 *     summary: Delete FAQ Item
 *     tags: ['Admin / Website / FAQ']
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string, format: uuid }
 *     responses:
 *       200:
 *         description: FAQ deleted successfully.
 *       404:
 *         description: FAQ not found.
 */
router.delete('/faqs/:id', validate(idParamSchema), cmsAdminController.deleteFaq);

// ==========================================
// TESTIMONIALS
// ==========================================

/**
 * @swagger
 * /admin/cms/testimonials/stats:
 *   get:
 *     summary: Retrieve Testimonial KPI Stats
 *     tags: ['Admin / Website / Testimonials']
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: Testimonial stats retrieved successfully (total published, avg rating, featured count).
 */
router.get('/testimonials/stats', cmsAdminController.getTestimonialStats);

/**
 * @swagger
 * /admin/cms/testimonials:
 *   get:
 *     summary: List Testimonials (Paginated, Search, Audience, Status & Featured Filters)
 *     tags: ['Admin / Website / Testimonials']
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
 *         description: Search by author, company, or quote.
 *       - in: query
 *         name: status
 *         schema: { type: string, enum: [DRAFT, PUBLISHED, ARCHIVED] }
 *       - in: query
 *         name: audience
 *         schema: { type: string, enum: [BOTH, CUSTOMER, TRADER] }
 *       - in: query
 *         name: featured
 *         schema: { type: boolean }
 *       - in: query
 *         name: pageType
 *         schema: { type: string, enum: [CUSTOMER, TRADER, HOME, ABOUT_US, aboutUs] }
 *       - in: query
 *         name: isVerified
 *         schema: { type: boolean }
 *       - in: query
 *         name: minRating
 *         schema: { type: number, minimum: 0, maximum: 5, example: 4 }
 *       - in: query
 *         name: maxRating
 *         schema: { type: number, minimum: 0, maximum: 5, example: 5 }
 *       - $ref: '#/components/parameters/AdminDateFrom'
 *       - $ref: '#/components/parameters/AdminDateTo'
 *       - in: query
 *         name: sortBy
 *         description: Omit for display order (displayOrder, then newest). `from`/`to` filter createdAt.
 *         schema: { type: string, enum: [authorName, authorRole, companyName, rating, pageType, targetAudience, status, isVerified, isFeatured, displayOrder, createdAt, updatedAt] }
 *       - $ref: '#/components/parameters/AdminSortOrder'
 *       - in: query
 *         name: sort
 *         schema: { type: string, enum: [newest, oldest] }
 *         description: Legacy createdAt order inside the default display order — ignored when `sortBy` is sent.
 *     responses:
 *       200:
 *         description: Testimonials page.
 *         content:
 *           application/json:
 *             example:
 *               success: true
 *               message: Testimonials retrieved successfully.
 *               data:
 *                 meta: { total: 9, page: 1, limit: 10, totalPages: 1 }
 *                 testimonials:
 *                   - id: 6f708192-0000-4000-8000-000000000085
 *                     authorName: Sarah Murphy
 *                     authorRole: Homeowner
 *                     companyName: null
 *                     badgeLabel: Verified Customer
 *                     authorAvatarUrl: null
 *                     quoteText: Booked a plumber in minutes and the job was spotless.
 *                     rating: 5
 *                     pageType: CUSTOMER
 *                     isVerified: true
 *                     targetAudience: CUSTOMER
 *                     status: PUBLISHED
 *                     isFeatured: true
 *                     displayOrder: 1
 *                     createdAt: '2026-06-01T09:00:00.000Z'
 *                     updatedAt: '2026-06-01T09:00:00.000Z'
 *       400: { $ref: '#/components/responses/AdminListValidationError' }
 *       401: { $ref: '#/components/responses/AdminUnauthorized' }
 */
router.get('/testimonials', validate(listCmsTestimonialsSchema), cmsAdminController.listTestimonials);

/**
 * @swagger
 * /admin/cms/testimonials:
 *   post:
 *     summary: Create Testimonial
 *     tags: ['Admin / Website / Testimonials']
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - authorName
 *               - quoteText
 *             properties:
 *               authorName: { type: string, example: 'Sarah Murphy' }
 *               authorRole: { type: string, example: 'Homeowner' }
 *               companyName: { type: string, example: 'Murphy Residences' }
 *               badgeLabel: { type: string, example: 'Verified Customer' }
 *               authorAvatarUrl: { type: string, format: uri, nullable: true, description: 'Avatar URL, or null/empty to clear.' }
 *               quoteText: { type: string, example: 'BRISK made hiring a trader effortless.' }
 *               rating: { type: integer, minimum: 1, maximum: 5, example: 5 }
 *               targetAudience: { type: string, enum: [BOTH, CUSTOMER, TRADER], example: 'BOTH' }
 *               status: { type: string, enum: [DRAFT, PUBLISHED, ARCHIVED], example: 'PUBLISHED' }
 *               isFeatured: { type: boolean, example: false }
 *               displayOrder: { type: integer, example: 0 }
 *     responses:
 *       201:
 *         description: Testimonial created successfully.
 */
router.post('/testimonials', validate(createTestimonialSchema), cmsAdminController.createTestimonial);

/**
 * @swagger
 * /admin/cms/testimonials/{id}:
 *   patch:
 *     summary: Update Testimonial
 *     tags: ['Admin / Website / Testimonials']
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
 *               authorName: { type: string }
 *               authorRole: { type: string }
 *               companyName: { type: string }
 *               badgeLabel: { type: string }
 *               authorAvatarUrl: { type: string, format: uri, nullable: true, description: 'Avatar URL, or null/empty to clear.' }
 *               quoteText: { type: string }
 *               rating: { type: integer, minimum: 1, maximum: 5 }
 *               targetAudience: { type: string, enum: [BOTH, CUSTOMER, TRADER] }
 *               status: { type: string, enum: [DRAFT, PUBLISHED, ARCHIVED] }
 *               isFeatured: { type: boolean }
 *               displayOrder: { type: integer }
 *     responses:
 *       200:
 *         description: Testimonial updated successfully.
 *       404:
 *         description: Testimonial not found.
 */
router.patch('/testimonials/:id', validate(updateTestimonialSchema), cmsAdminController.updateTestimonial);
router.put('/testimonials/:id', validate(updateTestimonialSchema), cmsAdminController.updateTestimonial);

/**
 * @swagger
 * /admin/cms/testimonials/{id}:
 *   delete:
 *     summary: Delete Testimonial
 *     tags: ['Admin / Website / Testimonials']
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string, format: uuid }
 *     responses:
 *       200:
 *         description: Testimonial deleted successfully.
 *       404:
 *         description: Testimonial not found.
 */
router.delete('/testimonials/:id', validate(idParamSchema), cmsAdminController.deleteTestimonial);

/**
 * @swagger
 * /admin/cms/testimonials/{id}:
 *   get:
 *     summary: Get testimonial by ID
 *     tags: ['Admin / Website / Testimonials']
 *     security:
 *       - bearerAuth: []
 */
router.get('/testimonials/:id', validate(idParamSchema), cmsAdminController.getTestimonial);

router.patch(
  '/testimonials/:id/status',
  validate(testimonialStatusSchema),
  cmsAdminController.updateTestimonialStatus
);

router.patch(
  '/testimonials/:id/sort-order',
  validate(testimonialSortOrderSchema),
  cmsAdminController.updateTestimonialSortOrder
);

// ==========================================
// MARKETING PAGE SECTIONS
// (customers | traders | home | about-brisk | contact-brisk)
// ==========================================

/**
 * @swagger
 * /admin/cms/marketing-pages:
 *   get:
 *     summary: List all CMS marketing pages
 *     tags: ['Admin / Website / Marketing Pages']
 *     security:
 *       - bearerAuth: []
 *     description: |
 *       Returns every marketing page row (slug + sectionsCount).
 *
 *       **Exact pageSlug values for FE:**
 *       - `customers` — For Customers
 *       - `traders` — For Traders
 *       - `home` — Homepage (admin also has `/admin/cms/home`)
 *       - `about-brisk` — **About Us**
 *       - `contact-brisk` — **Contact Us**
 *       - `how-it-works` — **How It Works**
 *
 *       Public website reads: `GET /pages/{pageSlug}` (snake_case fields).
 *     responses:
 *       200:
 *         description: Marketing pages list.
 *         content:
 *           application/json:
 *             example:
 *               success: true
 *               message: Marketing pages retrieved successfully.
 *               data:
 *                 - id: 57ee285a-6fa2-4087-a54c-ebce2aab6c34
 *                   slug: about-brisk
 *                   title: About Us
 *                   status: PUBLISHED
 *                   sectionsCount: 4
 *                 - id: aa11bb22-cc33-4455-6677-889900aabbcc
 *                   slug: contact-brisk
 *                   title: Contact Us
 *                   status: PUBLISHED
 *                   sectionsCount: 4
 *       401:
 *         description: Unauthorized.
 *   post:
 *     summary: Create a marketing page (by slug)
 *     tags: ['Admin / Website / Marketing Pages']
 *     security:
 *       - bearerAuth: []
 *     description: |
 *       Creates an empty page shell. Then add sections via
 *       `POST /admin/cms/marketing-pages/{pageSlug}/sections/{sectionKey}`.
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [slug, title]
 *             properties:
 *               slug: { type: string, example: about-brisk }
 *               title: { type: string, example: About Us }
 *               status: { type: string, enum: [DRAFT, PUBLISHED, ARCHIVED], example: PUBLISHED }
 *           example:
 *             slug: about-brisk
 *             title: About Us
 *             status: PUBLISHED
 *     responses:
 *       201:
 *         description: Page created.
 *         content:
 *           application/json:
 *             example:
 *               success: true
 *               message: Marketing page created successfully.
 *               data:
 *                 id: 57ee285a-6fa2-4087-a54c-ebce2aab6c34
 *                 slug: about-brisk
 *                 title: About Us
 *                 status: PUBLISHED
 *                 sectionsCount: 0
 *       400:
 *         description: Validation error or slug already exists.
 *       401:
 *         description: Unauthorized.
 */
router.get('/marketing-pages', pageSectionsAdminController.listAdminMarketingPages);
router.post(
  '/marketing-pages',
  validate(createMarketingPageSchema),
  pageSectionsAdminController.createAdminMarketingPage
);

/**
 * @swagger
 * /admin/cms/marketing-pages/{pageSlug}/sections:
 *   get:
 *     summary: List all sections for a page
 *     tags: ['Admin / Website / Marketing Pages']
 *     security:
 *       - bearerAuth: []
 *     description: |
 *       **About Us:** `pageSlug=about-brisk`  
 *       **Contact Us:** `pageSlug=contact-brisk`  
 *       **How It Works:** `pageSlug=how-it-works`  
 *       **Traders:** `pageSlug=traders`
 *
 *       Seeded About sections: `hero`, `mission`, `vision`, `core_values`  
 *       Seeded Contact sections: `hero`, `contact_info`, `help_desks`, `map`  
 *       Seeded How It Works sections: `hero`, `interactive_roadmap`, `role_workflows`,
 *       `customer_journey`, `trader_journey`, `governance_layer`.  
 *       Seeded Traders sections: `trader_hero`, `trader_benefits`, `trader_workflow`,
 *       `professional_potential`, `reputation_engine`, `growth_matrix`, `trader_cta`.
 *
 *       **Tailored Journeys (how-it-works screenshot):**
 *       - `role_workflows` — page heading title + description
 *       - `customer_journey` — card title/description + `items[]` steps (`step_number`, `title`, `description`, `sort_order`, `status`)
 *       - `trader_journey` — same for traders
 *
 *       **Potential / Reputation & Success (traders screenshot):**
 *       - `professional_potential` — section heading title + description
 *       - `reputation_engine` — left card (`subtitle` = badge e.g. REPUTATION ENGINE) + `items[]` steps
 *       - `growth_matrix` — right card (`subtitle` = GROWTH MATRIX) + `items[]` steps
 *
 *       Same item CRUD as journeys:
 *       `GET/POST /admin/cms/sections/{sectionId}/items`,
 *       `PUT/DELETE /admin/cms/section-items/{itemId}`.
 *       Update card title/description/subtitle via `PUT /admin/cms/sections/{sectionId}`.
 *     parameters:
 *       - in: path
 *         name: pageSlug
 *         required: true
 *         schema:
 *           type: string
 *           enum: [customers, traders, home, about-brisk, contact-brisk, how-it-works]
 *           example: about-brisk
 *         description: Exact slug — About Us = about-brisk · Contact Us = contact-brisk
 *     responses:
 *       200:
 *         description: Sections with nested items (admin camelCase).
 *         content:
 *           application/json:
 *             example:
 *               success: true
 *               message: Page sections retrieved successfully.
 *               data:
 *                 - id: 11111111-1111-1111-1111-111111111111
 *                   pageId: 22222222-2222-2222-2222-222222222222
 *                   sectionType: hero
 *                   sectionKey: hero
 *                   title: About BRISK
 *                   subtitle: Making Things Quicker
 *                   description: BRISK connects customers with verified local traders across Ireland.
 *                   primaryButtonText: Get Started
 *                   primaryButtonUrl: /customers
 *                   status: PUBLISHED
 *                   sortOrder: 1
 *                   items: []
 *       401:
 *         description: Unauthorized.
 *       404:
 *         description: Page slug not found.
 */
router.get(
  '/marketing-pages/:pageSlug/sections',
  validate(pageSlugParamSchema),
  pageSectionsAdminController.listAdminPageSections
);

/**
 * @swagger
 * /admin/cms/marketing-pages/{pageSlug}/sections/{sectionKey}:
 *   get:
 *     summary: Get one page section by key
 *     tags: ['Admin / Website / Marketing Pages']
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: pageSlug
 *         required: true
 *         schema:
 *           type: string
 *           enum: [customers, traders, home, about-brisk, contact-brisk, how-it-works]
 *           example: about-brisk
 *       - in: path
 *         name: sectionKey
 *         required: true
 *         schema: { type: string, example: hero }
 *         description: |
 *           About — hero, mission, vision, core_values  
 *           Contact — hero, contact_info, help_desks, map
 *     responses:
 *       200:
 *         description: Section with items.
 *         content:
 *           application/json:
 *             example:
 *               success: true
 *               message: Page section retrieved successfully.
 *               data:
 *                 id: 11111111-1111-1111-1111-111111111111
 *                 sectionKey: mission
 *                 sectionType: content
 *                 title: Our Mission
 *                 description: To make hiring trusted trade professionals simple...
 *                 status: PUBLISHED
 *                 sortOrder: 2
 *                 items: []
 *       404:
 *         description: Section not found.
 *   post:
 *     summary: Create / upsert section by sectionKey
 *     tags: ['Admin / Website / Marketing Pages']
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: pageSlug
 *         required: true
 *         schema: { type: string, example: about-brisk }
 *       - in: path
 *         name: sectionKey
 *         required: true
 *         schema: { type: string, example: mission }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [sectionType]
 *             properties:
 *               sectionType: { type: string, example: hero, description: Section type key (hero, journey, feature_grid, etc.) }
 *               sectionKey: { type: string, example: hero, description: Ignored in body — taken from path param }
 *               title: { type: string, nullable: true, example: For Customers. }
 *               subtitle: { type: string, nullable: true }
 *               description: { type: string, nullable: true }
 *               primaryButtonText: { type: string, nullable: true, example: App Store. }
 *               primaryButtonUrl: { type: string, nullable: true, example: /download }
 *               secondaryButtonText: { type: string, nullable: true, example: Google Play. }
 *               secondaryButtonUrl: { type: string, nullable: true, example: /download }
 *               backgroundImage: { type: string, nullable: true, description: Image URL or null to clear }
 *               foregroundImage: { type: string, nullable: true, description: Image URL or null to clear }
 *               backgroundVideo: { type: string, nullable: true, description: Video URL or null to clear }
 *               appStoreUrl: { type: string, nullable: true }
 *               googlePlayUrl: { type: string, nullable: true }
 *               status: { type: string, enum: [DRAFT, PUBLISHED, ARCHIVED], example: PUBLISHED }
 *               sortOrder: { type: integer, example: 1 }
 *           example:
 *             sectionType: hero
 *             title: For Customers.
 *             subtitle: null
 *             description: Post jobs, receive competitive offers, and hire verified traders with total transparency and platform-managed safety.
 *             primaryButtonText: App Store.
 *             primaryButtonUrl: /download
 *             secondaryButtonText: Google Play.
 *             secondaryButtonUrl: /download
 *             backgroundImage: null
 *             foregroundImage: null
 *             backgroundVideo: null
 *             appStoreUrl: null
 *             googlePlayUrl: null
 *             status: PUBLISHED
 *             sortOrder: 1
 *     responses:
 *       200:
 *         description: |
 *           Section created or updated. Sending `null` for media fields (`backgroundImage`,
 *           `foregroundImage`, `backgroundVideo`, etc.) **clears** the stored value.
 *       400:
 *         description: Validation error (sectionType required on create).
 *       404:
 *         description: Page not found.
 *   put:
 *     summary: Update section content by pageSlug + sectionKey
 *     tags: ['Admin / Website / Marketing Pages']
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: pageSlug
 *         required: true
 *         schema: { type: string, example: customers }
 *       - in: path
 *         name: sectionKey
 *         required: true
 *         schema: { type: string, example: hero }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               sectionType: { type: string, example: hero }
 *               title: { type: string, nullable: true, example: For Customers. }
 *               subtitle: { type: string, nullable: true }
 *               description: { type: string, nullable: true }
 *               primaryButtonText: { type: string, nullable: true }
 *               primaryButtonUrl: { type: string, nullable: true }
 *               secondaryButtonText: { type: string, nullable: true }
 *               secondaryButtonUrl: { type: string, nullable: true }
 *               backgroundImage: { type: string, nullable: true, description: Image URL or null to clear }
 *               foregroundImage: { type: string, nullable: true, description: Image URL or null to clear }
 *               backgroundVideo: { type: string, nullable: true, description: Video URL or null to clear }
 *               appStoreUrl: { type: string, nullable: true }
 *               googlePlayUrl: { type: string, nullable: true }
 *               status: { type: string, enum: [DRAFT, PUBLISHED, ARCHIVED], example: PUBLISHED }
 *               sortOrder: { type: integer, example: 1 }
 *           example:
 *             sectionType: hero
 *             title: For Customers.
 *             subtitle: null
 *             description: Post jobs, receive competitive offers, and hire verified traders with total transparency and platform-managed safety.
 *             primaryButtonText: App Store.
 *             primaryButtonUrl: /download
 *             secondaryButtonText: Google Play.
 *             secondaryButtonUrl: /download
 *             backgroundImage: null
 *             foregroundImage: null
 *             backgroundVideo: null
 *             appStoreUrl: null
 *             googlePlayUrl: null
 *             status: PUBLISHED
 *             sortOrder: 1
 *     responses:
 *       200:
 *         description: |
 *           Section updated. Explicit `null` clears media fields. Omit a field to leave it unchanged.
 *       404:
 *         description: Page or section not found.
 */
router.get(
  '/marketing-pages/:pageSlug/sections/:sectionKey',
  validate(pageSlugSectionKeyParamsSchema),
  pageSectionsAdminController.getAdminPageSection
);

router.post(
  '/marketing-pages/:pageSlug/sections/:sectionKey',
  validate(upsertPageSectionSchema),
  pageSectionsAdminController.upsertAdminPageSection
);

router.put(
  '/marketing-pages/:pageSlug/sections/:sectionKey',
  validate(updatePageSectionSchema),
  pageSectionsAdminController.upsertAdminPageSection
);

/**
 * @swagger
 * /admin/cms/sections/{sectionId}:
 *   get:
 *     summary: Get section by ID
 *     tags: ['Admin / Website / Marketing Pages']
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: sectionId
 *         required: true
 *         schema: { type: string, format: uuid }
 *     responses:
 *       200:
 *         description: Section retrieved.
 *   put:
 *     summary: Update section by ID
 *     tags: ['Admin / Website / Marketing Pages']
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: sectionId
 *         required: true
 *         schema: { type: string, format: uuid }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               title: { type: string }
 *               subtitle: { type: string }
 *               description: { type: string }
 *               primaryButtonText: { type: string }
 *               primaryButtonUrl: { type: string }
 *               status: { type: string, enum: [DRAFT, PUBLISHED, ARCHIVED] }
 *               sortOrder: { type: integer }
 *     responses:
 *       200:
 *         description: Section updated.
 *   delete:
 *     summary: Delete section by ID
 *     tags: ['Admin / Website / Marketing Pages']
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: sectionId
 *         required: true
 *         schema: { type: string, format: uuid }
 *     responses:
 *       200:
 *         description: Section deleted.
 */
router.get(
  '/sections/:sectionId',
  validate(sectionIdParamSchema),
  pageSectionsAdminController.getAdminSectionById
);

router.put(
  '/sections/:sectionId',
  validate(updateSectionByIdSchema),
  pageSectionsAdminController.updateAdminSectionById
);

router.delete(
  '/sections/:sectionId',
  validate(sectionIdParamSchema),
  pageSectionsAdminController.deleteAdminSectionById
);

/**
 * @swagger
 * /admin/cms/sections/{sectionId}/status:
 *   patch:
 *     summary: Publish / draft / archive a section
 *     tags: ['Admin / Website / Marketing Pages']
 *     security:
 *       - bearerAuth: []
 *     description: |
 *       Works for any marketing page section (including `about-brisk` and `contact-brisk`).
 *       Get `sectionId` from `GET /admin/cms/marketing-pages/{pageSlug}/sections`.
 *     parameters:
 *       - in: path
 *         name: sectionId
 *         required: true
 *         schema: { type: string, format: uuid }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [status]
 *             properties:
 *               status: { type: string, enum: [DRAFT, PUBLISHED, ARCHIVED], example: PUBLISHED }
 *           example:
 *             status: PUBLISHED
 *     responses:
 *       200:
 *         description: Status updated.
 *         content:
 *           application/json:
 *             example:
 *               success: true
 *               message: Section status updated.
 *               data:
 *                 id: 11111111-1111-1111-1111-111111111111
 *                 sectionKey: hero
 *                 status: PUBLISHED
 *       400:
 *         description: Validation error.
 *       401:
 *         description: Unauthorized.
 *       404:
 *         description: Section not found.
 */
router.patch(
  '/sections/:sectionId/status',
  validate(sectionStatusSchema),
  pageSectionsAdminController.updateAdminSectionStatus
);

/**
 * @swagger
 * /admin/cms/sections/{sectionId}/sort-order:
 *   patch:
 *     summary: Reorder section on the page
 *     tags: ['Admin / Website / Marketing Pages']
 *     security:
 *       - bearerAuth: []
 *     description: Lower `sortOrder` appears first on About/Contact/Customers/Traders pages.
 *     parameters:
 *       - in: path
 *         name: sectionId
 *         required: true
 *         schema: { type: string, format: uuid }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [sortOrder]
 *             properties:
 *               sortOrder: { type: integer, example: 1 }
 *           example:
 *             sortOrder: 1
 *     responses:
 *       200:
 *         description: Sort order updated.
 *         content:
 *           application/json:
 *             example:
 *               success: true
 *               message: Section sort order updated.
 *               data:
 *                 id: 11111111-1111-1111-1111-111111111111
 *                 sectionKey: mission
 *                 sortOrder: 1
 *       400:
 *         description: Validation error.
 *       404:
 *         description: Section not found.
 */
router.patch(
  '/sections/:sectionId/sort-order',
  validate(sectionSortOrderSchema),
  pageSectionsAdminController.updateAdminSectionSortOrder
);

/**
 * @swagger
 * /admin/cms/sections/{sectionId}/items:
 *   get:
 *     summary: List cards/steps under a section
 *     tags: ['Admin / Website / Marketing Pages']
 *     security:
 *       - bearerAuth: []
 *     description: |
 *       Example: Core Values cards on About (`about-brisk` / `core_values`),
 *       or Help Desks cards on Contact (`contact-brisk` / `help_desks`).
 *     parameters:
 *       - in: path
 *         name: sectionId
 *         required: true
 *         schema: { type: string, format: uuid }
 *     responses:
 *       200:
 *         description: Section items list.
 *         content:
 *           application/json:
 *             example:
 *               success: true
 *               message: Section items retrieved successfully.
 *               data:
 *                 - id: aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa
 *                   sectionId: 11111111-1111-1111-1111-111111111111
 *                   title: Trust
 *                   description: Verified traders and transparent workflows.
 *                   icon: null
 *                   image: null
 *                   stepNumber: null
 *                   sortOrder: 1
 *                   status: PUBLISHED
 *   post:
 *     summary: Add card/step item to a section
 *     tags: ['Admin / Website / Marketing Pages']
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: sectionId
 *         required: true
 *         schema: { type: string, format: uuid }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               title: { type: string, example: Trust }
 *               description: { type: string, example: Verified traders and transparent workflows. }
 *               icon:
 *                 type: string
 *                 nullable: true
 *                 description: Media URL, or null/empty string to clear.
 *               image:
 *                 type: string
 *                 nullable: true
 *                 description: Media URL, or null/empty string to clear.
 *               stepNumber: { type: integer, example: 1, nullable: true }
 *               sortOrder: { type: integer, example: 1 }
 *               status: { type: string, enum: [DRAFT, PUBLISHED, ARCHIVED], example: PUBLISHED }
 *               metadata: { type: object, nullable: true }
 *           example:
 *             title: Trust
 *             description: Verified traders and transparent workflows.
 *             icon: null
 *             image: null
 *             stepNumber: 1
 *             sortOrder: 1
 *             status: PUBLISHED
 *     responses:
 *       201:
 *         description: Item created.
 *         content:
 *           application/json:
 *             example:
 *               success: true
 *               message: Section item created successfully.
 *               data:
 *                 id: aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa
 *                 title: Trust
 *                 status: PUBLISHED
 *                 sortOrder: 1
 *       400:
 *         description: Validation error.
 *       404:
 *         description: Section not found.
 */
router.get(
  '/sections/:sectionId/items',
  validate(sectionIdParamSchema),
  pageSectionsAdminController.listAdminSectionItems
);

router.post(
  '/sections/:sectionId/items',
  validate(createSectionItemSchema),
  pageSectionsAdminController.createAdminSectionItem
);

/**
 * @swagger
 * /admin/cms/section-items/{itemId}:
 *   get:
 *     summary: Get one section item
 *     tags: ['Admin / Website / Marketing Pages']
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: itemId
 *         required: true
 *         schema: { type: string, format: uuid }
 *     responses:
 *       200:
 *         description: Item retrieved.
 *   put:
 *     summary: Update section item (card/step)
 *     tags: ['Admin / Website / Marketing Pages']
 *     security:
 *       - bearerAuth: []
 *     description: |
 *       Update a section item. Send `icon: null` or `image: null` (or `""`) to **clear**
 *       removed media. Omitting `icon` / `image` leaves the existing DB value unchanged.
 *       Same handler available as `PATCH`.
 *     parameters:
 *       - in: path
 *         name: itemId
 *         required: true
 *         schema: { type: string, format: uuid }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               title: { type: string, nullable: true }
 *               description: { type: string, nullable: true }
 *               icon:
 *                 type: string
 *                 nullable: true
 *                 description: Media URL, or null/empty string to clear removed icon.
 *                 example: null
 *               image:
 *                 type: string
 *                 nullable: true
 *                 description: Media URL, or null/empty string to clear removed image.
 *                 example: null
 *               stepNumber: { type: integer, nullable: true }
 *               sortOrder: { type: integer }
 *               status: { type: string, enum: [DRAFT, PUBLISHED, ARCHIVED] }
 *               metadata: { type: object, nullable: true }
 *           example:
 *             title: Fairness
 *             description: Competitive offers that work for both sides.
 *             icon: null
 *             image: null
 *             stepNumber: null
 *             sortOrder: 4
 *             status: PUBLISHED
 *             metadata: null
 *     responses:
 *       200:
 *         description: Item updated (cleared media returns icon/image as null).
 *   patch:
 *     summary: Update section item (alias of PUT)
 *     tags: ['Admin / Website / Marketing Pages']
 *     security:
 *       - bearerAuth: []
 *     description: "Same as PUT — send icon/image as null (or empty string) to clear media."
 *     parameters:
 *       - in: path
 *         name: itemId
 *         required: true
 *         schema: { type: string, format: uuid }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               title: { type: string, nullable: true }
 *               description: { type: string, nullable: true }
 *               icon: { type: string, nullable: true, description: URL or null to clear }
 *               image: { type: string, nullable: true, description: URL or null to clear }
 *               stepNumber: { type: integer, nullable: true }
 *               sortOrder: { type: integer }
 *               status: { type: string, enum: [DRAFT, PUBLISHED, ARCHIVED] }
 *               metadata: { type: object, nullable: true }
 *     responses:
 *       200:
 *         description: Item updated.
 *   delete:
 *     summary: Delete section item
 *     tags: ['Admin / Website / Marketing Pages']
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: itemId
 *         required: true
 *         schema: { type: string, format: uuid }
 *     responses:
 *       200:
 *         description: Item deleted.
 */
router.get(
  '/section-items/:itemId',
  validate(sectionItemIdParamSchema),
  pageSectionsAdminController.getAdminSectionItemById
);

router.put(
  '/section-items/:itemId',
  validate(updateSectionItemSchema),
  pageSectionsAdminController.updateAdminSectionItem
);

router.patch(
  '/section-items/:itemId',
  validate(updateSectionItemSchema),
  pageSectionsAdminController.updateAdminSectionItem
);

router.delete(
  '/section-items/:itemId',
  validate(sectionItemIdParamSchema),
  pageSectionsAdminController.deleteAdminSectionItem
);

/**
 * @swagger
 * /admin/cms/section-items/{itemId}/sort-order:
 *   patch:
 *     summary: Reorder section item
 *     tags: ['Admin / Website / Marketing Pages']
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: itemId
 *         required: true
 *         schema: { type: string, format: uuid }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [sortOrder]
 *             properties:
 *               sortOrder: { type: integer }
 *     responses:
 *       200:
 *         description: Sort order updated.
 */
router.patch(
  '/section-items/:itemId/sort-order',
  validate(sectionItemSortOrderSchema),
  pageSectionsAdminController.updateAdminSectionItemSortOrder
);

/**
 * @swagger
 * /admin/cms/section-items/{itemId}/status:
 *   patch:
 *     summary: Publish / draft / archive a section item
 *     tags: ['Admin / Website / Marketing Pages']
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: itemId
 *         required: true
 *         schema: { type: string, format: uuid }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [status]
 *             properties:
 *               status: { type: string, enum: [DRAFT, PUBLISHED, ARCHIVED] }
 *     responses:
 *       200:
 *         description: Status updated.
 */
router.patch(
  '/section-items/:itemId/status',
  validate(sectionItemStatusSchema),
  pageSectionsAdminController.updateAdminSectionItemStatus
);

// ==========================================
// LEGAL & POLICIES
// ==========================================

/**
 * @swagger
 * /admin/cms/legal-policies:
 *   get:
 *     summary: List Legal Policies (Paginated & Search)
 *     tags: ['Admin / Website / Legal']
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
 *         description: Search by policy name or slug.
 *       - in: query
 *         name: status
 *         description: Status of the latest version (DRAFT when the policy has no version).
 *         schema: { type: string, enum: [DRAFT, SCHEDULED, PUBLISHED, ARCHIVED] }
 *       - $ref: '#/components/parameters/AdminDateFrom'
 *       - $ref: '#/components/parameters/AdminDateTo'
 *       - in: query
 *         name: sortBy
 *         description: Omit for name A→Z. `status` / `effectiveDate` = latest version. `from`/`to` filter updatedAt.
 *         schema: { type: string, enum: [name, slug, showInFooter, status, versionCount, effectiveDate, createdAt, updatedAt] }
 *       - $ref: '#/components/parameters/AdminSortOrder'
 *     responses:
 *       200:
 *         description: Legal policies page.
 *         content:
 *           application/json:
 *             example:
 *               success: true
 *               message: Legal policies retrieved successfully.
 *               data:
 *                 meta: { total: 3, page: 1, limit: 10, totalPages: 1 }
 *                 policies:
 *                   - id: 708192a3-0000-4000-8000-000000000086
 *                     name: Privacy Policy
 *                     slug: privacy-policy
 *                     showInFooter: true
 *                     status: PUBLISHED
 *                     content: '<p>We respect your privacy…</p>'
 *                     createdAt: '2026-06-01T09:00:00.000Z'
 *                     updatedAt: '2026-09-15T09:00:00.000Z'
 *                     versionCount: 2
 *                     latestPublishedVersion:
 *                       id: 8192a3b4-0000-4000-8000-000000000087
 *                       versionLabel: v2.0
 *                       content: '<p>We respect your privacy…</p>'
 *                       effectiveDate: '2026-09-15T00:00:00.000Z'
 *                       status: PUBLISHED
 *                       publishedAt: '2026-09-15T09:00:00.000Z'
 *                       publishedBy: { id: 0f1e2d3c-0000-4000-8000-000000000001, fullName: Snehal Patel, email: admin@brisk.ie }
 *       400: { $ref: '#/components/responses/AdminListValidationError' }
 *       401: { $ref: '#/components/responses/AdminUnauthorized' }
 */
router.get('/legal-policies', validate(listCmsLegalPoliciesSchema), cmsAdminController.listLegalPolicies);

/**
 * @swagger
 * /admin/cms/legal-policies:
 *   post:
 *     summary: Create Legal Policy
 *     tags: ['Admin / Website / Legal']
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - name
 *               - slug
 *               - content
 *             properties:
 *               name: { type: string, example: 'Terms & Conditions' }
 *               slug: { type: string, example: 'terms-and-conditions' }
 *               content: { type: string, example: '<p>Terms & Conditions content...</p>' }
 *               showInFooter: { type: boolean, example: true }
 *               status: { type: string, enum: [DRAFT, SCHEDULED, PUBLISHED, ARCHIVED], example: PUBLISHED }
 *     responses:
 *       201:
 *         description: Legal policy created successfully.
 *       409:
 *         description: Legal policy slug conflict.
 */
router.post('/legal-policies', validate(createLegalPolicySchema), cmsAdminController.createLegalPolicy);

/**
 * @swagger
 * /admin/cms/legal-policies/{id}:
 *   put:
 *     summary: Update Legal Policy
 *     tags: ['Admin / Website / Legal']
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
 *               name: { type: string, example: 'Terms & Conditions' }
 *               slug: { type: string, example: 'terms-and-conditions' }
 *               content: { type: string, example: '<p>Updated policy content...</p>' }
 *               showInFooter: { type: boolean, example: true }
 *               status: { type: string, enum: [DRAFT, SCHEDULED, PUBLISHED, ARCHIVED], example: PUBLISHED }
 *           example:
 *             name: Terms & Conditions
 *             slug: terms-and-conditions
 *             content: '<p>Terms & Conditions content...</p>'
 *             showInFooter: true
 *             status: PUBLISHED
 *     responses:
 *       200:
 *         description: Legal policy updated successfully.
 *       404:
 *         description: Legal policy not found.
 *       409:
 *         description: Legal policy slug conflict.
 */
router.put(
  '/legal-policies/:id',
  validate(updateLegalPolicySchema),
  cmsAdminController.updateLegalPolicy
);

/**
 * @swagger
 * /admin/cms/legal-policies/{id}:
 *   delete:
 *     summary: Delete Legal Policy
 *     tags: ['Admin / Website / Legal']
 *     security:
 *       - bearerAuth: []
 *     description: |
 *       Permanently deletes a legal policy and all of its version history.
 *       The policy is removed from public `GET /cms/legal` and footer links immediately.
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string, format: uuid }
 *         description: Legal policy UUID from `GET /admin/cms/legal-policies`.
 *     responses:
 *       200:
 *         description: Legal policy deleted successfully.
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success: { type: boolean, example: true }
 *                 message: { type: string, example: Legal policy deleted successfully. }
 *                 data:
 *                   type: object
 *                   properties:
 *                     policy:
 *                       type: object
 *                       properties:
 *                         id: { type: string, format: uuid }
 *                         name: { type: string, example: Cookie Policy }
 *                         slug: { type: string, example: cookie-policy }
 *                         deleted: { type: boolean, example: true }
 *       404:
 *         description: Legal policy not found.
 */
router.delete(
  '/legal-policies/:id',
  validate(idParamSchema),
  cmsAdminController.deleteLegalPolicy
);

/**
 * @swagger
 * /admin/cms/legal-policies/{id}/versions:
 *   get:
 *     summary: Get Legal Policy Version History
 *     tags: ['Admin / Website / Legal']
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string, format: uuid }
 *     responses:
 *       200:
 *         description: Legal policy version history retrieved successfully.
 *       404:
 *         description: Legal policy not found.
 */
router.get('/legal-policies/:id/versions', validate(idParamSchema), cmsAdminController.getLegalPolicyHistory);

/**
 * @swagger
 * /admin/cms/legal-policies/{id}/versions:
 *   post:
 *     summary: Publish new Legal Policy Version
 *     tags: ['Admin / Website / Legal']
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
 *             required:
 *               - versionLabel
 *               - content
 *               - effectiveDate
 *             properties:
 *               versionLabel: { type: string, example: 'v1.2' }
 *               content: { type: string, example: '<p>Full policy content...</p>' }
 *               effectiveDate: { type: string, example: '2026-08-01' }
 *               status: { type: string, enum: [DRAFT, PUBLISHED, ARCHIVED], example: 'PUBLISHED' }
 *     responses:
 *       201:
 *         description: Legal policy version published successfully.
 *       404:
 *         description: Legal policy not found.
 */
router.post(
  '/legal-policies/:id/versions',
  validate(publishLegalVersionSchema),
  cmsAdminController.publishLegalVersion
);

// ==========================================
// SEO SETTINGS
// ==========================================

/**
 * @swagger
 * /admin/cms/seo:
 *   get:
 *     summary: Get Global SEO Settings
 *     description: |
 *       Singleton SEO + site branding settings.
 *       Branding URLs (`logoUrl`, `footerLogoUrl`, `faviconUrl`) come from `POST /uploads`
 *       with purposes `cms_logo`, `cms_footer_logo`, `cms_favicon`.
 *     tags: ['Admin / Website / SEO']
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: SEO settings retrieved successfully.
 */
router.get('/seo', cmsAdminController.getSeoSettings);

/**
 * @swagger
 * /admin/cms/seo:
 *   put:
 *     summary: Upsert Global SEO Settings
 *     description: |
 *       Upsert singleton SEO metadata and website branding assets.
 *
 *       **Branding upload flow**
 *       1. `POST /uploads` with `file` + `purpose`:
 *          - `cms_logo` — header / navbar logo
 *          - `cms_footer_logo` — footer logo
 *          - `cms_favicon` — browser favicon (png/ico/svg, max 1MB)
 *       2. Pass returned `url` into this body as `logoUrl` / `footerLogoUrl` / `faviconUrl`.
 *       3. Omit a branding field to keep the existing value; send `""` or `null` to clear it.
 *
 *       Public website reads the same values via `GET /cms/seo` and `GET /cms/bootstrap`.
 *     tags: ['Admin / Website / SEO']
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - globalSiteTitle
 *               - metaDescription
 *               - canonicalBaseUrl
 *             properties:
 *               globalSiteTitle: { type: string, example: 'BRISK — Trusted Home Services Marketplace' }
 *               metaDescription: { type: string, example: 'Hire verified traders with escrow-protected milestones.' }
 *               metaKeywords: { type: string, example: 'home services, tradespeople, escrow' }
 *               canonicalBaseUrl: { type: string, example: 'https://brisk.com' }
 *               ogImageUrl: { type: string, example: 'https://cdn.brisk.com/og/default.jpg' }
 *               logoUrl: { type: string, nullable: true, example: 'https://cdn.brisk.com/brand/logo.png' }
 *               footerLogoUrl: { type: string, nullable: true, example: 'https://cdn.brisk.com/brand/footer-logo.png' }
 *               faviconUrl: { type: string, nullable: true, example: 'https://cdn.brisk.com/brand/favicon.png' }
 *               twitterHandle: { type: string, example: '@briskapp' }
 *               gaMeasurementId: { type: string, example: 'G-XXXXXXXXXX' }
 *               robotsTxt: { type: string, example: 'User-agent: *\nAllow: /' }
 *     responses:
 *       200:
 *         description: SEO settings updated successfully.
 *       400:
 *         description: Validation error.
 */
router.put('/seo', validate(updateSeoSchema), cmsAdminController.upsertSeoSettings);

// ==========================================
// CONTACT SETTINGS (Admin Settings → Contact Info)
// ==========================================

/**
 * @swagger
 * /admin/cms/settings/contact:
 *   get:
 *     summary: Get Contact Information settings
 *     description: |
 *       **Admin Settings → Contact Info**
 *
 *       Returns the singleton public contact & support channels used by the website/footer.
 *       If never saved, returns default seed values (`id: null`).
 *     tags: ['Admin / Settings / Contact']
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: Contact information loaded successfully.
 *         content:
 *           application/json:
 *             example:
 *               success: true
 *               message: Contact information loaded successfully.
 *               data:
 *                 contact:
 *                   id: 3fa85f64-5717-4562-b3fc-2c963f66afa6
 *                   generalInquiryEmail: info@brisk.com
 *                   customerSupportPhone: '+353 123 456 789'
 *                   officeAddress: 14 Kensington High Street, London, W8 4PT, United Kingdom
 *                   showGeneralInquiryEmail: true
 *                   showCustomerSupportPhone: true
 *                   showOfficeAddress: true
 *                   updatedAt: '2026-08-26T08:00:00.000Z'
 *       401:
 *         description: Unauthorized.
 */
router.get('/settings/contact', cmsAdminController.getContactSettings);

/**
 * @swagger
 * /admin/cms/settings/contact:
 *   put:
 *     summary: Update / save Contact Information settings
 *     description: |
 *       **Admin Settings → Contact Info → Save Contact Settings**
 *
 *       Upserts the singleton contact settings row.
 *     tags: ['Admin / Settings / Contact']
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - generalInquiryEmail
 *               - customerSupportPhone
 *               - officeAddress
 *             properties:
 *               generalInquiryEmail:
 *                 type: string
 *                 format: email
 *                 example: info@brisk.com
 *                 description: General inquiry email shown publicly.
 *               customerSupportPhone:
 *                 type: string
 *                 example: '+353 123 456 789'
 *                 description: Customer support helpline phone.
 *               officeAddress:
 *                 type: string
 *                 example: 14 Kensington High Street, London, W8 4PT, United Kingdom
 *                 description: Official physical office address.
 *               showGeneralInquiryEmail:
 *                 type: boolean
 *                 example: true
 *                 description: Show general inquiry email on public site.
 *               showCustomerSupportPhone:
 *                 type: boolean
 *                 example: true
 *                 description: Show customer support phone on public site.
 *               showOfficeAddress:
 *                 type: boolean
 *                 example: true
 *                 description: Show office address on public site.
 *           example:
 *             generalInquiryEmail: info@brisk.com
 *             customerSupportPhone: '+353 123 456 789'
 *             officeAddress: 14 Kensington High Street, London, W8 4PT, United Kingdom
 *             showGeneralInquiryEmail: true
 *             showCustomerSupportPhone: true
 *             showOfficeAddress: true
 *     responses:
 *       200:
 *         description: Contact information updated successfully.
 *         content:
 *           application/json:
 *             example:
 *               success: true
 *               message: Contact information updated successfully.
 *               data:
 *                 contact:
 *                   id: 3fa85f64-5717-4562-b3fc-2c963f66afa6
 *                   generalInquiryEmail: info@brisk.com
 *                   customerSupportPhone: '+353 123 456 789'
 *                   officeAddress: 14 Kensington High Street, London, W8 4PT, United Kingdom
 *                   showGeneralInquiryEmail: true
 *                   showCustomerSupportPhone: true
 *                   showOfficeAddress: true
 *                   updatedAt: '2026-08-26T08:00:00.000Z'
 *       400:
 *         description: Validation error.
 *       401:
 *         description: Unauthorized.
 */
router.put(
  '/settings/contact',
  validate(updateContactSettingsSchema),
  cmsAdminController.upsertContactSettings
);

// ==========================================
// EMAIL CONFIGURATION (Admin Settings → Email Configuration)
// ==========================================

/**
 * @swagger
 * /admin/cms/settings/email:
 *   get:
 *     summary: Get Email Configuration (SMTP)
 *     description: |
 *       **Admin Settings → Email Configuration**
 *
 *       Returns the SMTP config outbound mail is currently sent with.
 *       - `source: DATABASE` — saved from this screen.
 *       - `source: ENV` — not saved yet; showing the server SMTP_* defaults (`id: null`).
 *       - `source: NONE` — no SMTP anywhere (mail is only logged).
 *
 *       The password is never returned: `smtpPassword` is `********` when one is set (`hasPassword`).
 *     tags: ['Admin / Settings / Email']
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: Email configuration loaded successfully.
 *         content:
 *           application/json:
 *             example:
 *               success: true
 *               message: Email configuration loaded successfully.
 *               data:
 *                 emailConfig:
 *                   id: 3fa85f64-5717-4562-b3fc-2c963f66afa6
 *                   source: DATABASE
 *                   smtpHost: smtp.hostinger.com
 *                   smtpPort: 465
 *                   smtpUsername: support@brisk.ie
 *                   smtpPassword: '********'
 *                   hasPassword: true
 *                   encryption: SSL
 *                   fromEmail: noreply@brisk.ie
 *                   fromName: Brisk
 *                   replyToEmail: support@brisk.ie
 *                   updatedAt: '2026-10-12T09:30:00.000Z'
 *                   updatedBy: { id: 7c9e6679-7425-40de-944b-e07fc1f90ae7, fullName: Snehal Patel, email: admin@brisk.ie }
 *   put:
 *     summary: Save Email Configuration (SMTP)
 *     description: |
 *       **Admin Settings → Email Configuration → Save**
 *
 *       Connects and logs in to the SMTP server first. If that fails nothing is saved
 *       (400 `SMTP_VERIFY_FAILED`, server error in `data.error`) so live mail keeps working.
 *       Applies to all outbound mail immediately — no restart.
 *
 *       `smtpPassword`: send the new password, or omit / send `********` to keep the current one.
 *
 *       `encryption`: `SSL` (implicit TLS, usually 465), `TLS` (STARTTLS required, usually 587), `NONE`.
 *     tags: ['Admin / Settings / Email']
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [smtpHost, smtpPort, smtpUsername, encryption, fromEmail, fromName, replyToEmail]
 *             properties:
 *               smtpHost: { type: string }
 *               smtpPort: { type: integer, minimum: 1, maximum: 65535 }
 *               smtpUsername: { type: string }
 *               smtpPassword: { type: string }
 *               encryption: { type: string, enum: [SSL, TLS, NONE] }
 *               fromEmail: { type: string, format: email }
 *               fromName: { type: string }
 *               replyToEmail: { type: string, format: email }
 *           example:
 *             smtpHost: smtp.hostinger.com
 *             smtpPort: 465
 *             smtpUsername: support@brisk.ie
 *             smtpPassword: your-mailbox-password
 *             encryption: SSL
 *             fromEmail: noreply@brisk.ie
 *             fromName: Brisk
 *             replyToEmail: support@brisk.ie
 *     responses:
 *       200:
 *         description: "Saved. data: { emailConfig } (same shape as GET)."
 *       400:
 *         description: Validation error, `SMTP_PASSWORD_REQUIRED`, or `SMTP_VERIFY_FAILED`.
 *   delete:
 *     summary: Reset Email Configuration to server defaults
 *     description: Removes the saved config; outbound mail uses the server SMTP_* env again.
 *     tags: ['Admin / Settings / Email']
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: "data: { emailConfig } with source ENV / NONE."
 */
router.get('/settings/email', cmsAdminController.getEmailSettings);
router.put('/settings/email', validate(upsertEmailSettingsSchema), cmsAdminController.upsertEmailSettings);
router.delete('/settings/email', cmsAdminController.resetEmailSettings);

/**
 * @swagger
 * /admin/cms/settings/email/test:
 *   post:
 *     summary: Send Test Email
 *     description: |
 *       **Email Configuration → Send Test Email.** Really sends through the active SMTP config.
 *       On failure returns 400 `SMTP_SEND_FAILED` with the SMTP server error in `data.error`.
 *     tags: ['Admin / Settings / Email']
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           example: { to: you@example.com }
 *     responses:
 *       200:
 *         description: Sent.
 *         content:
 *           application/json:
 *             example:
 *               success: true
 *               message: Test email sent successfully to you@example.com
 *               data: { recipient: you@example.com, sentAt: '2026-10-12T09:31:00.000Z', source: DATABASE, smtpHost: smtp.hostinger.com }
 *       400:
 *         description: Validation error, `SMTP_NOT_CONFIGURED`, or `SMTP_SEND_FAILED`.
 */
router.post('/settings/email/test', validate(testEmailSettingsSchema), cmsAdminController.sendTestEmail);

router.use('/home', homeAdminRoutes);

export default router;
