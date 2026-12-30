import { z } from 'zod';
import { AdminStatus } from '@prisma/client';
import { sortByParam, sortOrderParam } from '../../../utils/list-sort';

const passwordSchema = z
  .string()
  .min(8, 'Password must be at least 8 characters long')
  .regex(/[A-Z]/, 'Password must contain at least one uppercase letter')
  .regex(/[0-9!@#$%^&*(),.?":{}|<>]/, 'Password must contain at least one number or special character');

const optionalClearable = z.union([z.string().trim(), z.literal(''), z.null()]).optional();

export const idParamSchema = z.object({
  params: z.object({ id: z.string().uuid('Invalid ID format.') }),
});

export const SYSTEM_USER_SORT_FIELDS = [
  'fullName',
  'email',
  'role',
  'status',
  'joinedAt',
  'lastLoginAt',
  'createdAt',
] as const;

export const listSystemUsersSchema = z.object({
  query: z.object({
    page: z.coerce.number().int().min(1).optional().default(1),
    limit: z.coerce.number().int().min(1).max(100).optional().default(20),
    search: z.string().optional(),
    status: z.nativeEnum(AdminStatus).optional(),
    roleId: z.string().uuid().optional(),
    role: z.string().trim().optional(),
    sortBy: sortByParam(SYSTEM_USER_SORT_FIELDS),
    sortOrder: sortOrderParam,
  }),
});

export const createSystemUserSchema = z.object({
  body: z.object({
    fullName: z.string().trim().min(2).max(100),
    email: z.string().trim().email().transform((value) => value.toLowerCase()),
    password: passwordSchema,
    mobileNumber: optionalClearable,
    address: optionalClearable,
    roleId: z.string().uuid().optional(),
    role: z.string().trim().optional(),
    permissionIds: z.array(z.string().uuid()).optional(),
    permissionKeys: z.array(z.string().trim().min(1)).optional(),
    status: z.nativeEnum(AdminStatus).optional(),
    profilePhotoUrl: z.string().trim().url().optional().or(z.literal('')).transform((value) => value || undefined),
  }),
});

export const updateSystemUserSchema = z.object({
  params: z.object({ id: z.string().uuid('Invalid ID format.') }),
  body: z
    .object({
      fullName: z.string().trim().min(2).max(100).optional(),
      email: z.string().trim().email().transform((value) => value.toLowerCase()).optional(),
      password: passwordSchema.optional(),
      mobileNumber: optionalClearable,
      address: optionalClearable,
      roleId: z.string().uuid().optional(),
      role: z.string().trim().optional(),
      permissionIds: z.array(z.string().uuid()).optional(),
      permissionKeys: z.array(z.string().trim().min(1)).optional(),
      status: z.nativeEnum(AdminStatus).optional(),
      profilePhotoUrl: z
        .union([z.string().trim().url(), z.literal(''), z.null()])
        .optional()
        .transform((value) => (value === '' ? null : value)),
    })
    .refine((body) => Object.values(body).some((value) => value !== undefined), {
      message: 'Provide at least one field to update.',
    }),
});

export const updateSystemUserStatusSchema = z.object({
  params: z.object({ id: z.string().uuid('Invalid ID format.') }),
  body: z.object({
    status: z.nativeEnum(AdminStatus),
  }),
});

export const assignSystemUserAccessSchema = z.object({
  params: z.object({ id: z.string().uuid('Invalid ID format.') }),
  body: z
    .object({
      roleId: z.string().uuid().optional(),
      role: z.string().trim().optional(),
      permissionIds: z.array(z.string().uuid()).optional(),
      permissionKeys: z.array(z.string().trim().min(1)).optional(),
    })
    .refine((body) => Object.values(body).some((value) => value !== undefined), {
      message: 'Provide roleId, role, permissionIds, or permissionKeys.',
    }),
});

export const ROLE_SORT_FIELDS = ['name', 'slug', 'status', 'createdAt', 'updatedAt'] as const;

export const listRolesSchema = z.object({
  query: z.object({
    page: z.coerce.number().int().min(1).optional().default(1),
    limit: z.coerce.number().int().min(1).max(100).optional().default(20),
    search: z.string().optional(),
    status: z.enum(['active', 'inactive']).optional(),
    sortBy: sortByParam(ROLE_SORT_FIELDS),
    sortOrder: sortOrderParam,
  }),
});

export const createRoleSchema = z.object({
  body: z.object({
    name: z.string().trim().min(2).max(80),
    slug: z.string().trim().min(2).max(80).optional(),
    description: z.string().trim().max(500).optional(),
    status: z.enum(['active', 'inactive']).optional(),
    permissionIds: z.array(z.string().uuid()).optional(),
    permissionKeys: z.array(z.string().trim().min(1)).optional(),
  }),
});

export const updateRoleSchema = z.object({
  params: z.object({ id: z.string().uuid('Invalid ID format.') }),
  body: z
    .object({
      name: z.string().trim().min(2).max(80).optional(),
      slug: z.string().trim().min(2).max(80).optional(),
      description: z.union([z.string().trim().max(500), z.null()]).optional(),
      status: z.enum(['active', 'inactive']).optional(),
      permissionIds: z.array(z.string().uuid()).optional(),
      permissionKeys: z.array(z.string().trim().min(1)).optional(),
    })
    .refine((body) => Object.values(body).some((value) => value !== undefined), {
      message: 'Provide at least one field to update.',
    }),
});

export const assignRolePermissionsSchema = z.object({
  params: z.object({ id: z.string().uuid('Invalid ID format.') }),
  body: z
    .object({
      permissionIds: z.array(z.string().uuid()).optional(),
      permissionKeys: z.array(z.string().trim().min(1)).optional(),
    })
    .refine((body) => body.permissionIds !== undefined || body.permissionKeys !== undefined, {
      message: 'Provide permissionIds or permissionKeys.',
    }),
});

export const PERMISSION_SORT_FIELDS = ['key', 'name', 'module', 'createdAt'] as const;

export const listPermissionsSchema = z.object({
  query: z.object({
    page: z.coerce.number().int().min(1).optional().default(1),
    limit: z.coerce.number().int().min(1).max(200).optional().default(50),
    search: z.string().optional(),
    module: z.string().trim().optional(),
    sortBy: sortByParam(PERMISSION_SORT_FIELDS),
    sortOrder: sortOrderParam,
  }),
});

export const createPermissionSchema = z.object({
  body: z.object({
    key: z
      .string()
      .trim()
      .min(2)
      .max(80)
      .regex(/^[A-Za-z0-9_]+$/, 'Permission key can contain only letters, numbers, and underscore.'),
    name: z.string().trim().min(2).max(120),
    description: z.string().trim().max(500).optional(),
    module: z.string().trim().min(2).max(50),
  }),
});

export const updatePermissionSchema = z.object({
  params: z.object({ id: z.string().uuid('Invalid ID format.') }),
  body: z
    .object({
      key: z
        .string()
        .trim()
        .min(2)
        .max(80)
        .regex(/^[A-Za-z0-9_]+$/, 'Permission key can contain only letters, numbers, and underscore.')
        .optional(),
      name: z.string().trim().min(2).max(120).optional(),
      description: z.union([z.string().trim().max(500), z.null()]).optional(),
      module: z.string().trim().min(2).max(50).optional(),
    })
    .refine((body) => Object.values(body).some((value) => value !== undefined), {
      message: 'Provide at least one field to update.',
    }),
});
