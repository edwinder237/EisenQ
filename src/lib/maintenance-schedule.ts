// When a maintenance item is due. Shared by the dashboard, the API and the
// notification rules, so all three agree.
//
// An item is "every N days" (intervalDays) unless it has weekdays, and may add:
//  - weekdays: due on these days of the week (0 = Sun … 6 = Sat), e.g. Mon + Wed
//  - hours:    an optional window, "HH:mm" startTime → dueTime ("by 12:30")
//  - season:   only active between two "MM-DD" days, every year (Apr 1 → Dec 1).
//              Outside it the item is quiet: never due, late or reminded.
// All dates are the person's local "YYYY-MM-DD"; all are optional.

export interface MaintenanceSeason {
  /** "MM-DD", inclusive. */
  start: string;
  /** "MM-DD", inclusive. May be earlier than start: a season that spans New Year. */
  end: string;
}

export interface ScheduleLike {
  intervalDays: number;
  nextDueDate: string;
  lastCompletedDate?: string;
  daysOfWeek?: number[];
  startTime?: string;
  dueTime?: string;
  season?: MaintenanceSeason;
}

const MONTH_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const DAY_SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

function parse(ymd: string): Date {
  const [y, m, d] = ymd.split("-").map(Number);
  return new Date(Date.UTC(y!, m! - 1, d));
}
function fmt(d: Date): string {
  return d.toISOString().slice(0, 10);
}
export function addDays(ymd: string, n: number): string {
  const d = parse(ymd);
  d.setUTCDate(d.getUTCDate() + n);
  return fmt(d);
}
function weekday(ymd: string): number {
  return parse(ymd).getUTCDay();
}

export function hasWeekdays(item: Pick<ScheduleLike, "daysOfWeek">): boolean {
  return (item.daysOfWeek?.length ?? 0) > 0;
}

/** Whether a day falls inside the item's season (always true without one). */
export function inSeason(ymd: string, season?: MaintenanceSeason): boolean {
  if (!season) return true;
  const md = ymd.slice(5);
  return season.start <= season.end ? md >= season.start && md <= season.end : md >= season.start || md <= season.end;
}

/** Whether the item can be due on this exact day (weekday and season). */
function isOccurrenceDay(ymd: string, item: ScheduleLike): boolean {
  if (!inSeason(ymd, item.season)) return false;
  return !hasWeekdays(item) || item.daysOfWeek!.includes(weekday(ymd));
}

/** First day on or after `from` the item can be due. Scans at most two years. */
export function nextOccurrence(from: string, item: ScheduleLike): string {
  if (!item.season && !hasWeekdays(item)) return from;
  let d = from;
  for (let i = 0; i < 800; i++) {
    if (isOccurrenceDay(d, item)) return d;
    d = addDays(d, 1);
  }
  return from; // an impossible schedule (no weekday inside the season): leave it be
}

/** Where the next due date goes once the item is marked done on `today`. */
export function nextDueAfterDone(today: string, item: ScheduleLike): string {
  if (hasWeekdays(item)) return nextOccurrence(addDays(today, 1), item);
  return nextOccurrence(addDays(today, item.intervalDays), item);
}

/**
 * The due date to show today. Differs from the stored nextDueDate when:
 *  - the season is over: quiet until the next season's first occurrence;
 *  - a weekday item missed an occurrence and a newer one has come round
 *    (missed Monday, now Wednesday: due today, not "2 days late").
 */
export function effectiveDueDate(item: ScheduleLike, today: string): string {
  if (item.season && !inSeason(today, item.season)) return nextOccurrence(today, item);
  if (hasWeekdays(item) && item.nextDueDate < today) {
    for (let d = today; d > item.nextDueDate; d = addDays(d, -1)) {
      if (isOccurrenceDay(d, item)) return d;
    }
  }
  return item.nextDueDate;
}

/** "12:30" → "12:30 PM". */
export function formatTime(hm: string): string {
  const [h, m] = hm.split(":").map(Number);
  const hour = ((h ?? 0) + 11) % 12 + 1;
  return `${hour}:${String(m ?? 0).padStart(2, "0")} ${(h ?? 0) < 12 ? "AM" : "PM"}`;
}

/** "Apr 1 → Dec 1". */
export function seasonLabel(season: MaintenanceSeason): string {
  const one = (md: string) => {
    const [m, d] = md.split("-").map(Number);
    return `${MONTH_SHORT[(m ?? 1) - 1]} ${d}`;
  };
  return `${one(season.start)} → ${one(season.end)}`;
}

/** "Mon & Wed", "Mon, Wed & Fri", "Every day". */
export function weekdaysLabel(days: number[]): string {
  const sorted = [...new Set(days)].sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7)); // Monday first, no repeats
  if (sorted.length === 7) return "Every day";
  const names = sorted.map((d) => DAY_SHORT[d]!);
  return names.length <= 1 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} & ${names.at(-1)}`;
}

/** "by 12:30 PM", "9:00 AM – 12:30 PM", "from 9:00 AM", or "". */
export function hoursLabel(item: Pick<ScheduleLike, "startTime" | "dueTime">): string {
  if (item.startTime && item.dueTime) return `${formatTime(item.startTime)} – ${formatTime(item.dueTime)}`;
  if (item.dueTime) return `by ${formatTime(item.dueTime)}`;
  if (item.startTime) return `from ${formatTime(item.startTime)}`;
  return "";
}

/**
 * Due today and its deadline has passed. `nowHm` is the local "HH:mm".
 * Lets the dashboard and notifications say "missed 12:30" before midnight.
 */
export function pastDueTime(item: ScheduleLike, today: string, nowHm: string): boolean {
  return !!item.dueTime && effectiveDueDate(item, today) === today && item.lastCompletedDate !== today && nowHm > item.dueTime;
}

/**
 * Where an item stands today, for the maintenance list's dot:
 *  - "due":    due today or late (or today's deadline has passed): it needs you now;
 *  - "done":   done today;
 *  - "quiet":  outside its season: paused until the season comes back;
 *  - "active": scheduled, on its way.
 * `next` is the day it next shows on Today's routine.
 */
export type MaintenanceState = "due" | "done" | "quiet" | "active";
export function maintenanceState(item: ScheduleLike, today: string, nowHm: string): { state: MaintenanceState; next: string } {
  const next = effectiveDueDate(item, today);
  if (item.lastCompletedDate === today) return { state: "done", next: item.nextDueDate };
  if (next <= today || pastDueTime(item, today, nowHm)) return { state: "due", next };
  if (item.season && !inSeason(today, item.season)) return { state: "quiet", next };
  return { state: "active", next };
}

/** How far off a day is: "today", "tomorrow", "in 5 days", "in 3 wks", "in 6 mo", "in 2 yrs". */
export function untilLabel(ymd: string, today: string): string {
  const days = Math.round((parse(ymd).getTime() - parse(today).getTime()) / 86_400_000);
  if (days <= 0) return "today";
  if (days === 1) return "tomorrow";
  if (days < 14) return `in ${days} days`;
  if (days < 60) return `in ${Math.round(days / 7)} wks`;
  if (days < 365) return `in ${Math.round(days / 30.44)} mo`;
  const years = Math.round(days / 365);
  return years === 1 ? "in 1 yr" : `in ${years} yrs`;
}
