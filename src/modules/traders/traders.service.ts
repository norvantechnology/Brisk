import {
  JobStatus,
  OfferStatus,
  OfferType,
  Prisma,
  TraderDocumentStatus,
  UserStatus,
  VerificationStatus,
} from '@prisma/client';
import { dateRangeWhere } from '../../utils/list-filters';
import { buildListOrderBy, type SortDir } from '../../utils/list-sort';
import { prisma } from '../../config/database';
import { ForbiddenError, NotFoundError, BadRequestError, ConflictError } from '../../utils/errors';
import { splitE164Mobile } from '../../utils/phone';
import { getSupportWebviewLinks } from '../../utils/public-urls';
import { assertActiveCurrency } from '../../services/currency.service';
import { describePersonalId } from './personal-id';
import { listTraderCategoriesWithState } from './onboarding/onboarding.service';
import { compareFeaturedTraders, liveTraderRating, publicTraderRating } from '../../utils/trader-rating';
import { buildPaginationMeta, parsePageLimit } from '../../utils/pagination';
import {
  normalizeMediaUrl,
  resolveCategoryIconUrl,
  resolveSubcategoryIconUrl,
} from '../categories/categories.serializers';
import type {
  MyReviewsQuery,
  UpdateTraderAccountInput,
  UpdateTraderBankDetailsInput,
  UpdateTraderProfileInput,
} from './traders.validation';

const COMPLETION_HINTS: Record<string, string> = {
  profile_photo: 'Add a profile photo to rank higher in search.',
  identity: 'Complete your personal / company details.',
  bank_details: 'Almost there! Update your payment info to reach 100% and rank higher in search.',
  categories: 'Select at least one trade category.',
  documents: 'Upload your remaining verification documents.',
  verification: 'Your account is pending admin verification.',
};

/** Mask account number for profile display — keep last 4 digits visible. */
const maskAccountNumber = (accountNumber: string | null | undefined) => {
  if (!accountNumber) return null;
  const digits = accountNumber.replace(/\s+/g, '');
  if (digits.length <= 4) return '****';
  return `${'*'.repeat(Math.min(digits.length - 4, 8))}${digits.slice(-4)}`;
};

const buildProfileCompletion = (input: {
  hasPhoto: boolean;
  hasIdentity: boolean;
  hasBank: boolean;
  hasCategory: boolean;
  hasRequiredDocs: boolean;
  isVerified: boolean;
}) => {
  const checks: Array<{ key: string; label: string; done: boolean }> = [
    { key: 'profile_photo', label: 'ProfilePhoto', done: input.hasPhoto },
    { key: 'identity', label: 'Identity', done: input.hasIdentity },
    { key: 'bank_details', label: 'BankDetails', done: input.hasBank },
    { key: 'categories', label: 'Categories', done: input.hasCategory },
    { key: 'documents', label: 'Documents', done: input.hasRequiredDocs },
    { key: 'verification', label: 'Verification', done: input.isVerified },
  ];
  const completed = checks.filter((item) => item.done).length;
  const missingChecks = checks.filter((item) => !item.done);
  const percent = Math.round((completed / checks.length) * 100);
  return {
    profileCompletionPercent: percent,
    profileCompletionHint:
      percent >= 100
        ? 'Your profile is complete.'
        : COMPLETION_HINTS[missingChecks[0]?.key] ?? 'Complete your profile to rank higher in search.',
    missingProfileItems: missingChecks.map((item) => item.label),
  };
};

export const getTraderProfile = async (userId: string) => {
  const trader = await prisma.trader.findUnique({
    where: { userId },
    include: {
      user: {
        select: {
          id: true,
          fullName: true,
          email: true,
          country: true,
          mobileNumber: true,
          profilePhotoUrl: true,
          preferredCurrency: true,
          mobileVerified: true,
          emailVerified: true,
          isAgeConfirmed: true,
          emailNotifications: true,
          smsAlerts: true,
          promoNotifications: true,
        },
      },
      category: {
        select: {
          id: true,
          name: true,
          categoryCode: true,
        },
      },
      categories: {
        where: { isActive: true },
        include: {
          category: { select: { id: true, name: true, categoryCode: true, iconName: true } },
        },
      },
      documents: {
        select: { id: true, status: true, documentRule: { select: { required: true } } },
      },
      _count: {
        select: { offers: true, ratingsReceived: true },
      },
    },
  });

  if (!trader) {
    throw new NotFoundError('Trader profile not found.');
  }

  const profilePhotoUrl = trader.profilePhotoUrl ?? trader.user.profilePhotoUrl;
  const hasBank = Boolean(
    !trader.bankDetailsSkipped && trader.accountNumber && trader.bankName && trader.bankHolderName
  );
  const selectedCategories = trader.categories.map((item) => item.category);
  const hasIdentity = Boolean(
    trader.traderType === 'COMPANY' ? trader.businessName || trader.fullLegalName : trader.fullLegalName
  );
  const requiredDocs = trader.documents.filter((doc) => doc.documentRule.required);
  const requiredUploaded = requiredDocs.length
    ? requiredDocs.every((doc) => doc.status === TraderDocumentStatus.APPROVED || doc.status === TraderDocumentStatus.PENDING)
    : trader.documents.length > 0;
  const activeDocumentsCount = trader.documents.filter(
    (doc) => doc.status === TraderDocumentStatus.APPROVED || doc.status === TraderDocumentStatus.PENDING
  ).length;
  const mobile = splitE164Mobile(trader.user.mobileNumber);

  const activeOffersCount = await prisma.offer.count({
    where: {
      traderId: trader.id,
      offerType: OfferType.TRADER,
      status: OfferStatus.ACTIVE,
      validUntil: { gte: new Date() },
    },
  });

  const completion = buildProfileCompletion({
    hasPhoto: Boolean(profilePhotoUrl),
    hasIdentity,
    hasBank,
    hasCategory: selectedCategories.length > 0 || Boolean(trader.category),
    hasRequiredDocs: requiredUploaded,
    isVerified: trader.verificationStatus === VerificationStatus.VERIFIED,
  });

  return {
    id: trader.id,
    traderCode: trader.traderCode,
    traderType: trader.traderType,
    businessName: trader.businessName,
    bio: trader.bio,
    fullName: trader.user.fullName,
    email: trader.user.email,
    country: trader.user.country,
    mobileVerified: trader.user.mobileVerified,
    emailVerified: trader.user.emailVerified,
    isAgeConfirmed: trader.user.isAgeConfirmed,
    mobileCountryCode: mobile.mobileCountryCode,
    mobileNumber: mobile.mobileNumber,
    mobileNumberE164: trader.user.mobileNumber,
    profilePhotoUrl,
    preferredCurrency: trader.user.preferredCurrency,
    coverImageUrl: trader.coverImageUrl,
    yearsExperience: trader.yearsExperience,
    jobsDoneCount: trader.jobsDoneCount,
    avgRating: publicTraderRating(trader.avgRating, trader._count?.ratingsReceived),
    topRated: trader.topRated,
    verificationStatus: trader.verificationStatus,
    status: trader.status,
    serviceRadius: trader.serviceRadius,
    category: trader.category,
    selectedCategories,
    categoriesCount: selectedCategories.length,
    /** All trades incl. inactive — Profile → Categories activate/deactivate toggle. */
    allCategories: await listTraderCategoriesWithState(trader.id),
    ...completion,
    bankDetails: trader.bankDetailsSkipped
      ? {
          skipped: true,
          status: 'SKIPPED' as const,
          verified: false,
          bankHolderName: null,
          bankName: null,
          accountNumber: null,
          accountNumberMasked: null,
          ifscCode: null,
        }
      : {
          skipped: false,
          status: hasBank ? ('VERIFIED' as const) : ('MISSING' as const),
          verified: hasBank,
          bankHolderName: trader.bankHolderName,
          bankName: trader.bankName,
          accountNumber: trader.accountNumber,
          accountNumberMasked: maskAccountNumber(trader.accountNumber),
          ifscCode: trader.ifscCode,
        },
    certifications: {
      activeDocumentsCount,
      totalDocumentsCount: trader.documents.length,
    },
    /** Sole trader / company fields from onboarding — edit via PUT /traders/me/personal-info or /company-info */
    businessInfo: {
      traderType: trader.traderType,
      fullLegalName: trader.fullLegalName,
      ppsNumber: trader.ppsNumber,
      ...describePersonalId(trader.country),
      companyName: trader.businessName,
      croNumber: trader.croNumber,
      vatNumber: trader.vatNumber,
      directorFullName: trader.directorFullName,
      addressLine1: trader.addressLine1,
      addressLine2: trader.addressLine2,
      city: trader.city,
      postcode: trader.postcode,
      county: trader.county,
      country: trader.country,
      bio: trader.bio,
      yearsExperience: trader.yearsExperience,
    },
    emailLocked: true,
    offers: {
      activeCount: activeOffersCount,
      totalCount: trader._count.offers,
    },
    notifications: {
      emailNotifications: trader.user.emailNotifications,
      smsAlerts: trader.user.smsAlerts,
      promoNotifications: trader.user.promoNotifications,
    },
    supportLinks: getSupportWebviewLinks(),
    user: {
      id: trader.user.id,
      fullName: trader.user.fullName,
      email: trader.user.email,
      country: trader.user.country,
      mobileNumber: trader.user.mobileNumber,
      profilePhotoUrl,
      preferredCurrency: trader.user.preferredCurrency,
      mobileVerified: trader.user.mobileVerified,
      emailVerified: trader.user.emailVerified,
      emailNotifications: trader.user.emailNotifications,
      smsAlerts: trader.user.smsAlerts,
      promoNotifications: trader.user.promoNotifications,
    },
  };
};

export const updateTraderProfile = async (userId: string, input: UpdateTraderProfileInput) => {
  const trader = await prisma.trader.findUnique({ where: { userId } });
  if (!trader) {
    throw new NotFoundError('Trader profile not found.');
  }

  if (input.categoryId) {
    const category = await prisma.category.findUnique({ where: { id: input.categoryId } });
    if (!category) {
      throw new BadRequestError('Selected category does not exist.');
    }
  }

  const updatedTrader = await prisma.trader.update({
    where: { userId },
    data: {
      traderType: input.traderType,
      businessName: input.traderType === 'SOLO' ? null : input.businessName,
      bio: input.bio,
      profilePhotoUrl: input.profilePhotoUrl,
      coverImageUrl: input.coverImageUrl,
      yearsExperience: input.yearsExperience,
      serviceRadius: input.serviceRadius,
      categoryId: input.categoryId,
    },
    include: {
      category: {
        select: { id: true, name: true, categoryCode: true },
      },
    },
  });

  if (input.profilePhotoUrl !== undefined) {
    await prisma.user.update({
      where: { id: userId },
      data: { profilePhotoUrl: input.profilePhotoUrl || null },
    });
  }

  return updatedTrader;
};

/** Profile → Edit account (fullName, phone, photo, country, currency). Email locked. */
export const updateTraderAccount = async (userId: string, input: UpdateTraderAccountInput) => {
  const trader = await prisma.trader.findUnique({
    where: { userId },
    include: { user: { select: { id: true, mobileNumber: true } } },
  });
  if (!trader) {
    throw new NotFoundError('Trader profile not found.');
  }

  if (input.mobileNumber && input.mobileNumber !== trader.user.mobileNumber) {
    const mobileTaken = await prisma.user.findUnique({
      where: { mobileNumber: input.mobileNumber },
    });
    if (mobileTaken && mobileTaken.id !== userId) {
      throw new ConflictError('Mobile number is already registered to another account.');
    }
  }

  if (input.preferredCurrency) {
    await assertActiveCurrency(input.preferredCurrency);
  }

  await prisma.$transaction([
    prisma.user.update({
      where: { id: userId },
      data: {
        ...(input.fullName !== undefined ? { fullName: input.fullName } : {}),
        ...(input.mobileNumber !== undefined ? { mobileNumber: input.mobileNumber } : {}),
        ...(input.profilePhotoUrl !== undefined ? { profilePhotoUrl: input.profilePhotoUrl } : {}),
        ...(input.preferredCurrency !== undefined
          ? { preferredCurrency: input.preferredCurrency }
          : {}),
        ...(input.country !== undefined ? { country: input.country.trim() } : {}),
        ...(input.mobileNumber && input.mobileNumber !== trader.user.mobileNumber
          ? { mobileVerified: false }
          : {}),
      },
    }),
    ...(input.profilePhotoUrl !== undefined
      ? [
          prisma.trader.update({
            where: { userId },
            data: { profilePhotoUrl: input.profilePhotoUrl },
          }),
        ]
      : []),
  ]);

  const profile = await getTraderProfile(userId);
  return {
    ...profile,
    mobileReverificationRequired:
      input.mobileNumber !== undefined && input.mobileNumber !== trader.user.mobileNumber,
  };
};

/** Profile → Bank Details update (works after onboarding is submitted/approved). */
export const updateTraderBankDetails = async (userId: string, input: UpdateTraderBankDetailsInput) => {
  const trader = await prisma.trader.findUnique({ where: { userId } });
  if (!trader) {
    throw new NotFoundError('Trader profile not found.');
  }

  await prisma.trader.update({
    where: { userId },
    data: {
      bankDetailsSkipped: false,
      bankHolderName: input.bankHolderName,
      bankName: input.bankName,
      accountNumber: input.accountNumber,
      ifscCode: input.ifscCode,
    },
  });

  return getTraderProfile(userId);
};

export const ensureTraderProfile = async (userId: string) => {
  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user || user.role !== 'TRADER') {
    throw new ForbiddenError('Trader profile is only available for trader accounts.');
  }
};

const TRENDING_WINDOW_DAYS = 30;
const DEFAULT_TRENDING_LIMIT = 5;
const DEFAULT_FEATURED_TRADER_LIMIT = 5;

/** Customer Home "Trending Now" — active services ranked by real jobs posted (recent window, then all-time). */
const listTrendingJobs = async (limit: number, categoryId?: string) => {
  const since = new Date(Date.now() - TRENDING_WINDOW_DAYS * 24 * 60 * 60 * 1000);
  const jobWhere = {
    subcategoryId: { not: null },
    status: { not: JobStatus.DRAFT },
    ...(categoryId ? { categoryId } : {}),
  };

  const [recent, allTime] = await Promise.all([
    prisma.job.groupBy({
      by: ['subcategoryId'],
      where: { ...jobWhere, createdAt: { gte: since } },
      _count: { _all: true },
    }),
    prisma.job.groupBy({ by: ['subcategoryId'], where: jobWhere, _count: { _all: true } }),
  ]);
  const recentCounts = new Map(recent.map((r) => [r.subcategoryId as string, r._count._all]));
  const totalCounts = new Map(allTime.map((r) => [r.subcategoryId as string, r._count._all]));

  const baseSubcategoryWhere = {
    status: 'active',
    category: { status: 'active' },
    ...(categoryId ? { categoryId } : {}),
  };

  // Admin-curated mode: if Admin has enabled at least one subcategory for Trending Now
  // (`featured: true` / `isTrendingNow: true`), show ONLY those. Otherwise fall back to
  // automatic trending by recent jobs so the Customer App section is never empty.
  const adminCuratedCount = await prisma.subcategory.count({
    where: { ...baseSubcategoryWhere, featured: true },
  });

  const subcategories = await prisma.subcategory.findMany({
    where:
      adminCuratedCount > 0
        ? { ...baseSubcategoryWhere, featured: true }
        : {
            ...baseSubcategoryWhere,
            OR: [{ id: { in: [...totalCounts.keys()] } }, { featured: true }],
          },
    select: {
      id: true,
      name: true,
      urlSlug: true,
      featured: true,
      imageUrl: true,
      bannerImageUrl: true,
      trendingImageUrl: true,
      iconUrl: true,
      category: {
        select: { id: true, name: true, iconName: true, urlSlug: true, bannerImageUrl: true },
      },
    },
  });

  return subcategories
    .map((s) => {
      const categoryBanner = normalizeMediaUrl(s.category.bannerImageUrl);
      const bannerImageUrl = normalizeMediaUrl(s.bannerImageUrl);
      const subcategoryBanner =
        bannerImageUrl || normalizeMediaUrl(s.imageUrl) || categoryBanner;
      const categoryIcon = resolveCategoryIconUrl(s.category);
      const subcategoryIcon = resolveSubcategoryIconUrl(s);

      return {
        id: s.id,
        subcategoryId: s.id,
        title: s.name,
        imageUrl: subcategoryBanner,
        bannerImageUrl,
        iconUrl: subcategoryIcon,
        category: {
          id: s.category.id,
          name: s.category.name,
          imageUrl: categoryBanner,
          iconUrl: categoryIcon,
        },
        recentJobsCount: recentCounts.get(s.id) ?? 0,
        totalJobsCount: totalCounts.get(s.id) ?? 0,
        featured: s.featured,
        isTrendingNow: s.featured,
      };
    })
    .sort(
      (a, b) =>
        b.recentJobsCount - a.recentJobsCount ||
        b.totalJobsCount - a.totalJobsCount ||
        Number(b.featured) - Number(a.featured) ||
        a.title.localeCompare(b.title)
    )
    .slice(0, limit);
};

/** Paid completed jobs still waiting for the customer rating (Home banner + Completed tab). */
const pendingRatingJobWhere = (customerId: string): Prisma.JobWhereInput => ({
  customerId,
  archivedAt: null,
  status: JobStatus.COMPLETED,
  traderId: { not: null },
  booking: { is: { status: 'COMPLETED', ratingReview: { is: null } } },
});

/** Customer Home — "Featured Trader" + "Trending Now" + pending-rating banner. */
export const listFeaturedTraders = async (
  query: {
    traderLimit?: number;
    categoryId?: string;
    trendingLimit?: number;
  },
  customerId?: string
) => {
  const where = {
    verificationStatus: VerificationStatus.VERIFIED,
    status: 'active',
    user: { status: UserStatus.ACTIVE },
    ...(query.categoryId
      ? {
          OR: [
            { categoryId: query.categoryId },
            { categories: { some: { categoryId: query.categoryId, isActive: true } } },
          ],
        }
      : {}),
  };

  const [rows, trendingJobs, pendingRating] = await Promise.all([
    prisma.trader.findMany({
      where,
      select: {
        id: true,
        businessName: true,
        profilePhotoUrl: true,
        avgRating: true,
        topRated: true,
        yearsExperience: true,
        jobsDoneCount: true,
        city: true,
        createdAt: true,
        ratingsReceived: { select: { stars: true } },
        user: { select: { fullName: true, profilePhotoUrl: true } },
        category: {
          select: {
            id: true,
            name: true,
            iconName: true,
            urlSlug: true,
            subcategories: {
              where: { status: 'active' },
              orderBy: { name: 'asc' },
              select: {
                id: true,
                name: true,
                urlSlug: true,
                iconUrl: true,
                imageUrl: true,
              },
            },
          },
        },
        categories: {
          where: { isActive: true },
          orderBy: { createdAt: 'asc' },
          select: {
            category: {
              select: {
                id: true,
                name: true,
                iconName: true,
                urlSlug: true,
                subcategories: {
                  where: { status: 'active' },
                  orderBy: { name: 'asc' },
                  select: {
                    id: true,
                    name: true,
                    urlSlug: true,
                    iconUrl: true,
                    imageUrl: true,
                  },
                },
              },
            },
          },
        },
      },
    }),
    listTrendingJobs(query.trendingLimit ?? DEFAULT_TRENDING_LIMIT, query.categoryId),
    customerId
      ? prisma.job.count({ where: pendingRatingJobWhere(customerId) }).then((count) => ({
          /** true when ≥1 completed job still needs a rating. */
          showBanner: count > 0,
          /** Count of COMPLETED jobs with no customer rating yet. */
          count,
        }))
      : Promise.resolve({ showBanner: false, count: 0 }),
  ]);

  const startOfToday = new Date();
  startOfToday.setHours(0, 0, 0, 0);

  const ranked = rows
    .map((t) => {
      const live = liveTraderRating(t.ratingsReceived.map((review) => review.stars));
      return { ...t, avgRating: live.avgRating, reviewsCount: live.reviewsCount };
    })
    .sort(compareFeaturedTraders)
    .slice(0, query.traderLimit ?? DEFAULT_FEATURED_TRADER_LIMIT);

  return {
    featuredTraders: ranked.map((t) => {
      const categoryMap = new Map<string, NonNullable<typeof t.category>>();
      if (t.category) {
        categoryMap.set(t.category.id, t.category);
      }
      for (const item of t.categories) {
        if (item.category && !categoryMap.has(item.category.id)) {
          categoryMap.set(item.category.id, item.category);
        }
      }

      let categories = Array.from(categoryMap.values()).map((c) => ({
        id: c.id,
        name: c.name,
        iconUrl: resolveCategoryIconUrl(c),
        subcategories: (c.subcategories || []).map((sub) => ({
          id: sub.id,
          name: sub.name,
          urlSlug: sub.urlSlug,
          iconUrl: resolveSubcategoryIconUrl(sub),
        })),
      }));

      if (query.categoryId) {
        categories = categories.sort((a, b) =>
          a.id === query.categoryId ? -1 : b.id === query.categoryId ? 1 : 0
        );
      }

      return {
        id: t.id,
        displayName: t.businessName || t.user.fullName,
        fullName: t.user.fullName,
        businessName: t.businessName,
        profilePhotoUrl: t.profilePhotoUrl || t.user.profilePhotoUrl || null,
        categories,
        avgRating: t.avgRating,
        reviewsCount: t.reviewsCount,
        topRated: t.topRated,
        isVerified: true,
        yearsExperience: t.yearsExperience ?? 0,
        jobsDoneCount: t.jobsDoneCount,
        city: t.city,
        isNew: t.createdAt >= startOfToday,
        joinedAt: t.createdAt,
      };
    }),
    trendingJobs,
    /** Home top banner when ≥1 completed job still needs a rating. Tap → Completed / rating sheet. */
    pendingRating,
  };
};

/** Trader's own ratings & reviews — summary + paginated list (customer email never exposed). */
const MY_REVIEW_SORT_MAP: Record<
  string,
  (dir: SortDir) => Prisma.RatingReviewOrderByWithRelationInput
> = {
  createdAt: (dir) => ({ createdAt: dir }),
  rating: (dir) => ({ stars: dir }),
  comment: (dir) => ({ review: { sort: dir, nulls: 'last' } }),
  customerName: (dir) => ({ customer: { fullName: dir } }),
  jobRef: (dir) => ({ booking: { job: { jobRef: { sort: dir, nulls: 'last' } } } }),
  jobTitle: (dir) => ({ booking: { job: { title: dir } } }),
  categoryName: (dir) => ({ booking: { job: { category: { name: dir } } } }),
};

/** Summary (average / distribution) always covers all reviews; filters only narrow `items`. */
export const listMyReviews = async (userId: string, query: MyReviewsQuery) => {
  const trader = await prisma.trader.findUnique({ where: { userId }, select: { id: true } });
  if (!trader) throw new NotFoundError('Trader profile not found.');

  const { page, limit, skip } = parsePageLimit(query);
  const search = query.search?.trim();
  const createdAt = dateRangeWhere(query.from, query.to);
  const where: Prisma.RatingReviewWhereInput = {
    traderId: trader.id,
    ...(query.stars ? { stars: query.stars } : {}),
    ...(createdAt ? { createdAt } : {}),
    ...(search
      ? {
          OR: [
            { review: { contains: search, mode: 'insensitive' } },
            { customer: { fullName: { contains: search, mode: 'insensitive' } } },
            { booking: { job: { jobRef: { contains: search, mode: 'insensitive' } } } },
            { booking: { job: { title: { contains: search, mode: 'insensitive' } } } },
            { booking: { job: { category: { name: { contains: search, mode: 'insensitive' } } } } },
          ],
        }
      : {}),
  };
  const orderBy = buildListOrderBy<Prisma.RatingReviewOrderByWithRelationInput>(
    query.sortBy,
    query.sortOrder,
    MY_REVIEW_SORT_MAP,
    { sortBy: 'createdAt', sortOrder: 'desc' },
    { id: 'asc' }
  );

  const [grouped, total, rows] = await Promise.all([
    prisma.ratingReview.groupBy({
      by: ['stars'],
      where: { traderId: trader.id },
      _count: { _all: true },
    }),
    prisma.ratingReview.count({ where }),
    prisma.ratingReview.findMany({
      where,
      orderBy,
      skip,
      take: limit,
      select: {
        id: true,
        stars: true,
        review: true,
        createdAt: true,
        customer: { select: { id: true, fullName: true, profilePhotoUrl: true } },
        booking: {
          select: {
            job: {
              select: {
                id: true,
                jobRef: true,
                title: true,
                category: { select: { id: true, name: true } },
              },
            },
          },
        },
      },
    }),
  ]);

  const distribution: Record<string, number> = { '1': 0, '2': 0, '3': 0, '4': 0, '5': 0 };
  let sum = 0;
  let count = 0;
  for (const g of grouped) {
    distribution[String(g.stars)] = g._count._all;
    sum += g.stars * g._count._all;
    count += g._count._all;
  }

  return {
    summary: {
      averageRating: count > 0 ? Math.round((sum / count) * 10) / 10 : 0,
      totalReviews: count,
      distribution,
    },
    items: rows.map((r) => ({
      id: r.id,
      rating: r.stars,
      comment: r.review,
      createdAt: r.createdAt,
      customer: {
        id: r.customer.id,
        name: r.customer.fullName,
        avatar: r.customer.profilePhotoUrl,
      },
      job: r.booking.job,
    })),
    meta: buildPaginationMeta(total, page, limit),
  };
};
