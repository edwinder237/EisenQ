import { describe, expect, it } from "vitest";
import {
  bestSlot, columns, compareTasks, draftPlan, dueLabel, eventSpan, freeSlots, isLate, isLeftover, isListed, isOverdue,
  linesOf, monthGrid, planPatch, plannedLabel, plannedStart, restorePatch, shortMinutes, slotReason, unplanPatch, weekOf,
  type Busy, type PlannerTask,
} from "~/lib/planner-view";

// Tests run in UTC, so local time and the ISO strings agree.
const now = new Date("2026-12-23T10:10:00Z"); // a Wednesday
const day = new Date("2026-12-23T00:00:00Z");
let n = 0;
const task = (over: Partial<PlannerTask> = {}): PlannerTask => ({
  _id: `t${++n}`, title: `Task ${n}`, quadrant: "important-not-urgent", status: "pending", createdAt: "2026-12-01T09:00:00Z", ...over,
});
const busy = (from: string, to: string, title = "Meeting"): Busy => ({
  start: new Date(`2026-12-23T${from}:00Z`).getTime(), end: new Date(`2026-12-23T${to}:00Z`).getTime(), title,
});
const times = (slots: { start: Date }[]) => slots.map((s) => s.start.toISOString().slice(11, 16));

describe("planned and due are two dates", () => {
  it("reads plannedAt, and leaves a plain due date unplanned", () => {
    expect(plannedStart(task({ plannedAt: "2026-12-24T14:00:00Z", dueDate: "2026-12-30T09:00:00Z" }))?.toISOString()).toBe("2026-12-24T14:00:00.000Z");
    expect(plannedStart(task({ dueDate: "2026-12-30T09:00:00Z" }))).toBeNull();
  });
  it("counts what the dashboard's calendar scheduled as planned, but never a deadline set here", () => {
    const scheduled = task({ dueDate: "2026-12-24T14:30:00Z", duration: 45 });
    expect(plannedStart(scheduled)?.toISOString()).toBe("2026-12-24T14:30:00.000Z");
    expect(plannedStart({ ...scheduled, dueHasTime: false })).toBeNull();
    expect(plannedStart({ ...scheduled, dueHasTime: true })).toBeNull();
  });
  it("plans without touching the deadline", () => {
    const at = new Date("2026-12-24T14:00:00Z");
    expect(planPatch(task({ dueDate: "2026-12-30T09:00:00Z" }), at)).toEqual({ plannedAt: at.toISOString() });
    expect(unplanPatch(task({ plannedAt: at.toISOString() }))).toEqual({ plannedAt: null });
  });
  it("moves, unplans and restores a dashboard-scheduled task in place", () => {
    const t = task({ dueDate: "2026-12-24T14:30:00Z", duration: 45 });
    const at = new Date("2026-12-25T09:00:00Z");
    expect(planPatch(t, at)).toEqual({ dueDate: at.toISOString() });
    expect(unplanPatch(t)).toEqual({ dueHasTime: false });
    expect(restorePatch(t)).toEqual({ dueDate: t.dueDate });
    expect(restorePatch(task())).toEqual({ plannedAt: null });
  });
});

describe("words", () => {
  it("says when it is due, with a time only when one was chosen", () => {
    expect(dueLabel(task({ dueDate: "2026-12-23T09:00:00Z" }), now)).toBe("Due today");
    expect(dueLabel(task({ dueDate: "2026-12-24T12:00:00Z" }), now)).toBe("Due tomorrow");
    expect(dueLabel(task({ dueDate: "2026-12-24T12:00:00Z", dueHasTime: true }), now)).toBe("Due tomorrow, 12 PM");
    expect(dueLabel(task({ dueDate: "2026-12-30T15:30:00Z" }), now)).toBe("Due Dec 30, 3:30 PM");
    expect(dueLabel(task({ dueDate: "2027-01-04T09:00:00Z" }), now)).toBe("Due Jan 4, 2027");
    expect(dueLabel(task({ dueDate: "2026-12-22T09:00:00Z" }), now)).toBe("1 day late");
    expect(dueLabel(task({ dueDate: "2026-12-20T09:00:00Z" }), now)).toBe("3 days late");
    expect(dueLabel(task({ dueDate: "2026-12-20T09:00:00Z", status: "completed" }), now)).toBe("Due Dec 20");
  });
  it("is late from the next day, not from the hour", () => {
    expect(isLate(task({ dueDate: "2026-12-23T09:00:00Z" }), now)).toBe(false);
    expect(isLate(task({ dueDate: "2026-12-22T23:00:00Z" }), now)).toBe(true);
  });
  it("names planned times and durations", () => {
    expect(plannedLabel(new Date("2026-12-23T16:00:00Z"), now)).toBe("Today 4 PM");
    expect(plannedLabel(new Date("2026-12-24T09:30:00Z"), now)).toBe("Tomorrow 9:30 AM");
    expect(plannedLabel(new Date("2026-12-26T09:00:00Z"), now)).toBe("Sat 9 AM");
    expect(plannedLabel(new Date("2027-01-12T16:00:00Z"), now)).toBe("Jan 12, 4 PM");
    expect([45, 60, 90, 125].map(shortMinutes)).toEqual(["45 min", "1h", "1h30", "2h05"]);
  });
  it("splits a pasted list", () => {
    expect(linesOf("- Pack\n2) Book the call\n\n  • Send [draft]\n- [ ] Pay\n3 eggs")).toEqual(["Pack", "Book the call", "Send [draft]", "Pay", "3 eggs"]);
  });
});

describe("lists", () => {
  it("lists open tasks and what was finished today, not a routine run with no time", () => {
    expect(isListed(task(), now)).toBe(true);
    expect(isListed(task({ status: "completed", completedAt: "2026-12-23T08:00:00Z" }), now)).toBe(true);
    expect(isListed(task({ status: "completed", completedAt: "2026-12-22T08:00:00Z" }), now)).toBe(false);
    expect(isListed(task({ status: "completed" }), now)).toBe(false);
    expect(isListed(task({ routineRef: {} }), now)).toBe(false);
    expect(isListed(task({ routineRef: {}, plannedAt: "2026-12-23T12:00:00Z" }), now)).toBe(true);
  });
  it("orders late, soon, undated by hand, then done", () => {
    const late = task({ dueDate: "2026-12-20T09:00:00Z" });
    const soon = task({ dueDate: "2026-12-28T09:00:00Z" });
    const second = task({ sortOrder: 2 });
    const first = task({ sortOrder: 1 });
    const loose = task();
    const done = task({ status: "completed", dueDate: "2026-12-01T09:00:00Z" });
    expect([done, loose, second, soon, first, late].sort(compareTasks)).toEqual([late, soon, first, second, loose, done]);
  });
  it("finds what was planned and not done", () => {
    const y = task({ plannedAt: "2026-12-22T15:00:00Z" });
    const older = task({ plannedAt: "2026-12-20T15:00:00Z" });
    expect(isLeftover(y, now)).toBe(true);
    expect(isLeftover(task({ plannedAt: "2026-12-23T08:00:00Z" }), now)).toBe(false);
    expect(isLeftover({ ...y, status: "completed" }, now)).toBe(false);
    expect(isOverdue(y, now)).toBe(true);
    // Past its due date with no time yet: overdue. Once it has a time ahead, it isn't.
    expect(isOverdue(task({ dueDate: "2026-12-21T14:00:00Z" }), now)).toBe(true);
    expect(isOverdue(task({ dueDate: "2026-12-21T14:00:00Z", plannedAt: "2026-12-24T15:00:00Z" }), now)).toBe(false);
    expect(isOverdue(task({ dueDate: "2026-12-24T14:00:00Z" }), now)).toBe(false);
    expect(isOverdue(task({ dueDate: "2026-12-21T14:00:00Z", quadrant: "not-urgent-not-important" }), now)).toBe(false);
    expect(isOverdue(older, now)).toBe(true);
  });
});

describe("free times", () => {
  it("offers whole hours, the free half of a part-busy one, and nothing past", () => {
    const slots = freeSlots(day, 8, 15, [busy("11:00", "11:30"), busy("13:00", "14:00")], 30, now);
    expect(times(slots)).toEqual(["10:30", "11:30", "12:00", "14:00"]);
    expect(slots.map((s) => s.minutes)).toEqual([30, 30, 60, 60]);
  });
  it("only offers a time the task fits in", () => {
    expect(times(freeSlots(day, 10, 17, [busy("12:00", "13:00"), busy("14:00", "15:00")], 120, now))).toEqual(["15:00", "16:00"]);
  });
  it("suggests a time in a normal day and says why", () => {
    const blocks = [busy("10:00", "11:00", "Standup"), busy("13:00", "14:00", "Lunch")];
    const best = bestSlot(freeSlots(day, 8, 20, blocks, 60, now), 60)!;
    expect(times([best])).toEqual(["11:00"]);
    expect(slotReason(best, blocks)).toBe("Right after Standup");
    expect(slotReason({ start: new Date("2026-12-23T12:00:00Z"), minutes: 60 }, blocks)).toBe("Free until 1 PM");
    const evening = new Date("2026-12-23T18:20:00Z");
    expect(times([bestSlot(freeSlots(day, 8, 22, [], 60, evening), 60)!])).toEqual(["18:30"]);
  });
});

describe("the calendar", () => {
  it("starts weeks on Monday and covers whole months", () => {
    expect(weekOf(now).map((d) => d.getDate())).toEqual([21, 22, 23, 24, 25, 26, 27]);
    const grid = monthGrid(now);
    expect(grid).toHaveLength(35);
    expect(grid[0]!.toISOString().slice(0, 10)).toBe("2026-11-30");
    expect(monthGrid(new Date("2026-02-10T00:00:00Z"))).toHaveLength(35);
  });
  it("keeps a feed's all-day event on its own day", () => {
    const e = { id: "e", title: "Holiday", calendar: "Work", allDay: true, start: "2026-12-25T00:00:00.000Z", end: "2026-12-26T00:00:00.000Z" };
    expect(eventSpan(e).start.getDate()).toBe(25);
    expect(eventSpan({ ...e, end: e.start }).end.getDate()).toBe(26);
  });
  it("puts overlapping blocks side by side", () => {
    const placed = columns([busy("9:00".padStart(5, "0"), "11:00", "a"), busy("10:00", "12:00", "b"), busy("11:00", "11:30", "c"), busy("13:00", "14:00", "d")]);
    expect(placed.map((p) => [p.title, p.col, p.cols])).toEqual([["a", 0, 2], ["b", 1, 2], ["c", 0, 2], ["d", 0, 1]]);
  });
});

describe("plan my day", () => {
  const free = () => [] as Busy[];
  it("drafts three, leftovers and late ones first, around what's there", () => {
    const plain = task();
    const late = task({ dueDate: "2026-12-20T09:00:00Z" });
    const left = task({ plannedAt: "2026-12-22T15:00:00Z", duration: 30 });
    const urgent = task({ quadrant: "urgent-important" });
    const handOff = task({ quadrant: "urgent-not-important", dueDate: "2026-12-23T09:00:00Z" });
    const planned = task({ plannedAt: "2026-12-23T15:00:00Z" });
    const draft = draftPlan([plain, late, left, urgent, handOff, planned], [day], () => [busy("11:00", "12:00")], now);
    expect([...draft].map(([id, at]) => [id, at.toISOString().slice(11, 16)])).toEqual([[left._id, "10:30"], [late._id, "12:00"], [urgent._id, "13:00"]]);
  });
  it("spreads a week two a day, leaves the weekend free and skips days gone by", () => {
    const tasks = Array.from({ length: 9 }, () => task());
    const draft = draftPlan(tasks, weekOf(now), free, now);
    expect([...draft.values()].map((d) => d.getDate())).toEqual([23, 23, 24, 24, 25, 25]);
  });
  it("drafts nothing once the day is over", () => {
    expect(draftPlan([task()], [day], free, new Date("2026-12-23T19:00:00Z")).size).toBe(0);
  });
});
