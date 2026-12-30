import { Router } from 'express';
import * as customerAdminController from './admin-customers.controller';
import { validate } from '../../../middlewares/validate.middleware';
import { adminAuthMiddleware } from '../../../middlewares/admin-auth.middleware';
import {
  adminScopedResolvedPermissionMiddleware,
  resolveCustomersAdminPermission,
} from '../../../middlewares/admin-module-permission.middleware';
import {
  createCustomerSchema,
  updateCustomerSchema,
  customerFilterSchema,
  deletionRequestFilterSchema,
  updateDeletionRequestSchema,
  paymentTransactionFilterSchema,
  invoiceFilterSchema,
  refundFilterSchema,
  processRefundSchema,
  addressAuditLogFilterSchema,
  customerAddressAuditLogFilterSchema,
  addressAuditDropdownQuerySchema,
  addressAuditAddressDropdownQuerySchema,
} from './admin-customers.validation';

const router = Router();

// Apply Admin Auth Middleware across all Customers admin routes
router.use(adminAuthMiddleware);
router.use(
  adminScopedResolvedPermissionMiddleware(['/customers', '/customer-payments'], resolveCustomersAdminPermission)
);

// ==========================================
// CUSTOMER DIRECTORY ROUTES
// ==========================================

/**
 * @swagger
 * /admin/customers/stats:
 *   get:
 *     summary: Retrieve Customer Directory KPI Stat Cards
 *     tags: ['Admin / Customers']
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: Stat metrics retrieved (Total Customers, Active, Inactive/Blocked, New This Month, Total Revenue, Avg Order Value).
 */
router.get('/customers/stats', customerAdminController.getCustomerDirectoryStats);

/**
 * @swagger
 * /admin/customers:
 *   get:
 *     summary: List Customers Directory (search, filter and sort on every column)
 *     tags: ['Admin / Customers']
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - $ref: '#/components/parameters/AdminPage'
 *       - $ref: '#/components/parameters/AdminLimit'
 *       - in: query
 *         name: search
 *         schema: { type: string, example: 'Murphy' }
 *         description: Search by customer name, email, mobile, or customer code.
 *       - in: query
 *         name: status
 *         schema: { type: string, enum: [ACTIVE, INACTIVE, PENDING, BLOCKED, SUSPENDED] }
 *       - in: query
 *         name: country
 *         schema: { type: string, example: Ireland }
 *         description: Partial, case-insensitive.
 *       - in: query
 *         name: city
 *         schema: { type: string, example: Dublin }
 *         description: Partial, case-insensitive.
 *       - in: query
 *         name: emailVerified
 *         schema: { type: boolean }
 *       - in: query
 *         name: mobileVerified
 *         schema: { type: boolean }
 *       - in: query
 *         name: joinedFrom
 *         schema: { type: string, example: '2026-09-01' }
 *         description: Inclusive start of joinedAt (ISO date or datetime).
 *       - in: query
 *         name: joinedTo
 *         schema: { type: string, example: '2026-09-30' }
 *         description: Inclusive end of joinedAt (ISO date or datetime).
 *       - in: query
 *         name: sortBy
 *         schema:
 *           type: string
 *           enum: [customerCode, fullName, email, mobileNumber, city, country, totalOrders, totalSpent, status, emailVerified, mobileVerified, joinedAt]
 *           default: joinedAt
 *         description: Table column to sort by (`city`/`country` = location.*). Default newest joined first.
 *       - $ref: '#/components/parameters/AdminSortOrder'
 *     responses:
 *       200:
 *         description: Customer directory page.
 *         content:
 *           application/json:
 *             example:
 *               success: true
 *               message: Customers retrieved successfully.
 *               data:
 *                 meta: { total: 42, page: 1, limit: 10, totalPages: 5 }
 *                 customers:
 *                   - id: 1f2e3d4c-0000-4000-8000-000000000001
 *                     customerCode: CUS-1001
 *                     fullName: Sarah Murphy
 *                     email: sarah.murphy@example.com
 *                     mobileNumber: '+353871234567'
 *                     alternatePhone: null
 *                     profilePhotoUrl: 'https://api.brisk.ie/uploads/profile/sarah.jpg'
 *                     location: { city: Dublin, country: Ireland }
 *                     totalOrders: 6
 *                     totalSpent: 845.5
 *                     status: ACTIVE
 *                     mobileVerified: true
 *                     emailVerified: true
 *                     preferredLanguage: English (UK)
 *                     preferredTimeSlot: 'Morning (09:00 - 12:00)'
 *                     joinedAt: '2026-07-14T09:30:00.000Z'
 *       400: { $ref: '#/components/responses/AdminListValidationError' }
 *       401: { $ref: '#/components/responses/AdminUnauthorized' }
 */
router.get('/customers', validate(customerFilterSchema), customerAdminController.listCustomers);

/**
 * @swagger
 * /admin/customers:
 *   post:
 *     summary: Create new Customer Profile
 *     tags: ['Admin / Customers']
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - fullName
 *               - email
 *               - primaryPhone
 *             properties:
 *               fullName: { type: string, example: 'Sarah Murphy' }
 *               email: { type: string, example: 'sarah.murphy@example.com' }
 *               primaryPhone: { type: string, example: '+447700900881' }
 *               alternatePhone: { type: string, example: '+447700900882' }
 *               profilePhotoUrl: { type: string, example: 'https://cdn.brisk.com/avatars/sarah.jpg' }
 *               status: { type: string, enum: [ACTIVE, INACTIVE, PENDING, SUSPENDED], example: 'ACTIVE' }
 *               emailVerified: { type: boolean, example: true }
 *               phoneVerified: { type: boolean, example: true }
 *               preferredLanguage: { type: string, example: 'English (UK)' }
 *               preferredTimeSlot: { type: string, example: 'Morning (09:00 - 12:00)' }
 *               emailNotifications: { type: boolean, example: true }
 *               smsAlerts: { type: boolean, example: true }
 *               promoNotifications: { type: boolean, example: false }
 *     responses:
 *       201:
 *         description: Customer profile created successfully.
 *       409:
 *         description: Customer email or primary phone number already exists.
 */
router.post('/customers', validate(createCustomerSchema), customerAdminController.createCustomer);

// ==========================================
// ACCOUNT DELETION REQUESTS ROUTES (must be before /customers/:id)
// ==========================================

/**
 * @swagger
 * /admin/customers/deletion-requests/stats:
 *   get:
 *     summary: Deletion request queue KPI stats
 *     tags: ['Admin / Deletion Requests']
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: Deletion request stats retrieved.
 */
router.get('/customers/deletion-requests/stats', customerAdminController.getDeletionRequestStats);

/**
 * @swagger
 * /admin/customers/deletion-requests:
 *   get:
 *     summary: List GDPR account deletion requests (search, filter and sort on every column)
 *     tags: ['Admin / Deletion Requests']
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - $ref: '#/components/parameters/AdminPage'
 *       - $ref: '#/components/parameters/AdminLimit'
 *       - in: query
 *         name: search
 *         schema: { type: string, example: 'DEL-1001' }
 *         description: Search by request ref, reason, customer name, email or phone.
 *       - in: query
 *         name: status
 *         schema: { type: string, enum: [PENDING, UNDER_REVIEW, APPROVED, REJECTED, COMPLETED] }
 *       - in: query
 *         name: reason
 *         schema: { type: string }
 *         description: Reason contains (case-insensitive).
 *       - $ref: '#/components/parameters/AdminDateFrom'
 *       - $ref: '#/components/parameters/AdminDateTo'
 *       - in: query
 *         name: sortBy
 *         schema:
 *           type: string
 *           enum: [requestRef, customerName, email, phone, reason, requestedAt, status, reviewedBy]
 *           default: requestedAt
 *       - $ref: '#/components/parameters/AdminSortOrder'
 *       - in: query
 *         name: sort
 *         schema: { type: string, enum: [newest, oldest] }
 *         description: Legacy requestedAt order — ignored when `sortBy` is sent.
 *     responses:
 *       200:
 *         description: Deletion requests page. `from`/`to` filter `requestedAt`.
 *         content:
 *           application/json:
 *             example:
 *               success: true
 *               message: Account deletion requests retrieved successfully.
 *               data:
 *                 meta: { total: 3, page: 1, limit: 10, totalPages: 1 }
 *                 requests:
 *                   - id: 2b3c4d5e-0000-4000-8000-000000000010
 *                     requestRef: DEL-1001
 *                     customer:
 *                       id: 1f2e3d4c-0000-4000-8000-000000000001
 *                       customerCode: CUS-1001
 *                       fullName: Sarah Murphy
 *                       profilePhotoUrl: null
 *                     email: sarah.murphy@example.com
 *                     phone: '+353871234567'
 *                     reason: No longer need the service
 *                     requestedAt: '2026-09-20T11:00:00.000Z'
 *                     status: REJECTED
 *                     adminNote: Customer has an active job.
 *                     adminNotes: Customer has an active job.
 *                     rejectionReason: Customer has an active job.
 *                     reviewedByLabel: Snehal Patel (SUPER_ADMIN)
 *       400: { $ref: '#/components/responses/AdminListValidationError' }
 *       401: { $ref: '#/components/responses/AdminUnauthorized' }
 */
router.get(
  '/customers/deletion-requests',
  validate(deletionRequestFilterSchema),
  customerAdminController.listDeletionRequests
);

/**
 * @swagger
 * /admin/customers/deletion-requests/{id}:
 *   get:
 *     summary: Get deletion request detail
 *     tags: ['Admin / Deletion Requests']
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string, format: uuid }
 *     responses:
 *       200:
 *         description: Deletion request detail retrieved.
 *       404:
 *         description: Request not found.
 */
router.get('/customers/deletion-requests/:id', customerAdminController.getDeletionRequest);

/**
 * @swagger
 * /admin/customers/deletion-requests/{id}:
 *   patch:
 *     summary: Review / process a deletion request
 *     tags: ['Admin / Deletion Requests']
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
 *               status: { type: string }
 *               adminNotes: { type: string }
 *     responses:
 *       200:
 *         description: Deletion request updated.
 */
router.patch(
  '/customers/deletion-requests/:id',
  validate(updateDeletionRequestSchema),
  customerAdminController.updateDeletionRequest
);

// ==========================================
// ADDRESS AUDIT LOGS DROPDOWN FILTERS
// ==========================================

/**
 * @swagger
 * /admin/customers/address-audit-logs/dropdowns:
 *   get:
 *     summary: Retrieve All Filter Options for Address Audit Logs (Admins, Customers, Actions)
 *     description: |
 *       Returns pre-populated lists of filter dropdown options (admins, customers, and action event types)
 *       so the frontend can populate search dropdowns dynamically without manual UUID entry.
 *       Only includes admins, customers, and addresses/properties that actually exist in the audit log history.
 *     tags: ['Admin / Customers', 'Admin / Security & Audit']
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: Filter options retrieved successfully.
 *         content:
 *           application/json:
 *             example:
 *               success: true
 *               message: Address audit log filter dropdown options retrieved successfully.
 *               data:
 *                 admins:
 *                   - id: 550e8400-e29b-41d4-a716-446655440000
 *                     label: Snehal Patel (snehal@vibrantsofttech.in) · SUPER_ADMIN
 *                     name: Snehal Patel
 *                     email: snehal@vibrantsofttech.in
 *                     role: SUPER_ADMIN
 *                     status: ACTIVE
 *                 customers:
 *                   - id: 6ba7b810-9dad-11d1-80b4-00c04fd430c8
 *                     label: Patrick Murphy (CUST-1042) · patrick@example.ie
 *                     customerCode: CUST-1042
 *                     name: Patrick Murphy
 *                     email: patrick@example.ie
 *                     mobileNumber: "+353871234567"
 *                 actions:
 *                   - value: CUSTOMER_ADDRESS_REVEALED
 *                     label: Revealed Customer Address
 *                   - value: CUSTOMER_ADDRESS_VIEWED
 *                     label: Viewed Unmasked Customer Address
 *                   - value: CUSTOMER_PROPERTY_REVEALED
 *                     label: Revealed Customer Property
 *                   - value: CUSTOMER_PROPERTY_VIEWED
 *                     label: Viewed Unmasked Customer Property
 */
router.get(
  '/customers/address-audit-logs/dropdowns',
  customerAdminController.getAddressAuditFilterOptions
);
router.get(
  '/customers/address-audit-logs/filter-options',
  customerAdminController.getAddressAuditFilterOptions
);

/**
 * @swagger
 * /admin/customers/address-audit-logs/dropdowns/admins:
 *   get:
 *     summary: Searchable Dropdown of Admin Users (for Address Audit Logs filter)
 *     description: Search and select admins who have revealed or viewed customer masked data. Only returns admins with actual audit log history.
 *     tags: ['Admin / Customers', 'Admin / Security & Audit']
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: search
 *         schema: { type: string, example: Snehal }
 *         description: Search by admin name or email.
 *       - in: query
 *         name: limit
 *         schema: { type: integer, default: 50, maximum: 200 }
 *         description: Maximum number of options to return.
 *     responses:
 *       200:
 *         description: Admin users dropdown options retrieved successfully.
 *         content:
 *           application/json:
 *             example:
 *               success: true
 *               message: Admin users dropdown options retrieved successfully.
 *               data:
 *                 - id: 550e8400-e29b-41d4-a716-446655440000
 *                   label: Snehal Patel (snehal@vibrantsofttech.in) · SUPER_ADMIN
 *                   name: Snehal Patel
 *                   email: snehal@vibrantsofttech.in
 *                   role: SUPER_ADMIN
 *                   status: ACTIVE
 */
router.get(
  '/customers/address-audit-logs/dropdowns/admins',
  validate(addressAuditDropdownQuerySchema),
  customerAdminController.getAddressAuditAdminDropdown
);

/**
 * @swagger
 * /admin/customers/address-audit-logs/dropdowns/customers:
 *   get:
 *     summary: Searchable Dropdown of Customers (for Address Audit Logs filter)
 *     description: Search and select customers by name, customer code, email, or mobile number. Only returns customers whose addresses/properties appear in actual audit logs.
 *     tags: ['Admin / Customers', 'Admin / Security & Audit']
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: search
 *         schema: { type: string, example: Murphy }
 *         description: Search by customer name, customer code, email, or phone.
 *       - in: query
 *         name: limit
 *         schema: { type: integer, default: 50, maximum: 200 }
 *         description: Maximum number of options to return.
 *     responses:
 *       200:
 *         description: Customers dropdown options retrieved successfully.
 *         content:
 *           application/json:
 *             example:
 *               success: true
 *               message: Customers dropdown options retrieved successfully.
 *               data:
 *                 - id: 6ba7b810-9dad-11d1-80b4-00c04fd430c8
 *                   label: Patrick Murphy (CUST-1042) · patrick@example.ie
 *                   customerCode: CUST-1042
 *                   name: Patrick Murphy
 *                   email: patrick@example.ie
 *                   mobileNumber: "+353871234567"
 *                   status: ACTIVE
 */
router.get(
  '/customers/address-audit-logs/dropdowns/customers',
  validate(addressAuditDropdownQuerySchema),
  customerAdminController.getAddressAuditCustomerDropdown
);

/**
 * @swagger
 * /admin/customers/address-audit-logs/dropdowns/addresses:
 *   get:
 *     summary: Searchable Dropdown of Customer Addresses & Properties (for Address Audit Logs filter)
 *     description: |
 *       Search and select addresses or properties by address line, city, county, eircode, property name,
 *       or customer name. Only returns addresses or properties that have actual audit log entries in the database.
 *       Optionally filter by customer ID to show only that customer's addresses.
 *     tags: ['Admin / Customers', 'Admin / Security & Audit']
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: search
 *         schema: { type: string, example: Dublin }
 *         description: Search by address line, city, county, eircode, property name, or customer name.
 *       - in: query
 *         name: customerId
 *         schema: { type: string, format: uuid }
 *         description: Filter addresses and properties belonging to a specific customer.
 *       - in: query
 *         name: type
 *         schema: { type: string, enum: [ALL, ADDRESS, PROPERTY], default: ALL }
 *         description: Filter by record type (Customer Address or Customer Property).
 *       - in: query
 *         name: limit
 *         schema: { type: integer, default: 50, maximum: 200 }
 *         description: Maximum number of options to return.
 *     responses:
 *       200:
 *         description: Addresses and properties dropdown options retrieved successfully.
 *         content:
 *           application/json:
 *             example:
 *               success: true
 *               message: Addresses and properties dropdown options retrieved successfully.
 *               data:
 *                 - id: 7ca7b810-9dad-11d1-80b4-00c04fd430c9
 *                   label: "[Address] 12 Oak Street, Dublin, D02 X285 (Patrick Murphy)"
 *                   type: CUSTOMER_ADDRESS
 *                   customerId: 6ba7b810-9dad-11d1-80b4-00c04fd430c8
 *                   customerName: Patrick Murphy
 *                   customerCode: CUST-1042
 *                   addressLine: 12 Oak Street
 *                   city: Dublin
 *                   county: Dublin
 *                   eircode: D02 X285
 *                   isDefault: true
 *                 - id: 8da7b810-9dad-11d1-80b4-00c04fd430d0
 *                   label: "[Property] Oak Villa · 14 Oak Street, Dublin, D02 X286 (Patrick Murphy)"
 *                   type: CUSTOMER_PROPERTY
 *                   customerId: 6ba7b810-9dad-11d1-80b4-00c04fd430c8
 *                   customerName: Patrick Murphy
 *                   customerCode: CUST-1042
 *                   propertyName: Oak Villa
 *                   addressLine: 14 Oak Street
 *                   city: Dublin
 *                   county: Dublin
 *                   eircode: D02 X286
 */
router.get(
  '/customers/address-audit-logs/dropdowns/addresses',
  validate(addressAuditAddressDropdownQuerySchema),
  customerAdminController.getAddressAuditAddressDropdown
);

/**
 * @swagger
 * /admin/customers/address-audit-logs:
 *   get:
 *     summary: Track who viewed or revealed masked customer addresses / properties (Security Audit Trail)
 *     description: |
 *       **Security Audit Log for Masked Customer Addresses & Properties**
 *       Returns a paginated list of all access events where an authorized admin viewed or revealed
 *       a customer's full unmasked address or property details.
 *
 *       **Filters Supported:**
 *       - `adminId`: Filter by the specific admin who performed the view/reveal.
 *       - `customerId`: Filter by customer whose address was accessed.
 *       - `addressId`: Filter by address ID or property ID.
 *       - `action`: Specific action type:
 *         - `CUSTOMER_ADDRESS_REVEALED`: Explicit unmask click on customer address.
 *         - `CUSTOMER_ADDRESS_VIEWED`: Full customer address list viewed with `unmask=true`.
 *         - `CUSTOMER_PROPERTY_REVEALED`: Explicit unmask click on customer property.
 *         - `CUSTOMER_PROPERTY_VIEWED`: Full property details viewed with `unmask=true`.
 *       - `from` / `to`: Date range filters (ISO date or YYYY-MM-DD).
 *       - `search`: Search across admin name, customer ID, address ID, or description.
 *       - `page`, `limit`: Standard pagination (default: page=1, limit=20).
 *       - `sortBy`, `sortOrder`: `createdAt`, `eventType`, `actorLabel` (default: `createdAt` desc).
 *     tags: ['Admin / Customers', 'Admin / Security & Audit']
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: adminId
 *         schema: { type: string, format: uuid }
 *         description: Filter logs by Admin User ID.
 *       - in: query
 *         name: customerId
 *         schema: { type: string, format: uuid }
 *         description: Filter logs by Customer ID.
 *       - in: query
 *         name: addressId
 *         schema: { type: string, format: uuid }
 *         description: Filter logs by Address or Property ID.
 *       - in: query
 *         name: action
 *         schema:
 *           type: string
 *           enum:
 *             - CUSTOMER_ADDRESS_REVEALED
 *             - CUSTOMER_ADDRESS_VIEWED
 *             - CUSTOMER_PROPERTY_REVEALED
 *             - CUSTOMER_PROPERTY_VIEWED
 *         description: Specific address access action.
 *       - in: query
 *         name: from
 *         schema: { type: string, format: date }
 *         description: Filter start date (YYYY-MM-DD or ISO 8601).
 *       - in: query
 *         name: to
 *         schema: { type: string, format: date }
 *         description: Filter end date (YYYY-MM-DD or ISO 8601).
 *       - in: query
 *         name: search
 *         schema: { type: string }
 *         description: Search keyword in description, admin label, or target ID.
 *       - in: query
 *         name: page
 *         schema: { type: integer, default: 1 }
 *       - in: query
 *         name: limit
 *         schema: { type: integer, default: 20 }
 *       - in: query
 *         name: sortBy
 *         schema: { type: string, enum: [createdAt, eventType, actorLabel], default: createdAt }
 *       - in: query
 *         name: sortOrder
 *         schema: { type: string, enum: [asc, desc], default: desc }
 *     responses:
 *       200:
 *         description: Address access audit logs retrieved successfully.
 *         content:
 *           application/json:
 *             example:
 *               success: true
 *               message: Customer address access audit logs retrieved successfully.
 *               data:
 *                 meta:
 *                   total: 14
 *                   page: 1
 *                   limit: 20
 *                   totalPages: 1
 *                 items:
 *                   - id: "4f8a1234-abcd-5678-ef01-123456789abc"
 *                     timestamp: "2026-10-27T10:15:30.000Z"
 *                     action: "CUSTOMER_ADDRESS_REVEALED"
 *                     actionLabel: "Revealed Customer Address"
 *                     admin:
 *                       id: "11111111-2222-3333-4444-555555555555"
 *                       name: "John Doe"
 *                       email: "admin@brisk.ie"
 *                       role: "SUPER_ADMIN"
 *                       profilePhotoUrl: null
 *                     customer:
 *                       id: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee"
 *                       customerCode: "CUST-0042"
 *                       name: "Jane Smith"
 *                       email: "jane.smith@example.com"
 *                       phone: "+353871234567"
 *                       profilePhotoUrl: null
 *                     target:
 *                       type: "CUSTOMER_ADDRESS"
 *                       addressId: "99999999-8888-7777-6666-555555555555"
 *                       summary: "14 Oak Street, Dublin, D02 X285"
 *                     description: "Admin John Doe (SUPER_ADMIN) revealed full address (14 Oak Street, Dublin) for customer aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee"
 *       401:
 *         description: Unauthorized. Missing or invalid admin token.
 *       403:
 *         description: Forbidden. Insufficient permissions.
 */
router.get(
  '/customers/address-audit-logs',
  validate(addressAuditLogFilterSchema),
  customerAdminController.getAddressAuditLogs
);

/**
 * @swagger
 * /admin/customers/{id}:
 *   get:
 *     summary: Get Customer Profile detail by ID
 *     tags: ['Admin / Customers']
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string, format: uuid }
 *       - in: query
 *         name: unmask
 *         description: Reveal unmasked customer addresses and properties. Requires permission `VIEW_CUSTOMER_FULL_ADDRESS` or `SUPER_ADMIN`. Logs access to the audit log.
 *         schema: { type: boolean, default: false }
 *     responses:
 *       200:
 *         description: Customer profile retrieved with masked addresses and properties by default (or unmasked if authorized with unmask=true).
 *       401:
 *         description: Unauthorized. Missing or invalid admin token.
 *       403:
 *         description: Forbidden. Lacks VIEW_CUSTOMER_FULL_ADDRESS permission when unmask=true.
 *       404:
 *         description: Customer not found.
 */
router.get('/customers/:id', customerAdminController.getCustomer);

/**
 * @swagger
 * /admin/customers/{id}/reveal-address:
 *   post:
 *     summary: Reveal full unmasked address and properties for customer profile (Security Audit Logged)
 *     description: |
 *       Returns the unmasked addresses and properties for the customer profile.
 *       Enforces role-based permission `VIEW_CUSTOMER_FULL_ADDRESS` (or `SUPER_ADMIN`).
 *       Records a separate audit log with admin ID, customer ID, timestamp, and action.
 *     tags: ['Admin / Customers']
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string, format: uuid }
 *     responses:
 *       200:
 *         description: Customer profile with unmasked addresses and properties returned successfully.
 *       401:
 *         description: Unauthorized. Missing or invalid admin token.
 *       403:
 *         description: Access denied. Missing VIEW_CUSTOMER_FULL_ADDRESS permission.
 *       404:
 *         description: Customer not found.
 */
router.post('/customers/:id/reveal-address', customerAdminController.revealCustomerAddress);

/**
 * @swagger
 * /admin/customers/{id}/address-audit-logs:
 *   get:
 *     summary: Track who viewed or revealed masked addresses for a specific customer
 *     description: |
 *       Returns a paginated list of all address view/reveal audit events for the given customer ID.
 *     tags: ['Admin / Customers', 'Admin / Security & Audit']
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string, format: uuid }
 *         description: Customer ID
 *       - in: query
 *         name: adminId
 *         schema: { type: string, format: uuid }
 *         description: Filter logs by Admin User ID.
 *       - in: query
 *         name: addressId
 *         schema: { type: string, format: uuid }
 *         description: Filter logs by Address or Property ID.
 *       - in: query
 *         name: action
 *         schema:
 *           type: string
 *           enum:
 *             - CUSTOMER_ADDRESS_REVEALED
 *             - CUSTOMER_ADDRESS_VIEWED
 *             - CUSTOMER_PROPERTY_REVEALED
 *             - CUSTOMER_PROPERTY_VIEWED
 *       - in: query
 *         name: from
 *         schema: { type: string, format: date }
 *       - in: query
 *         name: to
 *         schema: { type: string, format: date }
 *       - in: query
 *         name: search
 *         schema: { type: string }
 *       - in: query
 *         name: page
 *         schema: { type: integer, default: 1 }
 *       - in: query
 *         name: limit
 *         schema: { type: integer, default: 20 }
 *       - in: query
 *         name: sortBy
 *         schema: { type: string, enum: [createdAt, eventType, actorLabel], default: createdAt }
 *       - in: query
 *         name: sortOrder
 *         schema: { type: string, enum: [asc, desc], default: desc }
 *     responses:
 *       200:
 *         description: Customer address access audit logs retrieved successfully.
 *       401:
 *         description: Unauthorized.
 *       404:
 *         description: Customer not found.
 */
router.get(
  '/customers/:id/address-audit-logs',
  validate(customerAddressAuditLogFilterSchema),
  customerAdminController.getCustomerAddressAuditLogs
);


/**
 * @swagger
 * /admin/customers/{id}:
 *   patch:
 *     summary: Update Customer Profile
 *     tags: ['Admin / Customers']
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
 *               fullName: { type: string }
 *               email: { type: string }
 *               primaryPhone: { type: string }
 *               status: { type: string, enum: [ACTIVE, INACTIVE, PENDING, SUSPENDED] }
 *               emailVerified: { type: boolean }
 *               phoneVerified: { type: boolean }
 *     responses:
 *       200:
 *         description: Customer profile updated successfully.
 *       404:
 *         description: Customer not found.
 */
router.patch('/customers/:id', validate(updateCustomerSchema), customerAdminController.updateCustomer);

/**
 * @swagger
 * /admin/customers/{id}:
 *   delete:
 *     summary: Delete Customer Profile
 *     tags: ['Admin / Customers']
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string, format: uuid }
 *     responses:
 *       200:
 *         description: Customer profile deleted successfully.
 *       404:
 *         description: Customer not found.
 */
router.delete('/customers/:id', customerAdminController.deleteCustomer);

// ==========================================
// CUSTOMER PAYMENT & BILLING MANAGEMENT ROUTES (Screenshots 1, 2, 3, 4, 5)
// ==========================================

/**
 * @swagger
 * /admin/customer-payments/stats:
 *   get:
 *     summary: Retrieve Payment & Billing Header KPI Stat Cards
 *     tags: ['Admin / Payments']
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: Header stat cards retrieved (Available Cash, Default Method, Pending Payments, Pending Refunds, Last Payment Date).
 */
router.get('/customer-payments/stats', customerAdminController.getCustomerPaymentHeaderStats);

/**
 * @swagger
 * /admin/customer-payments/transactions:
 *   get:
 *     summary: List Payment Transactions (search, filter and sort on every column)
 *     tags: ['Admin / Payments']
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - $ref: '#/components/parameters/AdminPage'
 *       - $ref: '#/components/parameters/AdminLimit'
 *       - in: query
 *         name: search
 *         schema: { type: string, example: 'TXN-' }
 *         description: Search by transaction reference, customer, job, or trader.
 *       - in: query
 *         name: status
 *         schema: { type: string, enum: [PENDING, COMPLETED, FAILED] }
 *       - in: query
 *         name: method
 *         schema: { type: string, enum: [CARD, APPLE_PAY, GOOGLE_PAY] }
 *         description: Case-insensitive.
 *       - in: query
 *         name: customerId
 *         schema: { type: string, format: uuid }
 *       - in: query
 *         name: traderId
 *         schema: { type: string, format: uuid }
 *       - in: query
 *         name: categoryId
 *         schema: { type: string, format: uuid }
 *       - $ref: '#/components/parameters/AdminDateFrom'
 *       - $ref: '#/components/parameters/AdminDateTo'
 *       - $ref: '#/components/parameters/AdminMinAmount'
 *       - $ref: '#/components/parameters/AdminMaxAmount'
 *       - in: query
 *         name: sortBy
 *         schema:
 *           type: string
 *           enum: [transactionRef, date, customerName, jobTitle, bookingRef, categoryName, traderName, serviceCharge, discount, fee, totalPaid, paymentMethod, status]
 *           default: date
 *       - $ref: '#/components/parameters/AdminSortOrder'
 *       - in: query
 *         name: sort
 *         schema: { type: string, enum: [newest, oldest] }
 *         description: Legacy date order — ignored when `sortBy` is sent.
 *     responses:
 *       200:
 *         description: Transactions page. `from`/`to` filter created date; `minAmount`/`maxAmount` filter totalPaid.
 *         content:
 *           application/json:
 *             example:
 *               success: true
 *               message: Payment transactions retrieved successfully.
 *               data:
 *                 meta: { total: 120, page: 1, limit: 10, totalPages: 12 }
 *                 transactions:
 *                   - id: 3c4d5e6f-0000-4000-8000-000000000020
 *                     transactionRef: TXN-8F2A91C0
 *                     date: '2026-09-28T14:05:00.000Z'
 *                     currencyCode: EUR
 *                     customer:
 *                       id: 1f2e3d4c-0000-4000-8000-000000000001
 *                       customerCode: CUS-1001
 *                       fullName: Sarah Murphy
 *                     jobBooking:
 *                       title: Kitchen tap replacement
 *                       bookingRef: BK-10023
 *                       categoryName: Plumbing
 *                     trader:
 *                       id: 4d5e6f70-0000-4000-8000-000000000030
 *                       fullName: John Byrne
 *                       traderCode: TRD-2001
 *                     serviceCharge: 120
 *                     serviceChargeMoney: { amount: 120, currency: EUR, formatted: '€120.00', isHistorical: true }
 *                     feeOffer: { discount: 0, fee: 24 }
 *                     totalPaid: 144
 *                     totalPaidMoney: { amount: 144, currency: EUR, formatted: '€144.00', isHistorical: true }
 *                     paymentMethod: { method: CARD, brand: visa, last4: '4242' }
 *                     status: COMPLETED
 *       400: { $ref: '#/components/responses/AdminListValidationError' }
 *       401: { $ref: '#/components/responses/AdminUnauthorized' }
 */
router.get('/customer-payments/transactions', validate(paymentTransactionFilterSchema), customerAdminController.listPaymentTransactions);

/**
 * @swagger
 * /admin/customer-payments/transactions/{id}:
 *   get:
 *     summary: Get single Customer Payment Transaction detail modal view by ID
 *     tags: ['Admin / Payments']
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string, format: uuid }
 *     responses:
 *       200:
 *         description: Payment transaction details retrieved with Job & Booking information, customer/trader links, amount breakdown, individual billing address, and invoice reference matching Modal Screenshot 3.
 *       404:
 *         description: Payment transaction not found.
 */
router.get('/customer-payments/transactions/:id', customerAdminController.getTransaction);

/**
 * @swagger
 * /admin/customer-payments/invoices:
 *   get:
 *     summary: List Billing & Invoices (search, filter and sort on every column)
 *     tags: ['Admin / Payments']
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - $ref: '#/components/parameters/AdminPage'
 *       - $ref: '#/components/parameters/AdminLimit'
 *       - in: query
 *         name: search
 *         schema: { type: string, example: 'INV-' }
 *         description: Search by invoice number, customer, job, or trader.
 *       - in: query
 *         name: status
 *         schema: { type: string, enum: [UNPAID, PAID, REFUNDED] }
 *       - in: query
 *         name: customerId
 *         schema: { type: string, format: uuid }
 *       - in: query
 *         name: traderId
 *         schema: { type: string, format: uuid }
 *       - $ref: '#/components/parameters/AdminDateFrom'
 *       - $ref: '#/components/parameters/AdminDateTo'
 *       - $ref: '#/components/parameters/AdminMinAmount'
 *       - $ref: '#/components/parameters/AdminMaxAmount'
 *       - in: query
 *         name: sortBy
 *         schema:
 *           type: string
 *           enum: [invoiceNumber, customerName, jobTitle, traderName, invoiceDate, amount, status]
 *           default: invoiceDate
 *       - $ref: '#/components/parameters/AdminSortOrder'
 *     responses:
 *       200:
 *         description: Invoices page. `from`/`to` filter invoiceDate; `minAmount`/`maxAmount` filter amount.
 *         content:
 *           application/json:
 *             example:
 *               success: true
 *               message: Billing invoices retrieved successfully.
 *               data:
 *                 meta: { total: 58, page: 1, limit: 10, totalPages: 6 }
 *                 invoices:
 *                   - id: 5e6f7081-0000-4000-8000-000000000040
 *                     invoiceNumber: INV-2026-0042
 *                     customerName: Sarah Murphy
 *                     jobBookingTitle: Kitchen tap replacement
 *                     traderName: John Byrne
 *                     invoiceDate: '2026-09-28T14:00:00.000Z'
 *                     currencyCode: EUR
 *                     amount: 144
 *                     amountMoney: { amount: 144, currency: EUR, formatted: '€144.00', isHistorical: true }
 *                     status: PAID
 *       400: { $ref: '#/components/responses/AdminListValidationError' }
 *       401: { $ref: '#/components/responses/AdminUnauthorized' }
 */
router.get('/customer-payments/invoices', validate(invoiceFilterSchema), customerAdminController.listBillingInvoices);

/**
 * @swagger
 * /admin/customer-payments/invoices/{id}:
 *   get:
 *     summary: Get single Tax Invoice detail view by ID
 *     tags: ['Admin / Payments']
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string, format: uuid }
 *     responses:
 *       200:
 *         description: Full Tax Invoice details retrieved with company header, VAT registration #, customer details, verified trader partner info, service items, tax breakdown, convenience fee, promo discount, and digital verification QR reference matching Modal Screenshot 2.
 *       404:
 *         description: Invoice record not found.
 */
router.get('/customer-payments/invoices/:id', customerAdminController.getInvoice);

/**
 * @swagger
 * /admin/customer-payments/refunds:
 *   get:
 *     summary: List Refunds Management Queue (search, filter and sort on every column)
 *     tags: ['Admin / Payments']
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - $ref: '#/components/parameters/AdminPage'
 *       - $ref: '#/components/parameters/AdminLimit'
 *       - in: query
 *         name: search
 *         schema: { type: string, example: 'REF-' }
 *         description: Search by refund reference, transaction ref, customer, or job.
 *       - in: query
 *         name: status
 *         schema: { type: string, enum: [PENDING, APPROVED, COMPLETED, REJECTED] }
 *       - in: query
 *         name: customerId
 *         schema: { type: string, format: uuid }
 *       - $ref: '#/components/parameters/AdminDateFrom'
 *       - $ref: '#/components/parameters/AdminDateTo'
 *       - $ref: '#/components/parameters/AdminMinAmount'
 *       - $ref: '#/components/parameters/AdminMaxAmount'
 *       - in: query
 *         name: sortBy
 *         schema:
 *           type: string
 *           enum: [refundRef, transactionRef, customerName, jobTitle, originalAmount, refundAmount, reason, status, requestedAt]
 *           default: requestedAt
 *       - $ref: '#/components/parameters/AdminSortOrder'
 *     responses:
 *       200:
 *         description: Refunds page. `from`/`to` filter requestedAt; `minAmount`/`maxAmount` filter refundAmount.
 *         content:
 *           application/json:
 *             example:
 *               success: true
 *               message: Refunds management queue retrieved successfully.
 *               data:
 *                 meta: { total: 4, page: 1, limit: 10, totalPages: 1 }
 *                 refunds:
 *                   - id: 6f708192-0000-4000-8000-000000000050
 *                     refundRef: REF-1004
 *                     transactionRef: TXN-8F2A91C0
 *                     customerName: Sarah Murphy
 *                     jobBookingTitle: Kitchen tap replacement
 *                     currencyCode: EUR
 *                     originalAmount: 144
 *                     originalAmountMoney: { amount: 144, currency: EUR, formatted: '€144.00', isHistorical: true }
 *                     refundAmount: 50
 *                     refundAmountMoney: { amount: 50, currency: EUR, formatted: '€50.00', isHistorical: true }
 *                     reason: Job partly completed
 *                     status: PENDING
 *                     adminNote: null
 *                     requestedAt: '2026-09-29T10:15:00.000Z'
 *       400: { $ref: '#/components/responses/AdminListValidationError' }
 *       401: { $ref: '#/components/responses/AdminUnauthorized' }
 */
router.get('/customer-payments/refunds', validate(refundFilterSchema), customerAdminController.listRefundsQueue);

/**
 * @swagger
 * /admin/customer-payments/refunds/{id}/process:
 *   patch:
 *     summary: Process Customer Payment Refund (Approve & Execute Refund)
 *     tags: ['Admin / Payments']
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
 *               - status
 *             properties:
 *               status:
 *                 type: string
 *                 enum: [PENDING, APPROVED, COMPLETED, REJECTED]
 *                 example: COMPLETED
 *               notes:
 *                 type: string
 *                 example: Processed customer refund return to original payment method.
 *     responses:
 *       200:
 *         description: Refund status updated successfully and audit log logged.
 *       404:
 *         description: Refund record not found.
 */
router.patch('/customer-payments/refunds/:id/process', validate(processRefundSchema), customerAdminController.processRefund);

/**
 * @swagger
 * /admin/customer-payments/loyalty:
 *   get:
 *     summary: Retrieve Customer Loyalty & Rewards Summary and Activity Feed
 *     tags: ['Admin / Payments']
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: Loyalty points summary (Available Points, Lifetime Earned, Points Redeemed) and recent activity feed matching Screenshot 5 format.
 */
router.get('/customer-payments/loyalty', customerAdminController.getLoyaltyRewardsSummary);

export default router;
