import { Router } from 'express';
import { adminAuthMiddleware, adminPermissionMiddleware } from '../../../middlewares/admin-auth.middleware';
import { validate } from '../../../middlewares/validate.middleware';
import * as controller from './admin-system-users.controller';
import {
  assignRolePermissionsSchema,
  assignSystemUserAccessSchema,
  createPermissionSchema,
  createRoleSchema,
  createSystemUserSchema,
  idParamSchema,
  listPermissionsSchema,
  listRolesSchema,
  listSystemUsersSchema,
  updatePermissionSchema,
  updateRoleSchema,
  updateSystemUserSchema,
  updateSystemUserStatusSchema,
} from './admin-system-users.validation';

const router = Router();
router.use(adminAuthMiddleware);

/**
 * @swagger
 * tags:
 *   - name: 'Admin / System Users'
 *     description: Admin Panel users, roles, and permissions.
 */

/**
 * @swagger
 * /admin/system-users:
 *   get:
 *     summary: List Admin Panel system users
 *     tags: ['Admin / System Users']
 *     security: [{ bearerAuth: [] }]
 *     description: Requires `SYSTEM_USERS_VIEW`. SUPER_ADMIN always allowed. Always excludes Super Admin records and the currently logged-in Admin's own record.
 *     parameters:
 *       - { in: query, name: page, schema: { type: integer, default: 1 } }
 *       - { in: query, name: limit, schema: { type: integer, default: 20, maximum: 100 } }
 *       - { in: query, name: search, schema: { type: string }, description: Name, email, or mobile }
 *       - { in: query, name: status, schema: { type: string, enum: [ACTIVE, INACTIVE, SUSPENDED] } }
 *       - { in: query, name: roleId, schema: { type: string, format: uuid } }
 *       - { in: query, name: role, schema: { type: string, example: ADMIN } }
 *       - { in: query, name: sortBy, schema: { type: string, enum: [fullName, email, role, status, joinedAt, lastLoginAt, createdAt] } }
 *       - { in: query, name: sortOrder, schema: { type: string, enum: [asc, desc] } }
 *     responses:
 *       200:
 *         description: Paginated system users.
 *         content:
 *           application/json:
 *             example:
 *               success: true
 *               message: System users retrieved successfully.
 *               data:
 *                 meta: { total: 1, page: 1, limit: 20, totalPages: 1 }
 *                 users:
 *                   - id: 0b1c2d3e-0000-4000-8000-000000000001
 *                     fullName: Support User
 *                     email: support.user@brisk.ie
 *                     role: ADMIN
 *                     status: ACTIVE
 *                     staffRole: { id: 1a2b3c4d-0000-4000-8000-000000000010, name: Admin, slug: ADMIN }
 *                     permissions: [DASHBOARD_VIEW, CUSTOMERS_VIEW]
 *                     extraPermissions: []
 *       401: { $ref: '#/components/responses/AdminUnauthorized' }
 *       403: { description: Missing SYSTEM_USERS_VIEW permission. }
 */
router.get(
  '/system-users',
  adminPermissionMiddleware('SYSTEM_USERS_VIEW'),
  validate(listSystemUsersSchema),
  controller.listSystemUsers
);

/**
 * @swagger
 * /admin/system-users:
 *   post:
 *     summary: Create Admin Panel system user
 *     tags: ['Admin / System Users']
 *     security: [{ bearerAuth: [] }]
 *     description: Requires `SYSTEM_USERS_MANAGE`. Only SUPER_ADMIN can assign the Super Admin role.
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [fullName, email, password]
 *             properties:
 *               fullName: { type: string, example: Support User }
 *               email: { type: string, format: email, example: support.user@brisk.ie }
 *               password: { type: string, example: Password1! }
 *               mobileNumber: { type: string, example: '+353871234567' }
 *               address: { type: string }
 *               roleId: { type: string, format: uuid }
 *               role: { type: string, example: ADMIN }
 *               permissionKeys: { type: array, items: { type: string }, example: [OFFERS_VIEW] }
 *               permissionIds: { type: array, items: { type: string, format: uuid } }
 *               status: { type: string, enum: [ACTIVE, INACTIVE, SUSPENDED], example: ACTIVE }
 *     responses:
 *       201: { description: System user created. }
 *       401: { $ref: '#/components/responses/AdminUnauthorized' }
 *       403: { description: Missing SYSTEM_USERS_MANAGE permission. }
 *       409: { description: Email already used. }
 */
router.post(
  '/system-users',
  adminPermissionMiddleware('SYSTEM_USERS_MANAGE'),
  validate(createSystemUserSchema),
  controller.createSystemUser
);

/**
 * @swagger
 * /admin/system-users/{id}:
 *   get:
 *     summary: Get one Admin Panel system user
 *     tags: ['Admin / System Users']
 *     security: [{ bearerAuth: [] }]
 *     description: Requires `SYSTEM_USERS_VIEW`.
 *     parameters:
 *       - { in: path, name: id, required: true, schema: { type: string, format: uuid } }
 *     responses:
 *       200: { description: System user details, including role and resolved permissions. }
 *       404: { description: System user not found. }
 */
router.get(
  '/system-users/:id',
  adminPermissionMiddleware('SYSTEM_USERS_VIEW'),
  validate(idParamSchema),
  controller.getSystemUser
);

/**
 * @swagger
 * /admin/system-users/{id}:
 *   patch:
 *     summary: Update Admin Panel system user
 *     tags: ['Admin / System Users']
 *     security: [{ bearerAuth: [] }]
 *     description: Requires `SYSTEM_USERS_MANAGE`. Send only the fields to change.
 *     parameters:
 *       - { in: path, name: id, required: true, schema: { type: string, format: uuid } }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               fullName: { type: string }
 *               email: { type: string, format: email }
 *               password: { type: string }
 *               mobileNumber: { type: string, nullable: true }
 *               address: { type: string, nullable: true }
 *               roleId: { type: string, format: uuid }
 *               role: { type: string }
 *               permissionKeys: { type: array, items: { type: string } }
 *               status: { type: string, enum: [ACTIVE, INACTIVE, SUSPENDED] }
 *     responses:
 *       200: { description: System user updated. }
 *   put:
 *     summary: Update Admin Panel system user
 *     tags: ['Admin / System Users']
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: id, required: true, schema: { type: string, format: uuid } }
 *     responses:
 *       200: { description: System user updated. }
 */
router.patch(
  '/system-users/:id',
  adminPermissionMiddleware('SYSTEM_USERS_MANAGE'),
  validate(updateSystemUserSchema),
  controller.updateSystemUser
);

router.put(
  '/system-users/:id',
  adminPermissionMiddleware('SYSTEM_USERS_MANAGE'),
  validate(updateSystemUserSchema),
  controller.updateSystemUser
);

/**
 * @swagger
 * /admin/system-users/{id}/status:
 *   patch:
 *     summary: Activate, deactivate, or suspend a system user
 *     tags: ['Admin / System Users']
 *     security: [{ bearerAuth: [] }]
 *     description: Requires `SYSTEM_USERS_MANAGE`. You cannot deactivate your own account. The last active Super Admin cannot be deactivated.
 *     parameters:
 *       - { in: path, name: id, required: true, schema: { type: string, format: uuid } }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [status]
 *             properties:
 *               status: { type: string, enum: [ACTIVE, INACTIVE, SUSPENDED], example: INACTIVE }
 *     responses:
 *       200: { description: System user status updated. }
 */
router.patch(
  '/system-users/:id/status',
  adminPermissionMiddleware('SYSTEM_USERS_MANAGE'),
  validate(updateSystemUserStatusSchema),
  controller.updateSystemUserStatus
);

/**
 * @swagger
 * /admin/system-users/{id}/access:
 *   put:
 *     summary: Assign or update a system user's role and extra permissions
 *     tags: ['Admin / System Users']
 *     security: [{ bearerAuth: [] }]
 *     description: Requires `SYSTEM_USERS_MANAGE`. `permissionKeys` are extra permissions on top of the role.
 *     parameters:
 *       - { in: path, name: id, required: true, schema: { type: string, format: uuid } }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               roleId: { type: string, format: uuid }
 *               role: { type: string, example: ADMIN }
 *               permissionKeys: { type: array, items: { type: string }, example: [VIEW_CUSTOMER_FULL_ADDRESS] }
 *               permissionIds: { type: array, items: { type: string, format: uuid } }
 *     responses:
 *       200: { description: System user access updated. }
 */
router.put(
  '/system-users/:id/access',
  adminPermissionMiddleware('SYSTEM_USERS_MANAGE'),
  validate(assignSystemUserAccessSchema),
  controller.assignSystemUserAccess
);

/**
 * @swagger
 * /admin/system-users/{id}:
 *   delete:
 *     summary: Delete Admin Panel system user
 *     tags: ['Admin / System Users']
 *     security: [{ bearerAuth: [] }]
 *     description: Requires `SYSTEM_USERS_MANAGE`. You cannot delete your own account. If the user has related records, deactivate instead.
 *     parameters:
 *       - { in: path, name: id, required: true, schema: { type: string, format: uuid } }
 *     responses:
 *       200: { description: System user deleted. }
 *       409: { description: User has related records. Deactivate instead. }
 */
router.delete(
  '/system-users/:id',
  adminPermissionMiddleware('SYSTEM_USERS_MANAGE'),
  validate(idParamSchema),
  controller.deleteSystemUser
);

/**
 * @swagger
 * /admin/roles:
 *   get:
 *     summary: List Admin Panel roles
 *     tags: ['Admin / System Users']
 *     security: [{ bearerAuth: [] }]
 *     description: Requires `ROLES_VIEW`.
 *     parameters:
 *       - { in: query, name: page, schema: { type: integer, default: 1 } }
 *       - { in: query, name: limit, schema: { type: integer, default: 20, maximum: 100 } }
 *       - { in: query, name: search, schema: { type: string } }
 *       - { in: query, name: status, schema: { type: string, enum: [active, inactive] } }
 *       - { in: query, name: sortBy, schema: { type: string, enum: [name, slug, status, createdAt, updatedAt] } }
 *       - { in: query, name: sortOrder, schema: { type: string, enum: [asc, desc] } }
 *     responses:
 *       200: { description: Paginated roles. }
 *   post:
 *     summary: Create Admin Panel role
 *     tags: ['Admin / System Users']
 *     security: [{ bearerAuth: [] }]
 *     description: Requires `ROLES_MANAGE`.
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [name]
 *             properties:
 *               name: { type: string, example: Support Manager }
 *               slug: { type: string, example: SUPPORT_MANAGER }
 *               description: { type: string }
 *               status: { type: string, enum: [active, inactive] }
 *               permissionKeys: { type: array, items: { type: string }, example: [DASHBOARD_VIEW, CUSTOMERS_VIEW] }
 *               permissionIds: { type: array, items: { type: string, format: uuid } }
 *     responses:
 *       201: { description: Role created. }
 */
router.get('/roles', adminPermissionMiddleware('ROLES_VIEW'), validate(listRolesSchema), controller.listRoles);
router.post('/roles', adminPermissionMiddleware('ROLES_MANAGE'), validate(createRoleSchema), controller.createRole);

/**
 * @swagger
 * /admin/roles/{id}:
 *   get:
 *     summary: Get one Admin Panel role with permissions
 *     tags: ['Admin / System Users']
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: id, required: true, schema: { type: string, format: uuid } }
 *     responses:
 *       200: { description: Role details. }
 *   patch:
 *     summary: Update Admin Panel role
 *     tags: ['Admin / System Users']
 *     security: [{ bearerAuth: [] }]
 *     description: Requires `ROLES_MANAGE`. System role slug cannot be changed. Super Admin always keeps all permissions.
 *     parameters:
 *       - { in: path, name: id, required: true, schema: { type: string, format: uuid } }
 *     responses:
 *       200: { description: Role updated. }
 *   put:
 *     summary: Update Admin Panel role
 *     tags: ['Admin / System Users']
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: id, required: true, schema: { type: string, format: uuid } }
 *     responses:
 *       200: { description: Role updated. }
 *   delete:
 *     summary: Delete Admin Panel role
 *     tags: ['Admin / System Users']
 *     security: [{ bearerAuth: [] }]
 *     description: Requires `ROLES_MANAGE`. System roles SUPER_ADMIN and ADMIN cannot be deleted. Reassign users first.
 *     parameters:
 *       - { in: path, name: id, required: true, schema: { type: string, format: uuid } }
 *     responses:
 *       200: { description: Role deleted. }
 *       400: { description: System roles cannot be deleted. }
 *       409: { description: Role is assigned to system users. }
 */
router.get('/roles/:id', adminPermissionMiddleware('ROLES_VIEW'), validate(idParamSchema), controller.getRole);
router.patch('/roles/:id', adminPermissionMiddleware('ROLES_MANAGE'), validate(updateRoleSchema), controller.updateRole);
router.put('/roles/:id', adminPermissionMiddleware('ROLES_MANAGE'), validate(updateRoleSchema), controller.updateRole);
router.delete('/roles/:id', adminPermissionMiddleware('ROLES_MANAGE'), validate(idParamSchema), controller.deleteRole);

/**
 * @swagger
 * /admin/roles/{id}/permissions:
 *   put:
 *     summary: Assign permissions to a role
 *     tags: ['Admin / System Users']
 *     security: [{ bearerAuth: [] }]
 *     description: Requires `PERMISSIONS_MANAGE`. Replaces the role permission list.
 *     parameters:
 *       - { in: path, name: id, required: true, schema: { type: string, format: uuid } }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               permissionKeys: { type: array, items: { type: string }, example: [DASHBOARD_VIEW, JOBS_VIEW] }
 *               permissionIds: { type: array, items: { type: string, format: uuid } }
 *     responses:
 *       200: { description: Role permissions updated. }
 */
router.put(
  '/roles/:id/permissions',
  adminPermissionMiddleware('PERMISSIONS_MANAGE'),
  validate(assignRolePermissionsSchema),
  controller.assignRolePermissions
);

/**
 * @swagger
 * /admin/permissions:
 *   get:
 *     summary: List Admin Panel permissions
 *     tags: ['Admin / System Users']
 *     security: [{ bearerAuth: [] }]
 *     description: Requires `PERMISSIONS_VIEW`.
 *     parameters:
 *       - { in: query, name: page, schema: { type: integer, default: 1 } }
 *       - { in: query, name: limit, schema: { type: integer, default: 50, maximum: 200 } }
 *       - { in: query, name: search, schema: { type: string } }
 *       - { in: query, name: module, schema: { type: string, example: customers } }
 *       - { in: query, name: sortBy, schema: { type: string, enum: [key, name, module, createdAt] } }
 *       - { in: query, name: sortOrder, schema: { type: string, enum: [asc, desc] } }
 *     responses:
 *       200: { description: Paginated permissions plus module list. }
 *   post:
 *     summary: Create Admin Panel permission
 *     tags: ['Admin / System Users']
 *     security: [{ bearerAuth: [] }]
 *     description: Requires `PERMISSIONS_MANAGE`. Create is supported.
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [key, name, module]
 *             properties:
 *               key: { type: string, example: REPORTS_VIEW }
 *               name: { type: string, example: View reports }
 *               description: { type: string }
 *               module: { type: string, example: reports }
 *     responses:
 *       201: { description: Permission created. }
 */
router.get(
  '/permissions',
  adminPermissionMiddleware('PERMISSIONS_VIEW'),
  validate(listPermissionsSchema),
  controller.listPermissions
);
router.post(
  '/permissions',
  adminPermissionMiddleware('PERMISSIONS_MANAGE'),
  validate(createPermissionSchema),
  controller.createPermission
);

/**
 * @swagger
 * /admin/permissions/{id}:
 *   get:
 *     summary: Get one Admin Panel permission
 *     tags: ['Admin / System Users']
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: id, required: true, schema: { type: string, format: uuid } }
 *     responses:
 *       200: { description: Permission details. }
 *   patch:
 *     summary: Update Admin Panel permission
 *     tags: ['Admin / System Users']
 *     security: [{ bearerAuth: [] }]
 *     description: Requires `PERMISSIONS_MANAGE`. System permission keys cannot be changed.
 *     parameters:
 *       - { in: path, name: id, required: true, schema: { type: string, format: uuid } }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               name: { type: string }
 *               description: { type: string, nullable: true }
 *               module: { type: string }
 *     responses:
 *       200: { description: Permission updated. }
 *   put:
 *     summary: Update Admin Panel permission
 *     tags: ['Admin / System Users']
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: id, required: true, schema: { type: string, format: uuid } }
 *     responses:
 *       200: { description: Permission updated. }
 */
router.get(
  '/permissions/:id',
  adminPermissionMiddleware('PERMISSIONS_VIEW'),
  validate(idParamSchema),
  controller.getPermission
);
router.patch(
  '/permissions/:id',
  adminPermissionMiddleware('PERMISSIONS_MANAGE'),
  validate(updatePermissionSchema),
  controller.updatePermission
);
router.put(
  '/permissions/:id',
  adminPermissionMiddleware('PERMISSIONS_MANAGE'),
  validate(updatePermissionSchema),
  controller.updatePermission
);

export default router;
