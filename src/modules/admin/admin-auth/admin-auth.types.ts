import { AdminRole, AdminStatus } from '@prisma/client';

export interface AdminAuthTokens {
  accessToken: string;
  refreshToken: string;
  accessTokenExpiresAt: string | null;
  refreshTokenExpiresAt: string | null;
}

export interface AdminStaffRoleSummary {
  id: string;
  name: string;
  slug: string;
  isSystem: boolean;
  isSuperAdmin: boolean;
}

export interface AdminUserProfile {
  id: string;
  fullName: string;
  email: string;
  mobileNumber?: string | null;
  address?: string | null;
  role: AdminRole;
  status: AdminStatus;
  profilePhotoUrl?: string | null;
  permissions: string[];
  extraPermissions: string[];
  staffRole: AdminStaffRoleSummary | null;
  roles: AdminStaffRoleSummary[];
  joinedAt: Date;
  lastLoginAt?: Date | null;
}

export interface AdminLoginResponse {
  admin: AdminUserProfile;
  tokens: AdminAuthTokens;
}
