import "server-only";
import { env } from "~/env";
import { userSettingsCollection } from "~/server/db";
import { mcpOrigin, normalizeMcpSettings } from "~/server/mcp-settings";
import {
  AVAILABILITY_SCOPES,
  CALENDAR_SOURCE_IDS,
  EVENT_NAMES_SCOPE,
  PERSON_TYPE,
  availabilityClient,
  calendarAdapterFrom,
  type AvailabilityClient,
  type AvailabilityFailure,
} from "~/server/socle-availability";
import { SocleRefreshBusy, socleConnection } from "~/server/socle-connection";
import type { SocleSession } from "~/vendor/socle-client";

// What the Availability screen does (docs/integrations/socle-availability.md),
// for the one person the beta is offered to. Each function runs on EisenQ's
// server for the signed-in person, calls Socle with their own token through
// Socle's shared client, and keeps nothing of the answer: no busy or free time, no link and no Google
// address is stored or logged. The routes under /api/socle check who is
// asking before they call these.
//
// Event names (edwinder237/socle#317): Task Planning may show the names of
// the events that make the person busy, from a calendar whose names they
// turned on. A name goes from Socle to the open page and nowhere else: it's
// never stored, logged, cached or sent to the assistant, the AI connectors, a
// notification, the digest or an export.
//
// No timers: each is called when the person opens the screen or presses a
// button, never on a schedule.

export type CalendarSlot = 1 | 2;
export const CALENDAR_SLOTS: readonly CalendarSlot[] = [1, 2];

/** "none": not set up. "waiting": set up, and the Google sign-in isn't done. "unknown": a state EisenQ doesn't know. */
export type CalendarState = "none" | "waiting" | "connected" | "disconnected" | "unknown";

export interface CalendarStatus {
  slot: CalendarSlot;
  state: CalendarState;
  /** Socle's last good read of it, in UTC, or null. */
  lastReadAt: string | null;
  /** Whether its event names are on in Socle. Null: not connected, or Socle couldn't say. */
  names: boolean | null;
}

export type TroubleCode =
  | "not-connected"
  | "sign-in-not-ready"
  | "sign-in-again"
  | "not-allowed"
  | "invalid-address"
  | "too-many-calendars"
  | "calendars-full"
  | "calendars-not-set-up"
  | "not-registered"
  | "names-not-allowed"
  | "sign-in-refused"
  | "sign-in-failed"
  | "not-listed"
  | "socle-unreachable"
  | "failed";

/** Why it didn't work. `log` is all a route may log: the status, the problem's type and Socle's request ID. */
export interface Trouble {
  kind: "trouble";
  code: TroubleCode;
  log?: { status: number; type: string; requestId?: string };
}

export interface AvailabilityStatus {
  /** Whether a Socle token is saved for this person. */
  connected: boolean;
  /** Whether "Connect Socle" can work yet. */
  signInReady: boolean;
  /** Null when not connected, or when Socle couldn't be asked. */
  calendars: CalendarStatus[] | null;
  /** Whether Socle's Availability has the person. Only present when Socle answered. */
  registered?: boolean;
  /** Whether the saved tokens carry the scope for event names. Without it, the person signs in to Socle once more. */
  namesAllowed?: boolean;
  /**
   * Socle's calendar provider, as the screen names it in the words shown
   * before event names go on. From the adapter's one setting, so the name is
   * written nowhere else.
   */
  calendarProvider?: string;
  trouble?: TroubleCode;
}

export interface FreeAnswer {
  from: string;
  to: string;
  /** "free": the stretches below are free. "busy": none is. "unknown": Socle can't tell, so nothing is shown as free. */
  status: "free" | "busy" | "unknown";
  reasons: string[];
  free: { start: string; end: string }[];
  /** What isn't free and why. `calendar` is 1 or 2 when a calendar is behind it. */
  conflicts: { reason: string; start: string; end: string; calendar: CalendarSlot | null }[];
  lastReadAt: string | null;
}

/** Busy time for Task Planning: what isn't free in the days ahead, and whether Socle could tell. */
export interface BusyAhead {
  from: string;
  to: string;
  /** False when Socle can't tell for some of it (a calendar is disconnected or stale). */
  known: boolean;
  /**
   * What isn't free: busy time, and the stretches Socle can't tell about, whose
   * reason starts with "unknown" and which are never shown as free. `calendar`
   * is 1 or 2 when a calendar is behind it. Never a title: names come apart, below.
   */
  busy: { start: string; end: string; reason: string; calendar: CalendarSlot | null }[];
  lastReadAt: string | null;
  /**
   * The names of the events that make the person busy, from the calendars
   * whose names they turned on. Null when EisenQ didn't ask (the tokens don't
   * carry the scope) or Socle couldn't answer: the busy time then shows as
   * "Busy". For the open page only.
   */
  names: { events: { title: string; start: string; end: string; allDay: boolean }[]; calendarsNotRead: number } | null;
  /** Whether EisenQ asked Socle for names at all. */
  namesAsked: boolean;
}

export interface AvailabilityDeps {
  /** The clock, for tests. */
  now?: () => Date;
}

/** EisenQ's name in Socle's list of sign-in clients. */
const SOCLE_CLIENT_NAME = "eisenq";

const WINDOW_DAYS = 7;
// Socle reads a calendar 14 days ahead, and a window past what it has read
// answers "can't tell". One day short, so the newest read always covers it.
const PLANNER_DAYS = 13;
/** The reasons Task Planning draws as busy time. Working hours and notice periods aren't events. */
const PLANNER_REASONS: readonly string[] = ["busy", "time_off", "at_capacity"];
/** Socle's reasons for "can't tell" all start this way (unknown_calendar_disconnected, unknown_calendar_stale…). */
const cantTell = (reason: string) => reason.startsWith("unknown");
const SHORTEST_STRETCH_MINUTES = 15;
const EMAIL = /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/;

const trouble = (code: TroubleCode, log?: Trouble["log"]): Trouble => ({
  kind: "trouble",
  code,
  ...(log ? { log } : {}),
});

function troubleFrom(failure: AvailabilityFailure): Trouble {
  if (failure.kind === "unreachable") return trouble("socle-unreachable");
  if (failure.kind === "not-sent") return trouble("failed");
  // No tokens: not connected. Expired, or the refresh was refused: connect again.
  if (failure.kind === "sign-in-needed")
    return trouble(failure.reason === "no-tokens" ? "not-connected" : "sign-in-again");
  if (failure.kind === "auth-failed") {
    // Socle's sign-in answered the refresh, but not as it should. Its step and
    // reason are fixed words: no token, code or ID.
    const log = { status: failure.status ?? 0, type: `sign-in-${failure.step}-${failure.reason}` };
    return trouble(failure.reason === "refused" ? "failed" : "socle-unreachable", log);
  }
  const log = {
    status: failure.status,
    type: failure.type,
    ...(failure.requestId ? { requestId: failure.requestId } : {}),
  };
  const { status, type } = failure;
  if (status === 401) return trouble("sign-in-again", log);
  if (status === 403) return trouble("not-allowed", log);
  if (type === "too-many-calendars" || type === "calendars-full" || type === "calendars-not-set-up")
    return trouble(type, log);
  if (status === 503 || status === 429) return trouble("socle-unreachable", log);
  return trouble("failed", log);
}

const notFound = (failure: AvailabilityFailure, ...types: string[]) =>
  failure.kind === "problem" && failure.status === 404 && types.includes(failure.type);

const sourceId = (slot: CalendarSlot) => CALENDAR_SOURCE_IDS[slot - 1]!;
const slotOf = (id: string | null): CalendarSlot | null => {
  const index = CALENDAR_SOURCE_IDS.findIndex((known) => known === id);
  return index === -1 ? null : ((index + 1) as CalendarSlot);
};

interface Opened {
  client: AvailabilityClient;
  session: SocleSession;
}

/** The person's calls to Socle, through Socle's shared client with their saved tokens, or why there are none. */
function open(userId: string): Opened | Trouble {
  const session = socleConnection.session(userId);
  if (!session) return trouble("sign-in-not-ready");
  const client = availabilityClient(async (request) => {
    try {
      return await session.request(request);
    } catch (err) {
      // Another server is refreshing the tokens and didn't finish in time.
      if (err instanceof SocleRefreshBusy) return { kind: "unreachable", at: "sign-in", reason: "timeout" };
      throw err;
    }
  });
  return client ? { client, session } : trouble("socle-unreachable");
}

const isTrouble = (value: Opened | Trouble): value is Trouble => "kind" in value && value.kind === "trouble";

/** The person's zone, as the rest of EisenQ reads it: UTC if never saved. */
async function timeZoneOf(userId: string): Promise<string> {
  const doc = await userSettingsCollection.findOne({ userId }, { projection: { "mcp.preferences.timeZone": 1 } });
  return normalizeMcpSettings(doc?.mcp).preferences.timeZone;
}

/** Opening the screen: whether Socle is connected, and each calendar's state. One call to Socle, and only when connected. */
export async function availabilityStatus(
  userId: string,
  personId: string,
): Promise<AvailabilityStatus> {
  const base = { connected: await socleConnection.connected(userId), signInReady: socleConnection.ready() };
  if (!base.connected) return { ...base, calendars: null };
  const opened = open(userId);
  if (isTrouble(opened)) return { ...base, calendars: null, trouble: opened.code };
  const sources = await opened.client.listSources(personId);
  if (sources.kind !== "ok") {
    // Not registered in Socle yet: no calendar.
    if (notFound(sources, "person-not-found"))
      return {
        ...base,
        registered: false,
        calendars: CALENDAR_SLOTS.map((slot) => ({ slot, state: "none", lastReadAt: null, names: null })),
      };
    const { code } = troubleFrom(sources);
    // The refresh was refused, and the tokens went with it.
    if (code === "not-connected" || code === "sign-in-again")
      return { ...base, connected: await socleConnection.connected(userId), calendars: null, trouble: code };
    return { ...base, calendars: null, trouble: code };
  }
  const calendars = CALENDAR_SLOTS.map((slot): CalendarStatus => {
    const source = sources.value.find((s) => s.id === sourceId(slot));
    if (!source) return { slot, state: "none", lastReadAt: null, names: null };
    const state: CalendarState =
      source.status === "pending"
        ? "waiting"
        : source.status === "connected" || source.status === "disconnected"
          ? source.status
          : "unknown";
    return { slot, state, lastReadAt: source.lastSyncedAt ?? null, names: null };
  });
  // Whether each connected calendar's event names are on: the setting only, never a name.
  await Promise.all(
    calendars
      .filter((calendar) => calendar.state === "connected")
      .map(async (calendar) => {
        const setting = await opened.client.getEventNamesSetting(personId, sourceId(calendar.slot));
        if (setting.kind === "ok") calendar.names = setting.value;
      }),
  );
  const adapter = calendarAdapterFrom(env);
  return {
    ...base,
    registered: true,
    namesAllowed: await socleConnection.granted(userId, EVENT_NAMES_SCOPE),
    ...(adapter ? { calendarProvider: adapter.charAt(0).toUpperCase() + adapter.slice(1) } : {}),
    calendars,
  };
}

/**
 * "Show event names" and "Hide event names", on a calendar. On comes only
 * after the person has read legal's words on the screen and pressed the
 * button themselves: nothing else turns names on. Socle keeps the setting;
 * EisenQ keeps nothing.
 */
export async function setEventNames(
  userId: string,
  personId: string,
  slot: CalendarSlot,
  show: boolean,
): Promise<{ kind: "ok"; show: boolean } | Trouble> {
  const opened = open(userId);
  if (isTrouble(opened)) return opened;
  // Turning names on needs their own scope: without it Socle answers 403, so it isn't asked.
  if (show && !(await socleConnection.granted(userId, EVENT_NAMES_SCOPE))) {
    return trouble((await socleConnection.connected(userId)) ? "names-not-allowed" : "not-connected");
  }
  const set = await opened.client.putEventNamesSetting(personId, sourceId(slot), show);
  if (set.kind === "ok") return { kind: "ok", show: set.value };
  // No such person or calendar in Socle: there's nothing to show names from, and nothing left on.
  if (notFound(set, "person-not-found", "source-not-found")) return show ? trouble("failed", troubleFrom(set).log) : { kind: "ok", show: false };
  return troubleFrom(set);
}

/**
 * Registers the person in Socle's Availability only when Socle answers that
 * it has no such person: the label `person` and the time zone from EisenQ's
 * settings, nothing else. A person Socle already has is read and never
 * written over. `added` says whether this call registered them.
 */
async function ensurePerson(
  client: AvailabilityClient,
  userId: string,
  personId: string,
): Promise<{ kind: "ok"; added: boolean } | Trouble> {
  const person = await client.getPerson(personId);
  if (person.kind === "ok") return { kind: "ok", added: false };
  if (!notFound(person, "person-not-found")) return troubleFrom(person);
  const registered = await client.putPerson(personId, {
    type: PERSON_TYPE,
    timeZone: await timeZoneOf(userId),
  });
  return registered.kind === "ok" ? { kind: "ok", added: true } : troubleFrom(registered);
}

/**
 * "Add me to Availability": the first part of "Connect calendar", by itself.
 * It registers the person with their time zone only (no calendar, no working
 * hours), and only when Socle has no such person. Only the person's own
 * press calls it: never opening the screen, never "Ask Socle", nothing
 * automatic.
 */
export async function addToAvailability(
  userId: string,
  personId: string,
): Promise<{ kind: "ok"; added: boolean } | Trouble> {
  const opened = open(userId);
  if (isTrouble(opened)) return opened;
  return ensurePerson(opened.client, userId, personId);
}

/**
 * "Connect calendar": registers the person in Socle if they aren't yet (never
 * over a person who is), registers the calendar source, and asks Socle for
 * Google's sign-in link. `expectedEmail` is the Google account the person will
 * sign in with: passed on to Socle and kept nowhere. The link goes back to the
 * person's own browser, which opens it as a full page; it's good once, for 15
 * minutes.
 */
export async function connectCalendar(
  userId: string,
  personId: string,
  slot: CalendarSlot,
  expectedEmail: string,
): Promise<{ kind: "ok"; url: string } | Trouble> {
  const address = expectedEmail.trim();
  if (address.length > 320 || !EMAIL.test(address)) return trouble("invalid-address");
  const opened = open(userId);
  if (isTrouble(opened)) return opened;
  const { client } = opened;

  const person = await ensurePerson(client, userId, personId);
  if (person.kind !== "ok") return person;

  const source = await client.putCalendarSource(personId, sourceId(slot));
  if (source.kind !== "ok") return troubleFrom(source);

  const link = await client.connectLink(personId, sourceId(slot), {
    expectedEmail: address,
    returnUrl: `${mcpOrigin()}/dashboard?settings=availability`,
  });
  return link.kind === "ok" ? { kind: "ok", url: link.value.url } : troubleFrom(link);
}

/** "Disconnect" on a calendar: Socle deletes its busy time at once and its access to the calendar just after. */
export async function disconnectCalendar(
  userId: string,
  personId: string,
  slot: CalendarSlot,
): Promise<{ kind: "ok" } | Trouble> {
  const opened = open(userId);
  if (isTrouble(opened)) return opened;
  const { client } = opened;
  const deleted = await client.deleteSource(personId, sourceId(slot));
  // Already gone counts as done.
  if (deleted.kind === "ok" || notFound(deleted, "source-not-found", "person-not-found")) return { kind: "ok" };
  return troubleFrom(deleted);
}

/** "When am I free?": the next 7 days, in stretches of 15 minutes or more. Handed to the page and kept nowhere. */
export async function whenFree(
  userId: string,
  personId: string,
  deps: AvailabilityDeps = {},
): Promise<{ kind: "ok"; answer: FreeAnswer } | Trouble> {
  return askFree(userId, personId, WINDOW_DAYS, deps);
}

/**
 * Task Planning's busy time: the same one question, for the next 13 days.
 * Asked when the person opens Task Planning, at most once an hour (the page
 * sees to that), handed to the page and kept nowhere.
 *
 * With the scope for event names, one more call asks Socle for the names of
 * the events behind that busy time, over the same window. Socle answers only
 * for calendars whose names the person turned on. A failed read changes
 * nothing else: the busy time shows as "Busy", and `log` holds the status,
 * the problem's type and the request ID, never a name.
 */
export async function busyAhead(
  userId: string,
  personId: string,
  deps: AvailabilityDeps = {},
): Promise<{ kind: "ok"; busy: BusyAhead; log?: Trouble["log"] } | Trouble> {
  const asked = await askFree(userId, personId, PLANNER_DAYS, deps);
  if (asked.kind !== "ok") return asked;
  const { from, to, status, conflicts, lastReadAt } = asked.answer;
  const busy = conflicts.filter((conflict) => PLANNER_REASONS.includes(conflict.reason) || cantTell(conflict.reason));
  // "Can't tell" with no stretch named is "can't tell" for all of it.
  if (status === "unknown" && !busy.some((conflict) => cantTell(conflict.reason))) {
    busy.push({ reason: "unknown", start: from, end: to, calendar: null });
  }
  const answer = { from, to, known: !busy.some((conflict) => cantTell(conflict.reason)), busy, lastReadAt };

  const opened = open(userId);
  if (isTrouble(opened) || !(await socleConnection.granted(userId, EVENT_NAMES_SCOPE))) {
    return { kind: "ok", busy: { ...answer, names: null, namesAsked: false } };
  }
  const named = await opened.client.eventNames(personId, { start: from, end: to });
  if (named.kind !== "ok") {
    const { log } = troubleFrom(named);
    return { kind: "ok", busy: { ...answer, names: null, namesAsked: true }, ...(log ? { log } : {}) };
  }
  const { events, calendarsNotRead } = named.value;
  return { kind: "ok", busy: { ...answer, names: { events, calendarsNotRead }, namesAsked: true } };
}

async function askFree(
  userId: string,
  personId: string,
  days: number,
  deps: AvailabilityDeps,
): Promise<{ kind: "ok"; answer: FreeAnswer } | Trouble> {
  const opened = open(userId);
  if (isTrouble(opened)) return opened;
  const { client } = opened;
  const now = (deps.now ?? (() => new Date()))();
  const instant = (date: Date) => `${date.toISOString().slice(0, 19)}Z`;
  const asked = await client.whenFree(personId, {
    start: instant(now),
    end: instant(new Date(now.getTime() + days * 24 * 60 * 60 * 1000)),
    durationMinutes: SHORTEST_STRETCH_MINUTES,
  });
  if (asked.kind !== "ok") {
    // Socle has no such person until a first calendar is connected.
    if (notFound(asked, "person-not-found")) return { ...troubleFrom(asked), code: "not-registered" };
    return troubleFrom(asked);
  }
  const { window, result } = asked.value;
  const free = result.status === "available" || result.status === "available_fallback";
  return {
    kind: "ok",
    answer: {
      from: window.start,
      to: window.end,
      status: free ? "free" : result.status === "unknown" ? "unknown" : "busy",
      reasons: result.reasons,
      // Only ever from an answer that says free.
      free: free ? result.free : [],
      conflicts: result.conflicts.map((c) => ({
        reason: c.reason,
        start: c.start,
        end: c.end,
        calendar: slotOf(c.sourceId),
      })),
      lastReadAt: result.lastSynced,
    },
  };
}

/**
 * "Remove my availability from Socle": deletes the person in Availability, at
 * once, with their calendars' busy time, Socle's access to those calendars and
 * anything else Availability holds about them. It can't be undone. Contacts
 * isn't called: the contact itself isn't touched. EisenQ's token stays, so
 * the person can connect a calendar again.
 */
export async function removeAvailability(
  userId: string,
  personId: string,
): Promise<{ kind: "ok" } | Trouble> {
  const opened = open(userId);
  if (isTrouble(opened)) return opened;
  const { client } = opened;
  const deleted = await client.deletePerson(personId);
  // Already gone counts as done.
  if (deleted.kind === "ok" || notFound(deleted, "person-not-found")) return { kind: "ok" };
  return troubleFrom(deleted);
}

export interface DisconnectedSocle {
  kind: "ok";
  /** False only when Socle no longer takes the tokens: they're gone, and a calendar may still be read. */
  calendarsDisconnected: boolean;
  /** Whether Socle's sign-in answered that the refresh token is revoked. */
  revoked: boolean;
  /** Why the calendars weren't disconnected: all a route may log. */
  log?: Trouble["log"];
}

/** The failures a second try can't fix: there are no tokens, or Socle no longer takes them. */
const TOKEN_NO_USE: readonly TroubleCode[] = ["not-connected", "sign-in-again", "not-allowed"];

/**
 * "Disconnect Socle": first disconnects both calendars in Socle (deletes the
 * two calendar sources, so Socle stops reading them), then revokes the
 * refresh token at Socle's sign-in and deletes the tokens from EisenQ.
 *
 * - Socle can't be reached, or fails: the tokens stay and the person tries
 *   again, so a calendar is never left being read behind a deleted token.
 * - Socle no longer takes the tokens (still refused after the shared
 *   client's one refresh and one more try, or 403): no later try can work, so
 *   they're revoked and deleted anyway, and the answer says the calendars
 *   weren't disconnected.
 */
export async function disconnectSocle(
  userId: string,
  personId: string,
): Promise<DisconnectedSocle | Trouble> {
  // No tokens saved: nothing to disconnect.
  if (!(await socleConnection.connected(userId))) return { kind: "ok", calendarsDisconnected: true, revoked: false };
  const opened = open(userId);
  if (isTrouble(opened)) {
    if (opened.code !== "sign-in-not-ready") return opened;
    // The sign-in isn't set up here, so Socle can't be told: only EisenQ's copy goes.
    await socleConnection.forget(userId);
    return { kind: "ok", calendarsDisconnected: false, revoked: false };
  }

  let failed: Trouble | null = null;
  for (const slot of CALENDAR_SLOTS) {
    const deleted = await opened.client.deleteSource(personId, sourceId(slot));
    if (deleted.kind === "ok" || notFound(deleted, "source-not-found", "person-not-found")) continue;
    failed = troubleFrom(deleted);
    break;
  }
  if (failed && !TOKEN_NO_USE.includes(failed.code)) return failed;

  // Always through the shared client's sign-out: revoked, then erased.
  const { revoked } = await opened.session.signOut();
  return { kind: "ok", calendarsDisconnected: !failed, revoked, ...(failed?.log ? { log: failed.log } : {}) };
}

/**
 * "Connect Socle", leaving: Socle's sign-in address for the person's browser,
 * and the sealed one-time values for the cookie that comes back with them.
 */
export async function startConnectSocle(
  userId: string,
): Promise<{ kind: "ok"; url: string; sealed: string } | Trouble> {
  const started = await socleConnection.start(userId);
  if (!started) return trouble("sign-in-not-ready");
  if (started.kind === "ready") return { kind: "ok", url: started.url, sealed: started.sealed };
  return troubleFrom(started);
}

/**
 * "Connect Socle", coming back. Checks the return against the sealed values,
 * swaps its one-time code for tokens and saves them, encrypted. Then asks
 * Socle who is calling: if Socle doesn't list EisenQ's client with the scopes
 * Availability needs, the connection is ended again, since every call would be
 * refused. `callback` is the return's query, which holds the code: it's never
 * logged.
 *
 * A sign-in while Socle is already connected ("Allow event names") replaces
 * the tokens: the refresh token it replaced is then revoked at Socle's
 * sign-in. If that revoke isn't confirmed, the new tokens stay and `log` says
 * so, in fixed words.
 */
export async function finishConnectSocle(
  userId: string,
  callback: URL | URLSearchParams,
  sealed: string | undefined,
): Promise<{ kind: "ok"; log?: Trouble["log"] } | Trouble> {
  const finished = await socleConnection.finish(userId, callback, sealed);
  if (!finished) return trouble("sign-in-not-ready");
  if (finished.kind === "unreachable") return trouble("socle-unreachable");
  if (finished.kind === "auth-failed") {
    const log = { status: finished.status ?? 0, type: `sign-in-${finished.step}-${finished.reason}` };
    // The person pressed Cancel on Socle's page.
    if (finished.step === "callback" && finished.reason === "refused") return trouble("sign-in-refused", log);
    return trouble("sign-in-failed", log);
  }

  // A sign-in while connected replaced the tokens, and Socle's sign-in didn't
  // confirm the old refresh token's revoke: fixed words, to log.
  const done: { kind: "ok"; log?: Trouble["log"] } =
    finished.replacedRevoked === false ? { kind: "ok", log: { status: 0, type: "replaced-token-not-revoked" } } : { kind: "ok" };

  const opened = open(userId);
  if (isTrouble(opened)) return opened;
  const caller = await opened.client.whoami();
  // Couldn't ask: the connection stays, and the screen says what's wrong when it opens.
  if (caller.kind !== "ok") return done;
  const listed =
    caller.value.client === SOCLE_CLIENT_NAME &&
    AVAILABILITY_SCOPES.every((scope) => caller.value.scopes.includes(scope));
  if (listed) return done;
  await opened.session.signOut();
  return trouble("not-listed");
}
