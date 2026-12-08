import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import {
  AVAILABILITY_SCOPES,
  CALENDAR_SOURCE_IDS,
  PERSON_TYPE,
  availabilityConfigFrom,
  createAvailabilityClient,
} from "~/server/socle-availability";
import { appSources } from "~/test/source-scan";

// Socle's Availability client, against recorded answers only
// (src/test/recordings/socle-availability/README.md). No network: each test
// hands the client the answers it will get.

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

const config = { apiUrl: "https://socle.test", calendarAdapter: "adapter-from-the-setting" };
// Made up, in a JWT's shape. The person's ID is the guide's own example.
const TOKEN = "made-up-header.made-up-payload.made-up-signature";
const PERSON = "3f2a1b0c-9d8e-4f7a-8b6c-5d4e3f2a1b0c";
const REQUEST_ID = "7900067e-3fbe-4bd7-8b2b-f7ac13e48b72";

/** A client that gets these answers, in order, and never waits. */
function clientWith(...answers: (string | Response | Error)[]) {
  const queue = [...answers];
  const fetchImpl = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => {
    const next = queue.shift();
    if (next === undefined) throw new Error("The client called Socle more often than the test expected.");
    if (next instanceof Error) throw next;
    return typeof next === "string" ? answer(next) : next;
  });
  const pause = vi.fn(async (_ms: number) => undefined);
  const client = createAvailabilityClient(config, TOKEN, { fetchImpl, pause });
  const sent = (n = 0) => {
    const [url, init] = fetchImpl.mock.calls[n]!;
    return {
      url: url instanceof Request ? url.url : url.toString(),
      method: init?.method,
      headers: new Headers(init?.headers),
      body: init?.body === undefined ? undefined : (JSON.parse(init.body as string) as unknown),
      redirect: init?.redirect,
      cache: init?.cache,
    };
  };
  return { client, fetchImpl, pause, sent };
}

describe("availabilityConfigFrom", () => {
  it("is off without Socle's address or the adapter's name", () => {
    expect(availabilityConfigFrom({})).toBeNull();
    expect(availabilityConfigFrom({ SOCLE_API_URL: "https://socle-services.app" })).toBeNull();
    expect(availabilityConfigFrom({ SOCLE_CALENDAR_ADAPTER: "some-adapter" })).toBeNull();
    expect(
      availabilityConfigFrom({ SOCLE_API_URL: "https://socle-services.app/", SOCLE_CALENDAR_ADAPTER: "some-adapter" }),
    ).toEqual({ apiUrl: "https://socle-services.app", calendarAdapter: "some-adapter" });
  });

  it("needs https, as notifications do, and a short lowercase adapter name", () => {
    const at = (url: string, adapter = "some-adapter", NODE_ENV?: string) =>
      availabilityConfigFrom({ SOCLE_API_URL: url, SOCLE_CALENDAR_ADAPTER: adapter, NODE_ENV });
    expect(at("http://socle-services.app")).toBeNull();
    expect(at("http://localhost:8787")).toBeNull();
    expect(at("http://localhost:8787", "some-adapter", "development")).not.toBeNull();
    expect(at("https://socle-services.app", "Some Adapter")).toBeNull();
    expect(at("https://socle-services.app", "../push")).toBeNull();
  });

  it("needs no API key: Availability answers a key 403", () => {
    expect(
      availabilityConfigFrom({ SOCLE_API_URL: "https://socle-services.app", SOCLE_CALENDAR_ADAPTER: "some-adapter" }),
    ).not.toHaveProperty("apiKey");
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

  it("sends nothing with a token that isn't a JWT, such as an API key or an opaque token", async () => {
    for (const token of ["", "ak_made_up_api_key", "oat_made_up_opaque_token"]) {
      const fetchImpl = vi.fn();
      const client = createAvailabilityClient(config, token, { fetchImpl });
      expect(await client.whoami()).toEqual({ kind: "not-sent", reason: "access-token" });
      expect(fetchImpl).not.toHaveBeenCalled();
    }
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
      type: "unknown",
      pointers: ["/start"],
      requestId: REQUEST_ID,
    });
  });

  it("say when the token must be refreshed", async () => {
    const { client, fetchImpl } = clientWith("problem.401.invalid-token");
    expect(await client.whoami()).toMatchObject({ kind: "problem", status: 401, auth: "invalid_token" });
    // The sign-in refreshes and tries once more: the client itself doesn't.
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
    expect(await clientWith(timeout).client.whoami()).toEqual({ kind: "unreachable", reason: "timeout" });
    expect(await clientWith(new TypeError("fetch failed")).client.whoami()).toEqual({ kind: "unreachable", reason: "network" });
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
    expect(await client.whenFree(PERSON, query)).toMatchObject({ kind: "problem", status: 200, type: "unexpected-answer" });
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
