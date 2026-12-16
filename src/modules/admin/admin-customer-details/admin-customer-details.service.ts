import { resolveJobPaymentDetails, formatPaymentMethodLabel, isKlarnaMethod } from '../../jobs/job-payment-details';
import {
  JobStatus,
  OfferClaimStatus,
  PaymentStatus,
  Prisma,
  RefundStatus,
  UserRole,
} from '@prisma/client';
import { prisma } from '../../../config/database';
import { NotFoundError } from '../../../utils/errors';
import { buildListOrderBy, resolveSortDir, type SortDir } from '../../../utils/list-sort';
import { listJobSiteVisits } from '../../site-visits/site-visits.service';
import { buildQaFormAnswerList } from '../../jobs/jobs.qa-form';
import { formatAddressLine, resolveUtilityIconUrl } from '../../property/property.service';
import {
  findMatchingPropertySupplier,
  type PropertySupplierMatch,
} from '../../property/property-supplier-sync.service';
import {
  buildJobPayoutBalance,
  serializeJobPayoutBalance,
} from '../../jobs/job-payout-balance';
import { resolveAdminSiteVisitAmounts } from '../admin-site-visit-amount';
import {
  maskAddressRecord,
  maskPropertyRecord,
  assertCanViewCustomerFullAddress,
  recordAddressAuditLog,
} from './admin-customer-address-security';
import { AuthenticatedAdminRequest } from '../../../middlewares/admin-auth.middleware';

const money = (value: Prisma.Decimal | number | null | undefined): number =>
  value == null ? 0 : Number(value);

const round2 = (n: number) => Math.round(n * 100) / 100;

const parsePage = (page?: string) => Math.max(1, Number(page) || 1);
const parseLimit = (limit?: string) => Math.max(1, Math.min(100, Number(limit) || 10));

const parseDateBoundary = (value: string | undefined, endOfDay: boolean) => {
  if (!value) return undefined;
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return new Date(`${value}T${endOfDay ? '23:59:59.999' : '00:00:00.000'}Z`);
  }
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? undefined : d;
};

export const dateRangeFilter = (from?: string, to?: string, field = 'createdAt') => {
  const gte = parseDateBoundary(from, false);
  const lte = parseDateBoundary(to, true);
  if (!gte && !lte) return {};
  return {
    [field]: {
      ...(gte ? { gte } : {}),
      ...(lte ? { lte } : {}),
    },
  };
};

const assertCustomerExists = async (customerId: string) => {
  const user = await prisma.user.findFirst({
    where: { id: customerId, role: UserRole.CUSTOMER },
    select: {
      id: true,
      fullName: true,
      email: true,
      mobileNumber: true,
      mobileVerified: true,
      emailVerified: true,
      status: true,
      customerCode: true,
      country: true,
      city: true,
      createdAt: true,
    },
  });
  if (!user) throw new NotFoundError('Customer not found.');
  return user;
};

// ---------------------------------------------------------------------------
// Overview stats
// ---------------------------------------------------------------------------

export const getCustomerDetailsStats = async (customerId: string) => {
  await assertCustomerExists(customerId);

  const [
    totalJobs,
    completedJobs,
    totalBookings,
    paymentsAgg,
    refundsAgg,
    offersClaimed,
    offersUsed,
    reviewsAgg,
    addressesCount,
    unreadNotifications,
  ] = await Promise.all([
    prisma.job.count({ where: { customerId } }),
    prisma.job.count({ where: { customerId, status: JobStatus.COMPLETED } }),
    prisma.booking.count({ where: { customerId } }),
    prisma.payment.aggregate({
      _sum: { amount: true },
      _count: true,
      where: { userId: customerId, status: PaymentStatus.COMPLETED },
    }),
    prisma.refund.aggregate({
      _sum: { refundAmount: true },
      _count: true,
      where: { userId: customerId, status: RefundStatus.COMPLETED },
    }),
    prisma.offerClaim.count({ where: { userId: customerId } }),
    prisma.offerClaim.count({ where: { userId: customerId, status: OfferClaimStatus.USED } }),
    prisma.ratingReview.aggregate({
      _avg: { stars: true },
      _count: true,
      where: { customerId },
    }),
    prisma.address.count({ where: { userId: customerId } }),
    prisma.notification.count({ where: { userId: customerId, read: false } }),
  ]);

  return {
    totalJobs,
    completedJobs,
    totalBookings,
    totalSpent: round2(money(paymentsAgg._sum.amount)),
    paymentsCount: paymentsAgg._count,
    refundedAmount: round2(money(refundsAgg._sum.refundAmount)),
    refundsCount: refundsAgg._count,
    offersClaimed,
    offersUsed,
    reviewsCount: reviewsAgg._count,
    avgRatingGiven: reviewsAgg._avg.stars != null ? round2(Number(reviewsAgg._avg.stars)) : 0,
    addressesCount,
    unreadNotifications,
    currencyCode: 'EUR',
  };
};

export const getCustomerVerification = async (customerId: string) => {
  const user = await assertCustomerExists(customerId);
  const deletion = await prisma.accountDeletionRequest.findUnique({
    where: { userId: customerId },
    select: {
      id: true,
      requestRef: true,
      status: true,
      reason: true,
      requestedAt: true,
      processedAt: true,
    },
  });

  return {
    emailVerified: user.emailVerified,
    mobileVerified: user.mobileVerified,
    accountStatus: user.status,
    deletionRequest: deletion,
  };
};

// ---------------------------------------------------------------------------
// Addresses
// ---------------------------------------------------------------------------

type DetailSortMap<O> = Record<string, (dir: SortDir) => O | O[]>;

/** Whitelisted `sortBy`; omitted keeps the tab default column, honouring `sortOrder`. */
const detailOrderBy = <O>(
  filters: { sortBy?: string; sortOrder?: string },
  map: DetailSortMap<O>,
  fallbackSortBy: string
): O[] =>
  buildListOrderBy<O>(
    filters.sortBy,
    filters.sortOrder,
    map,
    { sortBy: fallbackSortBy, sortOrder: resolveSortDir(filters.sortOrder) },
    { id: 'asc' } as O
  );

const ADDRESS_SORT_MAP: DetailSortMap<Prisma.AddressOrderByWithRelationInput> = {
  label: (dir) => ({ label: { sort: dir, nulls: 'last' } }),
  addressType: (dir) => ({ addressType: dir }),
  addressLine1: (dir) => ({ addressLine1: dir }),
  city: (dir) => ({ city: dir }),
  county: (dir) => ({ county: { sort: dir, nulls: 'last' } }),
  eircode: (dir) => ({ eircode: { sort: dir, nulls: 'last' } }),
  country: (dir) => ({ country: dir }),
  isDefault: (dir) => ({ isDefault: dir }),
  createdAt: (dir) => ({ createdAt: dir }),
  updatedAt: (dir) => ({ updatedAt: dir }),
};

const PROPERTY_SORT_MAP: DetailSortMap<Prisma.PropertyOrderByWithRelationInput> = {
  propertyName: (dir) => ({ propertyName: dir }),
  addressLine1: (dir) => ({ addressLine1: dir }),
  city: (dir) => ({ city: dir }),
  county: (dir) => ({ county: { sort: dir, nulls: 'last' } }),
  eircode: (dir) => ({ eircode: { sort: dir, nulls: 'last' } }),
  country: (dir) => ({ country: dir }),
  metersCount: (dir) => ({ meters: { _count: dir } }),
  createdAt: (dir) => ({ createdAt: dir }),
  updatedAt: (dir) => ({ updatedAt: dir }),
};

const CUSTOMER_JOB_SORT_MAP: DetailSortMap<Prisma.JobOrderByWithRelationInput> = {
  jobRef: (dir) => ({ jobRef: { sort: dir, nulls: 'last' } }),
  title: (dir) => ({ title: dir }),
  status: (dir) => [{ status: dir }, { createdAt: 'desc' }],
  categoryName: (dir) => [{ category: { name: dir } }, { createdAt: 'desc' }],
  traderName: (dir) => [{ trader: { businessName: { sort: dir, nulls: 'last' } } }, { createdAt: 'desc' }],
  city: (dir) => [{ city: { sort: dir, nulls: 'last' } }, { createdAt: 'desc' }],
  postcode: (dir) => [{ postcode: { sort: dir, nulls: 'last' } }, { createdAt: 'desc' }],
  serviceCharge: (dir) => [{ serviceCharge: { sort: dir, nulls: 'last' } }, { createdAt: 'desc' }],
  quotesCount: (dir) => [{ quotes: { _count: dir } }, { createdAt: 'desc' }],
  photosCount: (dir) => [{ photos: { _count: dir } }, { createdAt: 'desc' }],
  scheduledDate: (dir) => [{ scheduledDate: { sort: dir, nulls: 'last' } }, { createdAt: 'desc' }],
  createdAt: (dir) => ({ createdAt: dir }),
};

const CUSTOMER_PAYMENT_SORT_MAP: DetailSortMap<Prisma.PaymentOrderByWithRelationInput> = {
  transactionRef: (dir) => ({ transactionRef: { sort: dir, nulls: 'last' } }),
  amount: (dir) => [{ amount: dir }, { createdAt: 'desc' }],
  status: (dir) => [{ status: dir }, { createdAt: 'desc' }],
  method: (dir) => [{ method: dir }, { createdAt: 'desc' }],
  billingType: (dir) => [{ billingType: dir }, { createdAt: 'desc' }],
  invoiceNumber: (dir) => [{ invoice: { invoiceNumber: { sort: dir, nulls: 'last' } } }, { createdAt: 'desc' }],
  jobRef: (dir) => [{ invoice: { booking: { job: { jobRef: { sort: dir, nulls: 'last' } } } } }, { createdAt: 'desc' }],
  traderName: (dir) => [{ invoice: { booking: { trader: { businessName: { sort: dir, nulls: 'last' } } } } }, { createdAt: 'desc' }],
  paidAt: (dir) => [{ paidAt: { sort: dir, nulls: 'last' } }, { createdAt: 'desc' }],
  createdAt: (dir) => ({ createdAt: dir }),
};

const CUSTOMER_REFUND_SORT_MAP: DetailSortMap<Prisma.RefundOrderByWithRelationInput> = {
  refundRef: (dir) => ({ refundRef: dir }),
  transactionRef: (dir) => [{ transactionRef: { sort: dir, nulls: 'last' } }, { createdAt: 'desc' }],
  amount: (dir) => [{ refundAmount: dir }, { createdAt: 'desc' }],
  originalAmount: (dir) => [{ originalAmount: dir }, { createdAt: 'desc' }],
  reason: (dir) => [{ reason: dir }, { createdAt: 'desc' }],
  status: (dir) => [{ status: dir }, { createdAt: 'desc' }],
  processedAt: (dir) => [{ processedAt: { sort: dir, nulls: 'last' } }, { createdAt: 'desc' }],
  createdAt: (dir) => ({ createdAt: dir }),
};

const CUSTOMER_OFFER_SORT_MAP: DetailSortMap<Prisma.OfferClaimOrderByWithRelationInput> = {
  offerCode: (dir) => [{ offer: { offerCode: dir } }, { claimedAt: 'desc' }],
  title: (dir) => [{ offer: { title: dir } }, { claimedAt: 'desc' }],
  couponCode: (dir) => [{ offer: { couponCode: { sort: dir, nulls: 'last' } } }, { claimedAt: 'desc' }],
  discountValue: (dir) => [{ offer: { discountValue: dir } }, { claimedAt: 'desc' }],
  validUntil: (dir) => [{ offer: { validUntil: dir } }, { claimedAt: 'desc' }],
  jobRef: (dir) => [{ job: { jobRef: { sort: dir, nulls: 'last' } } }, { claimedAt: 'desc' }],
  status: (dir) => [{ status: dir }, { claimedAt: 'desc' }],
  usedAt: (dir) => [{ usedAt: { sort: dir, nulls: 'last' } }, { claimedAt: 'desc' }],
  claimedAt: (dir) => ({ claimedAt: dir }),
};

const CUSTOMER_REVIEW_SORT_MAP: DetailSortMap<Prisma.RatingReviewOrderByWithRelationInput> = {
  stars: (dir) => [{ stars: dir }, { createdAt: 'desc' }],
  review: (dir) => [{ review: { sort: dir, nulls: 'last' } }, { createdAt: 'desc' }],
  traderName: (dir) => [{ trader: { businessName: { sort: dir, nulls: 'last' } } }, { createdAt: 'desc' }],
  jobRef: (dir) => [{ booking: { job: { jobRef: { sort: dir, nulls: 'last' } } } }, { createdAt: 'desc' }],
  jobTitle: (dir) => [{ booking: { job: { title: dir } } }, { createdAt: 'desc' }],
  createdAt: (dir) => ({ createdAt: dir }),
};

const CUSTOMER_NOTIFICATION_SORT_MAP: DetailSortMap<Prisma.NotificationOrderByWithRelationInput> = {
  type: (dir) => [{ type: dir }, { createdAt: 'desc' }],
  read: (dir) => [{ read: dir }, { createdAt: 'desc' }],
  createdAt: (dir) => ({ createdAt: dir }),
};

const CUSTOMER_ACTIVITY_SORT_MAP: DetailSortMap<Prisma.AuditLogOrderByWithRelationInput> = {
  eventType: (dir) => [{ eventType: dir }, { createdAt: 'desc' }],
  actorType: (dir) => [{ actorType: dir }, { createdAt: 'desc' }],
  actorLabel: (dir) => [{ actorLabel: { sort: dir, nulls: 'last' } }, { createdAt: 'desc' }],
  description: (dir) => [{ description: dir }, { createdAt: 'desc' }],
  createdAt: (dir) => ({ createdAt: dir }),
};

export const listCustomerAddresses = async (
  customerId: string,
  filters: {
    page?: string;
    limit?: string;
    search?: string;
    addressType?: string;
    sortBy?: string;
    sortOrder?: 'asc' | 'desc';
    unmask?: string | boolean;
  },
  adminUser?: AuthenticatedAdminRequest['adminUser']
) => {
  await assertCustomerExists(customerId);

  const shouldUnmask = filters.unmask === true || filters.unmask === 'true';
  if (shouldUnmask) {
    assertCanViewCustomerFullAddress(adminUser);
    await recordAddressAuditLog({
      adminUser: adminUser!,
      eventType: 'CUSTOMER_ADDRESS_VIEWED',
      customerId,
      subjectType: 'CUSTOMER',
      subjectId: customerId,
      description: `Admin ${adminUser!.fullName} (${adminUser!.role}) viewed unmasked addresses list for customer ${customerId}`,
    });
  }

  const page = parsePage(filters.page);
  const limit = parseLimit(filters.limit);
  const skip = (page - 1) * limit;

  const where: Prisma.AddressWhereInput = { userId: customerId };
  if (filters.addressType) where.addressType = filters.addressType;
  if (filters.search?.trim()) {
    const q = filters.search.trim();
    where.OR = [
      { label: { contains: q, mode: 'insensitive' } },
      { addressLine1: { contains: q, mode: 'insensitive' } },
      { city: { contains: q, mode: 'insensitive' } },
      { eircode: { contains: q, mode: 'insensitive' } },
      { county: { contains: q, mode: 'insensitive' } },
    ];
  }

  const orderBy = detailOrderBy<Prisma.AddressOrderByWithRelationInput>(filters, ADDRESS_SORT_MAP, 'createdAt');

  const [total, rows] = await Promise.all([
    prisma.address.count({ where }),
    prisma.address.findMany({ where, skip, take: limit, orderBy }),
  ]);

  const addresses = rows.map((a) => {
    const raw = {
      id: a.id,
      label: a.label,
      addressType: a.addressType,
      houseNumber: a.houseNumber,
      addressLine1: a.addressLine1,
      addressLine2: a.addressLine2,
      city: a.city,
      county: a.county,
      eircode: a.eircode,
      country: a.country,
      latitude: a.latitude,
      longitude: a.longitude,
      mapImageUrl: a.mapImageUrl,
      isDefault: a.isDefault,
      isPrimary: a.isDefault,
      isMasked: false,
      createdAt: a.createdAt,
      updatedAt: a.updatedAt,
    };
    return shouldUnmask ? raw : maskAddressRecord(raw);
  });

  return {
    meta: { total, page, limit, totalPages: Math.ceil(total / limit) || 0 },
    addresses,
  };
};

export const revealCustomerAddress = async (
  customerId: string,
  addressId: string,
  adminUser?: AuthenticatedAdminRequest['adminUser']
) => {
  assertCanViewCustomerFullAddress(adminUser);
  await assertCustomerExists(customerId);

  const a = await prisma.address.findFirst({
    where: { id: addressId, userId: customerId },
  });
  if (!a) {
    throw new NotFoundError('Address not found for this customer.');
  }

  await recordAddressAuditLog({
    adminUser: adminUser!,
    eventType: 'CUSTOMER_ADDRESS_REVEALED',
    customerId,
    subjectType: 'CUSTOMER_ADDRESS',
    subjectId: addressId,
    description: `Admin ${adminUser!.fullName} (${adminUser!.role}) revealed full address (${a.addressLine1}, ${a.city}) for customer ${customerId}`,
  });

  return {
    id: a.id,
    label: a.label,
    addressType: a.addressType,
    houseNumber: a.houseNumber,
    addressLine1: a.addressLine1,
    addressLine2: a.addressLine2,
    city: a.city,
    county: a.county,
    eircode: a.eircode,
    country: a.country,
    latitude: a.latitude,
    longitude: a.longitude,
    mapImageUrl: a.mapImageUrl,
    isDefault: a.isDefault,
    isPrimary: a.isDefault,
    isMasked: false,
    createdAt: a.createdAt,
    updatedAt: a.updatedAt,
  };
};

// ---------------------------------------------------------------------------
// Properties (My Property — address + meters + utility subscriptions)
// ---------------------------------------------------------------------------

type AdminPropertyRow = Prisma.PropertyGetPayload<{
  include: { address: true; meters: { select: { meterType: true; mprnGprn: true } } };
}>;

const serializeAdminPropertySummary = (p: AdminPropertyRow) => {
  const electricity = p.meters.find((m) => m.meterType === 'electricity');
  const gas = p.meters.find((m) => m.meterType === 'gas');
  const mprn = (p as any).mprnNumber ?? p.address?.mprnNumber ?? electricity?.mprnGprn ?? null;
  const gprn = (p as any).gprnNumber ?? p.address?.gprnNumber ?? gas?.mprnGprn ?? null;
  return {
    id: p.id,
    propertyName: p.propertyName,
    label: p.address?.label ?? p.propertyName,
    addressId: p.addressId,
    addressType: p.address?.addressType ?? null,
    houseNumber: p.address?.houseNumber ?? null,
    addressLine1: p.addressLine1,
    addressLine2: p.addressLine2,
    city: p.city,
    county: p.county,
    eircode: p.eircode,
    country: p.country,
    fullAddress: formatAddressLine({ ...p, houseNumber: p.address?.houseNumber }),
    latitude: p.address?.latitude ?? null,
    longitude: p.address?.longitude ?? null,
    mapImageUrl: p.address?.mapImageUrl ?? null,
    isPrimary: p.address?.isDefault ?? false,
    mprnNumber: mprn,
    gprnNumber: gprn,
    mprn,
    gprn,
    utnNumber: p.address?.utnNumber ?? null,
    createdAt: p.createdAt,
    updatedAt: p.updatedAt,
  };
};

export const listCustomerProperties = async (
  customerId: string,
  filters: {
    page?: string;
    limit?: string;
    search?: string;
    sortBy?: string;
    sortOrder?: 'asc' | 'desc';
    unmask?: string | boolean;
  },
  adminUser?: AuthenticatedAdminRequest['adminUser']
) => {
  await assertCustomerExists(customerId);

  const shouldUnmask = filters.unmask === true || filters.unmask === 'true';
  if (shouldUnmask) {
    assertCanViewCustomerFullAddress(adminUser);
    await recordAddressAuditLog({
      adminUser: adminUser!,
      eventType: 'CUSTOMER_PROPERTY_VIEWED',
      customerId,
      subjectType: 'CUSTOMER',
      subjectId: customerId,
      description: `Admin ${adminUser!.fullName} (${adminUser!.role}) viewed unmasked properties list for customer ${customerId}`,
    });
  }

  const page = parsePage(filters.page);
  const limit = parseLimit(filters.limit);
  const skip = (page - 1) * limit;

  const where: Prisma.PropertyWhereInput = { userId: customerId };
  if (filters.search?.trim()) {
    const q = filters.search.trim();
    where.OR = [
      { propertyName: { contains: q, mode: 'insensitive' } },
      { addressLine1: { contains: q, mode: 'insensitive' } },
      { city: { contains: q, mode: 'insensitive' } },
      { county: { contains: q, mode: 'insensitive' } },
      { eircode: { contains: q, mode: 'insensitive' } },
    ];
  }

  const [total, rows] = await Promise.all([
    prisma.property.count({ where }),
    prisma.property.findMany({
      where,
      skip,
      take: limit,
      orderBy: detailOrderBy<Prisma.PropertyOrderByWithRelationInput>(filters, PROPERTY_SORT_MAP, 'createdAt'),
      include: {
        address: { include: { _count: { select: { jobs: true } } } },
        meters: { select: { meterType: true, mprnGprn: true } },
        _count: { select: { meters: true, subscriptions: { where: { status: 'active' } } } },
      },
    }),
  ]);

  const properties = rows.map((p) => {
    const raw = {
      ...serializeAdminPropertySummary(p),
      metersCount: p._count.meters,
      activeSubscriptionsCount: p._count.subscriptions,
      jobsCount: p.address?._count.jobs ?? 0,
      isMasked: false,
    };
    return shouldUnmask ? raw : maskPropertyRecord(raw);
  });

  return {
    meta: { total, page, limit, totalPages: Math.ceil(total / limit) || 0 },
    properties,
  };
};

export const getCustomerProperty = async (
  customerId: string,
  propertyId: string,
  options?: {
    unmask?: string | boolean;
    adminUser?: AuthenticatedAdminRequest['adminUser'];
  }
) => {
  await assertCustomerExists(customerId);

  const shouldUnmask = options?.unmask === true || options?.unmask === 'true';
  if (shouldUnmask) {
    assertCanViewCustomerFullAddress(options?.adminUser);
    await recordAddressAuditLog({
      adminUser: options!.adminUser!,
      eventType: 'CUSTOMER_PROPERTY_VIEWED',
      customerId,
      subjectType: 'CUSTOMER_PROPERTY',
      subjectId: propertyId,
      description: `Admin ${options!.adminUser!.fullName} (${options!.adminUser!.role}) viewed unmasked property details for customer ${customerId} (Property: ${propertyId})`,
    });
  }

  const property = await prisma.property.findFirst({
    where: { id: propertyId, userId: customerId },
    include: {
      address: {
        include: {
          jobs: {
            orderBy: { createdAt: 'desc' },
            select: {
              id: true,
              jobRef: true,
              title: true,
              status: true,
              scheduledDate: true,
              createdAt: true,
              trader: { select: { id: true, businessName: true } },
            },
          },
        },
      },
      meters: {
        orderBy: { createdAt: 'asc' },
        include: { readings: { orderBy: { readingDate: 'desc' } } },
      },
      subscriptions: {
        orderBy: { createdAt: 'asc' },
        include: { utilityProvider: true },
      },
    },
  });
  if (!property) throw new NotFoundError('Property not found for this customer.');

  const raw = {
    ...serializeAdminPropertySummary(property),
    isMasked: false,
    meters: property.meters.map((m) => ({
      id: m.id,
      meterType: m.meterType,
      referenceLabel: m.meterType === 'electricity' ? 'MPRN' : 'GPRN',
      referenceNumber: m.mprnGprn,
      serialNumber: m.serialNumber,
      unitLabel: m.unitLabel ?? (m.meterType === 'electricity' ? 'kWh' : 'm³'),
      readingsCount: m.readings.length,
      readings: m.readings.map((r) => ({
        id: r.id,
        value: Number(r.readingValue),
        readingDate: r.readingDate,
        status: r.status,
        photoUrl: r.photoUrl,
        createdAt: r.createdAt,
      })),
    })),
    subscriptions: await (async () => {
      const suppliers: PropertySupplierMatch[] = await (prisma as any).propertySupplier
        .findMany({
          where: { isActive: true },
          include: { category: true },
        })
        .catch(() => []);
      return property.subscriptions.map((s) => {
        const matched = findMatchingPropertySupplier(s.utilityProvider, suppliers);
        return {
          id: s.id,
          serviceType: s.serviceType,
          serviceLabel: s.utilityProvider.serviceLabel ?? s.serviceType,
          status: s.status,
          accountNumber: s.accountNumber,
          expiryDate: s.expiryDate,
          provider: {
            id: s.utilityProvider.id,
            supplierId: matched?.id ?? s.utilityProvider.id,
            name: matched?.name || s.utilityProvider.name,
            tradingName: matched?.tradingName ?? null,
            logoUrl: matched?.logoUrl || s.utilityProvider.logoUrl,
            iconUrl: resolveUtilityIconUrl(matched?.iconUrl || s.utilityProvider.iconUrl),
            description: matched?.description || matched?.typicalService || s.utilityProvider.description,
          },
          createdAt: s.createdAt,
        };
      });
    })(),
    jobsCount: property.address?.jobs.length ?? 0,
    jobs: (property.address?.jobs ?? []).map((j) => ({
      id: j.id,
      jobRef: j.jobRef,
      title: j.title,
      status: j.status,
      scheduledDate: j.scheduledDate,
      createdAt: j.createdAt,
      trader: j.trader,
    })),
  };

  return shouldUnmask ? raw : maskPropertyRecord(raw);
};

export const revealCustomerProperty = async (
  customerId: string,
  propertyId: string,
  adminUser?: AuthenticatedAdminRequest['adminUser']
) => {
  assertCanViewCustomerFullAddress(adminUser);
  await assertCustomerExists(customerId);

  const res = await getCustomerProperty(customerId, propertyId, {
    unmask: true,
    adminUser,
  });

  await recordAddressAuditLog({
    adminUser: adminUser!,
    eventType: 'CUSTOMER_PROPERTY_REVEALED',
    customerId,
    subjectType: 'CUSTOMER_PROPERTY',
    subjectId: propertyId,
    description: `Admin ${adminUser!.fullName} (${adminUser!.role}) revealed unmasked property for customer ${customerId} (Property: ${propertyId})`,
  });

  return res;
};

export interface CreateCustomerPropertyInput {
  propertyName: string;
  addressLine1: string;
  addressLine2?: string | null;
  city: string;
  county?: string | null;
  eircode?: string | null;
  country?: string;
  label?: string | null;
  addressType?: 'Home' | 'Work' | 'Custom';
  houseNumber?: string | null;
  mprnNumber?: string | null;
  mprn?: string | null;
  gprnNumber?: string | null;
  gprn?: string | null;
  utnNumber?: string | null;
  isDefault?: boolean;
  isPrimary?: boolean;
}

export const createCustomerProperty = async (
  customerId: string,
  input: CreateCustomerPropertyInput,
  adminUser?: AuthenticatedAdminRequest['adminUser']
) => {
  await assertCustomerExists(customerId);

  const mprn = (input.mprnNumber ?? input.mprn)?.trim() || null;
  const gprn = (input.gprnNumber ?? input.gprn)?.trim() || null;
  const isDefault = Boolean(input.isPrimary ?? input.isDefault ?? false);

  if (isDefault) {
    await prisma.address.updateMany({
      where: { userId: customerId, isDefault: true },
      data: { isDefault: false },
    });
  }

  const addressType = input.addressType ?? 'Home';
  const label = input.label ?? input.propertyName;
  const country = input.country ?? 'Ireland';

  // 1. Create Address record
  const address = await prisma.address.create({
    data: {
      userId: customerId,
      addressType,
      label,
      houseNumber: input.houseNumber ?? null,
      addressLine1: input.addressLine1,
      addressLine2: input.addressLine2 ?? null,
      city: input.city,
      county: input.county ?? null,
      eircode: input.eircode ?? null,
      country,
      mprnNumber: mprn,
      gprnNumber: gprn,
      utnNumber: input.utnNumber ?? null,
      isDefault,
    },
  });

  // 2. Create Property record
  const property = await prisma.property.create({
    data: {
      userId: customerId,
      addressId: address.id,
      propertyName: input.propertyName,
      addressLine1: input.addressLine1,
      addressLine2: input.addressLine2 ?? null,
      city: input.city,
      county: input.county ?? null,
      eircode: input.eircode ?? null,
      country,
      mprnNumber: mprn,
      gprnNumber: gprn,
    },
  });

  // 3. Create Meters for MPRN (electricity) and GPRN (gas) even if no readings exist initially
  if (mprn) {
    await prisma.meter.create({
      data: {
        propertyId: property.id,
        meterType: 'electricity',
        mprnGprn: mprn,
        unitLabel: 'kWh',
      },
    });
  }
  if (gprn) {
    await prisma.meter.create({
      data: {
        propertyId: property.id,
        meterType: 'gas',
        mprnGprn: gprn,
        unitLabel: 'm³',
      },
    });
  }

  if (adminUser) {
    await recordAddressAuditLog({
      adminUser,
      eventType: 'CUSTOMER_PROPERTY_CREATED',
      customerId,
      subjectType: 'CUSTOMER_PROPERTY',
      subjectId: property.id,
      description: `Admin ${adminUser.fullName} (${adminUser.role}) manually created property "${property.propertyName}" for customer ${customerId}`,
    });
  }

  return getCustomerProperty(customerId, property.id, { unmask: true, adminUser });
};

export interface UpdateCustomerPropertyInput {
  propertyName?: string;
  addressLine1?: string;
  addressLine2?: string | null;
  city?: string;
  county?: string | null;
  eircode?: string | null;
  country?: string;
  label?: string | null;
  addressType?: 'Home' | 'Work' | 'Custom';
  houseNumber?: string | null;
  mprnNumber?: string | null;
  mprn?: string | null;
  gprnNumber?: string | null;
  gprn?: string | null;
  utnNumber?: string | null;
  isDefault?: boolean;
  isPrimary?: boolean;
}

export const updateCustomerProperty = async (
  customerId: string,
  propertyId: string,
  input: UpdateCustomerPropertyInput,
  adminUser?: AuthenticatedAdminRequest['adminUser']
) => {
  await assertCustomerExists(customerId);

  const property = await prisma.property.findFirst({
    where: { id: propertyId, userId: customerId },
    include: { address: true, meters: true },
  });
  if (!property) throw new NotFoundError('Property not found for this customer.');

  const mprn =
    input.mprnNumber !== undefined || input.mprn !== undefined
      ? (input.mprnNumber ?? input.mprn)?.trim() || null
      : undefined;
  const gprn =
    input.gprnNumber !== undefined || input.gprn !== undefined
      ? (input.gprnNumber ?? input.gprn)?.trim() || null
      : undefined;

  const isDefault = input.isPrimary !== undefined ? input.isPrimary : input.isDefault;
  if (isDefault) {
    await prisma.address.updateMany({
      where: { userId: customerId, isDefault: true },
      data: { isDefault: false },
    });
  }

  const updatedProperty = await prisma.property.update({
    where: { id: propertyId },
    data: {
      ...(input.propertyName !== undefined ? { propertyName: input.propertyName } : {}),
      ...(input.addressLine1 !== undefined ? { addressLine1: input.addressLine1 } : {}),
      ...(input.addressLine2 !== undefined ? { addressLine2: input.addressLine2 } : {}),
      ...(input.city !== undefined ? { city: input.city } : {}),
      ...(input.county !== undefined ? { county: input.county } : {}),
      ...(input.eircode !== undefined ? { eircode: input.eircode } : {}),
      ...(input.country !== undefined ? { country: input.country } : {}),
      ...(mprn !== undefined ? { mprnNumber: mprn } : {}),
      ...(gprn !== undefined ? { gprnNumber: gprn } : {}),
    },
  });

  if (property.addressId) {
    await prisma.address.update({
      where: { id: property.addressId },
      data: {
        ...(input.propertyName !== undefined ? { label: input.propertyName } : {}),
        ...(input.label !== undefined ? { label: input.label } : {}),
        ...(input.addressType !== undefined ? { addressType: input.addressType } : {}),
        ...(input.houseNumber !== undefined ? { houseNumber: input.houseNumber } : {}),
        ...(input.addressLine1 !== undefined ? { addressLine1: input.addressLine1 } : {}),
        ...(input.addressLine2 !== undefined ? { addressLine2: input.addressLine2 } : {}),
        ...(input.city !== undefined ? { city: input.city } : {}),
        ...(input.county !== undefined ? { county: input.county } : {}),
        ...(input.eircode !== undefined ? { eircode: input.eircode } : {}),
        ...(input.country !== undefined ? { country: input.country } : {}),
        ...(mprn !== undefined ? { mprnNumber: mprn } : {}),
        ...(gprn !== undefined ? { gprnNumber: gprn } : {}),
        ...(input.utnNumber !== undefined ? { utnNumber: input.utnNumber } : {}),
        ...(isDefault !== undefined ? { isDefault } : {}),
      },
    });
  }

  if (mprn !== undefined) {
    const electricityMeter = property.meters.find((m) => m.meterType === 'electricity');
    if (mprn) {
      if (electricityMeter) {
        await prisma.meter.update({
          where: { id: electricityMeter.id },
          data: { mprnGprn: mprn },
        });
      } else {
        await prisma.meter.create({
          data: {
            propertyId: property.id,
            meterType: 'electricity',
            mprnGprn: mprn,
            unitLabel: 'kWh',
          },
        });
      }
    } else if (electricityMeter) {
      await prisma.meter.delete({ where: { id: electricityMeter.id } }).catch(() => {});
    }
  }

  if (gprn !== undefined) {
    const gasMeter = property.meters.find((m) => m.meterType === 'gas');
    if (gprn) {
      if (gasMeter) {
        await prisma.meter.update({
          where: { id: gasMeter.id },
          data: { mprnGprn: gprn },
        });
      } else {
        await prisma.meter.create({
          data: {
            propertyId: property.id,
            meterType: 'gas',
            mprnGprn: gprn,
            unitLabel: 'm³',
          },
        });
      }
    } else if (gasMeter) {
      await prisma.meter.delete({ where: { id: gasMeter.id } }).catch(() => {});
    }
  }

  if (adminUser) {
    await recordAddressAuditLog({
      adminUser,
      eventType: 'CUSTOMER_PROPERTY_UPDATED',
      customerId,
      subjectType: 'CUSTOMER_PROPERTY',
      subjectId: propertyId,
      description: `Admin ${adminUser.fullName} (${adminUser.role}) updated property "${updatedProperty.propertyName}" (${propertyId}) for customer ${customerId}`,
    });
  }

  return getCustomerProperty(customerId, propertyId, { unmask: true, adminUser });
};

export const deleteCustomerProperty = async (
  customerId: string,
  propertyId: string,
  adminUser?: AuthenticatedAdminRequest['adminUser']
) => {
  await assertCustomerExists(customerId);

  const property = await prisma.property.findFirst({
    where: { id: propertyId, userId: customerId },
    include: { address: { include: { _count: { select: { jobs: true } } } } },
  });
  if (!property) throw new NotFoundError('Property not found for this customer.');

  await prisma.property.delete({
    where: { id: propertyId },
  });

  if (property.addressId && property.address && property.address._count.jobs === 0) {
    await prisma.address.delete({ where: { id: property.addressId } }).catch(() => {});
  }

  if (adminUser) {
    await recordAddressAuditLog({
      adminUser,
      eventType: 'CUSTOMER_PROPERTY_DELETED',
      customerId,
      subjectType: 'CUSTOMER_PROPERTY',
      subjectId: propertyId,
      description: `Admin ${adminUser.fullName} (${adminUser.role}) deleted property "${property.propertyName}" (${propertyId}) for customer ${customerId}`,
    });
  }

  return { success: true, message: 'Customer property deleted successfully.' };
};

// ---------------------------------------------------------------------------
// Jobs
// ---------------------------------------------------------------------------

export const getCustomerJobsStats = async (customerId: string) => {
  await assertCustomerExists(customerId);

  const [total, draft, published, paymentPending, scheduled, inProgress, completed, cancelled] =
    await Promise.all([
      prisma.job.count({ where: { customerId } }),
      prisma.job.count({ where: { customerId, status: JobStatus.DRAFT } }),
      prisma.job.count({ where: { customerId, status: JobStatus.PUBLISHED } }),
      prisma.job.count({ where: { customerId, status: JobStatus.PAYMENT_PENDING } }),
      prisma.job.count({ where: { customerId, status: JobStatus.SCHEDULED } }),
      prisma.job.count({ where: { customerId, status: JobStatus.IN_PROGRESS } }),
      prisma.job.count({ where: { customerId, status: JobStatus.COMPLETED } }),
      prisma.job.count({ where: { customerId, status: JobStatus.CANCELLED } }),
    ]);

  return {
    totalJobs: total,
    draft,
    published,
    paymentPending,
    scheduled,
    inProgress,
    completed,
    cancelled,
  };
};

export const listCustomerJobs = async (
  customerId: string,
  filters: {
    page?: string;
    limit?: string;
    search?: string;
    status?: JobStatus;
    categoryId?: string;
    sortBy?: string;
    sortOrder?: 'asc' | 'desc';
    from?: string;
    to?: string;
  }
) => {
  await assertCustomerExists(customerId);

  const page = parsePage(filters.page);
  const limit = parseLimit(filters.limit);
  const skip = (page - 1) * limit;

  const where: Prisma.JobWhereInput = {
    customerId,
    ...dateRangeFilter(filters.from, filters.to, 'createdAt'),
  };
  if (filters.status) where.status = filters.status;
  if (filters.categoryId) where.categoryId = filters.categoryId;

  if (filters.search?.trim()) {
    const q = filters.search.trim();
    where.OR = [
      { jobRef: { contains: q, mode: 'insensitive' } },
      { title: { contains: q, mode: 'insensitive' } },
      { addressLine: { contains: q, mode: 'insensitive' } },
      { category: { name: { contains: q, mode: 'insensitive' } } },
      { subcategory: { name: { contains: q, mode: 'insensitive' } } },
      { trader: { businessName: { contains: q, mode: 'insensitive' } } },
      { trader: { user: { fullName: { contains: q, mode: 'insensitive' } } } },
    ];
  }

  const orderBy = detailOrderBy<Prisma.JobOrderByWithRelationInput>(filters, CUSTOMER_JOB_SORT_MAP, 'createdAt');

  const [total, rows] = await Promise.all([
    prisma.job.count({ where }),
    prisma.job.findMany({
      where,
      skip,
      take: limit,
      orderBy,
      include: {
        category: { select: { id: true, name: true } },
        subcategory: { select: { id: true, name: true } },
        trader: {
          select: {
            id: true,
            businessName: true,
            traderCode: true,
            user: { select: { fullName: true, profilePhotoUrl: true } },
          },
        },
        photos: { take: 1, orderBy: { createdAt: 'asc' }, select: { photoUrl: true } },
        _count: { select: { photos: true, quotes: true } },
        booking: {
          select: {
            id: true,
            bookingRef: true,
            status: true,
            invoice: {
              select: {
                id: true,
                totalAmount: true,
                status: true,
                currencyCode: true,
                siteVisitFee: true,
                serviceCharge: true,
                platformFee: true,
              },
            },
          },
        },
        paymentRequests: {
          where: { type: 'SITE_VISIT_FEE' },
          select: { type: true, status: true, totalAmount: true },
          take: 5,
        },
      },
    }),
  ]);

  return {
    meta: { total, page, limit, totalPages: Math.ceil(total / limit) || 0 },
    jobs: rows.map((job) => {
      const paymentDetails = resolveJobPaymentDetails(job);
      const siteVisitAmounts = resolveAdminSiteVisitAmounts(job);
      return {
        id: job.id,
        jobRef: job.jobRef,
        title: job.title,
        status: job.status,
        paymentMethod: paymentDetails.paymentMethod,
        paymentMethodLabel: paymentDetails.paymentMethodLabel,
        isKlarna: paymentDetails.isKlarna,
        paymentStatus: paymentDetails.paymentStatus,
        paymentDetails,
      category: job.category,
      subcategory: job.subcategory,
      addressLine: job.addressLine,
      city: job.city,
      postcode: job.postcode,
      scheduledDate: job.scheduledDate,
      createdAt: job.createdAt,
      serviceCharge: job.serviceCharge != null ? money(job.serviceCharge) : null,
      siteVisitFee: siteVisitAmounts.siteVisitFee,
      siteVisitFeeNet: siteVisitAmounts.siteVisitFeeNet,
      siteVisitFeePaid: siteVisitAmounts.siteVisitFeePaid,
      siteVisitFeeVat: siteVisitAmounts.siteVisitFeeVat,
      siteVisitRequested: job.siteVisitRequested,
      coverPhotoUrl: job.photos[0]?.photoUrl ?? null,
      photosCount: job._count.photos,
      quotesCount: job._count.quotes,
      trader: job.trader
        ? {
            id: job.trader.id,
            traderCode: job.trader.traderCode,
            businessName: job.trader.businessName,
            fullName: job.trader.user?.fullName ?? null,
            profilePhotoUrl: job.trader.user?.profilePhotoUrl ?? null,
          }
        : null,
      booking: job.booking
        ? {
            id: job.booking.id,
            bookingRef: job.booking.bookingRef,
            status: job.booking.status,
            invoiceId: job.booking.invoice?.id ?? null,
            totalAmount: job.booking.invoice ? money(job.booking.invoice.totalAmount) : null,
            invoiceStatus: job.booking.invoice?.status ?? null,
            currencyCode: job.booking.invoice?.currencyCode ?? 'EUR',
          }
        : null,
      };
    }),
  };
};

/** Job details → traders who requested a site visit on this customer's job. */
export const getCustomerJobSiteVisits = async (customerId: string, jobId: string) => {
  await assertCustomerExists(customerId);
  const job = await prisma.job.findFirst({
    where: { id: jobId, customerId },
    select: { id: true, jobRef: true, title: true, status: true },
  });
  if (!job) throw new NotFoundError('Job not found for this customer.');

  return { job, ...(await listJobSiteVisits(job.id)) };
};

export const getCustomerJobById = async (customerId: string, jobId: string) => {
  await assertCustomerExists(customerId);
  return getAdminJobDetail({ id: jobId, customerId }, 'Job not found for this customer.');
};

/** Admin job drawer payload — shared by customer details and the global Jobs screen. */
export const getAdminJobDetail = async (where: Prisma.JobWhereInput, notFoundMessage = 'Job not found.') => {
  const job = await prisma.job.findFirst({
    where,
    include: {
      customer: {
        select: {
          id: true,
          customerCode: true,
          fullName: true,
          email: true,
          mobileNumber: true,
          profilePhotoUrl: true,
        },
      },
      category: true,
      subcategory: true,
      trader: {
        select: {
          id: true,
          businessName: true,
          traderCode: true,
          avgRating: true,
          traderType: true,
          user: { select: { fullName: true, email: true, mobileNumber: true, profilePhotoUrl: true } },
        },
      },
      photos: { orderBy: { createdAt: 'asc' } },
      quotes: {
        orderBy: { createdAt: 'desc' },
        include: {
          trader: {
            select: {
              id: true,
              businessName: true,
              traderCode: true,
              user: { select: { fullName: true } },
            },
          },
        },
      },
      booking: {
        include: {
          invoice: { include: { payments: { orderBy: { createdAt: 'desc' } } } },
          ratingReview: true,
        },
      },
      address: true,
      offer: {
        select: {
          id: true,
          title: true,
          offerCode: true,
          discountType: true,
          discountValue: true,
          couponCode: true,
        },
      },
      paymentRequests: {
        orderBy: { createdAt: 'asc' },
        include: {
          invoice: {
            include: {
              payments: { orderBy: { createdAt: 'desc' } },
            },
          },
        },
      },
      payouts: {
        orderBy: { createdAt: 'desc' },
        select: {
          id: true,
          amount: true,
          currencyCode: true,
          status: true,
          note: true,
          bankReference: true,
          stripeTransferId: true,
          processedAt: true,
          createdAt: true,
        },
      },
      disputes: { orderBy: { createdAt: 'desc' } },
    },
  });

  if (!job) throw new NotFoundError(notFoundMessage);
  const paymentDetails = resolveJobPaymentDetails(job);
  const activeRequests = (job.paymentRequests ?? []).filter(
    (r) => r.status === 'PAID' || r.status === 'SENT'
  );
  const inv = job.booking?.invoice ?? null;
  const invMatchesRequest = Boolean(inv && activeRequests.some((r) => r.invoice?.id === inv.id));
  const invIsSiteVisitOnly = Boolean(
    inv &&
      job.siteVisitRequested &&
      money(inv.platformFee) === 0 &&
      money(inv.siteVisitFee) === 0 &&
      !job.quotes?.some((q) => q.status === 'ACCEPTED')
  );
  const upfrontCoveredFull = Boolean(
    inv && !invMatchesRequest && !invIsSiteVisitOnly && activeRequests.some((r) => r.type === 'FULL_JOB')
  );
  const countedRequests = upfrontCoveredFull
    ? activeRequests.filter((r) => r.type !== 'FULL_JOB')
    : activeRequests;

  const invTraderVat =
    inv && !invMatchesRequest
      ? inv.traderVatAmount != null
        ? money(inv.traderVatAmount)
        : Math.max(0, money(inv.tax) - money(inv.platformFeeVat))
      : 0;
  const invTraderNet =
    inv && !invMatchesRequest
      ? round2(
          Math.max(0, money(inv.serviceCharge) - money(inv.traderOfferDiscount)) +
            money(inv.materialsTotal) +
            money(inv.siteVisitFee)
        )
      : 0;
  const reqTraderVat = round2(
    countedRequests.reduce(
      (sum, r) => sum + Math.max(0, money(r.vatAmount) - money(r.platformFeeVat)),
      0
    )
  );
  const reqTraderNet = round2(
    countedRequests.reduce(
      (sum, r) => sum + money(r.serviceCharge) + money(r.materialsTotal) + money(r.siteVisitFee),
      0
    )
  );

  const traderVat = round2(invTraderVat + reqTraderVat);
  const traderSubtotal = round2(invTraderNet + reqTraderNet + traderVat);
  const vatOnPlatformFee = round2(
    Math.max(inv ? money(inv.platformFeeVat) : 0, ...activeRequests.map((r) => money(r.platformFeeVat)))
  );

  const traderPayoutBalance = buildJobPayoutBalance({
    id: job.id,
    jobRef: job.jobRef,
    title: job.title,
    status: job.status,
    updatedAt: job.updatedAt,
    serviceCharge: job.serviceCharge,
    traderId: job.traderId ?? job.trader?.id ?? null,
    quotes: job.quotes,
    paymentRequests: job.paymentRequests,
    booking: job.booking,
    payouts: job.payouts,
  });

  return {
    id: job.id,
    jobRef: job.jobRef,
    paymentMethod: paymentDetails.paymentMethod,
    paymentMethodLabel: paymentDetails.paymentMethodLabel,
    isKlarna: paymentDetails.isKlarna,
    paymentStatus: paymentDetails.paymentStatus,
    paymentDetails: {
      ...paymentDetails,
      traderVat,
      traderSubtotal,
      vatOnPlatformFee,
    },
    title: job.title,
    description: job.description,
    qaFormAnswerList: buildQaFormAnswerList(job.subcategory?.qaFormSchema, job.qaFormAnswers),
    customer: job.customer,
    status: job.status,
    quoteType: job.quoteType,
    siteVisitRequested: job.siteVisitRequested,
    ...(() => {
      const siteVisitAmounts = resolveAdminSiteVisitAmounts(job);
      return {
        /** Customer paid/due incl. VAT when known; else catalog net. */
        siteVisitFee: siteVisitAmounts.siteVisitFee,
        siteVisitFeeNet: siteVisitAmounts.siteVisitFeeNet,
        siteVisitFeePaid: siteVisitAmounts.siteVisitFeePaid,
        siteVisitFeeVat: siteVisitAmounts.siteVisitFeeVat,
      };
    })(),
    serviceCharge: job.serviceCharge != null ? money(job.serviceCharge) : null,
    minBudget: job.minBudget != null ? money(job.minBudget) : null,
    maxBudget: job.maxBudget != null ? money(job.maxBudget) : null,
    scheduledDate: job.scheduledDate,
    timeSlot: job.timeSlot,
    addressLine: job.addressLine,
    city: job.city,
    postcode: job.postcode,
    createdAt: job.createdAt,
    updatedAt: job.updatedAt,
    cancellationReason: job.cancellationReason,
    cancelledAt: job.cancelledAt,
    archivedAt: job.archivedAt,
    category: job.category,
    subcategory: job.subcategory,
    address: job.address,
    offer: job.offer
      ? {
          ...job.offer,
          discountValue: money(job.offer.discountValue),
        }
      : null,
    trader: job.trader
      ? {
          id: job.trader.id,
          traderCode: job.trader.traderCode,
          businessName: job.trader.businessName,
          avgRating: Number(job.trader.avgRating ?? 0),
          traderType: job.trader.traderType,
          fullName: job.trader.user?.fullName ?? null,
          email: job.trader.user?.email ?? null,
          mobileNumber: job.trader.user?.mobileNumber ?? null,
          profilePhotoUrl: job.trader.user?.profilePhotoUrl ?? null,
        }
      : null,
    photos: job.photos.map((p) => ({
      id: p.id,
      photoUrl: p.photoUrl,
      createdAt: p.createdAt,
    })),
    quotes: job.quotes.map((q) => ({
      id: q.id,
      quotedAmount: money(q.quotedAmount),
      currencyCode: q.currencyCode,
      status: q.status,
      notes: q.notes,
      createdAt: q.createdAt,
      trader: q.trader
        ? {
            id: q.trader.id,
            traderCode: q.trader.traderCode,
            businessName: q.trader.businessName,
            fullName: q.trader.user?.fullName ?? null,
          }
        : null,
    })),
    booking: job.booking
      ? {
          id: job.booking.id,
          bookingRef: job.booking.bookingRef,
          status: job.booking.status,
          scheduledDate: job.booking.scheduledDate,
          arrivedAt: job.booking.arrivedAt,
          finishedAt: job.booking.finishedAt,
          customerConfirmedAt: job.booking.customerConfirmedAt,
          invoice: job.booking.invoice
            ? {
                id: job.booking.invoice.id,
                invoiceNumber: job.booking.invoice.invoiceNumber,
                status: job.booking.invoice.status,
                serviceCharge: money(job.booking.invoice.serviceCharge),
                siteVisitFee: money(job.booking.invoice.siteVisitFee),
                traderOfferDiscount: money(job.booking.invoice.traderOfferDiscount),
                promoDiscount: money(job.booking.invoice.promoDiscount),
                platformFee: money(job.booking.invoice.platformFee),
                traderVatAmount: money(job.booking.invoice.traderVatAmount),
                tax: money(job.booking.invoice.tax),
                totalAmount: money(job.booking.invoice.totalAmount),
                currencyCode: job.booking.invoice.currencyCode,
                payments: job.booking.invoice.payments.map((p) => ({
                  id: p.id,
                  transactionRef: p.transactionRef,
                  /** Stripe PaymentIntent id (`pi_…`) — null until Pay Now creates an intent. */
                  stripePaymentIntentId: p.stripePaymentIntentId,
                  /** Alias for admin UI — same value as stripePaymentIntentId. */
                  stripeTransactionId: p.stripePaymentIntentId,
                  amount: money(p.amount),
                  status: p.status,
                  method: p.method,
                  paidAt: p.paidAt,
                  createdAt: p.createdAt,
                  cardBrand: p.cardBrand,
                  cardLast4: p.cardLast4,
                  paymentMethod: p.method,
                  paymentMethodLabel: formatPaymentMethodLabel(p.method),
                  isKlarna: isKlarnaMethod(p.method),
                })),
              }
            : null,
          rating: job.booking.ratingReview
            ? {
                id: job.booking.ratingReview.id,
                stars: job.booking.ratingReview.stars,
                review: job.booking.ratingReview.review,
                createdAt: job.booking.ratingReview.createdAt,
              }
            : null,
        }
      : null,
    paymentRequests: job.paymentRequests.map((r) => ({
      id: r.id,
      type: r.type.replace(/_/g, ' '),
      status: r.status,
      description: r.description,
      serviceCharge: money(r.serviceCharge),
      materialsTotal: money(r.materialsTotal),
      siteVisitFee: money(r.siteVisitFee),
      platformFee: money(r.platformFee),
      vatAmount: money(r.vatAmount),
      totalAmount: money(r.totalAmount),
      currencyCode: r.currencyCode,
      paymentMethod: r.paymentMethod,
      paymentMethodLabel: formatPaymentMethodLabel(r.paymentMethod),
      isKlarna: isKlarnaMethod(r.paymentMethod),
      cardLast4: r.cardLast4,
      /** Stripe PaymentIntent id (`pi_…`) set when the customer pays (incl. PARTIAL). */
      stripePaymentIntentId: r.stripePaymentIntentId,
      /** Alias for admin UI — same value as stripePaymentIntentId. */
      stripeTransactionId: r.stripePaymentIntentId,
      paidAt: r.paidAt,
      createdAt: r.createdAt,
    })),
    /** Job-wise trader bank payout (manual admin installments). */
    traderPayout: {
      ...serializeJobPayoutBalance(traderPayoutBalance),
      installments: job.payouts.map((p) => ({
        id: p.id,
        payoutRef: `PO-${p.id.slice(0, 8).toUpperCase()}`,
        amount: money(p.amount),
        currencyCode: p.currencyCode,
        status: p.status,
        note: p.note ?? null,
        bankReference: p.bankReference ?? null,
        stripeTransferId: p.stripeTransferId,
        processedAt: p.processedAt,
        createdAt: p.createdAt,
      })),
    },
    payoutStatus: traderPayoutBalance.payoutStatus,
    totalPayable: traderPayoutBalance.totalPayable,
    amountPaid: traderPayoutBalance.amountPaid,
    remainingBalance: traderPayoutBalance.remainingBalance,
    eligibleForPayout: traderPayoutBalance.eligibleForPayout,
    disputes: job.disputes.map((d) => ({
      id: d.id,
      disputeRef: d.disputeRef,
      reason: d.reason,
      description: d.description,
      evidenceUrls: d.evidenceUrls,
      status: d.status,
      adminNote: d.adminNote,
      resolvedAt: d.resolvedAt,
      createdAt: d.createdAt,
    })),
  };
};

// ---------------------------------------------------------------------------
// Payments
// ---------------------------------------------------------------------------

export const getCustomerPaymentsStats = async (customerId: string) => {
  await assertCustomerExists(customerId);

  const [completed, pending, failed, refunded] = await Promise.all([
    prisma.payment.aggregate({
      _sum: { amount: true },
      _count: true,
      where: { userId: customerId, status: PaymentStatus.COMPLETED },
    }),
    prisma.payment.aggregate({
      _sum: { amount: true },
      _count: true,
      where: { userId: customerId, status: PaymentStatus.PENDING },
    }),
    prisma.payment.aggregate({
      _sum: { amount: true },
      _count: true,
      where: { userId: customerId, status: PaymentStatus.FAILED },
    }),
    prisma.refund.aggregate({
      _sum: { refundAmount: true },
      _count: true,
      where: { userId: customerId },
    }),
  ]);

  return {
    totalPaid: round2(money(completed._sum.amount)),
    paymentsCount: completed._count,
    pendingAmount: round2(money(pending._sum.amount)),
    pendingCount: pending._count,
    failedCount: failed._count,
    refundedAmount: round2(money(refunded._sum.refundAmount)),
    refundsCount: refunded._count,
    currencyCode: 'EUR',
  };
};

export const listCustomerPayments = async (
  customerId: string,
  filters: {
    page?: string;
    limit?: string;
    search?: string;
    status?: PaymentStatus;
    sortBy?: string;
    sortOrder?: 'asc' | 'desc';
    from?: string;
    to?: string;
  }
) => {
  await assertCustomerExists(customerId);

  const page = parsePage(filters.page);
  const limit = parseLimit(filters.limit);
  const skip = (page - 1) * limit;

  const where: Prisma.PaymentWhereInput = {
    userId: customerId,
    ...dateRangeFilter(filters.from, filters.to, 'createdAt'),
  };
  if (filters.status) where.status = filters.status;

  if (filters.search?.trim()) {
    const q = filters.search.trim();
    where.OR = [
      { transactionRef: { contains: q, mode: 'insensitive' } },
      { invoice: { invoiceNumber: { contains: q, mode: 'insensitive' } } },
      { invoice: { booking: { job: { jobRef: { contains: q, mode: 'insensitive' } } } } },
      { invoice: { paymentRequest: { job: { jobRef: { contains: q, mode: 'insensitive' } } } } },
      {
        invoice: {
          booking: { trader: { businessName: { contains: q, mode: 'insensitive' } } },
        },
      },
      {
        invoice: {
          paymentRequest: { trader: { businessName: { contains: q, mode: 'insensitive' } } },
        },
      },
    ];
  }

  const orderBy = detailOrderBy<Prisma.PaymentOrderByWithRelationInput>(filters, CUSTOMER_PAYMENT_SORT_MAP, 'createdAt');

  const [total, rows] = await Promise.all([
    prisma.payment.count({ where }),
    prisma.payment.findMany({
      where,
      skip,
      take: limit,
      orderBy,
      include: {
        invoice: {
          select: {
            id: true,
            invoiceNumber: true,
            totalAmount: true,
            currencyCode: true,
            status: true,
            booking: {
              select: {
                id: true,
                bookingRef: true,
                trader: {
                  select: {
                    id: true,
                    businessName: true,
                    user: { select: { fullName: true } },
                  },
                },
                job: { select: { id: true, jobRef: true, title: true } },
              },
            },
            paymentRequest: {
              select: {
                trader: {
                  select: {
                    id: true,
                    businessName: true,
                    user: { select: { fullName: true } },
                  },
                },
                job: {
                  select: {
                    id: true,
                    jobRef: true,
                    title: true,
                    booking: { select: { bookingRef: true } },
                  },
                },
              },
            },
          },
        },
      },
    }),
  ]);

  return {
    meta: { total, page, limit, totalPages: Math.ceil(total / limit) || 0 },
    payments: rows.map((p) => ({
      id: p.id,
      transactionRef: p.transactionRef,
      amount: money(p.amount),
      status: p.status,
      method: p.method,
      billingType: p.billingType,
      paidAt: p.paidAt,
      createdAt: p.createdAt,
      currencyCode: p.invoice?.currencyCode ?? 'EUR',
      invoice: p.invoice
        ? {
            id: p.invoice.id,
            invoiceNumber: p.invoice.invoiceNumber,
            totalAmount: money(p.invoice.totalAmount),
            status: p.invoice.status,
          }
        : null,
      ...paymentJobAndTrader(p.invoice),
    })),
  };
};

/** Trader payment-request invoices have no booking — job / trader come through the request. */
const paymentJobAndTrader = (
  invoice: {
    booking: {
      bookingRef: string | null;
      job: { id: string; jobRef: string | null; title: string };
      trader: { id: string; businessName: string | null; user: { fullName: string } | null };
    } | null;
    paymentRequest: {
      job: { id: string; jobRef: string | null; title: string; booking: { bookingRef: string | null } | null };
      trader: { id: string; businessName: string | null; user: { fullName: string } | null };
    } | null;
  } | null
) => {
  const booking = invoice?.booking ?? null;
  const request = invoice?.paymentRequest ?? null;
  const job = booking?.job ?? request?.job ?? null;
  const trader = booking?.trader ?? request?.trader ?? null;
  return {
    job: job ? { id: job.id, jobRef: job.jobRef, title: job.title } : null,
    trader: trader
      ? { id: trader.id, businessName: trader.businessName, fullName: trader.user?.fullName ?? null }
      : null,
    bookingRef: booking?.bookingRef ?? request?.job.booking?.bookingRef ?? null,
  };
};

export const listCustomerRefunds = async (
  customerId: string,
  filters: {
    page?: string;
    limit?: string;
    search?: string;
    sortBy?: string;
    sortOrder?: 'asc' | 'desc';
    from?: string;
    to?: string;
    status?: RefundStatus;
  }
) => {
  await assertCustomerExists(customerId);

  const page = parsePage(filters.page);
  const limit = parseLimit(filters.limit);
  const skip = (page - 1) * limit;

  const where: Prisma.RefundWhereInput = {
    userId: customerId,
    ...dateRangeFilter(filters.from, filters.to, 'createdAt'),
    ...(filters.status ? { status: filters.status } : {}),
  };

  if (filters.search?.trim()) {
    const q = filters.search.trim();
    where.OR = [
      { reason: { contains: q, mode: 'insensitive' } },
      ...( /^[0-9a-f-]{36}$/i.test(q) ? [{ id: q }] : []),
    ];
  }

  const orderBy = detailOrderBy<Prisma.RefundOrderByWithRelationInput>(filters, CUSTOMER_REFUND_SORT_MAP, 'createdAt');

  const [total, rows] = await Promise.all([
    prisma.refund.count({ where }),
    prisma.refund.findMany({
      where,
      skip,
      take: limit,
      orderBy,
      include: {
        payment: {
          select: {
            id: true,
            transactionRef: true,
            amount: true,
            method: true,
          },
        },
      },
    }),
  ]);

  return {
    meta: { total, page, limit, totalPages: Math.ceil(total / limit) || 0 },
    refunds: rows.map((r) => ({
      id: r.id,
      refundRef: r.refundRef,
      amount: money(r.refundAmount),
      originalAmount: money(r.originalAmount),
      currencyCode: r.currencyCode,
      status: r.status,
      reason: r.reason,
      processedAt: r.processedAt,
      createdAt: r.createdAt,
      payment: r.payment
        ? {
            id: r.payment.id,
            transactionRef: r.payment.transactionRef,
            amount: money(r.payment.amount),
            method: r.payment.method,
          }
        : null,
    })),
  };
};

// ---------------------------------------------------------------------------
// Offers / claims
// ---------------------------------------------------------------------------

export const getCustomerOffersStats = async (customerId: string) => {
  await assertCustomerExists(customerId);

  const [claimed, used, expired, cancelled] = await Promise.all([
    prisma.offerClaim.count({ where: { userId: customerId, status: OfferClaimStatus.CLAIMED } }),
    prisma.offerClaim.count({ where: { userId: customerId, status: OfferClaimStatus.USED } }),
    prisma.offerClaim.count({ where: { userId: customerId, status: OfferClaimStatus.EXPIRED } }),
    prisma.offerClaim.count({ where: { userId: customerId, status: OfferClaimStatus.CANCELLED } }),
  ]);

  return {
    total: claimed + used + expired + cancelled,
    claimed,
    used,
    expired,
    cancelled,
  };
};

export const listCustomerOffers = async (
  customerId: string,
  filters: {
    page?: string;
    limit?: string;
    search?: string;
    state?: string;
    status?: OfferClaimStatus;
    sortBy?: string;
    sortOrder?: 'asc' | 'desc';
    from?: string;
    to?: string;
  }
) => {
  await assertCustomerExists(customerId);

  const page = parsePage(filters.page);
  const limit = parseLimit(filters.limit);
  const skip = (page - 1) * limit;

  const where: Prisma.OfferClaimWhereInput = {
    userId: customerId,
    ...dateRangeFilter(filters.from, filters.to, 'claimedAt'),
  };

  const state = filters.state?.toUpperCase();
  if (filters.status) {
    where.status = filters.status;
  } else if (state && state !== 'ALL') {
    if (state === 'CLAIMED') where.status = OfferClaimStatus.CLAIMED;
    else if (state === 'USED') where.status = OfferClaimStatus.USED;
    else if (state === 'EXPIRED') where.status = OfferClaimStatus.EXPIRED;
    else if (state === 'CANCELLED') where.status = OfferClaimStatus.CANCELLED;
  }

  if (filters.search?.trim()) {
    const q = filters.search.trim();
    where.OR = [
      { offer: { title: { contains: q, mode: 'insensitive' } } },
      { offer: { offerCode: { contains: q, mode: 'insensitive' } } },
      { offer: { couponCode: { contains: q, mode: 'insensitive' } } },
    ];
  }

  const orderBy = detailOrderBy<Prisma.OfferClaimOrderByWithRelationInput>(filters, CUSTOMER_OFFER_SORT_MAP, 'claimedAt');

  const [total, rows] = await Promise.all([
    prisma.offerClaim.count({ where }),
    prisma.offerClaim.findMany({
      where,
      skip,
      take: limit,
      orderBy,
      include: {
        offer: {
          select: {
            id: true,
            offerCode: true,
            title: true,
            couponCode: true,
            discountType: true,
            discountValue: true,
            currencyCode: true,
            offerType: true,
            status: true,
            validFrom: true,
            validUntil: true,
            trader: {
              select: {
                id: true,
                businessName: true,
                user: { select: { fullName: true } },
              },
            },
          },
        },
        job: { select: { id: true, jobRef: true, title: true } },
      },
    }),
  ]);

  return {
    meta: { total, page, limit, totalPages: Math.ceil(total / limit) || 0 },
    offers: rows.map((c) => ({
      id: c.id,
      status: c.status,
      claimedAt: c.claimedAt,
      usedAt: c.usedAt,
      job: c.job,
      offer: c.offer
        ? {
            id: c.offer.id,
            offerCode: c.offer.offerCode,
            title: c.offer.title,
            couponCode: c.offer.couponCode,
            discountType: c.offer.discountType,
            discountValue: money(c.offer.discountValue),
            currencyCode: c.offer.currencyCode,
            offerType: c.offer.offerType,
            status: c.offer.status,
            validFrom: c.offer.validFrom,
            validUntil: c.offer.validUntil,
            trader: c.offer.trader
              ? {
                  id: c.offer.trader.id,
                  businessName: c.offer.trader.businessName,
                  fullName: c.offer.trader.user?.fullName ?? null,
                }
              : null,
          }
        : null,
    })),
  };
};

// ---------------------------------------------------------------------------
// Reviews
// ---------------------------------------------------------------------------

export const getCustomerReviewsStats = async (customerId: string) => {
  await assertCustomerExists(customerId);

  const reviews = await prisma.ratingReview.findMany({
    where: { customerId },
    select: { stars: true },
  });

  const distribution: Record<string, number> = { '1': 0, '2': 0, '3': 0, '4': 0, '5': 0 };
  let sum = 0;
  for (const r of reviews) {
    const key = String(r.stars);
    if (distribution[key] != null) distribution[key] += 1;
    sum += r.stars;
  }

  const total = reviews.length;
  return {
    average: total > 0 ? round2(sum / total) : 0,
    total,
    distribution,
  };
};

export const listCustomerReviews = async (
  customerId: string,
  filters: {
    page?: string;
    limit?: string;
    search?: string;
    stars?: string;
    sortBy?: string;
    sortOrder?: 'asc' | 'desc';
    from?: string;
    to?: string;
  }
) => {
  await assertCustomerExists(customerId);

  const page = parsePage(filters.page);
  const limit = parseLimit(filters.limit);
  const skip = (page - 1) * limit;

  const where: Prisma.RatingReviewWhereInput = {
    customerId,
    ...dateRangeFilter(filters.from, filters.to, 'createdAt'),
  };
  if (filters.stars) where.stars = Number(filters.stars);

  if (filters.search?.trim()) {
    const q = filters.search.trim();
    where.OR = [
      { review: { contains: q, mode: 'insensitive' } },
      { trader: { businessName: { contains: q, mode: 'insensitive' } } },
      { booking: { job: { jobRef: { contains: q, mode: 'insensitive' } } } },
      { booking: { job: { title: { contains: q, mode: 'insensitive' } } } },
    ];
  }

  const orderBy = detailOrderBy<Prisma.RatingReviewOrderByWithRelationInput>(filters, CUSTOMER_REVIEW_SORT_MAP, 'createdAt');

  const [total, rows] = await Promise.all([
    prisma.ratingReview.count({ where }),
    prisma.ratingReview.findMany({
      where,
      skip,
      take: limit,
      orderBy,
      include: {
        trader: {
          select: {
            id: true,
            businessName: true,
            traderCode: true,
            user: { select: { fullName: true, profilePhotoUrl: true } },
          },
        },
        booking: {
          select: {
            id: true,
            bookingRef: true,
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

  return {
    meta: { total, page, limit, totalPages: Math.ceil(total / limit) || 0 },
    reviews: rows.map((r) => ({
      id: r.id,
      stars: r.stars,
      review: r.review,
      createdAt: r.createdAt,
      trader: {
        id: r.trader.id,
        traderCode: r.trader.traderCode,
        businessName: r.trader.businessName,
        fullName: r.trader.user?.fullName ?? null,
        profilePhotoUrl: r.trader.user?.profilePhotoUrl ?? null,
      },
      bookingRef: r.booking.bookingRef,
      job: r.booking.job,
    })),
  };
};

// ---------------------------------------------------------------------------
// Notifications
// ---------------------------------------------------------------------------

export const listCustomerNotifications = async (
  customerId: string,
  filters: {
    page?: string;
    limit?: string;
    search?: string;
    read?: string;
    type?: string;
    sortBy?: string;
    sortOrder?: 'asc' | 'desc';
    from?: string;
    to?: string;
  }
) => {
  await assertCustomerExists(customerId);

  const page = parsePage(filters.page);
  const limit = parseLimit(filters.limit);
  const skip = (page - 1) * limit;

  const where: Prisma.NotificationWhereInput = {
    userId: customerId,
    ...dateRangeFilter(filters.from, filters.to, 'createdAt'),
  };
  if (filters.read === 'true') where.read = true;
  if (filters.read === 'false') where.read = false;
  if (filters.type) where.type = filters.type;

  if (filters.search?.trim()) {
    const q = filters.search.trim();
    where.OR = [{ type: { contains: q, mode: 'insensitive' } }];
  }

  const orderBy = detailOrderBy<Prisma.NotificationOrderByWithRelationInput>(filters, CUSTOMER_NOTIFICATION_SORT_MAP, 'createdAt');

  const [total, unreadCount, rows] = await Promise.all([
    prisma.notification.count({ where }),
    prisma.notification.count({ where: { userId: customerId, read: false } }),
    prisma.notification.findMany({
      where,
      skip,
      take: limit,
      orderBy,
    }),
  ]);

  return {
    meta: { total, page, limit, totalPages: Math.ceil(total / limit) || 0, unreadCount },
    notifications: rows.map((n) => ({
      id: n.id,
      type: n.type,
      payload: n.payload,
      read: n.read,
      createdAt: n.createdAt,
    })),
  };
};

export const markCustomerNotificationsRead = async (customerId: string) => {
  await assertCustomerExists(customerId);
  const result = await prisma.notification.updateMany({
    where: { userId: customerId, read: false },
    data: { read: true },
  });
  return { updatedCount: result.count };
};

// ---------------------------------------------------------------------------
// Activity (audit logs where subject is this customer)
// ---------------------------------------------------------------------------

export const listCustomerActivity = async (
  customerId: string,
  filters: {
    page?: string;
    limit?: string;
    search?: string;
    eventType?: string;
    sortBy?: string;
    sortOrder?: 'asc' | 'desc';
    from?: string;
    to?: string;
  }
) => {
  await assertCustomerExists(customerId);

  const page = parsePage(filters.page);
  const limit = parseLimit(filters.limit);
  const skip = (page - 1) * limit;

  const where: Prisma.AuditLogWhereInput = {
    OR: [
      { subjectType: 'USER', subjectId: customerId },
      { subjectType: 'User', subjectId: customerId },
      { subjectType: 'Customer', subjectId: customerId },
      { subjectType: 'customer', subjectId: customerId },
      { actorType: 'CUSTOMER', actorId: customerId },
    ],
    ...dateRangeFilter(filters.from, filters.to, 'createdAt'),
  };

  if (filters.eventType) where.eventType = filters.eventType;
  if (filters.search?.trim()) {
    const q = filters.search.trim();
    where.AND = [
      {
        OR: [
          { description: { contains: q, mode: 'insensitive' } },
          { eventType: { contains: q, mode: 'insensitive' } },
          { actorLabel: { contains: q, mode: 'insensitive' } },
        ],
      },
    ];
  }

  const [total, rows] = await Promise.all([
    prisma.auditLog.count({ where }),
    prisma.auditLog.findMany({
      where,
      skip,
      take: limit,
      orderBy: detailOrderBy<Prisma.AuditLogOrderByWithRelationInput>(filters, CUSTOMER_ACTIVITY_SORT_MAP, 'createdAt'),
    }),
  ]);

  return {
    meta: { total, page, limit, totalPages: Math.ceil(total / limit) || 0 },
    activity: rows.map((a) => ({
      id: a.id,
      eventType: a.eventType,
      actorType: a.actorType,
      actorId: a.actorId,
      actorLabel: a.actorLabel,
      subjectType: a.subjectType,
      subjectId: a.subjectId,
      description: a.description,
      createdAt: a.createdAt,
    })),
  };
};

// ---------------------------------------------------------------------------
// Chats — conversations grouped by job involving this customer
// ---------------------------------------------------------------------------

export const listCustomerChats = async (
  customerId: string,
  filters: {
    page?: string;
    limit?: string;
    search?: string;
    sortOrder?: 'asc' | 'desc';
  }
) => {
  await assertCustomerExists(customerId);

  const page = parsePage(filters.page);
  const limit = parseLimit(filters.limit);
  const skip = (page - 1) * limit;

  // Jobs owned by customer that have chat messages
  const jobsWithChat = await prisma.job.findMany({
    where: {
      customerId,
      chatMessages: { some: {} },
      ...(filters.search?.trim()
        ? {
            OR: [
              { jobRef: { contains: filters.search.trim(), mode: 'insensitive' } },
              { title: { contains: filters.search.trim(), mode: 'insensitive' } },
              {
                trader: {
                  businessName: { contains: filters.search.trim(), mode: 'insensitive' },
                },
              },
            ],
          }
        : {}),
    },
    select: {
      id: true,
      jobRef: true,
      title: true,
      status: true,
      trader: {
        select: {
          id: true,
          businessName: true,
          user: { select: { id: true, fullName: true, profilePhotoUrl: true } },
        },
      },
      chatMessages: {
        orderBy: { sentAt: 'desc' },
        take: 1,
        select: {
          id: true,
          message: true,
          sentAt: true,
          senderId: true,
        },
      },
      _count: { select: { chatMessages: true } },
    },
    orderBy: { updatedAt: 'desc' },
  });

  const total = jobsWithChat.length;
  const sliced = jobsWithChat.slice(skip, skip + limit);

  return {
    meta: { total, page, limit, totalPages: Math.ceil(total / limit) || 0 },
    conversations: sliced.map((j) => ({
      jobId: j.id,
      jobRef: j.jobRef,
      title: j.title,
      status: j.status,
      trader: j.trader
        ? {
            id: j.trader.id,
            businessName: j.trader.businessName,
            userId: j.trader.user?.id ?? null,
            fullName: j.trader.user?.fullName ?? null,
            profilePhotoUrl: j.trader.user?.profilePhotoUrl ?? null,
          }
        : null,
      lastMessage: j.chatMessages[0]
        ? {
            id: j.chatMessages[0].id,
            message: j.chatMessages[0].message,
            sentAt: j.chatMessages[0].sentAt,
            senderId: j.chatMessages[0].senderId,
          }
        : null,
      messagesCount: j._count.chatMessages,
    })),
  };
};

export const getCustomerChatThread = async (
  customerId: string,
  jobId: string,
  filters: { page?: string; limit?: string }
) => {
  await assertCustomerExists(customerId);
  return getAdminJobChatThread({ id: jobId, customerId }, filters, 'Job not found for this customer.');
};

/** Job chat history (oldest first) — shared by customer details and the global Jobs screen. */
export const getAdminJobChatThread = async (
  jobWhere: Prisma.JobWhereInput,
  filters: { page?: string | number; limit?: string | number },
  notFoundMessage = 'Job not found.'
) => {
  const job = await prisma.job.findFirst({
    where: jobWhere,
    select: {
      id: true,
      jobRef: true,
      title: true,
      customerId: true,
      customer: { select: { id: true, fullName: true, profilePhotoUrl: true } },
      trader: {
        select: {
          id: true,
          businessName: true,
          user: { select: { id: true, fullName: true, profilePhotoUrl: true } },
        },
      },
    },
  });
  if (!job) throw new NotFoundError(notFoundMessage);

  const page = parsePage(filters.page?.toString());
  const limit = parseLimit(filters.limit?.toString());
  const skip = (page - 1) * limit;

  const where: Prisma.ChatMessageWhereInput = { jobId: job.id };

  const [total, rows, traderSenders] = await Promise.all([
    prisma.chatMessage.count({ where }),
    prisma.chatMessage.findMany({
      where,
      skip,
      take: limit,
      orderBy: { sentAt: 'asc' },
      include: {
        sender: {
          select: {
            id: true,
            fullName: true,
            role: true,
            profilePhotoUrl: true,
          },
        },
      },
    }),
    prisma.chatMessage.groupBy({
      by: ['senderId'],
      where: { jobId: job.id, senderId: { not: job.customerId } },
      _count: { _all: true },
      _max: { sentAt: true },
    }),
  ]);

  const traderUsers = traderSenders.length
    ? await prisma.user.findMany({
        where: { id: { in: traderSenders.map((s) => s.senderId) } },
        select: {
          id: true,
          fullName: true,
          profilePhotoUrl: true,
          traderProfile: { select: { id: true, businessName: true } },
        },
      })
    : [];
  const traderUserById = new Map(traderUsers.map((u) => [u.id, u]));
  const traders = traderSenders
    .map((s) => {
      const user = traderUserById.get(s.senderId);
      return {
        traderId: user?.traderProfile?.id ?? null,
        userId: s.senderId,
        businessName: user?.traderProfile?.businessName ?? null,
        fullName: user?.fullName ?? null,
        profilePhotoUrl: user?.profilePhotoUrl ?? null,
        isAssigned: Boolean(job.trader && user?.traderProfile?.id === job.trader.id),
        messagesCount: s._count._all,
        lastMessageAt: s._max.sentAt,
      };
    })
    .sort((a, b) => (b.lastMessageAt?.getTime() ?? 0) - (a.lastMessageAt?.getTime() ?? 0));

  return {
    job: {
      id: job.id,
      jobRef: job.jobRef,
      title: job.title,
      customer: job.customer,
      trader: job.trader
        ? {
            id: job.trader.id,
            businessName: job.trader.businessName,
            userId: job.trader.user?.id ?? null,
            fullName: job.trader.user?.fullName ?? null,
            profilePhotoUrl: job.trader.user?.profilePhotoUrl ?? null,
          }
        : null,
    },
    traders,
    meta: { total, page, limit, totalPages: Math.ceil(total / limit) || 0 },
    messages: rows.map((m) => ({
      id: m.id,
      message: m.message,
      sentAt: m.sentAt,
      sender: m.sender,
      isFromCustomer: m.senderId === job.customerId,
    })),
  };
};
