/**
 * Calendar-date helpers for site-visit / job schedule days.
 *
 * Visit days are calendar dates (YYYY-MM-DD), not timezone-shifted clock times.
 * DateTime columns store UTC noon of that day so local formatters (IST, IST↔UTC,
 * Ireland) stay on the same calendar day.
 */

const IST_OFFSET_MS = 19_800_000; // +05:30

/** YYYY-MM-DD from a stored Date (supports UTC midnight and legacy IST-midnight). */
export const toCalendarDateKey = (d: Date): string => {
  const shifted = new Date(d.getTime() + IST_OFFSET_MS);
  const y = shifted.getUTCFullYear();
  const m = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const day = String(shifted.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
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
