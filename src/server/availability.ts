import "server-only";
import { userSettingsCollection } from "~/server/db";
import { mcpOrigin, normalizeMcpSettings } from "~/server/mcp-settings";
import {
  CALENDAR_SOURCE_IDS,
  PERSON_TYPE,
  availabilityClient,
  type AvailabilityClient,
  type AvailabilityFailure,
} from "~/server/socle-availability";
import {
  SOCLE_SIGN_IN_READY,
  socleAccess,
  socleConnection,
  type SocleAccess,
} from "~/server/socle-connection";

// What the Availability screen does (docs/integrations/socle-availability.md),
// for the one person the beta is offered to. Each function runs on EisenQ's
// server for the signed-in person, calls Socle with their own token, and
// keeps nothing of the answer: no busy or free time, no link and no Google
// address is stored or logged. The routes under /api/socle check who is
// asking before they call these.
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

export interface AvailabilityDeps {
  access?: (userId: string) => Promise<SocleAccess>;
  client?: (accessToken: string) => AvailabilityClient | null;
  now?: () => Date;
}

const WINDOW_DAYS = 7;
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

/** A client that carries the person's own token, or why there's none. */
async function open(userId: string, deps: AvailabilityDeps): Promise<AvailabilityClient | Trouble> {
  const access = await (deps.access ?? socleAccess)(userId);
  if (access.kind !== "ok") return trouble(access.kind);
  return (deps.client ?? availabilityClient)(access.accessToken) ?? trouble("socle-unreachable");
}

const isTrouble = (value: object): value is Trouble => "kind" in value && value.kind === "trouble";

/** The person's zone, as the rest of EisenQ reads it: UTC if never saved. */
async function timeZoneOf(userId: string): Promise<string> {
  const doc = await userSettingsCollection.findOne({ userId }, { projection: { "mcp.preferences.timeZone": 1 } });
  return normalizeMcpSettings(doc?.mcp).preferences.timeZone;
}

/** Opening the screen: whether Socle is connected, and each calendar's state. One call to Socle, and only when connected. */
export async function availabilityStatus(
  userId: string,
  personId: string,
  deps: AvailabilityDeps = {},
): Promise<AvailabilityStatus> {
  const base = { connected: await socleConnection.connected(userId), signInReady: SOCLE_SIGN_IN_READY };
  if (!base.connected) return { ...base, calendars: null };
  const client = await open(userId, deps);
  if (isTrouble(client)) return { ...base, calendars: null, trouble: client.code };
  const sources = await client.listSources(personId);
  if (sources.kind !== "ok") {
    // Not registered in Socle yet: no calendar.
    if (notFound(sources, "person-not-found"))
      return { ...base, calendars: CALENDAR_SLOTS.map((slot) => ({ slot, state: "none", lastReadAt: null })) };
    return { ...base, calendars: null, trouble: troubleFrom(sources).code };
  }
  return {
    ...base,
    calendars: CALENDAR_SLOTS.map((slot) => {
      const source = sources.value.find((s) => s.id === sourceId(slot));
      if (!source) return { slot, state: "none", lastReadAt: null };
      const state: CalendarState =
        source.status === "pending"
          ? "waiting"
          : source.status === "connected" || source.status === "disconnected"
            ? source.status
            : "unknown";
      return { slot, state, lastReadAt: source.lastSyncedAt ?? null };
    }),
  };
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
  deps: AvailabilityDeps = {},
): Promise<{ kind: "ok"; url: string } | Trouble> {
  const address = expectedEmail.trim();
  if (address.length > 320 || !EMAIL.test(address)) return trouble("invalid-address");
  const client = await open(userId, deps);
  if (isTrouble(client)) return client;

  const person = await client.getPerson(personId);
  if (person.kind !== "ok") {
    if (!notFound(person, "person-not-found")) return troubleFrom(person);
    const registered = await client.putPerson(personId, {
      type: PERSON_TYPE,
      timeZone: await timeZoneOf(userId),
    });
    if (registered.kind !== "ok") return troubleFrom(registered);
  }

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
  deps: AvailabilityDeps = {},
): Promise<{ kind: "ok" } | Trouble> {
  const client = await open(userId, deps);
  if (isTrouble(client)) return client;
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
  const client = await open(userId, deps);
  if (isTrouble(client)) return client;
  const now = (deps.now ?? (() => new Date()))();
  const instant = (date: Date) => `${date.toISOString().slice(0, 19)}Z`;
  const asked = await client.whenFree(personId, {
    start: instant(now),
    end: instant(new Date(now.getTime() + WINDOW_DAYS * 24 * 60 * 60 * 1000)),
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
  deps: AvailabilityDeps = {},
): Promise<{ kind: "ok" } | Trouble> {
  const client = await open(userId, deps);
  if (isTrouble(client)) return client;
  const deleted = await client.deletePerson(personId);
  // Already gone counts as done.
  if (deleted.kind === "ok" || notFound(deleted, "person-not-found")) return { kind: "ok" };
  return troubleFrom(deleted);
}

/** The failures a second try can't fix: Socle no longer takes this token, or EisenQ can't make one. */
const TOKEN_NO_USE: readonly TroubleCode[] = ["sign-in-not-ready", "sign-in-again", "not-allowed"];

/**
 * "Disconnect Socle": first disconnects both calendars in Socle (deletes the
 * two calendar sources, so Socle stops reading them), then deletes the
 * person's token from EisenQ.
 *
 * - Socle can't be reached, or fails: the token stays and the person tries
 *   again, so a calendar is never left being read behind a deleted token.
 * - Socle no longer takes the token: no later try can work, so the token is
 *   deleted anyway and the answer says the calendars weren't disconnected.
 */
export async function disconnectSocle(
  userId: string,
  personId: string,
  deps: AvailabilityDeps = {},
): Promise<{ kind: "ok"; calendarsDisconnected: boolean } | Trouble> {
  const client = await open(userId, deps);
  // No token saved: nothing to disconnect.
  if (isTrouble(client) && client.code === "not-connected") return { kind: "ok", calendarsDisconnected: true };

  let failed: Trouble | null = isTrouble(client) ? client : null;
  if (!isTrouble(client)) {
    for (const slot of CALENDAR_SLOTS) {
      const deleted = await client.deleteSource(personId, sourceId(slot));
      if (deleted.kind === "ok" || notFound(deleted, "source-not-found", "person-not-found")) continue;
      failed = troubleFrom(deleted);
      break;
    }
  }
  if (failed && !TOKEN_NO_USE.includes(failed.code)) return failed;

  await socleConnection.remove(userId);
  return { kind: "ok", calendarsDisconnected: !failed };
}
