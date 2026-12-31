// The planner view's rules (/v2): when a task is planned, how its due date
// reads, which times are free, and what "Plan my day" drafts. Plain functions,
// no React and no network, so each rule can be tested on its own.
//
// Two dates, two meanings. `plannedAt` is when the person means to do a task;
// `dueDate` is its deadline. The dashboard has one date for both, so a task it
// put on its calendar (a due date with a duration, and no `dueHasTime`, which
// only this view writes) counts as planned at that time.

import { addDays, addMinutes, differenceInCalendarDays, format, isSameDay, startOfDay, startOfMonth, startOfWeek } from "date-fns";

export type Quadrant = "urgent-important" | "important-not-urgent" | "urgent-not-important" | "not-urgent-not-important";

export interface PlannerStep {
  id: string;
  text: string;
  order: number;
  done: boolean;
  doneAt?: string;
  optional?: boolean;
  note?: string;
}

export interface PlannerChecklist {
  id: string;
  sourceId: string | null;
  name: string;
  blockCompletion: boolean;
  order: number;
  steps: PlannerStep[];
}

export interface PlannerTask {
  _id: string;
  title: string;
  description?: string;
  quadrant: Quadrant;
  status: "pending" | "in-progress" | "completed";
  dueDate?: string;
  dueHasTime?: boolean;
  plannedAt?: string;
  duration?: number;
  createdAt: string;
  completedAt?: string;
  sortOrder?: number;
  goalId?: string;
  linkedParentId?: string;
  parentTaskId?: string;
  routineRef?: unknown;
  subtaskCount?: number;
  subtaskCompletedCount?: number;
  checklists?: PlannerChecklist[];
}

export interface CalendarItem {
  id: string;
  title: string;
  start: string;
  end: string;
  allDay: boolean;
  calendar: string;
  blocks?: boolean;
}

export const QUADRANTS: { id: Quadrant; name: string; color: string; empty: string }[] = [
  { id: "urgent-important", name: "Do First", color: "var(--q-do-first)", empty: "Nothing urgent right now." },
  { id: "important-not-urgent", name: "Schedule", color: "var(--q-schedule)", empty: "Nothing to schedule yet." },
  { id: "urgent-not-important", name: "Delegate", color: "var(--q-delegate)", empty: "Nothing to hand off." },
  { id: "not-urgent-not-important", name: "Eliminate", color: "var(--q-eliminate)", empty: "Nothing to drop." },
];

/** The list a task's own steps live in; the only checklist shown without its name. */
export const OWN_STEPS = "Steps";
export const isOwnSteps = (c: { sourceId: string | null; name: string }) => c.sourceId === null && c.name === OWN_STEPS;

/** How long a task with no duration is drawn for. */
export const DEFAULT_MINUTES = 60;
export const minutesOf = (t: Pick<PlannerTask, "duration">) => t.duration ?? DEFAULT_MINUTES;
export const isDone = (t: Pick<PlannerTask, "status">) => t.status === "completed";

const MINUTE = 60_000;

/** "2:30 PM", or "2 PM" on the hour when short. */
export const clock = (d: Date, short = false) => format(d, short && d.getMinutes() === 0 ? "h a" : "h:mm a");

/** 90 → "1h30". */
export function shortMinutes(min: number): string {
  if (min < 60) return `${min} min`;
  const rest = min % 60;
  return `${Math.floor(min / 60)}h${rest ? String(rest).padStart(2, "0") : ""}`;
}

/** Put on the dashboard's calendar: its due date is the time it was planned for. */
const plannedOnDashboard = (t: PlannerTask) => !t.plannedAt && !!t.dueDate && !!t.duration && t.dueHasTime === undefined;

/** When the task is planned for, or null. */
export function plannedStart(t: PlannerTask): Date | null {
  if (t.plannedAt) return new Date(t.plannedAt);
  return plannedOnDashboard(t) ? new Date(t.dueDate!) : null;
}

export interface TaskPatch {
  title?: string;
  description?: string;
  quadrant?: Quadrant;
  status?: PlannerTask["status"];
  dueDate?: string | null;
  dueHasTime?: boolean;
  plannedAt?: string | null;
  duration?: number | null;
  goalId?: string | null;
}

/** What to save to plan a task at a time. A task the dashboard planned moves there too. */
export const planPatch = (t: PlannerTask, start: Date): TaskPatch =>
  plannedOnDashboard(t) ? { dueDate: start.toISOString() } : { plannedAt: start.toISOString() };

/** What to save to take the time off. A dashboard-planned task keeps its day as a due date. */
export const unplanPatch = (t: PlannerTask): TaskPatch =>
  plannedOnDashboard(t) ? { dueHasTime: false } : { plannedAt: null };

/** What to save to put a task back as it was planned before. */
export const restorePatch = (before: PlannerTask): TaskPatch =>
  plannedOnDashboard(before) ? { dueDate: before.dueDate! } : { plannedAt: before.plannedAt ?? null };

// ---- Due dates ----

/** The hour a due date is saved at when only its day was chosen. */
export const DAY_ONLY_HOUR = 9;

/**
 * Whether the due date's time means something. Older dates don't say: 9:00 and
 * 12:00 are what the dashboard fills in by itself, so those read as day only.
 */
export function dueTimeMatters(t: Pick<PlannerTask, "dueDate" | "dueHasTime">): boolean {
  if (!t.dueDate) return false;
  if (t.dueHasTime !== undefined) return t.dueHasTime;
  const d = new Date(t.dueDate);
  return !(d.getMinutes() === 0 && (d.getHours() === 9 || d.getHours() === 12));
}

export const isLate = (t: PlannerTask, now: Date) => !isDone(t) && !!t.dueDate && new Date(t.dueDate) < startOfDay(now);

export function dueLabel(t: PlannerTask, now: Date): string {
  if (!t.dueDate) return "";
  const due = new Date(t.dueDate);
  const days = differenceInCalendarDays(due, now);
  if (days < 0 && !isDone(t)) return days === -1 ? "1 day late" : `${-days} days late`;
  const day = days === 0 ? "today" : days === 1 ? "tomorrow" : format(due, due.getFullYear() === now.getFullYear() ? "MMM d" : "MMM d, yyyy");
  return `Due ${day}${dueTimeMatters(t) ? `, ${clock(due, true)}` : ""}`;
}

/** "Today 4 PM", "Fri 9:30 AM", "Jan 12, 4 PM". */
export function plannedLabel(at: Date, now: Date): string {
  const days = differenceInCalendarDays(at, now);
  const time = clock(at, true);
  if (days === 0) return `Today ${time}`;
  if (days === 1) return `Tomorrow ${time}`;
  if (days > 1 && days < 7) return `${format(at, "EEE")} ${time}`;
  return `${format(at, "MMM d")}, ${time}`;
}

// ---- Lists ----

/** What the Priorities panel lists: open tasks, and what was finished today. */
export function isListed(t: PlannerTask, now: Date): boolean {
  if (t.parentTaskId) return false;
  // A routine run stays with the routine until it's given a time.
  if (t.routineRef && !t.dueDate && !t.plannedAt) return false;
  return !isDone(t) || (!!t.completedAt && isSameDay(new Date(t.completedAt), now));
}

/** Open before done; soonest due first (so late ones lead), then the person's own order, then oldest. */
export function compareTasks(a: PlannerTask, b: PlannerTask): number {
  if (isDone(a) !== isDone(b)) return isDone(a) ? 1 : -1;
  if (!!a.dueDate !== !!b.dueDate) return a.dueDate ? -1 : 1;
  if (a.dueDate && b.dueDate && a.dueDate !== b.dueDate) return new Date(a.dueDate).getTime() - new Date(b.dueDate).getTime();
  const order = (a.sortOrder ?? Infinity) - (b.sortOrder ?? Infinity);
  if (order && !Number.isNaN(order)) return order;
  return new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
}

/** Planned for a day that has passed, and still open. */
export function isLeftover(t: PlannerTask, now: Date): boolean {
  const at = plannedStart(t);
  return !!at && !isDone(t) && at < startOfDay(now);
}

/** What the red chip counts: its planned time went by, or its due date did and it has no time yet. A due date in Eliminate is let go. */
export const isOverdue = (t: PlannerTask, now: Date) =>
  isLeftover(t, now) || (isLate(t, now) && !plannedStart(t) && t.quadrant !== "not-urgent-not-important");

// ---- The calendar ----

export const weekOf = (d: Date) => {
  const monday = startOfWeek(d, { weekStartsOn: 1 });
  return Array.from({ length: 7 }, (_, i) => addDays(monday, i));
};

/** Whole weeks, Monday first, covering a month. */
export function monthGrid(d: Date): Date[] {
  const first = startOfWeek(startOfMonth(d), { weekStartsOn: 1 });
  const weeks = Math.ceil((differenceInCalendarDays(startOfMonth(new Date(d.getFullYear(), d.getMonth() + 1, 1)), first)) / 7);
  return Array.from({ length: weeks * 7 }, (_, i) => addDays(first, i));
}

/** An event's first and last moment here. A feed's all-day event is dated at midnight UTC. */
export function eventSpan(e: CalendarItem): { start: Date; end: Date } {
  const start = new Date(e.start);
  const end = new Date(e.end);
  if (!e.allDay || e.blocks) return { start, end };
  const local = (d: Date) => new Date(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
  const from = local(start);
  const to = local(end);
  return { start: from, end: to > from ? to : addDays(from, 1) };
}

export interface Busy {
  start: number;
  end: number;
  title: string;
}

/** The part of a span inside one day, or null. */
export function within(day: Date, start: Date, end: Date): { start: number; end: number } | null {
  const from = startOfDay(day).getTime();
  const to = startOfDay(addDays(day, 1)).getTime();
  const s = Math.max(from, start.getTime());
  const e = Math.min(to, end.getTime());
  return e > s ? { start: s, end: e } : null;
}

const overlaps = (busy: Busy[], start: number, end: number) => busy.some((b) => b.start < end && b.end > start);

export interface Slot {
  start: Date;
  /** Room it is drawn in: a whole hour, or the free half of one. */
  minutes: 30 | 60;
}

/** Times a task this long fits, one per hour, on the hour when the whole hour is free. Never in the past. */
export function freeSlots(day: Date, fromHour: number, toHour: number, busy: Busy[], minutes: number, now: Date): Slot[] {
  const out: Slot[] = [];
  const base = startOfDay(day);
  for (let hour = fromHour; hour < toHour; hour++) {
    const at = new Date(base);
    at.setHours(hour);
    const half = addMinutes(at, 30);
    const free = (d: Date) => d >= now && !overlaps(busy, d.getTime(), d.getTime() + 30 * MINUTE);
    const fits = (d: Date) => !overlaps(busy, d.getTime(), d.getTime() + minutes * MINUTE);
    const first = free(at);
    const second = free(half);
    if (first && fits(at)) out.push({ start: at, minutes: second ? 60 : 30 });
    else if (second && fits(half)) out.push({ start: half, minutes: 30 });
  }
  return out;
}

/** The time to suggest: the first inside a normal day, else the first there is. */
export function bestSlot(slots: Slot[], minutes: number): Slot | undefined {
  return slots.find((s) => s.start.getHours() >= 9 && s.start.getHours() * 60 + s.start.getMinutes() + minutes <= 18 * 60) ?? slots[0];
}

/** Why that time, in a few words. */
export function slotReason(slot: Slot, busy: Busy[]): string {
  const at = slot.start.getTime();
  const before = busy.find((b) => b.end <= at && at - b.end < 15 * MINUTE);
  if (before) return `Right after ${before.title}`;
  const next = busy.filter((b) => b.start > at).sort((a, b) => a.start - b.start)[0];
  return next ? `Free until ${clock(new Date(next.start), true)}` : "Free from here on";
}

/** Side by side when they overlap. */
export function columns<T extends { start: number; end: number }>(items: T[]): (T & { col: number; cols: number })[] {
  const sorted = [...items].sort((a, b) => a.start - b.start || b.end - a.end);
  const out: (T & { col: number; cols: number })[] = [];
  let group: (T & { col: number; cols: number })[] = [];
  let until = -Infinity;
  const close = () => {
    const cols = Math.max(0, ...group.map((i) => i.col + 1));
    group.forEach((i) => { i.cols = cols; });
    group = [];
  };
  for (const item of sorted) {
    if (item.start >= until) close();
    let col = 0;
    while (group.some((g) => g.col === col && g.end > item.start)) col++;
    const placed = { ...item, col, cols: 1 };
    group.push(placed);
    out.push(placed);
    until = Math.max(until, item.end);
    if (group.length === 1) until = item.end;
  }
  close();
  return out;
}

// ---- Plan my day / week ----

const DRAFT_DAY = 3;
const DRAFT_WEEK = 6;

/** What a draft would plan, in order: left over, then late, then Do First, then what is due soonest. */
export function draftQueue(tasks: PlannerTask[], now: Date): PlannerTask[] {
  const rank = (t: PlannerTask) =>
    isLeftover(t, now) ? 0 : isLate(t, now) ? 1 : t.quadrant === "urgent-important" ? 2 : t.dueDate ? 3 : 4;
  return tasks
    .filter((t) => !isDone(t) && isListed(t, now) && (t.quadrant === "urgent-important" || t.quadrant === "important-not-urgent"))
    .filter((t) => !plannedStart(t) || isLeftover(t, now))
    .sort((a, b) => rank(a) - rank(b) || compareTasks(a, b));
}

/**
 * A draft: each task at the first time it fits, 9 to 5. A day takes three. A
 * week takes six, two a day from today, and leaves the weekend free.
 */
export function draftPlan(tasks: PlannerTask[], days: Date[], busyOn: (day: Date) => Busy[], now: Date): Map<string, Date> {
  const week = days.length > 1;
  const open = days.filter((d) => startOfDay(d) >= startOfDay(now) && (!week || (d.getDay() !== 0 && d.getDay() !== 6)));
  const taken = new Map(open.map((d) => [d.getTime(), [...busyOn(d)]]));
  const count = new Map<number, number>();
  const out = new Map<string, Date>();
  for (const task of draftQueue(tasks, now)) {
    if (out.size >= (week ? DRAFT_WEEK : DRAFT_DAY)) break;
    const minutes = minutesOf(task);
    for (const day of open) {
      const key = day.getTime();
      if (week && (count.get(key) ?? 0) >= 2) continue;
      const busy = taken.get(key)!;
      const slot = freeSlots(day, 9, 17, busy, minutes, now).find((s) => s.start.getHours() * 60 + s.start.getMinutes() + minutes <= 17 * 60);
      if (!slot) continue;
      out.set(task._id, slot.start);
      busy.push({ start: slot.start.getTime(), end: slot.start.getTime() + minutes * MINUTE, title: task.title });
      count.set(key, (count.get(key) ?? 0) + 1);
      break;
    }
  }
  return out;
}

/** A pasted list as steps: one a line, without its bullets or numbers. */
export const linesOf = (text: string) =>
  text.split(/\r?\n/).map((line) => line.replace(/^\s*(?:(?:[-*•]|\d+[.)])\s+)?(?:\[[ xX]?\]\s+)?/, "").trim()).filter(Boolean);
