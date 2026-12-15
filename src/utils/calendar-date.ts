import { BadRequestError } from './errors';

/**
 * Calendar-date helpers for site-visit / job schedule days.
 *
 * Visit days are calendar dates (YYYY-MM-DD), not timezone-shifted clock times.
 * DateTime columns store UTC noon of that day so local formatters (IST, IST↔UTC,
 * Ireland) stay on the same calendar day.
 */

const IST_OFFSET_MS = 19_800_000; // +05:30

/** Business “today” / slot end checks for customer job posts (Ireland). */
export const APP_SCHEDULE_TIMEZONE = process.env.APP_TIMEZONE || 'Europe/Dublin';

/** Slot end (HH:mm) in local schedule timezone — mirrors site-visit defs + labels. */
const SCHEDULE_SLOT_END_HHMM: Record<string, string> = {
  MORNING: '12:00',
  AFTERNOON: '17:00',
  EVENING: '21:00',
  ANYTIME: '21:00',
  MIDDAY: '14:00',
};

/** YYYY-MM-DD from a stored Date (supports UTC midnight and legacy IST-midnight). */
export const toCalendarDateKey = (d: Date): string => {
  const shifted = new Date(d.getTime() + IST_OFFSET_MS);
  const y = shifted.getUTCFullYear();
  const m = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const day = String(shifted.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
};

/** YYYY-MM-DD for “today” in an IANA zone (default Europe/Dublin). */
export const toZonedCalendarDateKey = (
  d: Date = new Date(),
  timeZone: string = APP_SCHEDULE_TIMEZONE
): string => {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(d);
    const y = parts.find((p) => p.type === 'year')?.value;
    const m = parts.find((p) => p.type === 'month')?.value;
    const day = parts.find((p) => p.type === 'day')?.value;
    if (y && m && day) return `${y}-${m}-${day}`;
  } catch {
    // Invalid zone → fall through
  }
  return toCalendarDateKey(d);
};

const zonedNowHm = (d: Date, timeZone: string): { hour: number; minute: number } => {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(d);
  return {
    hour: Number(parts.find((p) => p.type === 'hour')?.value ?? 0),
    minute: Number(parts.find((p) => p.type === 'minute')?.value ?? 0),
  };
};

const normalizeScheduleSlotKey = (timeSlot?: string | null): string | null => {
  if (timeSlot == null) return null;
  const raw = String(timeSlot).trim();
  if (!raw) return null;
  const upper = raw.toUpperCase().replace(/\s+/g, '_');
  if (SCHEDULE_SLOT_END_HHMM[upper]) return upper;
  const labelMap: Record<string, string> = {
    MORNING: 'MORNING',
    AFTERNOON: 'AFTERNOON',
    EVENING: 'EVENING',
    ANYTIME: 'ANYTIME',
    MIDDAY: 'MIDDAY',
    'ANY TIME': 'ANYTIME',
  };
  const fromLabel = labelMap[upper.replace(/_/g, ' ')] ?? labelMap[upper];
  return fromLabel ?? null;
};

/**
 * Reject past calendar days / expired slots when the customer sets a job schedule.
 * Uses Europe/Dublin (or APP_TIMEZONE). Does not invent a clock time when slot is missing —
 * date-only allows “today”.
 */
export const assertScheduleNotInPast = (
  scheduledDate: Date | string,
  timeSlot?: string | null,
  timeZone: string = APP_SCHEDULE_TIMEZONE
): void => {
  const dateKey =
    typeof scheduledDate === 'string' && /^\d{4}-\d{2}-\d{2}/.test(scheduledDate.trim())
      ? scheduledDate.trim().slice(0, 10)
      : toCalendarDateKey(
          scheduledDate instanceof Date ? scheduledDate : new Date(scheduledDate)
        );
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateKey) || Number.isNaN(Date.parse(`${dateKey}T12:00:00.000Z`))) {
    throw new BadRequestError('Invalid schedule date.');
  }

  const todayKey = toZonedCalendarDateKey(new Date(), timeZone);
  if (dateKey < todayKey) {
    throw new BadRequestError('Please choose today or a future date.');
  }
  if (dateKey > todayKey) return;

  const slotKey = normalizeScheduleSlotKey(timeSlot);
  if (!slotKey) return;

  const end = SCHEDULE_SLOT_END_HHMM[slotKey];
  if (!end) return;
  const [endH, endM] = end.split(':').map(Number);
  const now = zonedNowHm(new Date(), timeZone);
  const nowMins = now.hour * 60 + now.minute;
  const endMins = endH * 60 + endM;
  if (nowMins >= endMins) {
    throw new BadRequestError(
      'That time slot has already ended today. Please choose a later slot or another day.'
    );
  }
};

/** Parse YYYY-MM-DD → Date at UTC noon (safe DateTime storage for date-only meaning). */
export const calendarDateFromKey = (dateKey: string): Date => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateKey)) {
    throw new Error(`Invalid calendar date key: ${dateKey}`);
  }
  return new Date(`${dateKey}T12:00:00.000Z`);
};

/** Normalize any Date to UTC noon of its calendar day. */
export const toCalendarDateTime = (d: Date): Date => calendarDateFromKey(toCalendarDateKey(d));

/** Human label e.g. "10 Dec 2026" (UTC calendar day via toCalendarDateKey). */
export const formatCalendarDateLabel = (d: Date | string): string => {
  const key = typeof d === 'string' ? d.slice(0, 10) : toCalendarDateKey(d);
  const [y, m, day] = key.split('-').map(Number);
  const months = [
    'Jan',
    'Feb',
    'Mar',
    'Apr',
    'May',
    'Jun',
    'Jul',
    'Aug',
    'Sep',
    'Oct',
    'Nov',
    'Dec',
  ];
  const mon = months[(m ?? 1) - 1] ?? '';
  return `${day} ${mon} ${y}`;
};

/**
 * Display for success / queue cards: "10 Dec 2026 • ANYTIME".
 * No invented clock time for slot labels.
 */
export const formatScheduleDisplay = (
  date: Date | string | null | undefined,
  timeSlot?: string | null
): string | null => {
  if (!date) return null;
  const label = formatCalendarDateLabel(date);
  const slot = timeSlot?.trim();
  return slot ? `${label} • ${slot}` : label;
};

/** "08:00" → "08:00 AM" */
const formatClock12h = (hhmm: string): string => {
  const [hStr, mStr = '00'] = hhmm.split(':');
  let h = Number(hStr);
  if (!Number.isFinite(h)) return hhmm;
  const ampm = h >= 12 ? 'PM' : 'AM';
  const h12 = h % 12 || 12;
  return `${String(h12).padStart(2, '0')}:${String(mStr).padStart(2, '0')} ${ampm}`;
};

/**
 * App chip label — exact mobile format:
 * "Dec 10, 06:20 PM - 09:20 PM"
 */
export const formatAppVisitDateLabel = (
  dateKey: string,
  startTime: string,
  endTime: string
): string => {
  const key = dateKey.slice(0, 10);
  const [, m, d] = key.split('-').map(Number);
  const months = [
    'Jan',
    'Feb',
    'Mar',
    'Apr',
    'May',
    'Jun',
    'Jul',
    'Aug',
    'Sep',
    'Oct',
    'Nov',
    'Dec',
  ];
  const mon = months[(m ?? 1) - 1] ?? '';
  return `${mon} ${d}, ${formatClock12h(startTime)} - ${formatClock12h(endTime)}`;
};
