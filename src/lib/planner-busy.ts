// Task Planning's calendar, when Socle's Availability is connected.
//
// Socle says when the person is busy, from their Google calendars. That busy
// time is the base. What an event is called comes on top of it, from two
// places, and where a named event covers a stretch Socle calls busy, only the
// named event is shown; the rest of Socle's busy time is shown as "Busy":
// - Socle itself, for a calendar whose event names the person turned on
//   (edwinder237/socle#317): a name, a start, an end, all day or not.
// - A calendar feed (iCal), when the person has added one.
//
// A name from Socle lives in the open page's memory, shown as plain text in
// Task Planning and on the dashboard's "Today's schedule", and nowhere else.
// Nothing here stores, logs or sends one.

import { format } from "date-fns";

export interface PlannerEvent {
  id: string;
  title: string;
  start: string;
  end: string;
  allDay: boolean;
  calendar: string;
  location?: string;
  /** An all-day event that takes the day: nothing in it is offered as free. */
  blocks?: boolean;
}

export interface BusyBlock {
  start: string;
  end: string;
  reason: string;
  /** 1 or 2 when one of the person's connected calendars is behind it. */
  calendar: 1 | 2 | null;
}

/** An event's name from Socle. Timed: instants. All day: dates (YYYY-MM-DD), the end the day after the last. */
export interface NamedEvent {
  title: string;
  start: string;
  end: string;
  allDay: boolean;
}

/** What POST /api/socle/availability/busy answers. */
export interface BusyAnswer {
  from: string;
  to: string;
  /** False when Socle can't tell for some of it. */
  known: boolean;
  /** Busy time, and the stretches Socle can't tell about (their reason starts with "unknown"). */
  busy: BusyBlock[];
  lastReadAt: string | null;
  /** Null when EisenQ didn't ask for names or Socle couldn't answer: the busy time shows as "Busy". */
  names?: { events: NamedEvent[]; calendarsNotRead: number } | null;
  /** Whether EisenQ asked Socle for names at all. */
  namesAsked?: boolean;
}

const MINUTE = 60_000;
/** A leftover shorter than this is a rounding edge, not busy time worth a block. */
const SHORTEST_MS = 5 * MINUTE;
/** How long an answer is used before Task Planning asks again: Socle's guide says hourly at most. */
export const BUSY_FRESH_MS = 60 * MINUTE;

const CANT_TELL = "Can't tell";
const cantTell = (reason: string) => reason.startsWith("unknown");
const titleOf = (reason: string) => (cantTell(reason) ? CANT_TELL : reason === "time_off" ? "Time off" : "Busy");

const atMidnight = (time: number) => {
  const date = new Date(time);
  return date.getHours() === 0 && date.getMinutes() === 0;
};

const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
/** An all-day event's date, as this browser's midnight on that day. */
const midnightOf = (date: string): number | null => {
  const parts = DATE.exec(date);
  return parts ? new Date(Number(parts[1]), Number(parts[2]) - 1, Number(parts[3])).getTime() : null;
};

type Span = [number, number];

function namedSpan(event: NamedEvent): Span | null {
  if (event.allDay) {
    const from = midnightOf(event.start);
    const to = midnightOf(event.end);
    return from !== null && to !== null && to > from ? [from, to] : null;
  }
  const from = new Date(event.start).getTime();
  const to = new Date(event.end).getTime();
  return to > from ? [from, to] : null;
}

/** A feed's event: its instants, or for an all-day one (dated at midnight UTC) this browser's midnights. */
function feedSpan(event: PlannerEvent): Span | null {
  const start = new Date(event.start);
  const end = new Date(event.end);
  if (!event.allDay) return end.getTime() > start.getTime() ? [start.getTime(), end.getTime()] : null;
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) return null;
  const from = new Date(start.getUTCFullYear(), start.getUTCMonth(), start.getUTCDate()).getTime();
  const to = new Date(end.getUTCFullYear(), end.getUTCMonth(), end.getUTCDate()).getTime();
  return to > from ? [from, to] : null;
}

const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** Whether whole-day spans, taken together, cover a stretch from its first midnight to its last. */
function covers(spans: Span[], [start, end]: Span): boolean {
  let reached = start;
  for (const [from, to] of [...spans].sort((a, b) => a[0] - b[0])) {
    if (from > reached) break;
    if (to > reached) reached = to;
  }
  return reached >= end;
}

/**
 * Socle's busy time as events for Task Planning: the events Socle named,
 * then what's left of the busy time once every named event (Socle's or a
 * feed's) is taken out, as "Busy". A stretch Socle can't tell about is drawn
 * too, as "Can't tell": it is never left looking free.
 *
 * - Busy time that fills whole days becomes an all-day event that takes the
 *   day: "Busy all day", or the all-day event Socle named for it.
 * - An event a feed already shows, with the same name over the same time, is
 *   shown once, as the feed's.
 * - A feed's all-day events take nothing out: they sit in the all-day strip
 *   and say nothing about the hours.
 */
export function busyEvents(busy: BusyBlock[], feedEvents: PlannerEvent[], named: NamedEvent[] = []): PlannerEvent[] {
  const feeds = feedEvents.map((event) => ({ event, span: feedSpan(event) }));
  const covered: Span[] = feeds.flatMap(({ event, span }) => (span && !event.allDay ? [span] : []));
  const wholeDays: Span[] = [];
  const out: PlannerEvent[] = [];

  named.forEach((event, index) => {
    const span = namedSpan(event);
    if (!span) return;
    const [from, to] = span;
    const inFeed = feeds.some(
      (feed) => feed.span && feed.event.allDay === event.allDay && feed.span[0] === from && feed.span[1] === to && sameName(feed.event.title, event.title),
    );
    if (inFeed) return;
    if (event.allDay) wholeDays.push(span);
    else covered.push(span);
    out.push({
      id: `socle-name-${index}-${from}-${to}`,
      // Plain text, as Socle sends it.
      title: event.title.slice(0, 200),
      start: new Date(from).toISOString(),
      // An all-day event ends a second short of midnight, so the day after isn't touched.
      end: new Date(event.allDay ? to - 1000 : to).toISOString(),
      allDay: event.allDay,
      ...(event.allDay ? { blocks: true } : {}),
      calendar: "Socle",
    });
  });

  for (const block of busy) {
    const start = new Date(block.start).getTime();
    const end = new Date(block.end).getTime();
    if (!(end > start)) continue;
    const calendar = block.calendar ? `Calendar ${block.calendar} · Socle` : "Socle";
    const title = titleOf(block.reason);
    if (atMidnight(start) && atMidnight(end)) {
      // The named all-day event already takes these days.
      if (covers(wholeDays, [start, end])) continue;
      out.push({
        id: `socle-${start}-${end}-${block.calendar ?? 0}`,
        title: `${title} all day`,
        start: new Date(start).toISOString(),
        // A second short of midnight, so the day after isn't touched.
        end: new Date(end - 1000).toISOString(),
        allDay: true,
        blocks: true,
        calendar,
      });
      continue;
    }
    // What's left of the block once the named events are taken out.
    let pieces: Span[] = [[start, end]];
    for (const [from, to] of covered) {
      pieces = pieces.flatMap(([s, e]): Span[] => {
        if (to <= s || from >= e) return [[s, e]];
        const left: Span[] = [];
        if (from > s) left.push([s, from]);
        if (to < e) left.push([to, e]);
        return left;
      });
    }
    for (const [s, e] of pieces) {
      if (e - s < SHORTEST_MS) continue;
      out.push({
        id: `socle-${s}-${e}-${block.calendar ?? 0}`,
        title,
        start: new Date(s).toISOString(),
        end: new Date(e).toISOString(),
        allDay: false,
        calendar,
      });
    }
  }
  return out;
}

/**
 * Socle's events for one day, for "Today's schedule": the same events Task
 * Planning shows (names where they're on, "Busy" otherwise, "Can't tell"
 * where Socle can't tell), cut to those that touch that day. Socle is asked
 * from now on, so what already ended today isn't there.
 */
export function socleEventsOn(answer: Pick<BusyAnswer, "busy" | "names">, feedEvents: PlannerEvent[], day: Date): PlannerEvent[] {
  const dayStart = new Date(day.getFullYear(), day.getMonth(), day.getDate()).getTime();
  const dayEnd = new Date(day.getFullYear(), day.getMonth(), day.getDate() + 1).getTime();
  return busyEvents(answer.busy, feedEvents, answer.names?.events ?? [])
    .filter((event) => new Date(event.start).getTime() < dayEnd && new Date(event.end).getTime() > dayStart)
    .sort((a, b) => new Date(a.start).getTime() - new Date(b.start).getTime());
}

/**
 * Why a time on the grid can't be called free on Socle's word, or null when it
 * can: Socle wasn't heard from, couldn't tell, or wasn't asked about that time.
 */
export function cantTellAt(answer: Pick<BusyAnswer, "from" | "to" | "busy"> | null, at: Date): string | null {
  if (!answer) return "Socle's busy time isn't showing";
  const time = at.getTime();
  if (time >= new Date(answer.to).getTime()) return "Socle doesn't know this far ahead";
  // The slot that holds the moment Socle was asked is still Socle's to answer.
  if (time < new Date(answer.from).getTime() - 60 * MINUTE) return "Earlier than Socle's answer";
  const unsure = answer.busy.some(
    (block) => cantTell(block.reason) && new Date(block.start).getTime() <= time && time < new Date(block.end).getTime(),
  );
  return unsure ? "Socle can't tell here" : null;
}

const dayTime = (iso: string) => format(new Date(iso), "EEE d MMM, HH:mm");

/** Where the names on the grid come from, or why there are none. Never a name itself. */
function namesNote(answer: BusyAnswer, hasFeeds: boolean): string {
  const feeds = hasFeeds ? "event names come from your calendar feeds" : null;
  if (answer.namesAsked && !answer.names) return feeds ?? "event names couldn't be read this time, so busy time shows as \"Busy\"";
  const notRead = answer.names?.calendarsNotRead ?? 0;
  if (notRead > 0) return `event names couldn't be read for ${notRead === 1 ? "1 calendar" : `${notRead} calendars`}, which shows as "Busy"`;
  if (answer.names && answer.names.events.length > 0) return hasFeeds ? "event names come from Socle and your calendar feeds" : "event names come from Socle";
  return feeds ?? "event names are off: turn them on for a calendar in Settings, under Availability";
}

/** The line under Task Planning's date: where the busy time comes from, and how far it can be trusted. */
export function busyNote(
  state: { answer: BusyAnswer | null; trouble: string | null; loading: boolean },
  hasFeeds: boolean,
): string {
  if (state.trouble) return `Busy time from Socle isn't showing. ${state.trouble}`;
  if (!state.answer) return state.loading ? "Asking Socle for your busy time…" : "Busy time from Socle isn't showing yet.";
  return [
    ...(state.answer.known
      ? []
      : ["Socle can't tell for some of this: a calendar may need reconnecting in Settings. Nothing marked \"Can't tell\" is free"]),
    `Busy time from Socle, up to ${format(new Date(state.answer.to), "EEE d MMM")}`,
    ...(state.answer.lastReadAt ? [`calendars last read ${dayTime(state.answer.lastReadAt)}`] : []),
    ...(state.answer.known ? [namesNote(state.answer, hasFeeds)] : []),
  ].join(" · ");
}
