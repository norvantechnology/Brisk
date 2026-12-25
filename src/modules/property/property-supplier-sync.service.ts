import { randomUUID } from 'crypto';
import { prisma } from '../../config/database';
import { logger } from '../../utils/logger';

export interface PropertySupplierMatch {
  id: string;
  categoryId: string;
  name: string;
  slug: string;
  tradingName?: string | null;
  logoUrl?: string | null;
  iconUrl?: string | null;
  description?: string | null;
  typicalService?: string | null;
  coverageSummary?: string | null;
  providesElectricity: boolean;
  providesGas: boolean;
  displayOrder: number;
  isActive: boolean;
  category?: {
    id: string;
    name: string;
    code: string;
    slug: string;
    iconUrl?: string | null;
    isActive?: boolean;
  } | null;
}

/**
 * Normalizes a brand / supplier name for matching across legacy utility providers
 * and master property listed suppliers.
 * Removes parenthesized suffixes (e.g. "(includes Greenstar...)", "(Yuno Ltd)"),
 * common stop-words, and punctuation.
 */
export const normalizeSupplierName = (name: string): string => {
  if (!name) return '';
  return name
    .toLowerCase()
    .replace(/\(.*?\)/g, '')
    .replace(/\b(broadband|recycling|environmental|energy|power|ltd|limited|the|co\.?|ireland)\b/gi, '')
    .replace(/[^a-z0-9]/g, '')
    .trim();
};

/**
 * Matches a utility provider record or subscription against master PropertySupplier list.
 */
export const findMatchingPropertySupplier = (
  utilityProvider: { id?: string; name: string; serviceType?: string },
  suppliers: PropertySupplierMatch[]
): PropertySupplierMatch | null => {
  if (!suppliers || suppliers.length === 0) return null;

  // 1. Exact ID match
  if (utilityProvider.id) {
    const byId = suppliers.find((s) => s.id === utilityProvider.id);
    if (byId) return byId;
  }

  const pName = (utilityProvider.name || '').trim();
  const pNorm = normalizeSupplierName(pName);
  const pType = (utilityProvider.serviceType || '').toLowerCase();

  // 2. Exact name match (case-insensitive)
  const exactNameMatches = suppliers.filter(
    (s) => s.name.trim().toLowerCase() === pName.toLowerCase()
  );
  if (exactNameMatches.length === 1) return exactNameMatches[0];
  if (exactNameMatches.length > 1 && pType) {
    const typeMatch = exactNameMatches.find((s) => {
      const code = s.category?.code?.toUpperCase();
      if (pType === 'electricity') return s.providesElectricity;
      if (pType === 'gas') return s.providesGas;
      if (pType === 'bins') return code === 'WASTE_MANAGEMENT';
      if (pType === 'broadband') return code === 'BROADBAND';
      return true;
    });
    if (typeMatch) return typeMatch;
    return exactNameMatches[0];
  }

  // 3. Trading name match
  const tradingMatch = suppliers.find(
    (s) => s.tradingName && s.tradingName.trim().toLowerCase() === pName.toLowerCase()
  );
  if (tradingMatch) return tradingMatch;

  // 4. Normalized name match
  if (pNorm.length >= 3) {
    const normMatches = suppliers.filter((s) => {
      const sNorm = normalizeSupplierName(s.name);
      return sNorm === pNorm || (sNorm.length >= 3 && (sNorm.includes(pNorm) || pNorm.includes(sNorm)));
    });

    if (normMatches.length === 1) return normMatches[0];
    if (normMatches.length > 1 && pType) {
      const typeMatch = normMatches.find((s) => {
        const code = s.category?.code?.toUpperCase();
        if (pType === 'electricity') return s.providesElectricity;
        if (pType === 'gas') return s.providesGas;
        if (pType === 'bins') return code === 'WASTE_MANAGEMENT';
        if (pType === 'broadband') return code === 'BROADBAND';
        return true;
      });
      if (typeMatch) return typeMatch;
      return normMatches[0];
    }
  }

  // 5. Special fallback for legacy Dublin City Council placeholder
  if (pNorm === 'dublincitycouncil' || /dublin\s*city\s*council/i.test(pName)) {
    const wasteSupplier =
      suppliers.find(
        (s) => s.category?.code?.toUpperCase() === 'WASTE_MANAGEMENT' && s.displayOrder === 1
      ) || suppliers.find((s) => s.category?.code?.toUpperCase() === 'WASTE_MANAGEMENT');
    if (wasteSupplier) return wasteSupplier;
  }

  return null;
};

type SupplierService = { serviceType: string; serviceLabel: string };

const SUPPLIER_CATEGORY_SELECT = {
  id: true,
  name: true,
  code: true,
  slug: true,
  iconUrl: true,
  isActive: true,
} as const;

/** A supplier is shown in the app only when both the supplier and its category are active. */
const isSupplierLive = (supplier: PropertySupplierMatch): boolean =>
  supplier.isActive && supplier.category?.isActive !== false;

const resolveSupplierServices = (supplier: PropertySupplierMatch): SupplierService[] => {
  const services: SupplierService[] = [];
  const catCode = supplier.category?.code?.toUpperCase();
  const categoryLabel = (fallback: string, defaultAdminName?: string) => {
    const raw = supplier.category?.name?.trim();
    if (!raw) return fallback;
    if (defaultAdminName && raw.toLowerCase() === defaultAdminName.toLowerCase()) {
      return fallback;
    }
    return raw;
  };

  // Energy is split per meter (MPRN / GPRN); other categories use clean user-friendly labels
  // while still honoring custom names set in the Admin Panel.
  if (catCode === 'ENERGY') {
    if (supplier.providesElectricity || (!supplier.providesElectricity && !supplier.providesGas)) {
      services.push({ serviceType: 'electricity', serviceLabel: 'Electricity' });
    }
    if (supplier.providesGas) {
      services.push({ serviceType: 'gas', serviceLabel: 'GAS' });
    }
  } else if (catCode === 'WASTE_MANAGEMENT') {
    services.push({ serviceType: 'bins', serviceLabel: categoryLabel('Bins', 'Waste Management') });
  } else if (catCode === 'BROADBAND') {
    services.push({
      serviceType: 'broadband',
      serviceLabel: categoryLabel('Broadband', 'Broadband Suppliers'),
    });
  } else if (catCode === 'INSURANCE') {
    services.push({ serviceType: 'insurance', serviceLabel: categoryLabel('Home Insurance') });
  } else {
    const sType = catCode ? catCode.toLowerCase() : 'other';
    services.push({ serviceType: sType, serviceLabel: categoryLabel('Other') });
  }

  return services;
};

const sameName = (a?: string | null, b?: string | null): boolean =>
  Boolean(a && b && a.trim().toLowerCase() === b.trim().toLowerCase());

const claimKey = (name: string, serviceType: string) =>
  `${name.trim().toLowerCase()}|${serviceType.toLowerCase()}`;

const buildClaimedKeys = (suppliers: PropertySupplierMatch[]): Set<string> => {
  const keys = new Set<string>();
  for (const s of suppliers) {
    for (const service of resolveSupplierServices(s)) {
      keys.add(claimKey(s.name, service.serviceType));
    }
  }
  return keys;
};

const findProviderForService = (
  providers: any[],
  supplier: PropertySupplierMatch,
  serviceType: string,
  previousName?: string
) => {
  const sameType = providers.filter(
    (p: any) => p.serviceType.toLowerCase() === serviceType.toLowerCase()
  );
  return (
    sameType.find((p: any) => p.id === supplier.id) ||
    (previousName ? sameType.find((p: any) => sameName(p.name, previousName)) : undefined) ||
    sameType.find((p: any) => findMatchingPropertySupplier(p, [supplier]) !== null)
  );
};

/**
 * Hides this supplier's providers for service types it no longer offers
 * (supplier/category inactive, providesGas switched off, category changed).
 * Only rows owned by id or exact name are touched; rows another live supplier still claims are kept.
 */
const deactivateDroppedServices = async (
  db: any,
  providers: any[],
  supplier: PropertySupplierMatch,
  offered: SupplierService[],
  claimed: Set<string>,
  previousName?: string
) => {
  const offeredTypes = new Set(offered.map((s) => s.serviceType.toLowerCase()));
  for (const p of providers) {
    if (!p.isActive || offeredTypes.has(p.serviceType.toLowerCase())) continue;
    const owned =
      p.id === supplier.id || sameName(p.name, supplier.name) || sameName(p.name, previousName);
    if (!owned || claimed.has(claimKey(p.name, p.serviceType))) continue;
    await db.utilityProvider.update({ where: { id: p.id }, data: { isActive: false } });
    p.isActive = false;
  }
};

const upsertSupplierProviders = async (
  db: any,
  providers: any[],
  existingById: Map<string, any>,
  supplier: PropertySupplierMatch,
  claimed: Set<string>,
  previousName?: string
): Promise<any[]> => {
  if (!isSupplierLive(supplier)) {
    await deactivateDroppedServices(db, providers, supplier, [], claimed, previousName);
    return [];
  }

  const services = resolveSupplierServices(supplier);
  await deactivateDroppedServices(db, providers, supplier, services, claimed, previousName);

  const targetDescription =
    supplier.description || supplier.typicalService || supplier.coverageSummary || null;
  const targetIconUrl = supplier.iconUrl || supplier.category?.iconUrl || null;
  const result: any[] = [];

  for (const service of services) {
    const matched = findProviderForService(providers, supplier, service.serviceType, previousName);

    if (matched) {
      const updated = await db.utilityProvider.update({
        where: { id: matched.id },
        data: {
          name: supplier.name,
          serviceLabel: service.serviceLabel,
          description: targetDescription || matched.description,
          logoUrl: supplier.logoUrl || matched.logoUrl,
          iconUrl: targetIconUrl || matched.iconUrl,
          displayOrder: supplier.displayOrder ?? matched.displayOrder,
          isActive: true,
        },
      });
      Object.assign(matched, updated);
      result.push(updated);
    } else {
      // Use supplier.id if available and not yet taken; else generate randomUUID
      const providerId = existingById.has(supplier.id) ? randomUUID() : supplier.id;
      const created = await db.utilityProvider.create({
        data: {
          id: providerId,
          name: supplier.name,
          serviceType: service.serviceType,
          serviceLabel: service.serviceLabel,
          description: targetDescription,
          logoUrl: supplier.logoUrl || null,
          iconUrl: targetIconUrl,
          displayOrder: supplier.displayOrder ?? 0,
          isActive: true,
        },
      });
      existingById.set(created.id, created);
      providers.push(created);
      result.push(created);
    }
  }

  return result;
};

let lastSyncTimestamp = 0;
const SYNC_CACHE_TTL_MS = 30000; // 30 seconds

/**
 * Synchronizes all active PropertySupplier records into the UtilityProvider table.
 * Ensures:
 * 1. Newly created suppliers from the admin panel exist in the utility providers catalog.
 * 2. Existing utility providers have updated name, logoUrl, iconUrl, and description from the admin panel.
 * 3. Both mobile client (/properties/:id) and admin customer view show the latest admin data.
 */
export const syncAllSuppliersToUtilityProviders = async (
  db: any = prisma,
  force: boolean = false
): Promise<void> => {
  const now = Date.now();
  if (!force && now - lastSyncTimestamp < SYNC_CACHE_TTL_MS) {
    return;
  }
  lastSyncTimestamp = now;

  try {
    const allSuppliers: PropertySupplierMatch[] = await db.propertySupplier.findMany({
      include: {
        category: { select: SUPPLIER_CATEGORY_SELECT },
      },
      orderBy: [{ displayOrder: 'asc' }, { name: 'asc' }],
    });

    if (!allSuppliers || allSuppliers.length === 0) {
      return;
    }

    const suppliers = allSuppliers.filter(isSupplierLive);

    const existingProviders = await db.utilityProvider.findMany();
    const existingById = new Map<string, any>(existingProviders.map((p: any) => [p.id, p]));

    // Handle legacy Dublin City Council migration to top active waste management supplier (Panda)
    const dccProvider = existingProviders.find(
      (p: any) =>
        p.name.trim().toLowerCase() === 'dublin city council' &&
        p.serviceType.toLowerCase() === 'bins'
    );
    const topWasteSupplier =
      suppliers.find(
        (s) => s.category?.code?.toUpperCase() === 'WASTE_MANAGEMENT' && s.displayOrder === 1
      ) || suppliers.find((s) => s.category?.code?.toUpperCase() === 'WASTE_MANAGEMENT');

    if (dccProvider && topWasteSupplier) {
      const pandaProvider = existingProviders.find(
        (p: any) =>
          p.serviceType.toLowerCase() === 'bins' &&
          (p.id === topWasteSupplier.id ||
            p.name.trim().toLowerCase() === topWasteSupplier.name.trim().toLowerCase())
      );

      if (pandaProvider && pandaProvider.id !== dccProvider.id) {
        // Point existing subscriptions from Dublin City Council to Panda
        await db.subscription.updateMany({
          where: { utilityProviderId: dccProvider.id },
          data: { utilityProviderId: pandaProvider.id },
        }).catch(() => {});
        // Deactivate old DCC provider
        await db.utilityProvider.update({
          where: { id: dccProvider.id },
          data: { isActive: false },
        }).catch(() => {});
        const dccIdx = existingProviders.findIndex((p: any) => p.id === dccProvider.id);
        if (dccIdx !== -1) existingProviders.splice(dccIdx, 1);
        existingById.delete(dccProvider.id);
      } else {
        // Update DCC row directly to Panda
        const targetDesc =
          topWasteSupplier.coverageSummary || topWasteSupplier.typicalService || topWasteSupplier.description || null;
        await db.utilityProvider.update({
          where: { id: dccProvider.id },
          data: {
            name: topWasteSupplier.name,
            serviceLabel: 'Bins',
            description: targetDesc,
            logoUrl: topWasteSupplier.logoUrl || null,
            iconUrl: topWasteSupplier.iconUrl || null,
            displayOrder: topWasteSupplier.displayOrder ?? 1,
            isActive: true,
          },
        }).catch(() => {});
        dccProvider.name = topWasteSupplier.name;
        dccProvider.description = targetDesc;
      }
    }

    const claimed = buildClaimedKeys(suppliers);
    // Inactive suppliers first, so a live supplier sharing a provider row always ends active.
    const ordered = [...allSuppliers.filter((s) => !isSupplierLive(s)), ...suppliers];
    const liveProviderIds = new Set<string>();

    for (const supplier of ordered) {
      const rows = await upsertSupplierProviders(
        db,
        existingProviders,
        existingById,
        supplier,
        claimed
      );
      if (isSupplierLive(supplier)) {
        for (const row of rows) liveProviderIds.add(row.id);
      }
    }

    // Deactivate any legacy/orphan utility_providers that no longer belong to a live Admin supplier.
    if (liveProviderIds.size > 0) {
      await db.utilityProvider.updateMany({
        where: {
          isActive: true,
          id: { notIn: [...liveProviderIds] },
        },
        data: { isActive: false },
      });
    }
  } catch (error) {
    logger.warn('Failed to sync property listed suppliers with utility providers:', { error });
  }
};

/**
 * Synchronizes a single supplier on create/update in the admin panel.
 */
export const syncSingleSupplierToUtilityProviders = async (
  supplierId: string,
  db: any = prisma,
  options: { previousName?: string } = {}
): Promise<any[]> => {
  lastSyncTimestamp = 0; // Invalidate cache
  try {
    const supplier: PropertySupplierMatch | null = await db.propertySupplier.findUnique({
      where: { id: supplierId },
      include: {
        category: { select: SUPPLIER_CATEGORY_SELECT },
      },
    });

    if (!supplier) return [];

    const existingProviders = await db.utilityProvider.findMany();
    const existingById = new Map<string, any>(existingProviders.map((p: any) => [p.id, p]));

    const namesakeNames = [supplier.name, options.previousName].filter(
      (n): n is string => Boolean(n && n.trim())
    );
    const namesakes: PropertySupplierMatch[] = await db.propertySupplier.findMany({
      where: {
        id: { not: supplier.id },
        isActive: true,
        OR: namesakeNames.map((n) => ({ name: { equals: n.trim(), mode: 'insensitive' } })),
      },
      include: {
        category: { select: SUPPLIER_CATEGORY_SELECT },
      },
    });
    const liveNamesakes = namesakes.filter(isSupplierLive);
    const claimed = buildClaimedKeys(liveNamesakes);

    // Follow a rename only when no other live supplier still uses the old name.
    const previousName =
      options.previousName &&
      !sameName(options.previousName, supplier.name) &&
      !liveNamesakes.some((s) => sameName(s.name, options.previousName))
        ? options.previousName
        : undefined;

    return await upsertSupplierProviders(
      db,
      existingProviders,
      existingById,
      supplier,
      claimed,
      previousName
    );
  } catch (error) {
    logger.warn(`Failed to sync single property supplier ${supplierId} to utility providers:`, { error });
    return [];
  }
};

/**
 * Deactivates utility providers matching a deleted or deactivated PropertySupplier.
 */
export const deactivateSupplierInUtilityProviders = async (
  supplierId: string,
  db: any = prisma
): Promise<void> => {
  lastSyncTimestamp = 0;
  try {
    const supplier = await db.propertySupplier.findUnique({
      where: { id: supplierId },
    });
    if (!supplier) return;

    const existingProviders = await db.utilityProvider.findMany({
      where: { isActive: true },
    });

    for (const p of existingProviders) {
      if (p.id === supplier.id || findMatchingPropertySupplier(p, [supplier]) !== null) {
        await db.utilityProvider.update({
          where: { id: p.id },
          data: { isActive: false },
        });
      }
    }
  } catch (error) {
    logger.warn(`Failed to deactivate utility provider for supplier ${supplierId}:`, { error });
  }
};
