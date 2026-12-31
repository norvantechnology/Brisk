import { DiscountType, OfferStatus, VerificationStatus } from '@prisma/client';
import { resolveCategoryIconUrl } from '../categories/categories.serializers';
import {
  discountLabelForCurrency,
  getCurrencyMeta,
  serializeDisplayMoney,
} from '../../services/currency.service';
import { resolveSiteVisitFee } from '../jobs/jobs.form-config';
import { publicTraderRating } from '../../utils/trader-rating';
import { attachOfferRevenue } from './offer-revenue';

const offerSubcategorySiteVisitFee = (
  sub?: { siteVisitEnabled?: boolean; siteVisitFee?: { toString(): string } | number | null } | null
): number => {
  if (!sub) return 0;
  if (sub.siteVisitEnabled) {
    return resolveSiteVisitFee({ siteVisitEnabled: true, siteVisitFee: sub.siteVisitFee });
  }
  return sub.siteVisitFee != null && Number(sub.siteVisitFee) >= 0 ? Number(sub.siteVisitFee) : 0;
};

export const offerInclude = {
  createdBy: { select: { id: true, fullName: true, email: true } },
  trader: {
    select: {
      id: true,
      businessName: true,
      traderType: true,
      avgRating: true,
      topRated: true,
      verificationStatus: true,
      profilePhotoUrl: true,
      yearsExperience: true,
      city: true,
      country: true,
      jobsDoneCount: true,
      serviceRadiusKm: true,
      serviceCenterLat: true,
      serviceCenterLng: true,
      user: { select: { id: true, fullName: true, profilePhotoUrl: true } },
      _count: { select: { ratingsReceived: true } },
    },
  },
  categories: {
    include: {
      category: {
        select: {
          id: true,
          name: true,
          categoryCode: true,
          iconName: true,
          urlSlug: true,
        },
      },
    },
  },
  subcategories: {
    include: {
      subcategory: {
        select: {
          id: true,
          name: true,
          categoryId: true,
          siteVisitEnabled: true,
          siteVisitFee: true,
          priceEnabled: true,
          priceEnteredBy: true,
        },
      },
    },
  },
  _count: {
    select: {
      claims: true,
    },
  },
} as const;

const CURRENCY_SYMBOLS: Record<string, string> = {
  EUR: '€',
  GBP: '£',
  USD: '$',
  INR: '₹',
};

const symbolForCode = (code: string) => CURRENCY_SYMBOLS[code] ?? code;

export const discountLabel = (
  type: DiscountType,
  value: number,
  label?: string | null,
  currencySymbol = '€'
) => discountLabelForCurrency(type, value, currencySymbol, label);

export const effectiveStatus = (status: OfferStatus, validUntil: Date) => {
  if (status === OfferStatus.DISABLED) return OfferStatus.DISABLED;
  if (validUntil.getTime() < Date.now()) return OfferStatus.EXPIRED;
  return status;
};

type OfferRecord = {
  id: string;
  offerCode: string;
  offerType: string;
  title: string;
  badgeTag: string | null;
  couponCode: string | null;
  shortDescription: string | null;
  fullDescription: string | null;
  bannerImageUrl: string | null;
  discountType: DiscountType;
  discountValue: { toString(): string } | number;
  currencyCode?: string;
  discountLabel: string | null;
  validFrom: Date;
  validUntil: Date;
  status: OfferStatus;
  claimsCount: number;
  revenueGenerated: { toString(): string } | number;
  viewsCount: number;
  ctaLabel?: string | null;
  ctaAction?: string;
  createdAt: Date;
  updatedAt: Date;
  createdBy?: { id: string; fullName: string; email: string } | null;
  trader?: {
    id: string;
    businessName: string | null;
    traderType: string;
    avgRating: { toString(): string } | number;
    topRated: boolean;
    verificationStatus: VerificationStatus;
    profilePhotoUrl: string | null;
    yearsExperience?: number | null;
    city?: string | null;
    country?: string | null;
    jobsDoneCount?: number | null;
    user: { id: string; fullName: string; profilePhotoUrl: string | null };
    _count?: { ratingsReceived?: number };
  } | null;
  categories: Array<{
    category: {
      id: string;
      name: string;
      categoryCode: string;
      iconName: string | null;
      urlSlug: string | null;
    };
  }>;
  subcategories: Array<{
    subcategory: {
      id: string;
      name: string;
      categoryId: string;
      siteVisitEnabled?: boolean;
      siteVisitFee?: { toString(): string } | number | null;
      priceEnabled?: boolean;
      priceEnteredBy?: string | null;
    };
  }>;
  _count?: { claims?: number };
};

export const serializeOffer = (offer: OfferRecord) => {
  const value = Number(offer.discountValue);
  const currencyCode = offer.currencyCode ?? 'EUR';
  const currencySymbol = symbolForCode(currencyCode);
  const claims = offer._count?.claims ?? offer.claimsCount;
  const status = effectiveStatus(offer.status, offer.validUntil);

  const categories = offer.categories.map((item) => ({
    id: item.category.id,
    name: item.category.name,
    categoryCode: item.category.categoryCode,
    iconName: item.category.iconName,
    iconUrl: resolveCategoryIconUrl({
      iconName: item.category.iconName,
      urlSlug: item.category.urlSlug ?? '',
    }),
  }));

  const primaryCategory = categories[0] ?? null;

  return {
    id: offer.id,
    /** Alias of id — use on POST /jobs as offerId */
    offerId: offer.id,
    offerCode: offer.offerCode,
    offerType: offer.offerType,
    title: offer.title,
    badgeTag: offer.badgeTag,
    couponCode: offer.couponCode,
    shortDescription: offer.shortDescription,
    fullDescription: offer.fullDescription,
    /** Same as fullDescription — use for "Description & Terms" on mobile. */
    description: offer.fullDescription,
    bannerImageUrl: offer.bannerImageUrl,
    discountType: offer.discountType,
    discountValue: value,
    currencyCode,
    discountLabel: discountLabel(offer.discountType, value, offer.discountLabel, currencySymbol),
    validFrom: offer.validFrom,
    validUntil: offer.validUntil,
    status,
    storedStatus: offer.status,
    claimsCount: claims,
    revenueGenerated: Number(offer.revenueGenerated),
    viewsCount: offer.viewsCount,
    ctaLabel: offer.ctaLabel ?? (offer.ctaAction === 'BOOK_INSPECTION' ? 'Book Inspection' : 'Claim Offer'),
    ctaAction: offer.ctaAction ?? 'CLAIM',
    createdAt: offer.createdAt,
    updatedAt: offer.updatedAt,
    createdBy: offer.createdBy
      ? { id: offer.createdBy.id, fullName: offer.createdBy.fullName, email: offer.createdBy.email }
      : null,
    /** Flat alias for POST /jobs — same as trader.id */
    traderId: offer.trader?.id ?? (offer as { traderId?: string | null }).traderId ?? null,
    trader: offer.trader
      ? {
          id: offer.trader.id,
          businessName: offer.trader.businessName,
          traderType: offer.trader.traderType,
          fullName: offer.trader.user.fullName,
          /** Display name for offer cards (business or person). */
          displayName: offer.trader.businessName || offer.trader.user.fullName,
          avgRating: publicTraderRating(offer.trader.avgRating, offer.trader._count?.ratingsReceived),
          reviewsCount: offer.trader._count?.ratingsReceived ?? 0,
          topRated: offer.trader.topRated,
          isVerified: offer.trader.verificationStatus === VerificationStatus.VERIFIED,
          yearsExperience: offer.trader.yearsExperience ?? 0,
          /** e.g. "10+ Yrs" for offer detail header. */
          experienceLabel:
            (offer.trader.yearsExperience ?? 0) > 0
              ? `${offer.trader.yearsExperience}+ Yrs`
              : null,
          /** "Jobs Done" stat on offer detail — NOT claimsCount. */
          jobsDoneCount: offer.trader.jobsDoneCount ?? 0,
          city: offer.trader.city ?? null,
          country: offer.trader.country ?? null,
          location: [offer.trader.city, offer.trader.country].filter(Boolean).join(', ') || null,
          profilePhotoUrl:
            offer.trader.profilePhotoUrl ?? offer.trader.user.profilePhotoUrl ?? null,
          imageUrl: offer.trader.profilePhotoUrl ?? offer.trader.user.profilePhotoUrl ?? null,
        }
      : null,
    /** Alias for Description & Terms section on offer detail. */
    termsAndConditions: offer.fullDescription,
    /** ISO date for "Expires on" UI. */
    expiresOn: offer.validUntil,
    /** Comma-separated category names for offer card subtitle. */
    categoryLabel: categories.map((c) => c.name).join(', ') || null,
    /** First linked category — use `iconUrl` for category icon on offer card. */
    primaryCategory,
    categories,
    subcategories: offer.subcategories.map((item) => {
      const sub = item.subcategory;
      return {
        id: sub.id,
        name: sub.name,
        categoryId: sub.categoryId,
        siteVisitEnabled: Boolean(sub.siteVisitEnabled),
        siteVisitFee: offerSubcategorySiteVisitFee(sub),
        priceEnabled: Boolean(sub.priceEnabled),
        priceEnteredBy: sub.priceEnteredBy ?? '',
      };
    }),
    /**
     * Top-level flags for offer → job flow (from first linked subcategory).
     * Defaults when no subcategory: site visit off, price off.
     */
    siteVisitEnabled: Boolean(offer.subcategories[0]?.subcategory?.siteVisitEnabled),
    priceEnabled: Boolean(offer.subcategories[0]?.subcategory?.priceEnabled),
    siteVisitFee: offerSubcategorySiteVisitFee(offer.subcategories[0]?.subcategory),
    priceEnteredBy: offer.subcategories[0]?.subcategory?.priceEnteredBy ?? '',
  };
};

export const enrichOfferWithCurrency = async <
  T extends ReturnType<typeof serializeOffer> & { claimed?: boolean },
>(
  offer: T,
  viewerCurrency?: string | null
): Promise<T & { discountMoney?: Awaited<ReturnType<typeof serializeDisplayMoney>>; displayDiscountLabel?: string }> => {
  const meta = await getCurrencyMeta(offer.currencyCode);
  const base = {
    ...offer,
    discountLabel: offer.discountLabel
      ?? discountLabel(offer.discountType as DiscountType, offer.discountValue, null, meta.symbol),
  };

  if (offer.discountType === DiscountType.PERCENTAGE || offer.discountType === DiscountType.FREE_SERVICE) {
    return base;
  }

  const discountMoney = await serializeDisplayMoney(
    offer.discountValue,
    offer.currencyCode,
    viewerCurrency
  );

  return {
    ...base,
    discountMoney,
    displayDiscountLabel: discountMoney.displayFormatted
      ? `Fixed ${discountMoney.displayFormatted}`
      : base.discountLabel,
  };
};

export const enrichOffersWithCurrency = async (
  offers: ReturnType<typeof serializeOffer>[],
  viewerCurrency?: string | null
) => Promise.all(offers.map((o) => enrichOfferWithCurrency(o, viewerCurrency)));

export const serializeOfferWithMeta = async (offer: OfferRecord) => {
  await getCurrencyMeta(offer.currencyCode ?? 'EUR');
  const [serialized] = await attachOfferRevenue([
    serializeOffer({ ...offer, currencyCode: offer.currencyCode ?? 'EUR' }),
  ]);
  return serialized;
};
