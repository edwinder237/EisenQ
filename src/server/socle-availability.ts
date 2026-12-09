import "server-only";
import { z } from "zod";
import { env } from "~/env";
import type {
  SocleAuthFailed,
  SocleProblem,
  SocleRequest,
  SocleResult,
  SocleSignInNeeded,
  SocleUnreachable,
} from "~/vendor/socle-client";

// Socle's Availability ("who's free, when, and why not"), as EisenQ uses it:
// edwinder237/socle, docs/guides/domain/availability/README.md, and the
// contract at https://socle-services.app/v1/openapi.json. How it's built is in
// docs/integrations/socle-availability.md.
//
// This module is Availability's paths, bodies and answers. Each call is
// carried by Socle's shared client (src/vendor/socle-client), which holds the
// sign-in, the refresh and the retries: a 401 is refreshed once and tried once
// more, a 503 is tried again twice at most (after 2 s, then 5 s), and an
// answer that doesn't close is asked again once.
//
// The rules it keeps, from the guide:
// - Every call goes from EisenQ's server with the connected person's own
//   access token from Socle's sign-in. Never EisenQ's API key: Availability
//   answers a key 403. Never from the browser: Socle has no CORS.
// - No route takes a user ID: Socle reads the person from the token.
// - Nothing is logged here. A caller may log the status, the problem's type
//   and the request ID only: never a token, an ID, a time, an address or the
//   connect link.
// - Nothing here runs on a timer.
// - Calendar data stays in Socle. An answer is handed to the caller and kept
//   nowhere.
// - An event's name comes from one call, eventNames(), for Task Planning
//   only, from a calendar whose names the person turned on. It's passed to
//   the caller and kept nowhere: never logged, stored or sent on.
// - The calendar source's adapter name comes from one setting,
//   SOCLE_CALENDAR_ADAPTER (src/env.js), and is written nowhere else.

/** What EisenQ asks for at Socle's sign-in, with offline_access for the refresh token. */
export const AVAILABILITY_SCOPES = [
  "availability:read",
  "availability:write",
  "availability:calendars",
] as const;

/**
 * Asked for at the sign-in too, and EisenQ's alone in Socle: turning a
 * calendar's event names on, and reading them (edwinder237/socle#317). A
 * token without it still does everything else.
 */
export const EVENT_NAMES_SCOPE = "availability:event-titles";

/** The person's two calendar sources. Neutral IDs: never a name or an address. */
export const CALENDAR_SOURCE_IDS = ["calendar-1", "calendar-2"] as const;

/** The neutral label EisenQ registers its one person under. */
export const PERSON_TYPE = "person";

const ADAPTER = /^[a-z][a-z0-9_-]{0,31}$/;

/** The calendar adapter's name from its setting, or null when it isn't a name. */
export function calendarAdapterFrom(source: { SOCLE_CALENDAR_ADAPTER?: string }): string | null {
  const calendarAdapter = source.SOCLE_CALENDAR_ADAPTER?.trim() ?? "";
  return ADAPTER.test(calendarAdapter) ? calendarAdapter : null;
}

// ---- What Socle answers, from the contract ----
//
// Read loosely where Socle may add to a list (a reason, a source's status), so
// a new value shows as "can't tell" instead of breaking the answer. Read
// strictly where EisenQ decides on it: a status it doesn't know is refused,
// so nothing unknown is ever shown as free.

const Range = z.object({ start: z.string(), end: z.string() });
const Spans = z.array(z.object({ start: z.string(), end: z.string() }));
const Pattern = z.union([
  z.object({
    type: z.literal("weekly"),
    days: z.object({
      mon: Spans.optional(),
      tue: Spans.optional(),
      wed: Spans.optional(),
      thu: Spans.optional(),
      fri: Spans.optional(),
      sat: Spans.optional(),
      sun: Spans.optional(),
    }),
  }),
  z.object({
    type: z.literal("cycle"),
    startDate: z.string(),
    days: z.array(Spans),
  }),
  z.null(),
]);

const Person = z.object({
  kind: z.literal("person"),
  id: z.string(),
  type: z.string(),
  timeZone: z.string(),
  location: z.object({
    allowedSites: z.array(z.string()),
    travelBufferMinutes: z.number(),
  }),
  capacity: z.number(),
  minimumNoticeMinutes: z.number(),
  workingPattern: Pattern,
  roles: z.array(
    z.object({
      name: z.string(),
      kind: z.enum(["primary", "fallback"]),
      groupId: z.string().nullable(),
      validPattern: Pattern,
    }),
  ),
  certifications: z.array(
    z.object({ name: z.string(), expiresAt: z.string().nullable() }),
  ),
  groupIds: z.array(z.string()),
});

const Source = z.object({
  id: z.string(),
  adapter: z.string(),
  hardness: z.enum(["hard", "soft"]),
  // A calendar source only: "pending", "connected" or "disconnected".
  status: z.string().optional(),
  lastSyncedAt: z.string().nullable().optional(),
});
const Sources = z.object({ sources: z.array(Source) });

const ConnectLink = z.object({
  url: z.string().max(4096),
  expiresAt: z.string(),
});

const Candidate = z.object({
  entity: z.object({ kind: z.enum(["person", "thing"]), id: z.string() }),
  status: z.enum(["available", "available_fallback", "unavailable", "unknown"]),
  reasons: z.array(z.string()),
  matchedRole: z.string().nullable(),
  free: z.array(Range),
  conflicts: z.array(
    z.object({
      reason: z.string(),
      start: z.string(),
      end: z.string(),
      sourceId: z.string().nullable(),
      overridable: z.boolean(),
      overridden: z.boolean(),
    }),
  ),
  capacity: z.object({ total: z.number(), used: z.number() }),
  confidence: z.string().nullable(),
  lastSynced: z.string().nullable(),
});

const EntityFreeAnswer = z.object({
  window: Range,
  durationMinutes: z.number(),
  result: Candidate,
});

const EventNamesSetting = z.object({ show: z.boolean() });
const EventNames = z.object({
  start: z.string(),
  end: z.string(),
  events: z.array(
    z.object({
      // Plain text, 200 characters at most: Socle cleans it, and EisenQ shows it as text only.
      title: z.string().min(1).max(200),
      // A timed event: UTC instants. An all-day one: dates, the end the day after the last.
      start: z.string(),
      end: z.string(),
      allDay: z.boolean(),
    }),
  ),
  calendarsNotRead: z.number().int().min(0),
});

const Whoami = z.object({
  caller: z.object({
    kind: z.string(),
    client: z.string().optional(),
    scopes: z.array(z.string()).optional(),
  }),
});

/** A weekly pattern, an N-day cycle, or none (always within pattern). HH:mm in the person's zone. */
export type WorkingPattern = z.infer<typeof Pattern>;
/** A person as Socle stores it. A GET answer can be PUT back as it is. */
export type AvailabilityPerson = z.infer<typeof Person>;
/** A person as EisenQ sends it, whole: a PUT replaces everything. Only type and timeZone are required. */
export type AvailabilityPersonInput = Pick<AvailabilityPerson, "type" | "timeZone"> &
  Partial<Omit<AvailabilityPerson, "type" | "timeZone">>;
export type AvailabilitySource = z.infer<typeof Source>;
/** Google's sign-in, good once, for 15 minutes. Handed to the signed-in person only: never stored or logged. */
export type AvailabilityConnectLink = z.infer<typeof ConnectLink>;
/** One person's answer: a status, every reason, the free stretches and the conflicts behind them. */
export type AvailabilityCandidate = z.infer<typeof Candidate>;
export type WhenFreeAnswer = z.infer<typeof EntityFreeAnswer>;
/** The names of the events that make the person busy: a name, a start, an end and whether it's all day. Never kept. */
export type AvailabilityEventNames = z.infer<typeof EventNames>;

/** Who Socle says is calling. The person's ID is left out: EisenQ has no use for it. */
export interface AvailabilityCaller {
  kind: string; // "user" for a signed-in person
  client: string | null; // EisenQ's Socle name, or "unlisted"
  scopes: string[];
}

// ---- What can go wrong ----

/**
 * Socle's problem, without its words. Decide with the status and the type,
 * such as "person-not-found"; the gateway's own problems read "about:blank".
 * "unexpected-answer": a 2xx this module couldn't read.
 */
export type AvailabilityProblem = SocleProblem;
/** Refused here, before anything was sent. */
export type AvailabilityNotSent = {
  kind: "not-sent";
  reason: "person-id" | "source-id";
};
export type AvailabilityFailure =
  | AvailabilityProblem
  | SocleUnreachable
  // The person must connect Socle (again): no tokens, or Socle's sign-in refused the refresh.
  | SocleSignInNeeded
  // Socle's sign-in answered a refresh, but not as it should.
  | SocleAuthFailed
  | AvailabilityNotSent;
export type AvailabilityResult<T> =
  | { kind: "ok"; value: T }
  | AvailabilityFailure;

const PERSON_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CHOSEN_ID = /^[A-Za-z0-9._~-]{1,200}$/;
const RESERVED_SOURCE = "overrides";

const notSent = (reason: AvailabilityNotSent["reason"]): AvailabilityNotSent => ({
  kind: "not-sent",
  reason,
});

/** What carries one call to Socle for the connected person: the shared client's `request`. */
export type AvailabilityTransport = (request: SocleRequest) => Promise<SocleResult>;

/**
 * The calls, for one connected person. `transport` sends each with their
 * token, which this module never sees.
 */
export function createAvailabilityClient(
  transport: AvailabilityTransport,
  calendarAdapter: string,
) {
  async function send<T>(
    method: "GET" | "PUT" | "POST" | "DELETE",
    path: string,
    body: unknown,
    expect: 200 | 204,
    read: (json: unknown) => T | null,
    // A query sent by POST changes nothing, so it can be asked again.
    idempotent?: true,
  ): Promise<AvailabilityResult<T>> {
    const answer = await transport({
      method,
      path: `/v1${path}`,
      ...(body === undefined ? {} : { body }),
      ...(idempotent ? { idempotent } : {}),
    });
    if (answer.kind !== "ok") return answer;
    const unexpected: AvailabilityProblem = {
      kind: "problem",
      status: answer.status,
      type: "unexpected-answer",
      ...(answer.requestId ? { requestId: answer.requestId } : {}),
    };
    if (answer.status !== expect) return unexpected;
    if (expect === 204) return { kind: "ok", value: null as T };
    const value = read(answer.body);
    return value === null ? unexpected : { kind: "ok", value };
  }

  const reads =
    <T>(schema: z.ZodType<T>) =>
    (json: unknown): T | null => {
      const parsed = schema.safeParse(json);
      return parsed.success ? parsed.data : null;
    };
  const nothing = () => null;

  const person = (personId: string) =>
    PERSON_ID.test(personId)
      ? `/availability/people/${personId.toLowerCase()}`
      : null;
  const source = (personId: string, sourceId: string) => {
    const base = person(personId);
    if (!base) return notSent("person-id");
    if (!CHOSEN_ID.test(sourceId) || sourceId === RESERVED_SOURCE)
      return notSent("source-id");
    return `${base}/sources/${sourceId}`;
  };

  return {
    /**
     * Who Socle says is calling. After a sign-in: `client` must be EisenQ's
     * Socle name and `scopes` must hold what the next call needs. "unlisted"
     * means every Availability route will answer 403.
     */
    async whoami(): Promise<AvailabilityResult<AvailabilityCaller>> {
      return send("GET", "/system/whoami", undefined, 200, (json) => {
        const caller = reads(Whoami)(json)?.caller;
        return caller
          ? {
              kind: caller.kind,
              client: caller.client ?? null,
              scopes: caller.scopes ?? [],
            }
          : null;
      });
    },

    /** The person as Socle stores it. 404 person-not-found: not registered yet. */
    async getPerson(personId: string): Promise<AvailabilityResult<AvailabilityPerson>> {
      const path = person(personId);
      if (!path) return notSent("person-id");
      return send("GET", path, undefined, 200, reads(Person));
    },

    /**
     * Registers the person, or replaces it whole: its zone, working pattern
     * and everything else. To change one field, read the person, change the
     * field and put the answer back. Needs availability:write.
     */
    async putPerson(
      personId: string,
      input: AvailabilityPersonInput,
    ): Promise<AvailabilityResult<AvailabilityPerson>> {
      const path = person(personId);
      if (!path) return notSent("person-id");
      return send("PUT", path, input, 200, reads(Person));
    },

    /**
     * Deletes the person from Socle at once, with its sources, each calendar's
     * busy time and its access to the calendar. 404: already gone.
     */
    async deletePerson(personId: string): Promise<AvailabilityResult<null>> {
      const path = person(personId);
      if (!path) return notSent("person-id");
      return send("DELETE", path, undefined, 204, nothing);
    },

    /** The person's sources, with each calendar's status and last good read. */
    async listSources(personId: string): Promise<AvailabilityResult<AvailabilitySource[]>> {
      const path = person(personId);
      if (!path) return notSent("person-id");
      return send(
        "GET",
        `${path}/sources`,
        undefined,
        200,
        (json) => reads(Sources)(json)?.sources ?? null,
      );
    },

    /**
     * Registers a calendar source: one that Socle reads itself. Hard: a
     * calendar's busy time can't be overridden. It answers "pending" until the
     * person has signed in through connectLink(). Needs availability:write and
     * availability:calendars.
     */
    async putCalendarSource(
      personId: string,
      sourceId: string,
    ): Promise<AvailabilityResult<AvailabilitySource>> {
      const path = source(personId, sourceId);
      if (typeof path !== "string") return path;
      return send(
        "PUT",
        path,
        { adapter: calendarAdapter, hardness: "hard" },
        200,
        reads(Source),
      );
    },

    /** Deletes a source: its busy time goes at once, and its access to the calendar just after. */
    async deleteSource(
      personId: string,
      sourceId: string,
    ): Promise<AvailabilityResult<null>> {
      const path = source(personId, sourceId);
      if (typeof path !== "string") return path;
      return send("DELETE", path, undefined, 204, nothing);
    },

    /**
     * Google's sign-in for a calendar source: good once, for 15 minutes, and
     * asking again replaces it. `expectedEmail` is the Google account the
     * person will sign in with: passed on, never stored by EisenQ. The link
     * goes to the signed-in person's browser and nowhere else: never a log, a
     * database, an email or an address. Needs availability:calendars.
     */
    async connectLink(
      personId: string,
      sourceId: string,
      request: { expectedEmail: string; returnUrl?: string },
    ): Promise<AvailabilityResult<AvailabilityConnectLink>> {
      const path = source(personId, sourceId);
      if (typeof path !== "string") return path;
      return send(
        "POST",
        `${path}/connect`,
        {
          expectedEmail: request.expectedEmail,
          ...(request.returnUrl ? { returnUrl: request.returnUrl } : {}),
        },
        200,
        (json) => {
          const link = reads(ConnectLink)(json);
          if (!link) return null;
          try {
            return new URL(link.url).protocol === "https:" ? link : null;
          } catch {
            return null;
          }
        },
      );
    },

    /** Whether a calendar's event names are on. Off until the person turns them on. Needs availability:read. */
    async getEventNamesSetting(personId: string, sourceId: string): Promise<AvailabilityResult<boolean>> {
      const path = source(personId, sourceId);
      if (typeof path !== "string") return path;
      return send("GET", `${path}/event-titles`, undefined, 200, (json) => reads(EventNamesSetting)(json)?.show ?? null);
    },

    /**
     * Turns a calendar's event names on or off, and answers the setting as
     * Socle stored it. On needs availability:event-titles as well as
     * availability:calendars (403 without it), and comes only after the
     * person has read the words of Socle's guide. Off needs
     * availability:calendars alone.
     */
    async putEventNamesSetting(personId: string, sourceId: string, show: boolean): Promise<AvailabilityResult<boolean>> {
      const path = source(personId, sourceId);
      if (typeof path !== "string") return path;
      return send("PUT", `${path}/event-titles`, { show }, 200, (json) => reads(EventNamesSetting)(json)?.show ?? null);
    },

    /**
     * The names of the events that make the person busy, from their calendars
     * with names on, private events included. Socle reads them through its
     * calendar provider for this call alone and keeps none; EisenQ hands them
     * to the open page and keeps none either. `calendarsNotRead` counts the
     * calendars whose names couldn't be read: their busy time shows as
     * "Busy". Changes nothing. Needs availability:event-titles.
     */
    async eventNames(
      personId: string,
      window: { start: string; end: string },
    ): Promise<AvailabilityResult<AvailabilityEventNames>> {
      const path = person(personId);
      if (!path) return notSent("person-id");
      const query = new URLSearchParams({ start: window.start, end: window.end });
      return send("GET", `${path}/event-titles?${query.toString()}`, undefined, 200, reads(EventNames));
    },

    /**
     * "When am I free?": the person's free stretches of at least
     * `durationMinutes` inside the window, or why not. `start` and `end` are
     * RFC 3339 with an offset, or a zone in brackets
     * (2026-06-02T09:00:00[America/Toronto]). A calendar Socle can't read
     * right now answers "unknown", never free. Socle reads a calendar a day
     * back to 14 days ahead: a window past that answers "unknown" too. Changes
     * nothing. Needs availability:read.
     */
    async whenFree(
      personId: string,
      query: { start: string; end: string; durationMinutes?: number },
    ): Promise<AvailabilityResult<WhenFreeAnswer>> {
      if (!PERSON_ID.test(personId)) return notSent("person-id");
      return send(
        "POST",
        "/availability/queries/entity-free",
        {
          entity: { kind: "person", id: personId.toLowerCase() },
          window: { start: query.start, end: query.end },
          ...(query.durationMinutes === undefined
            ? {}
            : { durationMinutes: query.durationMinutes }),
        },
        200,
        reads(EntityFreeAnswer),
        true,
      );
    },
  };
}

export type AvailabilityClient = ReturnType<typeof createAvailabilityClient>;

/** The client over one person's calls, or null when the adapter's setting isn't a name. */
export function availabilityClient(transport: AvailabilityTransport): AvailabilityClient | null {
  const calendarAdapter = calendarAdapterFrom(env);
  return calendarAdapter ? createAvailabilityClient(transport, calendarAdapter) : null;
}
