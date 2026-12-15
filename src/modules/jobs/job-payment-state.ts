import { InvoiceStatus, JobStatus } from '@prisma/client';
import { randomBytes } from 'crypto';
import { getPlatformSetting } from '../settings/platform-settings.service';

export const generateInvoiceNumber = () => {
  const year = new Date().getFullYear();
  const suffix = randomBytes(2).toString('hex').toUpperCase();
  return `INV-${year}-${suffix}`;
};

/**
 * JobStatus.PAYMENT_PENDING has two meanings:
 * - before work: Direct Trader / trader-offer job published with an unpaid upfront invoice (not live yet);
 * - after work: trader finished (booking.finishedAt set); final payment is due via a payment request.
 */
export const isAwaitingUpfrontPayment = (job: {
  status: JobStatus;
  booking?: { finishedAt?: Date | null } | null;
}): boolean => job.status === JobStatus.PAYMENT_PENDING && !job.booking?.finishedAt;

/**
 * Quote Accept → View & Accept sheet: only after the booking invoice is cleared.
 * No invoice / zero total = nothing to pay (emit Accept immediately).
 */
export const isBookingUpfrontInvoiceCleared = (invoice?: {
  status: InvoiceStatus;
  totalAmount?: { toString(): string } | number | null;
} | null): boolean => {
  if (!invoice) return true;
  const total = invoice.totalAmount == null ? 0 : Number(invoice.totalAmount);
  if (!Number.isFinite(total) || total <= 0) return true;
  return invoice.status === InvoiceStatus.PAID;
};

export const JOB_PLATFORM_FEE_RATE = 0.10; // 10% platform fee
export const PLATFORM_FEE_VAT_RATE = 0.23; // 23% Irish Standard VAT
export const TRADER_STANDARD_VAT_RATE = 0.135; // 13.5% Irish Reduced VAT for construction & repair
export const TRADER_HIGH_VAT_RATE = 0.23; // 23% Irish VAT when materials exceed two-thirds test
export const JOB_VAT_RATE = TRADER_STANDARD_VAT_RATE;

const round2 = (n: number) => Math.round(n * 100) / 100;

/**
 * BRISK VAT eligibility (pricing):
 * - Charge trader VAT only when VAT registration details are on file (VAT number).
 * - No VAT number / not registered / below €42,500 threshold => 0%.
 * - Never default missing flags to "registered".
 * - Supporting VAT certificate is enforced at onboarding submit when a VAT number is provided.
 * - Site-visit-only + registered => 23% EUR / 20% GBP (`siteVisitOnly`).
 * - Quote-included site visit uses Two-Thirds Test (13.5% or 23% EUR).
 */
export const resolveIsTraderVatRegistered = (
  traderOrFlag?:
    | boolean
    | null
    | {
        isVatRegistered?: boolean | null;
        vatNumber?: string | null;
        /** When explicitly false, block VAT even if a number exists (rejected/missing cert). */
        vatCertificateSubmitted?: boolean | null;
      }
): boolean => {
  if (typeof traderOrFlag === 'boolean') return traderOrFlag === true;
  if (!traderOrFlag) return false;

  const hasVatNumber = Object.prototype.hasOwnProperty.call(traderOrFlag, 'vatNumber')
    ? Boolean(String(traderOrFlag.vatNumber ?? '').trim())
    : null;

  if (hasVatNumber === false) return false;
  if (traderOrFlag.vatCertificateSubmitted === false) return false;

  if (hasVatNumber === true) return true;
  return traderOrFlag.isVatRegistered === true;
};

/**
 * Job amount the trader bills (Payment Request / installments) and the customer pays:
 * quote + materials + site visit fee + platform fee, plus VAT. Site-visit-only = fee + VAT.
 *
 * Conforms to Irish Revenue VAT rules (Two-Thirds test & separate Brisk Platform supply).
 */
export const buildJobPaymentBreakdown = (input: {
  quotePrice: number;
  materialsTotal: number;
  siteVisitFee: number;
  siteVisitOnly?: boolean;
  isTraderVatRegistered?: boolean;
  traderOfferDiscount?: number;
  pricingRule?: {
    type?: 'PERCENTAGE' | 'FIXED';
    percentage?: number;
    fixedEur?: number;
    fixedGbp?: number;
    customVatRate?: number | null;
  } | null;
  currencyCode?: string;
}) => {
  const serviceCharge = input.siteVisitOnly ? 0 : round2(input.quotePrice);
  const materialsTotal = input.siteVisitOnly ? 0 : round2(input.materialsTotal);
  const siteVisitFee = round2(input.siteVisitFee);
  const discount = Math.min(input.traderOfferDiscount ?? 0, serviceCharge);
  const discountedBase = Math.max(0, serviceCharge - discount);

  // Trader Net
  const jobSupplyNet = round2(discountedBase + materialsTotal);
  const traderNet = round2(jobSupplyNet + siteVisitFee);

  const hasCustomJobVat = !input.siteVisitOnly && input.pricingRule?.customVatRate != null;

  // Two-Thirds Test (Irish Revenue): If materials (excl. VAT) exceed two-thirds of total trader price
  const twoThirdsRuleTriggered =
    !hasCustomJobVat && traderNet > 0 && materialsTotal / traderNet > 2 / 3;

  const isGbp = input.currencyCode?.toUpperCase() === 'GBP';
  const traderStandardVatRate =
    (isGbp
      ? Number(getPlatformSetting('pricing.vat.uk_standard_rate') ?? 20)
      : Number(getPlatformSetting('pricing.vat.trader_standard_rate') ?? 13.5)) / 100;
  const traderTwoThirdsVatRate =
    (isGbp
      ? Number(getPlatformSetting('pricing.vat.uk_standard_rate') ?? 20)
      : Number(getPlatformSetting('pricing.vat.trader_two_thirds_rate') ?? 23)) / 100;

  // Explicit registration only — missing/undefined must not silently enable VAT.
  const isVatReg = resolveIsTraderVatRegistered(input.isTraderVatRegistered);
  const traderVatRate = !isVatReg
    ? 0
    : input.siteVisitOnly
      ? traderTwoThirdsVatRate
      : hasCustomJobVat
        ? input.pricingRule!.customVatRate! / 100
        : twoThirdsRuleTriggered
          ? traderTwoThirdsVatRate
          : traderStandardVatRate;
  const traderVatAmount = !isVatReg
    ? 0
    : hasCustomJobVat
      ? round2(jobSupplyNet * traderVatRate + siteVisitFee * traderStandardVatRate)
      : round2(traderNet * traderVatRate);

  // Platform Fee (Brisk's own supply: supports custom rule or Admin Settings, PERCENTAGE/FIXED, EUR/GBP)
  const feeType =
    input.pricingRule?.type ||
    (getPlatformSetting('pricing.platform_fee.type') as string) ||
    'PERCENTAGE';
  const feePercentage =
    input.pricingRule?.percentage ??
    (Number(getPlatformSetting('pricing.platform_fee.percentage')) || JOB_PLATFORM_FEE_RATE * 100);
  const feeFixedEur =
    input.pricingRule?.fixedEur ??
    (Number(getPlatformSetting('pricing.platform_fee.fixed_eur')) || 10);
  const feeFixedGbp =
    input.pricingRule?.fixedGbp ??
    (Number(getPlatformSetting('pricing.platform_fee.fixed_gbp')) || 8.5);

  const platformFee = input.siteVisitOnly
    ? 0
    : feeType === 'FIXED'
      ? round2(isGbp ? feeFixedGbp : feeFixedEur)
      : round2(discountedBase * (feePercentage / 100));

  const platformFeeVatRate =
    (isGbp
      ? Number(getPlatformSetting('pricing.vat.uk_standard_rate') ?? 20)
      : Number(getPlatformSetting('pricing.vat.platform_fee_rate') ?? 23)) / 100;
  const platformFeeVat = input.siteVisitOnly ? 0 : round2(platformFee * platformFeeVatRate);
  const platformFeeGross = round2(platformFee + platformFeeVat);

  const totalVat = round2(traderVatAmount + platformFeeVat);
  const totalAmount = round2(traderNet + traderVatAmount + platformFeeGross);

  return {
    serviceCharge,
    materialsTotal,
    siteVisitFee,
    platformFee,
    platformFeeVat,
    platformFeeVatRate,
    platformFeeType: feeType as string,
    platformFeePercentage: feeType === 'PERCENTAGE' ? feePercentage : null,
    twoThirdsRuleTriggered,
    traderVatRate,
    traderVatAmount,
    vatRate: traderVatRate,
    vatAmount: totalVat,
    totalAmount,
  };
};

/**
 * Extra materials mid-job charge (customer pays):
 * materials net + trader VAT only.
 * No platform fee / platform VAT on materials bills (those stay on the main job payment).
 */
export const buildExtraMaterialsCharge = (input: {
  unpaidMaterialsNet: number;
  traderVatRate: number;
}) => {
  const materialsNet = round2(Math.max(0, input.unpaidMaterialsNet));
  const traderVatRate = Math.max(0, input.traderVatRate);
  const traderVat = round2(materialsNet * traderVatRate);
  const totalAmount = round2(materialsNet + traderVat);

  return {
    materialsNet,
    traderVat,
    platformFee: 0,
    platformFeeVat: 0,
    vatRate: materialsNet > 0 && traderVat > 0 ? Math.round(traderVatRate * 10000) / 10000 : 0,
    vatAmount: traderVat,
    totalAmount,
  };
};

const vatPercentFromStoredRate = (storedRate: number) => {
  if (!Number.isFinite(storedRate) || storedRate <= 0) return 0;
  const percent = storedRate <= 1 ? storedRate * 100 : storedRate;
  return Math.round(percent * 100) / 100;
};

/**
 * Site visit fee already collected for this job (do not add again on quote accept /
 * Payment Summary). True when:
 * - there is a PAID SITE_VISIT_FEE payment request, or
 * - the paid booking invoice already includes siteVisitFee, or
 * - the paid booking invoice is visit-only (no platform fee; serviceCharge ≈ job site visit fee).
 */
export const isSiteVisitFeeSettled = (input: {
  siteVisitRequested?: boolean | null;
  siteVisitFee?: { toString(): string } | number | null;
  paymentRequests?: Array<{
    id?: string | null;
    type?: string | null;
    status?: string | null;
  }> | null;
  bookingInvoice?: {
    status?: string | null;
    platformFee?: { toString(): string } | number | null;
    siteVisitFee?: { toString(): string } | number | null;
    serviceCharge?: { toString(): string } | number | null;
  } | null;
}): boolean => {
  if (!input.siteVisitRequested) return true;
  const jobFee = Number(input.siteVisitFee ?? 0);
  if (!Number.isFinite(jobFee) || jobFee <= 0) return true;

  const paidVisitRequest = (input.paymentRequests ?? []).some((r) => {
    const type = String(r.type ?? '').toUpperCase();
    const status = String(r.status ?? '').toUpperCase();
    if (type === 'SITE_VISIT_FEE' && status === 'PAID') return true;
    // Call sites often pass already-filtered PAID SITE_VISIT_FEE rows (id only).
    if (!type && !status && r.id) return true;
    return false;
  });
  if (paidVisitRequest) return true;

  const inv = input.bookingInvoice;
  if (!inv || String(inv.status ?? '').toUpperCase() !== 'PAID') return false;

  const invSiteVisit = Number(inv.siteVisitFee ?? 0);
  if (Number.isFinite(invSiteVisit) && invSiteVisit > 0) return true;

  const platformFee = Number(inv.platformFee ?? 0);
  const serviceCharge = Number(inv.serviceCharge ?? 0);
  // Visit-only upfront invoice: platform fee 0, charge matches the job site visit fee.
  if (
    (!Number.isFinite(platformFee) || platformFee <= 0) &&
    Number.isFinite(serviceCharge) &&
    serviceCharge > 0 &&
    Math.abs(serviceCharge - jobFee) <= 0.02
  ) {
    return true;
  }
  return false;
};

/**
 * Payment labels must keep 13.5%.
 * Older materials requests stored round2(0.135) = 0.14, which displays as 14%
 * even though the VAT amount is still 13.5% of the charge.
 */
export const resolveDisplayedTraderVatPercent = (input: {
  storedRate?: number | null;
  vatAmount: number;
  taxableBase: number;
  standardPercent: number;
}) => {
  const storedRate = Number(input.storedRate ?? 0);
  const percent = vatPercentFromStoredRate(storedRate);
  const standard = input.standardPercent;
  const storedFraction = storedRate > 1 ? storedRate / 100 : storedRate;
  const looksRoundedFromStandard =
    standard === 13.5 && (percent === 14 || Math.abs(storedFraction - 0.14) < 0.0001);
  const expectedStandardVat = round2(input.taxableBase * (standard / 100));
  if (
    looksRoundedFromStandard &&
    input.taxableBase > 0 &&
    Math.abs(input.vatAmount - expectedStandardVat) <= 0.011
  ) {
    return standard;
  }
  return percent > 0 ? percent : standard;
};
