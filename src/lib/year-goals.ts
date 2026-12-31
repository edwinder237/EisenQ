// The goals page's rules (/v2/goals): a year's goals on a road with four
// stops, one per quarter. Plain functions, no React and no network.
//
// They are the app's yearly goals. `quarter` (1 to 4) puts one at a stop; a
// yearly goal without it is kept for "Later" and doesn't count in the year.

import { differenceInCalendarDays, getDaysInYear, startOfDay } from "date-fns";
import type { PlannerTask } from "~/lib/planner-view";
import { isDone } from "~/lib/planner-view";

export interface YearGoal {
  _id: string;
  title: string;
  periodType: "week" | "month" | "year" | "custom";
  periodKey: string;
  quarter?: number;
  status: "active" | "achieved" | "dropped";
}

export type QuarterNumber = 1 | 2 | 3 | 4;
export const QUARTERS: { n: QuarterNumber; name: string; place: string; dates: string }[] = [
  { n: 1, name: "Q1", place: "Base camp", dates: "Jan 1 to Mar 31" },
  { n: 2, name: "Q2", place: "Lookout", dates: "Apr 1 to Jun 30" },
  { n: 3, name: "Q3", place: "High ridge", dates: "Jul 1 to Sep 30" },
  { n: 4, name: "Q4", place: "Summit", dates: "Oct 1 to Dec 31" },
];
export const quarterOf = (d: Date) => (Math.floor(d.getMonth() / 3) + 1) as QuarterNumber;

/** The year's goals that are still wanted, by quarter and then "Later". */
export function goalsOfYear<G extends YearGoal>(goals: G[], year: number): G[] {
  return goals
    .filter((g) => g.periodType === "year" && g.periodKey === String(year) && g.status !== "dropped")
    .sort((a, b) => (a.quarter ?? 5) - (b.quarter ?? 5));
}

/**
 * The year the page opens on: this one. In December that becomes the next
 * one, which is when it gets planned, unless this year's road is in use and
 * nothing is set for the next yet.
 */
export function yearToOpen(goals: YearGoal[], now: Date): number {
  const year = now.getFullYear();
  if (now.getMonth() < 11) return year;
  const inUse = goalsOfYear(goals, year).some((g) => g.quarter);
  return inUse && !goalsOfYear(goals, year + 1).length ? year : year + 1;
}

export interface GoalCount { done: number; total: number }

/** How many of each goal's tasks are done. */
export function countTasks(tasks: Pick<PlannerTask, "goalId" | "status">[]): Map<string, GoalCount> {
  const counts = new Map<string, GoalCount>();
  for (const task of tasks) {
    if (!task.goalId) continue;
    const c = counts.get(task.goalId) ?? { done: 0, total: 0 };
    counts.set(task.goalId, { done: c.done + (isDone(task) ? 1 : 0), total: c.total + 1 });
  }
  return counts;
}

/** 0 to 1: an achieved goal is all the way there, whatever its tasks say. */
export const goalShare = (g: YearGoal, count?: GoalCount) =>
  g.status === "achieved" ? 1 : count?.total ? count.done / count.total : 0;

export const countText = (g: YearGoal, count?: GoalCount) =>
  g.status === "achieved" ? "Achieved" : count?.total ? `${count.done} of ${count.total} ${count.total === 1 ? "task" : "tasks"}` : "No tasks yet";

/**
 * How far along the year's road you are, 0 to 1. Each quarter's goals move you
 * a quarter of the way, so finishing all of Q1 puts you at its stop.
 */
export function yearShare(goals: YearGoal[], counts: Map<string, GoalCount>): number {
  return QUARTERS.reduce((sum, { n }) => {
    const mine = goals.filter((g) => g.quarter === n);
    return sum + (mine.length ? mine.reduce((s, g) => s + goalShare(g, counts.get(g._id)), 0) / mine.length : 0);
  }, 0) / 4;
}

/** "Day 138 of 365", or where the year stands when it isn't this one. */
export function dayOfYear(year: number, now: Date): string {
  const days = differenceInCalendarDays(new Date(year, 0, 1), startOfDay(now));
  if (days === 1) return "Starts tomorrow";
  if (days > 1) return `Starts in ${days} days`;
  const length = getDaysInYear(new Date(year, 0, 1));
  return 1 - days > length ? "Year over" : `Day ${1 - days} of ${length}`;
}

/** What the page says beside the day: goals achieved, or what to do first. */
export function yearText(goals: YearGoal[]): string {
  const placed = goals.filter((g) => g.quarter);
  if (placed.length) return `${placed.filter((g) => g.status === "achieved").length} of ${placed.length} ${placed.length === 1 ? "goal" : "goals"} achieved`;
  return goals.length ? `${goals.length} ${goals.length === 1 ? "goal" : "goals"} to give a quarter` : "No goals yet";
}

// ---- The road ----

export type RoadLayout = "wide" | "side" | "tall";
type Point = readonly [x: number, y: number];

/** Where the road bends; it stops at the start and at each quarter's end. */
const WAYS: Record<RoadLayout, { w: number; h: number; way: Point[]; stops: number[] }> = {
  wide: { w: 1170, h: 556.3, stops: [0, 2, 4, 7, 10], way: [[105.3, 493.4], [210.6, 500.6], [327.6, 459.3], [456.3, 453.9], [590.8, 464.7], [702, 452.1], [790.9, 400], [875.2, 349.7], [950, 344.3], [1013.2, 310.2], [1082.3, 268.9]] },
  side: { w: 875, h: 556.3, stops: [0, 2, 4, 7, 10], way: [[78.8, 492.1], [157.5, 499.5], [245, 457.3], [341.3, 451.8], [441.9, 462.8], [525, 450], [591.5, 396.8], [654.5, 345.5], [710.5, 340], [757.8, 305.1], [809.4, 263]] },
  tall: { w: 400, h: 520, stops: [0, 2, 5, 8, 11], way: [[60, 456], [180, 472], [300, 396], [336, 334], [206, 324], [100, 292], [58, 240], [178, 212], [300, 200], [344, 152], [290, 106], [214, 72]] },
};

const r1 = (n: number) => Math.round(n * 10) / 10;

/** A soft line through the points: the two handles of each piece, then its end. */
export const curveThrough = (pts: readonly Point[], pull = 1 / 6) => pts.slice(0, -1).map((b, i) => {
  const a = pts[i - 1] ?? b, c = pts[i + 1]!, d = pts[i + 2] ?? c;
  return [[b[0] + (c[0] - a[0]) * pull, b[1] + (c[1] - a[1]) * pull], [c[0] - (d[0] - b[0]) * pull, c[1] - (d[1] - b[1]) * pull], c] as const;
});
export const pathThrough = (pts: readonly Point[], pull?: number) =>
  `M${r1(pts[0]![0])},${r1(pts[0]![1])}${curveThrough(pts, pull).map((c) => `C${c.map(([x, y]) => `${r1(x)},${r1(y)}`).join(" ")}`).join("")}`;

export interface Road {
  w: number;
  h: number;
  d: string;
  /** The start, then the four quarters' stops. */
  stops: { x: number; y: number }[];
  /** The point a share of the way there (0 to 1) and how far along the line it is. */
  at: (share: number) => { x: number; y: number; length: number };
  arrows: { length: number; x: number; y: number; angle: number }[];
}

const STEPS = 60;
const ARROW_EVERY = 26;

export function roadFor(layout: RoadLayout): Road {
  const { w, h, way, stops } = WAYS[layout];
  const line: { x: number; y: number; length: number }[] = [{ x: way[0]![0], y: way[0]![1], length: 0 }];
  curveThrough(way).forEach(([p1, p2, p3], i) => {
    const p0 = way[i]!;
    for (let s = 1; s <= STEPS; s++) {
      const t = s / STEPS, u = 1 - t;
      const on = (k: 0 | 1) => u ** 3 * p0[k] + 3 * u * u * t * p1[k] + 3 * u * t * t * p2[k] + t ** 3 * p3[k];
      const before = line.at(-1)!, x = on(0), y = on(1);
      line.push({ x, y, length: before.length + Math.hypot(x - before.x, y - before.y) });
    }
  });
  const along = (length: number) => {
    const i = Math.max(1, line.findIndex((p) => p.length >= length));
    const a = line[i - 1]!, b = line[i]!;
    const t = Math.min(1, Math.max(0, (length - a.length) / (b.length - a.length)));
    return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, length: a.length + (b.length - a.length) * t };
  };
  const stopLengths = stops.map((i) => line[i * STEPS]!.length);
  const arrows: Road["arrows"] = [];
  for (let length = ARROW_EVERY; length < line.at(-1)!.length - ARROW_EVERY / 2; length += ARROW_EVERY) {
    // None under a stop.
    if (stopLengths.some((s) => Math.abs(s - length) < 21)) continue;
    const a = along(length - 2), b = along(length + 2), p = along(length);
    arrows.push({ length, x: p.x, y: p.y, angle: Math.atan2(b.y - a.y, b.x - a.x) });
  }
  return {
    w, h, d: pathThrough(way), arrows,
    stops: stops.map((i) => ({ x: way[i]![0], y: way[i]![1] })),
    at: (share) => {
      const s = Math.min(1, Math.max(0, share)) * 4, leg = Math.min(3, Math.floor(s));
      return along(stopLengths[leg]! + (stopLengths[leg + 1]! - stopLengths[leg]!) * (s - leg));
    },
  };
}
