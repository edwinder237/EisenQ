import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  availabilityStatus,
  connectCalendar,
  disconnectCalendar,
  disconnectSocle,
  removeAvailability,
  whenFree,
  type AvailabilityDeps,
} from "~/server/availability";
import { createAvailabilityClient } from "~/server/socle-availability";
import { socleConnection } from "~/server/socle-connection";
import { resetFakeDb, userSettingsCollection } from "~/test/fake-db";
import { OWNER, TZ, seedSettings } from "~/test/helpers";

// What the Availability screen does, against recorded answers only
// (src/test/recordings/socle-availability/README.md). The sign-in and the
// refresh aren't built, so each test hands the service a made-up access
// token, as the refresh will.

const testEnv = vi.hoisted(() => ({
  SETTINGS_ENCRYPTION_KEY: "0".repeat(64),
  SOCLE_API_URL: "https://socle.test" as string | undefined,
  SOCLE_CALENDAR_ADAPTER: "adapter-from-the-setting" as string | undefined,
  MCP_ORIGIN: undefined as string | undefined,
}));

vi.mock("~/server/db", () => import("~/test/fake-db"));
vi.mock("~/env", () => ({ env: testEnv }));

const RECORDINGS = join(dirname(fileURLToPath(import.meta.url)), "../test/recordings/socle-availability");
const PERSON = "3f2a1b0c-9d8e-4f7a-8b6c-5d4e3f2a1b0c";
const TOKEN = "made-up-header.made-up-payload.made-up-signature";
const REFRESH = "made-up-refresh-token-0000000000000000";
const REQUEST_ID = "7900067e-3fbe-4bd7-8b2b-f7ac13e48b72";
const ADDRESS = "someone@example.com";
const NOW = new Date("2026-06-02T13:00:00.500Z");
const PEOPLE = `/v1/availability/people/${PERSON}`;

function recorded(name: string): Response {
  const { status, headers, body } = JSON.parse(readFileSync(join(RECORDINGS, `${name}.json`), "utf8")) as {
    status: number;
    headers: Record<string, string>;
    body?: unknown;
  };
  return new Response(body === undefined ? null : JSON.stringify(body), { status, headers });
}
const noContent = () => new Response(null, { status: 204 });

/** Socle, answering each "METHOD path" with a recorded answer. Anything else fails the test. */
function socle(answers: Record<string, string | (() => Response | Promise<Response>)>) {
  const calls: { key: string; body: unknown }[] = [];
  const fetchImpl = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const key = `${init?.method} ${new URL(url instanceof Request ? url.url : url.toString()).pathname}`;
    calls.push({ key, body: init?.body ? (JSON.parse(init.body as string) as unknown) : undefined });
    const next = answers[key];
    if (next === undefined) throw new Error(`The service made a call the test didn't expect: ${key}`);
    return typeof next === "string" ? recorded(next) : next();
  });
  const deps: AvailabilityDeps = {
    access: async () => ({ kind: "ok", accessToken: TOKEN }),
    client: (accessToken) =>
      createAvailabilityClient({ apiUrl: "https://socle.test", calendarAdapter: "adapter-from-the-setting" }, accessToken, {
        fetchImpl,
        pause: async () => undefined,
      }),
    now: () => NOW,
  };
  return { deps, calls, keys: () => calls.map((c) => c.key) };
}

const stored = async () => JSON.stringify(await userSettingsCollection.findOne({ userId: OWNER }));

beforeEach(async () => {
  resetFakeDb();
  await seedSettings(OWNER);
  await socleConnection.save(OWNER, REFRESH);
});

describe("opening the screen", () => {
  it("asks Socle nothing when Socle isn't connected", async () => {
    await socleConnection.remove(OWNER);
    const { deps, calls } = socle({});
    expect(await availabilityStatus(OWNER, PERSON, deps)).toEqual({ connected: false, signInReady: false, calendars: null });
    expect(calls).toEqual([]);
  });

  it("shows each calendar's state and Socle's last read, with one call", async () => {
    const { deps, keys } = socle({ [`GET ${PEOPLE}/sources`]: "sources.200" });
    expect(await availabilityStatus(OWNER, PERSON, deps)).toEqual({
      connected: true,
      signInReady: false,
      calendars: [
        { slot: 1, state: "connected", lastReadAt: "2026-06-02T13:05:00Z" },
        { slot: 2, state: "disconnected", lastReadAt: "2026-05-30T08:00:00Z" },
      ],
    });
    expect(keys()).toEqual([`GET ${PEOPLE}/sources`]);
  });

  it("shows no calendar for a person Socle doesn't have yet", async () => {
    const { deps } = socle({ [`GET ${PEOPLE}/sources`]: "problem.404.person-not-found" });
    expect((await availabilityStatus(OWNER, PERSON, deps)).calendars).toEqual([
      { slot: 1, state: "none", lastReadAt: null },
      { slot: 2, state: "none", lastReadAt: null },
    ]);
  });

  it("says why when Socle can't be asked", async () => {
    const { deps } = socle({ [`GET ${PEOPLE}/sources`]: "problem.401.invalid-token" });
    expect(await availabilityStatus(OWNER, PERSON, deps)).toEqual({
      connected: true,
      signInReady: false,
      calendars: null,
      trouble: "sign-in-again",
    });
  });

  it("as the app is wired today, can't reach Socle: the refresh isn't built", async () => {
    // No deps: the real access. The test setup fails any network call.
    expect(await availabilityStatus(OWNER, PERSON)).toEqual({
      connected: true,
      signInReady: false,
      calendars: null,
      trouble: "sign-in-not-ready",
    });
    expect(await whenFree(OWNER, PERSON)).toEqual({ kind: "trouble", code: "sign-in-not-ready" });
    expect(await connectCalendar(OWNER, PERSON, 1, ADDRESS)).toEqual({ kind: "trouble", code: "sign-in-not-ready" });
    expect(await disconnectCalendar(OWNER, PERSON, 1)).toEqual({ kind: "trouble", code: "sign-in-not-ready" });
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe("Connect calendar", () => {
  const connect = {
    [`PUT ${PEOPLE}/sources/calendar-1`]: "source.calendar.pending.200",
    [`POST ${PEOPLE}/sources/calendar-1/connect`]: "connect.200",
  };

  it("registers the person first when Socle doesn't have them, with their zone and nothing else", async () => {
    const { deps, calls, keys } = socle({
      [`GET ${PEOPLE}`]: "problem.404.person-not-found",
      [`PUT ${PEOPLE}`]: "person.200",
      ...connect,
    });
    const result = await connectCalendar(OWNER, PERSON, 1, ` ${ADDRESS} `, deps);
    expect(result).toEqual({ kind: "ok", url: "https://sign-in.example/connect?state=made-up-and-leads-nowhere" });
    expect(keys()).toEqual([
      `GET ${PEOPLE}`,
      `PUT ${PEOPLE}`,
      `PUT ${PEOPLE}/sources/calendar-1`,
      `POST ${PEOPLE}/sources/calendar-1/connect`,
    ]);
    expect(calls[1]!.body).toEqual({ type: "person", timeZone: TZ });
    expect(calls[2]!.body).toEqual({ adapter: "adapter-from-the-setting", hardness: "hard" });
    expect(calls[3]!.body).toEqual({
      expectedEmail: ADDRESS,
      returnUrl: "https://www.eisenq.app/dashboard?settings=availability",
    });
  });

  it("never writes over a person Socle already has", async () => {
    const { deps, keys } = socle({ [`GET ${PEOPLE}`]: "person.200", ...connect });
    await connectCalendar(OWNER, PERSON, 1, ADDRESS, deps);
    expect(keys()).not.toContain(`PUT ${PEOPLE}`);
  });

  it("uses the second calendar's own neutral ID", async () => {
    const { deps, keys } = socle({
      [`GET ${PEOPLE}`]: "person.200",
      [`PUT ${PEOPLE}/sources/calendar-2`]: "source.calendar.pending.200",
      [`POST ${PEOPLE}/sources/calendar-2/connect`]: "connect.200",
    });
    expect((await connectCalendar(OWNER, PERSON, 2, ADDRESS, deps)).kind).toBe("ok");
    expect(keys()).toContain(`POST ${PEOPLE}/sources/calendar-2/connect`);
  });

  it("sends nothing without a Google account's address", async () => {
    const { deps, calls } = socle({});
    for (const address of ["", "someone", "someone@", "two words@example.com", "a@example.com, b@example.com"]) {
      expect(await connectCalendar(OWNER, PERSON, 1, address, deps)).toEqual({ kind: "trouble", code: "invalid-address" });
    }
    expect(calls).toEqual([]);
  });

  it("says when Socle already holds 2 accounts, with only the status, the type and the request ID to log", async () => {
    const { deps } = socle({
      [`GET ${PEOPLE}`]: "person.200",
      [`PUT ${PEOPLE}/sources/calendar-1`]: "source.calendar.pending.200",
      [`POST ${PEOPLE}/sources/calendar-1/connect`]: "problem.409.too-many-calendars",
    });
    expect(await connectCalendar(OWNER, PERSON, 1, ADDRESS, deps)).toEqual({
      kind: "trouble",
      code: "too-many-calendars",
      log: { status: 409, type: "too-many-calendars", requestId: REQUEST_ID },
    });
  });

  it("stops at the first refusal", async () => {
    const { deps, keys } = socle({ [`GET ${PEOPLE}`]: "problem.403.insufficient-scope" });
    expect(await connectCalendar(OWNER, PERSON, 1, ADDRESS, deps)).toMatchObject({ kind: "trouble", code: "not-allowed" });
    expect(keys()).toEqual([`GET ${PEOPLE}`]);
  });

  it("keeps neither the address nor the link", async () => {
    const before = await stored();
    const { deps } = socle({ [`GET ${PEOPLE}`]: "person.200", ...connect });
    await connectCalendar(OWNER, PERSON, 1, ADDRESS, deps);
    expect(await stored()).toBe(before);
  });
});

describe("Disconnect, on a calendar", () => {
  it("deletes that source in Socle", async () => {
    const { deps, keys } = socle({ [`DELETE ${PEOPLE}/sources/calendar-2`]: noContent });
    expect(await disconnectCalendar(OWNER, PERSON, 2, deps)).toEqual({ kind: "ok" });
    expect(keys()).toEqual([`DELETE ${PEOPLE}/sources/calendar-2`]);
  });

  it("counts one that's already gone as done", async () => {
    const { deps } = socle({ [`DELETE ${PEOPLE}/sources/calendar-1`]: "problem.404.person-not-found" });
    expect(await disconnectCalendar(OWNER, PERSON, 1, deps)).toEqual({ kind: "ok" });
  });

  it("says when Socle can't be reached, and leaves the token alone", async () => {
    const { deps } = socle({ [`DELETE ${PEOPLE}/sources/calendar-1`]: "problem.503.availability-unavailable" });
    expect(await disconnectCalendar(OWNER, PERSON, 1, deps)).toMatchObject({ kind: "trouble", code: "socle-unreachable" });
    expect(await socleConnection.connected(OWNER)).toBe(true);
  });
});

describe("When am I free?", () => {
  const QUERY = "POST /v1/availability/queries/entity-free";

  it("asks about the next 7 days, in stretches of 15 minutes or more", async () => {
    const { deps, calls } = socle({ [QUERY]: "entity-free.available.200" });
    await whenFree(OWNER, PERSON, deps);
    expect(calls[0]!.body).toEqual({
      entity: { kind: "person", id: PERSON },
      window: { start: "2026-06-02T13:00:00Z", end: "2026-06-09T13:00:00Z" },
      durationMinutes: 15,
    });
  });

  it("answers the free stretches, and what isn't free with its calendar's number", async () => {
    const { deps } = socle({ [QUERY]: "entity-free.available.200" });
    expect(await whenFree(OWNER, PERSON, deps)).toEqual({
      kind: "ok",
      answer: {
        from: "2026-06-02T09:00:00-04:00",
        to: "2026-06-02T17:00:00-04:00",
        status: "free",
        reasons: [],
        free: [
          { start: "2026-06-02T09:00:00-04:00", end: "2026-06-02T10:00:00-04:00" },
          { start: "2026-06-02T12:00:00-04:00", end: "2026-06-02T17:00:00-04:00" },
        ],
        conflicts: [{ reason: "busy", start: "2026-06-02T10:00:00-04:00", end: "2026-06-02T12:00:00-04:00", calendar: 1 }],
        lastReadAt: "2026-06-02T09:05:00-04:00",
      },
    });
  });

  it("answers busy with nothing free", async () => {
    const { deps } = socle({ [QUERY]: "entity-free.unavailable.200" });
    expect(await whenFree(OWNER, PERSON, deps)).toMatchObject({ kind: "ok", answer: { status: "busy", free: [], reasons: ["busy"] } });
  });

  it("answers unknown, never free, when Socle can't read a calendar", async () => {
    const { deps } = socle({ [QUERY]: "entity-free.unknown.200" });
    expect(await whenFree(OWNER, PERSON, deps)).toMatchObject({
      kind: "ok",
      answer: { status: "unknown", free: [], reasons: ["unknown_calendar_disconnected"], conflicts: [{ calendar: 2 }] },
    });
  });

  it("says to connect again when Socle refuses the token", async () => {
    const { deps } = socle({ [QUERY]: "problem.401.invalid-token" });
    expect(await whenFree(OWNER, PERSON, deps)).toMatchObject({ kind: "trouble", code: "sign-in-again" });
  });

  it("says to connect a calendar first when Socle doesn't have the person", async () => {
    const { deps } = socle({ [QUERY]: "problem.404.person-not-found" });
    expect(await whenFree(OWNER, PERSON, deps)).toMatchObject({ kind: "trouble", code: "not-registered" });
  });

  it("keeps nothing of the answer", async () => {
    const before = await stored();
    const { deps } = socle({ [QUERY]: "entity-free.available.200" });
    await whenFree(OWNER, PERSON, deps);
    expect(await stored()).toBe(before);
  });
});

describe("Disconnect Socle", () => {
  const SOURCES = [`DELETE ${PEOPLE}/sources/calendar-1`, `DELETE ${PEOPLE}/sources/calendar-2`];

  it("disconnects both calendars in Socle first, then deletes the token", async () => {
    // Whether the token was still saved as each calendar was disconnected.
    const tokenSaved: boolean[] = [];
    const disconnected = async () => {
      tokenSaved.push(await socleConnection.connected(OWNER));
      return noContent();
    };
    const { deps, keys } = socle({ [SOURCES[0]!]: disconnected, [SOURCES[1]!]: disconnected });
    expect(await disconnectSocle(OWNER, PERSON, deps)).toEqual({ kind: "ok", calendarsDisconnected: true });
    expect(keys()).toEqual(SOURCES);
    expect(tokenSaved).toEqual([true, true]);
    expect(await socleConnection.connected(OWNER)).toBe(false);
  });

  it("counts a calendar that was never connected, or a person Socle doesn't have, as done", async () => {
    const { deps } = socle({ [SOURCES[0]!]: "problem.404.person-not-found", [SOURCES[1]!]: "problem.404.person-not-found" });
    expect(await disconnectSocle(OWNER, PERSON, deps)).toEqual({ kind: "ok", calendarsDisconnected: true });
    expect(await socleConnection.connected(OWNER)).toBe(false);
  });

  it("keeps the token when Socle can't be reached, so no calendar is left being read", async () => {
    const { deps, keys } = socle({ [SOURCES[0]!]: noContent, [SOURCES[1]!]: "problem.503.availability-unavailable" });
    expect(await disconnectSocle(OWNER, PERSON, deps)).toMatchObject({ kind: "trouble", code: "socle-unreachable" });
    expect(keys().filter((key) => key === SOURCES[0])).toHaveLength(1);
    expect(await socleConnection.connected(OWNER)).toBe(true);
    // The next press finishes it.
    const again = socle({ [SOURCES[0]!]: "problem.404.person-not-found", [SOURCES[1]!]: noContent });
    expect(await disconnectSocle(OWNER, PERSON, again.deps)).toEqual({ kind: "ok", calendarsDisconnected: true });
    expect(await socleConnection.connected(OWNER)).toBe(false);
  });

  it("deletes a token Socle no longer takes, and says the calendars weren't disconnected", async () => {
    for (const refusal of ["problem.401.invalid-token", "problem.403.insufficient-scope"]) {
      await socleConnection.save(OWNER, REFRESH);
      const { deps, keys } = socle({ [SOURCES[0]!]: refusal });
      expect(await disconnectSocle(OWNER, PERSON, deps), refusal).toEqual({ kind: "ok", calendarsDisconnected: false });
      // It stops at the first refusal.
      expect(keys()).toEqual([SOURCES[0]]);
      expect(await socleConnection.connected(OWNER)).toBe(false);
    }
  });

  it("as the app is wired today, deletes the token and calls nothing: the refresh isn't built", async () => {
    expect(await disconnectSocle(OWNER, PERSON)).toEqual({ kind: "ok", calendarsDisconnected: false });
    expect(await socleConnection.connected(OWNER)).toBe(false);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("has nothing to do without a token", async () => {
    await socleConnection.remove(OWNER);
    const { deps, calls } = socle({});
    deps.access = undefined;
    expect(await disconnectSocle(OWNER, PERSON, deps)).toEqual({ kind: "ok", calendarsDisconnected: true });
    expect(calls).toEqual([]);
  });
});

describe("Remove my availability from Socle", () => {
  it("deletes the person in Availability with one call, and nothing in Contacts", async () => {
    const { deps, calls } = socle({ [`DELETE ${PEOPLE}`]: noContent });
    expect(await removeAvailability(OWNER, PERSON, deps)).toEqual({ kind: "ok" });
    expect(calls).toEqual([{ key: `DELETE ${PEOPLE}`, body: undefined }]);
    // Still connected to Socle: a calendar can be connected again.
    expect(await socleConnection.connected(OWNER)).toBe(true);
  });

  it("counts a person Socle doesn't have as done", async () => {
    const { deps } = socle({ [`DELETE ${PEOPLE}`]: "problem.404.person-not-found" });
    expect(await removeAvailability(OWNER, PERSON, deps)).toEqual({ kind: "ok" });
  });

  it("says so when Socle didn't delete", async () => {
    for (const [answer, code] of [
      ["problem.503.availability-unavailable", "socle-unreachable"],
      ["problem.401.invalid-token", "sign-in-again"],
      ["problem.403.insufficient-scope", "not-allowed"],
    ] as const) {
      const { deps } = socle({ [`DELETE ${PEOPLE}`]: answer });
      expect(await removeAvailability(OWNER, PERSON, deps), answer).toMatchObject({ kind: "trouble", code });
    }
  });

  it("is never part of another action: only its own press deletes the person", async () => {
    const answers = {
      [`GET ${PEOPLE}`]: "person.200",
      [`GET ${PEOPLE}/sources`]: "sources.200",
      [`PUT ${PEOPLE}/sources/calendar-1`]: "source.calendar.pending.200",
      [`POST ${PEOPLE}/sources/calendar-1/connect`]: "connect.200",
      [`DELETE ${PEOPLE}/sources/calendar-1`]: noContent,
      [`DELETE ${PEOPLE}/sources/calendar-2`]: noContent,
      "POST /v1/availability/queries/entity-free": "entity-free.available.200",
    };
    const { deps, keys } = socle(answers);
    await availabilityStatus(OWNER, PERSON, deps);
    await connectCalendar(OWNER, PERSON, 1, ADDRESS, deps);
    await whenFree(OWNER, PERSON, deps);
    await disconnectCalendar(OWNER, PERSON, 1, deps);
    await disconnectSocle(OWNER, PERSON, deps);
    expect(keys()).not.toContain(`DELETE ${PEOPLE}`);
    expect(keys().some((key) => key.includes("/contacts"))).toBe(false);
  });
});

describe("what a failure leaves to log", () => {
  const QUERY = "POST /v1/availability/queries/entity-free";
  const problems = readdirSync(RECORDINGS)
    .filter((file) => file.startsWith("problem."))
    .map((file) => file.replace(/\.json$/, ""));

  it("is the status, the problem's type and Socle's request ID, for every problem Socle can answer", async () => {
    expect(problems.length).toBeGreaterThanOrEqual(9);
    for (const name of problems) {
      const asked = socle({ [QUERY]: name });
      const connecting = socle({ [`GET ${PEOPLE}`]: name });
      for (const result of [
        await whenFree(OWNER, PERSON, asked.deps),
        await connectCalendar(OWNER, PERSON, 1, ADDRESS, connecting.deps),
      ]) {
        expect(result.kind, name).toBe("trouble");
        const { log } = result as { log?: Record<string, unknown> };
        expect(Object.keys(log ?? {}).filter((key) => !["status", "type", "requestId"].includes(key)), name).toEqual([]);
        // No token, ID, time, address or link: nothing of the request, and none of Socle's own words.
        const text = JSON.stringify(result);
        for (const secret of [TOKEN, REFRESH, PERSON, OWNER, ADDRESS, "2026-06", "https://", "detail", "title"]) {
          expect(text, `${name}: ${secret}`).not.toContain(secret);
        }
      }
    }
  });
});
