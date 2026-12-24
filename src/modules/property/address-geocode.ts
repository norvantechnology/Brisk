import { logger } from '../../utils/logger';

export type ServicePlace = {
  houseNumber?: string | null;
  addressLine1?: string | null;
  addressLine2?: string | null;
  city?: string | null;
  county?: string | null;
  eircode?: string | null;
  country?: string | null;
  latitude?: number | null;
  longitude?: number | null;
};

export type GeoPoint = { latitude: number; longitude: number; label?: string };

/** Phone GPS or a stale pin farther than this from the typed service address is the wrong place. */
export const SERVICE_PIN_MISMATCH_KM = 5;

const NOMINATIM_URL = 'https://nominatim.openstreetmap.org/search';
const NOMINATIM_UA = 'BriskBackend/1.0 (https://api.brisk.ie; job-service-address)';

const geocodeCache = new Map<string, GeoPoint | null>();
let nominatimQueue: Promise<void> = Promise.resolve();
let lastNominatimAt = 0;

const clean = (value?: string | null) => (value ?? '').trim().replace(/\s+/g, ' ');

const finiteCoord = (value?: number | null): value is number =>
  value != null && Number.isFinite(value);

export const distanceKm = (a: GeoPoint, b: GeoPoint): number => {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(b.latitude - a.latitude);
  const dLng = toRad(b.longitude - a.longitude);
  const lat1 = toRad(a.latitude);
  const lat2 = toRad(b.latitude);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
};

export const buildServicePlaceQueries = (place: ServicePlace): string[] => {
  const house = clean(place.houseNumber);
  // A house number contains a digit. A place name saved in houseNumber, such as
  // "rathnew", must stay a locality or the street lookup misses the address.
  const houseIsNumber = /\d/.test(house);
  const street = [
    houseIsNumber ? house : '',
    clean(place.addressLine1),
    clean(place.addressLine2),
  ]
    .filter(Boolean)
    .join(', ');
  const namedLocality = !houseIsNumber && house ? house : '';
  const locality = [namedLocality, clean(place.city), clean(place.county)].filter(Boolean).join(', ');
  const country = clean(place.country) || 'Ireland';
  const queries = [
    [street, locality, country],
    [clean(place.addressLine1), namedLocality || clean(place.city), country],
    [street, clean(place.city), country],
    [clean(place.addressLine1), clean(place.city), country],
  ]
    .map((parts) => parts.filter(Boolean).join(', '))
    .filter((query, index, all) => query.length >= 3 && all.indexOf(query) === index);
  return queries;
};

const countryCode = (country?: string | null) => {
  const value = clean(country).toLowerCase();
  if (!value || value === 'ireland' || value === 'ie' || value === 'éire' || value === 'eire') {
    return 'ie';
  }
  if (value === 'united kingdom' || value === 'uk' || value === 'gb' || value === 'northern ireland') {
    return 'gb';
  }
  return undefined;
};

const waitForNominatimSlot = () => {
  const run = nominatimQueue.then(async () => {
    const waitMs = Math.max(0, 1100 - (Date.now() - lastNominatimAt));
    if (waitMs) await new Promise((resolve) => setTimeout(resolve, waitMs));
    lastNominatimAt = Date.now();
  });
  nominatimQueue = run.catch(() => undefined);
  return run;
};

const GENERIC_PLACE_WORDS = new Set([
  'street',
  'road',
  'avenue',
  'drive',
  'manor',
  'house',
  'main',
  'north',
  'south',
  'east',
  'west',
  'park',
  'view',
  'court',
  'close',
  'green',
  'ireland',
  'county',
  'dublin',
  'united',
  'kingdom',
]);

const placeTokens = (place: ServicePlace) =>
  [place.houseNumber, place.addressLine1, place.addressLine2]
    .flatMap((value) => clean(value).toLowerCase().split(/[^a-z0-9]+/))
    .filter((token) => token.length >= 4 && !GENERIC_PLACE_WORDS.has(token) && !/^\d+$/.test(token));

export const geocodeResultMatchesPlace = (place: ServicePlace, label?: string | null) => {
  const haystack = clean(label).toLowerCase();
  if (!haystack) return false;
  const tokens = placeTokens(place);
  if (tokens.length) return tokens.some((token) => haystack.includes(token));
  const city = clean(place.city).toLowerCase();
  return Boolean(city && haystack.includes(city));
};

const geocodeQuery = async (query: string, place: ServicePlace): Promise<GeoPoint | null> => {
  const cacheKey = `${countryCode(place.country) ?? ''}|${query.toLowerCase()}`;
  if (geocodeCache.has(cacheKey)) return geocodeCache.get(cacheKey) ?? null;

  await waitForNominatimSlot();
  const url = new URL(NOMINATIM_URL);
  url.searchParams.set('format', 'json');
  url.searchParams.set('limit', '5');
  url.searchParams.set('q', query);
  const code = countryCode(place.country);
  if (code) url.searchParams.set('countrycodes', code);

  try {
    const response = await fetch(url, {
      headers: { Accept: 'application/json', 'User-Agent': NOMINATIM_UA },
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) return null;
    const rows = (await response.json()) as Array<{ lat?: string; lon?: string; display_name?: string }>;
    const accepted =
      rows
        .map((row) => {
          const lat = Number(row.lat);
          const lon = Number(row.lon);
          if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
          return { latitude: lat, longitude: lon, label: row.display_name };
        })
        .find((point) => point && geocodeResultMatchesPlace(place, point.label)) ?? null;
    geocodeCache.set(cacheKey, accepted);
    return accepted;
  } catch (error) {
    logger.warn('[ADDRESS] Service address geocode failed', {
      query,
      error: error instanceof Error ? error.message : String(error),
    });
    return null;
  }
};

export const geocodeServicePlace = async (place: ServicePlace): Promise<GeoPoint | null> => {
  for (const query of buildServicePlaceQueries(place)) {
    const point = await geocodeQuery(query, place);
    if (point) return point;
  }
  return null;
};

/**
 * Keep a map pin only when it belongs to the typed service address.
 * A current-location pin (for example Shankill) must not be stored for a
 * different service address (for example Rathnew, Wicklow).
 */
export const alignCoordinatesToServicePlace = async (
  place: ServicePlace
): Promise<{ latitude: number | null; longitude: number | null; corrected: boolean }> => {
  const hasPin = finiteCoord(place.latitude) && finiteCoord(place.longitude);
  const current = hasPin
    ? { latitude: place.latitude as number, longitude: place.longitude as number }
    : null;
  const geocoded = await geocodeServicePlace(place);

  if (!geocoded) {
    return {
      latitude: current?.latitude ?? null,
      longitude: current?.longitude ?? null,
      corrected: false,
    };
  }

  const streetLevel = placeTokens(place).length > 0;
  if (!current) {
    if (!streetLevel) return { latitude: null, longitude: null, corrected: false };
    return { latitude: geocoded.latitude, longitude: geocoded.longitude, corrected: false };
  }
  if (streetLevel && distanceKm(current, geocoded) > SERVICE_PIN_MISMATCH_KM) {
    return { latitude: geocoded.latitude, longitude: geocoded.longitude, corrected: true };
  }

  return { latitude: current.latitude, longitude: current.longitude, corrected: false };
};
