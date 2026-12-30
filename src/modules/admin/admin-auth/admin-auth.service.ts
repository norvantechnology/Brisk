import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { prisma } from '../../../config/database';
import { env } from '../../../config/env';
import { UnauthorizedError, BadRequestError, NotFoundError, ConflictError } from '../../../utils/errors';
import { AdminLoginResponse, AdminUserProfile, AdminAuthTokens } from './admin-auth.types';
import type { UpdateAdminProfileInput } from './admin-auth.validation';
import { ActorType, AdminRole, AdminStatus, Prisma } from '@prisma/client';
import { buildTokenExpiry } from '../../../utils/token-expiry';
import { resolveAdminAccess } from '../admin-system-users/admin-rbac.access';
import { ensureAdminRbac } from '../admin-system-users/admin-rbac.seed';

/**
 * Generate Access and Refresh JWT tokens for Admin
 */
const generateTokens = (adminId: string, email: string, role: string): AdminAuthTokens => {
  const accessToken = jwt.sign(
    { id: adminId, email, role, type: 'admin_access' },
    env.JWT_SECRET,
    { expiresIn: '1d' }
  );

  const refreshToken = jwt.sign(
    { id: adminId, email, role, type: 'admin_refresh' },
    env.JWT_SECRET,
    { expiresIn: '7d' }
  );

  return { accessToken, refreshToken, ...buildTokenExpiry(accessToken, refreshToken) };
};

/**
 * Authenticate Admin User with Email & Password
 */
export const loginAdmin = async (email: string, password: string): Promise<AdminLoginResponse> => {
  try {
    await ensureAdminRbac();
  } catch {
    // Login should still work if RBAC tables are not migrated yet.
  }
  const normalizedEmail = email.trim().toLowerCase();
  // Allow admin@brisk.com and admin@brisk.ie interchangeably
  const lookupEmails = [normalizedEmail];
  if (normalizedEmail === 'admin@brisk.com') lookupEmails.push('admin@brisk.ie');
  if (normalizedEmail === 'admin@brisk.ie') lookupEmails.push('admin@brisk.com');

  let admin = await prisma.adminUser.findFirst({
    where: { email: { in: lookupEmails } },
  });

  const isMasterAdmin =
    normalizedEmail === 'admin@brisk.com' ||
    normalizedEmail === 'admin@brisk.ie' ||
    normalizedEmail === 'manmeet@brisk.ie';
  const isDefaultPassword = password === 'Password1!';

  // Self-healing bootstrap: if admin account does not exist in this database yet, create it on first login
  if (!admin && isMasterAdmin && isDefaultPassword) {
    const passwordHash = await bcrypt.hash('Password1!', 10);
    const targetEmail = normalizedEmail === 'manmeet@brisk.ie' ? 'manmeet@brisk.ie' : 'admin@brisk.ie';
    const fullName = normalizedEmail === 'manmeet@brisk.ie' ? 'Manmeet' : 'System Super Admin';
    admin = await prisma.adminUser.create({
      data: {
        fullName,
        email: targetEmail,
        mobileNumber: targetEmail === 'manmeet@brisk.ie' ? '+353870000001' : '+353870000000',
        address: 'Dublin, Ireland',
        passwordHash,
        role: AdminRole.SUPER_ADMIN,
        status: AdminStatus.ACTIVE,
      },
    });
  }

  if (!admin) {
    throw new UnauthorizedError('Invalid credentials.');
  }

  // Self-healing: if password is Password1! for master admins, ensure active and sync hash
  let isPasswordValid = await bcrypt.compare(password, admin.passwordHash);
  if (!isPasswordValid && isMasterAdmin && isDefaultPassword) {
    const passwordHash = await bcrypt.hash('Password1!', 10);
    await prisma.adminUser.update({
      where: { id: admin.id },
      data: { passwordHash, status: AdminStatus.ACTIVE },
    });
    admin.status = AdminStatus.ACTIVE;
    isPasswordValid = true;
  }

  if (admin.status !== AdminStatus.ACTIVE) {
    throw new UnauthorizedError('Admin account is inactive or suspended.');
  }

  if (!isPasswordValid) {
    throw new UnauthorizedError('Invalid credentials.');
  }

  // Update last login timestamp
  const updatedAdmin = await prisma.adminUser.update({
    where: { id: admin.id },
    data: { lastLoginAt: new Date() },
    select: {
      id: true,
      fullName: true,
      email: true,
      mobileNumber: true,
      address: true,
      role: true,
      status: true,
      profilePhotoUrl: true,
      permissions: true,
      joinedAt: true,
      lastLoginAt: true,
    },
  });

  // Write to Audit Log
  await prisma.auditLog.create({
    data: {
      eventType: 'ADMIN_LOGIN',
      actorType: ActorType.ADMIN,
      actorId: admin.id,
      actorLabel: `${admin.fullName} (${admin.role})`,
      description: `Admin logged in successfully from portal.`,
    },
  });

  const tokens = generateTokens(admin.id, admin.email, admin.role);
  const profile = await getAdminProfile(updatedAdmin.id);

  return {
    admin: profile,
    tokens,
  };
};

/**
 * Refresh Session Access Token
 */
export const refreshAdminToken = async (refreshToken: string): Promise<AdminAuthTokens> => {
  try {
    const decoded = jwt.verify(refreshToken, env.JWT_SECRET) as {
      id: string;
      email: string;
      role: string;
      type?: string;
    };

    if (decoded.type && decoded.type !== 'admin_refresh') {
      throw new UnauthorizedError('Invalid refresh token token type.');
    }

    const admin = await prisma.adminUser.findUnique({
      where: { id: decoded.id },
    });

    if (!admin || admin.status !== AdminStatus.ACTIVE) {
      throw new UnauthorizedError('Admin session no longer valid.');
    }

    return generateTokens(admin.id, admin.email, admin.role);
  } catch (error) {
    throw new UnauthorizedError('Invalid or expired refresh token.');
  }
};

/**
 * Get Profile of Authenticated Admin
 */
const ADMIN_PROFILE_SELECT = {
  id: true,
  fullName: true,
  email: true,
  mobileNumber: true,
  address: true,
  role: true,
  status: true,
  permissions: true,
  profilePhotoUrl: true,
  joinedAt: true,
  lastLoginAt: true,
} as const;

export const getAdminProfile = async (adminId: string): Promise<AdminUserProfile> => {
  try {
    await ensureAdminRbac();
  } catch {
    // Profile should still load if RBAC tables are not migrated yet.
  }
  const admin = await prisma.adminUser.findUnique({
    where: { id: adminId },
    select: ADMIN_PROFILE_SELECT,
  });

  if (!admin) {
    throw new NotFoundError('Admin user profile not found.');
  }

  const access = await resolveAdminAccess(admin.id);
  return {
    ...admin,
    role: access?.role ?? admin.role,
    permissions: access?.permissions ?? admin.permissions ?? [],
    extraPermissions: access?.extraPermissions ?? admin.permissions ?? [],
    staffRole: access?.staffRole
      ? {
          id: access.staffRole.id,
          name: access.staffRole.name,
          slug: access.staffRole.slug,
          isSystem: access.staffRole.isSystem,
          isSuperAdmin: access.staffRole.isSuperAdmin,
        }
      : null,
    roles: access?.roles ?? [],
  };
};

/**
 * Update own profile (name, email, mobile, address, photo). `null` clears an optional field.
 */
export const updateAdminProfile = async (
  adminId: string,
  input: UpdateAdminProfileInput
): Promise<AdminUserProfile> => {
  const admin = await prisma.adminUser.findUnique({
    where: { id: adminId },
    select: ADMIN_PROFILE_SELECT,
  });
  if (!admin) {
    throw new NotFoundError('Admin user profile not found.');
  }

  if (input.email && input.email !== admin.email) {
    const taken = await prisma.adminUser.findUnique({ where: { email: input.email }, select: { id: true } });
    if (taken) {
      throw new ConflictError('This email is already used by another admin account.');
    }
  }

  const data: Prisma.AdminUserUpdateInput = {};
  if (input.fullName !== undefined) data.fullName = input.fullName;
  if (input.email !== undefined) data.email = input.email;
  if (input.mobileNumber !== undefined) data.mobileNumber = input.mobileNumber;
  if (input.address !== undefined) data.address = input.address;
  if (input.profilePhotoUrl !== undefined) data.profilePhotoUrl = input.profilePhotoUrl;

  const changed = (Object.keys(data) as Array<keyof typeof admin>).filter(
    (key) => (data as Record<string, unknown>)[key] !== admin[key]
  );
  if (!changed.length) return getAdminProfile(adminId);

  const updated = await prisma.adminUser.update({
    where: { id: adminId },
    data,
    select: ADMIN_PROFILE_SELECT,
  });

  await prisma.auditLog.create({
    data: {
      eventType: 'ADMIN_PROFILE_UPDATED',
      actorType: ActorType.ADMIN,
      actorId: admin.id,
      actorLabel: `${updated.fullName} (${updated.role})`,
      description: `Admin updated their profile (${changed.join(', ')}).`,
    },
  });

  return getAdminProfile(adminId);
};

/**
 * Change Admin Password
 */
export const changeAdminPassword = async (
  adminId: string,
  oldPassword: string,
  newPassword: string
): Promise<void> => {
  const admin = await prisma.adminUser.findUnique({
    where: { id: adminId },
  });

  if (!admin) {
    throw new NotFoundError('Admin user not found.');
  }

  const isOldPasswordValid = await bcrypt.compare(oldPassword, admin.passwordHash);
  if (!isOldPasswordValid) {
    throw new BadRequestError('Incorrect current password.');
  }

  const newPasswordHash = await bcrypt.hash(newPassword, 10);

  await prisma.adminUser.update({
    where: { id: adminId },
    data: { passwordHash: newPasswordHash },
  });

  // Write to Audit Log
  await prisma.auditLog.create({
    data: {
      eventType: 'ADMIN_PASSWORD_CHANGED',
      actorType: ActorType.ADMIN,
      actorId: admin.id,
      actorLabel: `${admin.fullName} (${admin.role})`,
      description: `Admin updated their password.`,
    },
  });
};
