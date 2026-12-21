import type { Server as SocketServer } from 'socket.io';
import {
  TraderOnboardingStatus,
  VerificationStatus,
} from '@prisma/client';
import { prisma } from '../config/database';
import { logger } from '../utils/logger';
import { getPlatformSetting } from '../modules/settings/platform-settings.service';
import { createUserNotifications } from '../modules/notifications/notifications.service';
import { userNotificationMeta } from '../modules/notifications/notification-types';
import { resolveUserNotificationActionUrl } from '../modules/notifications/notification-action-urls';
import { getCurrencyMeta } from '../services/currency.service';
import { sendPushToUsers } from '../services/push.service';
import { resolveTraderOriginOptional } from '../utils/trader-origin';
import {
  RealtimeEvents,
  type InvoiceRealtimePayload,
  type JobRealtimePayload,
  type PaymentRealtimePayload,
  type PaymentRequestRealtimePayload,
  type QuoteRealtimePayload,
  type RealtimeEventName,
  type RefundRealtimePayload,
} from './events';

let io: SocketServer | null = null;

export const setRealtimeServer = (server: SocketServer) => {
  io = server;
};

export const getRealtimeServer = () => io;

const roomUser = (userId: string) => `user:${userId}`;
const roomJob = (jobId: string) => `job:${jobId}`;
const roomBooking = (bookingId: string) => `booking:${bookingId}`;
/** All verified traders listening for Discover updates */
const roomTradersDiscover = () => 'traders:discover';
/** Traders subscribed to a trade category */
const roomTraderCategory = (categoryId: string) => `traders:category:${categoryId}`;

/** Safe emit — never throws into REST handlers. Same socket in multiple rooms gets one delivery. */
const emit = (
  event: RealtimeEventName,
  rooms: string[],
  payload: Record<string, unknown>
) => {
  if (!io) return;
  try {
    const unique = [...new Set(rooms.filter(Boolean))];
    if (!unique.length) return;
    // Socket.IO: chained .to() = union (OR) of rooms
    let target = io.to(unique[0]);
    for (let i = 1; i < unique.length; i++) {
      target = target.to(unique[i]);
    }
    target.emit(event, payload);
  } catch (err) {
    logger.warn('Realtime emit failed', { event, err });
  }
};

export type UserNotificationPush = {
  /** Inbox type (see USER_NOTIFICATION_TYPE_CATALOG). */
  type: string;
  title: string;
  message: string;
  /** Stored in the inbox row (`notification.data`) — ids for mobile navigation. */
  data?: Record<string, unknown>;
  /** Legacy socket `type` / `data` kept for existing listeners (e.g. `job:accept` + sheet). */
  legacyEvent?: string;
  legacyData?: Record<string, unknown>;
  at?: string;
  dedupeKey?: string;
};

/**
 * Single path for user notifications: persist to the inbox (GET /notifications)
 * and emit `notification:new` so list + live toast never differ. Never throws.
 */
export const pushUserNotification = async (
  userIds: Array<string | null | undefined>,
  input: UserNotificationPush
) => {
  const ids = [...new Set(userIds.filter((id): id is string => Boolean(id)))];
  if (!ids.length) return;
  const at = input.at ?? new Date().toISOString();

  let persisted: Awaited<ReturnType<typeof createUserNotifications>> | null = null;
  try {
    persisted = await createUserNotifications(ids, {
      type: input.type,
      title: input.title,
      message: input.message,
      data: input.data,
      dedupeKey: input.dedupeKey,
    });
  } catch (err) {
    logger.warn('Notification persist failed', { type: input.type, err: String(err) });
  }

  const byUser = new Map((persisted ?? []).map((p) => [p.userId, p.notification]));
  const meta = userNotificationMeta(input.type);
  const actionUrl = resolveUserNotificationActionUrl(input.type, input.data);
  const jobId = input.data?.jobId ? String(input.data.jobId) : undefined;
  const pushItems: Parameters<typeof sendPushToUsers>[0] = [];
  for (const userId of ids) {
    const notification = byUser.get(userId);
    // Deduped (already notified) — skip the duplicate toast too.
    if (persisted && !notification) continue;
    pushItems.push({
      userId,
      payload: {
        title: input.title,
        body: input.message,
        data: {
          ...(input.data ?? {}),
          type: input.type,
          tab: meta.tab,
          section: meta.section,
          ...(jobId ? { jobId } : {}),
          ...(actionUrl ? { actionUrl, url: actionUrl, route: actionUrl } : {}),
          ...(notification ? { notificationId: notification.id } : {}),
          ...(notification?.imageUrl ? { imageUrl: notification.imageUrl } : {}),
        },
      },
    });
    emit(RealtimeEvents.NOTIFICATION_NEW, [roomUser(userId)], {
      type: input.legacyEvent ?? input.type,
      notificationType: input.type,
      title: input.title,
      message: input.message,
      data: input.legacyData ?? input.data ?? {},
      at,
      actionUrl,
      imageUrl: notification?.imageUrl ?? null,
      ...meta,
      ...(notification ? { id: notification.id, notification } : {}),
    });
  }
  // Fire-and-forget: a slow FCM call must not delay the REST response.
  void sendPushToUsers(pushItems);
};

const jobTitleOf = async (jobId?: string | null): Promise<string> => {
  if (!jobId) return 'your job';
  const job = await prisma.job.findUnique({ where: { id: jobId }, select: { title: true } });
  return job?.title ?? 'your job';
};

const formatMoney = async (amount?: number | null, currencyCode?: string | null) => {
  if (amount == null) return '';
  const symbol = currencyCode ? (await getCurrencyMeta(currencyCode)).symbol : '';
  return `${symbol}${Number(amount).toFixed(2)}`;
};

const formatDay = (d?: Date | string | null) =>
  d
    ? new Date(d).toLocaleDateString('en-IE', { day: 'numeric', month: 'short', year: 'numeric' })
    : '';

const haversineKm = (
  a: { lat: number; lng: number },
  b: { lat: number; lng: number }
): number => {
  const toRad = (d: number) => (d * Math.PI) / 180;
  const R = 6371;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const lat1 = toRad(a.lat);
  const lat2 = toRad(b.lat);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
};

/**
 * Rooms a verified trader should join for Discover broadcasts.
 * Called on socket connect.
 */
export const resolveTraderDiscoverRooms = async (userId: string): Promise<string[]> => {
  const trader = await prisma.trader.findUnique({
    where: { userId },
    select: {
      verificationStatus: true,
      onboardingStatus: true,
      categoryId: true,
      categories: { where: { isActive: true }, select: { categoryId: true } },
    },
  });

  if (
    !trader ||
    trader.verificationStatus !== VerificationStatus.VERIFIED ||
    trader.onboardingStatus !== TraderOnboardingStatus.APPROVED
  ) {
    return [];
  }

  const categoryIds = [
    ...new Set(
      [trader.categoryId, ...trader.categories.map((c) => c.categoryId)].filter(
        (id): id is string => Boolean(id)
      )
    ),
  ];

  return [roomTradersDiscover(), ...categoryIds.map(roomTraderCategory)];
};

/**
 * Nearby verified traders (same category + within service radius) for marketplace jobs.
 * Strict geo: no job pin or no trader origin ⇒ do not notify (never fan out worldwide).
 */
const findNearbyDiscoverTraderUserIds = async (payload: JobRealtimePayload): Promise<string[]> => {
  if (!payload.categoryId) return [];

  const jobLat =
    payload.latitude != null && Number.isFinite(payload.latitude) ? Number(payload.latitude) : null;
  const jobLng =
    payload.longitude != null && Number.isFinite(payload.longitude) ? Number(payload.longitude) : null;

  // Missing / zero pins (serializeJob uses 0 when unset) → no nearby push.
  if (jobLat == null || jobLng == null || (jobLat === 0 && jobLng === 0)) {
    logger.info('Realtime nearby traders skipped — job has no coordinates', {
      jobId: payload.jobId,
      categoryId: payload.categoryId,
    });
    return [];
  }

  const traders = await prisma.trader.findMany({
    where: {
      verificationStatus: VerificationStatus.VERIFIED,
      onboardingStatus: TraderOnboardingStatus.APPROVED,
      deletedAt: null,
      OR: [
        { categoryId: payload.categoryId },
        { categories: { some: { categoryId: payload.categoryId, isActive: true } } },
      ],
    },
    select: {
      id: true,
      userId: true,
      serviceRadiusKm: true,
      serviceCenterLat: true,
      serviceCenterLng: true,
      lastDeviceLat: true,
      lastDeviceLng: true,
      lastDeviceAt: true,
    },
    take: 500,
  });

  const jobPoint = { lat: jobLat, lng: jobLng };
  const inRadius = traders.filter((t) => {
    // Same origin rules as Discover (device GPS → service centre). Never invent Dublin.
    // No usable location → skip (do not alert for Surat/India jobs to Dublin traders).
    const origin = resolveTraderOriginOptional(t);
    if (!origin) return false;
    const radiusKm =
      t.serviceRadiusKm && t.serviceRadiusKm > 0
        ? t.serviceRadiusKm
        : getPlatformSetting('jobs.default_discover_radius_km');
    return haversineKm(origin, jobPoint) <= radiusKm;
  });

  // A trader added to a new category keeps VERIFIED status, but must have that category's
  // required documents APPROVED before getting alerts. Same rule as Discover (getCertifiedCategoryIds).
  const requiredRules = await prisma.documentRule.findMany({
    where: { scope: 'CATEGORY', categoryId: payload.categoryId, required: true },
    select: { id: true },
  });
  if (requiredRules.length > 0 && inRadius.length > 0) {
    const approvedDocs = await prisma.traderDocument.findMany({
      where: {
        traderId: { in: inRadius.map((t) => t.id) },
        documentRuleId: { in: requiredRules.map((r) => r.id) },
        status: 'APPROVED',
      },
      select: { traderId: true, documentRuleId: true },
    });
    const approvedByTrader = new Map<string, Set<string>>();
    for (const doc of approvedDocs) {
      const set = approvedByTrader.get(doc.traderId) ?? new Set<string>();
      set.add(doc.documentRuleId);
      approvedByTrader.set(doc.traderId, set);
    }
    return inRadius
      .filter((t) => {
        const approved = approvedByTrader.get(t.id);
        return requiredRules.every((r) => approved?.has(r.id));
      })
      .map((t) => t.userId);
  }

  return inRadius.map((t) => t.userId);
};

/**
 * Push marketplace job to Discover listeners (verified traders in category / area).
 * Emits both `job:published` and `job:created` so either mobile listener works.
 */
const broadcastMarketplaceJobToTraders = async (payload: JobRealtimePayload) => {
  if (payload.status !== 'PUBLISHED') return;
  // Assigned / direct-hire jobs are not Discover marketplace cards
  if (payload.traderId && payload.traderId.trim() !== '') return;

  const dbJob = await prisma.job.findUnique({
    where: { id: payload.jobId },
    select: { traderId: true },
  });
  if (dbJob?.traderId) return;

  try {
    // Only radius-matched traders — never traders:discover / category rooms (cross-geo leak).
    const nearbyUserIds = await findNearbyDiscoverTraderUserIds(payload);
    const rooms = nearbyUserIds.map((userId) => roomUser(userId));

    const body = {
      ...payload,
      source: 'marketplace' as const,
    };

    if (rooms.length) {
      emit(RealtimeEvents.JOB_PUBLISHED, rooms, body);
      emit(RealtimeEvents.JOB_CREATED, rooms, body);
    }

    if (nearbyUserIds.length) {
      const category = payload.categoryId
        ? await prisma.category.findUnique({
            where: { id: payload.categoryId },
            select: { name: true },
          })
        : null;
      const jobTitle = payload.title ?? (await jobTitleOf(payload.jobId));
      await pushUserNotification(nearbyUserIds, {
        type: 'NEW_MATCHING_JOB',
        title: category?.name ? `New ${category.name} Job` : 'New Matching Job',
        message: payload.city ? `${jobTitle} requested in ${payload.city}.` : jobTitle,
        data: {
          jobId: payload.jobId,
          jobRef: payload.jobRef ?? null,
          jobTitle,
          categoryId: payload.categoryId ?? null,
          categoryName: category?.name ?? null,
          city: payload.city ?? null,
          siteVisitRequested: payload.siteVisitRequested ?? false,
        },
        at: payload.at,
        dedupeKey: `job:${payload.jobId}`,
      });
    }

    logger.info('Realtime marketplace job broadcast', {
      jobId: payload.jobId,
      categoryId: payload.categoryId,
      nearbyTraders: nearbyUserIds.length,
      rooms: [...new Set(rooms)].length,
    });
  } catch (err) {
    logger.warn('Realtime marketplace broadcast failed', { err, jobId: payload.jobId });
  }
};

export const emitJobCreated = (payload: JobRealtimePayload) => {
  emit(RealtimeEvents.JOB_CREATED, [roomUser(payload.customerId), roomJob(payload.jobId)], {
    ...payload,
  });
  emit(RealtimeEvents.NOTIFICATION_NEW, [roomUser(payload.customerId)], {
    type: RealtimeEvents.JOB_CREATED,
    title: 'Job created',
    data: payload,
    at: payload.at,
  });
};

export const emitJobUpdated = (payload: JobRealtimePayload) => {
  const rooms = [roomUser(payload.customerId), roomJob(payload.jobId)];
  emit(RealtimeEvents.JOB_UPDATED, rooms, { ...payload });
  // Marketplace card refresh for Discover listeners
  void broadcastMarketplaceJobUpdateToTraders(payload);
};

/**
 * Push job field changes to Discover so traders soft-refresh / upsert the card.
 */
const broadcastMarketplaceJobUpdateToTraders = async (payload: JobRealtimePayload) => {
  if (payload.status !== 'PUBLISHED') return;
  if (payload.traderId) return;

  try {
    const nearbyUserIds = await findNearbyDiscoverTraderUserIds(payload);
    const rooms = nearbyUserIds.map((userId) => roomUser(userId));
    if (!rooms.length) return;
    emit(RealtimeEvents.JOB_UPDATED, rooms, {
      ...payload,
      source: 'marketplace',
    });
  } catch (err) {
    logger.warn('Realtime marketplace update broadcast failed', { err, jobId: payload.jobId });
  }
};

export const emitJobPublished = (
  payload: JobRealtimePayload & { traderUserId?: string | null }
) => {
  const rooms = [roomUser(payload.customerId), roomJob(payload.jobId)];
  if (payload.traderUserId) rooms.push(roomUser(payload.traderUserId));
  if (payload.bookingId) rooms.push(roomBooking(payload.bookingId));
  emit(RealtimeEvents.JOB_PUBLISHED, rooms, { ...payload });
  emit(RealtimeEvents.JOB_STATUS_CHANGED, rooms, { ...payload });

  const jobTitle = payload.title ?? 'your job';
  const data = {
    jobId: payload.jobId,
    jobRef: payload.jobRef ?? null,
    jobTitle,
    bookingId: payload.bookingId ?? null,
    invoiceId: payload.invoiceId ?? null,
    status: payload.status,
  };
  void pushUserNotification([payload.customerId], {
    type: 'JOB_PUBLISHED',
    title: 'Your job is live',
    message: payload.traderId
      ? `"${jobTitle}" has been sent to your trader.`
      : `"${jobTitle}" is now visible to traders.`,
    data,
    legacyEvent: RealtimeEvents.JOB_PUBLISHED,
    legacyData: payload,
    at: payload.at,
  });

  if (payload.traderId) {
    void (async () => {
      let targetUserId = payload.traderUserId;
      if (!targetUserId && payload.traderId) {
        const trader = await prisma.trader.findUnique({
          where: { id: payload.traderId },
          select: { userId: true },
        });
        targetUserId = trader?.userId ?? null;
      }

      let customerName = 'A customer';
      if (payload.customerId) {
        const customer = await prisma.user.findUnique({
          where: { id: payload.customerId },
          select: { fullName: true },
        });
        if (customer?.fullName?.trim()) {
          customerName = customer.fullName.trim();
        }
      }

      if (targetUserId) {
        const notifTitle = 'New job assigned';
        const notifMessage =
          jobTitle && jobTitle !== 'your job'
            ? `${customerName} has assigned a job to you: "${jobTitle}".`
            : `${customerName} has assigned a job to you.`;

        await pushUserNotification([targetUserId], {
          type: 'DIRECT_JOB_RECEIVED',
          title: notifTitle,
          message: notifMessage,
          data: {
            ...data,
            customerName,
          },
          legacyEvent: RealtimeEvents.JOB_PUBLISHED,
          legacyData: payload,
          at: payload.at,
        });
      }
    })();
    // Direct-hire job: do NOT broadcast to other traders in the marketplace!
    return;
  }

  // Discover: notify nearby / category traders (fire-and-forget for open marketplace jobs only)
  void broadcastMarketplaceJobToTraders(payload);
};

const jobStatusCopy = (status: string, jobTitle: string, actor?: string) => {
  switch (status) {
    case 'ACCEPTED':
    case 'SCHEDULED':
      return { title: 'Job confirmed', message: `"${jobTitle}" is confirmed and scheduled.` };
    case 'CANCELLED':
      return {
        title: 'Job cancelled',
        message: `"${jobTitle}" was cancelled${
          actor === 'CUSTOMER' ? ' by the customer' : actor === 'ADMIN' ? ' by BRISK support' : ''
        }.`,
      };
    case 'COMPLETED':
      return { title: 'Job completed', message: `"${jobTitle}" is completed.` };
    case 'PAYMENT_PENDING':
      return { title: 'Work finished', message: `"${jobTitle}" is finished and awaiting payment.` };
    default:
      return {
        title: 'Job status updated',
        message: `"${jobTitle}" is now ${status.toLowerCase().replace(/_/g, ' ')}.`,
      };
  }
};

/**
 * `actor` = who caused the change; the inbox notification goes to the other party
 * (no actor → customer, legacy behaviour; ADMIN → both customer and trader).
 * `notify: false` = socket only, when the caller sends its own inbox notification.
 */
export const emitJobStatusChanged = (
  { notify = true, ...payload }: JobRealtimePayload & {
    traderUserId?: string | null;
    actor?: 'CUSTOMER' | 'TRADER' | 'SYSTEM' | 'ADMIN';
    notify?: boolean;
  }
) => {
  const rooms = [roomUser(payload.customerId), roomJob(payload.jobId)];
  if (payload.traderUserId) rooms.push(roomUser(payload.traderUserId));
  if (payload.bookingId) rooms.push(roomBooking(payload.bookingId));
  emit(RealtimeEvents.JOB_STATUS_CHANGED, rooms, { ...payload });
  if (!notify) return;

  const recipients =
    payload.actor === 'ADMIN'
      ? [payload.customerId, payload.traderUserId]
      : [payload.actor === 'CUSTOMER' ? payload.traderUserId : payload.customerId];
  if (!recipients.some(Boolean)) return;
  void (async () => {
    const jobTitle = payload.title ?? (await jobTitleOf(payload.jobId));
    await pushUserNotification(recipients, {
      type: 'JOB_STATUS_CHANGED',
      ...jobStatusCopy(payload.status, jobTitle, payload.actor),
      data: {
        jobId: payload.jobId,
        jobRef: payload.jobRef ?? null,
        jobTitle,
        status: payload.status,
        bookingId: payload.bookingId ?? null,
      },
      legacyEvent: RealtimeEvents.JOB_STATUS_CHANGED,
      legacyData: payload,
      at: payload.at,
    });
  })();
};

/** Customer accepted this trader's quote — payload matches GET /traders/jobs/incoming/latest. */
export const emitJobAccept = (traderUserId: string, sheet: Record<string, unknown> & { at: string }) => {
  emit(RealtimeEvents.JOB_ACCEPT, [roomUser(traderUserId)], sheet);
  const customer = sheet.customer as { fullName?: string } | undefined;
  const jobTitle = typeof sheet.title === 'string' ? sheet.title : 'your job';
  void pushUserNotification([traderUserId], {
    type: 'QUOTE_ACCEPTED',
    title: 'Customer accepted your quotation',
    message: `${customer?.fullName ?? 'The customer'} accepted your quotation for "${jobTitle}". Tap View & Accept to start.`,
    data: {
      jobId: sheet.jobId,
      quoteId: sheet.quoteId,
      jobTitle,
      amount: sheet.charges ?? null,
      currencyCode: sheet.currencyCode ?? null,
      customerName: customer?.fullName ?? null,
    },
    legacyEvent: RealtimeEvents.JOB_ACCEPT,
    legacyData: sheet,
    at: sheet.at,
  });
};

export const emitJobAcceptCancelled = (traderUserId: string, payload: QuoteRealtimePayload) => {
  emit(RealtimeEvents.JOB_ACCEPT_CANCELLED, [roomUser(traderUserId)], { ...payload });
  void (async () => {
    const jobTitle = await jobTitleOf(payload.jobId);
    await pushUserNotification([traderUserId], {
      type: 'QUOTE_SELECTION_CANCELLED',
      title: 'Quotation no longer selected',
      message: `The customer chose another quotation or cancelled "${jobTitle}".`,
      data: { jobId: payload.jobId, quoteId: payload.quoteId, jobTitle },
      legacyEvent: RealtimeEvents.JOB_ACCEPT_CANCELLED,
      legacyData: payload,
      at: payload.at,
    });
  })();
};

export const emitJobDeclined = (payload: QuoteRealtimePayload) => {
  const rooms = [roomUser(payload.customerId), roomJob(payload.jobId)];
  emit(RealtimeEvents.JOB_DECLINED, rooms, { ...payload });
  void (async () => {
    const jobTitle = await jobTitleOf(payload.jobId);
    await pushUserNotification([payload.customerId], {
      type: 'JOB_DECLINED',
      title: 'Trader declined the job',
      message: `${payload.traderName ?? 'The trader'} declined "${jobTitle}". You can accept another quotation.`,
      data: {
        jobId: payload.jobId,
        quoteId: payload.quoteId,
        traderId: payload.traderId,
        traderName: payload.traderName ?? null,
        jobTitle,
      },
      legacyEvent: RealtimeEvents.JOB_DECLINED,
      legacyData: payload,
      at: payload.at,
    });
  })();
};

export const emitQuoteReceived = (payload: QuoteRealtimePayload) => {
  const rooms = [roomUser(payload.customerId), roomJob(payload.jobId)];
  emit(RealtimeEvents.QUOTE_RECEIVED, rooms, { ...payload });
  void (async () => {
    const [jobTitle, amount] = await Promise.all([
      jobTitleOf(payload.jobId),
      formatMoney(payload.amount, payload.currencyCode),
    ]);
    const trader = payload.traderName ?? 'A trader';
    const copy =
      payload.kind === 'REQUESTED'
        ? { title: 'Job request received', message: `${trader} requested "${jobTitle}" for ${amount}.` }
        : payload.kind === 'UPDATED'
          ? { title: 'Quotation updated', message: `${trader} updated their quotation to ${amount} for "${jobTitle}".` }
          : { title: 'New quotation received', message: `${trader} sent a quotation of ${amount} for "${jobTitle}".` };
    await pushUserNotification([payload.customerId], {
      type: 'QUOTE_RECEIVED',
      ...copy,
      data: {
        jobId: payload.jobId,
        quoteId: payload.quoteId,
        traderId: payload.traderId,
        traderName: payload.traderName ?? null,
        amount: payload.amount ?? null,
        currencyCode: payload.currencyCode ?? null,
        kind: payload.kind ?? 'NEW',
        jobTitle,
      },
      legacyEvent: RealtimeEvents.QUOTE_RECEIVED,
      legacyData: payload,
      at: payload.at,
    });
  })();
};

/**
 * jobStatus: status broadcast in job:status_changed (default SCHEDULED; null = caller emits it).
 * notifyTrader: false when the trader is already notified by the payment-request event.
 */
export const emitPaymentCompleted = ({
  jobStatus = 'SCHEDULED',
  notifyTrader = true,
  ...payload
}: PaymentRealtimePayload & {
  traderUserId?: string | null;
  jobStatus?: string | null;
  notifyTrader?: boolean;
}) => {
  const rooms = [roomUser(payload.customerId)];
  if (payload.jobId) rooms.push(roomJob(payload.jobId));
  if (payload.bookingId) rooms.push(roomBooking(payload.bookingId));
  if (payload.traderUserId) rooms.push(roomUser(payload.traderUserId));
  emit(RealtimeEvents.PAYMENT_COMPLETED, rooms, { ...payload });
  if (payload.jobId && jobStatus) {
    emit(RealtimeEvents.JOB_STATUS_CHANGED, rooms, {
      jobId: payload.jobId,
      status: jobStatus,
      customerId: payload.customerId,
      traderId: payload.traderId ?? null,
      invoiceId: payload.invoiceId,
      bookingId: payload.bookingId ?? null,
      at: payload.at,
    });
  }
  void (async () => {
    const [jobTitle, currency] = await Promise.all([
      jobTitleOf(payload.jobId),
      payload.invoiceId
        ? prisma.invoice.findUnique({
            where: { id: payload.invoiceId },
            select: {
              currencyCode: true,
              serviceCharge: true,
              materialsTotal: true,
              siteVisitFee: true,
              traderOfferDiscount: true,
              traderVatAmount: true,
            },
          })
        : null,
    ]);
    const amount = await formatMoney(payload.amount, currency?.currencyCode);
    const netPayoutValue = currency
      ? Math.round(
          (Math.max(
            0,
            Number(currency.serviceCharge) - Number(currency.traderOfferDiscount ?? 0)
          ) +
            Number(currency.materialsTotal ?? 0) +
            Number(currency.siteVisitFee ?? 0) +
            Number(currency.traderVatAmount ?? 0)) *
            100
        ) / 100
      : null;
    const netPayoutLabel =
      netPayoutValue != null && netPayoutValue > 0
        ? await formatMoney(netPayoutValue, currency?.currencyCode)
        : null;
    const data = {
      jobId: payload.jobId ?? null,
      jobTitle,
      paymentId: payload.paymentId,
      invoiceId: payload.invoiceId,
      bookingId: payload.bookingId ?? null,
      amount: payload.amount ?? null,
      currencyCode: currency?.currencyCode ?? null,
    };
    await pushUserNotification([payload.customerId], {
      type: 'PAYMENT_SUCCESSFUL',
      title: 'Payment successful',
      message: `Payment${amount ? ` of ${amount}` : ''} for "${jobTitle}" was successful.`,
      data,
      legacyEvent: RealtimeEvents.PAYMENT_COMPLETED,
      legacyData: payload,
      at: payload.at,
    });
    if (!notifyTrader) return;
    await pushUserNotification([payload.traderUserId], {
      type: 'PAYMENT_RECEIVED',
      title: 'Payment received',
      message: netPayoutLabel
        ? `The customer paid${amount ? ` ${amount}` : ''} for "${jobTitle}" (Your payout: ${netPayoutLabel}).`
        : `The customer paid${amount ? ` ${amount}` : ''} for "${jobTitle}".`,
      data: {
        ...data,
        netPayout: netPayoutValue,
      },
      legacyEvent: RealtimeEvents.PAYMENT_COMPLETED,
      legacyData: payload,
      at: payload.at,
    });
  })();
};

export const emitPaymentFailed = (payload: PaymentRealtimePayload) => {
  const rooms = [roomUser(payload.customerId)];
  if (payload.jobId) rooms.push(roomJob(payload.jobId));
  emit(RealtimeEvents.PAYMENT_FAILED, rooms, { ...payload });
  void (async () => {
    const jobTitle = await jobTitleOf(payload.jobId);
    await pushUserNotification([payload.customerId], {
      type: 'PAYMENT_FAILED',
      title: 'Payment failed',
      message: `Your payment for "${jobTitle}" failed. Please try again.`,
      data: {
        jobId: payload.jobId ?? null,
        jobTitle,
        paymentId: payload.paymentId,
        invoiceId: payload.invoiceId,
      },
      legacyEvent: RealtimeEvents.PAYMENT_FAILED,
      legacyData: payload,
      at: payload.at,
    });
  })();
};

export const emitPaymentRequestPaid = (payload: PaymentRequestRealtimePayload) => {
  const rooms = [roomUser(payload.customerId), roomJob(payload.jobId)];
  if (payload.traderUserId) rooms.push(roomUser(payload.traderUserId));
  emit(RealtimeEvents.PAYMENT_REQUEST_PAID, rooms, { ...payload });
  if (payload.jobStatus) {
    emit(RealtimeEvents.JOB_STATUS_CHANGED, rooms, {
      jobId: payload.jobId,
      status: payload.jobStatus,
      customerId: payload.customerId,
      traderId: payload.traderId,
      at: payload.at,
    });
  }
  void (async () => {
    const [jobTitle, amount] = await Promise.all([
      jobTitleOf(payload.jobId),
      formatMoney(payload.amount, payload.currencyCode),
    ]);
    await pushUserNotification([payload.traderUserId], {
      type: 'PAYMENT_RECEIVED',
      title: payload.jobStatus === 'COMPLETED' ? 'Job Completed & Paid' : 'Payment received',
      message: `Payment of ${amount} for "${jobTitle}" has been received.`,
      data: {
        jobId: payload.jobId,
        jobTitle,
        paymentRequestId: payload.paymentRequestId,
        paymentRequestType: payload.type,
        amount: payload.amount,
        currencyCode: payload.currencyCode,
        jobStatus: payload.jobStatus ?? null,
      },
      legacyEvent: RealtimeEvents.PAYMENT_REQUEST_PAID,
      legacyData: payload,
      at: payload.at,
    });
  })();
};

const REFUND_COPY: Record<string, { title: string; verb: string }> = {
  APPROVED: { title: 'Refund approved', verb: 'has been approved' },
  COMPLETED: { title: 'Refund completed', verb: 'has been sent to your payment method' },
  REJECTED: { title: 'Refund rejected', verb: 'was rejected' },
};

export const emitRefundUpdated = (payload: RefundRealtimePayload) => {
  emit(RealtimeEvents.REFUND_UPDATED, [roomUser(payload.customerId)], { ...payload });
  const copy = REFUND_COPY[payload.status];
  if (!copy) return;
  void (async () => {
    const amount = await formatMoney(payload.amount, payload.currencyCode);
    await pushUserNotification([payload.customerId], {
      type: 'REFUND_UPDATE',
      title: copy.title,
      message: `Your refund of ${amount} ${copy.verb}.`,
      data: {
        refundId: payload.refundId,
        paymentId: payload.paymentId ?? null,
        status: payload.status,
        amount: payload.amount,
        currencyCode: payload.currencyCode,
      },
      legacyEvent: RealtimeEvents.REFUND_UPDATED,
      legacyData: payload,
      at: payload.at,
      dedupeKey: `refund:${payload.refundId}:${payload.status}`,
    });
  })();
};

/** Chat message → live `chat:message` on the job room + inbox push for the counterpart. */
export const emitChatMessage = (input: {
  recipientUserId: string;
  jobId: string;
  bookingId?: string | null;
  messageId: string;
  senderId?: string;
  senderRole?: string;
  senderName: string;
  senderPhotoUrl?: string | null;
  message: string;
  imageUrl?: string | null;
  sentAt?: string | Date | null;
  readAt?: string | Date | null;
}) => {
  const sentAt =
    input.sentAt instanceof Date
      ? input.sentAt.toISOString()
      : input.sentAt ?? new Date().toISOString();
  const readAt =
    input.readAt instanceof Date
      ? input.readAt.toISOString()
      : input.readAt ?? null;

  // Live thread: anyone subscribed to job:{jobId} (customer + quoting/assigned traders).
  emit(RealtimeEvents.CHAT_MESSAGE, [roomJob(input.jobId), roomUser(input.recipientUserId)], {
    id: input.messageId,
    messageId: input.messageId,
    jobId: input.jobId,
    bookingId: input.bookingId ?? null,
    senderId: input.senderId ?? null,
    senderRole: input.senderRole ?? null,
    senderName: input.senderName,
    senderPhotoUrl: input.senderPhotoUrl ?? null,
    message: input.message,
    imageUrl: input.imageUrl ?? null,
    sentAt,
    readAt,
    at: sentAt,
  });

  void (async () => {
    const jobTitle = await jobTitleOf(input.jobId);
    const text = input.message.length > 140 ? `${input.message.slice(0, 137)}...` : input.message;
    await pushUserNotification([input.recipientUserId], {
      type: 'NEW_CHAT_MESSAGE',
      title: input.senderName,
      message: text,
      data: {
        jobId: input.jobId,
        jobTitle,
        bookingId: input.bookingId ?? null,
        messageId: input.messageId,
        senderName: input.senderName,
        senderPhotoUrl: input.senderPhotoUrl ?? null,
      },
    });
  })();
};

/**
 * Read receipts → live `chat:read` so the sender can show blue double ticks without waiting for a reply.
 * FE: on `chat:read`, set `readAt` on local `isMine` messages (by messageIds, or all mine with sentAt <= readAt).
 */
export const emitChatRead = (input: {
  jobId: string;
  readerUserId: string;
  readAt: string | Date;
  messageIds: string[];
  senderUserIds: string[];
}) => {
  if (!input.messageIds.length) return;
  const readAt =
    input.readAt instanceof Date ? input.readAt.toISOString() : input.readAt;
  const rooms = [
    roomJob(input.jobId),
    ...input.senderUserIds.map((id) => roomUser(id)),
  ];
  emit(RealtimeEvents.CHAT_READ, [...new Set(rooms)], {
    jobId: input.jobId,
    readerUserId: input.readerUserId,
    readAt,
    messageIds: input.messageIds,
    at: readAt,
  });
};

const SITE_VISIT_COPY = {
  SITE_VISIT_REQUESTED: (who: string, job: string, day: string) => ({
    title: 'Site visit requested',
    message: `${who} proposed a site visit for "${job}"${day ? ` on ${day}` : ''}.`,
  }),
  SITE_VISIT_RESCHEDULED: (who: string, job: string, day: string) => ({
    title: 'Site visit rescheduled',
    message: `${who} proposed a new site visit time for "${job}"${day ? ` (${day})` : ''}.`,
  }),
  SITE_VISIT_CONFIRMED: (_who: string, job: string, day: string) => ({
    title: 'Site visit confirmed',
    message: `The customer confirmed your site visit for "${job}"${day ? ` on ${day}` : ''}.`,
  }),
  SITE_VISIT_RESCHEDULE_REQUESTED: (_who: string, job: string, day: string) => ({
    title: 'Rescheduling Request',
    message: `The customer asked to move the site visit for "${job}"${day ? ` from ${day}` : ''}. Please pick a new time.`,
  }),
} as const;

export const emitSiteVisitUpdate = (input: {
  type: keyof typeof SITE_VISIT_COPY;
  recipientUserId: string;
  jobId: string;
  requestId: string;
  quoteId?: string | null;
  traderName?: string | null;
  visitDate?: Date | null;
  timeSlot?: string | null;
}) => {
  void (async () => {
    const jobTitle = await jobTitleOf(input.jobId);
    await pushUserNotification([input.recipientUserId], {
      type: input.type,
      ...SITE_VISIT_COPY[input.type](
        input.traderName ?? 'The trader',
        jobTitle,
        formatDay(input.visitDate)
      ),
      data: {
        jobId: input.jobId,
        jobTitle,
        siteVisitRequestId: input.requestId,
        requestId: input.requestId,
        quoteId: input.quoteId ?? input.requestId,
        traderName: input.traderName ?? null,
        visitDate: input.visitDate ?? null,
        timeSlot: input.timeSlot ?? null,
        screen: 'SITE_VISIT_PROPOSAL',
        actionUrl: `/jobs/${input.jobId}/site-visits/${input.requestId}`,
        route: `/jobs/${input.jobId}/site-visits/${input.requestId}`,
      },
    });
  })();
};

const PAYMENT_REQUEST_LABEL: Record<string, string> = {
  FULL_JOB: 'the job',
  PARTIAL: 'a part payment',
  SITE_VISIT_FEE: 'the site visit fee',
};

/** Trader requested a payment → customer Booking Updates. */
export const emitPaymentRequested = (input: {
  customerId: string;
  jobId: string;
  invoiceId: string;
  type: string;
  amount: number;
  currencyCode: string;
  traderName?: string | null;
}) => {
  const at = new Date().toISOString();
  const rooms = [roomUser(input.customerId), roomJob(input.jobId)];
  emit(RealtimeEvents.JOB_STATUS_CHANGED, rooms, {
    jobId: input.jobId,
    status: input.type === 'PARTIAL' ? 'PARTIAL_PAYMENT' : 'PAYMENT_PENDING',
    customerId: input.customerId,
    at,
  });
  emitJobUpdated({
    jobId: input.jobId,
    customerId: input.customerId,
    status: input.type === 'PARTIAL' ? 'PARTIAL_PAYMENT' : 'PAYMENT_PENDING',
    at,
  });

  void (async () => {
    const [jobTitle, amount] = await Promise.all([
      jobTitleOf(input.jobId),
      formatMoney(input.amount, input.currencyCode),
    ]);
    await pushUserNotification([input.customerId], {
      type: 'PAYMENT_REQUESTED',
      title: 'Payment requested',
      message: `${input.traderName ?? 'Your trader'} requested ${amount} for ${PAYMENT_REQUEST_LABEL[input.type] ?? 'the job'} on "${jobTitle}".`,
      data: {
        jobId: input.jobId,
        jobTitle,
        invoiceId: input.invoiceId,
        paymentRequestType: input.type,
        amount: input.amount,
        currencyCode: input.currencyCode,
        traderName: input.traderName ?? null,
      },
    });
  })();
};

export const emitInvoiceUpdated = (payload: InvoiceRealtimePayload) => {
  const rooms = [roomUser(payload.customerId)];
  if (payload.jobId) rooms.push(roomJob(payload.jobId));
  emit(RealtimeEvents.INVOICE_UPDATED, rooms, { ...payload });
};

export const realtimeRooms = {
  roomUser,
  roomJob,
  roomBooking,
  roomTradersDiscover,
  roomTraderCategory,
};

/**
 * Emits auth:force_logout to all connected sockets in user:${userId} and forcefully disconnects them.
 * Used for single-device login enforcement when logging in on another device or logging out.
 */
export const notifySessionTerminated = (
  userId: string,
  reason: string = 'LOGGED_IN_ON_ANOTHER_DEVICE'
) => {
  if (!io) return;
  try {
    const userRoom = roomUser(userId);
    io.to(userRoom).emit(RealtimeEvents.AUTH_FORCE_LOGOUT, {
      reason,
      message:
        reason === 'ACCOUNT_DEACTIVATED'
          ? 'Your account has been deactivated. Sign up again with the same email to restore it.'
          : 'You have been logged out because your account was logged in on another device.',
      at: new Date().toISOString(),
    });
    // Forcefully disconnect all active sockets in that room
    io.in(userRoom).disconnectSockets(true);
  } catch (err) {
    logger.warn('Failed to emit force logout socket event', { userId, err });
  }
};

