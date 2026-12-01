import { prisma } from '../../../config/database';
import { getPlatformSetting } from '../../settings/platform-settings.service';

export interface ResolvedPlatformFeeRule {
  level: 'SUBCATEGORY' | 'CATEGORY' | 'GLOBAL';
  type: 'PERCENTAGE' | 'FIXED';
  percentage: number;
  fixedEur: number;
  fixedGbp: number;
  /** Optional VAT rate override (%) for the job itself (e.g. 0 for Solar Installation). Null = standard VAT rules. */
  customVatRate: number | null;
  sourceId: string | null;
  sourceName: string | null;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

export const getGlobalDefaultPricingRule = (): ResolvedPlatformFeeRule => {
  const type = ((getPlatformSetting('pricing.platform_fee.type') as string) || 'PERCENTAGE') as
    | 'PERCENTAGE'
    | 'FIXED';
  const percentage = Number(getPlatformSetting('pricing.platform_fee.percentage') ?? 10);
  const fixedEur = Number(getPlatformSetting('pricing.platform_fee.fixed_eur') ?? 10);
  const fixedGbp = Number(getPlatformSetting('pricing.platform_fee.fixed_gbp') ?? 8.5);

  return {
    level: 'GLOBAL',
    type,
    percentage: isNaN(percentage) ? 10 : percentage,
    fixedEur: isNaN(fixedEur) ? 10 : fixedEur,
    fixedGbp: isNaN(fixedGbp) ? 8.5 : fixedGbp,
    customVatRate: null,
    sourceId: null,
    sourceName: 'Global Default (10%)',
  };
};

/**
 * Resolves the effective pricing rule using the priority hierarchy:
 * 1. Subcategory custom pricing (Priority 1)
 * 2. Category custom pricing (Priority 2)
 * 3. Global platform fee default (Priority 3)
 *
 * Also resolves `customVatRate` independently in the same priority order so a category/subcategory
 * (e.g. Solar Installation at 0% VAT) can override job VAT while keeping standard 10% platform fee.
 */
export const resolvePricingRuleForJob = async (input: {
  subcategoryId?: string | null;
  categoryId?: string | null;
}): Promise<ResolvedPlatformFeeRule> => {
  const { subcategoryId } = input;
  let effectiveCatId = input.categoryId ?? null;
  let resolvedSubcatVat: number | null = null;
  let resolvedCatVat: number | null = null;

  // Fetch Subcategory if provided
  const subcategory = subcategoryId
    ? await prisma.subcategory.findUnique({
        where: { id: subcategoryId },
        select: {
          id: true,
          name: true,
          categoryId: true,
          customPricingEnabled: true,
          customPricingType: true,
          customPricingPercentage: true,
          customPricingFixedEur: true,
          customPricingFixedGbp: true,
          customVatRate: true,
        },
      })
    : null;

  if (subcategory) {
    if (subcategory.customVatRate != null) {
      resolvedSubcatVat = Number(subcategory.customVatRate);
    }
    if (!effectiveCatId && subcategory.categoryId) {
      effectiveCatId = subcategory.categoryId;
    }
  }

  // Fetch Category if available (needed for category-level fee or category-level VAT fallback)
  const category = effectiveCatId
    ? await prisma.category.findUnique({
        where: { id: effectiveCatId },
        select: {
          id: true,
          name: true,
          customPricingEnabled: true,
          customPricingType: true,
          customPricingPercentage: true,
          customPricingFixedEur: true,
          customPricingFixedGbp: true,
          customVatRate: true,
        },
      })
    : null;

  if (category && category.customVatRate != null) {
    resolvedCatVat = Number(category.customVatRate);
  }

  const effectiveCustomVatRate = resolvedSubcatVat ?? resolvedCatVat ?? null;

  // Priority 1: Subcategory Level
  if (subcategory && subcategory.customPricingEnabled) {
    const type = (subcategory.customPricingType as 'PERCENTAGE' | 'FIXED') || 'PERCENTAGE';
    return {
      level: 'SUBCATEGORY',
      type,
      percentage:
        subcategory.customPricingPercentage != null
          ? Number(subcategory.customPricingPercentage)
          : 10,
      fixedEur:
        subcategory.customPricingFixedEur != null ? Number(subcategory.customPricingFixedEur) : 10,
      fixedGbp:
        subcategory.customPricingFixedGbp != null ? Number(subcategory.customPricingFixedGbp) : 8.5,
      customVatRate: effectiveCustomVatRate,
      sourceId: subcategory.id,
      sourceName: subcategory.name,
    };
  }

  // Priority 2: Category Level
  if (category && category.customPricingEnabled) {
    const type = (category.customPricingType as 'PERCENTAGE' | 'FIXED') || 'PERCENTAGE';
    return {
      level: 'CATEGORY',
      type,
      percentage:
        category.customPricingPercentage != null ? Number(category.customPricingPercentage) : 10,
      fixedEur:
        category.customPricingFixedEur != null ? Number(category.customPricingFixedEur) : 10,
      fixedGbp:
        category.customPricingFixedGbp != null ? Number(category.customPricingFixedGbp) : 8.5,
      customVatRate: effectiveCustomVatRate,
      sourceId: category.id,
      sourceName: category.name,
    };
  }

  // Priority 3: Fallback to Global Platform Setting (preserving any customVatRate)
  return {
    ...getGlobalDefaultPricingRule(),
    customVatRate: effectiveCustomVatRate,
  };
};

/**
 * Computes platform fee (excl. VAT) based on the resolved rule, net trader amount, and currency.
 */
export const computePlatformFeeAmount = (
  rule: ResolvedPlatformFeeRule,
  traderNet: number,
  currencyCode: string = 'EUR'
): number => {
  const isGbp = currencyCode.toUpperCase() === 'GBP';

  if (rule.type === 'FIXED') {
    return round2(isGbp ? rule.fixedGbp : rule.fixedEur);
  }

  return round2(traderNet * (rule.percentage / 100));
};
