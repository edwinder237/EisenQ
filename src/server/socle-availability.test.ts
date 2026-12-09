import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import {
  AVAILABILITY_SCOPES,
  CALENDAR_SOURCE_IDS,
  EVENT_NAMES_SCOPE,
  PERSON_TYPE,
  calendarAdapterFrom,
  createAvailabilityClient,
} from "~/server/socle-availability";
import { createSocleClient, type SocleTokens } from "~/vendor/socle-client";
import { appSources } from "~/test/source-scan";

// Socle's Availability client, against recorded answers only
// (src/test/recordings/socle-availability/README.md). No network: each test
// hands Socle's shared client, which carries every call, the answers it will
// get. So these also check that EisenQ's copy of that client behaves as the
// guide says.

const RECORDINGS = join(dirname(fileURLToPath(import.meta.url)), "../test/recordings/socle-availability");

type Recording = {
  origin: string;
  status: number;
  headers: Record<string, string>;
  body?: unknown;
  raw?: string;
};

function recording(name: string): Recording {
  return JSON.parse(readFileSync(join(RECORDINGS, `${name}.json`), "utf8")) as Recording;
}

function answer(name: string): Response {
  const { status, headers, body, raw } = recording(name);
  return new Response(raw ?? (body === undefined ? null : JSON.stringify(body)), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

// Made up, in a JWT's shape. The person's ID is the guide's own example.
const TOKEN = "made-up-header.made-up-payload.made-up-signature";
const PERSON = "3f2a1b0c-9d8e-4f7a-8b6c-5d4e3f2a1b0c";
const REQUEST_ID = "7900067e-3fbe-4bd7-8b2b-f7ac13e48b72";
// A made-up sign-in server, and what it answers. Nothing here is a real token.
const SIGN_IN = "https://sign-in.socle.test";
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const signInMetadata = () =>
  json({
    issuer: SIGN_IN,
    authorization_endpoint: `${SIGN_IN}/oauth/authorize`,
    token_endpoint: `${SIGN_IN}/oauth/token`,
    revocation_endpoint: `${SIGN_IN}/oauth/token/revoke`,
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["client_secret_basic"],
  });
const NEW_TOKEN = "newer-header.newer-payload.newer-signature";

/** A client that gets these answers, in order, and never waits. Its person holds a token that doesn't expire and can't be refreshed. */
function clientWith(...answers: (string | Response | Error)[]) {
  return clientFor({ accessToken: TOKEN, scopes: [...AVAILABILITY_SCOPES] }, ...answers);
}

/** The same, for a person with these tokens. */
function clientFor(first: SocleTokens, ...answers: (string | Response | Error)[]) {
  const queue = [...answers];
  const fetchImpl = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => {
    const next = queue.shift();
    if (next === undefined) throw new Error("The client called Socle more often than the test expected.");
    if (next instanceof Error) throw next;
    return typeof next === "string" ? answer(next) : next;
  });
  const pause = vi.fn(async (_ms: number) => undefined);
  const socle = createSocleClient({
    clientId: "made-up-client",
    clientSecret: "made-up-secret",
    redirectUri: "https://eisenq.test/api/socle/callback",
    scopes: [...AVAILABILITY_SCOPES, "offline_access"],
    api: "https://socle.test",
    issuer: SIGN_IN,
    fetch: fetchImpl as typeof fetch,
    pause,
  });
  let tokens: SocleTokens | null = first;
  const saved: (SocleTokens | null)[] = [];
  const session = socle.forPerson({
    load: async () => tokens,
    save: async (next) => {
      tokens = next;
      saved.push(next);
    },
  });
  const client = createAvailabilityClient((request) => session.request(request), "adapter-from-the-setting");
  const sent = (n = 0) => {
    const [url, init] = fetchImpl.mock.calls[n]!;
    return {
      url: url instanceof Request ? url.url : url.toString(),
      method: init?.method,
      headers: new Headers(init?.headers),
      // JSON to Socle; a form to the sign-in's server.
      body: init?.body === undefined || !new Headers(init.headers).get("content-type")?.includes("json") ? undefined : (JSON.parse(init.body as string) as unknown),
      redirect: init?.redirect,
      cache: init?.cache,
    };
  };
  return { client, fetchImpl, pause, sent, saved };
}

describe("calendarAdapterFrom", () => {
  it("takes a short lowercase name, and nothing else", () => {
    expect(calendarAdapterFrom({})).toBeNull();
    expect(calendarAdapterFrom({ SOCLE_CALENDAR_ADAPTER: " some-adapter " })).toBe("some-adapter");
    expect(calendarAdapterFrom({ SOCLE_CALENDAR_ADAPTER: "Some Adapter" })).toBeNull();
    expect(calendarAdapterFrom({ SOCLE_CALENDAR_ADAPTER: "../push" })).toBeNull();
  });
});

describe("every call", () => {
  it("goes with the person's token, as JSON, and never follows a redirect", async () => {
    const { client, sent } = clientWith("whoami.200");
    await client.whoami();
    expect(sent().url).toBe("https://socle.test/v1/system/whoami");
    expect(sent().method).toBe("GET");
    expect(sent().headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
    expect(sent().headers.get("accept")).toBe("application/json");
    expect(sent().headers.has("content-type")).toBe(false);
    expect(sent().redirect).toBe("error");
    expect(sent().cache).toBe("no-store");
  });

  it("sends nothing with a person ID that isn't a UUID, or a source ID Socle wouldn't take", async () => {
    const { client, fetchImpl } = clientWith();
    expect(await client.getPerson("../groups")).toEqual({ kind: "not-sent", reason: "person-id" });
    expect(await client.putPerson("marc", { type: PERSON_TYPE, timeZone: "America/Toronto" })).toEqual({ kind: "not-sent", reason: "person-id" });
    expect(await client.deletePerson("")).toEqual({ kind: "not-sent", reason: "person-id" });
    expect(await client.listSources("not-a-uuid")).toEqual({ kind: "not-sent", reason: "person-id" });
    expect(await client.whenFree("not-a-uuid", { start: "a", end: "b" })).toEqual({ kind: "not-sent", reason: "person-id" });
    expect(await client.putCalendarSource("not-a-uuid", "calendar-1")).toEqual({ kind: "not-sent", reason: "person-id" });
    expect(await client.putCalendarSource(PERSON, "some one@example.com")).toEqual({ kind: "not-sent", reason: "source-id" });
    expect(await client.deleteSource(PERSON, "a/b")).toEqual({ kind: "not-sent", reason: "source-id" });
    expect(await client.connectLink(PERSON, "overrides", { expectedEmail: "someone@example.com" })).toEqual({ kind: "not-sent", reason: "source-id" });
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe("whoami", () => {
  it("answers EisenQ's Socle name and its scopes, without the person's ID", async () => {
    const { client } = clientWith("whoami.200");
    expect(await client.whoami()).toEqual({
      kind: "ok",
      value: { kind: "user", client: "eisenq", scopes: [...AVAILABILITY_SCOPES] },
    });
  });

  it("shows a client Socle doesn't list, with no scope", async () => {
    const { client } = clientWith("whoami.unlisted.200");
    expect(await client.whoami()).toEqual({ kind: "ok", value: { kind: "user", client: "unlisted", scopes: [] } });
  });
});

describe("the person", () => {
  const input = {
    type: PERSON_TYPE,
    timeZone: "America/Toronto",
    workingPattern: { type: "weekly" as const, days: { mon: [{ start: "09:00", end: "17:00" }] } },
  };

  it("is registered whole, under its ID in lower case", async () => {
    const { client, sent } = clientWith("person.200");
    const result = await client.putPerson(PERSON.toUpperCase(), input);
    expect(sent().method).toBe("PUT");
    expect(sent().url).toBe(`https://socle.test/v1/availability/people/${PERSON}`);
    expect(sent().headers.get("content-type")).toBe("application/json");
    expect(sent().body).toEqual(input);
    expect(result).toEqual({ kind: "ok", value: recording("person.200").body });
  });

  it("is read, and its answer can be put back as it is", async () => {
    const { client, sent } = clientWith("person.200", "person.200");
    const read = await client.getPerson(PERSON);
    expect(sent(0).method).toBe("GET");
    if (read.kind !== "ok") throw new Error("expected the person");
    await client.putPerson(PERSON, read.value);
    expect(sent(1).body).toEqual(recording("person.200").body);
  });

  it("that isn't registered yet answers person-not-found, with the request ID", async () => {
    const { client } = clientWith("problem.404.person-not-found");
    expect(await client.getPerson(PERSON)).toEqual({
      kind: "problem",
      status: 404,
      type: "person-not-found",
      requestId: REQUEST_ID,
    });
  });

  it("is deleted with one call, and a 204 has no body", async () => {
    const { client, sent } = clientWith(new Response(null, { status: 204 }));
    expect(await client.deletePerson(PERSON)).toEqual({ kind: "ok", value: null });
    expect(sent().method).toBe("DELETE");
    expect(sent().url).toBe(`https://socle.test/v1/availability/people/${PERSON}`);
    expect(sent().body).toBeUndefined();
  });
});

describe("calendar sources", () => {
  it("are registered hard, with the adapter's name from the setting", async () => {
    const { client, sent } = clientWith("source.calendar.pending.200");
    const result = await client.putCalendarSource(PERSON, CALENDAR_SOURCE_IDS[0]);
    expect(sent().method).toBe("PUT");
    expect(sent().url).toBe(`https://socle.test/v1/availability/people/${PERSON}/sources/calendar-1`);
    expect(sent().body).toEqual({ adapter: "adapter-from-the-setting", hardness: "hard" });
    expect(result).toMatchObject({ kind: "ok", value: { id: "calendar-1", status: "pending", lastSyncedAt: null } });
  });

  it("are listed with each one's status and last good read", async () => {
    const { client, sent } = clientWith("sources.200");
    const result = await client.listSources(PERSON);
    expect(sent().url).toBe(`https://socle.test/v1/availability/people/${PERSON}/sources`);
    if (result.kind !== "ok") throw new Error("expected the sources");
    expect(result.value.map((s) => [s.id, s.status, s.lastSyncedAt])).toEqual([
      ["calendar-1", "connected", "2026-06-02T13:05:00Z"],
      ["calendar-2", "disconnected", "2026-05-30T08:00:00Z"],
    ]);
  });

  it("are deleted with one call", async () => {
    const { client, sent } = clientWith(new Response(null, { status: 204 }));
    expect(await client.deleteSource(PERSON, "calendar-2")).toEqual({ kind: "ok", value: null });
    expect(sent().method).toBe("DELETE");
    expect(sent().url).toBe(`https://socle.test/v1/availability/people/${PERSON}/sources/calendar-2`);
  });

  it("have neutral IDs", () => {
    expect(CALENDAR_SOURCE_IDS).toEqual(["calendar-1", "calendar-2"]);
  });
});

describe("event names", () => {
  const SETTING = `https://socle.test/v1/availability/people/${PERSON}/sources/calendar-1/event-titles`;

  it("are off or on for one calendar, read with one call", async () => {
    const { client, sent } = clientWith("event-titles.setting.off.200");
    expect(await client.getEventNamesSetting(PERSON, "calendar-1")).toEqual({ kind: "ok", value: false });
    expect([sent().method, sent().url, sent().body]).toEqual(["GET", SETTING, undefined]);
  });

  it("are turned on or off with the setting alone in the body", async () => {
    const on = clientWith("event-titles.setting.on.200");
    expect(await on.client.putEventNamesSetting(PERSON, "calendar-1", true)).toEqual({ kind: "ok", value: true });
    expect([on.sent().method, on.sent().url, on.sent().body]).toEqual(["PUT", SETTING, { show: true }]);
    const off = clientWith("event-titles.setting.off.200");
    expect(await off.client.putEventNamesSetting(PERSON, "calendar-1", false)).toEqual({ kind: "ok", value: false });
    expect(off.sent().body).toEqual({ show: false });
  });

  it("can't be turned on without their own scope, and only a calendar has them", async () => {
    const refused = clientWith("problem.403.insufficient-scope");
    expect(await refused.client.putEventNamesSetting(PERSON, "calendar-1", true)).toMatchObject({ kind: "problem", status: 403 });
    const other = clientWith("problem.409.not-a-calendar-source");
    expect(await other.client.putEventNamesSetting(PERSON, "calendar-1", true)).toMatchObject({
      kind: "problem",
      status: 409,
      type: "not-a-calendar-source",
    });
  });

  it("are read for a window, with the window alone in the address", async () => {
    const { client, sent } = clientWith("event-titles.200");
    const result = await client.eventNames(PERSON, { start: "2026-06-02T09:00:00-04:00", end: "2026-06-15T09:00:00-04:00" });
    const url = new URL(sent().url);
    expect(sent().method).toBe("GET");
    expect(url.origin + url.pathname).toBe(`https://socle.test/v1/availability/people/${PERSON}/event-titles`);
    expect([...url.searchParams]).toEqual([
      ["start", "2026-06-02T09:00:00-04:00"],
      ["end", "2026-06-15T09:00:00-04:00"],
    ]);
    expect(result).toEqual({
      kind: "ok",
      value: {
        start: "2026-06-02T13:00:00.000Z",
        end: "2026-06-15T13:00:00.000Z",
        events: [
          { title: "Made-up clinic visit", start: "2026-06-02T14:00:00.000Z", end: "2026-06-02T15:00:00.000Z", allDay: false },
          { title: "Quarterly planning", start: "2026-06-02T15:00:00.000Z", end: "2026-06-02T16:00:00.000Z", allDay: false },
          { title: "Day off", start: "2026-06-08", end: "2026-06-09", allDay: true },
        ],
        calendarsNotRead: 0,
      },
    });
  });

  it("pass on a name, a start, an end and all-day, and nothing else Socle might send", async () => {
    const { client } = clientWith("event-titles.more-than-a-name.200");
    const result = await client.eventNames(PERSON, { start: "2026-06-02T13:00:00Z", end: "2026-06-15T13:00:00Z" });
    if (result.kind !== "ok") throw new Error("expected the names");
    expect(Object.keys(result.value).sort()).toEqual(["calendarsNotRead", "end", "events", "start"]);
    expect(result.value.events.map((event) => Object.keys(event).sort())).toEqual([["allDay", "end", "start", "title"]]);
    expect(JSON.stringify(result.value)).not.toMatch(/made-up notes|made-up room|someone@example|made-up-event-id|made-up calendar name/);
  });

  it("refuse an answer whose name is longer than the contract allows", async () => {
    const { client } = clientWith("event-titles.name-too-long.200");
    expect(await client.eventNames(PERSON, { start: "2026-06-02T13:00:00Z", end: "2026-06-15T13:00:00Z" })).toMatchObject({
      kind: "problem",
      type: "unexpected-answer",
    });
  });

  it("say how many calendars couldn't be read, and need their own scope", async () => {
    const notRead = clientWith("event-titles.not-read.200");
    expect(await notRead.client.eventNames(PERSON, { start: "2026-06-02T13:00:00Z", end: "2026-06-15T13:00:00Z" })).toMatchObject({
      kind: "ok",
      value: { events: [], calendarsNotRead: 1 },
    });
    const refused = clientWith("problem.403.insufficient-scope");
    expect(await refused.client.eventNames(PERSON, { start: "2026-06-02T13:00:00Z", end: "2026-06-15T13:00:00Z" })).toMatchObject({
      kind: "problem",
      status: 403,
    });
    expect(EVENT_NAMES_SCOPE).toBe("availability:event-titles");
    expect(AVAILABILITY_SCOPES).not.toContain(EVENT_NAMES_SCOPE);
  });
});

describe("the connect link", () => {
  it("is asked for with the expected account and where to come back, and nothing else", async () => {
    const { client, sent } = clientWith("connect.200");
    const result = await client.connectLink(PERSON, "calendar-1", {
      expectedEmail: "someone@example.com",
      returnUrl: "https://eisenq.test/dashboard",
    });
    expect(sent().method).toBe("POST");
    expect(sent().url).toBe(`https://socle.test/v1/availability/people/${PERSON}/sources/calendar-1/connect`);
    expect(sent().body).toEqual({ expectedEmail: "someone@example.com", returnUrl: "https://eisenq.test/dashboard" });
    expect(result).toEqual({ kind: "ok", value: recording("connect.200").body });
  });

  it("leaves the return address out when there's none", async () => {
    const { client, sent } = clientWith("connect.200");
    await client.connectLink(PERSON, "calendar-1", { expectedEmail: "someone@example.com" });
    expect(sent().body).toEqual({ expectedEmail: "someone@example.com" });
  });

  it("is refused when it isn't an https address", async () => {
    for (const url of ["http://sign-in.example/connect", "javascript:alert(1)", "not a link"]) {
      const { client } = clientWith(Response.json({ url, expiresAt: "2026-06-02T13:20:00Z" }));
      expect(await client.connectLink(PERSON, "calendar-1", { expectedEmail: "someone@example.com" })).toMatchObject({
        kind: "problem",
        type: "unexpected-answer",
      });
    }
  });

  it("answers too-many-calendars past 2 accounts", async () => {
    const { client } = clientWith("problem.409.too-many-calendars");
    expect(await client.connectLink(PERSON, "calendar-1", { expectedEmail: "someone@example.com" })).toMatchObject({
      kind: "problem",
      status: 409,
      type: "too-many-calendars",
    });
  });
});

describe("when am I free?", () => {
  const query = { start: "2026-06-02T09:00:00-04:00", end: "2026-06-02T17:00:00-04:00", durationMinutes: 60 };

  it("asks query 1 about the one person, in the body", async () => {
    const { client, sent } = clientWith("entity-free.available.200");
    const result = await client.whenFree(PERSON, query);
    expect(sent().method).toBe("POST");
    expect(sent().url).toBe("https://socle.test/v1/availability/queries/entity-free");
    expect(sent().body).toEqual({
      entity: { kind: "person", id: PERSON },
      window: { start: query.start, end: query.end },
      durationMinutes: 60,
    });
    if (result.kind !== "ok") throw new Error("expected an answer");
    expect(result.value.result.status).toBe("available");
    expect(result.value.result.free).toEqual([
      { start: "2026-06-02T09:00:00-04:00", end: "2026-06-02T10:00:00-04:00" },
      { start: "2026-06-02T12:00:00-04:00", end: "2026-06-02T17:00:00-04:00" },
    ]);
  });

  it("leaves the duration out when the whole window is meant", async () => {
    const { client, sent } = clientWith("entity-free.available.200");
    await client.whenFree(PERSON, { start: query.start, end: query.end });
    expect(sent().body).not.toHaveProperty("durationMinutes");
  });

  it("answers why not, with the conflict behind the reason", async () => {
    const { client } = clientWith("entity-free.unavailable.200");
    const result = await client.whenFree(PERSON, query);
    if (result.kind !== "ok") throw new Error("expected an answer");
    expect(result.value.result).toMatchObject({
      status: "unavailable",
      reasons: ["busy"],
      free: [],
      conflicts: [{ reason: "busy", sourceId: "calendar-1" }],
    });
  });

  it("answers unknown, never free, for a calendar Socle can't read", async () => {
    const { client } = clientWith("entity-free.unknown.200");
    const result = await client.whenFree(PERSON, query);
    if (result.kind !== "ok") throw new Error("expected an answer");
    expect(result.value.result.status).toBe("unknown");
    expect(result.value.result.reasons).toEqual(["unknown_calendar_disconnected"]);
    expect(result.value.result.free).toEqual([]);
  });

  it("refuses a status it doesn't know, so nothing unknown is shown as free", async () => {
    const { client } = clientWith("entity-free.new-status.200");
    expect(await client.whenFree(PERSON, query)).toMatchObject({ kind: "problem", type: "unexpected-answer" });
  });
});

describe("problems", () => {
  it("are read without their words: the status, the type and the fields at fault", async () => {
    const { client } = clientWith("problem.400.invalid-fields");
    expect(await client.whenFree(PERSON, { start: "tomorrow", end: "later" })).toEqual({
      kind: "problem",
      status: 400,
      type: "about:blank",
      pointers: ["/start"],
      requestId: REQUEST_ID,
    });
  });

  it("say to connect again when Socle refuses a token that can't be refreshed", async () => {
    const { client, fetchImpl } = clientWith("problem.401.invalid-token");
    expect(await client.whoami()).toEqual({ kind: "sign-in-needed", reason: "expired" });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("say when the scope is missing, or the caller isn't a person", async () => {
    const scope = clientWith("problem.403.insufficient-scope");
    expect(await scope.client.connectLink(PERSON, "calendar-1", { expectedEmail: "someone@example.com" })).toMatchObject({
      kind: "problem",
      status: 403,
      auth: "insufficient_scope",
    });
    const key = clientWith("problem.403.caller-not-a-person");
    expect(await key.client.getPerson(PERSON)).toMatchObject({ kind: "problem", status: 403, type: "caller-not-a-person" });
  });

  it("carry how long to wait after too many refused credentials, and aren't retried", async () => {
    const { client, fetchImpl, pause } = clientWith("problem.429.too-many-refused");
    expect(await client.whoami()).toMatchObject({ kind: "problem", status: 429, retryAfterSeconds: 30 });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(pause).not.toHaveBeenCalled();
  });

  it("report a call that got no answer", async () => {
    const timeout = Object.assign(new Error("timed out"), { name: "TimeoutError" });
    expect(await clientWith(timeout).client.whoami()).toEqual({ kind: "unreachable", at: "socle", reason: "timeout" });
    expect(await clientWith(new TypeError("fetch failed")).client.whoami()).toEqual({ kind: "unreachable", at: "socle", reason: "network" });
  });
});

describe("trying again", () => {
  const query = { start: "2026-06-02T09:00:00-04:00", end: "2026-06-02T17:00:00-04:00", durationMinutes: 60 };

  it("tries a 503 twice more at most, after 2 s then 5 s", async () => {
    const { client, fetchImpl, pause } = clientWith(
      "problem.503.availability-unavailable",
      "problem.503.availability-unavailable",
      "problem.503.availability-unavailable",
    );
    expect(await client.whenFree(PERSON, query)).toMatchObject({ kind: "problem", status: 503, type: "availability-unavailable" });
    expect(fetchImpl).toHaveBeenCalledTimes(3);
    expect(pause.mock.calls).toEqual([[2000], [5000]]);
  });

  it("stops trying as soon as Socle answers", async () => {
    const { client, fetchImpl } = clientWith("problem.503.availability-unavailable", "entity-free.available.200");
    expect(await client.whenFree(PERSON, query)).toMatchObject({ kind: "ok" });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("doesn't try again when calendars aren't set up in Socle: there's nothing to do", async () => {
    const { client, fetchImpl, pause } = clientWith("problem.503.calendars-not-set-up");
    expect(await client.putCalendarSource(PERSON, "calendar-1")).toMatchObject({ kind: "problem", status: 503, type: "calendars-not-set-up" });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(pause).not.toHaveBeenCalled();
  });

  it("asks again once when an answer's JSON doesn't close", async () => {
    const { client, fetchImpl, pause } = clientWith("entity-free.unclosed.200", "entity-free.available.200");
    expect(await client.whenFree(PERSON, query)).toMatchObject({ kind: "ok" });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(pause.mock.calls).toEqual([[2000]]);
  });

  it("gives up when it doesn't close a second time", async () => {
    const { client, fetchImpl } = clientWith("entity-free.unclosed.200", "entity-free.unclosed.200");
    expect(await client.whenFree(PERSON, query)).toMatchObject({ kind: "problem", status: 200, type: "unreadable-answer" });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("doesn't try a refused request again", async () => {
    for (const name of ["problem.400.invalid-fields", "problem.401.invalid-token", "problem.404.person-not-found", "problem.409.too-many-calendars"]) {
      const { client, fetchImpl } = clientWith(name);
      await client.getPerson(PERSON);
      expect(fetchImpl, name).toHaveBeenCalledTimes(1);
    }
  });
});

describe("the refresh, by Socle's shared client", () => {
  const REFRESH = "made-up-refresh-token-0000";
  const refreshed = () =>
    json({ access_token: NEW_TOKEN, token_type: "Bearer", expires_in: 86400, refresh_token: "made-up-refresh-token-1111" });

  it("refreshes once when Socle refuses the token, saves the new tokens, and tries once more", async () => {
    const { client, sent, saved, fetchImpl } = clientFor(
      { accessToken: TOKEN, refreshToken: REFRESH, scopes: [...AVAILABILITY_SCOPES] },
      "problem.401.invalid-token",
      signInMetadata(),
      refreshed(),
      "whoami.200",
    );
    expect(await client.whoami()).toMatchObject({ kind: "ok", value: { client: "eisenq" } });
    expect(fetchImpl).toHaveBeenCalledTimes(4);
    // The secret and the refresh token go to the sign-in's server, never to Socle.
    expect(sent(2).url).toBe(`${SIGN_IN}/oauth/token`);
    expect(sent(2).headers.get("authorization")).toMatch(/^Basic /);
    expect(sent(0).headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
    expect(sent(3).headers.get("authorization")).toBe(`Bearer ${NEW_TOKEN}`);
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({ accessToken: NEW_TOKEN, refreshToken: "made-up-refresh-token-1111" });
  });

  it("refreshes before the call when the token is about to expire", async () => {
    const { client, sent } = clientFor(
      { accessToken: TOKEN, refreshToken: REFRESH, expiresAt: Date.now() + 30_000, scopes: [] },
      signInMetadata(),
      refreshed(),
      "whoami.200",
    );
    expect(await client.whoami()).toMatchObject({ kind: "ok" });
    expect(sent(2).url).toBe("https://socle.test/v1/system/whoami");
    expect(sent(2).headers.get("authorization")).toBe(`Bearer ${NEW_TOKEN}`);
  });

  it("erases the tokens and says to connect again when the refresh is refused", async () => {
    const { client, saved } = clientFor(
      { accessToken: TOKEN, refreshToken: REFRESH, expiresAt: Date.now() - 1000, scopes: [] },
      signInMetadata(),
      json({ error: "invalid_grant" }, 400),
    );
    expect(await client.whoami()).toEqual({ kind: "sign-in-needed", reason: "refresh-refused" });
    expect(saved).toEqual([null]);
  });

  it("answers nothing that holds a token, whatever fails", async () => {
    const { client } = clientFor(
      { accessToken: TOKEN, refreshToken: REFRESH, expiresAt: Date.now() - 1000, scopes: [] },
      signInMetadata(),
      json({ error: "server_error", error_description: `leaked ${REFRESH}` }, 500),
    );
    const failed = await client.whoami();
    expect(failed).toMatchObject({ kind: "auth-failed", step: "refresh", reason: "server-error", status: 500 });
    expect(JSON.stringify(failed)).not.toContain(REFRESH);
    expect(JSON.stringify(failed)).not.toContain(TOKEN);
  });
});

describe("the rules, in the code", () => {
  const clientCode = appSources().find((s) => s.file === "server/socle-availability.ts")!;

  it("writes the calendar adapter's name in one place only, src/env.js", () => {
    // The name Socle uses today, read from the setting's default so this
    // test doesn't write it either.
    const name = /SOCLE_CALENDAR_ADAPTER:[^]*?\.default\("([a-z][a-z0-9_-]*)"\)/.exec(
      appSources().find((s) => s.file === "env.js")!.text,
    )?.[1];
    expect(name).toBeTruthy();
    const written = appSources()
      .filter((s) => !s.file.startsWith("vendor/") && new RegExp(name!, "i").test(s.text))
      .map((s) => s.file);
    expect(written).toEqual(["env.js"]);
  });

  it("never reads EisenQ's API key, logs, or sets a timer that repeats", () => {
    expect(clientCode.text).not.toMatch(/SOCLE_API_KEY|apiKey/);
    expect(clientCode.text).not.toMatch(/console\./);
    expect(clientCode.text).not.toMatch(/setInterval/);
  });

  it("has a stated origin for every recorded answer, and no token or real address in any", () => {
    for (const file of readdirSync(RECORDINGS).filter((f) => f.endsWith(".json"))) {
      const text = readFileSync(join(RECORDINGS, file), "utf8");
      expect((JSON.parse(text) as Recording).origin, file).toMatch(/^(The guide's example|Built from the contract's schema|Made up)/);
      expect(text, file).not.toMatch(/eyJ|oat_|sk_live|@(?!example\.)/);
    }
  });
});
