import { OfferStatus, Prisma } from '@prisma/client';

export type LiveOfferWindow = {
  status: OfferStatus;
  validFrom: Date;
  validUntil: Date;
};

export type PromoEligibilityInput = {
  active: boolean;
  validFrom: Date;
  validUntil: Date;
  offer: LiveOfferWindow | null;
};

const inWindow = (validFrom: Date, validUntil: Date, now: Date) =>
  validFrom.getTime() <= now.getTime() && validUntil.getTime() >= now.getTime();

/** Offer is live for customers only while status is ACTIVE and the date window includes now. */
export const isLiveOffer = (offer: LiveOfferWindow | null | undefined, now = new Date()) => {
  if (!offer) return false;
  return offer.status === OfferStatus.ACTIVE && inWindow(offer.validFrom, offer.validUntil, now);
};

/**
 * A checkout promo can be listed or applied only when the code is active, inside its dates,
 * and linked to a live Brisk or trader offer.
 */
export const isPromoRedeemable = (promo: PromoEligibilityInput, now = new Date()) => {
  if (!promo.active) return false;
  if (!inWindow(promo.validFrom, promo.validUntil, now)) return false;
  return isLiveOffer(promo.offer, now);
};

export const livePromoWhere = (now = new Date()): Prisma.PromoCodeWhereInput => ({
  active: true,
  validFrom: { lte: now },
  validUntil: { gte: now },
  offer: {
    is: {
      status: OfferStatus.ACTIVE,
      validFrom: { lte: now },
      validUntil: { gte: now },
    },
  },
});
