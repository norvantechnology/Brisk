import bcrypt from 'bcryptjs';
import { ActorType, AdminRole, AdminStatus, Prisma } from '@prisma/client';
import { prisma } from '../../../config/database';
import { BadRequestError, ConflictError, ForbiddenError, NotFoundError } from '../../../utils/errors';
import { buildListOrderBy, type SortDir } from '../../../utils/list-sort';
import { AuthenticatedAdminRequest } from '../../../middlewares/admin-auth.middleware';
import { ensureAdminRbac } from './admin-rbac.seed';
import { countActiveSuperAdmins, resolveAdminAccess } from './admin-rbac.access';
import { isLastActiveSuperAdmin, toRoleSlug, uniqueStrings } from './admin-rbac.helpers';
import { ALL_ADMIN_PERMISSION_KEYS } from './permissions.catalog';

type Actor = NonNullable<AuthenticatedAdminRequest['adminUser']>;

const USER_SORT_MAP: Record<string, (dir: SortDir) => Prisma.AdminUserOrderByWithRelationInput> = {
  fullName: (dir) => ({ fullName: dir }),
  email: (dir) => ({ email: dir }),
  role: (dir) => ({ role: dir }),
  status: (dir) => ({ status: dir }),
  joinedAt: (dir) => ({ joinedAt: dir }),
  lastLoginAt: (dir) => ({ lastLoginAt: dir }),
  createdAt: (dir) => ({ createdAt: dir }),
};

const ROLE_SORT_MAP: Record<string, (dir: SortDir) => Prisma.AdminStaffRoleOrderByWithRelationInput> = {
  name: (dir) => ({ name: dir }),
  slug: (dir) => ({ slug: dir }),
  status: (dir) => ({ status: dir }),
  createdAt: (dir) => ({ createdAt: dir }),
  updatedAt: (dir) => ({ updatedAt: dir }),
};

const PERMISSION_SORT_MAP: Record<string, (dir: SortDir) => Prisma.AdminPermissionOrderByWithRelationInput> = {
  key: (dir) => ({ key: dir }),
  name: (dir) => ({ name: dir }),
  module: (dir) => ({ module: dir }),
  createdAt: (dir) => ({ createdAt: dir }),
};

const USER_INCLUDE = {
  staffRole: {
    select: {
      id: true,
      name: true,
      slug: true,
      isSystem: true,
      isSuperAdmin: true,
      status: true,
    },
  },
} as const;

const serializeUser = async (user: {
  id: string;
  fullName: string;
  email: string;
  mobileNumber: string | null;
  address: string | null;
  role: AdminRole;
  status: AdminStatus;
  permissions: string[];
  profilePhotoUrl: string | null;
  joinedAt: Date;
  lastLoginAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  staffRole: {
    id: string;
    name: string;
    slug: string;
    isSystem: boolean;
    isSuperAdmin: boolean;
    status: string;
  } | null;
}) => {
  const access = await resolveAdminAccess(user.id);
  return {
    id: user.id,
    fullName: user.fullName,
    email: user.email,
    mobileNumber: user.mobileNumber,
    address: user.address,
    role: access?.role ?? user.role,
    staffRole: user.staffRole,
    roles: access?.roles ?? [],
    status: user.status,
    extraPermissions: user.permissions ?? [],
    permissions: access?.permissions ?? user.permissions ?? [],
    profilePhotoUrl: user.profilePhotoUrl,
    joinedAt: user.joinedAt,
    lastLoginAt: user.lastLoginAt,
    createdAt: user.createdAt,
    updatedAt: user.updatedAt,
  };
};

const serializeRole = (role: {
  id: string;
  name: string;
  slug: string;
  description: string | null;
  isSystem: boolean;
  isSuperAdmin: boolean;
  status: string;
  createdAt: Date;
  updatedAt: Date;
  permissions?: Array<{ permission: { id: string; key: string; name: string; module: string } }>;
  _count?: { users: number; permissions: number };
}) => ({
  id: role.id,
  name: role.name,
  slug: role.slug,
  description: role.description,
  isSystem: role.isSystem,
  isSuperAdmin: role.isSuperAdmin,
  status: role.status,
  usersCount: role._count?.users ?? 0,
  permissionsCount: role._count?.permissions ?? role.permissions?.length ?? 0,
  permissions:
    role.permissions?.map((row) => ({
      id: row.permission.id,
      key: row.permission.key,
      name: row.permission.name,
      module: row.permission.module,
    })) ?? undefined,
  createdAt: role.createdAt,
  updatedAt: role.updatedAt,
});

const serializePermission = (permission: {
  id: string;
  key: string;
  name: string;
  description: string | null;
  module: string;
  isSystem: boolean;
  createdAt: Date;
  updatedAt: Date;
  _count?: { roles: number };
}) => ({
  id: permission.id,
  key: permission.key,
  name: permission.name,
  description: permission.description,
  module: permission.module,
  isSystem: permission.isSystem,
  rolesCount: permission._count?.roles ?? 0,
  createdAt: permission.createdAt,
  updatedAt: permission.updatedAt,
});

const writeAudit = async (
  actor: Actor,
  eventType: string,
  subjectType: string,
  subjectId: string,
  description: string
) => {
  await prisma.auditLog.create({
    data: {
      eventType,
      actorType: ActorType.ADMIN,
      actorId: actor.id,
      actorLabel: `${actor.fullName} (${actor.role})`,
      subjectType,
      subjectId,
      description,
    },
  });
};

const requireActorSuperAdmin = (actor: Actor) => {
  if (actor.role !== AdminRole.SUPER_ADMIN) {
    throw new ForbiddenError('Only a Super Admin can assign Super Admin access.');
  }
};

const findRoleOrThrow = async (roleId: string) => {
  const role = await prisma.adminStaffRole.findUnique({ where: { id: roleId } });
  if (!role) throw new NotFoundError('Role not found.');
  if (role.status !== 'active') throw new BadRequestError('This role is inactive.');
  return role;
};

const resolvePermissionIds = async (permissionIds?: string[], permissionKeys?: string[]) => {
  const ids = uniqueStrings(permissionIds ?? []);
  const keys = uniqueStrings(permissionKeys ?? []);
  if (!ids.length && !keys.length) return [];

  const permissions = await prisma.adminPermission.findMany({
    where: {
      OR: [...(ids.length ? [{ id: { in: ids } }] : []), ...(keys.length ? [{ key: { in: keys } }] : [])],
    },
  });

  if (ids.length && permissions.filter((item) => ids.includes(item.id)).length !== ids.length) {
    throw new BadRequestError('One or more permission IDs are invalid.');
  }
  if (keys.length) {
    const found = new Set(permissions.map((item) => item.key));
    const missing = keys.filter((key) => !found.has(key));
    if (missing.length) {
      throw new BadRequestError(`Unknown permission keys: ${missing.join(', ')}`);
    }
  }

  return uniqueStrings(permissions.map((item) => item.id));
};

const resolvePermissionKeys = async (permissionIds?: string[], permissionKeys?: string[]) => {
  const ids = await resolvePermissionIds(permissionIds, permissionKeys);
  if (!ids.length) return [];
  const permissions = await prisma.adminPermission.findMany({
    where: { id: { in: ids } },
    select: { key: true },
  });
  return permissions.map((item) => item.key).sort();
};

const syncRolePermissionIds = async (roleId: string, permissionIds: string[]) => {
  await prisma.adminStaffRolePermission.deleteMany({ where: { roleId } });
  if (!permissionIds.length) return;
  await prisma.adminStaffRolePermission.createMany({
    data: permissionIds.map((permissionId) => ({ roleId, permissionId })),
    skipDuplicates: true,
  });
};

const assertCanChangeSuperAdmin = async (
  target: { id: string; role: AdminRole; status: AdminStatus; staffRole?: { isSuperAdmin: boolean } | null },
  nextIsSuperAdmin: boolean,
  nextStatus: AdminStatus
) => {
  const currentlySuper =
    target.status === AdminStatus.ACTIVE &&
    (target.role === AdminRole.SUPER_ADMIN || Boolean(target.staffRole?.isSuperAdmin));
  const remainsSuper = nextStatus === AdminStatus.ACTIVE && nextIsSuperAdmin;
  if (!currentlySuper || remainsSuper) return;

  const others = await countActiveSuperAdmins(target.id);
  if (isLastActiveSuperAdmin(others + 1, true) && others === 0) {
    throw new BadRequestError('The last active Super Admin cannot be removed, deactivated, or deleted.');
  }
};

export const listSystemUsers = async (
  filters: {
    page?: number | string;
    limit?: number | string;
    search?: string;
    status?: AdminStatus;
    roleId?: string;
    role?: string;
    sortBy?: string;
    sortOrder?: string;
  },
  actor?: Pick<Actor, 'id'>
) => {
  await ensureAdminRbac();
  const page = Math.max(1, Number(filters.page) || 1);
  const limit = Math.max(1, Math.min(100, Number(filters.limit) || 20));
  const andFilters: Prisma.AdminUserWhereInput[] = [
    // Never include Super Admin records in GET /admin/system-users
    { role: { not: AdminRole.SUPER_ADMIN } },
    { OR: [{ staffRoleId: null }, { staffRole: { isSuperAdmin: false } }] },
    // Exclude the currently logged-in Admin's own record
    ...(actor?.id ? [{ id: { not: actor.id } }] : []),
  ];
  const where: Prisma.AdminUserWhereInput = { AND: andFilters };

  if (filters.status) where.status = filters.status;
  if (filters.roleId) where.staffRoleId = filters.roleId;
  if (filters.role?.trim()) {
    const slug = filters.role.trim().toUpperCase();
    andFilters.push({
      OR: [
        { staffRole: { slug } },
        ...(slug === AdminRole.ADMIN || slug === AdminRole.SUPER_ADMIN ? [{ role: slug as AdminRole }] : []),
      ],
    });
  }
  if (filters.search?.trim()) {
    const search = filters.search.trim();
    andFilters.push({
      OR: [
        { fullName: { contains: search, mode: 'insensitive' } },
        { email: { contains: search, mode: 'insensitive' } },
        { mobileNumber: { contains: search, mode: 'insensitive' } },
      ],
    });
  }

  const [total, rows] = await Promise.all([
    prisma.adminUser.count({ where }),
    prisma.adminUser.findMany({
      where,
      include: USER_INCLUDE,
      skip: (page - 1) * limit,
      take: limit,
      orderBy: buildListOrderBy(filters.sortBy, filters.sortOrder, USER_SORT_MAP, { sortBy: 'joinedAt', sortOrder: 'desc' }, { id: 'asc' }),
    }),
  ]);

  return {
    meta: { total, page, limit, totalPages: Math.ceil(total / limit) || 1 },
    users: await Promise.all(rows.map((row) => serializeUser(row))),
  };
};

export const getSystemUser = async (id: string) => {
  await ensureAdminRbac();
  const user = await prisma.adminUser.findUnique({ where: { id }, include: USER_INCLUDE });
  if (!user) throw new NotFoundError('System user not found.');
  return serializeUser(user);
};

export const createSystemUser = async (
  actor: Actor,
  input: {
    fullName: string;
    email: string;
    password: string;
    mobileNumber?: string | null;
    address?: string | null;
    roleId?: string;
    role?: string;
    permissionKeys?: string[];
    permissionIds?: string[];
    status?: AdminStatus;
    profilePhotoUrl?: string | null;
  }
) => {
  await ensureAdminRbac();
  const email = input.email.trim().toLowerCase();
  const existing = await prisma.adminUser.findUnique({ where: { email } });
  if (existing) throw new ConflictError('This email is already used by another system user.');

  let role = input.roleId ? await findRoleOrThrow(input.roleId) : null;
  if (!role && input.role) {
    role = await prisma.adminStaffRole.findUnique({ where: { slug: input.role.trim().toUpperCase() } });
    if (!role) throw new NotFoundError('Role not found.');
  }
  if (!role) {
    role = await prisma.adminStaffRole.findUnique({ where: { slug: 'ADMIN' } });
  }
  if (!role) throw new BadRequestError('Default Admin role is not available.');
  if (role.isSuperAdmin) requireActorSuperAdmin(actor);

  const extraPermissions = await resolvePermissionKeys(input.permissionIds, input.permissionKeys);
  const passwordHash = await bcrypt.hash(input.password, 10);

  const created = await prisma.adminUser.create({
    data: {
      fullName: input.fullName.trim(),
      email,
      passwordHash,
      mobileNumber: input.mobileNumber || null,
      address: input.address || null,
      profilePhotoUrl: input.profilePhotoUrl || null,
      status: input.status ?? AdminStatus.ACTIVE,
      role: role.isSuperAdmin ? AdminRole.SUPER_ADMIN : AdminRole.ADMIN,
      staffRoleId: role.id,
      permissions: extraPermissions,
    },
    include: USER_INCLUDE,
  });

  await writeAudit(actor, 'SYSTEM_USER_CREATED', 'AdminUser', created.id, `Created system user ${created.email}.`);
  return serializeUser(created);
};

export const updateSystemUser = async (
  actor: Actor,
  id: string,
  input: {
    fullName?: string;
    email?: string;
    password?: string;
    mobileNumber?: string | null;
    address?: string | null;
    roleId?: string;
    role?: string;
    permissionKeys?: string[];
    permissionIds?: string[];
    status?: AdminStatus;
    profilePhotoUrl?: string | null;
  }
) => {
  await ensureAdminRbac();
  const user = await prisma.adminUser.findUnique({ where: { id }, include: USER_INCLUDE });
  if (!user) throw new NotFoundError('System user not found.');

  if (input.email) {
    const email = input.email.trim().toLowerCase();
    const taken = await prisma.adminUser.findFirst({ where: { email, id: { not: id } } });
    if (taken) throw new ConflictError('This email is already used by another system user.');
  }

  let nextRole = user.staffRole;
  if (input.roleId || input.role) {
    nextRole = input.roleId
      ? await findRoleOrThrow(input.roleId)
      : await prisma.adminStaffRole.findUnique({ where: { slug: String(input.role).trim().toUpperCase() } });
    if (!nextRole) throw new NotFoundError('Role not found.');
    if (nextRole.isSuperAdmin) requireActorSuperAdmin(actor);
  }

  const nextStatus = input.status ?? user.status;
  if (id === actor.id && nextStatus !== AdminStatus.ACTIVE) {
    throw new BadRequestError('You cannot deactivate your own account.');
  }

  await assertCanChangeSuperAdmin(user, Boolean(nextRole?.isSuperAdmin), nextStatus);

  const data: Prisma.AdminUserUpdateInput = {};
  if (input.fullName !== undefined) data.fullName = input.fullName.trim();
  if (input.email !== undefined) data.email = input.email.trim().toLowerCase();
  if (input.mobileNumber !== undefined) data.mobileNumber = input.mobileNumber;
  if (input.address !== undefined) data.address = input.address;
  if (input.profilePhotoUrl !== undefined) data.profilePhotoUrl = input.profilePhotoUrl;
  if (input.status !== undefined) data.status = input.status;
  if (input.password) data.passwordHash = await bcrypt.hash(input.password, 10);
  if (nextRole && (input.roleId || input.role)) {
    data.staffRole = { connect: { id: nextRole.id } };
    data.role = nextRole.isSuperAdmin ? AdminRole.SUPER_ADMIN : AdminRole.ADMIN;
  }
  if (input.permissionIds || input.permissionKeys) {
    data.permissions = await resolvePermissionKeys(input.permissionIds, input.permissionKeys);
  }

  const updated = await prisma.adminUser.update({
    where: { id },
    data,
    include: USER_INCLUDE,
  });

  await writeAudit(actor, 'SYSTEM_USER_UPDATED', 'AdminUser', id, `Updated system user ${updated.email}.`);
  return serializeUser(updated);
};

export const updateSystemUserStatus = async (actor: Actor, id: string, status: AdminStatus) =>
  updateSystemUser(actor, id, { status });

export const assignSystemUserAccess = async (
  actor: Actor,
  id: string,
  input: { roleId?: string; role?: string; permissionIds?: string[]; permissionKeys?: string[] }
) => {
  if (!input.roleId && !input.role && !input.permissionIds && !input.permissionKeys) {
    throw new BadRequestError('Provide roleId, role, permissionIds, or permissionKeys.');
  }
  return updateSystemUser(actor, id, input);
};

export const deleteSystemUser = async (actor: Actor, id: string) => {
  await ensureAdminRbac();
  const user = await prisma.adminUser.findUnique({ where: { id }, include: USER_INCLUDE });
  if (!user) throw new NotFoundError('System user not found.');
  if (id === actor.id) throw new BadRequestError('You cannot delete your own account.');
  await assertCanChangeSuperAdmin(user, false, AdminStatus.INACTIVE);

  try {
    await prisma.adminUser.delete({ where: { id } });
  } catch (error) {
    if ((error as { code?: string }).code === 'P2003' || (error as { code?: string }).code === 'P2014') {
      throw new ConflictError('This system user has related records. Deactivate the account instead of deleting it.');
    }
    throw error;
  }

  await writeAudit(actor, 'SYSTEM_USER_DELETED', 'AdminUser', id, `Deleted system user ${user.email}.`);
};

export const listRoles = async (filters: {
  page?: number | string;
  limit?: number | string;
  search?: string;
  status?: string;
  sortBy?: string;
  sortOrder?: string;
}) => {
  await ensureAdminRbac();
  const page = Math.max(1, Number(filters.page) || 1);
  const limit = Math.max(1, Math.min(100, Number(filters.limit) || 20));
  const where: Prisma.AdminStaffRoleWhereInput = {};
  if (filters.status) where.status = filters.status;
  if (filters.search?.trim()) {
    const search = filters.search.trim();
    where.OR = [
      { name: { contains: search, mode: 'insensitive' } },
      { slug: { contains: search, mode: 'insensitive' } },
      { description: { contains: search, mode: 'insensitive' } },
    ];
  }

  const [total, rows] = await Promise.all([
    prisma.adminStaffRole.count({ where }),
    prisma.adminStaffRole.findMany({
      where,
      include: { _count: { select: { users: true, permissions: true } } },
      skip: (page - 1) * limit,
      take: limit,
      orderBy: buildListOrderBy(filters.sortBy, filters.sortOrder, ROLE_SORT_MAP, { sortBy: 'name', sortOrder: 'asc' }, { id: 'asc' }),
    }),
  ]);

  return {
    meta: { total, page, limit, totalPages: Math.ceil(total / limit) || 1 },
    roles: rows.map((row) => serializeRole(row)),
  };
};

export const getRole = async (id: string) => {
  await ensureAdminRbac();
  const role = await prisma.adminStaffRole.findUnique({
    where: { id },
    include: {
      _count: { select: { users: true, permissions: true } },
      permissions: { include: { permission: { select: { id: true, key: true, name: true, module: true } } } },
    },
  });
  if (!role) throw new NotFoundError('Role not found.');
  return serializeRole(role);
};

export const createRole = async (
  actor: Actor,
  input: {
    name: string;
    slug?: string;
    description?: string;
    status?: string;
    permissionIds?: string[];
    permissionKeys?: string[];
  }
) => {
  await ensureAdminRbac();
  const slug = toRoleSlug(input.slug || input.name);
  if (!slug) throw new BadRequestError('Role name is required.');
  if (['SUPER_ADMIN', 'ADMIN'].includes(slug)) {
    throw new ConflictError('This role slug is reserved for a system role.');
  }
  const existing = await prisma.adminStaffRole.findUnique({ where: { slug } });
  if (existing) throw new ConflictError('A role with this slug already exists.');

  const permissionIds = await resolvePermissionIds(input.permissionIds, input.permissionKeys);
  const created = await prisma.adminStaffRole.create({
    data: {
      name: input.name.trim(),
      slug,
      description: input.description?.trim() || null,
      status: input.status ?? 'active',
      isSystem: false,
      isSuperAdmin: false,
    },
  });
  await syncRolePermissionIds(created.id, permissionIds);
  await writeAudit(actor, 'ADMIN_ROLE_CREATED', 'AdminStaffRole', created.id, `Created role ${created.slug}.`);
  return getRole(created.id);
};

export const updateRole = async (
  actor: Actor,
  id: string,
  input: {
    name?: string;
    slug?: string;
    description?: string | null;
    status?: string;
    permissionIds?: string[];
    permissionKeys?: string[];
  }
) => {
  await ensureAdminRbac();
  const role = await prisma.adminStaffRole.findUnique({ where: { id } });
  if (!role) throw new NotFoundError('Role not found.');

  if (role.isSystem && input.slug && toRoleSlug(input.slug) !== role.slug) {
    throw new BadRequestError('System role slug cannot be changed.');
  }
  if (role.isSystem && input.status && input.status !== 'active') {
    throw new BadRequestError('System roles cannot be deactivated.');
  }

  const nextSlug = input.slug ? toRoleSlug(input.slug) : undefined;
  if (nextSlug && nextSlug !== role.slug) {
    const taken = await prisma.adminStaffRole.findUnique({ where: { slug: nextSlug } });
    if (taken) throw new ConflictError('A role with this slug already exists.');
  }

  await prisma.adminStaffRole.update({
    where: { id },
    data: {
      ...(input.name !== undefined ? { name: input.name.trim() } : {}),
      ...(nextSlug ? { slug: nextSlug } : {}),
      ...(input.description !== undefined ? { description: input.description } : {}),
      ...(input.status !== undefined ? { status: input.status } : {}),
    },
  });

  if (input.permissionIds || input.permissionKeys) {
    if (role.isSuperAdmin) {
      throw new BadRequestError('Super Admin always has all permissions.');
    }
    const permissionIds = await resolvePermissionIds(input.permissionIds, input.permissionKeys);
    await syncRolePermissionIds(id, permissionIds);
  }

  await writeAudit(actor, 'ADMIN_ROLE_UPDATED', 'AdminStaffRole', id, `Updated role ${role.slug}.`);
  return getRole(id);
};

export const assignRolePermissions = async (
  actor: Actor,
  id: string,
  input: { permissionIds?: string[]; permissionKeys?: string[] }
) => updateRole(actor, id, input);

export const deleteRole = async (actor: Actor, id: string) => {
  await ensureAdminRbac();
  const role = await prisma.adminStaffRole.findUnique({
    where: { id },
    include: { _count: { select: { users: true } } },
  });
  if (!role) throw new NotFoundError('Role not found.');
  if (role.isSystem) throw new BadRequestError('System roles cannot be deleted.');
  if (role._count.users > 0) {
    throw new ConflictError('This role is assigned to system users. Reassign those users first.');
  }
  await prisma.adminStaffRole.delete({ where: { id } });
  await writeAudit(actor, 'ADMIN_ROLE_DELETED', 'AdminStaffRole', id, `Deleted role ${role.slug}.`);
};

export const listPermissions = async (filters: {
  page?: number | string;
  limit?: number | string;
  search?: string;
  module?: string;
  sortBy?: string;
  sortOrder?: string;
}) => {
  await ensureAdminRbac();
  const page = Math.max(1, Number(filters.page) || 1);
  const limit = Math.max(1, Math.min(200, Number(filters.limit) || 50));
  const where: Prisma.AdminPermissionWhereInput = {};
  if (filters.module) where.module = filters.module;
  if (filters.search?.trim()) {
    const search = filters.search.trim();
    where.OR = [
      { key: { contains: search, mode: 'insensitive' } },
      { name: { contains: search, mode: 'insensitive' } },
      { description: { contains: search, mode: 'insensitive' } },
      { module: { contains: search, mode: 'insensitive' } },
    ];
  }

  const [total, rows] = await Promise.all([
    prisma.adminPermission.count({ where }),
    prisma.adminPermission.findMany({
      where,
      include: { _count: { select: { roles: true } } },
      skip: (page - 1) * limit,
      take: limit,
      orderBy: buildListOrderBy(
        filters.sortBy,
        filters.sortOrder,
        PERMISSION_SORT_MAP,
        { sortBy: 'module', sortOrder: 'asc' },
        { key: 'asc' }
      ),
    }),
  ]);

  return {
    meta: { total, page, limit, totalPages: Math.ceil(total / limit) || 1 },
    modules: [...new Set((await prisma.adminPermission.findMany({ select: { module: true } })).map((row) => row.module))].sort(),
    permissions: rows.map((row) => serializePermission(row)),
  };
};

export const getPermission = async (id: string) => {
  await ensureAdminRbac();
  const permission = await prisma.adminPermission.findUnique({
    where: { id },
    include: { _count: { select: { roles: true } } },
  });
  if (!permission) throw new NotFoundError('Permission not found.');
  return serializePermission(permission);
};

export const createPermission = async (
  actor: Actor,
  input: { key: string; name: string; description?: string; module: string }
) => {
  await ensureAdminRbac();
  const key = input.key.trim().toUpperCase();
  const existing = await prisma.adminPermission.findUnique({ where: { key } });
  if (existing) throw new ConflictError('A permission with this key already exists.');

  const created = await prisma.adminPermission.create({
    data: {
      key,
      name: input.name.trim(),
      description: input.description?.trim() || null,
      module: input.module.trim().toLowerCase(),
      isSystem: false,
    },
    include: { _count: { select: { roles: true } } },
  });

  const superAdminRole = await prisma.adminStaffRole.findUnique({ where: { slug: 'SUPER_ADMIN' } });
  if (superAdminRole) {
    await prisma.adminStaffRolePermission.create({
      data: { roleId: superAdminRole.id, permissionId: created.id },
    });
  }

  await writeAudit(actor, 'ADMIN_PERMISSION_CREATED', 'AdminPermission', created.id, `Created permission ${created.key}.`);
  return serializePermission(created);
};

export const updatePermission = async (
  actor: Actor,
  id: string,
  input: { key?: string; name?: string; description?: string | null; module?: string }
) => {
  await ensureAdminRbac();
  const permission = await prisma.adminPermission.findUnique({ where: { id } });
  if (!permission) throw new NotFoundError('Permission not found.');
  if (permission.isSystem && input.key && input.key.trim().toUpperCase() !== permission.key) {
    throw new BadRequestError('System permission key cannot be changed.');
  }

  const nextKey = input.key ? input.key.trim().toUpperCase() : undefined;
  if (nextKey && nextKey !== permission.key) {
    const taken = await prisma.adminPermission.findUnique({ where: { key: nextKey } });
    if (taken) throw new ConflictError('A permission with this key already exists.');
  }

  const updated = await prisma.adminPermission.update({
    where: { id },
    data: {
      ...(nextKey ? { key: nextKey } : {}),
      ...(input.name !== undefined ? { name: input.name.trim() } : {}),
      ...(input.description !== undefined ? { description: input.description } : {}),
      ...(input.module !== undefined ? { module: input.module.trim().toLowerCase() } : {}),
    },
    include: { _count: { select: { roles: true } } },
  });

  await writeAudit(actor, 'ADMIN_PERMISSION_UPDATED', 'AdminPermission', id, `Updated permission ${updated.key}.`);
  return serializePermission(updated);
};

export const getPermissionCatalogKeys = () => ALL_ADMIN_PERMISSION_KEYS;
