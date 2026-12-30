import { InvoiceStatus, OfferType } from '@prisma/client';
import { prisma } from '../../config/database';

export type OfferRevenueRef = {
  id: string;
  offerType?: OfferType | string | null;
};

const round2 = (value: number) => Math.round(value * 100) / 100;

const money = (value: { toString(): string } | number | null | undefined) =>
  value == null ? 0 : Number(value);

export const groupOfferRevenue = (
  offerIds: string[],
  rows: Array<{ offerId: string; discount: number }>
) => {
  const grouped = new Map<string, number>();
  offerIds.forEach((id) => grouped.set(id, 0));
  rows.forEach((row) => {
    if (!grouped.has(row.offerId)) return;
    grouped.set(row.offerId, round2((grouped.get(row.offerId) ?? 0) + row.discount));
  });
  return grouped;
};

const addDiscount = (
  grouped: Map<string, number>,
  offerId: string | null | undefined,
  discount: number
) => {
  if (!offerId || !grouped.has(offerId) || discount <= 0) return;
  grouped.set(offerId, round2((grouped.get(offerId) ?? 0) + discount));
};

export const loadOfferRevenueMap = async (offers: OfferRevenueRef[]) => {
  const offerIds = [...new Set(offers.map((offer) => offer.id))];
  const grouped = groupOfferRevenue(offerIds, []);
  if (!offerIds.length) return grouped;

  const offerRows =
    offers.every((offer) => offer.offerType)
      ? offers
      : await prisma.offer.findMany({
          where: { id: { in: offerIds } },
          select: { id: true, offerType: true, couponCode: true, offerCode: true },
        });
  const typeById = new Map(offerRows.map((offer) => [offer.id, offer.offerType]));

  const jobs = await prisma.job.findMany({
    where: { offerId: { in: offerIds } },
    select: {
      offerId: true,
      booking: {
        select: {
          invoice: {
            select: {
              status: true,
              traderOfferDiscount: true,
              promoDiscount: true,
            },
          },
        },
      },
    },
  });

  jobs.forEach((job) => {
    const invoice = job.booking?.invoice;
    if (!job.offerId || !invoice || invoice.status !== InvoiceStatus.PAID) return;
    const offerType = typeById.get(job.offerId);
    const discount =
      offerType === OfferType.PLATFORM
        ? money(invoice.promoDiscount) || money(invoice.traderOfferDiscount)
        : money(invoice.traderOfferDiscount);
    addDiscount(grouped, job.offerId, discount);
  });

  const platformOffers = await prisma.offer.findMany({
    where: { id: { in: offerIds }, offerType: OfferType.PLATFORM },
    select: { id: true, couponCode: true, offerCode: true },
  });
  if (!platformOffers.length) return grouped;

  const codeToOfferId = new Map<string, string>();
  platformOffers.forEach((offer) => {
    if (offer.couponCode) codeToOfferId.set(offer.couponCode.trim().toUpperCase(), offer.id);
    if (offer.offerCode) codeToOfferId.set(offer.offerCode.trim().toUpperCase(), offer.id);
  });
  const codes = [...codeToOfferId.keys()];
  if (!codes.length) return grouped;

  const promoInvoices = await prisma.invoice.findMany({
    where: {
      status: InvoiceStatus.PAID,
      OR: codes.map((code) => ({
        appliedPromoCode: { equals: code, mode: 'insensitive' as const },
      })),
    },
    select: {
      promoDiscount: true,
      appliedPromoCode: true,
      booking: { select: { job: { select: { offerId: true } } } },
    },
  });

  promoInvoices.forEach((invoice) => {
    const code = invoice.appliedPromoCode?.trim().toUpperCase();
    const offerId = code ? codeToOfferId.get(code) : undefined;
    if (!offerId) return;
    if (invoice.booking?.job.offerId === offerId) return;
    addDiscount(grouped, offerId, money(invoice.promoDiscount));
  });

  return grouped;
};

export const attachOfferRevenue = async <
  T extends { id: string; offerType?: OfferType | string | null; revenueGenerated: number },
>(
  offers: T[]
) => {
  const revenueById = await loadOfferRevenueMap(offers);
  return offers.map((offer) => ({
    ...offer,
    revenueGenerated: revenueById.get(offer.id) ?? 0,
  }));
};

export const sumOfferRevenue = async (offers: OfferRevenueRef[]) => {
  const revenueById = await loadOfferRevenueMap(offers);
  return round2([...revenueById.values()].reduce((sum, value) => sum + value, 0));
};
