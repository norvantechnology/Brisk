/**
 * Admin site-visit amounts: catalog net fee vs what the customer paid/owes (incl. VAT).
 * Bug: UI bound to job.siteVisitFee (€30) while customer paid invoice.totalAmount (€36).
 */

const round2 = (n: number) => Math.round(n * 100) / 100;
const asMoney = (value: { toString(): string } | number | null | undefined) =>
  value == null ? 0 : round2(Number(value));

export type AdminSiteVisitAmountInput = {
  siteVisitRequested?: boolean | null;
  siteVisitFee?: { toString(): string } | number | null;
  booking?: {
    invoice?: {
      totalAmount?: { toString(): string } | number | null;
      siteVisitFee?: { toString(): string } | number | null;
      serviceCharge?: { toString(): string } | number | null;
      platformFee?: { toString(): string } | number | null;
      status?: string | null;
    } | null;
  } | null;
  paymentRequests?: Array<{
    type: string;
    status: string;
    totalAmount?: { toString(): string } | number | null;
  }> | null;
};

export type AdminSiteVisitAmounts = {
  /** Catalog / job net fee (before VAT). */
  siteVisitFeeNet: number | null;
  /** Customer paid or due for the visit (invoice / SITE_VISIT_FEE request total, incl. VAT). */
  siteVisitFeePaid: number | null;
  /** Paid − net when both known. */
  siteVisitFeeVat: number | null;
  /**
   * Display amount for admin `siteVisitFee` bindings:
   * prefer customer gross when known, else net.
   */
  siteVisitFee: number | null;
};

const isSiteVisitFeeRequest = (type: string) =>
  type === 'SITE_VISIT_FEE' || type.replace(/\s+/g, '_') === 'SITE_VISIT_FEE';

export const resolveAdminSiteVisitAmounts = (
  job: AdminSiteVisitAmountInput
): AdminSiteVisitAmounts => {
  const rawNet = job.siteVisitFee != null ? asMoney(job.siteVisitFee) : null;
  const net = rawNet != null && rawNet > 0 ? rawNet : null;

  let paid: number | null = null;
  const inv = job.booking?.invoice ?? null;
  if (inv) {
    const total = asMoney(inv.totalAmount);
    const invSv = asMoney(inv.siteVisitFee);
    const platform = asMoney(inv.platformFee);
    const service = asMoney(inv.serviceCharge);
    const isSiteVisitJob = Boolean(job.siteVisitRequested) || invSv > 0 || net != null;
    // Visit invoices: platform fee 0; fee on siteVisitFee and/or serviceCharge; total includes VAT.
    const visitLike =
      isSiteVisitJob &&
      platform <= 0.001 &&
      total > 0.001 &&
      (invSv > 0.001 ||
        service <= 0.001 ||
        (net != null && Math.abs(service - net) <= 0.05));
    if (visitLike) paid = total;
  }

  if (paid == null && job.paymentRequests?.length) {
    const req = job.paymentRequests.find(
      (r) =>
        isSiteVisitFeeRequest(String(r.type)) &&
        (r.status === 'PAID' || r.status === 'SENT')
    );
    if (req) {
      const amt = asMoney(req.totalAmount);
      if (amt > 0.001) paid = amt;
    }
  }

  return {
    siteVisitFeeNet: net,
    siteVisitFeePaid: paid,
    siteVisitFeeVat: paid != null && net != null ? round2(Math.max(0, paid - net)) : null,
    siteVisitFee: paid ?? net,
  };
};
