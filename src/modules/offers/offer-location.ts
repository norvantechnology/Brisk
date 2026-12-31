import { OfferType } from '@prisma/client';
import { prisma } from '../../config/database';
import { BadRequestError } from '../../utils/errors';
import { getPlatformSetting } from '../settings/platform-settings.service';

export type GeoPoint = { lat: number; lng: number };

export type TraderServiceArea = {
  serviceRadiusKm?: number | null;
  serviceCenterLat?: { toString(): string } | number | null;
  serviceCenterLng?: { toString(): string } | number | null;
};

const EARTH_RADIUS_KM = 6371;

export const haversineKm = (a: GeoPoint, b: GeoPoint): number => {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const lat1 = toRad(a.lat);
  const lat2 = toRad(b.lat);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
  return EARTH_RADIUS_KM * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
};

const parseCoord = (value: unknown): number | null => {
  if (value == null || value === '') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
};

export const parseQueryOrigin = (query: Record<string, unknown> = {}): GeoPoint | null => {
  const lat = parseCoord(query.lat ?? query.latitude);
  const lng = parseCoord(query.lng ?? query.longitude);
  if (lat == null && lng == null) return null;
  if (lat == null || lng == null) {
    throw new BadRequestError('lat and lng must both be provided.');
  }
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) {
    throw new BadRequestError('lat and lng must be valid coordinates.');
  }
  return { lat, lng };
};

export const resolveTraderServiceRadiusKm = (trader?: TraderServiceArea | null): number => {
  if (trader?.serviceRadiusKm && trader.serviceRadiusKm > 0) {
    return trader.serviceRadiusKm;
  }
  return getPlatformSetting('jobs.default_discover_radius_km');
};

export const resolveTraderServiceCenter = (trader?: TraderServiceArea | null): GeoPoint | null => {
  const lat = parseCoord(trader?.serviceCenterLat);
  const lng = parseCoord(trader?.serviceCenterLng);
  if (lat == null || lng == null) return null;
  return { lat, lng };
};

export const isCustomerInsideTraderRadius = (
  customer: GeoPoint | null,
  trader?: TraderServiceArea | null
): boolean => {
  if (!customer) return false;
  const center = resolveTraderServiceCenter(trader);
  if (!center) return false;
  return haversineKm(customer, center) <= resolveTraderServiceRadiusKm(trader);
};

export const resolveCustomerOfferOrigin = async (
  userId?: string | null,
  query: Record<string, unknown> = {}
): Promise<GeoPoint | null> => {
  const fromQuery = parseQueryOrigin(query);
  if (fromQuery) return fromQuery;
  if (!userId) return null;

  const addresses = await prisma.address.findMany({
    where: {
      userId,
      latitude: { not: null },
      longitude: { not: null },
    },
    orderBy: [{ isDefault: 'desc' }, { updatedAt: 'desc' }],
    select: { latitude: true, longitude: true },
    take: 1,
  });

  const address = addresses[0];
  if (address?.latitude == null || address?.longitude == null) return null;
  return { lat: address.latitude, lng: address.longitude };
};

export const assertJobLocationInsideTraderOfferRadius = async (params: {
  offerId?: string | null;
  latitude?: number | null;
  longitude?: number | null;
}): Promise<void> => {
  if (!params.offerId) return;

  const offer = await prisma.offer.findUnique({
    where: { id: params.offerId },
    select: {
      offerType: true,
      trader: {
        select: {
          serviceRadiusKm: true,
          serviceCenterLat: true,
          serviceCenterLng: true,
        },
      },
    },
  });
  if (!offer || offer.offerType !== OfferType.TRADER) return;

  const lat = parseCoord(params.latitude);
  const lng = parseCoord(params.longitude);
  if (lat == null || lng == null) {
    throw new BadRequestError(
      'Job location with map coordinates is required for this trader offer.'
    );
  }

  if (!isCustomerInsideTraderRadius({ lat, lng }, offer.trader)) {
    throw new BadRequestError(
      'This trader offer is only available when the job location is inside the trader service radius.'
    );
  }
};

export const assertCustomerCanAccessTraderOffer = async (params: {
  userId?: string | null;
  offerType: OfferType;
  trader?: TraderServiceArea | null;
  query?: Record<string, unknown>;
  customerOrigin?: GeoPoint | null;
}): Promise<void> => {
  if (params.offerType !== OfferType.TRADER) return;

  const origin =
    params.customerOrigin ??
    (await resolveCustomerOfferOrigin(params.userId, params.query ?? {}));

  if (!origin) {
    throw new BadRequestError(
      'Customer location is required to view this trader offer. Save an address with map coordinates or send lat and lng.'
    );
  }

  if (!isCustomerInsideTraderRadius(origin, params.trader)) {
    throw new BadRequestError('This trader offer is not available in your location.');
  }
};
