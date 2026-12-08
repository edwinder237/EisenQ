// Task Planning's calendar, when Socle's Availability is connected.
//
// Socle says when the person is busy, from their Google calendars, and never
// what the event is: no title, no place. A calendar feed (iCal), when the
// person has added one, does say what it is. So Socle's busy time is the base,
// and a feed's events are the detail on top: where a feed's timed event already
// covers a stretch Socle calls busy, only the event is shown, and the rest of
// Socle's busy time is shown as "Busy".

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

/** What POST /api/socle/availability/busy answers. */
export interface BusyAnswer {
  from: string;
  to: string;
  /** False when Socle can't tell for some of it. */
  known: boolean;
  /** Busy time, and the stretches Socle can't tell about (their reason starts with "unknown"). */
  busy: BusyBlock[];
  lastReadAt: string | null;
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

/**
 * Socle's busy time as events for Task Planning, less what the feeds' timed
 * events already cover. A stretch Socle can't tell about is drawn too, as
 * "Can't tell": it is never left looking free. Busy time that fills whole days becomes an all-day
 * event that takes the day. A feed's all-day events take nothing out: they
 * sit in the all-day strip and say nothing about the hours.
 */
export function busyEvents(busy: BusyBlock[], feedEvents: PlannerEvent[]): PlannerEvent[] {
  const covered = feedEvents
    .filter((event) => !event.allDay)
    .map((event): [number, number] => [new Date(event.start).getTime(), new Date(event.end).getTime()])
    .filter(([from, to]) => to > from);
  const out: PlannerEvent[] = [];
  for (const block of busy) {
    const start = new Date(block.start).getTime();
    const end = new Date(block.end).getTime();
    if (!(end > start)) continue;
    const calendar = block.calendar ? `Calendar ${block.calendar} · Socle` : "Socle";
    const title = titleOf(block.reason);
    if (atMidnight(start) && atMidnight(end)) {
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
    // What's left of the block once the feeds' events are taken out.
    let pieces: [number, number][] = [[start, end]];
    for (const [from, to] of covered) {
      pieces = pieces.flatMap(([s, e]): [number, number][] => {
        if (to <= s || from >= e) return [[s, e]];
        const left: [number, number][] = [];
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
    ...(state.answer.known
      ? [hasFeeds ? "event names come from your calendar feeds" : "Socle gives busy time only, never an event's name"]
      : []),
  ].join(" · ");
}
