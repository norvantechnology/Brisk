import { prisma } from '../../../config/database';
import { NotFoundError, ConflictError, BadRequestError } from '../../../utils/errors';
import { getStripe, toPaymentError } from '../../../services/stripe.service';
import {
  createStripeRefund,
  isStripeCharge,
  mapStripeRefundStatus,
  markInvoiceRefundedIfFull,
} from '../../../services/stripe-refunds.service';
import { emitRefundUpdated } from '../../../sockets/realtime';
import {
  CustomerQueryFilters,
  DeletionRequestQueryFilters,
  PaymentTransactionQueryFilters,
  InvoiceQueryFilters,
  RefundQueryFilters,
  CreateCustomerInput,
  UpdateCustomerInput,
  UpdateDeletionRequestInput,
} from './admin-customers.types';
import { ActorType, UserRole, UserStatus, DeletionRequestStatus, Prisma, User, PaymentMethod, RefundStatus } from '@prisma/client';
import bcrypt from 'bcryptjs';
import { serializeHistoricalMoney } from '../../../services/currency.service';
import { buildListOrderBy, compareValues, resolveSortDir, type SortDir } from '../../../utils/list-sort';
import { dateRangeWhere, numberRangeWhere } from '../../../utils/list-filters';
import { AuthenticatedAdminRequest } from '../../../middlewares/admin-auth.middleware';
import {
  maskAddressRecord,
  maskPropertyRecord,
  assertCanViewCustomerFullAddress,
  recordAddressAuditLog,
} from '../admin-customer-details/admin-customer-address-security';

const toHistoricalMoney = async (amount: number | { toString(): string }, currencyCode: string) =>
  serializeHistoricalMoney(amount, currencyCode);

type CustomerUser = User & {
  _count?: { jobs: number; bookings: number; payments: number };
  addresses?: unknown[];
  properties?: unknown[];
  accountDeletionRequest?: unknown;
};

/** Never expose passwordHash in admin customer API responses. */
const formatCustomerResponse = (user: CustomerUser, extras: Record<string, unknown> = {}) => {
  const { passwordHash: _passwordHash, ...safeUser } = user;
  void _passwordHash;

  return {
    ...safeUser,
    primaryPhone: user.mobileNumber,
    phoneVerified: user.mobileVerified,
    ...extras,
  };
};

// ==========================================
// CUSTOMERS DIRECTORY SERVICES (Screenshot 1 & 2)
// ==========================================

export const getCustomerDirectoryStats = async () => {
  const now = new Date();
  const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);

  const [totalCustomers, activeCustomers, inactiveOrBlocked, newThisMonth] = await Promise.all([
    prisma.user.count({ where: { role: UserRole.CUSTOMER } }),
    prisma.user.count({ where: { role: UserRole.CUSTOMER, status: UserStatus.ACTIVE } }),
    prisma.user.count({
      where: {
        role: UserRole.CUSTOMER,
        status: { in: [UserStatus.INACTIVE, UserStatus.BLOCKED, UserStatus.SUSPENDED] },
      },
    }),
    prisma.user.count({
      where: {
        role: UserRole.CUSTOMER,
        createdAt: { gte: startOfMonth },
      },
    }),
  ]);

  // Aggregate payment totals for revenue metrics
  const totalRevenueAgg = await prisma.payment.aggregate({
    _sum: { amount: true },
    _avg: { amount: true },
    where: { status: 'COMPLETED' },
  });

  return {
    totalCustomers,
    activeCustomers,
    inactiveOrBlocked,
    newThisMonth,
    totalRevenue: totalRevenueAgg._sum.amount ? Number(totalRevenueAgg._sum.amount) : 0,
    avgOrderValue: totalRevenueAgg._avg.amount ? Number(totalRevenueAgg._avg.amount) : 0,
  };
};

const nullsLast = (sort: SortDir) => ({ sort, nulls: 'last' as const });

const CUSTOMER_SORT_MAP: Record<string, (dir: SortDir) => Prisma.UserOrderByWithRelationInput> = {
  customerCode: (dir) => ({ customerCode: nullsLast(dir) }),
  fullName: (dir) => ({ fullName: dir }),
  email: (dir) => ({ email: dir }),
  mobileNumber: (dir) => ({ mobileNumber: dir }),
  city: (dir) => ({ city: nullsLast(dir) }),
  country: (dir) => ({ country: nullsLast(dir) }),
  totalOrders: (dir) => ({ jobs: { _count: dir } }),
  status: (dir) => ({ status: dir }),
  emailVerified: (dir) => ({ emailVerified: dir }),
  mobileVerified: (dir) => ({ mobileVerified: dir }),
  joinedAt: (dir) => ({ createdAt: dir }),
};

export const listCustomers = async (filters: CustomerQueryFilters) => {
  const page = Math.max(1, Number(filters.page) || 1);
  const limit = Math.max(1, Math.min(100, Number(filters.limit) || 10));
  const skip = (page - 1) * limit;

  const where: Prisma.UserWhereInput = {
    role: UserRole.CUSTOMER,
  };

  if (filters.search) {
    const search = filters.search.trim();
    where.OR = [
      { fullName: { contains: search, mode: 'insensitive' } },
      { email: { contains: search, mode: 'insensitive' } },
      { mobileNumber: { contains: search, mode: 'insensitive' } },
      { customerCode: { contains: search, mode: 'insensitive' } },
    ];
  }

  if (filters.status) {
    where.status = filters.status;
  }

  if (filters.country) {
    where.country = { contains: filters.country, mode: 'insensitive' };
  }

  if (filters.city) {
    where.city = { contains: filters.city, mode: 'insensitive' };
  }
  if (filters.emailVerified !== undefined) where.emailVerified = filters.emailVerified;
  if (filters.mobileVerified !== undefined) where.mobileVerified = filters.mobileVerified;
  const joined = dateRangeWhere(filters.joinedFrom, filters.joinedTo);
  if (joined) where.createdAt = joined;

  const include = { _count: { select: { jobs: true, payments: true } } } as const;
  let users: Prisma.UserGetPayload<{ include: typeof include }>[];
  let total: number;

  if (filters.sortBy === 'totalSpent') {
    const dir = resolveSortDir(filters.sortOrder);
    const ids = (await prisma.user.findMany({ where, select: { id: true } })).map((u) => u.id);
    const spent = await prisma.payment.groupBy({
      by: ['userId'],
      where: { userId: { in: ids }, status: 'COMPLETED' },
      _sum: { amount: true },
    });
    const spentById = new Map(spent.map((s) => [s.userId, Number(s._sum.amount ?? 0)]));
    const ranked = ids
      .sort((a, b) => compareValues(spentById.get(a) ?? 0, spentById.get(b) ?? 0, dir) || a.localeCompare(b))
      .slice(skip, skip + limit);
    total = ids.length;
    const rows = await prisma.user.findMany({ where: { id: { in: ranked } }, include });
    const byId = new Map(rows.map((r) => [r.id, r]));
    users = ranked.map((id) => byId.get(id)).filter((u): u is (typeof rows)[number] => Boolean(u));
  } else {
    [total, users] = await Promise.all([
      prisma.user.count({ where }),
      prisma.user.findMany({
        where,
        skip,
        take: limit,
        orderBy: buildListOrderBy<Prisma.UserOrderByWithRelationInput>(
          filters.sortBy,
          filters.sortOrder,
          CUSTOMER_SORT_MAP,
          { sortBy: 'joinedAt', sortOrder: 'desc' },
          { id: 'asc' }
        ),
        include,
      }),
    ]);
  }

  const formattedCustomers = await Promise.all(
    users.map(async (u) => {
      // Calculate total spent by customer
      const spentAgg = await prisma.payment.aggregate({
        _sum: { amount: true },
        where: { userId: u.id, status: 'COMPLETED' },
      });

      return {
        id: u.id,
        customerCode: u.customerCode || `CUST-${u.id.substring(0, 4).toUpperCase()}`,
        fullName: u.fullName,
        email: u.email,
        mobileNumber: u.mobileNumber,
        alternatePhone: u.alternatePhone,
        profilePhotoUrl: u.profilePhotoUrl,
        location: {
          city: u.city || null,
          country: u.country || null,
        },
        totalOrders: u._count.jobs,
        totalSpent: spentAgg._sum.amount ? Number(spentAgg._sum.amount) : 0,
        status: u.status,
        mobileVerified: u.mobileVerified,
        emailVerified: u.emailVerified,
        preferredLanguage: u.preferredLanguage,
        preferredTimeSlot: u.preferredTimeSlot,
        joinedAt: u.createdAt,
      };
    })
  );

  return {
    meta: {
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
    },
    customers: formattedCustomers,
  };
};

export const getCustomerById = async (
  id: string,
  options?: {
    unmask?: boolean | string;
    adminUser?: AuthenticatedAdminRequest['adminUser'];
  }
) => {
  const user = await prisma.user.findFirst({
    where: { id, role: UserRole.CUSTOMER },
    include: {
      addresses: true,
      properties: true,
      accountDeletionRequest: true,
      _count: {
        select: {
          jobs: true,
          bookings: true,
          payments: true,
        },
      },
    },
  });

  if (!user) {
    throw new NotFoundError('Customer not found.');
  }

  const shouldUnmask = options?.unmask === true || options?.unmask === 'true';
  if (shouldUnmask) {
    assertCanViewCustomerFullAddress(options?.adminUser);
    await recordAddressAuditLog({
      adminUser: options!.adminUser!,
      eventType: 'CUSTOMER_ADDRESS_VIEWED',
      customerId: id,
      subjectType: 'CUSTOMER',
      subjectId: id,
      description: `Admin ${options!.adminUser!.fullName} (${options!.adminUser!.role}) viewed unmasked customer profile (addresses/properties) for customer ${id}`,
    });
  }

  // Calculate total spent
  const spentAgg = await prisma.payment.aggregate({
    _sum: { amount: true },
    where: { userId: user.id, status: 'COMPLETED' },
  });

  const addresses = (user.addresses || []).map((a) =>
    shouldUnmask ? { ...a, isMasked: false } : maskAddressRecord({ ...a, isMasked: false })
  );
  const properties = (user.properties || []).map((p) =>
    shouldUnmask ? { ...p, isMasked: false } : maskPropertyRecord({ ...p, isMasked: false })
  );

  return formatCustomerResponse(user, {
    customerCode: user.customerCode || `CUST-${user.id.substring(0, 4).toUpperCase()}`,
    totalOrders: user._count.jobs,
    totalBookings: user._count.bookings,
    totalSpent: spentAgg._sum.amount ? Number(spentAgg._sum.amount) : 0,
    addresses,
    properties,
    isAddressMasked: !shouldUnmask,
  });
};

export const revealCustomerProfileAddress = async (
  id: string,
  adminUser?: AuthenticatedAdminRequest['adminUser']
) => {
  assertCanViewCustomerFullAddress(adminUser);
  return getCustomerById(id, { unmask: true, adminUser });
};

export const createCustomer = async (adminId: string, adminLabel: string, input: CreateCustomerInput) => {
  const existingEmail = await prisma.user.findUnique({ where: { email: input.email } });
  if (existingEmail) {
    throw new ConflictError('Customer email already exists.');
  }

  const existingMobile = await prisma.user.findUnique({ where: { mobileNumber: input.primaryPhone } });
  if (existingMobile) {
    throw new ConflictError('Customer primary phone number already exists.');
  }

  const passwordHash = await bcrypt.hash('Password1!', 10);
  const count = await prisma.user.count({ where: { role: UserRole.CUSTOMER } });
  const customerCode = `CUST-${(count + 1001).toString()}`;

  const customer = await prisma.user.create({
    data: {
      customerCode,
      fullName: input.fullName,
      email: input.email,
      mobileNumber: input.primaryPhone,
      alternatePhone: input.alternatePhone,
      profilePhotoUrl: input.profilePhotoUrl,
      passwordHash,
      role: UserRole.CUSTOMER,
      status: input.status || UserStatus.ACTIVE,
      emailVerified: input.emailVerified ?? false,
      mobileVerified: input.phoneVerified ?? false,
      preferredLanguage: input.preferredLanguage || 'English (UK)',
      preferredTimeSlot: input.preferredTimeSlot || 'Morning (09:00 - 12:00)',
      preferredCurrency: input.preferredCurrency || 'EUR',
      emailNotifications: input.emailNotifications ?? true,
      smsAlerts: input.smsAlerts ?? true,
      promoNotifications: input.promoNotifications ?? false,
    },
  });

  await prisma.auditLog.create({
    data: {
      eventType: 'CUSTOMER_CREATED',
      actorType: ActorType.ADMIN,
      actorId: adminId,
      actorLabel: adminLabel,
      subjectType: 'User',
      subjectId: customer.id,
      description: `Created Customer Profile: "${customer.fullName}" (${customer.customerCode}).`,
    },
  });

  return formatCustomerResponse(customer);
};

export const updateCustomer = async (
  adminId: string,
  adminLabel: string,
  id: string,
  input: UpdateCustomerInput
) => {
  const existing = await prisma.user.findFirst({ where: { id, role: UserRole.CUSTOMER } });
  if (!existing) {
    throw new NotFoundError('Customer not found.');
  }

  if (input.email && input.email !== existing.email) {
    const emailTaken = await prisma.user.findUnique({ where: { email: input.email } });
    if (emailTaken) {
      throw new ConflictError('Customer email already exists.');
    }
  }

  if (input.primaryPhone && input.primaryPhone !== existing.mobileNumber) {
    const phoneTaken = await prisma.user.findUnique({ where: { mobileNumber: input.primaryPhone } });
    if (phoneTaken) {
      throw new ConflictError('Customer primary phone number already exists.');
    }
  }

  const updatedCustomer = await prisma.user.update({
    where: { id },
    data: {
      fullName: input.fullName,
      email: input.email,
      mobileNumber: input.primaryPhone,
      alternatePhone: input.alternatePhone,
      profilePhotoUrl: input.profilePhotoUrl,
      status: input.status,
      emailVerified: input.emailVerified,
      mobileVerified: input.phoneVerified,
      preferredLanguage: input.preferredLanguage,
      preferredTimeSlot: input.preferredTimeSlot,
      preferredCurrency: input.preferredCurrency,
      emailNotifications: input.emailNotifications,
      smsAlerts: input.smsAlerts,
      promoNotifications: input.promoNotifications,
    },
  });

  await prisma.auditLog.create({
    data: {
      eventType: 'CUSTOMER_UPDATED',
      actorType: ActorType.ADMIN,
      actorId: adminId,
      actorLabel: adminLabel,
      subjectType: 'User',
      subjectId: id,
      description: `Updated Customer Profile: "${updatedCustomer.fullName}".`,
    },
  });

  return formatCustomerResponse(updatedCustomer);
};

export const deleteCustomer = async (adminId: string, adminLabel: string, id: string) => {
  const user = await prisma.user.findFirst({ where: { id, role: UserRole.CUSTOMER } });
  if (!user) {
    throw new NotFoundError('Customer not found.');
  }

  await prisma.user.delete({ where: { id } });

  await prisma.auditLog.create({
    data: {
      eventType: 'CUSTOMER_DELETED',
      actorType: ActorType.ADMIN,
      actorId: adminId,
      actorLabel: adminLabel,
      subjectType: 'User',
      subjectId: id,
      description: `Deleted User Profile: "${user.fullName}" (${user.role}).`,
    },
  });
};

// ==========================================
// ACCOUNT DELETION REQUESTS SERVICES (Screenshot 4 & 5)
// ==========================================

export const getDeletionRequestStats = async () => {
  const [pendingRequests, underReview, approvedQueue, completedDeletions] = await Promise.all([
    prisma.accountDeletionRequest.count({ where: { status: DeletionRequestStatus.PENDING } }),
    prisma.accountDeletionRequest.count({ where: { status: DeletionRequestStatus.UNDER_REVIEW } }),
    prisma.accountDeletionRequest.count({ where: { status: DeletionRequestStatus.APPROVED } }),
    prisma.accountDeletionRequest.count({ where: { status: DeletionRequestStatus.COMPLETED } }),
  ]);

  return {
    pendingRequests,
    underReview,
    approvedQueue,
    completedDeletions,
  };
};

const DELETION_REQUEST_SORT_MAP: Record<string, (dir: SortDir) => Prisma.AccountDeletionRequestOrderByWithRelationInput> = {
  requestRef: (dir) => ({ requestRef: nullsLast(dir) }),
  customerName: (dir) => ({ user: { fullName: dir } }),
  email: (dir) => ({ user: { email: dir } }),
  phone: (dir) => ({ user: { mobileNumber: dir } }),
  reason: (dir) => ({ reason: nullsLast(dir) }),
  requestedAt: (dir) => ({ requestedAt: dir }),
  status: (dir) => ({ status: dir }),
  reviewedBy: (dir) => ({ reviewedByLabel: nullsLast(dir) }),
};

export const listDeletionRequests = async (filters: DeletionRequestQueryFilters) => {
  const page = Math.max(1, Number(filters.page) || 1);
  const limit = Math.max(1, Math.min(100, Number(filters.limit) || 10));
  const skip = (page - 1) * limit;

  const where: Prisma.AccountDeletionRequestWhereInput = {};

  if (filters.search) {
    const search = filters.search.trim();
    where.OR = [
      { requestRef: { contains: search, mode: 'insensitive' } },
      { reason: { contains: search, mode: 'insensitive' } },
      { user: { fullName: { contains: search, mode: 'insensitive' } } },
      { user: { email: { contains: search, mode: 'insensitive' } } },
      { user: { mobileNumber: { contains: search, mode: 'insensitive' } } },
    ];
  }

  if (filters.status) {
    where.status = filters.status;
  }

  if (filters.reason) {
    where.reason = { contains: filters.reason, mode: 'insensitive' };
  }

  const requestedAt = dateRangeWhere(filters.from, filters.to);
  if (requestedAt) where.requestedAt = requestedAt;

  const orderBy = buildListOrderBy<Prisma.AccountDeletionRequestOrderByWithRelationInput>(
    filters.sortBy,
    filters.sortOrder,
    DELETION_REQUEST_SORT_MAP,
    { sortBy: 'requestedAt', sortOrder: filters.sort === 'oldest' ? 'asc' : 'desc' },
    { id: 'asc' }
  );

  const [total, requests] = await Promise.all([
    prisma.accountDeletionRequest.count({ where }),
    prisma.accountDeletionRequest.findMany({
      where,
      skip,
      take: limit,
      orderBy,
    }),
  ]);

  const userIds = [...new Set(requests.map((r) => r.userId))];
  const users = await prisma.user.findMany({
    where: { id: { in: userIds } },
    select: {
      id: true,
      customerCode: true,
      fullName: true,
      email: true,
      mobileNumber: true,
      profilePhotoUrl: true,
    },
  });
  const usersById = new Map(users.map((user) => [user.id, user]));

  const formattedRequests = requests.flatMap((req) => {
    const user = usersById.get(req.userId);
    if (!user) {
      return [];
    }

    return [
      {
        id: req.id,
        requestRef: req.requestRef || `DEL-${req.id.substring(0, 5).toUpperCase()}`,
        customer: {
          id: user.id,
          customerCode: user.customerCode || `CUST-${user.id.substring(0, 3).toUpperCase()}`,
          fullName: user.fullName,
          profilePhotoUrl: user.profilePhotoUrl,
        },
        email: user.email,
        phone: user.mobileNumber,
        reason: req.reason || null,
        requestedAt: req.requestedAt,
        status: req.status,
        adminNote: req.adminNote,
        adminNotes: req.adminNote,
        rejectionReason: req.status === DeletionRequestStatus.REJECTED ? req.adminNote : null,
        reviewedByLabel: req.reviewedByLabel || '—',
      },
    ];
  });

  return {
    meta: {
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
    },
    requests: formattedRequests,
  };
};

export const getDeletionRequestById = async (id: string) => {
  const req = await prisma.accountDeletionRequest.findUnique({
    where: { id },
    include: {
      user: {
        include: {
          addresses: true,
          _count: {
            select: {
              jobs: true,
              bookings: true,
              payments: true,
            },
          },
        },
      },
    },
  });

  if (!req) {
    throw new NotFoundError('Account deletion request not found.');
  }

  return {
    id: req.id,
    requestRef: req.requestRef || `DEL-${req.id.substring(0, 5).toUpperCase()}`,
    status: req.status,
    requestedAt: req.requestedAt,
    reason: req.reason,
    additionalComments: req.additionalComments,
    adminNote: req.adminNote,
    adminNotes: req.adminNote,
    rejectionReason: req.status === DeletionRequestStatus.REJECTED ? req.adminNote : null,
    reviewedByLabel: req.reviewedByLabel,
    customer: {
      id: req.user.id,
      customerCode: req.user.customerCode || `CUST-${req.user.id.substring(0, 3).toUpperCase()}`,
      fullName: req.user.fullName,
      email: req.user.email,
      mobileNumber: req.user.mobileNumber,
      profilePhotoUrl: req.user.profilePhotoUrl,
      joinedAt: req.user.createdAt,
      status: req.user.status,
    },
    customerActivityContext: {
      totalJobs: req.user._count.jobs,
      totalBookings: req.user._count.bookings,
      offersUsed: 2,
      savedAddresses: req.user.addresses.length,
    },
    timeline: [
      {
        event: 'REQUEST SUBMITTED',
        performedBy: `Customer (${req.user.fullName})`,
        timestamp: req.requestedAt,
        details: 'Account deletion request submitted from Mobile App',
      },
    ],
  };
};

export const updateDeletionRequestStatus = async (
  adminId: string,
  adminLabel: string,
  id: string,
  input: UpdateDeletionRequestInput
) => {
  const req = await prisma.accountDeletionRequest.findUnique({
    where: { id },
    include: { user: true },
  });

  if (!req) {
    throw new NotFoundError('Account deletion request not found.');
  }

  // Update deletion request status
  const updatedReq = await prisma.accountDeletionRequest.update({
    where: { id },
    data: {
      status: input.status,
      ...(input.notes !== undefined ? { adminNote: input.notes || null } : {}),
      reviewedById: adminId,
      reviewedByLabel: adminLabel,
      processedAt: input.status === DeletionRequestStatus.COMPLETED ? new Date() : undefined,
    },
  });

  // Request was rejected: the account was deactivated when the customer requested deletion,
  // so reactivate it. Only INACTIVE users are touched (BLOCKED / SUSPENDED stay as they are).
  if (input.status === DeletionRequestStatus.REJECTED) {
    await prisma.user.updateMany({
      where: { id: req.userId, status: UserStatus.INACTIVE },
      data: { status: UserStatus.ACTIVE },
    });
  }

  // If status is COMPLETED, perform GDPR anonymization per docs/Brisk.md §13.4.2
  if (input.status === DeletionRequestStatus.COMPLETED) {
    await prisma.user.update({
      where: { id: req.userId },
      data: {
        fullName: 'Deleted Customer',
        email: `deleted-cus-${req.userId.substring(0, 5)}@anonymized.brisk.internal`,
        mobileNumber: `+00${Math.floor(1000000000 + Math.random() * 9000000000)}`,
        status: UserStatus.INACTIVE,
        mobileVerified: false,
        emailVerified: false,
      },
    });
  }

  await prisma.auditLog.create({
    data: {
      eventType: 'DELETION_REQUEST_UPDATED',
      actorType: ActorType.ADMIN,
      actorId: adminId,
      actorLabel: adminLabel,
      subjectType: 'AccountDeletionRequest',
      subjectId: id,
      description: `Updated Deletion Request "${updatedReq.requestRef}" status to "${input.status}".`,
    },
  });

  return updatedReq;
};

// ==========================================
// CUSTOMER PAYMENT & BILLING MANAGEMENT SERVICES (Screenshots 1, 2, 3, 4, 5)
// ==========================================

export const getCustomerPaymentHeaderStats = async () => {
  const [pendingPaymentsCount, pendingRefundsAgg, lastPayment] = await Promise.all([
    prisma.payment.count({ where: { status: 'PENDING' } }),
    prisma.refund.aggregate({
      _sum: { refundAmount: true },
      where: { status: 'PENDING' },
    }),
    prisma.payment.findFirst({
      where: { status: 'COMPLETED' },
      orderBy: { paidAt: 'desc' },
      select: { paidAt: true },
    }),
  ]);

  return {
    availableCash: 0,
    defaultMethod: null,
    pendingPaymentsCount,
    pendingRefundsAmount: pendingRefundsAgg._sum.refundAmount ? Number(pendingRefundsAgg._sum.refundAmount) : 0,
    lastPaymentDate: lastPayment?.paidAt ? lastPayment.paidAt.toISOString().split('T')[0] : null,
  };
};

const invoiceBookingInclude = {
  job: { include: { category: true } },
  customer: { include: { addresses: true } },
  trader: { include: { user: true } },
} satisfies Prisma.BookingInclude;

/** Trader payment-request invoices have no booking — job / trader / customer come through the request. */
const invoiceRelationsInclude = {
  booking: { include: invoiceBookingInclude },
  paymentRequest: {
    include: {
      job: {
        include: {
          category: true,
          customer: { include: { addresses: true } },
          booking: { select: { bookingRef: true, scheduledDate: true, status: true } },
        },
      },
      trader: { include: { user: true } },
    },
  },
} satisfies Prisma.InvoiceInclude;

type InvoiceWithRelations = Prisma.InvoiceGetPayload<{ include: typeof invoiceRelationsInclude }>;

const resolveInvoiceRelations = (invoice: InvoiceWithRelations | null | undefined) => {
  const booking = invoice?.booking ?? null;
  const request = invoice?.paymentRequest ?? null;
  const requestBooking = request?.job.booking ?? null;
  return {
    job: booking?.job ?? request?.job ?? null,
    customer: booking?.customer ?? request?.job.customer ?? null,
    trader: booking?.trader ?? request?.trader ?? null,
    bookingRef: booking?.bookingRef ?? requestBooking?.bookingRef ?? null,
    bookingDate: booking?.scheduledDate ?? requestBooking?.scheduledDate ?? null,
    bookingStatus: booking?.status ?? requestBooking?.status ?? null,
  };
};

/** Invoice filter by trader / customer / category across booking and payment-request invoices. */
const invoiceOwnerWhere = (filter: {
  traderId?: string;
  customerId?: string;
  categoryId?: string;
}): Prisma.InvoiceWhereInput => ({
  OR: [
    {
      booking: {
        ...(filter.traderId ? { traderId: filter.traderId } : {}),
        ...(filter.customerId ? { customerId: filter.customerId } : {}),
        ...(filter.categoryId ? { job: { categoryId: filter.categoryId } } : {}),
      },
    },
    {
      paymentRequest: {
        ...(filter.traderId ? { traderId: filter.traderId } : {}),
        ...(filter.customerId ? { customerId: filter.customerId } : {}),
        ...(filter.categoryId ? { job: { categoryId: filter.categoryId } } : {}),
      },
    },
  ],
});

const TRANSACTION_SORT_MAP: Record<string, (dir: SortDir) => Prisma.PaymentOrderByWithRelationInput | Prisma.PaymentOrderByWithRelationInput[]> = {
  createdAt: (dir) => ({ createdAt: dir }),
  transactionRef: (dir) => ({ transactionRef: nullsLast(dir) }),
  date: (dir) => [{ paidAt: nullsLast(dir) }, { createdAt: dir }],
  customerName: (dir) => ({ user: { fullName: dir } }),
  jobTitle: (dir) => ({ invoice: { booking: { job: { title: dir } } } }),
  bookingRef: (dir) => ({ invoice: { booking: { bookingRef: nullsLast(dir) } } }),
  categoryName: (dir) => ({ invoice: { booking: { job: { category: { name: dir } } } } }),
  traderName: (dir) => ({ invoice: { booking: { trader: { user: { fullName: dir } } } } }),
  serviceCharge: (dir) => ({ serviceCharge: nullsLast(dir) }),
  discount: (dir) => ({ discountAmount: nullsLast(dir) }),
  fee: (dir) => ({ feeAmount: nullsLast(dir) }),
  totalPaid: (dir) => ({ amount: dir }),
  paymentMethod: (dir) => ({ method: dir }),
  status: (dir) => ({ status: dir }),
};

export const listPaymentTransactions = async (filters: PaymentTransactionQueryFilters) => {
  const page = Math.max(1, Number(filters.page) || 1);
  const limit = Math.max(1, Math.min(100, Number(filters.limit) || 10));
  const skip = (page - 1) * limit;

  const where: Prisma.PaymentWhereInput = {};

  if (filters.search) {
    const search = filters.search.trim();
    where.OR = [
      { transactionRef: { contains: search, mode: 'insensitive' } },
      { user: { fullName: { contains: search, mode: 'insensitive' } } },
      { user: { customerCode: { contains: search, mode: 'insensitive' } } },
    ];
  }

  if (filters.status) {
    where.status = filters.status;
  }

  if (filters.method) {
    where.method = filters.method as PaymentMethod;
  }

  if (filters.customerId) where.userId = filters.customerId;
  if (filters.traderId || filters.categoryId) {
    where.invoice = invoiceOwnerWhere({ traderId: filters.traderId, categoryId: filters.categoryId });
  }
  const createdAt = dateRangeWhere(filters.from, filters.to);
  if (createdAt) where.createdAt = createdAt;
  const amount = numberRangeWhere(filters.minAmount, filters.maxAmount);
  if (amount) where.amount = amount;

  const orderBy = buildListOrderBy<Prisma.PaymentOrderByWithRelationInput>(
    filters.sortBy,
    filters.sortOrder,
    TRANSACTION_SORT_MAP,
    { sortBy: 'createdAt', sortOrder: filters.sort === 'oldest' ? 'asc' : 'desc' },
    { id: 'asc' }
  );

  const [total, payments] = await Promise.all([
    prisma.payment.count({ where }),
    prisma.payment.findMany({
      where,
      skip,
      take: limit,
      orderBy,
      include: {
        user: {
          select: {
            id: true,
            customerCode: true,
            fullName: true,
          },
        },
        invoice: { include: invoiceRelationsInclude },
      },
    }),
  ]);

  const formattedTransactions = await Promise.all(
    payments.map(async (p) => {
      const { job, trader, bookingRef } = resolveInvoiceRelations(p.invoice);
      const traderUser = trader?.user;
      const currencyCode = p.currencyCode;

      return {
        id: p.id,
        transactionRef: p.transactionRef || `TXN-${p.id.substring(0, 8).toUpperCase()}`,
        date: p.paidAt || p.createdAt,
        currencyCode,
        customer: {
          id: p.user.id,
          customerCode: p.user.customerCode || `cust-${p.user.id.substring(0, 3)}`,
          fullName: p.user.fullName,
        },
        jobBooking: {
          title: job?.title ?? null,
          bookingRef,
          categoryName: job?.category?.name ?? null,
        },
        trader: trader
          ? {
              id: trader.id,
              fullName: traderUser?.fullName ?? null,
              traderCode: trader.traderCode ?? null,
            }
          : null,
        serviceCharge: p.serviceCharge ? Number(p.serviceCharge) : 0,
        serviceChargeMoney: await toHistoricalMoney(p.serviceCharge ?? 0, currencyCode),
        feeOffer: {
          discount: p.discountAmount ? Number(p.discountAmount) : 0,
          fee: p.feeAmount ? Number(p.feeAmount) : 0,
        },
        totalPaid: Number(p.amount),
        totalPaidMoney: await toHistoricalMoney(p.amount, currencyCode),
        paymentMethod: {
          method: p.method,
          brand: p.cardBrand ?? null,
          last4: p.cardLast4 ?? null,
        },
        status: p.status,
      };
    })
  );

  return {
    meta: {
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
    },
    transactions: formattedTransactions,
  };
};

export const getTransactionById = async (id: string) => {
  const p = await prisma.payment.findUnique({
    where: { id },
    include: {
      user: {
        include: { addresses: true },
      },
      invoice: { include: invoiceRelationsInclude },
    },
  });

  if (!p) {
    throw new NotFoundError('Payment transaction not found.');
  }

  const { job, trader, bookingRef, bookingDate, bookingStatus } = resolveInvoiceRelations(p.invoice);
  const traderUser = trader?.user;
  const primaryAddress = p.user.addresses.find((a) => a.isDefault) || p.user.addresses[0];

  const currencyCode = p.currencyCode;

  return {
    id: p.id,
    transactionRef: p.transactionRef || `TXN-${p.id.substring(0, 8).toUpperCase()}`,
    paymentStatus: p.status,
    currencyCode,
    totalAmountPaid: Number(p.amount),
    totalAmountPaidMoney: await toHistoricalMoney(p.amount, currencyCode),
    paymentMethod: p.cardBrand && p.cardLast4 ? `${p.cardBrand} ****${p.cardLast4}` : p.method,
    transactionDate: p.paidAt || p.createdAt,
    jobBookingInfo: {
      title: job?.title ?? null,
      jobRef: bookingRef,
      categoryName: job?.category?.name ?? null,
      customerName: p.user.fullName,
      traderName: traderUser?.fullName ?? null,
      bookingDate: bookingDate ? bookingDate.toISOString().split('T')[0] : null,
      jobStatus: bookingStatus,
    },
    paymentAmountBreakdown: {
      serviceCharge: p.serviceCharge ? Number(p.serviceCharge) : 0,
      serviceChargeMoney: await toHistoricalMoney(p.serviceCharge ?? 0, currencyCode),
      platformFee: p.feeAmount ? Number(p.feeAmount) : 0,
      totalAmountPaid: Number(p.amount),
      totalAmountPaidMoney: await toHistoricalMoney(p.amount, currencyCode),
    },
    individualBillingAddress: primaryAddress
      ? {
          fullName: p.user.fullName,
          addressLine: `${primaryAddress.addressLine1}, ${primaryAddress.city}, ${primaryAddress.eircode || ''}, ${primaryAddress.country}`,
        }
      : null,
    invoiceRef: p.invoice?.invoiceNumber ?? null,
    invoiceId: p.invoiceId,
  };
};

const INVOICE_SORT_MAP: Record<string, (dir: SortDir) => Prisma.InvoiceOrderByWithRelationInput> = {
  invoiceNumber: (dir) => ({ invoiceNumber: nullsLast(dir) }),
  customerName: (dir) => ({ booking: { customer: { fullName: dir } } }),
  jobTitle: (dir) => ({ booking: { job: { title: dir } } }),
  traderName: (dir) => ({ booking: { trader: { user: { fullName: dir } } } }),
  invoiceDate: (dir) => ({ createdAt: dir }),
  amount: (dir) => ({ totalAmount: dir }),
  status: (dir) => ({ status: dir }),
};

export const listBillingInvoices = async (filters: InvoiceQueryFilters) => {
  const page = Math.max(1, Number(filters.page) || 1);
  const limit = Math.max(1, Math.min(100, Number(filters.limit) || 10));
  const skip = (page - 1) * limit;

  const where: Prisma.InvoiceWhereInput = {};

  if (filters.search) {
    const search = filters.search.trim();
    where.OR = [
      { invoiceNumber: { contains: search, mode: 'insensitive' } },
      { booking: { customer: { fullName: { contains: search, mode: 'insensitive' } } } },
      { paymentRequest: { job: { customer: { fullName: { contains: search, mode: 'insensitive' } } } } },
    ];
  }

  if (filters.status) {
    where.status = filters.status;
  }

  if (filters.customerId || filters.traderId) {
    where.AND = [invoiceOwnerWhere({ customerId: filters.customerId, traderId: filters.traderId })];
  }
  const invoiceDate = dateRangeWhere(filters.from, filters.to);
  if (invoiceDate) where.createdAt = invoiceDate;
  const amount = numberRangeWhere(filters.minAmount, filters.maxAmount);
  if (amount) where.totalAmount = amount;

  const [total, invoices] = await Promise.all([
    prisma.invoice.count({ where }),
    prisma.invoice.findMany({
      where,
      skip,
      take: limit,
      orderBy: buildListOrderBy<Prisma.InvoiceOrderByWithRelationInput>(
        filters.sortBy,
        filters.sortOrder,
        INVOICE_SORT_MAP,
        { sortBy: 'invoiceDate', sortOrder: 'desc' },
        { id: 'asc' }
      ),
      include: invoiceRelationsInclude,
    }),
  ]);

  const formattedInvoices = await Promise.all(
    invoices.map(async (inv) => {
      const { job, customer, trader } = resolveInvoiceRelations(inv);
      return {
        id: inv.id,
        invoiceNumber: inv.invoiceNumber ?? null,
        customerName: customer?.fullName ?? null,
        jobBookingTitle: job?.title ?? null,
        traderName: trader?.user?.fullName ?? null,
        invoiceDate: inv.createdAt,
        currencyCode: inv.currencyCode,
        amount: Number(inv.totalAmount),
        amountMoney: await toHistoricalMoney(inv.totalAmount, inv.currencyCode),
        status: inv.status,
      };
    })
  );

  return {
    meta: {
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
    },
    invoices: formattedInvoices,
  };
};

export const getInvoiceById = async (id: string) => {
  const inv = await prisma.invoice.findUnique({
    where: { id },
    include: { ...invoiceRelationsInclude, payments: true },
  });

  if (!inv) {
    throw new NotFoundError('Invoice record not found.');
  }

  const { job, customer, trader, bookingRef } = resolveInvoiceRelations(inv);
  const traderUser = trader?.user;
  const payment = inv.payments[0];
  const primaryAddress = customer?.addresses.find((a) => a.isDefault) || customer?.addresses[0];

  const currencyCode = inv.currencyCode;

  return {
    id: inv.id,
    invoiceNumber: inv.invoiceNumber ?? null,
    invoiceDate: inv.createdAt,
    currencyCode,
    bookingRef,
    companyHeader: {
      title: 'BRISK MARKETPLACE',
      companyAddress: 'BRISK Services Ltd · 100 City Road, London EC1V 2NX',
      vatReg: 'GB 9903112233',
      supportEmail: 'support@briskmarket.com',
    },
    billedToCustomerDetails: customer
      ? {
          fullName: customer.fullName,
          addressLine: primaryAddress
            ? `${primaryAddress.addressLine1}, ${primaryAddress.city}, ${primaryAddress.eircode || ''}, ${primaryAddress.country}`
            : null,
        }
      : null,
    verifiedTraderPartner: traderUser
      ? {
          fullName: traderUser.fullName,
          companyName: trader?.businessName ?? null,
          traderVat: null,
          badge: 'BRISK Certified Service Provider',
        }
      : null,
    serviceItem: {
      title: job?.title ?? null,
      description: 'On-site certified labor & inspection charges',
      subtotal: Number(inv.serviceCharge),
      subtotalMoney: await toHistoricalMoney(inv.serviceCharge, currencyCode),
    },
    financialTotals: {
      serviceSubtotal: Number(inv.serviceCharge),
      serviceSubtotalMoney: await toHistoricalMoney(inv.serviceCharge, currencyCode),
      taxesVat: Number(inv.tax),
      taxesVatMoney: await toHistoricalMoney(inv.tax, currencyCode),
      platformConvenienceFee: Number(inv.platformFee),
      platformConvenienceFeeMoney: await toHistoricalMoney(inv.platformFee, currencyCode),
      promoDiscount: Number(inv.promoDiscount),
      promoDiscountMoney: await toHistoricalMoney(inv.promoDiscount, currencyCode),
      grandTotal: Number(inv.totalAmount),
      grandTotalMoney: await toHistoricalMoney(inv.totalAmount, currencyCode),
    },
    digitalVerification: {
      transactionRef: payment?.transactionRef ?? null,
    },
  };
};

const REFUND_SORT_MAP: Record<string, (dir: SortDir) => Prisma.RefundOrderByWithRelationInput> = {
  refundRef: (dir) => ({ refundRef: dir }),
  transactionRef: (dir) => ({ transactionRef: nullsLast(dir) }),
  customerName: (dir) => ({ user: { fullName: dir } }),
  jobTitle: (dir) => ({ payment: { invoice: { booking: { job: { title: dir } } } } }),
  originalAmount: (dir) => ({ originalAmount: dir }),
  refundAmount: (dir) => ({ refundAmount: dir }),
  reason: (dir) => ({ reason: dir }),
  status: (dir) => ({ status: dir }),
  requestedAt: (dir) => ({ createdAt: dir }),
};

export const listRefundsQueue = async (filters: RefundQueryFilters) => {
  const page = Math.max(1, Number(filters.page) || 1);
  const limit = Math.max(1, Math.min(100, Number(filters.limit) || 10));
  const skip = (page - 1) * limit;

  const where: Prisma.RefundWhereInput = {};

  if (filters.search) {
    const search = filters.search.trim();
    where.OR = [
      { refundRef: { contains: search, mode: 'insensitive' } },
      { transactionRef: { contains: search, mode: 'insensitive' } },
      { user: { fullName: { contains: search, mode: 'insensitive' } } },
      { reason: { contains: search, mode: 'insensitive' } },
    ];
  }

  if (filters.status) {
    where.status = filters.status;
  }

  if (filters.customerId) where.userId = filters.customerId;
  const requestedAt = dateRangeWhere(filters.from, filters.to);
  if (requestedAt) where.createdAt = requestedAt;
  const refundAmount = numberRangeWhere(filters.minAmount, filters.maxAmount);
  if (refundAmount) where.refundAmount = refundAmount;

  const [total, refunds] = await Promise.all([
    prisma.refund.count({ where }),
    prisma.refund.findMany({
      where,
      skip,
      take: limit,
      orderBy: buildListOrderBy<Prisma.RefundOrderByWithRelationInput>(
        filters.sortBy,
        filters.sortOrder,
        REFUND_SORT_MAP,
        { sortBy: 'requestedAt', sortOrder: 'desc' },
        { id: 'asc' }
      ),
      include: {
        user: true,
        payment: {
          include: {
            invoice: { include: invoiceRelationsInclude },
          },
        },
      },
    }),
  ]);

  const formattedRefunds = await Promise.all(
    refunds.map(async (r) => ({
      id: r.id,
      refundRef: r.refundRef,
      transactionRef: r.transactionRef ?? null,
      customerName: r.user.fullName,
      jobBookingTitle: resolveInvoiceRelations(r.payment?.invoice).job?.title ?? null,
      currencyCode: r.currencyCode,
      originalAmount: Number(r.originalAmount),
      originalAmountMoney: await toHistoricalMoney(r.originalAmount, r.currencyCode),
      refundAmount: Number(r.refundAmount),
      refundAmountMoney: await toHistoricalMoney(r.refundAmount, r.currencyCode),
      reason: r.reason,
      status: r.status,
      adminNote: r.adminNote,
      requestedAt: r.createdAt,
    }))
  );

  return {
    meta: {
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
    },
    refunds: formattedRefunds,
  };
};

export const processRefund = async (adminId: string, adminLabel: string, id: string, input: any) => {
  const refund = await prisma.refund.findUnique({ where: { id }, include: { payment: true } });
  if (!refund) {
    throw new NotFoundError('Refund record not found.');
  }

  // Once money is sent back via Stripe, Stripe owns the status (webhook keeps it in sync).
  let status: RefundStatus = input.status;
  let stripeRefundId = refund.stripeRefundId;
  if (refund.stripeRefundId) {
    if (status === RefundStatus.REJECTED || status === RefundStatus.PENDING) {
      throw new BadRequestError('This refund was already sent to Stripe and cannot be reverted.', {
        code: 'REFUND_ALREADY_ISSUED',
      });
    }
    try {
      const stripeRefund = await getStripe().refunds.retrieve(refund.stripeRefundId);
      status = mapStripeRefundStatus(stripeRefund.status) ?? refund.status;
    } catch (error) {
      throw toPaymentError(error);
    }
  } else if (
    (status === RefundStatus.APPROVED || status === RefundStatus.COMPLETED) &&
    refund.payment &&
    isStripeCharge(refund.payment)
  ) {
    try {
      const stripeRefund = await createStripeRefund(refund, refund.payment);
      const mapped = mapStripeRefundStatus(stripeRefund.status);
      if (!mapped) {
        throw new BadRequestError('Stripe could not process this refund.', {
          code: 'REFUND_FAILED',
          data: { stripeStatus: stripeRefund.status, reason: stripeRefund.failure_reason ?? null },
        });
      }
      stripeRefundId = stripeRefund.id;
      status = mapped;
    } catch (error) {
      throw toPaymentError(error);
    }
  }

  const updatedRefund = await prisma.refund.update({
    where: { id },
    data: {
      status,
      stripeRefundId,
      ...(input.notes !== undefined ? { adminNote: input.notes || null } : {}),
      processedById: adminId,
      processedAt: new Date(),
    },
  });

  if (updatedRefund.status === RefundStatus.COMPLETED && updatedRefund.paymentId) {
    await markInvoiceRefundedIfFull(updatedRefund.paymentId);
  }
  emitRefundUpdated({
    refundId: updatedRefund.id,
    paymentId: updatedRefund.paymentId,
    status: updatedRefund.status,
    amount: Number(updatedRefund.refundAmount),
    currencyCode: updatedRefund.currencyCode,
    customerId: updatedRefund.userId,
    at: new Date().toISOString(),
  });

  await prisma.auditLog.create({
    data: {
      eventType: 'REFUND_PROCESSED',
      actorType: ActorType.ADMIN,
      actorId: adminId,
      actorLabel: adminLabel,
      subjectType: 'Refund',
      subjectId: id,
      description: `Processed Refund "${updatedRefund.refundRef}" to status "${updatedRefund.status}"${stripeRefundId ? ` (Stripe ${stripeRefundId})` : ''}.`,
    },
  });

  return updatedRefund;
};

export const getLoyaltyRewardsSummary = async () => {
  const account = await prisma.loyaltyAccount.findFirst({
    include: {
      transactions: {
        orderBy: { createdAt: 'desc' },
        take: 10,
      },
    },
  });

  const earnedAgg = account
    ? await prisma.loyaltyTransaction.aggregate({
        where: { loyaltyAccountId: account.id, pointsChange: { gt: 0 } },
        _sum: { pointsChange: true },
      })
    : null;

  const redeemedAgg = account
    ? await prisma.loyaltyTransaction.aggregate({
        where: { loyaltyAccountId: account.id, pointsChange: { lt: 0 } },
        _sum: { pointsChange: true },
      })
    : null;

  return {
    availableLoyaltyPoints: account?.pointsBalance ?? 0,
    totalLifetimeEarned: earnedAgg?._sum.pointsChange ?? 0,
    pointsRedeemed: redeemedAgg?._sum.pointsChange ? Math.abs(redeemedAgg._sum.pointsChange) : 0,
    recentRewardsActivity: account?.transactions ?? [],
  };
};

export interface AddressAuditLogFilters {
  page?: string | number;
  limit?: string | number;
  search?: string;
  adminId?: string;
  customerId?: string;
  addressId?: string;
  action?: string;
  eventType?: string;
  from?: string;
  to?: string;
  sortBy?: string;
  sortOrder?: 'asc' | 'desc';
}

const ADDRESS_AUDIT_SORT_MAP: Record<string, string> = {
  createdAt: 'createdAt',
  timestamp: 'createdAt',
  eventType: 'eventType',
  action: 'eventType',
  actorLabel: 'actorLabel',
};

const ADDRESS_AUDIT_EVENT_TYPES = [
  'CUSTOMER_ADDRESS_REVEALED',
  'CUSTOMER_ADDRESS_VIEWED',
  'CUSTOMER_PROPERTY_REVEALED',
  'CUSTOMER_PROPERTY_VIEWED',
];

/**
 * Track who viewed/revealed customer masked addresses or properties and when.
 * Supports filtering by admin, customer, address/property, action, date range, search, and pagination.
 */
export const getAddressAuditLogs = async (filters: AddressAuditLogFilters = {}) => {
  const page = Math.max(1, parseInt(String(filters.page || '1'), 10) || 1);
  const limit = Math.min(100, Math.max(1, parseInt(String(filters.limit || '20'), 10) || 20));
  const skip = (page - 1) * limit;

  const and: Prisma.AuditLogWhereInput[] = [];

  const action = filters.action || filters.eventType;
  if (action) {
    and.push({ eventType: action });
  } else {
    and.push({ eventType: { in: ADDRESS_AUDIT_EVENT_TYPES } });
  }

  if (filters.adminId) {
    and.push({ actorId: filters.adminId });
  }

  if (filters.addressId) {
    and.push({ subjectId: filters.addressId });
  }

  if (filters.customerId) {
    and.push({
      OR: [
        { subjectId: filters.customerId },
        { description: { contains: filters.customerId, mode: 'insensitive' } },
      ],
    });
  }

  const createdAt = dateRangeWhere(filters.from, filters.to);
  if (createdAt) {
    and.push({ createdAt });
  }

  if (filters.search?.trim()) {
    const s = filters.search.trim();
    and.push({
      OR: [
        { actorLabel: { contains: s, mode: 'insensitive' } },
        { description: { contains: s, mode: 'insensitive' } },
        { eventType: { contains: s, mode: 'insensitive' } },
        { subjectId: { contains: s, mode: 'insensitive' } },
      ],
    });
  }

  const where: Prisma.AuditLogWhereInput = and.length > 0 ? { AND: and } : {};
  const sortKey = (filters.sortBy && ADDRESS_AUDIT_SORT_MAP[filters.sortBy]) || 'createdAt';
  const sortOrder = filters.sortOrder === 'asc' ? 'asc' : 'desc';

  const [total, rows] = await Promise.all([
    prisma.auditLog.count({ where }),
    prisma.auditLog.findMany({
      where,
      skip,
      take: limit,
      orderBy: { [sortKey]: sortOrder },
    }),
  ]);

  const adminIds = Array.from(new Set(rows.map((r) => r.actorId).filter((id): id is string => Boolean(id))));
  const addressIds = Array.from(
    new Set(
      rows
        .filter((r) => r.subjectType === 'CUSTOMER_ADDRESS')
        .map((r) => r.subjectId)
        .filter((id): id is string => Boolean(id))
    )
  );
  const propertyIds = Array.from(
    new Set(
      rows
        .filter((r) => r.subjectType === 'CUSTOMER_PROPERTY')
        .map((r) => r.subjectId)
        .filter((id): id is string => Boolean(id))
    )
  );

  const [admins, addresses, properties] = await Promise.all([
    adminIds.length > 0
      ? prisma.adminUser.findMany({
          where: { id: { in: adminIds } },
          select: { id: true, fullName: true, email: true, role: true, profilePhotoUrl: true },
        })
      : [],
    addressIds.length > 0
      ? prisma.address.findMany({
          where: { id: { in: addressIds } },
          select: {
            id: true,
            userId: true,
            label: true,
            addressLine1: true,
            addressLine2: true,
            city: true,
            county: true,
            eircode: true,
            country: true,
          },
        })
      : [],
    propertyIds.length > 0
      ? prisma.property.findMany({
          where: { id: { in: propertyIds } },
          select: {
            id: true,
            userId: true,
            propertyName: true,
            addressLine1: true,
            addressLine2: true,
            city: true,
            county: true,
            eircode: true,
            country: true,
          },
        })
      : [],
  ]);

  const adminMap = new Map(admins.map((a) => [a.id, a]));
  const addressMap = new Map(addresses.map((a) => [a.id, a]));
  const propertyMap = new Map(properties.map((p) => [p.id, p]));

  const customerIds = new Set<string>();
  if (filters.customerId) customerIds.add(filters.customerId);

  for (const r of rows) {
    if (r.subjectType === 'CUSTOMER' && r.subjectId) {
      customerIds.add(r.subjectId);
    }
    const addr = r.subjectId ? addressMap.get(r.subjectId) : null;
    if (addr?.userId) customerIds.add(addr.userId);
    const prop = r.subjectId ? propertyMap.get(r.subjectId) : null;
    if (prop?.userId) customerIds.add(prop.userId);

    if (r.description) {
      const match = r.description.match(/customer\s+([0-9a-fA-F-]{36})/i);
      if (match) customerIds.add(match[1]);
    }
  }

  const customerIdList = Array.from(customerIds);
  const customers =
    customerIdList.length > 0
      ? await prisma.user.findMany({
          where: { id: { in: customerIdList } },
          select: {
            id: true,
            customerCode: true,
            fullName: true,
            email: true,
            mobileNumber: true,
            profilePhotoUrl: true,
          },
        })
      : [];
  const customerMap = new Map(customers.map((c) => [c.id, c]));

  const items = rows.map((r) => {
    const admin = r.actorId ? adminMap.get(r.actorId) : null;
    const addr = r.subjectType === 'CUSTOMER_ADDRESS' && r.subjectId ? addressMap.get(r.subjectId) : null;
    const prop = r.subjectType === 'CUSTOMER_PROPERTY' && r.subjectId ? propertyMap.get(r.subjectId) : null;

    let customerId =
      r.subjectType === 'CUSTOMER' ? r.subjectId : (addr?.userId ?? prop?.userId ?? null);
    if (!customerId && r.description) {
      const match = r.description.match(/customer\s+([0-9a-fA-F-]{36})/i);
      if (match) customerId = match[1];
    }
    const customer = customerId ? customerMap.get(customerId) : null;

    let actionLabel = 'Address Access';
    if (r.eventType === 'CUSTOMER_ADDRESS_REVEALED') actionLabel = 'Revealed Customer Address';
    else if (r.eventType === 'CUSTOMER_ADDRESS_VIEWED') actionLabel = 'Viewed Unmasked Customer Address';
    else if (r.eventType === 'CUSTOMER_PROPERTY_REVEALED') actionLabel = 'Revealed Customer Property';
    else if (r.eventType === 'CUSTOMER_PROPERTY_VIEWED') actionLabel = 'Viewed Unmasked Customer Property';

    const addressSummary = addr
      ? [addr.addressLine1, addr.city, addr.county, addr.eircode].filter(Boolean).join(', ')
      : prop
        ? [prop.propertyName, prop.addressLine1, prop.city, prop.eircode].filter(Boolean).join(', ')
        : null;

    return {
      id: r.id,
      timestamp: r.createdAt,
      action: r.eventType,
      actionLabel,
      admin: {
        id: r.actorId,
        name: admin?.fullName ?? r.actorLabel ?? 'Admin',
        email: admin?.email ?? null,
        role: admin?.role ?? null,
        profilePhotoUrl: admin?.profilePhotoUrl ?? null,
      },
      customer: customer
        ? {
            id: customer.id,
            customerCode: customer.customerCode,
            name: customer.fullName,
            email: customer.email,
            phone: customer.mobileNumber,
            profilePhotoUrl: customer.profilePhotoUrl,
          }
        : customerId
          ? {
              id: customerId,
              customerCode: null,
              name: null,
              email: null,
              phone: null,
              profilePhotoUrl: null,
            }
          : null,
      target: {
        type: r.subjectType ?? 'CUSTOMER_ADDRESS',
        addressId: r.subjectId,
        summary: addressSummary,
      },
      description: r.description,
    };
  });

  return {
    meta: {
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit) || 0,
    },
    items,
  };
};

export const getAddressAuditAdminDropdown = async (
  search?: string,
  limitParam?: number | string
) => {
  const limit = Math.max(1, Math.min(200, Number(limitParam) || 50));
  const s = search?.trim();

  // Find distinct admin actors who actually logged address access events
  const auditActors = await prisma.auditLog.findMany({
    where: {
      eventType: { in: ADDRESS_AUDIT_EVENT_TYPES },
      actorId: { not: null },
    },
    select: { actorId: true },
    distinct: ['actorId'],
  });

  const loggedAdminIds = auditActors
    .map((a) => a.actorId)
    .filter((id): id is string => Boolean(id));

  if (loggedAdminIds.length === 0) {
    return [];
  }

  const where: Prisma.AdminUserWhereInput = {
    id: { in: loggedAdminIds },
    ...(s
      ? {
          OR: [
            { fullName: { contains: s, mode: 'insensitive' } },
            { email: { contains: s, mode: 'insensitive' } },
          ],
        }
      : {}),
  };

  const admins = await prisma.adminUser.findMany({
    where,
    select: {
      id: true,
      fullName: true,
      email: true,
      role: true,
      status: true,
      profilePhotoUrl: true,
    },
    orderBy: { fullName: 'asc' },
    take: limit,
  });

  return admins.map((a) => ({
    id: a.id,
    label: `${a.fullName} (${a.email}) · ${a.role}`,
    name: a.fullName,
    email: a.email,
    role: a.role,
    status: a.status,
    profilePhotoUrl: a.profilePhotoUrl,
  }));
};

export const getAddressAuditCustomerDropdown = async (
  search?: string,
  limitParam?: number | string
) => {
  const limit = Math.max(1, Math.min(200, Number(limitParam) || 50));
  const s = search?.trim();

  // Find all audit logs for address events to discover which customers have actual audit logs
  const auditLogs = await prisma.auditLog.findMany({
    where: {
      eventType: { in: ADDRESS_AUDIT_EVENT_TYPES },
    },
    select: {
      subjectId: true,
      subjectType: true,
      description: true,
    },
  });

  if (auditLogs.length === 0) {
    return [];
  }

  const customerIdSet = new Set<string>();
  const addressIdSet = new Set<string>();
  const propertyIdSet = new Set<string>();

  for (const log of auditLogs) {
    if (log.subjectType === 'CUSTOMER' && log.subjectId) {
      customerIdSet.add(log.subjectId);
    } else if (log.subjectType === 'CUSTOMER_ADDRESS' && log.subjectId) {
      addressIdSet.add(log.subjectId);
    } else if (log.subjectType === 'CUSTOMER_PROPERTY' && log.subjectId) {
      propertyIdSet.add(log.subjectId);
    }

    if (log.description) {
      const match = log.description.match(/customer\s+([0-9a-fA-F-]{36})/i);
      if (match) {
        customerIdSet.add(match[1]);
      }
    }
  }

  // Resolve customer IDs from logged addresses and properties
  const [addrUsers, propUsers] = await Promise.all([
    addressIdSet.size > 0
      ? prisma.address.findMany({
          where: { id: { in: Array.from(addressIdSet) } },
          select: { userId: true },
        })
      : [],
    propertyIdSet.size > 0
      ? prisma.property.findMany({
          where: { id: { in: Array.from(propertyIdSet) } },
          select: { userId: true },
        })
      : [],
  ]);

  for (const a of addrUsers) {
    if (a.userId) customerIdSet.add(a.userId);
  }
  for (const p of propUsers) {
    if (p.userId) customerIdSet.add(p.userId);
  }

  const loggedCustomerIds = Array.from(customerIdSet);
  if (loggedCustomerIds.length === 0) {
    return [];
  }

  const where: Prisma.UserWhereInput = {
    id: { in: loggedCustomerIds },
    role: 'CUSTOMER',
    ...(s
      ? {
          OR: [
            { fullName: { contains: s, mode: 'insensitive' } },
            { email: { contains: s, mode: 'insensitive' } },
            { customerCode: { contains: s, mode: 'insensitive' } },
            { mobileNumber: { contains: s, mode: 'insensitive' } },
          ],
        }
      : {}),
  };

  const customers = await prisma.user.findMany({
    where,
    select: {
      id: true,
      customerCode: true,
      fullName: true,
      email: true,
      mobileNumber: true,
      status: true,
      profilePhotoUrl: true,
    },
    orderBy: { fullName: 'asc' },
    take: limit,
  });

  return customers.map((c) => {
    const codeTag = c.customerCode ? ` (${c.customerCode})` : '';
    const contact = c.email || c.mobileNumber || '';
    const label = `${c.fullName}${codeTag}${contact ? ` · ${contact}` : ''}`;

    return {
      id: c.id,
      label,
      customerCode: c.customerCode,
      name: c.fullName,
      email: c.email,
      mobileNumber: c.mobileNumber,
      status: c.status,
      profilePhotoUrl: c.profilePhotoUrl,
    };
  });
};

export const getAddressAuditAddressDropdown = async (filters: {
  search?: string;
  customerId?: string;
  type?: 'ALL' | 'ADDRESS' | 'PROPERTY';
  limit?: number | string;
}) => {
  const limit = Math.max(1, Math.min(200, Number(filters.limit) || 50));
  const s = filters.search?.trim();
  const customerId = filters.customerId;
  const typeFilter = filters.type || 'ALL';

  // Discover addresses and properties that actually have audit logs
  const auditLogs = await prisma.auditLog.findMany({
    where: {
      eventType: { in: ADDRESS_AUDIT_EVENT_TYPES },
      subjectId: { not: null },
      subjectType: { in: ['CUSTOMER_ADDRESS', 'CUSTOMER_PROPERTY'] },
    },
    select: {
      subjectId: true,
      subjectType: true,
    },
    distinct: ['subjectId', 'subjectType'],
  });

  const loggedAddressIds = auditLogs
    .filter((l) => l.subjectType === 'CUSTOMER_ADDRESS' && l.subjectId)
    .map((l) => l.subjectId!);
  const loggedPropertyIds = auditLogs
    .filter((l) => l.subjectType === 'CUSTOMER_PROPERTY' && l.subjectId)
    .map((l) => l.subjectId!);

  const shouldFetchAddresses =
    (typeFilter === 'ALL' || typeFilter === 'ADDRESS') && loggedAddressIds.length > 0;
  const shouldFetchProperties =
    (typeFilter === 'ALL' || typeFilter === 'PROPERTY') && loggedPropertyIds.length > 0;

  if (!shouldFetchAddresses && !shouldFetchProperties) {
    return [];
  }

  const addressWhere: Prisma.AddressWhereInput = {
    id: { in: loggedAddressIds },
    ...(customerId ? { userId: customerId } : {}),
    ...(s
      ? {
          OR: [
            { addressLine1: { contains: s, mode: 'insensitive' } },
            { addressLine2: { contains: s, mode: 'insensitive' } },
            { city: { contains: s, mode: 'insensitive' } },
            { county: { contains: s, mode: 'insensitive' } },
            { eircode: { contains: s, mode: 'insensitive' } },
            { label: { contains: s, mode: 'insensitive' } },
            { user: { fullName: { contains: s, mode: 'insensitive' } } },
            { user: { customerCode: { contains: s, mode: 'insensitive' } } },
          ],
        }
      : {}),
  };

  const propertyWhere: Prisma.PropertyWhereInput = {
    id: { in: loggedPropertyIds },
    ...(customerId ? { userId: customerId } : {}),
    ...(s
      ? {
          OR: [
            { propertyName: { contains: s, mode: 'insensitive' } },
            { addressLine1: { contains: s, mode: 'insensitive' } },
            { addressLine2: { contains: s, mode: 'insensitive' } },
            { city: { contains: s, mode: 'insensitive' } },
            { county: { contains: s, mode: 'insensitive' } },
            { eircode: { contains: s, mode: 'insensitive' } },
            { user: { fullName: { contains: s, mode: 'insensitive' } } },
            { user: { customerCode: { contains: s, mode: 'insensitive' } } },
          ],
        }
      : {}),
  };

  const [addresses, properties] = await Promise.all([
    shouldFetchAddresses
      ? prisma.address.findMany({
          where: addressWhere,
          select: {
            id: true,
            userId: true,
            label: true,
            addressLine1: true,
            addressLine2: true,
            city: true,
            county: true,
            eircode: true,
            country: true,
            isDefault: true,
            user: {
              select: {
                id: true,
                fullName: true,
                customerCode: true,
              },
            },
          },
          orderBy: { createdAt: 'desc' },
          take: limit,
        })
      : [],
    shouldFetchProperties
      ? prisma.property.findMany({
          where: propertyWhere,
          select: {
            id: true,
            userId: true,
            propertyName: true,
            addressLine1: true,
            addressLine2: true,
            city: true,
            county: true,
            eircode: true,
            country: true,
            user: {
              select: {
                id: true,
                fullName: true,
                customerCode: true,
              },
            },
          },
          orderBy: { createdAt: 'desc' },
          take: limit,
        })
      : [],
  ]);

  const mappedAddresses = addresses.map((a) => {
    const locParts = [a.addressLine1, a.city, a.county, a.eircode].filter(Boolean).join(', ');
    const custTag = a.user?.fullName ? ` (${a.user.fullName})` : '';
    const label = `[Address] ${locParts}${custTag}`;

    return {
      id: a.id,
      label,
      type: 'CUSTOMER_ADDRESS' as const,
      customerId: a.userId,
      customerName: a.user?.fullName ?? null,
      customerCode: a.user?.customerCode ?? null,
      addressLine: a.addressLine1,
      city: a.city,
      county: a.county,
      eircode: a.eircode,
      isDefault: a.isDefault,
    };
  });

  const mappedProperties = properties.map((p) => {
    const propName = p.propertyName ? `${p.propertyName} · ` : '';
    const locParts = [p.addressLine1, p.city, p.county, p.eircode].filter(Boolean).join(', ');
    const custTag = p.user?.fullName ? ` (${p.user.fullName})` : '';
    const label = `[Property] ${propName}${locParts}${custTag}`;

    return {
      id: p.id,
      label,
      type: 'CUSTOMER_PROPERTY' as const,
      customerId: p.userId,
      customerName: p.user?.fullName ?? null,
      customerCode: p.user?.customerCode ?? null,
      propertyName: p.propertyName,
      addressLine: p.addressLine1,
      city: p.city,
      county: p.county,
      eircode: p.eircode,
    };
  });

  return [...mappedAddresses, ...mappedProperties].slice(0, limit);
};

export const getAddressAuditFilterOptions = async () => {
  const [admins, customers] = await Promise.all([
    getAddressAuditAdminDropdown(undefined, 50),
    getAddressAuditCustomerDropdown(undefined, 50),
  ]);

  const actions = [
    { value: 'CUSTOMER_ADDRESS_REVEALED', label: 'Revealed Customer Address' },
    { value: 'CUSTOMER_ADDRESS_VIEWED', label: 'Viewed Unmasked Customer Address' },
    { value: 'CUSTOMER_PROPERTY_REVEALED', label: 'Revealed Customer Property' },
    { value: 'CUSTOMER_PROPERTY_VIEWED', label: 'Viewed Unmasked Customer Property' },
  ];

  return {
    admins,
    customers,
    actions,
  };
};



