type JobAddressSnapshot = {
  addressLine?: string | null;
  city?: string | null;
  postcode?: string | null;
  latitude?: number | null;
  longitude?: number | null;
};

type SavedAddress = {
  houseNumber?: string | null;
  addressLine1?: string | null;
  addressLine2?: string | null;
  city?: string | null;
  county?: string | null;
  eircode?: string | null;
  latitude?: number | null;
  longitude?: number | null;
};

const norm = (value?: string | null) => (value ?? '').trim().toLowerCase().replace(/\s+/g, ' ');

export const savedAddressLine = (address: SavedAddress) =>
  [address.houseNumber, address.addressLine1, address.addressLine2].filter(Boolean).join(' ').trim();

/** True when the saved address still has the text that was stored on the job. */
export const jobAddressMatchesSaved = (job: JobAddressSnapshot, saved: SavedAddress) => {
  if (!job.addressLine || saved.addressLine1 == null) return true;
  if (norm(job.addressLine) !== norm(savedAddressLine(saved))) return false;
  if (job.city && norm(job.city) !== norm(saved.city)) return false;
  return norm(job.postcode) === norm(saved.eircode);
};

/**
 * The address a job was posted with. Later edits to the linked saved address
 * do not change what the job shows.
 */
export const jobServiceAddress = <T extends SavedAddress>(job: JobAddressSnapshot, saved: T): T => {
  const hasJobPin = job.latitude != null && job.longitude != null;
  const pin = hasJobPin ? { latitude: job.latitude, longitude: job.longitude } : {};
  if (jobAddressMatchesSaved(job, saved)) return { ...saved, ...pin };

  const sameCity = !job.city || norm(job.city) === norm(saved.city);
  return {
    ...saved,
    houseNumber: null,
    addressLine1: job.addressLine,
    addressLine2: null,
    city: job.city || saved.city,
    county: sameCity ? saved.county : null,
    eircode: job.postcode ?? null,
    ...pin,
  };
};
