import "server-only";
import { z } from "zod";
import { env } from "~/env";
import {
  problemFrom,
  socleApiUrlFrom,
  unreachable,
  type SocleProblem,
  type SocleUnreachable,
} from "~/server/socle";

// Socle's Availability ("who's free, when, and why not"), as EisenQ will use
// it: edwinder237/socle, docs/guides/domain/availability/README.md, and the
// contract at https://socle-services.app/v1/openapi.json. The plan is
// docs/integrations/socle-availability.md.
//
// PREPARED, NOT SWITCHED ON: no route or screen imports this module yet, and
// nothing here has called Socle. src/leftovers.test.ts lists it as prepared
// until the first route uses it.
//
// The rules it keeps, from the guide:
// - Every call goes from EisenQ's server with the signed-in person's own
//   access token from Socle's sign-in. Never EisenQ's API key: Availability
//   answers a key 403. Never from the browser: Socle has no CORS.
// - No route takes a user ID: Socle reads the person from the token.
// - Nothing is logged here. A caller may log the status, the problem's type
//   and the request ID only: never a token, an ID, a time, an address or the
//   connect link.
// - A 503 is tried again twice at most, after 2 s then 5 s. An answer whose
//   JSON doesn't close is asked again once. Nothing else is retried, and
//   nothing here runs on a timer.
// - Calendar data stays in Socle. An answer is handed to the caller and kept
//   nowhere.
// - The calendar source's adapter name comes from one setting,
//   SOCLE_CALENDAR_ADAPTER (src/env.js), and is written nowhere else.

const TIMEOUT_MS = 10_000;
const UNAVAILABLE_PAUSES_MS = [2_000, 5_000];
const UNCLOSED_PAUSE_MS = 2_000;

/** What EisenQ asks for at Socle's sign-in, with offline_access for the refresh token. */
export const AVAILABILITY_SCOPES = [
  "availability:read",
  "availability:write",
  "availability:calendars",
] as const;

/** The person's two calendar sources. Neutral IDs: never a name or an address. */
export const CALENDAR_SOURCE_IDS = ["calendar-1", "calendar-2"] as const;

/** The neutral label EisenQ registers its one person under. */
export const PERSON_TYPE = "person";

export interface AvailabilityConfig {
  apiUrl: string; // no trailing slash
  calendarAdapter: string;
}

const ADAPTER = /^[a-z][a-z0-9_-]{0,31}$/;

/** Socle's address and the calendar adapter's name, or null (Availability off). */
export function availabilityConfigFrom(source: {
  SOCLE_API_URL?: string;
  SOCLE_CALENDAR_ADAPTER?: string;
  NODE_ENV?: string;
}): AvailabilityConfig | null {
  const apiUrl = socleApiUrlFrom(source);
  const calendarAdapter = source.SOCLE_CALENDAR_ADAPTER?.trim() ?? "";
  if (!apiUrl || !ADAPTER.test(calendarAdapter)) return null;
  return { apiUrl, calendarAdapter };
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

/** Who Socle says is calling. The person's ID is left out: EisenQ has no use for it. */
export interface AvailabilityCaller {
  kind: string; // "user" for a signed-in person
  client: string | null; // EisenQ's Socle name, or "unlisted"
  scopes: string[];
}

// ---- What can go wrong ----

/**
 * Socle's problem, without its words. Decide with the status and the type's
 * last segment, such as "person-not-found"; the gateway's own problems read
 * "unknown". `auth` is the WWW-Authenticate error: on "invalid_token", refresh
 * the token once and try once more.
 */
export type AvailabilityProblem = SocleProblem & {
  requestId?: string;
  auth?: "invalid_token" | "insufficient_scope";
};
/** Refused here, before anything was sent. */
export type AvailabilityNotSent = {
  kind: "not-sent";
  reason: "access-token" | "person-id" | "source-id";
};
export type AvailabilityFailure =
  | AvailabilityProblem
  | SocleUnreachable
  | AvailabilityNotSent;
export type AvailabilityResult<T> =
  | { kind: "ok"; value: T }
  | AvailabilityFailure;

const JWT = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;
const PERSON_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CHOSEN_ID = /^[A-Za-z0-9._~-]{1,200}$/;
const RESERVED_SOURCE = "overrides";
const REQUEST_ID = /^[A-Za-z0-9-]{1,64}$/;
const AUTH_ERROR = /\berror="(invalid_token|insufficient_scope)"/;

async function availabilityProblem(res: Response): Promise<AvailabilityProblem> {
  const requestId = res.headers.get("x-request-id") ?? "";
  const auth = AUTH_ERROR.exec(res.headers.get("www-authenticate") ?? "")?.[1] as
    | AvailabilityProblem["auth"]
    | undefined;
  return {
    ...(await problemFrom(res)),
    ...(REQUEST_ID.test(requestId) ? { requestId } : {}),
    ...(auth ? { auth } : {}),
  };
}

const notSent = (reason: AvailabilityNotSent["reason"]): AvailabilityNotSent => ({
  kind: "not-sent",
  reason,
});

export interface AvailabilityDeps {
  fetchImpl?: typeof fetch;
  /** Waits before a retry. Tests pass one that doesn't wait. */
  pause?: (ms: number) => Promise<void>;
}

/**
 * The calls, for one signed-in person. `accessToken` is their access token
 * from Socle's sign-in, a JWT: it is sent to Socle and kept nowhere here.
 */
export function createAvailabilityClient(
  config: AvailabilityConfig,
  accessToken: string,
  deps: AvailabilityDeps = {},
) {
  const fetchImpl = deps.fetchImpl ?? fetch;
  const pause =
    deps.pause ??
    ((ms: number) => new Promise<void>((done) => setTimeout(done, ms)));

  async function send<T>(
    method: "GET" | "PUT" | "POST" | "DELETE",
    path: string,
    body: unknown,
    expect: 200 | 204,
    read: (json: unknown) => T | null,
  ): Promise<AvailabilityResult<T>> {
    if (!JWT.test(accessToken)) return notSent("access-token");
    let unavailable = 0;
    let unclosed = 0;
    for (;;) {
      let res: Response;
      try {
        res = await fetchImpl(`${config.apiUrl}/v1${path}`, {
          method,
          headers: {
            Authorization: `Bearer ${accessToken}`,
            Accept: "application/json",
            ...(body === undefined ? {} : { "Content-Type": "application/json" }),
          },
          body: body === undefined ? undefined : JSON.stringify(body),
          cache: "no-store",
          // Never follow a redirect with the token.
          redirect: "error",
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
      } catch (err) {
        return unreachable(err);
      }
      const unexpected = async (): Promise<AvailabilityProblem> => ({
        ...(await availabilityProblem(res)),
        type: "unexpected-answer",
      });
      if (res.status === expect) {
        if (expect === 204) return { kind: "ok", value: null as T };
        let json: unknown;
        try {
          json = await res.json();
        } catch {
          // Streamed, and it didn't close: failed. Asked again once.
          if (unclosed++ < 1) {
            await pause(UNCLOSED_PAUSE_MS);
            continue;
          }
          return unexpected();
        }
        const value = read(json);
        return value === null ? unexpected() : { kind: "ok", value };
      }
      if (res.ok) return unexpected();
      const problem = await availabilityProblem(res);
      if (
        res.status === 503 &&
        problem.type !== "calendars-not-set-up" &&
        unavailable < UNAVAILABLE_PAUSES_MS.length
      ) {
        await pause(UNAVAILABLE_PAUSES_MS[unavailable++]!);
        continue;
      }
      return problem;
    }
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
        { adapter: config.calendarAdapter, hardness: "hard" },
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
      );
    },
  };
}

export type AvailabilityClient = ReturnType<typeof createAvailabilityClient>;

/** The client from EisenQ's variables, or null when Socle isn't set up (Preview, local). */
export function availabilityClient(accessToken: string): AvailabilityClient | null {
  const config = availabilityConfigFrom(env);
  return config ? createAvailabilityClient(config, accessToken) : null;
}
