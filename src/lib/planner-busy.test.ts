import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { busyEvents, busyNote, cantTellAt, type BusyAnswer, type BusyBlock, type PlannerEvent } from "~/lib/planner-busy";

// Task Planning's calendar with Socle connected. Made-up times only, built in
// the machine's own zone so the test reads the same anywhere.

const at = (day: number, hour = 0, minute = 0) => new Date(2030, 0, day, hour, minute);
const iso = (day: number, hour = 0, minute = 0) => at(day, hour, minute).toISOString();
const busy = (start: string, end: string, calendar: 1 | 2 | null = 1, reason = "busy"): BusyBlock => ({ start, end, reason, calendar });
const feed = (title: string, start: string, end: string, allDay = false): PlannerEvent => ({
  id: title,
  title,
  start,
  end,
  allDay,
  calendar: "Made-up feed",
});
const spans = (events: PlannerEvent[]) => events.map((event) => [event.title, event.start, event.end]);

describe("Socle's busy time on the grid", () => {
  it("is a block called Busy, with the calendar's number and never a name", () => {
    expect(busyEvents([busy(iso(7, 10), iso(7, 12), 2)], [])).toEqual([
      { id: expect.stringContaining("socle-") as string, title: "Busy", start: iso(7, 10), end: iso(7, 12), allDay: false, calendar: "Calendar 2 · Socle" },
    ]);
    expect(busyEvents([busy(iso(7, 10), iso(7, 12), null, "time_off")], [])[0]).toMatchObject({ title: "Time off", calendar: "Socle" });
  });

  it("gives way to a feed's event over the same time: the event is the detail", () => {
    const meeting = feed("Made-up meeting", iso(7, 10), iso(7, 12));
    expect(busyEvents([busy(iso(7, 10), iso(7, 12))], [meeting])).toEqual([]);
  });

  it("keeps the part no feed event covers", () => {
    const meeting = feed("Made-up meeting", iso(7, 10), iso(7, 11));
    expect(spans(busyEvents([busy(iso(7, 9), iso(7, 13))], [meeting]))).toEqual([
      ["Busy", iso(7, 9), iso(7, 10)],
      ["Busy", iso(7, 11), iso(7, 13)],
    ]);
  });

  it("drops a leftover of a few minutes", () => {
    const meeting = feed("Made-up meeting", iso(7, 10, 2), iso(7, 12));
    expect(busyEvents([busy(iso(7, 10), iso(7, 12))], [meeting])).toEqual([]);
  });

  it("isn't taken out by a feed's all-day event, which says nothing about the hours", () => {
    const budget = feed("Made-up reminder", "2030-01-07T00:00:00.000Z", "2030-01-08T00:00:00.000Z", true);
    expect(spans(busyEvents([busy(iso(7, 10), iso(7, 12))], [budget]))).toEqual([["Busy", iso(7, 10), iso(7, 12)]]);
  });

  it("takes the whole day when it fills it, and doesn't touch the day after", () => {
    const [event, ...rest] = busyEvents([busy(iso(12), iso(13), 2)], [feed("Made-up meeting", iso(12, 9), iso(12, 10))]);
    expect(rest).toEqual([]);
    expect(event).toMatchObject({ title: "Busy all day", allDay: true, blocks: true, calendar: "Calendar 2 · Socle", start: iso(12) });
    expect(new Date(event!.end).getTime()).toBe(at(13).getTime() - 1000);
  });

  it("draws what Socle can't tell about as Can't tell, never as free", () => {
    expect(busyEvents([busy(iso(7, 9), iso(7, 17), 2, "unknown_calendar_disconnected")], [])[0]).toMatchObject({
      title: "Can't tell",
      calendar: "Calendar 2 · Socle",
    });
  });

  it("ignores a block that ends before it starts", () => {
    expect(busyEvents([busy(iso(7, 12), iso(7, 10))], [])).toEqual([]);
  });
});

describe("whether a time can be called free", () => {
  const answer: BusyAnswer = {
    from: iso(7, 9),
    to: iso(20, 9),
    known: false,
    busy: [busy(iso(8, 9), iso(8, 17), 2, "unknown_calendar_stale"), busy(iso(9, 9), iso(9, 10))],
    lastReadAt: null,
  };

  it("can, inside what Socle answered for", () => {
    expect(cantTellAt(answer, at(7, 14))).toBeNull();
    expect(cantTellAt(answer, at(9, 9, 30))).toBeNull();
    // The half hour Socle was asked in.
    expect(cantTellAt(answer, at(7, 8, 30))).toBeNull();
  });

  it("can't where Socle can't tell, past what it knows, before its answer, or without an answer", () => {
    expect(cantTellAt(answer, at(8, 12))).toBe("Socle can't tell here");
    expect(cantTellAt(answer, at(20, 9))).toBe("Socle doesn't know this far ahead");
    expect(cantTellAt(answer, at(7, 6))).toBe("Earlier than Socle's answer");
    expect(cantTellAt(null, at(7, 14))).toBe("Socle's busy time isn't showing");
  });
});

describe("the line under Task Planning's date", () => {
  const answer: BusyAnswer = { from: iso(7, 9), to: iso(20, 9), known: true, busy: [], lastReadAt: iso(7, 8, 5) };

  it("says where the busy time comes from, how far it goes and when the calendars were last read", () => {
    const note = busyNote({ answer, trouble: null, loading: false }, false);
    expect(note).toContain("Busy time from Socle, up to Sun 20 Jan");
    expect(note).toContain("calendars last read Mon 7 Jan, 08:05");
    expect(note).toContain("never an event's name");
    expect(busyNote({ answer, trouble: null, loading: false }, true)).toContain("event names come from your calendar feeds");
  });

  it("says so when Socle can't tell, is being asked, or couldn't be asked", () => {
    expect(busyNote({ answer: { ...answer, known: false }, trouble: null, loading: false }, false)).toContain("Socle can't tell for some of this");
    expect(busyNote({ answer: null, trouble: null, loading: true }, false)).toBe("Asking Socle for your busy time…");
    expect(busyNote({ answer: null, trouble: "Socle can't be reached right now. Try again in a minute.", loading: false }, false)).toBe(
      "Busy time from Socle isn't showing. Socle can't be reached right now. Try again in a minute.",
    );
  });
});

describe("asking Socle from Task Planning", () => {
  const hook = readFileSync("src/hooks/useSocleBusy.ts", "utf8");
  const page = readFileSync("src/app/dashboard/page.tsx", "utf8");

  it("happens when Task Planning opens or the person asks again: no timer, and an hour between asks", () => {
    expect(hook).not.toMatch(/setInterval|setTimeout|visibilitychange|addEventListener/);
    expect(hook).toContain("Date.now() - askedAt.current >= BUSY_FRESH_MS");
    expect(page).toContain("useSocleBusy(isCalendarDrawerOpen, socleOffer.connected)");
  });

  it("keeps the answer in the page's memory only", () => {
    expect(hook).not.toMatch(/localStorage|sessionStorage|document\.cookie|indexedDB/);
    expect(hook.match(/fetch\(/g)).toHaveLength(1);
    expect(hook).toContain('fetch("/api/socle/availability/busy", { method: "POST" })');
  });

  it("goes to no other part of the page than Task Planning's own views", () => {
    const uses = page.split("\n").filter((line) => /socleBusy|plannerEvents|plannerCantTell/.test(line));
    expect(uses.join("\n")).not.toMatch(/fetch\(|JSON\.stringify|toast|console\./);
  });
});
