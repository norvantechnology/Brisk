import { resolveJobPaymentDetails } from '../../jobs/job-payment-details';
import {
  ActorType,
  DocumentRuleScope,
  JobStatus,
  OfferStatus,
  OfferType,
  PaymentStatus,
  PayoutStatus,
  Prisma,
  QuoteStatus,
  TraderDocumentStatus,
  type Payout,
} from '@prisma/client';
import { prisma } from '../../../config/database';
import { BadRequestError, NotFoundError } from '../../../utils/errors';
import {
  buildListOrderBy,
  compareValues,
  pageIdsByComputedKey,
  resolveSortDir,
  type SortDir,
} from '../../../utils/list-sort';
import { findOfferPage } from '../admin-offers/admin-offers.service';
import type {
  CreateTraderPayoutInput,
  JobPayoutBalanceStatus,
} from './admin-trader-details.validation';
import { serializeOffer } from '../../offers/offers.serializers';
import {
  assertDocumentRuleExists,
  getDocumentRequirementsForTrader,
} from '../../document-rules/document-rules.service';
import { formatDocumentExpiryDate, parseDocumentExpiryDate } from '../../document-rules/document-expiry';
import {
  syncTraderVerificationFromDocuments,
  serializeTraderDocument,
} from '../admin-trader-verification/admin-trader-verification.service';
import {
  listTraderSiteVisits,
  type TraderSiteVisitListQuery,
} from '../../site-visits/site-visits.service';
import {
  buildJobPayoutBalance,
  jobPayoutSelect,
} from '../../jobs/job-payout-balance';
import { resolveAdminSiteVisitAmounts } from '../admin-site-visit-amount';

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

const assertTraderExists = async (traderId: string) => {
  const trader = await prisma.trader.findUnique({
    where: { id: traderId },
    select: {
      id: true,
      traderType: true,
      traderCode: true,
      businessName: true,
      fullLegalName: true,
      avgRating: true,
      jobsDoneCount: true,
      bankName: true,
      bankHolderName: true,
      accountNumber: true,
      stripeAccountId: true,
      categories: { where: { isActive: true }, select: { categoryId: true } },
    },
  });
  if (!trader) throw new NotFoundError('Trader not found.');
  return trader;
};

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

/** Ranks every matching row by a computed key, then loads only the requested page in that order. */
const loadPageInOrder = async <R extends { id: string; createdAt: Date }, T extends { id: string }>(
  candidates: R[],
  keyOf: (row: R) => unknown,
  sortOrder: string | undefined,
  skip: number,
  take: number,
  loadByIds: (ids: string[]) => Promise<T[]>
): Promise<T[]> => {
  const ids = pageIdsByComputedKey(candidates, keyOf, resolveSortDir(sortOrder), skip, take);
  const byId = new Map((await loadByIds(ids)).map((r) => [r.id, r]));
  return ids.map((id) => byId.get(id)).filter((r): r is T => Boolean(r));
};

const dateRangeFilter = (from?: string, to?: string, field = 'createdAt') => {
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

// ---------------------------------------------------------------------------
// Documents
// ---------------------------------------------------------------------------

/**
 * Checklist `id` is the document **rule** id (so Missing rows can upload).
 * Approve / edit / delete historically used trader_documents.id.
 * Resolve either so admin UI can keep sending row.id after the checklist change.
 */
const resolveTraderDocumentRow = async (traderId: string, documentIdOrRuleId: string) => {
  const byDocId = await prisma.traderDocument.findFirst({
    where: { id: documentIdOrRuleId, traderId },
  });
  if (byDocId) return byDocId;

  const byRuleId = await prisma.traderDocument.findFirst({
    where: { traderId, documentRuleId: documentIdOrRuleId },
  });
  if (byRuleId) return byRuleId;

  return null;
};

export const getTraderDocumentsStats = async (traderId: string) => {
  const trader = await assertTraderExists(traderId);
  const categoryIds = trader.categories.map((c) => c.categoryId);
  const requirements = await getDocumentRequirementsForTrader(trader.traderType, categoryIds);
  const requiredRules = [...requirements.entityRules, ...requirements.categoryRulesFlat].filter(
    (r) => r.required
  );

  const documents = await prisma.traderDocument.findMany({
    where: { traderId },
    select: {
      id: true,
      documentRuleId: true,
      status: true,
      reviewedAt: true,
      uploadedAt: true,
    },
  });

  const byRule = new Map(documents.map((d) => [d.documentRuleId, d]));
  let approvedRequired = 0;
  for (const rule of requiredRules) {
    const doc = byRule.get(rule.id);
    if (doc?.status === TraderDocumentStatus.APPROVED) approvedRequired += 1;
  }

  const totalSubmitted = documents.length;
  const approvedFiles = documents.filter((d) => d.status === TraderDocumentStatus.APPROVED).length;
  const pendingFiles = documents.filter((d) => d.status === TraderDocumentStatus.PENDING).length;
  const rejectedFiles = documents.filter((d) => d.status === TraderDocumentStatus.REJECTED).length;
  const requiredTotal = requiredRules.length || totalSubmitted;
  const compliancePercent =
    requiredTotal > 0 ? round2((approvedRequired / requiredTotal) * 100) : 0;

  const lastReviewed = documents
    .map((d) => d.reviewedAt)
    .filter((d): d is Date => Boolean(d))
    .sort((a, b) => b.getTime() - a.getTime())[0];

  return {
    documentCompliancePercent: compliancePercent,
    requiredTotal,
    approvedRequired,
    approvedLabel: `${approvedRequired} of ${requiredTotal} documents approved`,
    activeCredentials: approvedFiles,
    filesSubmitted: totalSubmitted,
    pendingFiles,
    rejectedFiles,
    lastVerifiedAt: lastReviewed ?? null,
  };
};

type DocumentListStatus =
  | 'MISSING'
  | TraderDocumentStatus;

type DocumentChecklistRow = {
  /**
   * FE-compatible row id (never null — Missing used to return null and broke upload):
   * - Missing → document **rule** id (use for POST /documents `documentRuleId`)
   * - Uploaded → trader_documents id (use for PATCH/DELETE /documents/{documentId})
   * Always also expose `documentRuleId` + `traderDocumentId` for explicit FE wiring.
   */
  id: string;
  /** Actual trader_documents row id when a file is linked; null if Missing. */
  traderDocumentId: string | null;
  traderId: string;
  documentRuleId: string;
  name: string;
  documentKey: string;
  required: boolean;
  scope: DocumentRuleScope | string;
  scopeLabel: string;
  category: { id: string; name: string } | null;
  fileUrl: string | null;
  fileName: string | null;
  /** MISSING when no upload yet; otherwise trader document review status. */
  status: DocumentListStatus;
  /** UI label: Missing | Pending | Approved | Rejected | Expired */
  statusLabel: string;
  /** Convenience flag for admin UI (true only when status === MISSING). */
  isMissing: boolean;
  uploadStatus: 'UPLOADED' | 'NOT_UPLOADED';
  rejectionReason: string | null;
  expiryDate: string | null;
  uploadedAt: Date | null;
  reviewedAt: Date | null;
  reviewedById: string | null;
};

const scopeLabelFor = (scope: string, traderType: string | null | undefined) =>
  scope === DocumentRuleScope.ENTITY
    ? traderType === 'COMPANY'
      ? 'Company Doc'
      : 'Entity Doc'
    : 'Category Doc';

/**
 * Documents tab checklist: every applicable rule for this trader, merged with uploads.
 * Missing rules appear as `status: MISSING` / `uploadStatus: NOT_UPLOADED` so admin upload
 * rows stay visible after refresh (not only rows already in trader_documents).
 */
export const listTraderDocuments = async (
  traderId: string,
  filters: {
    page?: string;
    limit?: string;
    search?: string;
    status?: DocumentListStatus;
    scope?: 'ENTITY' | 'CATEGORY' | 'ALL';
    sortBy?: string;
    sortOrder?: 'asc' | 'desc';
    from?: string;
    to?: string;
  }
) => {
  const trader = await assertTraderExists(traderId);

  const page = parsePage(filters.page);
  const limit = parseLimit(filters.limit);
  const skip = (page - 1) * limit;
  const fromAt = parseDateBoundary(filters.from, false);
  const toAt = parseDateBoundary(filters.to, true);

  const categoryIds = trader.categories.map((c) => c.categoryId);
  const requirements = await getDocumentRequirementsForTrader(trader.traderType, categoryIds);
  const applicableRules = [...requirements.entityRules, ...requirements.categoryRulesFlat];

  const uploaded = await prisma.traderDocument.findMany({
    where: { traderId },
    include: {
      documentRule: {
        select: {
          id: true,
          documentKey: true,
          name: true,
          required: true,
          scope: true,
          traderType: true,
          categoryId: true,
          category: { select: { id: true, name: true } },
        },
      },
    },
  });
  const byRuleId = new Map(uploaded.map((d) => [d.documentRuleId, d]));
  // Fallback when legacy/wrong rule UUID was used but same documentKey was uploaded.
  const byDocumentKey = new Map(
    uploaded.map((d) => [`${d.documentRule.scope}:${d.documentRule.documentKey}`, d])
  );
  const matchedUploadIds = new Set<string>();

  const rows: DocumentChecklistRow[] = [];

  for (const rule of applicableRules) {
    if (filters.scope && filters.scope !== 'ALL') {
      if (filters.scope === 'ENTITY' && rule.scope !== DocumentRuleScope.ENTITY) continue;
      if (filters.scope === 'CATEGORY' && rule.scope !== DocumentRuleScope.CATEGORY) continue;
    }

    const doc =
      byRuleId.get(rule.id) ??
      byDocumentKey.get(`${rule.scope}:${rule.documentKey}`) ??
      null;
    if (doc) matchedUploadIds.add(doc.id);

    if (fromAt || toAt) {
      // Date filters apply to uploaded files only; keep Missing rows visible otherwise.
      if (doc?.uploadedAt) {
        if (fromAt && doc.uploadedAt < fromAt) continue;
        if (toAt && doc.uploadedAt > toAt) continue;
      } else if (fromAt || toAt) {
        // When filtering by upload date, hide empty Missing rows.
        continue;
      }
    }

    const status: DocumentListStatus = doc ? doc.status : 'MISSING';
    if (filters.status && status !== filters.status) continue;

    const ruleWithCategory = rule as typeof rule & {
      category?: { id: string; name: string } | null;
    };
    const ruleCategory =
      ruleWithCategory.category != null
        ? { id: ruleWithCategory.category.id, name: ruleWithCategory.category.name }
        : doc?.documentRule.category ?? null;

    rows.push({
      // Never null: Missing → rule id (upload); Uploaded → doc id (approve/delete).
      id: doc?.id ?? rule.id,
      traderDocumentId: doc?.id ?? null,
      traderId,
      documentRuleId: rule.id,
      name: rule.name,
      documentKey: rule.documentKey,
      required: rule.required,
      scope: rule.scope,
      scopeLabel: scopeLabelFor(rule.scope, rule.traderType),
      category: ruleCategory,
      fileUrl: doc?.fileUrl ?? null,
      fileName: doc?.fileName ?? null,
      status,
      statusLabel:
        status === 'MISSING'
          ? 'Missing'
          : status === TraderDocumentStatus.PENDING
            ? 'Pending'
            : status === TraderDocumentStatus.APPROVED
              ? 'Approved'
              : status === TraderDocumentStatus.REJECTED
                ? 'Rejected'
                : 'Expired',
      isMissing: status === 'MISSING',
      uploadStatus: doc ? 'UPLOADED' : 'NOT_UPLOADED',
      rejectionReason: doc?.rejectionReason ?? null,
      expiryDate: formatDocumentExpiryDate(doc?.expiryDate ?? null),
      uploadedAt: doc?.uploadedAt ?? null,
      reviewedAt: doc?.reviewedAt ?? null,
      reviewedById: doc?.reviewedById ?? null,
    });
  }

  // Orphan uploads (rule no longer applicable / unmatched key) still show.
  for (const doc of uploaded) {
    if (matchedUploadIds.has(doc.id)) continue;
    if (filters.scope && filters.scope !== 'ALL') {
      if (filters.scope === 'ENTITY' && doc.documentRule.scope !== DocumentRuleScope.ENTITY) continue;
      if (filters.scope === 'CATEGORY' && doc.documentRule.scope !== DocumentRuleScope.CATEGORY) {
        continue;
      }
    }
    if (fromAt && doc.uploadedAt < fromAt) continue;
    if (toAt && doc.uploadedAt > toAt) continue;
    if (filters.status && doc.status !== filters.status) continue;

    rows.push({
      id: doc.id,
      traderDocumentId: doc.id,
      traderId,
      documentRuleId: doc.documentRuleId,
      name: doc.documentRule.name,
      documentKey: doc.documentRule.documentKey,
      required: doc.documentRule.required,
      scope: doc.documentRule.scope,
      scopeLabel: scopeLabelFor(doc.documentRule.scope, doc.documentRule.traderType),
      category: doc.documentRule.category,
      fileUrl: doc.fileUrl,
      fileName: doc.fileName,
      status: doc.status,
      statusLabel:
        doc.status === TraderDocumentStatus.PENDING
          ? 'Pending'
          : doc.status === TraderDocumentStatus.APPROVED
            ? 'Approved'
            : doc.status === TraderDocumentStatus.REJECTED
              ? 'Rejected'
              : 'Expired',
      isMissing: false,
      uploadStatus: 'UPLOADED',
      rejectionReason: doc.rejectionReason,
      expiryDate: formatDocumentExpiryDate(doc.expiryDate),
      uploadedAt: doc.uploadedAt,
      reviewedAt: doc.reviewedAt,
      reviewedById: doc.reviewedById,
    });
  }

  let filtered = rows;
  if (filters.search?.trim()) {
    const q = filters.search.trim().toLowerCase();
    filtered = rows.filter(
      (r) =>
        r.name.toLowerCase().includes(q) ||
        r.documentKey.toLowerCase().includes(q) ||
        (r.fileName ?? '').toLowerCase().includes(q) ||
        (r.category?.name ?? '').toLowerCase().includes(q)
    );
  }

  const sortKey = filters.sortBy ?? 'name';
  const sortDir = resolveSortDir(filters.sortOrder, 'asc');
  const sorted = [...filtered].sort((a, b) => {
    // Uploaded rows before Missing so page 1 shows the file after admin upload
    // (default uploadedAt desc previously put null/Missing first and hid Pending off page 1).
    const aMiss = a.status === 'MISSING' ? 1 : 0;
    const bMiss = b.status === 'MISSING' ? 1 : 0;
    if (aMiss !== bMiss) return aMiss - bMiss;

    const pick = (row: DocumentChecklistRow): unknown => {
      switch (sortKey) {
        case 'name':
          return row.name;
        case 'documentKey':
          return row.documentKey;
        case 'required':
          return row.required ? 1 : 0;
        case 'scope':
          return row.scope;
        case 'categoryName':
          return row.category?.name ?? null;
        case 'fileName':
          return row.fileName;
        case 'status':
          return row.status;
        case 'expiryDate':
          return row.expiryDate;
        case 'reviewedAt':
          return row.reviewedAt?.getTime() ?? null;
        case 'uploadedAt':
          return row.uploadedAt?.getTime() ?? null;
        default:
          return row.name;
      }
    };
    return (
      compareValues(pick(a), pick(b), sortDir) ||
      compareValues(a.documentRuleId, b.documentRuleId, 'asc')
    );
  });

  const total = sorted.length;
  const pageRows = sorted.slice(skip, skip + limit);

  return {
    meta: { total, page, limit, totalPages: Math.ceil(total / limit) || 0 },
    documents: pageRows,
  };
};

export const adminUploadTraderDocument = async (
  traderId: string,
  adminId: string,
  input: {
    documentRuleId: string;
    fileUrl: string;
    fileName?: string;
    expiryDate?: string | null;
    status?: TraderDocumentStatus;
  }
) => {
  const trader = await assertTraderExists(traderId);

  // Accept either documentRuleId or an existing trader_documents id (admin UI may send row.id).
  let resolvedRuleId = input.documentRuleId;
  const existingByDocId = await prisma.traderDocument.findFirst({
    where: { id: input.documentRuleId, traderId },
    select: { documentRuleId: true },
  });
  if (existingByDocId) {
    resolvedRuleId = existingByDocId.documentRuleId;
  }

  const rule = await assertDocumentRuleExists(resolvedRuleId);

  // Ensure admin uploads against a rule that belongs on this trader's checklist.
  const categoryIds = trader.categories.map((c) => c.categoryId);
  const requirements = await getDocumentRequirementsForTrader(trader.traderType, categoryIds);
  const applicableRules = [...requirements.entityRules, ...requirements.categoryRulesFlat];
  const applicable =
    applicableRules.find((r) => r.id === rule.id) ??
    applicableRules.find(
      (r) => r.documentKey === rule.documentKey && r.scope === rule.scope
    );
  if (!applicable) {
    throw new BadRequestError(
      'This document rule is not required for this trader (check trader type / active categories).'
    );
  }
  // Prefer the checklist rule id so GET merge matches the Missing row.
  const documentRuleId = applicable.id;

  const status = input.status ?? TraderDocumentStatus.PENDING;
  const expiryDate = parseDocumentExpiryDate(input.expiryDate);
  const now = new Date();

  const document = await prisma.traderDocument.upsert({
    where: {
      traderId_documentRuleId: {
        traderId,
        documentRuleId,
      },
    },
    create: {
      traderId,
      documentRuleId,
      fileUrl: input.fileUrl,
      fileName: input.fileName ?? null,
      expiryDate,
      status,
      uploadedAt: now,
      reviewedAt: status === TraderDocumentStatus.APPROVED ? now : null,
      reviewedById: status === TraderDocumentStatus.APPROVED ? adminId : null,
    },
    update: {
      fileUrl: input.fileUrl,
      fileName: input.fileName ?? null,
      expiryDate,
      expiryReminderStage: null,
      status,
      rejectionReason: null,
      uploadedAt: now,
      reviewedAt: status === TraderDocumentStatus.APPROVED ? now : null,
      reviewedById: status === TraderDocumentStatus.APPROVED ? adminId : null,
    },
    include: {
      documentRule: {
        select: { id: true, documentKey: true, name: true, required: true },
      },
    },
  });

  const syncResult = await syncTraderVerificationFromDocuments(traderId);

  return {
    document: serializeTraderDocument(document),
    trader: syncResult,
  };
};

export const adminUpdateTraderDocument = async (
  traderId: string,
  documentId: string,
  adminId: string,
  input: {
    fileUrl?: string;
    fileName?: string;
    expiryDate?: string | null;
    status?: TraderDocumentStatus;
    rejectionReason?: string | null;
  }
) => {
  await assertTraderExists(traderId);
  const existing = await resolveTraderDocumentRow(traderId, documentId);
  if (!existing) {
    throw new NotFoundError('Document not found for this trader.');
  }

  const data: Prisma.TraderDocumentUpdateInput = {};
  if (input.fileUrl !== undefined) data.fileUrl = input.fileUrl;
  if (input.fileName !== undefined) data.fileName = input.fileName;
  if (input.expiryDate !== undefined) {
    data.expiryDate = parseDocumentExpiryDate(input.expiryDate);
    data.expiryReminderStage = null;
  }
  if (input.status !== undefined) {
    data.status = input.status;
    data.reviewedAt = new Date();
    data.reviewedById = adminId;
    data.rejectionReason =
      input.status === TraderDocumentStatus.REJECTED ? input.rejectionReason ?? null : null;
  }

  const updated = await prisma.traderDocument.update({
    where: { id: existing.id },
    data,
    include: {
      documentRule: {
        select: { id: true, documentKey: true, name: true, required: true },
      },
    },
  });

  const syncResult = await syncTraderVerificationFromDocuments(traderId);

  return {
    document: serializeTraderDocument(updated),
    trader: syncResult,
  };
};

export const adminDeleteTraderDocument = async (traderId: string, documentId: string) => {
  await assertTraderExists(traderId);
  const existing = await resolveTraderDocumentRow(traderId, documentId);
  if (!existing) {
    throw new NotFoundError('Document not found for this trader.');
  }

  await prisma.traderDocument.delete({
    where: { id: existing.id },
  });

  const syncResult = await syncTraderVerificationFromDocuments(traderId);

  return {
    deleted: true,
    documentId: existing.id,
    trader: syncResult,
  };
};

// ---------------------------------------------------------------------------
// Jobs
// ---------------------------------------------------------------------------

const resolveSiteVisitStatus = (job: {
  siteVisitRequested: boolean;
  quoteType: string | null;
  status: JobStatus;
  booking: { status: string } | null;
}) => {
  const isSiteVisit =
    job.siteVisitRequested || job.quoteType === 'ONSITE';
  if (!isSiteVisit) return null;
  if (job.booking?.status === 'COMPLETED' || job.status === JobStatus.COMPLETED) {
    return 'Visit Completed';
  }
  if (job.booking?.status === 'IN_PROGRESS' || job.status === JobStatus.IN_PROGRESS) {
    return 'Visit In Progress';
  }
  if (job.booking?.status === 'SCHEDULED' || job.status === JobStatus.SCHEDULED) {
    return 'Visit Scheduled';
  }
  if (job.status === JobStatus.CANCELLED || job.booking?.status === 'CANCELLED') {
    return 'Visit Cancelled';
  }
  return 'Visit Pending';
};

const TRADER_JOB_SORT_MAP: DetailSortMap<Prisma.JobOrderByWithRelationInput> = {
  jobRef: (dir) => ({ jobRef: { sort: dir, nulls: 'last' } }),
  title: (dir) => [{ title: dir }, { createdAt: 'desc' }],
  customerName: (dir) => [{ customer: { fullName: dir } }, { createdAt: 'desc' }],
  categoryName: (dir) => [{ category: { name: dir } }, { createdAt: 'desc' }],
  scheduledDate: (dir) => [{ scheduledDate: { sort: dir, nulls: 'last' } }, { createdAt: 'desc' }],
  status: (dir) => [{ status: dir }, { createdAt: 'desc' }],
  siteVisitFee: (dir) => [{ siteVisitFee: { sort: dir, nulls: 'last' } }, { createdAt: 'desc' }],
  createdAt: (dir) => ({ createdAt: dir }),
};

const TRADER_JOB_RANK_SELECT = {
  id: true,
  createdAt: true,
  scheduledDate: true,
  serviceCharge: true,
  siteVisitFee: true,
  siteVisitRequested: true,
  quoteType: true,
  status: true,
  subcategory: { select: { name: true } },
  booking: { select: { bookingRef: true, status: true, invoice: { select: { totalAmount: true } } } },
} satisfies Prisma.JobSelect;

type TraderJobRankRow = Prisma.JobGetPayload<{ select: typeof TRADER_JOB_RANK_SELECT }>;

/** Same values the jobs tab displays (COALESCE / optional relations), ranked in memory. */
const COMPUTED_TRADER_JOB_SORTS: Record<string, (row: TraderJobRankRow) => unknown> = {
  amount: (r) => round2(money(r.booking?.invoice?.totalAmount ?? r.serviceCharge ?? r.siteVisitFee)),
  date: (r) => r.scheduledDate ?? r.createdAt,
  subcategoryName: (r) => r.subcategory?.name ?? null,
  bookingRef: (r) => r.booking?.bookingRef ?? null,
  siteVisitStatus: (r) => resolveSiteVisitStatus(r),
};

export const getTraderJobsStats = async (traderId: string) => {
  await assertTraderExists(traderId);

  const [
    totalJobs,
    completedJobs,
    siteVisitJobs,
    completedSiteVisits,
    quotesSubmitted,
    quotesAccepted,
    paymentAgg,
    visitFeeAgg,
  ] = await Promise.all([
    prisma.job.count({ where: { traderId } }),
    prisma.job.count({ where: { traderId, status: JobStatus.COMPLETED } }),
    prisma.job.count({
      where: {
        traderId,
        OR: [{ siteVisitRequested: true }, { quoteType: 'ONSITE' }],
      },
    }),
    prisma.job.count({
      where: {
        traderId,
        status: JobStatus.COMPLETED,
        OR: [{ siteVisitRequested: true }, { quoteType: 'ONSITE' }],
      },
    }),
    prisma.quote.count({ where: { traderId } }),
    prisma.quote.count({ where: { traderId, status: QuoteStatus.ACCEPTED } }),
    prisma.payment.aggregate({
      _sum: { amount: true },
      where: {
      status: PaymentStatus.COMPLETED,
      invoice: { OR: [{ booking: { traderId } }, { paymentRequest: { traderId } }] },
    },
  }),
    prisma.job.aggregate({
      _sum: { siteVisitFee: true },
      where: {
        traderId,
        status: JobStatus.COMPLETED,
        OR: [{ siteVisitRequested: true }, { quoteType: 'ONSITE' }],
      },
    }),
  ]);

  const selectionRate =
    quotesSubmitted > 0 ? round2((quotesAccepted / quotesSubmitted) * 100) : 0;

  return {
    totalJobs,
    completedJobs,
    visitFeesEarned: round2(money(visitFeeAgg._sum.siteVisitFee)),
    visitsCompleted: completedSiteVisits,
    visitsTotal: siteVisitJobs,
    materialsAdded: 0, // not modeled in schema yet
    selectionRatePercent: selectionRate,
    jobRevenue: round2(money(paymentAgg._sum.amount)),
    currencyCode: 'EUR',
  };
};

export const listTraderJobs = async (
  traderId: string,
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
  await assertTraderExists(traderId);

  const page = parsePage(filters.page);
  const limit = parseLimit(filters.limit);
  const skip = (page - 1) * limit;
  const where: Prisma.JobWhereInput = {
    traderId,
    ...dateRangeFilter(filters.from, filters.to, 'createdAt'),
  };

  if (filters.status) where.status = filters.status;
  if (filters.categoryId) where.categoryId = filters.categoryId;

  if (filters.search?.trim()) {
    const q = filters.search.trim();
    where.OR = [
      { jobRef: { contains: q, mode: 'insensitive' } },
      { title: { contains: q, mode: 'insensitive' } },
      { customer: { fullName: { contains: q, mode: 'insensitive' } } },
      { category: { name: { contains: q, mode: 'insensitive' } } },
      { subcategory: { name: { contains: q, mode: 'insensitive' } } },
    ];
  }

  const include = {
    customer: { select: { id: true, fullName: true, email: true } },
    category: { select: { id: true, name: true } },
    subcategory: { select: { id: true, name: true } },
    booking: {
      select: {
        id: true,
        bookingRef: true,
        status: true,
        invoice: {
          select: {
            id: true,
            totalAmount: true,
            currencyCode: true,
            status: true,
            siteVisitFee: true,
            serviceCharge: true,
            platformFee: true,
            payments: {
              orderBy: { createdAt: 'desc' as const },
              select: {
                id: true,
                transactionRef: true,
                stripePaymentIntentId: true,
                method: true,
                amount: true,
                currencyCode: true,
                status: true,
                paidAt: true,
                cardBrand: true,
                cardLast4: true,
                createdAt: true,
              },
            },
          },
        },
      },
    },
    paymentRequests: {
      where: { type: 'SITE_VISIT_FEE' },
      select: { type: true, status: true, totalAmount: true },
      take: 5,
    },
  } satisfies Prisma.JobInclude;

  const computedKey = filters.sortBy ? COMPUTED_TRADER_JOB_SORTS[filters.sortBy] : undefined;
  const findPage = async () => {
    if (computedKey) {
      const candidates = await prisma.job.findMany({ where, select: TRADER_JOB_RANK_SELECT });
      return loadPageInOrder(candidates, computedKey, filters.sortOrder, skip, limit, (ids) =>
        prisma.job.findMany({ where: { id: { in: ids } }, include })
      );
    }
    return prisma.job.findMany({
      where,
      skip,
      take: limit,
      orderBy: detailOrderBy<Prisma.JobOrderByWithRelationInput>(filters, TRADER_JOB_SORT_MAP, 'createdAt'),
      include,
    });
  };

  const [total, rows] = await Promise.all([prisma.job.count({ where }), findPage()]);

  return {
    meta: { total, page, limit, totalPages: Math.ceil(total / limit) || 0 },
    jobs: rows.map((job) => {
      const amount =
        job.booking?.invoice?.totalAmount != null
          ? money(job.booking.invoice.totalAmount)
          : job.serviceCharge != null
            ? money(job.serviceCharge)
            : job.siteVisitFee != null
              ? money(job.siteVisitFee)
              : 0;

      const jobPayment = resolveJobPaymentDetails(job);
      const siteVisitAmounts = resolveAdminSiteVisitAmounts(job);
      return {
        id: job.id,
        jobRef: job.jobRef,
        paymentMethod: jobPayment.paymentMethod,
        paymentMethodLabel: jobPayment.paymentMethodLabel,
        isKlarna: jobPayment.isKlarna,
        paymentStatus: jobPayment.paymentStatus,
        paymentDetails: jobPayment,
        title: job.title,
        customer: job.customer
          ? {
              id: job.customer.id,
              fullName: job.customer.fullName,
              email: job.customer.email,
            }
          : null,
        service: job.title,
        category: job.category,
        subcategory: job.subcategory,
        date: job.scheduledDate ?? job.createdAt,
        createdAt: job.createdAt,
        scheduledDate: job.scheduledDate,
        amount: round2(amount),
        currencyCode: job.booking?.invoice?.currencyCode ?? 'EUR',
        status: job.status,
        siteVisitRequested: job.siteVisitRequested,
        siteVisitFee: siteVisitAmounts.siteVisitFee,
        siteVisitFeeNet: siteVisitAmounts.siteVisitFeeNet,
        siteVisitFeePaid: siteVisitAmounts.siteVisitFeePaid,
        siteVisitFeeVat: siteVisitAmounts.siteVisitFeeVat,
        siteVisitStatus: resolveSiteVisitStatus(job),
        bookingId: job.booking?.id ?? null,
        bookingRef: job.booking?.bookingRef ?? null,
        invoiceId: job.booking?.invoice?.id ?? null,
      };
    }),
  };
};

/** Trader Details → jobs this trader requested a site visit on (paginated, filterable). */
export const listTraderSiteVisitRequests = async (
  traderId: string,
  query: TraderSiteVisitListQuery
) => {
  await assertTraderExists(traderId);
  return listTraderSiteVisits(traderId, query, 'ADMIN');
};

// ---------------------------------------------------------------------------
// Reviews
// ---------------------------------------------------------------------------

export const getTraderReviewsStats = async (traderId: string) => {
  await assertTraderExists(traderId);

  const reviews = await prisma.ratingReview.findMany({
    where: { traderId },
    select: { stars: true },
  });

  const distribution: Record<string, number> = { '1': 0, '2': 0, '3': 0, '4': 0, '5': 0 };
  let sum = 0;
  for (const review of reviews) {
    const key = String(review.stars);
    if (distribution[key] != null) distribution[key] += 1;
    sum += review.stars;
  }

  const total = reviews.length;
  return {
    average: total > 0 ? round2(sum / total) : 0,
    total,
    distribution,
  };
};

const TRADER_REVIEW_SORT_MAP: DetailSortMap<Prisma.RatingReviewOrderByWithRelationInput> = {
  stars: (dir) => [{ stars: dir }, { createdAt: 'desc' }],
  review: (dir) => [{ review: { sort: dir, nulls: 'last' } }, { createdAt: 'desc' }],
  customerName: (dir) => [{ customer: { fullName: dir } }, { createdAt: 'desc' }],
  bookingRef: (dir) => [{ booking: { bookingRef: { sort: dir, nulls: 'last' } } }, { createdAt: 'desc' }],
  jobRef: (dir) => [{ booking: { job: { jobRef: { sort: dir, nulls: 'last' } } } }, { createdAt: 'desc' }],
  jobTitle: (dir) => [{ booking: { job: { title: dir } } }, { createdAt: 'desc' }],
  categoryName: (dir) => [{ booking: { job: { category: { name: dir } } } }, { createdAt: 'desc' }],
  createdAt: (dir) => ({ createdAt: dir }),
};

export const listTraderReviews = async (
  traderId: string,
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
  await assertTraderExists(traderId);

  const page = parsePage(filters.page);
  const limit = parseLimit(filters.limit);
  const skip = (page - 1) * limit;
  const where: Prisma.RatingReviewWhereInput = {
    traderId,
    ...dateRangeFilter(filters.from, filters.to, 'createdAt'),
  };

  if (filters.stars) where.stars = Number(filters.stars);

  if (filters.search?.trim()) {
    const q = filters.search.trim();
    where.OR = [
      { review: { contains: q, mode: 'insensitive' } },
      { customer: { fullName: { contains: q, mode: 'insensitive' } } },
      { booking: { bookingRef: { contains: q, mode: 'insensitive' } } },
      { booking: { job: { jobRef: { contains: q, mode: 'insensitive' } } } },
    ];
  }

  const orderBy = detailOrderBy<Prisma.RatingReviewOrderByWithRelationInput>(filters, TRADER_REVIEW_SORT_MAP, 'createdAt');

  const [total, rows] = await Promise.all([
    prisma.ratingReview.count({ where }),
    prisma.ratingReview.findMany({
      where,
      skip,
      take: limit,
      orderBy,
      include: {
        customer: { select: { id: true, fullName: true, email: true, profilePhotoUrl: true } },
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
      customer: r.customer,
      bookingId: r.bookingId,
      bookingRef: r.booking.bookingRef,
      job: r.booking.job
        ? {
            id: r.booking.job.id,
            jobRef: r.booking.job.jobRef,
            title: r.booking.job.title,
            category: r.booking.job.category,
          }
        : null,
    })),
  };
};

// ---------------------------------------------------------------------------
// Earnings / Job-wise Payouts (manual bank transfer; partial installments)
// ---------------------------------------------------------------------------

export const getTraderEarningsSummary = async (traderId: string) => {
  const trader = await assertTraderExists(traderId);

  const [invoiceAgg, payoutCompleted, jobs] = await Promise.all([
    prisma.invoice.aggregate({
      _sum: {
        serviceCharge: true,
        traderOfferDiscount: true,
        platformFee: true,
        totalAmount: true,
      },
      where: {
        status: 'PAID',
        OR: [{ booking: { traderId } }, { paymentRequest: { traderId } }],
      },
    }),
    prisma.payout.aggregate({
      _sum: { amount: true },
      where: { traderId, status: PayoutStatus.COMPLETED },
    }),
    prisma.job.findMany({
      where: { OR: [{ traderId }, { booking: { traderId } }] },
      select: jobPayoutSelect,
    }),
  ]);

  const balances = jobs.map(buildJobPayoutBalance);
  const pendingPayout = round2(
    balances.filter((b) => b.eligibleForPayout).reduce((s, b) => s + b.availableToRequest, 0)
  );
  const eligibleJobsCount = balances.filter((b) => b.eligibleForPayout).length;

  const grossEarnings = round2(
    money(invoiceAgg._sum.serviceCharge) - money(invoiceAgg._sum.traderOfferDiscount)
  );
  const platformCommission = round2(money(invoiceAgg._sum.platformFee));
  const netPaidOut = round2(money(payoutCompleted._sum.amount));

  return {
    grossEarnings,
    platformCommission,
    platformCommissionPercent: 10,
    netPaidOut,
    /** Sum of remainingBalance across jobs still eligible for payout. */
    pendingPayout,
    eligibleJobsCount,
    currencyCode: 'EUR',
    bank: {
      bankName: trader.bankName,
      bankHolderName: trader.bankHolderName,
      accountNumberMasked: trader.accountNumber
        ? `****${trader.accountNumber.slice(-4)}`
        : null,
    },
  };
};

const TRADER_PAYOUT_SORT_MAP: DetailSortMap<Prisma.PayoutOrderByWithRelationInput> = {
  payoutRef: (dir) => ({ id: dir }),
  amount: (dir) => [{ amount: dir }, { createdAt: 'desc' }],
  currencyCode: (dir) => [{ currencyCode: dir }, { createdAt: 'desc' }],
  status: (dir) => [{ status: dir }, { createdAt: 'desc' }],
  stripeTransferId: (dir) => [{ stripeTransferId: { sort: dir, nulls: 'last' } }, { createdAt: 'desc' }],
  processedAt: (dir) => [{ processedAt: { sort: dir, nulls: 'last' } }, { createdAt: 'desc' }],
  createdAt: (dir) => ({ createdAt: dir }),
  jobRef: (dir) => [{ job: { jobRef: { sort: dir, nulls: 'last' } } }, { createdAt: 'desc' }],
};

type BankTrader = Pick<
  Awaited<ReturnType<typeof assertTraderExists>>,
  'bankName' | 'bankHolderName' | 'accountNumber'
>;

const serializePayout = (
  p: Payout & {
    job?: { id: string; jobRef: string | null; title: string } | null;
  },
  trader: BankTrader,
  jobBalance?: ReturnType<typeof buildJobPayoutBalance> | null
) => ({
  id: p.id,
  payoutRef: `PO-${p.id.slice(0, 8).toUpperCase()}`,
  jobId: p.jobId,
  jobRef: p.job?.jobRef ?? null,
  jobTitle: p.job?.title ?? null,
  amount: money(p.amount),
  currencyCode: p.currencyCode,
  /** Installment row status (COMPLETED for recorded manual bank transfers). */
  status: p.status,
  note: p.note ?? null,
  bankReference: p.bankReference ?? null,
  stripeTransferId: p.stripeTransferId,
  processedAt: p.processedAt,
  createdAt: p.createdAt,
  bank: {
    bankName: trader.bankName,
    bankHolderName: trader.bankHolderName,
    accountNumberMasked: trader.accountNumber ? `****${trader.accountNumber.slice(-4)}` : null,
  },
  /** Present when payout is job-linked — FE balance after this installment context. */
  jobPayout: jobBalance
    ? {
        totalPayable: jobBalance.totalPayable,
        amountPaid: jobBalance.amountPaid,
        remainingBalance: jobBalance.remainingBalance,
        pendingRequestAmount: jobBalance.pendingRequestAmount,
        availableToRequest: jobBalance.availableToRequest,
        payoutStatus: jobBalance.payoutStatus,
        eligibleForPayout: jobBalance.eligibleForPayout,
      }
    : null,
});

export const listTraderPayouts = async (
  traderId: string,
  filters: {
    page?: string;
    limit?: string;
    search?: string;
    status?: PayoutStatus;
    jobId?: string;
    sortBy?: string;
    sortOrder?: 'asc' | 'desc';
    from?: string;
    to?: string;
  }
) => {
  const trader = await assertTraderExists(traderId);

  const page = parsePage(filters.page);
  const limit = parseLimit(filters.limit);
  const skip = (page - 1) * limit;
  const where: Prisma.PayoutWhereInput = {
    traderId,
    ...dateRangeFilter(filters.from, filters.to, 'createdAt'),
  };

  if (filters.status) where.status = filters.status;
  if (filters.jobId) where.jobId = filters.jobId;

  if (filters.search?.trim()) {
    const q = filters.search.trim();
    where.OR = [
      { stripeTransferId: { contains: q, mode: 'insensitive' } },
      { bankReference: { contains: q, mode: 'insensitive' } },
      { note: { contains: q, mode: 'insensitive' } },
      { job: { jobRef: { contains: q, mode: 'insensitive' } } },
      { job: { title: { contains: q, mode: 'insensitive' } } },
    ];
    if (/^[0-9a-f-]{36}$/i.test(q)) {
      where.OR.push({ id: q }, { jobId: q });
    }
  }

  const orderBy = detailOrderBy<Prisma.PayoutOrderByWithRelationInput>(
    filters,
    TRADER_PAYOUT_SORT_MAP,
    'createdAt'
  );

  const [total, rows] = await Promise.all([
    prisma.payout.count({ where }),
    prisma.payout.findMany({
      where,
      skip,
      take: limit,
      orderBy,
      include: { job: { select: { id: true, jobRef: true, title: true } } },
    }),
  ]);

  return {
    meta: { total, page, limit, totalPages: Math.ceil(total / limit) || 0 },
    payouts: rows.map((p) => serializePayout(p, trader)),
  };
};

/** Jobs with customer-paid amounts — balances for the admin payout UI. */
export const listTraderPayoutJobs = async (
  traderId: string,
  filters: {
    page?: string;
    limit?: string;
    search?: string;
    payoutStatus?: JobPayoutBalanceStatus;
    eligibleOnly?: boolean;
    sortBy?: string;
    sortOrder?: 'asc' | 'desc';
  }
) => {
  await assertTraderExists(traderId);

  const page = parsePage(filters.page);
  const limit = parseLimit(filters.limit);
  const skip = (page - 1) * limit;

  const jobs = await prisma.job.findMany({
    where: {
      AND: [
        { OR: [{ traderId }, { booking: { traderId } }] },
        ...(filters.search?.trim()
          ? [
              {
                OR: [
                  { jobRef: { contains: filters.search.trim(), mode: 'insensitive' as const } },
                  { title: { contains: filters.search.trim(), mode: 'insensitive' as const } },
                ],
              },
            ]
          : []),
      ],
    },
    select: jobPayoutSelect,
  });

  let rows = jobs.map(buildJobPayoutBalance).filter((b) => b.totalPayable > 0);

  if (filters.eligibleOnly) {
    rows = rows.filter((b) => b.eligibleForPayout);
  }
  if (filters.payoutStatus) {
    rows = rows.filter((b) => b.payoutStatus === filters.payoutStatus);
  }

  const sortBy = filters.sortBy || 'updatedAt';
  const dir = resolveSortDir(filters.sortOrder, 'desc');
  const keyOf = (b: ReturnType<typeof buildJobPayoutBalance>): unknown => {
    switch (sortBy) {
      case 'jobRef':
        return b.jobRef;
      case 'title':
        return b.title;
      case 'totalPayable':
        return b.totalPayable;
      case 'amountPaid':
        return b.amountPaid;
      case 'remainingBalance':
        return b.remainingBalance;
      case 'payoutStatus':
        return b.payoutStatus;
      default:
        return b.updatedAt.getTime();
    }
  };
  rows.sort((a, b) => {
    const av = keyOf(a);
    const bv = keyOf(b);
    const aNull = av === null || av === undefined || av === '';
    const bNull = bv === null || bv === undefined || bv === '';
    if (aNull || bNull) return aNull === bNull ? 0 : aNull ? 1 : -1;
    const cmp =
      typeof av === 'number' && typeof bv === 'number'
        ? av - bv
        : String(av).localeCompare(String(bv), undefined, { sensitivity: 'base', numeric: true });
    const primary = dir === 'asc' ? cmp : -cmp;
    return primary || b.updatedAt.getTime() - a.updatedAt.getTime();
  });

  const total = rows.length;
  const pageRows = rows.slice(skip, skip + limit);

  return {
    meta: { total, page, limit, totalPages: Math.ceil(total / limit) || 0 },
    jobs: pageRows,
  };
};

/** Single-job payout balance + installment history (payout modal). */
export const getTraderJobPayoutSummary = async (traderId: string, jobId: string) => {
  const trader = await assertTraderExists(traderId);
  const [job, installments] = await Promise.all([
    prisma.job.findFirst({
      where: { id: jobId, OR: [{ traderId }, { booking: { traderId } }] },
      select: jobPayoutSelect,
    }),
    prisma.payout.findMany({
      where: { traderId, jobId },
      orderBy: { createdAt: 'desc' },
      include: { job: { select: { id: true, jobRef: true, title: true } } },
    }),
  ]);
  if (!job) throw new NotFoundError('Job not found for this trader.');

  const balance = buildJobPayoutBalance(job);
  return {
    ...balance,
    bank: {
      bankName: trader.bankName,
      bankHolderName: trader.bankHolderName,
      accountNumberMasked: trader.accountNumber ? `****${trader.accountNumber.slice(-4)}` : null,
    },
    installments: installments.map((p) => serializePayout(p, trader, balance)),
  };
};

/**
 * Record a manual bank payout installment for a job.
 * Customer must already have paid; amount cannot exceed remainingBalance.
 */
export const createTraderPayout = async (
  adminId: string,
  adminLabel: string,
  traderId: string,
  input: CreateTraderPayoutInput
) => {
  const trader = await assertTraderExists(traderId);

  const job = await prisma.job.findFirst({
    where: { id: input.jobId, OR: [{ traderId }, { booking: { traderId } }] },
    select: jobPayoutSelect,
  });
  if (!job) {
    throw new NotFoundError('Job not found for this trader.');
  }

  const balance = buildJobPayoutBalance(job);
  if (balance.totalPayable <= 0) {
    throw new BadRequestError('This job has no customer-paid amount eligible for trader payout yet.', {
      code: 'JOB_NOT_ELIGIBLE_FOR_PAYOUT',
      data: balance,
    });
  }
  if (balance.availableToRequest <= 0) {
    throw new BadRequestError(
      balance.remainingBalance <= 0
        ? 'This job is already fully paid out to the trader.'
        : 'This job has no available balance (open payout requests cover the remainder).',
      {
        code:
          balance.remainingBalance <= 0
            ? 'JOB_PAYOUT_ALREADY_COMPLETE'
            : 'JOB_PAYOUT_BALANCE_RESERVED',
        data: balance,
      }
    );
  }
  if (input.amount - balance.availableToRequest > 0.001) {
    throw new BadRequestError(
      `Amount exceeds available balance (${balance.availableToRequest} ${balance.currencyCode}).`,
      {
        code: 'PAYOUT_EXCEEDS_REMAINING',
        data: { ...balance, requestedAmount: input.amount },
      }
    );
  }

  const currencyCode = input.currencyCode ?? balance.currencyCode ?? 'EUR';
  const now = new Date();

  const payout = await prisma.payout.create({
    data: {
      traderId,
      jobId: job.id,
      amount: input.amount,
      currencyCode,
      status: PayoutStatus.COMPLETED,
      note: input.note ?? null,
      bankReference: input.bankReference ?? null,
      processedById: adminId,
      processedAt: now,
    },
    include: { job: { select: { id: true, jobRef: true, title: true } } },
  });

  const refreshed = await prisma.job.findFirst({
    where: { id: job.id },
    select: jobPayoutSelect,
  });
  const nextBalance = refreshed ? buildJobPayoutBalance(refreshed) : balance;

  if (nextBalance.payoutStatus === 'PAID') {
    await prisma.traderPaymentRequest.updateMany({
      where: { jobId: job.id, traderId, status: 'SENT' },
      data: { status: 'PAID', paidAt: now },
    });
  }

  await prisma.auditLog.create({
    data: {
      eventType: 'TRADER_JOB_PAYOUT_RECORDED',
      actorType: ActorType.ADMIN,
      actorId: adminId,
      actorLabel: adminLabel,
      subjectType: 'Job',
      subjectId: job.id,
      description: `Recorded manual payout ${currencyCode} ${input.amount} for job ${job.jobRef ?? job.id} (remaining ${nextBalance.remainingBalance}; status ${nextBalance.payoutStatus})${input.bankReference ? ` — bank ref ${input.bankReference}` : ''}${input.note ? ` — ${input.note}` : ''}.`,
    },
  });

  const traderUser = await prisma.trader.findUnique({
    where: { id: traderId },
    select: { userId: true },
  });
  if (traderUser) {
    const { pushUserNotification } = await import('../../../sockets/realtime');
    const amountLabel = `${currencyCode} ${Number(input.amount).toFixed(2)}`;
    const jobTitle = payout.job?.title ?? 'your job';
    await pushUserNotification([traderUser.userId], {
      type: 'PAYOUT_APPROVED',
      title: 'Payout sent',
      message: `A payout of ${amountLabel} for "${jobTitle}" has been marked as paid.`,
      data: {
        payoutId: payout.id,
        jobId: payout.jobId,
        amount: money(payout.amount),
        currencyCode: payout.currencyCode,
        status: payout.status,
      },
    });
  }

  return serializePayout(payout, trader, nextBalance);
};

/**
 * Approve or reject a trader-submitted PENDING payout request.
 * approve → COMPLETED (manual bank transfer recorded); reject → FAILED (frees availableToRequest).
 */
export const reviewTraderPayoutRequest = async (
  adminId: string,
  adminLabel: string,
  traderId: string,
  payoutId: string,
  input: { action: 'approve' | 'reject'; bankReference?: string; note?: string }
) => {
  const trader = await assertTraderExists(traderId);
  const existing = await prisma.payout.findFirst({
    where: { id: payoutId, traderId },
    include: { job: { select: { id: true, jobRef: true, title: true } } },
  });
  if (!existing) throw new NotFoundError('Payout request not found.');
  if (existing.status !== PayoutStatus.PENDING && existing.status !== PayoutStatus.PROCESSING) {
    throw new BadRequestError('Only a pending payout request can be reviewed.', {
      code: 'PAYOUT_NOT_PENDING',
    });
  }

  const now = new Date();
  const approved = input.action === 'approve';

  if (approved && existing.jobId) {
    const job = await prisma.job.findFirst({
      where: { id: existing.jobId, traderId },
      select: jobPayoutSelect,
    });
    if (job) {
      // remainingBalance ignores PENDING — room left vs COMPLETED payouts only.
      const room = buildJobPayoutBalance(job).remainingBalance;
      if (money(existing.amount) - room > 0.001) {
        throw new BadRequestError(
          `Cannot approve — amount exceeds remaining balance after completed payouts (${room}).`,
          { code: 'PAYOUT_EXCEEDS_REMAINING' }
        );
      }
    }
  }

  const payout = await prisma.payout.update({
    where: { id: existing.id },
    data: {
      status: approved ? PayoutStatus.COMPLETED : PayoutStatus.FAILED,
      bankReference: approved
        ? (input.bankReference ?? existing.bankReference)
        : existing.bankReference,
      note: input.note ?? existing.note,
      processedById: adminId,
      processedAt: now,
    },
    include: { job: { select: { id: true, jobRef: true, title: true } } },
  });

  let nextBalance: ReturnType<typeof buildJobPayoutBalance> | null = null;
  if (payout.jobId) {
    const refreshed = await prisma.job.findFirst({
      where: { id: payout.jobId },
      select: jobPayoutSelect,
    });
    if (refreshed) nextBalance = buildJobPayoutBalance(refreshed);
    if (approved && nextBalance?.payoutStatus === 'PAID') {
      await prisma.traderPaymentRequest.updateMany({
        where: { jobId: payout.jobId, traderId, status: 'SENT' },
        data: { status: 'PAID', paidAt: now },
      });
    }
  }

  await prisma.auditLog.create({
    data: {
      eventType: approved ? 'TRADER_JOB_PAYOUT_APPROVED' : 'TRADER_JOB_PAYOUT_REJECTED',
      actorType: ActorType.ADMIN,
      actorId: adminId,
      actorLabel: adminLabel,
      subjectType: 'Payout',
      subjectId: payout.id,
      description: `${approved ? 'Approved' : 'Rejected'} trader payout ${payout.currencyCode} ${money(payout.amount)} for job ${payout.job?.jobRef ?? payout.jobId ?? 'n/a'}${input.bankReference ? ` — bank ref ${input.bankReference}` : ''}${input.note ? ` — ${input.note}` : ''}.`,
    },
  });

  const traderUser = await prisma.trader.findUnique({
    where: { id: traderId },
    select: { userId: true },
  });
  if (traderUser) {
    const { pushUserNotification } = await import('../../../sockets/realtime');
    const amountLabel = `${payout.currencyCode} ${money(payout.amount).toFixed(2)}`;
    const jobTitle = payout.job?.title ?? 'your job';
    await pushUserNotification([traderUser.userId], {
      type: approved ? 'PAYOUT_APPROVED' : 'PAYOUT_REJECTED',
      title: approved ? 'Payout approved' : 'Payout rejected',
      message: approved
        ? `Your payout request of ${amountLabel} for "${jobTitle}" was approved.`
        : `Your payout request of ${amountLabel} for "${jobTitle}" was rejected.`,
      data: {
        payoutId: payout.id,
        jobId: payout.jobId,
        amount: money(payout.amount),
        currencyCode: payout.currencyCode,
        status: payout.status,
      },
    });
  }

  return serializePayout(payout, trader, nextBalance);
};

// ---------------------------------------------------------------------------
// Offers
// ---------------------------------------------------------------------------

export const getTraderOffersStats = async (traderId: string) => {
  await assertTraderExists(traderId);
  const now = new Date();

  const [total, active, expired, disabled, claims, revenue] = await Promise.all([
    prisma.offer.count({ where: { traderId, offerType: OfferType.TRADER } }),
    prisma.offer.count({
      where: {
        traderId,
        offerType: OfferType.TRADER,
        status: OfferStatus.ACTIVE,
        validUntil: { gte: now },
      },
    }),
    prisma.offer.count({
      where: {
        traderId,
        offerType: OfferType.TRADER,
        OR: [
          { status: OfferStatus.EXPIRED },
          { status: OfferStatus.ACTIVE, validUntil: { lt: now } },
        ],
      },
    }),
    prisma.offer.count({
      where: { traderId, offerType: OfferType.TRADER, status: OfferStatus.DISABLED },
    }),
    prisma.offerClaim.count({ where: { offer: { traderId } } }),
    prisma.offer.aggregate({
      _sum: { revenueGenerated: true, claimsCount: true, viewsCount: true },
      where: { traderId, offerType: OfferType.TRADER },
    }),
  ]);

  return {
    totalOffers: total,
    activeOffers: active,
    expiredOffers: expired,
    disabledOffers: disabled,
    totalClaims: claims,
    totalViews: Number(revenue._sum.viewsCount ?? 0),
    revenueGenerated: money(revenue._sum.revenueGenerated),
  };
};

export const listTraderOffers = async (
  traderId: string,
  filters: {
    page?: string;
    limit?: string;
    search?: string;
    status?: OfferStatus;
    categoryId?: string;
    sortBy?: string;
    sortOrder?: 'asc' | 'desc';
    from?: string;
    to?: string;
  }
) => {
  await assertTraderExists(traderId);

  const page = parsePage(filters.page);
  const limit = parseLimit(filters.limit);
  const skip = (page - 1) * limit;
  const where: Prisma.OfferWhereInput = {
    traderId,
    offerType: OfferType.TRADER,
    ...dateRangeFilter(filters.from, filters.to, 'createdAt'),
  };

  const now = new Date();
  if (filters.status === OfferStatus.ACTIVE) {
    where.status = OfferStatus.ACTIVE;
    where.validUntil = { gte: now };
  } else if (filters.status === OfferStatus.EXPIRED) {
    where.AND = [{ OR: [{ status: OfferStatus.EXPIRED }, { status: OfferStatus.ACTIVE, validUntil: { lt: now } }] }];
  } else if (filters.status) {
    where.status = filters.status;
  }
  if (filters.categoryId) {
    where.categories = { some: { categoryId: filters.categoryId } };
  }

  if (filters.search?.trim()) {
    const q = filters.search.trim();
    where.OR = [
      { title: { contains: q, mode: 'insensitive' } },
      { offerCode: { contains: q, mode: 'insensitive' } },
      { couponCode: { contains: q, mode: 'insensitive' } },
    ];
  }

  const [total, rows] = await Promise.all([
    prisma.offer.count({ where }),
    findOfferPage(where, filters.sortBy, filters.sortOrder, skip, limit, resolveSortDir(filters.sortOrder)),
  ]);

  return {
    meta: { total, page, limit, totalPages: Math.ceil(total / limit) || 0 },
    offers: rows.map(serializeOffer),
  };
};
