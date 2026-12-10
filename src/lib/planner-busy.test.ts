import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { busyEvents, busyNote, cantTellAt, socleEventsOn, type BusyAnswer, type BusyBlock, type NamedEvent, type PlannerEvent } from "~/lib/planner-busy";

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
const named = (title: string, start: string, end: string): NamedEvent => ({ title, start, end, allDay: false });
/** An all-day event as Socle dates it: its first day, and the day after its last. */
const namedDays = (title: string, first: number, after: number): NamedEvent => ({
  title,
  start: `2030-01-${String(first).padStart(2, "0")}`,
  end: `2030-01-${String(after).padStart(2, "0")}`,
  allDay: true,
});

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

describe("event names from Socle, for a calendar where they're on", () => {
  it("show in place of Busy, and the rest of the busy time stays Busy", () => {
    const events = busyEvents([busy(iso(7, 9), iso(7, 13))], [], [named("Made-up clinic visit", iso(7, 10), iso(7, 11))]);
    expect(spans(events)).toEqual([
      ["Made-up clinic visit", iso(7, 10), iso(7, 11)],
      ["Busy", iso(7, 9), iso(7, 10)],
      ["Busy", iso(7, 11), iso(7, 13)],
    ]);
    expect(events[0]).toMatchObject({ allDay: false, calendar: "Socle" });
    expect(events[0]).not.toHaveProperty("blocks");
  });

  it("leave nothing called Busy when every event behind the busy time has a name", () => {
    const events = busyEvents(
      [busy(iso(7, 10), iso(7, 12))],
      [],
      [named("Made-up clinic visit", iso(7, 10), iso(7, 11)), named("Quarterly planning", iso(7, 11), iso(7, 12))],
    );
    expect(events.map((event) => event.title)).toEqual(["Made-up clinic visit", "Quarterly planning"]);
  });

  it("name an all-day event, which takes the day as Busy all day did", () => {
    const events = busyEvents([busy(iso(12), iso(13), 2)], [], [namedDays("Day off", 12, 13)]);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ title: "Day off", allDay: true, blocks: true, start: iso(12) });
    expect(new Date(events[0]!.end).getTime()).toBe(at(13).getTime() - 1000);
  });

  it("keep Busy all day for the days no named event covers", () => {
    const events = busyEvents([busy(iso(12), iso(14), 2)], [], [namedDays("Day off", 12, 13)]);
    expect(events.map((event) => event.title)).toEqual(["Day off", "Busy all day"]);
    // Two named days in a row cover a two-day stretch.
    const both = busyEvents([busy(iso(12), iso(14), 2)], [], [namedDays("Day off", 12, 13), namedDays("Made-up trip", 13, 14)]);
    expect(both.map((event) => event.title)).toEqual(["Day off", "Made-up trip"]);
  });

  it("show once an event a feed already shows, with the same name over the same time", () => {
    const meeting = feed("Quarterly planning", iso(7, 10), iso(7, 11));
    expect(busyEvents([busy(iso(7, 10), iso(7, 11))], [meeting], [named("quarterly planning ", iso(7, 10), iso(7, 11))])).toEqual([]);
    // Another name at the same time is another event.
    expect(busyEvents([busy(iso(7, 10), iso(7, 11))], [meeting], [named("Made-up clinic visit", iso(7, 10), iso(7, 11))])).toHaveLength(1);
  });

  it("are shown as the text Socle sent, cut at 200 characters, and an event with no usable time is left out", () => {
    const html = '<a href="https://example.com">Made-up</a>';
    const events = busyEvents(
      [],
      [],
      [named(html, iso(7, 10), iso(7, 11)), named("x".repeat(300), iso(7, 12), iso(7, 13)), named("Made-up", "not a time", iso(7, 11)), namedDays("Made-up", 13, 13)],
    );
    expect(events.map((event) => event.title)).toEqual([html, "x".repeat(200)]);
    expect(Object.keys(events[0]!).sort()).toEqual(["allDay", "calendar", "end", "id", "start", "title"]);
  });

  it("change nothing when Socle sent none", () => {
    expect(busyEvents([busy(iso(7, 10), iso(7, 12))], [], [])).toEqual(busyEvents([busy(iso(7, 10), iso(7, 12))], []));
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
    expect(note).toContain("event names are off: turn them on for a calendar in Settings, under Availability");
    expect(busyNote({ answer, trouble: null, loading: false }, true)).toContain("event names come from your calendar feeds");
  });

  it("says where the names come from, and when they couldn't be read, without ever quoting one", () => {
    const names = { events: [named("Made-up clinic visit", iso(7, 10), iso(7, 11))], calendarsNotRead: 0 };
    const note = (extra: Partial<BusyAnswer>, feeds = false) => busyNote({ answer: { ...answer, ...extra }, trouble: null, loading: false }, feeds);
    expect(note({ names, namesAsked: true })).toContain("event names come from Socle");
    expect(note({ names, namesAsked: true }, true)).toContain("event names come from Socle and your calendar feeds");
    expect(note({ names: { events: [], calendarsNotRead: 1 }, namesAsked: true })).toContain(`event names couldn't be read for 1 calendar, which shows as "Busy"`);
    expect(note({ names: null, namesAsked: true })).toContain("event names couldn't be read this time");
    expect(note({ names: { events: [], calendarsNotRead: 0 }, namesAsked: true })).toContain("event names are off");
    expect(note({ names, namesAsked: true })).not.toContain("clinic");
  });

  it("says so when Socle can't tell, is being asked, or couldn't be asked", () => {
    expect(busyNote({ answer: { ...answer, known: false }, trouble: null, loading: false }, false)).toContain("Socle can't tell for some of this");
    expect(busyNote({ answer: null, trouble: null, loading: true }, false)).toBe("Asking Socle for your busy time…");
    expect(busyNote({ answer: null, trouble: "Socle can't be reached right now. Try again in a minute.", loading: false }, false)).toBe(
      "Busy time from Socle isn't showing. Socle can't be reached right now. Try again in a minute.",
    );
  });
});

describe("Today's schedule, from Socle", () => {
  const today = at(10, 9, 30);

  it("shows today's busy time and named events, and nothing from another day", () => {
    const answer = {
      busy: [busy(iso(10, 9, 30), iso(10, 11)), busy(iso(10, 14), iso(10, 15), 2), busy(iso(11, 9), iso(11, 10))],
      names: { events: [named("Made-up dentist", iso(10, 14), iso(10, 15))], calendarsNotRead: 0 },
    };
    expect(spans(socleEventsOn(answer, [], today))).toEqual([
      ["Busy", iso(10, 9, 30), iso(10, 11)],
      ["Made-up dentist", iso(10, 14), iso(10, 15)],
    ]);
  });

  it("shows a busy day as all day, and what Socle can't tell about as \"Can't tell\", never as free time", () => {
    const answer = { busy: [busy(iso(10), iso(11), 1), busy(iso(10, 16), iso(10, 18), null, "unknown")] };
    const events = socleEventsOn(answer, [], today);
    expect(events.map((event) => [event.title, event.allDay])).toEqual([
      ["Busy all day", true],
      ["Can't tell", false],
    ]);
  });

  it("doesn't show an event twice when a calendar feed already has it", () => {
    const answer = {
      busy: [busy(iso(10, 13), iso(10, 14))],
      names: { events: [named("Made-up lunch", iso(10, 13), iso(10, 14))], calendarsNotRead: 0 },
    };
    expect(socleEventsOn(answer, [feed("Made-up lunch", iso(10, 13), iso(10, 14))], today)).toEqual([]);
  });

  it("shows \"Busy\" where names aren't on or couldn't be read", () => {
    expect(spans(socleEventsOn({ busy: [busy(iso(10, 13), iso(10, 14))], names: null }, [], today))).toEqual([["Busy", iso(10, 13), iso(10, 14)]]);
  });
});

describe("asking Socle from Task Planning", () => {
  const hook = readFileSync("src/hooks/useSocleBusy.ts", "utf8");
  const page = readFileSync("src/app/dashboard/page.tsx", "utf8");

  it("happens when the dashboard opens, Task Planning opens, or the person acts: no timer, and an hour between asks", () => {
    expect(hook).not.toMatch(/setInterval|setTimeout|visibilitychange|addEventListener/);
    expect(hook).toContain("Date.now() - askedAt.current >= BUSY_FRESH_MS");
    expect(page).toContain("useSocleBusy(true, socleOffer.connected, isCalendarDrawerOpen)");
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

  it("shows an event's name as text only: never as HTML or a link", () => {
    const grid = readFileSync("src/components/PlanningGrid.tsx", "utf8");
    for (const source of [grid, page]) expect(source).not.toContain("dangerouslySetInnerHTML");
    expect(readFileSync("src/lib/planner-busy.ts", "utf8")).not.toMatch(/console\.|fetch\(|localStorage|sessionStorage/);
  });

  it("drops what the page holds at once when a calendar's names are turned on or off", () => {
    expect(page).toContain("onNamesChange={socleBusy.forget}");
    const forget = hook.slice(hook.indexOf("const forget = useCallback"), hook.indexOf("return { answer"));
    expect(forget).toContain("setAnswer(null)");
    expect(forget).toContain("askedAt.current = 0");
    // Then asks again, for Today's schedule.
    expect(forget).toContain("setDropped(");
  });
});
