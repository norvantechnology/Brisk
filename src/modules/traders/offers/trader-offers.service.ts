import { OfferStatus, OfferType } from '@prisma/client';
import { prisma } from '../../../config/database';
import { ForbiddenError, NotFoundError } from '../../../utils/errors';
import { offerInclude, serializeOffer } from '../../offers/offers.serializers';
import { buildOfferWhere, normalizeOfferListFilters } from '../../offers/offers.query';
import {
  createOfferRecord,
  loadOffer,
  syncPromoCodesForOfferStatus,
  updateOfferRecord,
  type OfferWriteInput,
} from '../../offers/offers.mutations';
import { findOfferPage } from '../../admin/admin-offers/admin-offers.service';
import { attachOfferRevenue } from '../../offers/offer-revenue';
import { groupTraderOfferClaims } from './trader-offers.claims';

const attachClaims = async <T extends { id: string }>(offers: T[]) => {
  const offerIds = offers.map((offer) => offer.id);
  const claims = offerIds.length
    ? await prisma.offerClaim.findMany({
        where: { offerId: { in: offerIds } },
        orderBy: { claimedAt: 'desc' },
        select: {
          id: true,
          offerId: true,
          claimedAt: true,
          status: true,
          user: { select: { id: true, fullName: true, email: true, profilePhotoUrl: true } },
        },
      })
    : [];
  const claimsByOfferId = groupTraderOfferClaims(offerIds, claims);
  return offers.map((offer) => ({
    ...offer,
    claims: claimsByOfferId.get(offer.id) ?? [],
  }));
};

const requireTrader = async (userId: string) => {
  const trader = await prisma.trader.findUnique({
    where: { userId },
    select: { id: true, status: true, verificationStatus: true, onboardingStatus: true },
  });
  if (!trader) {
    throw new NotFoundError('Trader profile not found.');
  }
  return trader;
};

export const listMyOffers = async (userId: string, query: Record<string, unknown>) => {
  const trader = await requireTrader(userId);
  const page = Math.max(1, Number(query.page) || 1);
  const limit = Math.max(1, Math.min(100, Number(query.limit) || 10));
  const skip = (page - 1) * limit;
  const where = {
    AND: [
      { traderId: trader.id, offerType: OfferType.TRADER },
      buildOfferWhere(normalizeOfferListFilters(query)),
    ],
  };

  const [total, offers] = await Promise.all([
    prisma.offer.count({ where }),
    findOfferPage(
      where,
      typeof query.sortBy === 'string' ? query.sortBy : undefined,
      typeof query.sortOrder === 'string' ? query.sortOrder : undefined,
      skip,
      limit
    ),
  ]);

  return {
    meta: { total, page, limit, totalPages: Math.ceil(total / limit) },
    offers: await attachClaims(await attachOfferRevenue(offers.map(serializeOffer))),
  };
};

export const getMyOffer = async (userId: string, id: string) => {
  const trader = await requireTrader(userId);
  const offer = await prisma.offer.findFirst({
    where: { id, traderId: trader.id },
    include: offerInclude,
  });
  if (!offer) {
    throw new NotFoundError('Offer not found.');
  }
  const [serialized] = await attachClaims(await attachOfferRevenue([serializeOffer(offer)]));
  return serialized;
};

export const createMyOffer = async (userId: string, body: OfferWriteInput) => {
  const trader = await requireTrader(userId);
  return createOfferRecord({
    offerType: OfferType.TRADER,
    traderId: trader.id,
    creatorUserId: userId,
    body,
  });
};

export const updateMyOffer = async (userId: string, id: string, body: Partial<OfferWriteInput>) => {
  const trader = await requireTrader(userId);
  const existing = await prisma.offer.findFirst({ where: { id, traderId: trader.id } });
  if (!existing) {
    throw new NotFoundError('Offer not found.');
  }
  if (existing.offerType !== OfferType.TRADER) {
    throw new ForbiddenError('Platform offers can only be edited by admin.');
  }
  return updateOfferRecord(id, { ...body, traderId: trader.id });
};

export const updateMyOfferStatus = async (userId: string, id: string, status: OfferStatus) => {
  const trader = await requireTrader(userId);
  const existing = await prisma.offer.findFirst({ where: { id, traderId: trader.id } });
  if (!existing) {
    throw new NotFoundError('Offer not found.');
  }
  await prisma.offer.update({ where: { id }, data: { status } });
  await syncPromoCodesForOfferStatus(id, status);
  return loadOffer(id);
};

/** Permanently delete a trader-owned offer. Claims cascade; jobs/promos are unlinked. */
export const deleteMyOffer = async (userId: string, id: string) => {
  const trader = await requireTrader(userId);
  const existing = await prisma.offer.findFirst({
    where: { id, traderId: trader.id, offerType: OfferType.TRADER },
    select: { id: true, offerCode: true },
  });
  if (!existing) {
    throw new NotFoundError('Offer not found.');
  }

  await prisma.$transaction([
    prisma.job.updateMany({ where: { offerId: id }, data: { offerId: null } }),
    prisma.promoCode.updateMany({ where: { offerId: id }, data: { offerId: null, active: false } }),
    prisma.offer.delete({ where: { id } }),
  ]);

  return { id: existing.id, offerCode: existing.offerCode, deleted: true };
};
