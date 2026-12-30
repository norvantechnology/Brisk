import { AdminRole, PrismaClient } from '@prisma/client';
import { prisma as defaultPrisma } from '../../../config/database';
import { logger } from '../../../utils/logger';
import {
  ADMIN_PERMISSION_CATALOG,
  ADMIN_ROLE_DEFAULT_PERMISSION_KEYS,
  ALL_ADMIN_PERMISSION_KEYS,
  SYSTEM_ROLE_SLUGS,
} from './permissions.catalog';

let seeding: Promise<void> | null = null;
let seeded = false;

const upsertCatalog = async (prisma: PrismaClient) => {
  for (const item of ADMIN_PERMISSION_CATALOG) {
    await prisma.adminPermission.upsert({
      where: { key: item.key },
      update: {
        name: item.name,
        description: item.description,
        module: item.module,
        isSystem: true,
      },
      create: {
        key: item.key,
        name: item.name,
        description: item.description,
        module: item.module,
        isSystem: true,
      },
    });
  }
};

const syncRolePermissions = async (prisma: PrismaClient, roleId: string, keys: string[]) => {
  const permissions = await prisma.adminPermission.findMany({
    where: { key: { in: keys } },
    select: { id: true },
  });
  await prisma.adminStaffRolePermission.deleteMany({ where: { roleId } });
  if (!permissions.length) return;
  await prisma.adminStaffRolePermission.createMany({
    data: permissions.map((permission) => ({ roleId, permissionId: permission.id })),
    skipDuplicates: true,
  });
};

const ensureSystemRoles = async (prisma: PrismaClient) => {
  const superAdminRole = await prisma.adminStaffRole.upsert({
    where: { slug: SYSTEM_ROLE_SLUGS.SUPER_ADMIN },
    update: {
      name: 'Super Admin',
      description: 'Full access to the Admin Panel.',
      isSystem: true,
      isSuperAdmin: true,
      status: 'active',
    },
    create: {
      name: 'Super Admin',
      slug: SYSTEM_ROLE_SLUGS.SUPER_ADMIN,
      description: 'Full access to the Admin Panel.',
      isSystem: true,
      isSuperAdmin: true,
      status: 'active',
    },
  });

  const adminRole = await prisma.adminStaffRole.upsert({
    where: { slug: SYSTEM_ROLE_SLUGS.ADMIN },
    update: {
      name: 'Admin',
      description: 'Standard Admin Panel access without system-user management.',
      isSystem: true,
      isSuperAdmin: false,
      status: 'active',
    },
    create: {
      name: 'Admin',
      slug: SYSTEM_ROLE_SLUGS.ADMIN,
      description: 'Standard Admin Panel access without system-user management.',
      isSystem: true,
      isSuperAdmin: false,
      status: 'active',
    },
  });

  await syncRolePermissions(prisma, superAdminRole.id, ALL_ADMIN_PERMISSION_KEYS);

  const adminPermissionCount = await prisma.adminStaffRolePermission.count({
    where: { roleId: adminRole.id },
  });
  if (adminPermissionCount === 0) {
    await syncRolePermissions(prisma, adminRole.id, ADMIN_ROLE_DEFAULT_PERMISSION_KEYS);
  }

  return { superAdminRole, adminRole };
};

const assignMissingStaffRoles = async (
  prisma: PrismaClient,
  superAdminRoleId: string,
  adminRoleId: string
) => {
  await prisma.adminUser.updateMany({
    where: { staffRoleId: null, role: AdminRole.SUPER_ADMIN },
    data: { staffRoleId: superAdminRoleId, role: AdminRole.SUPER_ADMIN },
  });
  await prisma.adminUser.updateMany({
    where: { staffRoleId: null, role: AdminRole.ADMIN },
    data: { staffRoleId: adminRoleId },
  });
};

export const seedAdminRbac = async (prisma: PrismaClient = defaultPrisma) => {
  await upsertCatalog(prisma);
  const roles = await ensureSystemRoles(prisma);
  await assignMissingStaffRoles(prisma, roles.superAdminRole.id, roles.adminRole.id);
};

export const ensureAdminRbac = async () => {
  if (seeded) return;
  if (!seeding) {
    seeding = seedAdminRbac()
      .then(() => {
        seeded = true;
      })
      .catch((error) => {
        seeding = null;
        logger.warn('Admin RBAC seed skipped/failed', { err: error });
        throw error;
      });
  }
  await seeding;
};
