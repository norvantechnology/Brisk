import {
  Prisma,
  TraderDocumentStatus,
  TraderOnboardingStatus,
  TraderType,
  VerificationStatus,
} from '@prisma/client';
import { prisma } from '../../../config/database';
import { ensureVatCertificateEntityRule } from '../../document-rules/document-rules.service';
import {
  assertDocumentRuleExists,
  getDocumentRequirementsForTrader,
  listCategoryDocumentRules,
  validateRequiredDocumentsUploaded,
} from '../../document-rules/document-rules.service';
import {
  BadRequestError,
  ForbiddenError,
  NotFoundError,
} from '../../../utils/errors';
import { logger } from '../../../utils/logger';
import {
  ONBOARDING_STEPS,
} from './onboarding.constants';
import { buildOnboardingProgress } from './onboarding-progress';
import {
  formatDocumentExpiryDate,
  parseDocumentExpiryDate,
} from '../../document-rules/document-expiry';
import { describePersonalId, validatePersonalId } from '../personal-id';
import { resolveAppNextStep } from '../../navigation/app-next-step';
import { listActiveJobsInCategories } from '../jobs/trader-my-jobs.service';
import { resolveEnabledLocation } from '../../locations/locations.service';
import type {
  BankDetailsInput,
  BusinessTypeInput,
  CategoriesInput,
  CompanyProfileInput,
  ServiceRadiusInput,
  SoloProfileInput,
  UploadDocumentInput,
} from './onboarding.validation';

const VAT_CERTIFICATE_KEY = 'vat_certificate';

/** True when trader uploaded a VAT certificate that is not rejected. */
const hasVatCertificateSubmitted = async (traderId: string) => {
  const doc = await prisma.traderDocument.findFirst({
    where: {
      traderId,
      status: { not: TraderDocumentStatus.REJECTED },
      documentRule: { documentKey: VAT_CERTIFICATE_KEY },
    },
    select: { id: true },
  });
  return Boolean(doc);
};

/**
 * VAT pricing eligibility flag:
 * - VAT number on file => registered (charge applicable VAT rates)
 * - No VAT number => not registered (0% trader VAT) — e.g. turnover below €42,500
 */
const resolveVatRegisteredFlag = (vatNumber: string | null | undefined) =>
  Boolean(String(vatNumber ?? '').trim());

type UploadedDocRecord = {
  id: string;
  documentRuleId: string;
  fileUrl: string;
  fileName: string | null;
  status: string;
  expiryDate: Date | null;
  uploadedAt: Date;
  documentRule?: {
    id: string;
    documentKey: string;
    name: string;
    scope: string;
    categoryId: string | null;
    required: boolean;
  };
};

/** Merge requirement rows with the trader's upload (one object per doc — no client-side join). */
const enrichRulesWithUploads = <T extends { id: string }>(
  rules: T[],
  documents: UploadedDocRecord[]
) => {
  const byRuleId = new Map(documents.map((doc) => [doc.documentRuleId, doc]));

  return rules.map((rule) => {
    const doc = byRuleId.get(rule.id);
    return {
      ...rule,
      uploadStatus: doc ? ('UPLOADED' as const) : ('NOT_UPLOADED' as const),
      uploadedDocument: doc
        ? {
            id: doc.id,
            fileUrl: doc.fileUrl,
            fileName: doc.fileName,
            status: doc.status,
            expiryDate: formatDocumentExpiryDate(doc.expiryDate),
            uploadedAt: doc.uploadedAt,
          }
        : null,
    };
  });
};

const buildDocumentRequirementsWithUploads = async (
  traderType: TraderType,
  categoryIds: string[],
  documents: UploadedDocRecord[],
  /** Trader-level on/off per category; omitted → every listed category is active. */
  activeByCategoryId?: Map<string, boolean>,
  /** When true, VAT certificate becomes required supporting evidence. */
  vatNumberProvided = false
) => {
  const { entityRules, categoryRules } = await getDocumentRequirementsForTrader(
    traderType,
    categoryIds
  );

  const hasVatRule = entityRules.some((rule) => rule.documentKey === VAT_CERTIFICATE_KEY);
  // Use the real DB rule (valid UUID). Never fabricate a row id: uploads would fail with "Invalid uuid".
  const vatRuleForProfile =
    vatNumberProvided && !hasVatRule ? await ensureVatCertificateEntityRule(traderType) : null;
  const entityRulesForVat = [
    ...entityRules.map((rule) =>
      rule.documentKey === VAT_CERTIFICATE_KEY && vatNumberProvided
        ? {
            ...rule,
            required: true,
            name: rule.name.includes('VAT')
              ? rule.name
              : 'VAT certificate (required — VAT-registered)',
          }
        : rule
    ),
    ...(vatRuleForProfile
      ? [
          {
            ...vatRuleForProfile,
            required: true,
            name: 'VAT certificate (required — VAT-registered)',
          } as (typeof entityRules)[number],
        ]
      : []),
  ];

  return {
    entityRules: enrichRulesWithUploads(entityRulesForVat, documents),
    // Category Wise Documents screen: one object per selected category + documents[]
    categoryRules: categoryRules.map((group) => {
      const enriched = enrichRulesWithUploads(group.documents, documents);
      const required = enriched.filter((d) => d.required);
      const uploadedRequired = required.filter((d) => d.uploadStatus === 'UPLOADED');
      const documentUpload =
        required.length === 0 || (required.length > 0 && uploadedRequired.length >= required.length);
      return {
        categoryId: group.categoryId,
        categoryName: group.categoryName,
        categoryCode: group.categoryCode,
        isActive: activeByCategoryId?.get(group.categoryId) ?? true,
        title: group.title,
        subtitle: group.subtitle,
        documentUpload,
        documentsComplete: documentUpload,
        documents: enriched,
      };
    }),
  };
};
const traderInclude = {
  categories: {
    where: { isActive: true },
    include: {
      category: { select: { id: true, name: true, categoryCode: true, iconName: true } },
    },
  },
  documents: {
    include: {
      documentRule: {
        select: {
          id: true,
          documentKey: true,
          name: true,
          scope: true,
          categoryId: true,
          required: true,
        },
      },
    },
  },
} satisfies Prisma.TraderInclude;

const assertOnboardingEditable = (trader: {
  onboardingStatus: TraderOnboardingStatus;
  verificationStatus: VerificationStatus;
}) => {
  if (
    trader.onboardingStatus === TraderOnboardingStatus.SUBMITTED ||
    trader.onboardingStatus === TraderOnboardingStatus.APPROVED
  ) {
    throw new ForbiddenError('Onboarding has already been submitted and cannot be edited.');
  }
};

/** Documents may be replaced while onboarding is in progress or awaiting admin review. */
const assertDocumentsEditable = (trader: { onboardingStatus: TraderOnboardingStatus }) => {
  if (trader.onboardingStatus === TraderOnboardingStatus.APPROVED) {
    throw new ForbiddenError('Onboarding is approved. Documents cannot be changed.');
  }
};

const ensureTraderForUser = async (userId: string) => {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      id: true,
      role: true,
      mobileVerified: true,
      emailVerified: true,
      fullName: true,
      email: true,
      mobileNumber: true,
      profilePhotoUrl: true,
    },
  });

  if (!user || user.role !== 'TRADER') {
    throw new ForbiddenError('Trader onboarding is only available for trader accounts.');
  }

  let trader = await prisma.trader.findUnique({
    where: { userId },
    include: traderInclude,
  });

  if (!trader) {
    trader = await prisma.trader.create({
      data: { userId, isVatRegistered: false },
      include: traderInclude,
    });
  }

  return { user, trader };
};

const ensureRegistration = async (userId: string, traderId: string, entityType: TraderType) => {
  const existing = await prisma.traderRegistration.findUnique({ where: { userId } });
  if (existing) {
    return existing;
  }

  return prisma.traderRegistration.create({
    data: {
      userId,
      traderId,
      entityType,
      currentStep: ONBOARDING_STEPS.BUSINESS_TYPE,
      status: 'in_progress',
      stepData: {},
    },
  });
};

const mergeStepData = (
  current: Prisma.JsonValue | null | undefined,
  stepKey: string,
  payload: unknown
): Prisma.InputJsonValue => {
  const base =
    current && typeof current === 'object' && !Array.isArray(current)
      ? (current as Record<string, unknown>)
      : {};
  return { ...base, [stepKey]: payload } as Prisma.InputJsonValue;
};

const serializeOnboardingStatus = async (
  _userId: string,
  trader: Awaited<ReturnType<typeof ensureTraderForUser>>['trader'],
  registration: { currentStep: number; entityType: TraderType; status: string; stepData: Prisma.JsonValue | null }
) => {
  const selectedCategoryIds = trader.categories.map((item) => item.categoryId);
  const documentRequirements = await buildDocumentRequirementsWithUploads(
    registration.entityType,
    selectedCategoryIds,
    trader.documents,
    undefined,
    resolveVatRegisteredFlag(trader.vatNumber)
  );
  const nextStep = await resolveAppNextStep({
    id: _userId,
    role: 'TRADER',
    mobileVerified: true,
  });

  const stepData =
    registration.stepData && typeof registration.stepData === 'object' && !Array.isArray(registration.stepData)
      ? (registration.stepData as Record<string, unknown>)
      : {};

  const progress = await buildOnboardingProgress({
    trader,
    entityType: registration.entityType,
    stepData,
  });

  // Persist advanced step when docs are done so login/status stay in sync.
  if (progress.currentStep > registration.currentStep) {
    await prisma.traderRegistration.update({
      where: { userId: _userId },
      data: { currentStep: progress.currentStep },
    });
  }

  const rawStepData = (registration.stepData as Record<string, any> | null) ?? {};
  const syncedStepData = {
    ...rawStepData,
    ...(rawStepData.company_info
      ? {
          company_info: {
            ...rawStepData.company_info,
            companyName: trader.businessName ?? rawStepData.company_info.companyName,
            croNumber: trader.croNumber ?? rawStepData.company_info.croNumber,
            vatNumber: trader.vatNumber ?? rawStepData.company_info.vatNumber,
            directorFullName: trader.directorFullName ?? rawStepData.company_info.directorFullName,
            bio: trader.bio ?? rawStepData.company_info.bio,
            yearsExperience: trader.yearsExperience ?? rawStepData.company_info.yearsExperience,
            addressLine1: trader.addressLine1 ?? rawStepData.company_info.addressLine1,
            addressLine2: trader.addressLine2 ?? rawStepData.company_info.addressLine2,
            city: trader.city ?? rawStepData.company_info.city,
            postcode: trader.postcode ?? rawStepData.company_info.postcode,
            county: trader.county ?? rawStepData.company_info.county,
            country: trader.country ?? rawStepData.company_info.country,
          },
        }
      : {}),
    ...(rawStepData.personal_info
      ? {
          personal_info: {
            ...rawStepData.personal_info,
            fullLegalName: trader.fullLegalName ?? rawStepData.personal_info.fullLegalName,
            ppsNumber: trader.ppsNumber ?? rawStepData.personal_info.ppsNumber,
            vatNumber: trader.vatNumber ?? rawStepData.personal_info.vatNumber,
            bio: trader.bio ?? rawStepData.personal_info.bio,
            yearsExperience: trader.yearsExperience ?? rawStepData.personal_info.yearsExperience,
            addressLine1: trader.addressLine1 ?? rawStepData.personal_info.addressLine1,
            addressLine2: trader.addressLine2 ?? rawStepData.personal_info.addressLine2,
            city: trader.city ?? rawStepData.personal_info.city,
            postcode: trader.postcode ?? rawStepData.personal_info.postcode,
            county: trader.county ?? rawStepData.personal_info.county,
            country: trader.country ?? rawStepData.personal_info.country,
          },
        }
      : {}),
  };

  return {
    registrationStatus: registration.status,
    onboardingStatus: trader.onboardingStatus,
    verificationStatus: trader.verificationStatus,
    entityType: registration.entityType,
    currentStep: progress.currentStep,
    totalSteps: progress.totalSteps,
    currentStepKey: progress.currentStepKey,
    nextStep,
    onboardingScreen: progress.onboardingScreen,
    steps: progress.steps,
    stepData: syncedStepData,
    selectedCategories: trader.categories.map((item) => item.category),
    allCategories: await listTraderCategoriesWithState(trader.id),
    documentRequirements,
    profile: {
      fullLegalName: trader.fullLegalName,
      businessName: trader.businessName,
      ppsNumber: trader.ppsNumber,
      ...describePersonalId(trader.country),
      croNumber: trader.croNumber,
      vatNumber: trader.vatNumber,
      /** true when VAT number is on file — trader VAT rates apply on jobs */
      isVatRegistered: resolveVatRegisteredFlag(trader.vatNumber),
      directorFullName: trader.directorFullName,
      bio: trader.bio,
      yearsExperience: trader.yearsExperience,
      addressLine1: trader.addressLine1,
      addressLine2: trader.addressLine2,
      city: trader.city,
      postcode: trader.postcode,
      county: trader.county,
      country: trader.country,
    },
    bankDetails: trader.bankDetailsSkipped
      ? { skipped: true }
      : {
          skipped: false,
          bankHolderName: trader.bankHolderName,
          bankName: trader.bankName,
          accountNumber: trader.accountNumber,
          ifscCode: trader.ifscCode,
        },
    serviceRadius: {
      serviceRadiusKm: trader.serviceRadiusKm,
      serviceRadius: trader.serviceRadius,
      serviceCenterLat: trader.serviceCenterLat ? Number(trader.serviceCenterLat) : null,
      serviceCenterLng: trader.serviceCenterLng ? Number(trader.serviceCenterLng) : null,
      serviceCenterLabel: trader.serviceCenterLabel,
    },
    user: {
      fullName: (trader as { user?: { fullName: string } }).user?.fullName ?? null,
      email: (trader as { user?: { email: string } }).user?.email ?? null,
      mobileNumber: (trader as { user?: { mobileNumber: string } }).user?.mobileNumber ?? null,
      profilePhotoUrl:
        trader.profilePhotoUrl ??
        (trader as { user?: { profilePhotoUrl: string | null } }).user?.profilePhotoUrl ??
        null,
    },
  };
};

export const getOnboardingStatus = async (userId: string) => {
  const { trader, user } = await ensureTraderForUser(userId);

  const registration = await prisma.traderRegistration.findUnique({ where: { userId } });
  if (!registration) {
    const nextStep = await resolveAppNextStep(user);
    return {
      started: false,
      nextStep,
      onboardingScreen: 'business_verification',
      onboardingStatus: trader.onboardingStatus,
      verificationStatus: trader.verificationStatus,
      message: 'Trader onboarding not started. Call POST /traders/onboarding/start when entering onboarding.',
    };
  }

  const traderWithUser = await prisma.trader.findUnique({
    where: { userId },
    include: {
      ...traderInclude,
      user: {
        select: {
          fullName: true,
          email: true,
          mobileNumber: true,
          profilePhotoUrl: true,
        },
      },
    },
  });

  return {
    started: true,
    ...(await serializeOnboardingStatus(userId, traderWithUser!, registration)),
  };
};

export const startOnboarding = async (userId: string) => {
  const { trader } = await ensureTraderForUser(userId);

  const registration = await ensureRegistration(userId, trader.id, trader.traderType);

  if (trader.onboardingStatus === TraderOnboardingStatus.NOT_STARTED) {
    await prisma.trader.update({
      where: { id: trader.id },
      data: { onboardingStatus: TraderOnboardingStatus.IN_PROGRESS },
    });
  }

  const updatedTrader = await prisma.trader.findUnique({
    where: { userId },
    include: {
      ...traderInclude,
      user: {
        select: {
          fullName: true,
          email: true,
          mobileNumber: true,
          profilePhotoUrl: true,
        },
      },
    },
  });

  return serializeOnboardingStatus(userId, updatedTrader!, registration);
};

export const saveBusinessType = async (userId: string, input: BusinessTypeInput) => {
  const { trader } = await ensureTraderForUser(userId);
  assertOnboardingEditable(trader);

  const registration = await ensureRegistration(userId, trader.id, input.entityType as TraderType);
  const entityChanged = registration.entityType !== input.entityType;

  await prisma.$transaction(async (tx) => {
    await tx.trader.update({
      where: { id: trader.id },
      data: { traderType: input.entityType as TraderType },
    });

    if (entityChanged) {
      await tx.traderCategory.deleteMany({ where: { traderId: trader.id } });
      await tx.traderDocument.deleteMany({ where: { traderId: trader.id } });
    }

    await tx.traderRegistration.update({
      where: { userId },
      data: {
        entityType: input.entityType as TraderType,
        currentStep: Math.max(registration.currentStep, ONBOARDING_STEPS.PROFILE_INFO),
        stepData: mergeStepData(registration.stepData, 'business_type', input),
        status: 'in_progress',
      },
    });
  });

  return getOnboardingStatus(userId);
};

export const getDocumentRequirements = async (
  userId: string,
  query?: { categoryId?: string; categoryIds?: string | string[] }
) => {
  const { trader } = await ensureTraderForUser(userId);
  const registration = await prisma.traderRegistration.findUnique({ where: { userId } });
  if (!registration) {
    throw new BadRequestError('Start onboarding first via POST /traders/onboarding/start.');
  }

  // Active trades only so document requirements match currently selected categories dynamically.
  const traderCategories = await prisma.traderCategory.findMany({
    where: { traderId: trader.id, isActive: true },
    orderBy: { createdAt: 'asc' },
    select: { categoryId: true, isActive: true },
  });
  let categoryIds = traderCategories.map((item) => item.categoryId);

  if (query?.categoryId) {
    const targetId = query.categoryId.trim();
    categoryIds = categoryIds.filter((id) => id === targetId);
    // If the category is valid but not yet active in DB for this trader, still resolve it so they can see requirements
    if (categoryIds.length === 0) {
      const catExists = await prisma.category.findUnique({ where: { id: targetId } });
      if (catExists) {
        categoryIds = [targetId];
      }
    }
  } else if (query?.categoryIds) {
    const requested = Array.isArray(query.categoryIds)
      ? query.categoryIds
      : query.categoryIds.split(',').map((s) => s.trim());
    categoryIds = categoryIds.filter((id) => requested.includes(id));
  }

  const activeByCategoryId = new Map(
    traderCategories.map((item) => [item.categoryId, item.isActive])
  );
  const documents = await prisma.traderDocument.findMany({
    where: { traderId: trader.id },
    select: {
      id: true,
      documentRuleId: true,
      fileUrl: true,
      fileName: true,
      status: true,
      expiryDate: true,
      uploadedAt: true,
    },
  });

  return buildDocumentRequirementsWithUploads(
    registration.entityType,
    categoryIds,
    documents,
    activeByCategoryId,
    resolveVatRegisteredFlag(trader.vatNumber)
  );
};

export const uploadDocument = async (
  userId: string,
  input: UploadDocumentInput,
  options?: { allowAfterSubmit?: boolean }
) => {
  const { trader, user } = await ensureTraderForUser(userId);
  if (!options?.allowAfterSubmit) {
    assertDocumentsEditable(trader);
  }

  const registration = await prisma.traderRegistration.findUnique({ where: { userId } });
  if (!registration) {
    throw new BadRequestError('Start onboarding first via POST /traders/onboarding/start.');
  }

  const rule = await assertDocumentRuleExists(input.documentRuleId);

  if (rule.scope === 'CATEGORY') {
    // Inactive trades stay on the profile — their docs can be uploaded before reactivating.
    const linked = rule.categoryId
      ? await prisma.traderCategory.findUnique({
          where: { traderId_categoryId: { traderId: trader.id, categoryId: rule.categoryId } },
          select: { categoryId: true },
        })
      : null;
    if (!linked) {
      throw new BadRequestError('This document belongs to a category you have not selected.');
    }
  }

  if (rule.traderType && rule.traderType !== registration.entityType) {
    throw new BadRequestError('This document is not required for your business type.');
  }

  const saved = await prisma.traderDocument.upsert({
    where: {
      traderId_documentRuleId: {
        traderId: trader.id,
        documentRuleId: input.documentRuleId,
      },
    },
    create: {
      traderId: trader.id,
      documentRuleId: input.documentRuleId,
      fileUrl: input.fileUrl,
      fileName: input.fileName,
      expiryDate: parseDocumentExpiryDate(input.expiryDate),
    },
    update: {
      fileUrl: input.fileUrl,
      fileName: input.fileName,
      // New file replaces the old one — its expiry date must not carry over.
      expiryDate: parseDocumentExpiryDate(input.expiryDate),
      expiryReminderStage: null,
      status: 'PENDING',
      rejectionReason: null,
    },
    select: {
      id: true,
      fileName: true,
      documentRuleId: true,
    },
  });

  // Notify admins when document is for review (profile / post-submit), not early onboarding drafts.
  const shouldNotifyAdmin =
    Boolean(options?.allowAfterSubmit) ||
    trader.onboardingStatus === TraderOnboardingStatus.SUBMITTED ||
    trader.onboardingStatus === TraderOnboardingStatus.APPROVED ||
    trader.onboardingStatus === TraderOnboardingStatus.REJECTED;

  if (shouldNotifyAdmin) {
    void import('../../../services/trader-onboarding-notify.service').then(
      ({ notifyAdminTraderDocumentUploaded }) =>
        notifyAdminTraderDocumentUploaded({
          traderId: trader.id,
          traderUserId: user.id,
          fullName: user.fullName,
          email: user.email,
          documentId: saved.id,
          documentRuleId: saved.documentRuleId,
          documentName: rule.name,
          fileName: saved.fileName,
        })
    );
  }

  if (!options?.allowAfterSubmit) {
    if (registration.currentStep === ONBOARDING_STEPS.ENTITY_DOCUMENTS) {
      const { complete } = await validateRequiredDocumentsUploaded(
        trader.id,
        registration.entityType,
        []
      );
      if (complete) {
        await prisma.traderRegistration.update({
          where: { userId },
          data: { currentStep: ONBOARDING_STEPS.CATEGORIES },
        });
      }
    } else if (registration.currentStep === ONBOARDING_STEPS.CATEGORY_DOCUMENTS) {
      const categoryIds = trader.categories.map((item) => item.categoryId);
      const { complete } = await validateRequiredDocumentsUploaded(
        trader.id,
        registration.entityType,
        categoryIds
      );
      if (complete) {
        await prisma.traderRegistration.update({
          where: { userId },
          data: { currentStep: ONBOARDING_STEPS.SERVICE_RADIUS },
        });
      }
    }
  }

  return getOnboardingStatus(userId);
};

export const removeDocument = async (
  userId: string,
  documentRuleOrDocId: string,
  options?: { allowAfterSubmit?: boolean }
) => {
  const { trader } = await ensureTraderForUser(userId);
  if (!options?.allowAfterSubmit) {
    assertDocumentsEditable(trader);
  }

  let documentRuleId = documentRuleOrDocId;
  const existingDoc = await prisma.traderDocument.findFirst({
    where: { id: documentRuleOrDocId, traderId: trader.id },
    select: { documentRuleId: true },
  });
  if (existingDoc) {
    documentRuleId = existingDoc.documentRuleId;
  }

  const deleted = await prisma.traderDocument.deleteMany({
    where: { traderId: trader.id, documentRuleId },
  });

  if (deleted.count === 0) {
    throw new NotFoundError('Document not found for this trader.');
  }

  return getOnboardingStatus(userId);
};

/**
 * Every trade on the profile with its on/off state (Profile → Categories toggle).
 * `selectedCategories` elsewhere lists active trades only.
 */
export const listTraderCategoriesWithState = async (traderId: string) => {
  const rows = await prisma.traderCategory.findMany({
    where: {
      traderId,
      category: {
        status: { equals: 'active', mode: 'insensitive' },
      },
    },
    orderBy: { createdAt: 'asc' },
    select: {
      isActive: true,
      category: { select: { id: true, name: true, categoryCode: true, iconName: true } },
    },
  });
  return rows.map((row) => ({ ...row.category, isActive: row.isActive }));
};

/**
 * Reactivation gate: every required document for the trades must be uploaded and not rejected
 * (same required-document rule as onboarding submit).
 */
const assertCategoryDocumentsReady = async (
  traderId: string,
  traderType: TraderType,
  categoryIds: string[]
) => {
  if (!categoryIds.length) return;
  const required = (await listCategoryDocumentRules(categoryIds, traderType)).filter(
    (rule) => rule.required
  );
  if (!required.length) return;

  const uploads = await prisma.traderDocument.findMany({
    where: { traderId, documentRuleId: { in: required.map((rule) => rule.id) } },
    select: { documentRuleId: true, status: true },
  });
  const statusByRule = new Map(uploads.map((doc) => [doc.documentRuleId, doc.status]));
  const missingDocuments = required
    .filter((rule) => {
      const status = statusByRule.get(rule.id);
      return status === undefined || status === TraderDocumentStatus.REJECTED;
    })
    .map((rule) => ({
      documentRuleId: rule.id,
      name: rule.name,
      categoryId: rule.categoryId,
      categoryName: rule.category?.name ?? null,
      reason: statusByRule.has(rule.id) ? ('REJECTED' as const) : ('NOT_UPLOADED' as const),
    }));

  if (missingDocuments.length) {
    throw new BadRequestError(
      `Upload the required documents before reactivating: ${missingDocuments.map((d) => d.name).join(', ')}.`,
      { code: 'CATEGORY_DOCUMENTS_REQUIRED', data: { missingDocuments } }
    );
  }
};

/** A trade with running jobs (My Jobs → Active) cannot be deactivated until those jobs finish. */
const assertNoActiveJobsInCategories = async (traderId: string, categoryIds: string[]) => {
  if (!categoryIds.length) return;
  const activeJobs = await listActiveJobsInCategories(traderId, categoryIds);
  if (activeJobs.length) {
    throw new BadRequestError(
      `You have ${activeJobs.length} active job${activeJobs.length === 1 ? '' : 's'} in this category. Complete or cancel ${activeJobs.length === 1 ? 'it' : 'them'} before deactivating.`,
      {
        code: 'CATEGORY_HAS_ACTIVE_JOBS',
        data: { activeJobsCount: activeJobs.length, activeJobs },
      }
    );
  }
};

/** Keep legacy `trader.categoryId` (also used for job matching) pointing at an active trade. */
const syncPrimaryCategory = async (
  tx: Prisma.TransactionClient,
  traderId: string,
  currentPrimaryId: string | null
) => {
  const active = await tx.traderCategory.findMany({
    where: { traderId, isActive: true },
    orderBy: { createdAt: 'asc' },
    select: { categoryId: true },
  });
  if (active.length === 0) {
    throw new BadRequestError('At least one trade category must stay active.', {
      code: 'LAST_ACTIVE_CATEGORY',
    });
  }
  if (currentPrimaryId && active.some((c) => c.categoryId === currentPrimaryId)) return;
  await tx.trader.update({
    where: { id: traderId },
    data: { categoryId: active[0].categoryId },
  });
};

/** Profile → Categories: activate / deactivate one of the trader's existing trades. */
export const setTraderCategoryActive = async (
  userId: string,
  categoryId: string,
  isActive: boolean
) => {
  const { trader, user } = await ensureTraderForUser(userId);
  const link = await prisma.traderCategory.findUnique({
    where: { traderId_categoryId: { traderId: trader.id, categoryId } },
    select: { isActive: true },
  });
  if (!link) {
    throw new NotFoundError('This trade category is not on your profile.');
  }
  let activatedCategoryName: string | null = null;
  if (isActive && !link.isActive) {
    const category = await prisma.category.findFirst({
      where: {
        id: categoryId,
        status: { equals: 'active', mode: 'insensitive' },
      },
      select: { id: true, name: true },
    });
    if (!category) {
      throw new BadRequestError('This category is no longer available.', {
        code: 'CATEGORY_INACTIVE',
      });
    }
    activatedCategoryName = category.name;
    await assertCategoryDocumentsReady(trader.id, trader.traderType, [categoryId]);
  }
  if (!isActive && link.isActive) {
    await assertNoActiveJobsInCategories(trader.id, [categoryId]);
  }

  if (link.isActive !== isActive) {
    await prisma.$transaction(async (tx) => {
      await tx.traderCategory.update({
        where: { traderId_categoryId: { traderId: trader.id, categoryId } },
        data: { isActive },
      });
      await syncPrimaryCategory(tx, trader.id, trader.categoryId);
    });

    if (isActive && activatedCategoryName) {
      void import('../../../services/trader-onboarding-notify.service').then(
        ({ notifyTraderCategoryAdded }) =>
          notifyTraderCategoryAdded({
            userId,
            fullName: user.fullName || trader.businessName || 'Trader',
            email: user.email,
            categoryNames: [activatedCategoryName!],
          })
      );
    }
  }

  return getOnboardingStatus(userId);
};

export const saveCategories = async (
  userId: string,
  input: CategoriesInput,
  options?: { allowAfterSubmit?: boolean }
) => {
  const { trader, user } = await ensureTraderForUser(userId);
  if (!options?.allowAfterSubmit) {
    assertOnboardingEditable(trader);
  }

  const registration = await ensureRegistration(userId, trader.id, trader.traderType);

  const categories = await prisma.category.findMany({
    where: {
      id: { in: input.categoryIds },
      status: { equals: 'active', mode: 'insensitive' },
    },
    select: { id: true, name: true },
  });

  if (categories.length !== input.categoryIds.length) {
    throw new BadRequestError('One or more selected categories are invalid or inactive.');
  }

  const selectedIds = [...new Set(input.categoryIds)];

  if (options?.allowAfterSubmit) {
    // Profile: trades are never deleted. Selected → active.
    // Default (replace !== false) deactivates omitted trades so selection matches categoryIds.
    // Pass replace: false explicitly for merge mode without deactivating unselected trades.
    const replace = (input as { replace?: boolean }).replace !== false;
    const existingActiveIds = new Set(
      trader.categories.filter((c) => c.isActive).map((c) => c.categoryId)
    );
    const addedIds = selectedIds.filter((id) => !existingActiveIds.has(id));

    await prisma.$transaction(async (tx) => {
      for (const categoryId of selectedIds) {
        await tx.traderCategory.upsert({
          where: { traderId_categoryId: { traderId: trader.id, categoryId } },
          update: { isActive: true },
          create: { traderId: trader.id, categoryId },
        });
      }
      if (replace) {
        await tx.traderCategory.updateMany({
          where: { traderId: trader.id, categoryId: { notIn: selectedIds } },
          data: { isActive: false },
        });
      }
      await syncPrimaryCategory(tx, trader.id, trader.categoryId);
    });

    if (addedIds.length > 0) {
      const addedNames = categories
        .filter((c) => addedIds.includes(c.id))
        .map((c) => c.name);
      if (addedNames.length > 0) {
        void import('../../../services/trader-onboarding-notify.service').then(
          ({ notifyTraderCategoryAdded }) =>
            notifyTraderCategoryAdded({
              userId,
              fullName: user.fullName || trader.businessName || 'Trader',
              email: user.email,
              categoryNames: addedNames,
            })
        );
      }
    }

    return getOnboardingStatus(userId);
  }

  const nextCategoryIds = selectedIds;
  const existingIds = new Set(trader.categories.map((c) => c.categoryId));
  const newlyAddedInDraft = nextCategoryIds.filter((id) => !existingIds.has(id));

  await prisma.$transaction(async (tx) => {
    await tx.traderCategory.deleteMany({ where: { traderId: trader.id } });
    await tx.traderCategory.createMany({
      data: nextCategoryIds.map((categoryId) => ({ traderId: trader.id, categoryId })),
    });

    // Keep category-scoped uploads when a trade is deselected.
    // Re-selecting restores uploadStatus without forcing a re-upload.

    await tx.trader.update({
      where: { id: trader.id },
      data: { categoryId: nextCategoryIds[0] },
    });

    if (!options?.allowAfterSubmit) {
      await tx.traderRegistration.update({
        where: { userId },
        data: {
          currentStep: Math.max(registration.currentStep, ONBOARDING_STEPS.CATEGORY_DOCUMENTS),
          stepData: mergeStepData(registration.stepData, 'categories', {
            categoryIds: nextCategoryIds,
          }),
        },
      });
    }
  });

  if (newlyAddedInDraft.length > 0) {
    const addedNames = categories
      .filter((c) => newlyAddedInDraft.includes(c.id))
      .map((c) => c.name);
    if (addedNames.length > 0) {
      void import('../../../services/trader-onboarding-notify.service').then(
        ({ notifyTraderCategoryAdded }) =>
          notifyTraderCategoryAdded({
            userId,
            fullName: user.fullName || trader.businessName || 'Trader',
            email: user.email,
            categoryNames: addedNames,
          })
      );
    }
  }

  return getOnboardingStatus(userId);
};

export const saveSoloProfile = async (
  userId: string,
  input: SoloProfileInput,
  options?: { allowAfterSubmit?: boolean }
) => {
  const { trader } = await ensureTraderForUser(userId);
  if (!options?.allowAfterSubmit) {
    assertOnboardingEditable(trader);
  }

  const registration = await prisma.traderRegistration.findUnique({ where: { userId } });
  const entityType = registration?.entityType ?? trader.traderType;
  if (entityType !== TraderType.SOLO) {
    throw new BadRequestError('Personal info step is only for Sole Trader accounts.');
  }

  const personalId = validatePersonalId(
    (input.ppsNumber ?? input.niNumber)!,
    input.country ?? trader.country
  );

  const location = await resolveEnabledLocation(input.country, input.county);
  const cleanVatNumber = input.vatNumber?.trim() || null;

  await prisma.trader.update({
    where: { id: trader.id },
    data: {
      fullLegalName: input.fullLegalName,
      ppsNumber: personalId,
      vatNumber: cleanVatNumber,
      // Sole traders: VAT number collected here. Empty => non-VAT / below €42,500 => 0% VAT.
      isVatRegistered: resolveVatRegisteredFlag(cleanVatNumber),
      bio: input.bio,
      yearsExperience: input.yearsExperience ?? 0,
      addressLine1: input.addressLine1,
      addressLine2: input.addressLine2,
      city: input.city,
      postcode: input.postcode,
      country: location.country,
      county: location.county,
    },
  });

  if (registration) {
    await prisma.traderRegistration.update({
      where: { userId },
      data: {
        ...(options?.allowAfterSubmit
          ? {}
          : { currentStep: Math.max(registration.currentStep, ONBOARDING_STEPS.BANK_DETAILS) }),
        stepData: mergeStepData(registration.stepData, 'personal_info', {
          ...input,
          country: location.country,
          county: location.county,
        }),
      },
    });
  }

  return getOnboardingStatus(userId);
};

export const saveCompanyProfile = async (
  userId: string,
  input: CompanyProfileInput,
  options?: { allowAfterSubmit?: boolean }
) => {
  const { trader } = await ensureTraderForUser(userId);
  if (!options?.allowAfterSubmit) {
    assertOnboardingEditable(trader);
  }

  const registration = await prisma.traderRegistration.findUnique({ where: { userId } });
  const entityType = registration?.entityType ?? trader.traderType;
  if (entityType !== TraderType.COMPANY) {
    throw new BadRequestError('Company info step is only for Company Trader accounts.');
  }

  const location = await resolveEnabledLocation(input.country, input.county);
  const cleanVatNumber = input.vatNumber?.trim() || null;

  await prisma.trader.update({
    where: { id: trader.id },
    data: {
      businessName: input.companyName,
      croNumber: input.croNumber,
      vatNumber: cleanVatNumber,
      // Company: VAT number from signup. Empty => treat as non-VAT-registered (0% trader VAT).
      isVatRegistered: resolveVatRegisteredFlag(cleanVatNumber),
      directorFullName: input.directorFullName,
      bio: input.bio,
      yearsExperience: input.yearsExperience ?? 0,
      addressLine1: input.addressLine1,
      addressLine2: input.addressLine2,
      city: input.city,
      postcode: input.postcode,
      country: location.country,
      county: location.county,
    },
  });

  if (registration) {
    await prisma.traderRegistration.update({
      where: { userId },
      data: {
        ...(options?.allowAfterSubmit
          ? {}
          : { currentStep: Math.max(registration.currentStep, ONBOARDING_STEPS.BANK_DETAILS) }),
        stepData: mergeStepData(registration.stepData, 'company_info', {
          ...input,
          country: location.country,
          county: location.county,
        }),
      },
    });
  }

  return getOnboardingStatus(userId);
};

export const saveBankDetails = async (userId: string, input: BankDetailsInput) => {
  const { trader } = await ensureTraderForUser(userId);
  assertOnboardingEditable(trader);

  const registration = await prisma.traderRegistration.findUnique({ where: { userId } });
  if (!registration) {
    throw new BadRequestError('Start onboarding first via POST /traders/onboarding/start.');
  }

  await prisma.$transaction([
    prisma.trader.update({
      where: { id: trader.id },
      data: input.skip
        ? { bankDetailsSkipped: true, bankHolderName: null, bankName: null, accountNumber: null, ifscCode: null }
        : {
            bankDetailsSkipped: false,
            bankHolderName: input.bankHolderName!,
            bankName: input.bankName!,
            accountNumber: input.accountNumber!,
            ifscCode: input.ifscCode!,
          },
    }),
    prisma.traderRegistration.update({
      where: { userId },
      data: {
        currentStep: Math.max(registration.currentStep, ONBOARDING_STEPS.ENTITY_DOCUMENTS),
        stepData: mergeStepData(registration.stepData, 'bank_details', input),
      },
    }),
  ]);

  return getOnboardingStatus(userId);
};

export const saveServiceRadius = async (userId: string, input: ServiceRadiusInput) => {
  const { trader } = await ensureTraderForUser(userId);

  const registration = await prisma.traderRegistration.findUnique({ where: { userId } });

  await prisma.$transaction([
    prisma.trader.update({
      where: { id: trader.id },
      data: {
        serviceRadiusKm: input.serviceRadiusKm,
        serviceRadius: `${input.serviceRadiusKm} km`,
        serviceCenterLat: input.serviceCenterLat ?? trader.serviceCenterLat,
        serviceCenterLng: input.serviceCenterLng ?? trader.serviceCenterLng,
        serviceCenterLabel: input.serviceCenterLabel ?? trader.serviceCenterLabel,
      },
    }),
    ...(registration
      ? [
          prisma.traderRegistration.update({
            where: { userId },
            data: {
              currentStep: ONBOARDING_STEPS.SERVICE_RADIUS,
              stepData: mergeStepData(registration.stepData, 'service_radius', input),
            },
          }),
        ]
      : []),
  ]);

  return getOnboardingStatus(userId);
};

export const saveProgress = async (userId: string) => {
  const status = await getOnboardingStatus(userId);
  if (!status.started) {
    throw new BadRequestError('Start onboarding first via POST /traders/onboarding/start.');
  }
  return status;
};

const validateProfileComplete = (
  trader: Awaited<ReturnType<typeof ensureTraderForUser>>['trader'],
  entityType: TraderType
) => {
  const missing: string[] = [];

  if (entityType === TraderType.SOLO) {
    if (!trader.fullLegalName) missing.push('fullLegalName');
    if (!trader.ppsNumber) missing.push('ppsNumber');
  } else {
    if (!trader.businessName) missing.push('companyName');
    if (!trader.croNumber) missing.push('croNumber');
    if (!trader.directorFullName) missing.push('directorFullName');
  }

  if (!trader.addressLine1) missing.push('addressLine1');
  if (!trader.city) missing.push('city');
  if (!trader.postcode) missing.push('postcode');

  return missing;
};

export const submitOnboarding = async (userId: string) => {
  const { trader, user } = await ensureTraderForUser(userId);
  assertOnboardingEditable(trader);

  const registration = await prisma.traderRegistration.findUnique({ where: { userId } });
  if (!registration) {
    throw new BadRequestError('Start onboarding first via POST /traders/onboarding/start.');
  }

  const profileMissing = validateProfileComplete(trader, registration.entityType);
  if (profileMissing.length) {
    throw new BadRequestError(`Complete your profile information. Missing: ${profileMissing.join(', ')}`);
  }

  if (!trader.bankDetailsSkipped) {
    if (!trader.bankHolderName || !trader.bankName || !trader.accountNumber || !trader.ifscCode) {
      throw new BadRequestError('Add bank details or choose "Skip for now" before submitting.');
    }
  }

  // Only entity verification documents (Proof of ID, etc.) are mandatory for onboarding submission.
  // Category certificates are optional at onboarding and enforced per category when accepting/undertaking jobs.
  const { complete, missing } = await validateRequiredDocumentsUploaded(
    trader.id,
    registration.entityType,
    []
  );

  if (!complete) {
    throw new BadRequestError(`Upload all required verification documents before submitting. Missing: ${missing.join(', ')}`);
  }

  // VAT policy: if VAT number is provided, supporting VAT certificate must also be submitted.
  // No VAT number => non-VAT-registered / below €42,500 threshold => 0% trader VAT (no cert needed).
  if (resolveVatRegisteredFlag(trader.vatNumber)) {
    const vatCertOk = await hasVatCertificateSubmitted(trader.id);
    if (!vatCertOk) {
      throw new BadRequestError(
        'Upload your VAT certificate to confirm VAT registration, or clear the VAT number if you are not VAT-registered (annual service turnover below €42,500).'
      );
    }
  }

  await prisma.$transaction([
    prisma.trader.update({
      where: { id: trader.id },
      data: {
        isVatRegistered: resolveVatRegisteredFlag(trader.vatNumber),
        onboardingStatus: TraderOnboardingStatus.SUBMITTED,
        onboardingSubmittedAt: new Date(),
        verificationStatus: VerificationStatus.PENDING,
      },
    }),
    prisma.traderRegistration.update({
      where: { userId },
      data: {
        status: 'submitted',
        currentStep: ONBOARDING_STEPS.SERVICE_RADIUS,
      },
    }),
  ]);

  void import('../../../services/trader-onboarding-notify.service')
    .then(({ notifyAdminTraderPendingApproval }) =>
      notifyAdminTraderPendingApproval({
        traderId: trader.id,
        traderUserId: userId,
        fullName: user.fullName,
        email: user.email,
        mobileNumber: user.mobileNumber,
      })
    )
    .catch((err) => {
      // Do not fail submit if notify/email fails — log for ops.
      logger.warn('[ONBOARDING] Pending-approval notify failed', {
        err: err instanceof Error ? err.message : String(err),
      });
    });

  return getOnboardingStatus(userId);
};
