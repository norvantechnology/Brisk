import { DocumentRuleScope, TraderType } from '@prisma/client';
import { prisma } from '../../config/database';
import { ConflictError, NotFoundError } from '../../utils/errors';

export type DocumentRuleInput = {
  documentKey: string;
  name: string;
  description?: string | null;
  required?: boolean;
  acceptedFormats?: string | null;
  sortOrder?: number;
  status?: string;
};

const serializeRule = (rule: {
  id: string;
  scope: DocumentRuleScope;
  traderType: TraderType | null;
  categoryId: string | null;
  documentKey: string;
  name: string;
  description: string | null;
  required: boolean;
  acceptedFormats: string | null;
  sortOrder: number;
  status: string;
}) => ({
  id: rule.id,
  scope: rule.scope,
  traderType: rule.traderType,
  categoryId: rule.categoryId,
  documentKey: rule.documentKey,
  name: rule.name,
  description: rule.description,
  required: rule.required,
  acceptedFormats: rule.acceptedFormats,
  sortOrder: rule.sortOrder,
  status: rule.status,
});

/**
 * VAT certificate rule for sole / company traders (ENTITY scope).
 * Returns the real DB rule (real UUID id) so uploads can bind to it.
 * Creates the rule if the seed never ran for this trader type.
 * Returns null only when an admin has deliberately deactivated it.
 */
export const ensureVatCertificateEntityRule = async (traderType: TraderType) => {
  const existing = await prisma.documentRule.findFirst({
    where: { scope: DocumentRuleScope.ENTITY, traderType, documentKey: 'vat_certificate' },
  });
  if (existing) {
    return existing.status === 'active' ? serializeRule(existing) : null;
  }
  const created = await prisma.documentRule.create({
    data: {
      scope: DocumentRuleScope.ENTITY,
      traderType,
      documentKey: 'vat_certificate',
      name: 'VAT certificate (if VAT-registered)',
      description: 'Upload your VAT registration certificate.',
      required: false,
      sortOrder: traderType === TraderType.SOLO ? 6 : 10,
    },
  });
  return serializeRule(created);
};

export const listEntityDocumentRules = async (traderType: TraderType) => {
  const rules = await prisma.documentRule.findMany({
    where: {
      scope: DocumentRuleScope.ENTITY,
      traderType,
      status: 'active',
    },
    orderBy: { sortOrder: 'asc' },
  });
  return rules
    .filter((r) => {
      const key = r.documentKey.toLowerCase();
      // Insurance is disabled at this stage
      if (key.includes('insurance')) return false;
      // Garda vetting not required at this stage
      if (key.includes('garda')) return false;
      // Sole traders do NOT need proof of address
      if (traderType === TraderType.SOLO && key.includes('address')) return false;
      return true;
    })
    .map(serializeRule);
};

export const listAdminEntityDocumentRules = async (
  traderType: TraderType,
  status?: string
) => {
  const rules = await prisma.documentRule.findMany({
    where: {
      scope: DocumentRuleScope.ENTITY,
      traderType,
      ...(status ? { status } : {}),
    },
    orderBy: { sortOrder: 'asc' },
  });
  return rules.map(serializeRule);
};

export const listCategoryDocumentRulesByCategoryId = async (categoryId: string) => {
  const rules = await prisma.documentRule.findMany({
    where: {
      scope: DocumentRuleScope.CATEGORY,
      categoryId,
      status: 'active',
    },
    orderBy: { sortOrder: 'asc' },
  });
  return rules.map(serializeRule);
};

export const listAdminCategoryDocumentRules = async (
  categoryId: string,
  status?: string
) => {
  const rules = await prisma.documentRule.findMany({
    where: {
      scope: DocumentRuleScope.CATEGORY,
      categoryId,
      ...(status ? { status } : {}),
    },
    orderBy: { sortOrder: 'asc' },
  });
  return rules.map(serializeRule);
};
export const listCategoryDocumentRules = async (
  categoryIds: string[],
  traderType: TraderType
) => {
  if (!categoryIds.length) {
    return [];
  }

  const rules = await prisma.documentRule.findMany({
    where: {
      scope: DocumentRuleScope.CATEGORY,
      categoryId: { in: categoryIds },
      OR: [{ traderType }, { traderType: null }],
      status: 'active',
    },
    orderBy: [{ sortOrder: 'asc' }],
    include: {
      category: { select: { id: true, name: true, categoryCode: true } },
    },
  });

  return rules
    .filter((r) => !r.documentKey.toLowerCase().includes('insurance'))
    .map((rule) => ({
      ...serializeRule(rule),
      category: rule.category,
    }));
};

/** Group category rules for Category Wise Documents screen (one section per selected trade). */
export const groupCategoryDocumentRules = (
  flatRules: Array<
    ReturnType<typeof serializeRule> & {
      category: { id: string; name: string; categoryCode: string } | null;
    }
  >,
  categoryIds: string[]
) => {
  const byCategoryId = new Map<
    string,
    {
      categoryId: string;
      categoryName: string;
      categoryCode: string;
      title: string;
      subtitle: string;
      documents: Array<ReturnType<typeof serializeRule> & { category: { id: string; name: string; categoryCode: string } | null }>;
    }
  >();

  for (const rule of flatRules) {
    if (!rule.categoryId || !rule.category) continue;
    let group = byCategoryId.get(rule.categoryId);
    if (!group) {
      group = {
        categoryId: rule.category.id,
        categoryName: rule.category.name,
        categoryCode: rule.category.categoryCode,
        title: `${rule.category.name} Category`,
        subtitle: `Upload the required documents for your ${rule.category.name} category.`,
        documents: [],
      };
      byCategoryId.set(rule.categoryId, group);
    }
    group.documents.push(rule);
  }

  // Keep selected category order from onboarding
  const ordered = categoryIds
    .map((id) => byCategoryId.get(id))
    .filter((group): group is NonNullable<typeof group> => Boolean(group));

  // If no specific categoryIds requested, return all found groups; otherwise return only ordered matches
  if (categoryIds.length === 0) {
    return Array.from(byCategoryId.values());
  }

  return ordered;
};

export const getDocumentRequirementsForTrader = async (
  traderType: TraderType,
  categoryIds: string[]
) => {
  const [entityRules, flatCategoryRules] = await Promise.all([
    listEntityDocumentRules(traderType),
    listCategoryDocumentRules(categoryIds, traderType),
  ]);

  return {
    entityRules,
    /** Category-wise sections for mobile Category Wise Documents screen */
    categoryRules: groupCategoryDocumentRules(flatCategoryRules, categoryIds),
    /** Flat list kept for internal validation helpers */
    categoryRulesFlat: flatCategoryRules,
  };
};

export const assertDocumentRuleExists = async (documentRuleId: string) => {
  const rule = await prisma.documentRule.findUnique({ where: { id: documentRuleId } });
  if (!rule || rule.status !== 'active') {
    throw new NotFoundError('Document requirement not found.');
  }
  return rule;
};

export const validateRequiredDocumentsUploaded = async (
  traderId: string,
  traderType: TraderType,
  categoryIds: string[]
) => {
  const { entityRules, categoryRulesFlat } = await getDocumentRequirementsForTrader(
    traderType,
    categoryIds
  );

  const requiredRuleIds = [...entityRules, ...categoryRulesFlat]
    .filter((rule) => {
      if (!rule.required) return false;
      const key = rule.documentKey.toLowerCase();
      // Insurance is disabled at this stage
      if (key.includes('insurance')) return false;
      // Garda vetting not required at this stage
      if (key.includes('garda')) return false;
      // Sole traders do NOT need proof of address
      if (traderType === TraderType.SOLO && key.includes('address')) return false;
      return true;
    })
    .map((rule) => rule.id);

  if (!requiredRuleIds.length) {
    return { complete: true, missing: [] as string[] };
  }

  const uploads = await prisma.traderDocument.findMany({
    where: {
      traderId,
      documentRuleId: { in: requiredRuleIds },
    },
    include: { documentRule: { select: { name: true, documentKey: true } } },
  });

  const uploadedRuleIds = new Set(uploads.map((doc) => doc.documentRuleId));
  const missing = [...entityRules, ...categoryRulesFlat]
    .filter((rule) => {
      if (!rule.required) return false;
      const key = rule.documentKey.toLowerCase();
      if (key.includes('insurance')) return false;
      if (key.includes('garda')) return false;
      if (traderType === TraderType.SOLO && key.includes('address')) return false;
      return !uploadedRuleIds.has(rule.id);
    })
    .map((rule) => rule.name);

  return { complete: missing.length === 0, missing };
};

const nextSortOrder = async (
  where: { scope: DocumentRuleScope; traderType?: TraderType; categoryId?: string }
) => {
  const last = await prisma.documentRule.findFirst({
    where,
    orderBy: { sortOrder: 'desc' },
    select: { sortOrder: true },
  });
  return (last?.sortOrder ?? -1) + 1;
};

export const createEntityDocumentRule = async (
  traderType: TraderType,
  input: DocumentRuleInput
) => {
  const existing = await prisma.documentRule.findFirst({
    where: {
      scope: DocumentRuleScope.ENTITY,
      traderType,
      categoryId: null,
      documentKey: input.documentKey,
    },
  });
  if (existing) {
    throw new ConflictError(`Document rule "${input.documentKey}" already exists for this trader type.`);
  }

  const created = await prisma.documentRule.create({
    data: {
      scope: DocumentRuleScope.ENTITY,
      traderType,
      documentKey: input.documentKey,
      name: input.name,
      description: input.description ?? null,
      required: input.required ?? true,
      acceptedFormats: input.acceptedFormats ?? 'pdf,image',
      sortOrder: input.sortOrder ?? (await nextSortOrder({ scope: DocumentRuleScope.ENTITY, traderType })),
      status: input.status ?? 'active',
    },
  });

  return serializeRule(created);
};

export const createCategoryDocumentRule = async (
  categoryId: string,
  input: DocumentRuleInput
) => {
  const category = await prisma.category.findUnique({ where: { id: categoryId } });
  if (!category) {
    throw new NotFoundError('Category not found.');
  }

  const existing = await prisma.documentRule.findFirst({
    where: {
      scope: DocumentRuleScope.CATEGORY,
      categoryId,
      documentKey: input.documentKey,
    },
  });
  if (existing) {
    throw new ConflictError(`Document rule "${input.documentKey}" already exists for this category.`);
  }

  const created = await prisma.documentRule.create({
    data: {
      scope: DocumentRuleScope.CATEGORY,
      categoryId,
      traderType: null,
      documentKey: input.documentKey,
      name: input.name,
      description: input.description ?? null,
      required: input.required ?? true,
      acceptedFormats: input.acceptedFormats ?? 'pdf,image',
      sortOrder: input.sortOrder ?? (await nextSortOrder({ scope: DocumentRuleScope.CATEGORY, categoryId })),
      status: input.status ?? 'active',
    },
  });

  return serializeRule(created);
};

export const deleteDocumentRule = async (id: string) => {
  const rule = await prisma.documentRule.findUnique({ where: { id } });
  if (!rule) {
    throw new NotFoundError('Document rule not found.');
  }

  await prisma.documentRule.delete({ where: { id } });
  return serializeRule(rule);
};

export const replaceEntityDocumentRules = async (
  traderType: TraderType,
  rules: DocumentRuleInput[]
) => {
  await prisma.$transaction(async (tx) => {
    await tx.documentRule.deleteMany({
      where: { scope: DocumentRuleScope.ENTITY, traderType },
    });

    if (rules.length) {
      await tx.documentRule.createMany({
        data: rules.map((rule, index) => ({
          scope: DocumentRuleScope.ENTITY,
          traderType,
          documentKey: rule.documentKey,
          name: rule.name,
          description: rule.description ?? null,
          required: rule.required ?? true,
          acceptedFormats: rule.acceptedFormats ?? 'pdf,image',
          sortOrder: rule.sortOrder ?? index,
          status: rule.status ?? 'active',
        })),
      });
    }
  });

  return listAdminEntityDocumentRules(traderType);
};

export const replaceCategoryDocumentRules = async (
  categoryId: string,
  rules: DocumentRuleInput[]
) => {
  const category = await prisma.category.findUnique({ where: { id: categoryId } });
  if (!category) {
    throw new NotFoundError('Category not found.');
  }

  await prisma.$transaction(async (tx) => {
    await tx.documentRule.deleteMany({
      where: { scope: DocumentRuleScope.CATEGORY, categoryId },
    });

    if (rules.length) {
      await tx.documentRule.createMany({
        data: rules.map((rule, index) => ({
          scope: DocumentRuleScope.CATEGORY,
          categoryId,
          traderType: null,
          documentKey: rule.documentKey,
          name: rule.name,
          description: rule.description ?? null,
          required: rule.required ?? true,
          acceptedFormats: rule.acceptedFormats ?? 'pdf,image',
          sortOrder: rule.sortOrder ?? index,
          status: rule.status ?? 'active',
        })),
      });
    }
  });

  const stored = await prisma.documentRule.findMany({
    where: { scope: DocumentRuleScope.CATEGORY, categoryId },
    orderBy: { sortOrder: 'asc' },
  });

  return stored.map(serializeRule);
};
