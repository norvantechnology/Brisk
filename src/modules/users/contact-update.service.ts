import { randomInt } from 'crypto';
import { prisma } from '../../config/database';
import {
  BadRequestError,
  ConflictError,
  NotFoundError,
  TooManyRequestsError,
} from '../../utils/errors';
import { logger } from '../../utils/logger';
import { escapeHtml, sendBrandedMail } from '../../services/email.service';
import { getUserProfile } from './users.service';
import type {
  RequestContactUpdateOtpInput,
  VerifyContactUpdateOtpInput,
} from './users.validation';

interface PendingContactUpdate {
  newValue: string;
  otp: string;
  expiresAt: number;
  lastSentAt: number;
  attempts: number;
}

const OTP_EXPIRY_SECONDS = 10 * 60;
const RESEND_COOLDOWN_SECONDS = 60;
const MAX_OTP_ATTEMPTS = 5;

const pendingUpdates = new Map<string, PendingContactUpdate>();

const storeKey = (userId: string, type: 'email' | 'mobile') => `${userId}:${type}`;

const maskContact = (type: 'email' | 'mobile', value: string): string => {
  if (type === 'email') {
    const [local, domain] = value.split('@');
    if (!domain) return value;
    const prefix = local.slice(0, Math.min(2, local.length));
    return `${prefix}***@${domain}`;
  }
  if (value.length <= 6) return '***';
  return `${value.slice(0, 4)}****${value.slice(-3)}`;
};

/** Mobile OTP is still a mock code (123456). Keep mobile updates disabled until a real SMS provider is wired. */
const MOBILE_UPDATE_DISABLED_MESSAGE =
  'Mobile number update is not available yet. Please try again later.';

export const requestContactUpdateOtp = async (
  userId: string,
  input: RequestContactUpdateOtpInput
) => {
  if (input.type === 'mobile') {
    throw new BadRequestError(MOBILE_UPDATE_DISABLED_MESSAGE);
  }

  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { id: true, email: true, mobileNumber: true, role: true },
  });

  if (!user) {
    throw new NotFoundError('User not found.');
  }

  const normalizedValue =
    input.type === 'email' ? input.newValue.trim().toLowerCase() : input.newValue.trim();

  if (input.type === 'email' && normalizedValue === user.email.toLowerCase()) {
    throw new BadRequestError('New email address must be different from your current email.');
  }

  const existing = await prisma.user.findUnique({
    where: { email: normalizedValue },
    select: { id: true },
  });

  if (existing && existing.id !== userId) {
    throw new ConflictError('Email address is already registered to another account.');
  }

  const key = storeKey(userId, input.type);
  const currentPending = pendingUpdates.get(key);
  if (currentPending) {
    const elapsedSeconds = Math.floor((Date.now() - currentPending.lastSentAt) / 1000);
    if (elapsedSeconds < RESEND_COOLDOWN_SECONDS) {
      const waitSeconds = RESEND_COOLDOWN_SECONDS - elapsedSeconds;
      throw new TooManyRequestsError(
        `Please wait ${waitSeconds} seconds before requesting a new verification code.`
      );
    }
  }

  const otp = String(randomInt(100000, 1000000));

  pendingUpdates.set(key, {
    newValue: normalizedValue,
    otp,
    expiresAt: Date.now() + OTP_EXPIRY_SECONDS * 1000,
    lastSentAt: Date.now(),
    attempts: 0,
  });

  if (input.type === 'email') {
    try {
      const safeCode = escapeHtml(otp);
      await sendBrandedMail({
        to: normalizedValue,
        subject: 'Your BRISK email update verification code',
        title: 'Verify your new email',
        audience: user.role === 'TRADER' ? 'trader' : 'customer',
        text: `Your BRISK verification code to update your email address is ${otp}. It expires in 10 minutes.`,
        paragraphs: [
          'Use this code to confirm your new email address on BRISK.',
          `Your verification code is: <strong style="font-size:22px;letter-spacing:3px;">${safeCode}</strong>`,
          'This code expires in 10 minutes. If you did not request this change, you can ignore this email.',
        ],
      });
    } catch (err) {
      logger.warn('[EMAIL] Failed to send contact-update email OTP', {
        to: normalizedValue,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  return {
    type: input.type,
    sentTo: maskContact(input.type, normalizedValue),
    expiresInSeconds: OTP_EXPIRY_SECONDS,
  };
};

export const verifyContactUpdateOtp = async (
  userId: string,
  input: VerifyContactUpdateOtpInput
) => {
  if (input.type === 'mobile') {
    throw new BadRequestError(MOBILE_UPDATE_DISABLED_MESSAGE);
  }

  const key = storeKey(userId, input.type);
  const pending = pendingUpdates.get(key);

  if (!pending) {
    throw new BadRequestError('No pending verification request found. Please request a new OTP.');
  }

  if (Date.now() > pending.expiresAt) {
    pendingUpdates.delete(key);
    throw new BadRequestError('Verification code has expired. Please request a new OTP.');
  }

  if (pending.attempts >= MAX_OTP_ATTEMPTS) {
    pendingUpdates.delete(key);
    throw new TooManyRequestsError(
      'Too many invalid attempts. Please request a new verification code.'
    );
  }

  if (pending.otp !== input.otp.trim()) {
    pending.attempts += 1;
    if (pending.attempts >= MAX_OTP_ATTEMPTS) {
      pendingUpdates.delete(key);
      throw new TooManyRequestsError(
        'Too many invalid attempts. Please request a new verification code.'
      );
    }
    throw new BadRequestError('Invalid verification code.');
  }

  const existing =
    input.type === 'email'
      ? await prisma.user.findUnique({ where: { email: pending.newValue }, select: { id: true } })
      : await prisma.user.findUnique({
          where: { mobileNumber: pending.newValue },
          select: { id: true },
        });

  if (existing && existing.id !== userId) {
    pendingUpdates.delete(key);
    throw new ConflictError(
      input.type === 'email'
        ? 'Email address is already registered to another account.'
        : 'Mobile number is already registered to another account.'
    );
  }

  await prisma.user.update({
    where: { id: userId },
    data:
      input.type === 'email'
        ? { email: pending.newValue, emailVerified: true }
        : { mobileNumber: pending.newValue, mobileVerified: true },
  });

  pendingUpdates.delete(key);

  return getUserProfile(userId);
};
