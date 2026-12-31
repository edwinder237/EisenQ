import { describe, expect, it } from "vitest";
import { QUARTERS, countTasks, countText, dayOfYear, goalsOfYear, quarterOf, roadFor, yearShare, yearText, yearToOpen, type YearGoal } from "./year-goals";

const goal = (id: string, quarter?: number, extra: Partial<YearGoal> = {}): YearGoal =>
  ({ _id: id, title: id, periodType: "year", periodKey: "2030", status: "active", ...(quarter ? { quarter } : {}), ...extra });
const task = (goalId: string | undefined, done = false) => ({ goalId, status: done ? "completed" as const : "pending" as const });

describe("a year's goals", () => {
  it("keeps the yearly ones of that year that weren't dropped, by quarter, with Later last", () => {
    const all = [goal("later"), goal("q3", 3), goal("q1", 1), goal("gone", 1, { status: "dropped" }), goal("other", 1, { periodKey: "2031" }), goal("month", undefined, { periodType: "month", periodKey: "2030-01" })];
    expect(goalsOfYear(all, 2030).map((g) => g._id)).toEqual(["q1", "q3", "later"]);
  });

  it("opens on this year, and in December on the next one once this one isn't in use", () => {
    const dec = new Date(2030, 11, 31), nov = new Date(2030, 10, 30);
    expect(yearToOpen([], nov)).toBe(2030);
    expect(yearToOpen([], dec)).toBe(2031);
    expect(yearToOpen([goal("later")], dec)).toBe(2031);
    expect(yearToOpen([goal("a", 4)], dec)).toBe(2030);
    expect(yearToOpen([goal("a", 4), goal("b", undefined, { periodKey: "2031" })], dec)).toBe(2031);
  });

  it("counts a goal's tasks, and says so", () => {
    const counts = countTasks([task("a", true), task("a"), task("b"), task(undefined, true)]);
    expect(counts.get("a")).toEqual({ done: 1, total: 2 });
    expect(countText(goal("a"), counts.get("a"))).toBe("1 of 2 tasks");
    expect(countText(goal("b"), counts.get("b"))).toBe("0 of 1 task");
    expect(countText(goal("c"))).toBe("No tasks yet");
    expect(countText(goal("a", 1, { status: "achieved" }), counts.get("a"))).toBe("Achieved");
  });

  it("says where the year stands", () => {
    expect(dayOfYear(2030, new Date(2030, 0, 1, 23))).toBe("Day 1 of 365");
    expect(dayOfYear(2030, new Date(2030, 11, 31))).toBe("Day 365 of 365");
    expect(dayOfYear(2028, new Date(2028, 11, 31))).toBe("Day 366 of 366");
    expect(dayOfYear(2031, new Date(2030, 11, 31))).toBe("Starts tomorrow");
    expect(dayOfYear(2031, new Date(2030, 11, 22))).toBe("Starts in 10 days");
    expect(dayOfYear(2029, new Date(2030, 0, 1))).toBe("Year over");
    expect(yearText([])).toBe("No goals yet");
    expect(yearText([goal("a"), goal("b")])).toBe("2 goals to give a quarter");
    expect(yearText([goal("a", 1, { status: "achieved" }), goal("b", 2), goal("c")])).toBe("1 of 2 goals achieved");
  });

  it("knows each date's quarter", () => {
    expect([0, 2, 3, 5, 6, 8, 9, 11].map((m) => quarterOf(new Date(2030, m, 15)))).toEqual([1, 1, 2, 2, 3, 3, 4, 4]);
    expect(QUARTERS.map((q) => q.n)).toEqual([1, 2, 3, 4]);
  });
});

describe("the way along the road", () => {
  it("moves a quarter of the way for each quarter's goals; Later doesn't move it", () => {
    const done = goal("a", 1, { status: "achieved" });
    expect(yearShare([done], new Map())).toBe(0.25);
    expect(yearShare([done, goal("b", 2), goal("c", 2), goal("d", undefined, { status: "achieved" })], new Map([["b", { done: 1, total: 2 }]]))).toBe(0.25 + 0.0625);
    expect(yearShare(QUARTERS.map((q) => goal(q.name, q.n, { status: "achieved" })), new Map())).toBe(1);
    expect(yearShare([], new Map())).toBe(0);
  });

  it.each(["wide", "side", "tall"] as const)("stops at each quarter's end on the %s road, with no arrow under a stop", (layout) => {
    const road = roadFor(layout);
    road.stops.forEach((stop, i) => {
      const here = road.at(i / 4);
      expect(here.x).toBeCloseTo(stop.x, 0);
      expect(here.y).toBeCloseTo(stop.y, 0);
      expect(road.arrows.every((a) => Math.hypot(a.x - stop.x, a.y - stop.y) > 15)).toBe(true);
      expect(stop.x > 26 && stop.x < road.w - 26 && stop.y > 26 && stop.y < road.h - 26).toBe(true);
    });
    const lengths = Array.from({ length: 21 }, (_, i) => road.at(i / 20).length);
    expect(lengths.every((l, i) => !i || l > lengths[i - 1]!)).toBe(true);
    expect(road.at(2)).toEqual(road.at(1));
  });
});
