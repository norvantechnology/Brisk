import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { DeletionRequestStatus, Prisma, User, UserRole, UserStatus } from '@prisma/client';
import { prisma } from '../../config/database';
import { env } from '../../config/env';
import {
  ConflictError,
  NotFoundError,
  UnauthorizedError,
  BadRequestError,
  ForbiddenError,
  TooManyRequestsError,
} from '../../utils/errors';
import {
  generateOtp,
  generateSharedOtp,
  getOtpMeta,
  getResendCooldownSeconds,
  matchOtp,
  consumeOtp,
  trySendOtp,
  verifyOtp,
  clearOtpResendCooldown,
} from './otp.service';
import { APP_NEXT_STEP, resolveSessionExtras } from '../navigation/app-next-step';
import { buildTokenExpiry } from '../../utils/token-expiry';
import { logger } from '../../utils/logger';
import { removeAllUserDeviceTokens } from '../../services/push.service';
import { notifySessionTerminated } from '../../sockets/realtime';
import type {
  RegisterInput,
  VerifyOtpInput,
  ResendOtpInput,
  LoginInput,
  ForgotPasswordInput,
  VerifyResetOtpInput,
  ResetPasswordInput,
  VerifyEmailInput,
  ResendEmailOtpInput,
} from './auth.validation';

type AuthUser = Pick<
  User,
  | 'id'
  | 'fullName'
  | 'email'
  | 'mobileNumber'
  | 'role'
  | 'mobileVerified'
  | 'emailVerified'
  | 'status'
  | 'passwordHash'
>;

const PUBLIC_USER_SELECT = {
  id: true,
  fullName: true,
  email: true,
  mobileNumber: true,
  role: true,
  mobileVerified: true,
  emailVerified: true,
  country: true,
  preferredCurrency: true,
  profilePhotoUrl: true,
} as const;

const toPublicUser = (
  user: Pick<
    User,
    | 'id'
    | 'fullName'
    | 'email'
    | 'mobileNumber'
    | 'role'
    | 'mobileVerified'
    | 'emailVerified'
    | 'country'
    | 'preferredCurrency'
    | 'profilePhotoUrl'
  >,
  overrides?: { mobileVerified?: boolean; emailVerified?: boolean },
  /** Trader entity type — `SOLO` | `COMPANY` for traders; `null` for customers. */
  traderType: 'SOLO' | 'COMPANY' | null = null
) => ({
  id: user.id,
  fullName: user.fullName,
  email: user.email,
  mobileNumber: user.mobileNumber,
  role: user.role,
  mobileVerified: overrides?.mobileVerified ?? user.mobileVerified,
  emailVerified: overrides?.emailVerified ?? user.emailVerified,
  country: user.country,
  preferredCurrency: user.preferredCurrency,
  profilePhotoUrl: user.profilePhotoUrl,
  traderType,
});

const resolveTraderType = async (userId: string, role: UserRole) => {
  if (role !== UserRole.TRADER) return null;
  const trader = await prisma.trader.findUnique({
    where: { userId },
    select: { traderType: true },
  });
  return trader?.traderType ?? null;
};

const createAuthTokens = (user: { id: string; email: string; role: string; tokenVersion?: number }) => {
  const tokenVersion = user.tokenVersion ?? 0;
  const accessToken = jwt.sign(
    { id: user.id, email: user.email, role: user.role, type: 'user_access', tv: tokenVersion },
    env.JWT_SECRET,
    { expiresIn: '15m' }
  );

  const refreshToken = jwt.sign(
    { id: user.id, type: 'user_refresh', tv: tokenVersion },
    env.JWT_SECRET,
    { expiresIn: '7d' }
  );

  return { accessToken, refreshToken };
};

export const isTokenVersionValid = (tokenVersion: number | undefined, currentVersion: number) =>
  (tokenVersion ?? 0) === currentVersion;

const buildSessionPayload = async (
  user: Pick<
    User,
    | 'id'
    | 'fullName'
    | 'email'
    | 'mobileNumber'
    | 'role'
    | 'mobileVerified'
    | 'emailVerified'
    | 'country'
    | 'preferredCurrency'
    | 'profilePhotoUrl'
  > & {
    tokenVersion?: number;
  }
) => {
  // Single-device login enforcement:
  // 1) Terminate and disconnect any previous socket connections for this user
  notifySessionTerminated(user.id, 'LOGGED_IN_ON_ANOTHER_DEVICE');

  // 2) Delete previous device push tokens so previous devices stop receiving push notifications
  await removeAllUserDeviceTokens(user.id);

  // 3) Increment tokenVersion in the database so all previous JWT access & refresh tokens are invalidated
  const updated = await prisma.user.update({
    where: { id: user.id },
    data: { tokenVersion: { increment: 1 } },
    select: { tokenVersion: true },
  });

  const activeUser = { ...user, tokenVersion: updated.tokenVersion };
  const tokens = createAuthTokens(activeUser);
  const [{ nextStep, traderAccountActive, onboarding }, traderType] = await Promise.all([
    resolveSessionExtras(activeUser),
    resolveTraderType(activeUser.id, activeUser.role),
  ]);

  return {
    requiresOtpVerification: false as const,
    user: toPublicUser(activeUser, undefined, traderType),
    accessToken: tokens.accessToken,
    refreshToken: tokens.refreshToken,
    ...buildTokenExpiry(tokens.accessToken, tokens.refreshToken),
    nextStep,
    traderAccountActive,
    onboarding,
  };
};

const emailAudienceForRole = (role: UserRole): 'trader' | 'customer' =>
  role === UserRole.TRADER ? 'trader' : 'customer';

const sendEmailOtpMail = async (
  email: string,
  code: string,
  role: UserRole = UserRole.TRADER
) => {
  try {
    const { escapeHtml, sendBrandedMail } = await import('../../services/email.service');
    const safeCode = escapeHtml(code);
    await sendBrandedMail({
      to: email,
      subject: 'Your BRISK email verification code',
      title: 'Email verification',
      audience: emailAudienceForRole(role),
      text: `Your BRISK email verification code is ${code}. It expires in 10 minutes.`,
      paragraphs: [
        'Use this code to verify your email address for BRISK.',
        `Your verification code is: <strong style="font-size:22px;letter-spacing:3px;">${safeCode}</strong>`,
        'This code expires in 10 minutes. If you did not request this, you can ignore this email.',
      ],
    });
  } catch (err) {
    // Do not block register / login — OTP is stored; resend is available.
    logger.warn('[EMAIL] Failed to send email verification OTP', {
      to: email,
      error: err instanceof Error ? err.message : String(err),
    });
  }
};

const sendPasswordResetOtpMail = async (
  email: string,
  code: string,
  role: UserRole
) => {
  try {
    const { escapeHtml, sendBrandedMail } = await import('../../services/email.service');
    const safeCode = escapeHtml(code);
    await sendBrandedMail({
      to: email,
      subject: 'Your BRISK password reset code',
      title: 'Password reset',
      audience: emailAudienceForRole(role),
      text: `Your BRISK password reset code is ${code}. It expires in 10 minutes.`,
      paragraphs: [
        'Use this code to reset your BRISK password.',
        `Your password reset code is: <strong style="font-size:22px;letter-spacing:3px;">${safeCode}</strong>`,
        'This code expires in 10 minutes. If you did not request a password reset, you can ignore this email.',
      ],
    });
  } catch (err) {
    // SMTP may be unavailable - OTP is still stored for mobile / mock verify.
    logger.warn('[EMAIL] Failed to send password reset OTP', {
      to: email,
      error: err instanceof Error ? err.message : String(err),
    });
  }
};

const FORGOT_PASSWORD_COOLDOWN_MESSAGE =
  'A verification code was sent recently. Please wait before requesting a new one.';

const PASSWORD_RESET_USER_SELECT = {
  id: true,
  email: true,
  mobileNumber: true,
  role: true,
  status: true,
  mobileVerified: true,
} as const;

/** When both email and mobile are sent, both must belong to the same registered account. */
const findUserForPasswordReset = async (input: { email?: string; mobileNumber?: string }) => {
  if (input.email) {
    const user = await prisma.user.findUnique({
      where: { email: input.email },
      select: PASSWORD_RESET_USER_SELECT,
    });
    if (user && input.mobileNumber && user.mobileNumber !== input.mobileNumber) return null;
    return user;
  }
  if (input.mobileNumber) {
    return prisma.user.findUnique({
      where: { mobileNumber: input.mobileNumber },
      select: PASSWORD_RESET_USER_SELECT,
    });
  }
  return null;
};

const passwordResetAccountNotFound = (input: { email?: string; mobileNumber?: string }) =>
  new NotFoundError(
    input.email && input.mobileNumber
      ? 'Email and mobile number do not match a registered account.'
      : input.email
        ? 'No account found for this email.'
        : 'No account found for this mobile number.'
  );

/** Clear password_reset OTP on both email and mobile after a successful verify. */
const consumePasswordResetOtps = (email: string, mobileNumber: string) => {
  consumeOtp(email, 'password_reset');
  consumeOtp(mobileNumber, 'password_reset');
};

const buildOtpRequiredPayload = async (user: AuthUser) => {
  const otpMeta = getOtpMeta();
  const needsMobile = !user.mobileVerified;
  const needsEmail = !user.emailVerified;
  const nextStep =
    user.role === UserRole.TRADER ? APP_NEXT_STEP.VERIFY_OTP : APP_NEXT_STEP.VERIFY_PHONE;

  let mobileSent = false;
  let emailSent = false;
  let retryAfterSeconds: number | undefined;

  if (needsMobile) {
    const sendResult = await trySendOtp(user.mobileNumber, 'mobile_verification');
    if (sendResult.sent) mobileSent = true;
    else retryAfterSeconds = sendResult.retryAfterSeconds;
  }
  if (needsEmail) {
    const sendResult = await trySendOtp(user.email, 'email_verification');
    if (sendResult.sent) {
      emailSent = true;
      await sendEmailOtpMail(user.email, sendResult.code, user.role);
    } else if (retryAfterSeconds == null) {
      retryAfterSeconds = sendResult.retryAfterSeconds;
    }
  }

  const channels: string[] = [];
  if (needsMobile) channels.push('mobile');
  if (needsEmail) channels.push('email');

  return {
    requiresOtpVerification: true as const,
    code: needsEmail && needsMobile
      ? ('OTP_NOT_VERIFIED' as const)
      : needsEmail
        ? ('EMAIL_NOT_VERIFIED' as const)
        : ('MOBILE_NOT_VERIFIED' as const),
    nextStep,
    userId: user.id,
    email: user.email,
    mobileNumber: user.mobileNumber,
    role: user.role,
    mobileVerified: user.mobileVerified,
    emailVerified: user.emailVerified,
    requiresEmailVerification: needsEmail,
    otpSent: mobileSent || emailSent,
    mobileOtpSent: mobileSent,
    emailOtpSent: emailSent,
    ...(retryAfterSeconds != null ? { retryAfterSeconds } : {}),
    ...otpMeta,
    message: needsEmail
      ? `Please verify your ${channels.join(' and ')}. Codes have been sent where possible.`
      : 'Mobile number is not verified. A verification code has been sent to your mobile number.',
  };
};

const assertAccountCanAuthenticate = (user: Pick<User, 'status'>) => {
  if (user.status === UserStatus.BLOCKED || user.status === UserStatus.SUSPENDED) {
    throw new ForbiddenError('Your account has been restricted. Please contact support.');
  }
  if (user.status === UserStatus.INACTIVE) {
    throw new ForbiddenError(
      'Your account is inactive. Register again with the same email to restore it, or contact support.'
    );
  }
};

const findUserByMobileOrThrow = async (mobileNumber: string) => {
  const user = await prisma.user.findUnique({ where: { mobileNumber } });
  if (!user) {
    throw new NotFoundError('User with this mobile number does not exist.');
  }
  return user;
};

const ensureTraderProfile = async (
  tx: Prisma.TransactionClient,
  user: Pick<User, 'id' | 'role'>
) => {
  if (user.role !== UserRole.TRADER) {
    return;
  }

  const existingProfile = await tx.trader.findUnique({
    where: { userId: user.id },
  });

  if (!existingProfile) {
    await tx.trader.create({
      data: { userId: user.id },
    });
  }
};

// ==========================================
// AUTH FLOWS
// ==========================================

export const registerUser = async (
  input: RegisterInput,
  options?: { profilePhotoFile?: Express.Multer.File; reqHost?: string }
) => {
  const { fullName, email, mobileNumber, password, role, country, profilePhotoUrl, isAgeConfirmed } =
    input;

  const existingSelect = {
    id: true,
    role: true,
    status: true,
    mobileVerified: true,
    traderProfile: { select: { id: true, deletedAt: true } },
    _count: { select: { jobs: true } },
    accountDeletionRequest: { select: { status: true } },
  } as const;
  const [existingEmail, existingMobile] = await Promise.all([
    prisma.user.findUnique({ where: { email }, select: existingSelect }),
    prisma.user.findUnique({ where: { mobileNumber }, select: existingSelect }),
  ]);

  // Signup left on the OTP screen (mobile never verified, no data yet) can register again —
  // same record, fresh OTPs. Includes older ACTIVE-but-unverified signups; admin-restricted accounts excluded.
  const RESTARTABLE_STATUSES: UserStatus[] = [UserStatus.PENDING, UserStatus.ACTIVE];
  type ExistingSignupUser = {
    id: string;
    role: UserRole;
    status: UserStatus;
    mobileVerified: boolean;
    traderProfile: { id: string; deletedAt: Date | null } | null;
    _count: { jobs: number };
    accountDeletionRequest: { status: DeletionRequestStatus } | null;
  };
  const isPendingSignup = (u: ExistingSignupUser) =>
    RESTARTABLE_STATUSES.includes(u.status) &&
    !u.mobileVerified &&
    !u.traderProfile &&
    u._count.jobs === 0;
  // Scenario 1 (Alex/Snehal): soft-deleted (INACTIVE) accounts can re-register with the same
  // email — we restore and reactivate that row instead of blocking with "already registered".
  // Also covers accounts whose deletion is still in progress (requested before this change, so
  // the user is still ACTIVE). Restoring them cancels the in-progress request in the restore step.
  const IN_PROGRESS_DELETION: DeletionRequestStatus[] = [
    DeletionRequestStatus.PENDING,
    DeletionRequestStatus.UNDER_REVIEW,
    DeletionRequestStatus.APPROVED,
  ];
  const hasInProgressDeletion = (u: ExistingSignupUser) =>
    Boolean(u.accountDeletionRequest && IN_PROGRESS_DELETION.includes(u.accountDeletionRequest.status));
  const isRestorableDeletedAccount = (u: ExistingSignupUser) =>
    u.status === UserStatus.INACTIVE || hasInProgressDeletion(u);
  // After restore, status is PENDING and mobile is unverified again. Traders already have a
  // profile and customers may already have jobs, so the first-signup restart checks must not
  // block a retry while they are still on the OTP screen.
  const isIncompleteSignup = (u: ExistingSignupUser) =>
    u.status === UserStatus.PENDING && !u.mobileVerified;
  const canReuseExistingSignup = (u: ExistingSignupUser) =>
    isPendingSignup(u) || isIncompleteSignup(u) || isRestorableDeletedAccount(u);

  if (existingEmail && !canReuseExistingSignup(existingEmail)) {
    throw new ConflictError('Email is already registered.');
  }
  if (
    existingMobile &&
    (!canReuseExistingSignup(existingMobile) ||
      (existingEmail && existingEmail.id !== existingMobile.id))
  ) {
    throw new ConflictError('Mobile number is already registered.');
  }
  const pendingUser = existingEmail ?? existingMobile;
  if (pendingUser && pendingUser.role !== role) {
    throw new ConflictError(
      existingEmail ? 'Email is already registered.' : 'Mobile number is already registered.'
    );
  }
  const restoringDeletedAccount = Boolean(
    pendingUser &&
      (isRestorableDeletedAccount(pendingUser) ||
        (isIncompleteSignup(pendingUser) && Boolean(pendingUser.accountDeletionRequest)))
  );
  // True only on the first re-signup of a deleted account. Previous OTPs were consumed at the
  // original verification, and the 60s resend wait would otherwise skip sending new codes.
  const freshDeletedAccountRestore = Boolean(
    pendingUser && isRestorableDeletedAccount(pendingUser)
  );

  const passwordHash = await bcrypt.hash(password, 10);

  const isTrader = role === UserRole.TRADER;

  const signupData = {
    fullName,
    email,
    mobileNumber,
    passwordHash,
    role,
    country: country?.trim() || null,
    mobileVerified: false,
    // Customers and traders both verify email (random code) + mobile OTP on the verify screen.
    emailVerified: false,
    status: UserStatus.PENDING,
    isAgeConfirmed: isAgeConfirmed === true,
    ageConfirmedAt: isAgeConfirmed === true ? new Date() : null,
  };

  const user = pendingUser
    ? await prisma.user.update({
        where: { id: pendingUser.id },
        data: { ...signupData, ...(profilePhotoUrl !== undefined ? { profilePhotoUrl } : {}) },
      })
    : await prisma.user.create({ data: { ...signupData, profilePhotoUrl: profilePhotoUrl ?? null } });

  if (restoringDeletedAccount) {
    await prisma.$transaction(async (tx) => {
      if (user.role === UserRole.TRADER) {
        await tx.trader.updateMany({
          where: { userId: user.id },
          data: { deletedAt: null, status: 'active' },
        });
      }
      await tx.accountDeletionRequest.updateMany({
        where: {
          userId: user.id,
          status: {
            in: [
              DeletionRequestStatus.PENDING,
              DeletionRequestStatus.UNDER_REVIEW,
              DeletionRequestStatus.APPROVED,
            ],
          },
        },
        data: {
          status: DeletionRequestStatus.REJECTED,
          adminNote: 'Account restored automatically on re-registration.',
          processedAt: new Date(),
        },
      });
    });
  }

  let savedProfilePhotoUrl = user.profilePhotoUrl;

  if (options?.profilePhotoFile) {
    const { storeUpload } = await import('../uploads/uploads.service');
    const uploaded = await storeUpload({
      file: options.profilePhotoFile,
      purpose: 'profile_photo',
      actor: { kind: 'user', id: user.id, role: user.role },
      reqHost: options.reqHost,
    });
    savedProfilePhotoUrl = uploaded.url;
    await prisma.user.update({
      where: { id: user.id },
      data: { profilePhotoUrl: uploaded.url },
    });
  }

  // Re-register inside the resend cooldown keeps the code already sent (still valid) instead of 429.
  // A deleted-account restore must send new codes even inside that window.
  if (pendingUser) {
    if (freshDeletedAccountRestore) {
      clearOtpResendCooldown(mobileNumber, 'mobile_verification');
      clearOtpResendCooldown(email, 'email_verification');
    }
    await trySendOtp(mobileNumber, 'mobile_verification');
    const emailResult = await trySendOtp(email, 'email_verification');
    if (emailResult.sent) await sendEmailOtpMail(email, emailResult.code, user.role);
  } else {
    await generateOtp(mobileNumber, 'mobile_verification');
    const emailCode = await generateOtp(email, 'email_verification');
    await sendEmailOtpMail(email, emailCode, user.role);
  }

  // Register Interest email (customer vs trader) — non-blocking, first signup only
  if (!pendingUser) {
    void import('../../services/email.service').then(({ sendRegisterInterestEmailSafe }) =>
      sendRegisterInterestEmailSafe(role, {
        fullName: user.fullName,
        email: user.email,
      })
    );
  }

  return {
    message: restoringDeletedAccount
      ? 'Welcome back. Your previous account has been restored. Verification codes have been sent to your mobile number and email.'
      : 'Registration successful. Verification codes have been sent to your mobile number and email.',
    data: {
      userId: user.id,
      mobileNumber: user.mobileNumber,
      email: user.email,
      role: user.role,
      country: user.country,
      mobileVerified: false,
      emailVerified: user.emailVerified,
      requiresOtpVerification: true,
      requiresEmailVerification: true,
      accountRestored: restoringDeletedAccount,
      nextStep: isTrader ? APP_NEXT_STEP.VERIFY_OTP : APP_NEXT_STEP.VERIFY_PHONE,
      profilePhotoUrl: savedProfilePhotoUrl,
      ...getOtpMeta(),
    },
  };
};

export const verifyUserOtp = async (input: VerifyOtpInput) => {
  const { mobileNumber, email } = input;
  const mobileCode = (input.mobileCode || input.code || '').trim();
  const emailCode = (input.emailCode || '').trim();

  const user = await findUserByMobileOrThrow(mobileNumber);
  assertAccountCanAuthenticate(user);

  const isTrader = user.role === UserRole.TRADER;
  const needsMobile = !user.mobileVerified;
  const needsEmail = !user.emailVerified;

  if (!needsMobile && !needsEmail) {
    throw new BadRequestError('Account is already verified.');
  }

  if (needsMobile && !mobileCode) {
    throw new BadRequestError('Mobile verification code is required.');
  }

  let emailToVerify: string | null = null;
  if (needsEmail) {
    emailToVerify = (email || user.email).toLowerCase();
    if (email && email.toLowerCase() !== user.email.toLowerCase()) {
      throw new BadRequestError('Email does not match the registered account.');
    }
    if (!emailCode) {
      throw new BadRequestError('Email verification code is required.');
    }
  }

  // Match all required channels first so one wrong code does not burn the other OTP.
  if (needsMobile && !matchOtp(mobileNumber, mobileCode, 'mobile_verification')) {
    throw new BadRequestError('Invalid or expired mobile verification code.');
  }
  if (needsEmail && emailToVerify && !matchOtp(emailToVerify, emailCode, 'email_verification')) {
    throw new BadRequestError('Invalid or expired email verification code.');
  }

  if (needsMobile) consumeOtp(mobileNumber, 'mobile_verification');
  if (needsEmail && emailToVerify) consumeOtp(emailToVerify, 'email_verification');

  const verifiedUser = await prisma.$transaction(async (tx) => {
    const updated = await tx.user.update({
      where: { id: user.id },
      data: {
        mobileVerified: true,
        emailVerified: true,
        status: UserStatus.ACTIVE,
      },
      select: PUBLIC_USER_SELECT,
    });

    await ensureTraderProfile(tx, user);
    return updated;
  });

  if (isTrader) {
    void import('../../services/trader-onboarding-notify.service').then(
      ({ notifyAdminTraderOtpVerified }) =>
        notifyAdminTraderOtpVerified({
          traderUserId: verifiedUser.id,
          fullName: verifiedUser.fullName,
          email: verifiedUser.email,
          mobileNumber: verifiedUser.mobileNumber,
        })
    );
  }

  const session = await buildSessionPayload({
    ...verifiedUser,
    mobileVerified: true,
    emailVerified: true,
  });

  return {
    message: needsMobile && needsEmail
      ? 'Email and mobile verified successfully. Your account is now active.'
      : needsEmail
        ? 'Email verified successfully. Your account is now active.'
        : 'Mobile number verified successfully. Your account is now active.',
    data: session,
  };
};

export const resendUserOtp = async (input: ResendOtpInput) => {
  const channel = input.channel || 'both';
  let user: User | null = null;

  if (input.mobileNumber) {
    user = await findUserByMobileOrThrow(input.mobileNumber);
  } else if (input.email) {
    user = await prisma.user.findUnique({ where: { email: input.email } });
    if (!user) {
      throw new NotFoundError('User with this email does not exist.');
    }
  }

  if (!user) {
    throw new BadRequestError('Provide mobileNumber or email.');
  }

  assertAccountCanAuthenticate(user);

  const isTrader = user.role === UserRole.TRADER;
  const sendMobile =
    (channel === 'mobile' || channel === 'both') &&
    Boolean(input.mobileNumber || user.mobileNumber) &&
    !user.mobileVerified;
  const sendEmail =
    (channel === 'email' || channel === 'both') &&
    Boolean(input.email || user.email) &&
    !user.emailVerified;

  if (!sendMobile && !sendEmail) {
    throw new BadRequestError('Nothing to resend — channels already verified or not applicable.');
  }

  let mobileOtpSent = false;
  let emailOtpSent = false;

  if (sendMobile) {
    await generateOtp(user.mobileNumber, 'mobile_verification');
    mobileOtpSent = true;
  }
  if (sendEmail) {
    const code = await generateOtp(user.email, 'email_verification');
    await sendEmailOtpMail(user.email, code, user.role);
    emailOtpSent = true;
  }

  return {
    message: 'Verification code(s) sent.',
    data: {
      mobileNumber: user.mobileNumber,
      email: user.email,
      role: user.role,
      requiresOtpVerification: true,
      requiresEmailVerification: !user.emailVerified,
      nextStep: isTrader ? APP_NEXT_STEP.VERIFY_OTP : APP_NEXT_STEP.VERIFY_PHONE,
      otpSent: true,
      mobileOtpSent,
      emailOtpSent,
      ...getOtpMeta(),
    },
  };
};

export const loginUser = async (input: LoginInput) => {
  const { email, password } = input;

  const user = await prisma.user.findUnique({ where: { email } });
  if (!user) {
    throw new UnauthorizedError('Invalid email or password.');
  }

  const isMatch = await bcrypt.compare(password, user.passwordHash);
  if (!isMatch) {
    throw new UnauthorizedError('Invalid email or password.');
  }

  assertAccountCanAuthenticate(user);

  if (input.role && user.role !== input.role) {
    throw new ForbiddenError(
      user.role === UserRole.TRADER
        ? 'This email is registered as a Trader account. Please log in with the BRISK Trader app.'
        : 'This email is registered as a Customer account. Please log in with the BRISK Customer app.',
      { code: 'WRONG_APP_ROLE', data: { accountRole: user.role } }
    );
  }

  // Valid credentials, but mobile and/or email OTP still pending → soft success for mobile apps.
  if (!user.mobileVerified || !user.emailVerified) {
    const otpPayload = await buildOtpRequiredPayload(user);
    return {
      message: otpPayload.message,
      data: otpPayload,
    };
  }

  return {
    message: 'Logged in successfully.',
    data: await buildSessionPayload(user),
  };
};

export const refreshUserSession = async (token: string) => {
  try {
    const decoded = jwt.verify(token, env.JWT_SECRET) as { id: string; type?: string; tv?: number };

    if (decoded.type && decoded.type !== 'user_refresh') {
      throw new UnauthorizedError('Invalid or expired refresh token.');
    }

    const user = await prisma.user.findUnique({
      where: { id: decoded.id },
      select: {
        id: true,
        email: true,
        role: true,
        status: true,
        mobileVerified: true,
        emailVerified: true,
        tokenVersion: true,
      },
    });

    if (!user) {
      throw new UnauthorizedError('User session no longer exists.');
    }

    if (!isTokenVersionValid(decoded.tv, user.tokenVersion)) {
      throw new UnauthorizedError('Session expired. Please log in again.', {
        code: 'SESSION_INVALIDATED',
      });
    }

    assertAccountCanAuthenticate(user);

    if (!user.mobileVerified || (user.role === UserRole.TRADER && !user.emailVerified)) {
      throw new UnauthorizedError('OTP verification required. Please verify and log in again.', {
        code: 'OTP_NOT_VERIFIED',
      });
    }

    // Rotate the refresh token too, so an active user's session slides forward instead of
    // hard-expiring 7 days after login.
    const { accessToken, refreshToken } = createAuthTokens(user);
    return { accessToken, refreshToken, ...buildTokenExpiry(accessToken, refreshToken) };
  } catch (error) {
    if (error instanceof UnauthorizedError || error instanceof ForbiddenError) {
      throw error;
    }
    throw new UnauthorizedError('Invalid or expired refresh token.');
  }
};

export const getAuthenticatedUser = async (userId: string) => {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      ...PUBLIC_USER_SELECT,
      emailVerified: true,
      profilePhotoUrl: true,
      status: true,
      preferredLanguage: true,
      preferredTimeSlot: true,
      preferredCurrency: true,
      emailNotifications: true,
      smsAlerts: true,
      promoNotifications: true,
      createdAt: true,
    },
  });

  if (!user) {
    throw new NotFoundError('User not found.');
  }

  const traderType = await resolveTraderType(user.id, user.role);
  return { ...user, traderType };
};

/** Session bootstrap for portal/app — includes navigation gates after refresh. */
export const getAuthenticatedSession = async (userId: string) => {
  const user = await getAuthenticatedUser(userId);
  const { nextStep, traderAccountActive, onboarding } = await resolveSessionExtras(user);
  return { user, nextStep, traderAccountActive, onboarding };
};

export const logoutUser = async (userId?: string) => {
  if (userId) {
    notifySessionTerminated(userId, 'USER_LOGGED_OUT');
    await Promise.all([
      prisma.user.update({
        where: { id: userId },
        data: { tokenVersion: { increment: 1 } },
      }),
      removeAllUserDeviceTokens(userId),
    ]);
  }
  return {
    message: 'Logged out successfully.',
  };
};

const RESET_TOKEN_EXPIRES_IN = '15m';

const createPasswordResetToken = (user: { id: string; mobileNumber: string }) =>
  jwt.sign(
    {
      id: user.id,
      mobileNumber: user.mobileNumber,
      type: 'password_reset',
    },
    env.JWT_SECRET,
    { expiresIn: RESET_TOKEN_EXPIRES_IN }
  );

/**
 * Screen 1 - Forgot Password.
 * Body: { email } OR { mobileNumber }.
 * Traders: same OTP stored for email + mobile; emailed + logged for SMS mock.
 * Customers: OTP on mobile (SMS mock); email channel optional when email provided.
 */
export const forgotPassword = async (input: ForgotPasswordInput) => {
  const user = await findUserForPasswordReset(input);
  if (!user) throw passwordResetAccountNotFound(input);

  assertAccountCanAuthenticate(user);

  const isTrader = user.role === UserRole.TRADER;
  const identifiers =
    isTrader || input.email
      ? [user.email, user.mobileNumber]
      : [user.mobileNumber];

  let code: string;
  try {
    code = await generateSharedOtp(identifiers, 'password_reset');
  } catch (error) {
    if (error instanceof TooManyRequestsError) {
      return {
        message: FORGOT_PASSWORD_COOLDOWN_MESSAGE,
        data: {
          requiresPasswordReset: true as const,
          userId: user.id,
          email: user.email,
          mobileNumber: user.mobileNumber,
          role: user.role,
          otpSent: false as const,
          otpSentToEmail: false as const,
          otpSentToMobile: false as const,
          retryAfterSeconds: getResendCooldownSeconds(),
          ...getOtpMeta(),
        },
      };
    }
    throw error;
  }

  let otpSentToEmail = false;
  if (isTrader || Boolean(input.email)) {
    await sendPasswordResetOtpMail(user.email, code, user.role);
    otpSentToEmail = true;
  }

  // Mobile: SMS provider not wired - OTP is stored; mock code 123456 also accepted for testing.
  const otpSentToMobile = true;

  return {
    message: otpSentToEmail
      ? 'Verification code sent to your registered email and mobile. Enter the code with your new password.'
      : 'Verification code sent to your registered mobile number. Enter the code with your new password.',
    data: {
      requiresPasswordReset: true as const,
      userId: user.id,
      email: user.email,
      mobileNumber: user.mobileNumber,
      role: user.role,
      otpSent: true as const,
      otpSentToEmail,
      otpSentToMobile,
      ...getOtpMeta(),
    },
  };
};

/**
 * Optional step: verify OTP only (returns resetToken).
 * Prefer POST /auth/reset-password with code + newPassword + confirmPassword.
 */
export const verifyPasswordResetOtp = async (input: VerifyResetOtpInput) => {
  const { code } = input;
  const user = await findUserForPasswordReset(input);
  if (!user) throw passwordResetAccountNotFound(input);

  assertAccountCanAuthenticate(user);

  const matched =
    matchOtp(user.email, code, 'password_reset') ||
    matchOtp(user.mobileNumber, code, 'password_reset');

  if (!matched) {
    throw new BadRequestError('Invalid or expired verification code.');
  }

  consumePasswordResetOtps(user.email, user.mobileNumber);
  const resetToken = createPasswordResetToken(user);

  return {
    message: 'Verification code confirmed. You can now set a new password.',
    data: {
      resetToken,
      resetTokenExpiresInMinutes: 15,
      userId: user.id,
      email: user.email,
      mobileNumber: user.mobileNumber,
      role: user.role,
      mobileVerified: user.mobileVerified,
    },
  };
};

const applyNewPassword = async (userId: string, newPassword: string) => {
  const fullUser = await prisma.user.findUnique({
    where: { id: userId },
    select: { id: true, status: true, mobileVerified: true },
  });

  if (!fullUser) {
    throw new NotFoundError('User not found.');
  }

  assertAccountCanAuthenticate(fullUser);

  const passwordHash = await bcrypt.hash(newPassword, 10);

  const updatedUser = await prisma.user.update({
    where: { id: userId },
    data: { passwordHash },
    select: PUBLIC_USER_SELECT,
  });

  if (fullUser.mobileVerified) {
    return {
      message: 'Password reset successfully. You are now logged in.',
      data: await buildSessionPayload(updatedUser),
    };
  }

  return {
    message: 'Password reset successfully. Please verify your mobile number to activate your account.',
    data: {
      requiresOtpVerification: true as const,
      userId: updatedUser.id,
      email: updatedUser.email,
      mobileNumber: updatedUser.mobileNumber,
      role: updatedUser.role,
      mobileVerified: false as const,
      ...getOtpMeta(),
    },
  };
};

/**
 * Screen 2 - OTP + newPassword + confirmPassword.
 * Also accepts resetToken + newPassword + confirmPassword (after verify-reset-otp).
 */
export const resetPassword = async (input: ResetPasswordInput) => {
  const { resetToken, email, mobileNumber, code, newPassword } = input;

  if (resetToken) {
    try {
      const decoded = jwt.verify(resetToken, env.JWT_SECRET) as {
        id: string;
        mobileNumber?: string;
        type?: string;
      };

      if (decoded.type !== 'password_reset') {
        throw new UnauthorizedError('Invalid or expired reset token.');
      }

      return applyNewPassword(decoded.id, newPassword);
    } catch (error) {
      if (error instanceof UnauthorizedError || error instanceof ForbiddenError) {
        throw error;
      }
      throw new UnauthorizedError('Invalid or expired reset token.');
    }
  }

  if (!code) {
    throw new BadRequestError('Provide code, or resetToken.');
  }

  const user = await findUserForPasswordReset({ email, mobileNumber });
  if (!user) throw passwordResetAccountNotFound({ email, mobileNumber });

  assertAccountCanAuthenticate(user);

  const matched =
    matchOtp(user.email, code, 'password_reset') ||
    matchOtp(user.mobileNumber, code, 'password_reset');

  if (!matched) {
    throw new BadRequestError('Invalid or expired verification code.');
  }

  consumePasswordResetOtps(user.email, user.mobileNumber);
  return applyNewPassword(user.id, newPassword);
};

export const verifyTraderEmail = async (input: VerifyEmailInput) => {
  const { email, code } = input;

  const user = await prisma.user.findUnique({ where: { email } });
  if (!user) {
    throw new NotFoundError('User with this email does not exist.');
  }

  if (user.role !== UserRole.TRADER) {
    throw new BadRequestError('Email verification is only required for trader accounts.');
  }

  if (user.emailVerified) {
    throw new BadRequestError('Email address is already verified.');
  }

  assertAccountCanAuthenticate(user);

  const isValid = await verifyOtp(email, code, 'email_verification');
  if (!isValid) {
    throw new BadRequestError('Invalid or expired verification code.');
  }

  // Prefer POST /auth/verify-otp (mobile + email together). This endpoint remains for
  // backward compatibility — if mobile is already verified, fully activate like verify-otp.
  if (user.mobileVerified) {
    const verifiedUser = await prisma.$transaction(async (tx) => {
      const updated = await tx.user.update({
        where: { id: user.id },
        data: {
          emailVerified: true,
          status: UserStatus.ACTIVE,
        },
        select: PUBLIC_USER_SELECT,
      });
      await ensureTraderProfile(tx, user);
      return updated;
    });

    void import('../../services/trader-onboarding-notify.service').then(
      ({ notifyAdminTraderOtpVerified }) =>
        notifyAdminTraderOtpVerified({
          traderUserId: verifiedUser.id,
          fullName: verifiedUser.fullName,
          email: verifiedUser.email,
          mobileNumber: verifiedUser.mobileNumber,
        })
    );

    return {
      message: 'Email and mobile verified successfully. Your account is now active.',
      data: await buildSessionPayload({
        ...verifiedUser,
        emailVerified: true,
        mobileVerified: true,
      }),
    };
  }

  await prisma.user.update({
    where: { id: user.id },
    data: { emailVerified: true },
  });

  return {
    message: 'Email address verified. Please verify your mobile number to activate your account.',
    data: {
      email: user.email,
      mobileNumber: user.mobileNumber,
      emailVerified: true,
      mobileVerified: false,
      requiresEmailVerification: false,
      requiresOtpVerification: true,
      nextStep: APP_NEXT_STEP.VERIFY_OTP,
      ...getOtpMeta(),
    },
  };
};

export const resendTraderEmailOtp = async (input: ResendEmailOtpInput) => {
  const { email } = input;

  const user = await prisma.user.findUnique({ where: { email } });
  if (!user) {
    throw new NotFoundError('User with this email does not exist.');
  }

  if (user.role !== UserRole.TRADER) {
    throw new BadRequestError('Email verification is only required for trader accounts.');
  }

  if (user.emailVerified) {
    throw new BadRequestError('Email address is already verified.');
  }

  assertAccountCanAuthenticate(user);

  const code = await generateOtp(email, 'email_verification');
  await sendEmailOtpMail(email, code, UserRole.TRADER);

  return {
    message: 'A new verification code has been sent to your email address.',
    data: {
      email: user.email,
      emailVerified: false,
      requiresEmailVerification: true,
      otpSent: true,
      ...getOtpMeta(),
    },
  };
};
