import { DeletionRequestStatus, UserStatus } from '@prisma/client';
import { prisma } from '../../config/database';
import { ConflictError } from '../../utils/errors';
import { notifySessionTerminated } from '../../sockets/realtime';
import { removeAllUserDeviceTokens } from '../../services/push.service';
import type { DeactivateAccountInput } from './users.validation';

const TERMINAL_DELETION_STATUSES: DeletionRequestStatus[] = [
  DeletionRequestStatus.REJECTED,
  DeletionRequestStatus.COMPLETED,
];

export const createAccountDeletionRequest = async (
  userId: string,
  input: DeactivateAccountInput
) => {
  const existingRequest = await prisma.accountDeletionRequest.findUnique({
    where: { userId },
  });

  if (existingRequest && !TERMINAL_DELETION_STATUSES.includes(existingRequest.status)) {
    throw new ConflictError('An account deletion request is already in progress.');
  }

  const activeSubscriptions = await prisma.subscription.count({
    where: {
      status: 'active',
      property: { userId },
    },
  });

  const requestRef = `DEL-${Date.now().toString().slice(-8)}`;

  const deletionRequest = await prisma.$transaction(async (tx) => {
    const request = await tx.accountDeletionRequest.upsert({
      where: { userId },
      create: {
        userId,
        requestRef,
        reason: input.reason,
        additionalComments: input.additionalComments,
        status: DeletionRequestStatus.PENDING,
      },
      update: {
        requestRef,
        reason: input.reason,
        additionalComments: input.additionalComments,
        status: DeletionRequestStatus.PENDING,
        reviewedById: null,
        reviewedByLabel: null,
        processedAt: null,
        requestedAt: new Date(),
      },
    });

    // Deactivate right away so the same email/mobile can restore this account on re-signup.
    // Only ACTIVE users are changed, so admin-BLOCKED / SUSPENDED accounts are never unblocked here.
    await tx.user.updateMany({
      where: { id: userId, status: UserStatus.ACTIVE },
      data: { status: UserStatus.INACTIVE },
    });

    // Invalidate all existing JWT access tokens immediately.
    await tx.user.update({
      where: { id: userId },
      data: { tokenVersion: { increment: 1 } },
    });

    return request;
  });

  // Force-disconnect active sockets and clear push tokens so the user is logged out everywhere.
  notifySessionTerminated(userId, 'ACCOUNT_DEACTIVATED');
  await removeAllUserDeviceTokens(userId);

  return {
    requestId: deletionRequest.id,
    requestRef: deletionRequest.requestRef,
    status: deletionRequest.status,
    hasActiveSubscriptions: activeSubscriptions > 0,
    activeSubscriptionsCount: activeSubscriptions,
    message:
      'Your account deactivation request has been received. Our team will process it within 24–48 hours in accordance with GDPR compliance protocols.',
    processingWindowHours: '24–48',
  };
};
