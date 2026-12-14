type PaidMaterialsSource = {
  status?: string | null;
  materialsTotal?: number | string | { toString(): string } | null;
  paidAt?: Date | string | null;
  createdAt?: Date | string | null;
  updatedAt?: Date | string | null;
};

const money = (value: PaidMaterialsSource['materialsTotal']) => {
  if (value == null) return 0;
  const amount = Number(value);
  return Number.isFinite(amount) ? amount : 0;
};

const asTime = (value?: Date | string | null) => {
  if (!value) return null;
  const time = value instanceof Date ? value.getTime() : new Date(value).getTime();
  return Number.isFinite(time) ? time : null;
};

const paidAtMs = (row: PaidMaterialsSource) =>
  asTime(row.paidAt) ?? asTime(row.updatedAt) ?? asTime(row.createdAt);

/** Latest time a materials amount was actually paid. */
export const latestPaidMaterialsAt = (input: {
  paymentRequests?: PaidMaterialsSource[] | null;
  bookingInvoice?: PaidMaterialsSource | null;
  bookingPaidAt?: Date | string | null;
}) => {
  let latest: number | null = null;
  const consider = (time: number | null) => {
    if (time == null) return;
    latest = latest == null ? time : Math.max(latest, time);
  };

  for (const request of input.paymentRequests ?? []) {
    if (String(request.status ?? '').toUpperCase() !== 'PAID') continue;
    if (money(request.materialsTotal) <= 0) continue;
    consider(paidAtMs(request));
  }

  const booking = input.bookingInvoice;
  if (booking && String(booking.status ?? '').toUpperCase() === 'PAID' && money(booking.materialsTotal) > 0) {
    consider(asTime(input.bookingPaidAt) ?? paidAtMs(booking));
  }

  return latest == null ? null : new Date(latest);
};

/**
 * A material cannot be deleted after its payment is done.
 * Materials added after that payment stay deletable until they are paid.
 */
export const isPaidMaterialLocked = (
  materialCreatedAt: Date | string,
  paidMaterialsAt: Date | null
) => {
  if (!paidMaterialsAt) return false;
  const created = asTime(materialCreatedAt);
  if (created == null) return false;
  return created <= paidMaterialsAt.getTime();
};
