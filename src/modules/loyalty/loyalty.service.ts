import { prisma } from '../../config/database';
import { BadRequestError, ConflictError, NotFoundError } from '../../utils/errors';

const REDEEM_VALID_DAYS = 30;
const REDEEM_VALIDITY_LABEL = `${REDEEM_VALID_DAYS} days`;

const generateRedeemCode = () => {
  const suffix = Math.random().toString(36).slice(2, 8).toUpperCase();
  return `BRC-${Date.now().toString(36).toUpperCase()}-${suffix}`;
};

export const getOrCreateAccount = async (userId: string) => {
  const existing = await prisma.loyaltyAccount.findUnique({
    where: { userId },
  });

  if (existing) {
    return existing;
  }

  return prisma.loyaltyAccount.create({
    data: { userId, pointsBalance: 0 },
  });
};

export const addTestPoints = async (userId: string, points: number = 500) => {
  const account = await getOrCreateAccount(userId);
  return prisma.loyaltyAccount.update({
    where: { id: account.id },
    data: { pointsBalance: { increment: points } },
  });
};

export const getAccount = async (userId: string) => {
  const account = await getOrCreateAccount(userId);
  return {
    pointsBalance: account.pointsBalance,
    accountId: account.id,
  };
};

export const listLoyaltyOffers = async (userId: string) => {
  const account = await getOrCreateAccount(userId);

  const [offers, redemptions] = await Promise.all([
    prisma.loyaltyOffer.findMany({
      where: { status: 'active' },
      orderBy: { pointsRequired: 'asc' },
    }),
    prisma.loyaltyRedemption.findMany({
      where: {
        loyaltyAccountId: account.id,
        status: { in: ['claimed', 'used'] },
      },
      orderBy: { createdAt: 'desc' },
    }),
  ]);

  const redemptionByOfferId = new Map(
    redemptions.map((row) => [row.loyaltyOfferId, row])
  );

  return {
    pointsBalance: account.pointsBalance,
    offers: offers.map((offer) => {
      const redemption = redemptionByOfferId.get(offer.id);
      const claimed = Boolean(redemption);
      const canRedeem = !claimed && account.pointsBalance >= offer.pointsRequired;
      let status: 'available' | 'claimed' | 'insufficient_points' = 'available';
      if (claimed) {
        status = 'claimed';
      } else if (account.pointsBalance < offer.pointsRequired) {
        status = 'insufficient_points';
      }

      return {
        id: offer.id,
        title: offer.title,
        description: offer.description,
        pointsRequired: offer.pointsRequired,
        imageUrl: offer.imageUrl,
        claimed,
        canRedeem,
        status,
        redeemCode: redemption?.redeemCode ?? null,
        validForDays: claimed ? REDEEM_VALID_DAYS : null,
        validityLabel: claimed ? REDEEM_VALIDITY_LABEL : null,
        redemptionStatus: redemption?.status ?? null,
      };
    }),
  };
};

export const redeemLoyaltyOffer = async (userId: string, offerId: string) => {
  const account = await getOrCreateAccount(userId);

  const offer = await prisma.loyaltyOffer.findUnique({ where: { id: offerId } });
  if (!offer) {
    throw new NotFoundError('Loyalty offer not found.');
  }
  if (offer.status !== 'active') {
    throw new BadRequestError('This loyalty offer is not currently available.');
  }

  const existing = await prisma.loyaltyRedemption.findFirst({
    where: {
      loyaltyAccountId: account.id,
      loyaltyOfferId: offerId,
      status: { in: ['claimed', 'used'] },
    },
  });
  if (existing) {
    throw new ConflictError('You have already redeemed this loyalty offer.');
  }

  if (account.pointsBalance < offer.pointsRequired) {
    throw new BadRequestError('Insufficient BRP points for this redemption.', {
      code: 'INSUFFICIENT_BRP',
      data: {
        pointsBalance: account.pointsBalance,
        pointsRequired: offer.pointsRequired,
        offerId: offer.id,
      },
    });
  }

  const validUntil = new Date();
  validUntil.setDate(validUntil.getDate() + REDEEM_VALID_DAYS);
  const redeemCode = generateRedeemCode();

  const result = await prisma.$transaction(async (tx) => {
    const updatedAccount = await tx.loyaltyAccount.update({
      where: { id: account.id },
      data: { pointsBalance: { decrement: offer.pointsRequired } },
    });

    await tx.loyaltyTransaction.create({
      data: {
        loyaltyAccountId: account.id,
        pointsChange: -offer.pointsRequired,
        reason: `Redeemed loyalty offer: ${offer.title}`,
      },
    });

    const redemption = await tx.loyaltyRedemption.create({
      data: {
        loyaltyAccountId: account.id,
        loyaltyOfferId: offer.id,
        redeemCode,
        pointsSpent: offer.pointsRequired,
        validUntil,
        status: 'claimed',
      },
    });

    return { updatedAccount, redemption };
  });

  return {
    redeemCode: result.redemption.redeemCode,
    validForDays: REDEEM_VALID_DAYS,
    validityLabel: REDEEM_VALIDITY_LABEL,
    pointsRedeemed: offer.pointsRequired,
    pointsBalance: result.updatedAccount.pointsBalance,
    offer: {
      id: offer.id,
      title: offer.title,
      description: offer.description,
      pointsRequired: offer.pointsRequired,
      imageUrl: offer.imageUrl,
    },
  };
};

export const listRedemptions = async (userId: string) => {
  const account = await getOrCreateAccount(userId);

  const redemptions = await prisma.loyaltyRedemption.findMany({
    where: { loyaltyAccountId: account.id },
    orderBy: { createdAt: 'desc' },
    include: { loyaltyOffer: true },
  });

  return {
    pointsBalance: account.pointsBalance,
    redemptions: redemptions.map((row) => ({
      id: row.id,
      redeemCode: row.redeemCode,
      pointsSpent: row.pointsSpent,
      validForDays: REDEEM_VALID_DAYS,
      validityLabel: REDEEM_VALIDITY_LABEL,
      status: row.status,
      claimedAt: row.createdAt,
      offer: {
        id: row.loyaltyOffer.id,
        title: row.loyaltyOffer.title,
        description: row.loyaltyOffer.description,
        pointsRequired: row.loyaltyOffer.pointsRequired,
        imageUrl: row.loyaltyOffer.imageUrl,
      },
    })),
  };
};

const JOB_TAG_REGEX = /\[job:([0-9a-f-]{36})\]/i;
const REDEEMED_OFFER_REGEX = /^Redeemed loyalty offer:\s*(.+)$/i;
const COMPLETED_JOB_TITLE_REGEX = /for completed job "([^"]+)"/i;

export const mapLoyaltyTransactionToHistoryItem = (
  row: {
    id: string;
    pointsChange: number;
    reason: string;
    createdAt: Date;
  },
  jobById: Map<string, { id: string; jobRef: string | null; title: string }>
) => {
  const jobIdMatch = row.reason.match(JOB_TAG_REGEX);
  const jobId = jobIdMatch ? jobIdMatch[1] : null;
  const job = jobId ? jobById.get(jobId) : undefined;

  const redeemedMatch = row.reason.match(REDEEMED_OFFER_REGEX);
  const completedTitleMatch = row.reason.match(COMPLETED_JOB_TITLE_REGEX);
  const jobTitle =
    job?.title ??
    (redeemedMatch ? redeemedMatch[1].trim() : null) ??
    (completedTitleMatch ? completedTitleMatch[1].trim() : null);

  const cleanedDescription = row.reason.replace(JOB_TAG_REGEX, '').trim();

  return {
    id: row.id,
    jobId,
    jobRef: job?.jobRef ?? null,
    jobTitle,
    points: Math.abs(row.pointsChange),
    type: (row.pointsChange >= 0 ? 'EARNED' : 'USED') as 'EARNED' | 'USED',
    description: cleanedDescription || null,
    createdAt: row.createdAt.toISOString(),
  };
};

export const getPointsHistory = async (userId: string, page: number = 1, limit: number = 10) => {
  const account = await getOrCreateAccount(userId);
  const where = { loyaltyAccountId: account.id };

  const [total, rows] = await Promise.all([
    prisma.loyaltyTransaction.count({ where }),
    prisma.loyaltyTransaction.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      skip: (page - 1) * limit,
      take: limit,
    }),
  ]);

  const jobIds = Array.from(
    new Set(
      rows
        .map((r) => r.reason.match(JOB_TAG_REGEX)?.[1])
        .filter((id): id is string => Boolean(id))
    )
  );

  const jobs = jobIds.length
    ? await prisma.job.findMany({
        where: { id: { in: jobIds } },
        select: { id: true, jobRef: true, title: true },
      })
    : [];

  const jobById = new Map(jobs.map((j) => [j.id, j]));

  return {
    items: rows.map((row) => mapLoyaltyTransactionToHistoryItem(row, jobById)),
    meta: {
      total,
      page,
      limit,
      totalPages: total === 0 ? 0 : Math.ceil(total / limit),
    },
  };
};
