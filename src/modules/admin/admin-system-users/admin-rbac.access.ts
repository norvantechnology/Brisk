import { AdminRole, AdminStatus } from '@prisma/client';
import { prisma } from '../../../config/database';
import { ALL_ADMIN_PERMISSION_KEYS } from './permissions.catalog';
import { mergePermissionKeys } from './admin-rbac.helpers';
import { ensureAdminRbac } from './admin-rbac.seed';

export type ResolvedAdminAccess = {
  role: AdminRole;
  staffRole: {
    id: string;
    name: string;
    slug: string;
    isSystem: boolean;
    isSuperAdmin: boolean;
    status: string;
  } | null;
  roles: Array<{
    id: string;
    name: string;
    slug: string;
    isSystem: boolean;
    isSuperAdmin: boolean;
  }>;
  extraPermissions: string[];
  permissions: string[];
  isSuperAdmin: boolean;
};

const ACCESS_INCLUDE = {
  staffRole: {
    include: {
      permissions: {
        include: { permission: { select: { key: true } } },
      },
    },
  },
} as const;

export const resolveAdminAccess = async (adminId: string): Promise<ResolvedAdminAccess | null> => {
  try {
    await ensureAdminRbac();
  } catch {
    // Keep existing admin login working if RBAC tables are not ready yet.
  }

  let admin;
  try {
    admin = await prisma.adminUser.findUnique({
      where: { id: adminId },
      include: ACCESS_INCLUDE,
    });
  } catch {
    const fallback = await prisma.adminUser.findUnique({
      where: { id: adminId },
      select: { role: true, permissions: true },
    });
    if (!fallback) return null;
    const isSuperAdmin = fallback.role === AdminRole.SUPER_ADMIN;
    return {
      role: fallback.role,
      staffRole: null,
      roles: [],
      extraPermissions: fallback.permissions ?? [],
      permissions: isSuperAdmin ? [...ALL_ADMIN_PERMISSION_KEYS] : fallback.permissions ?? [],
      isSuperAdmin,
    };
  }
  if (!admin) return null;

  const staffRole = admin.staffRole
    ? {
        id: admin.staffRole.id,
        name: admin.staffRole.name,
        slug: admin.staffRole.slug,
        isSystem: admin.staffRole.isSystem,
        isSuperAdmin: admin.staffRole.isSuperAdmin,
        status: admin.staffRole.status,
      }
    : null;

  const isSuperAdmin =
    admin.role === AdminRole.SUPER_ADMIN || Boolean(admin.staffRole?.isSuperAdmin);

  const roleKeys =
    admin.staffRole?.status === 'active'
      ? admin.staffRole.permissions.map((row) => row.permission.key)
      : [];

  const extraPermissions = admin.permissions ?? [];
  const permissions = isSuperAdmin
    ? [...ALL_ADMIN_PERMISSION_KEYS]
    : mergePermissionKeys(roleKeys, extraPermissions);

  return {
    role: isSuperAdmin ? AdminRole.SUPER_ADMIN : admin.role,
    staffRole,
    roles: staffRole
      ? [
          {
            id: staffRole.id,
            name: staffRole.name,
            slug: staffRole.slug,
            isSystem: staffRole.isSystem,
            isSuperAdmin: staffRole.isSuperAdmin,
          },
        ]
      : [],
    extraPermissions,
    permissions,
    isSuperAdmin,
  };
};

export const countActiveSuperAdmins = async (excludeAdminId?: string) => {
  try {
    await ensureAdminRbac();
  } catch {
    // Fall through to the current admin_users table.
  }
  return prisma.adminUser.count({
    where: {
      status: AdminStatus.ACTIVE,
      ...(excludeAdminId ? { id: { not: excludeAdminId } } : {}),
      OR: [{ role: AdminRole.SUPER_ADMIN }, { staffRole: { isSuperAdmin: true } }],
    },
  });
};
