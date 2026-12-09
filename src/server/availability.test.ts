import { readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  addToAvailability,
  availabilityStatus,
  connectCalendar,
  disconnectCalendar,
  disconnectSocle,
  finishConnectSocle,
  removeAvailability,
  setEventNames,
  startConnectSocle,
  whenFree,
  busyAhead,
} from "~/server/availability";
import { socleConnection } from "~/server/socle-connection";
import { resetFakeDb, userSettingsCollection } from "~/test/fake-db";
import {
  ACCESS,
  CLIENT_SECRET,
  NEW_ACCESS,
  NEW_REFRESH,
  PEOPLE,
  PERSON,
  REFRESH,
  REQUEST_ID,
  SCOPES_WITH_NAMES,
  SIGN_IN,
  fakeSocle,
  json,
  newTokens,
  noContent,
  seedSocleTokens,
  socleEnv,
} from "~/test/fake-socle-availability";
import type * as FakeSocle from "~/test/fake-socle-availability";
import { OWNER, TZ, seedSettings } from "~/test/helpers";
import type * as SocleClient from "~/vendor/socle-client";

// What the Availability screen does, against recorded answers only
// (src/test/recordings/socle-availability/README.md). The calls go through
// Socle's shared client, as in the app, with made-up tokens saved as "Connect
// Socle" leaves them, and a made-up sign-in server. No network.

const testEnv = vi.hoisted(() => ({}) as ReturnType<typeof FakeSocle.socleEnv>);

vi.mock("~/server/db", () => import("~/test/fake-db"));
vi.mock("~/env", () => ({ env: testEnv }));
// The shared client as it is, without its waits before a retry.
vi.mock("~/vendor/socle-client", async (original) => {
  const real = await original<typeof SocleClient>();
  const createSocleClient: typeof real.createSocleClient = (config) =>
    real.createSocleClient({ ...config, pause: async () => undefined });
  return { ...real, createSocleClient };
});

const RECORDINGS = join(dirname(fileURLToPath(import.meta.url)), "../test/recordings/socle-availability");
const ADDRESS = "someone@example.com";
const NOW = new Date("2026-06-02T13:00:00.500Z");
const QUERY = "POST /v1/availability/queries/entity-free";
const WHOAMI = "GET /v1/system/whoami";
const SOURCES = [`DELETE ${PEOPLE}/sources/calendar-1`, `DELETE ${PEOPLE}/sources/calendar-2`] as const;
const now = { now: () => NOW };
const NAMES_SETTING = (slot: 1 | 2, method = "GET") => `${method} ${PEOPLE}/sources/calendar-${slot}/event-titles`;
const NAMES = `GET ${PEOPLE}/event-titles`;

const stored = async () => JSON.stringify(await userSettingsCollection.findOne({ userId: OWNER }));
const connected = () => socleConnection.connected(OWNER);

beforeEach(async () => {
  resetFakeDb();
  Object.assign(testEnv, socleEnv());
  await seedSettings(OWNER);
  await seedSocleTokens(OWNER);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("opening the screen", () => {
  it("asks Socle nothing when Socle isn't connected", async () => {
    await socleConnection.forget(OWNER);
    const socle = fakeSocle();
    expect(await availabilityStatus(OWNER, PERSON)).toEqual({ connected: false, signInReady: true, calendars: null });
    expect(fetch).not.toHaveBeenCalled();
    expect(socle.calls).toEqual([]);
  });

  it("shows each calendar's state, Socle's last read and whether its event names are on, sent with the person's own token", async () => {
    const socle = fakeSocle({ [`GET ${PEOPLE}/sources`]: "sources.200", [NAMES_SETTING(1)]: "event-titles.setting.off.200" });
    expect(await availabilityStatus(OWNER, PERSON)).toEqual({
      connected: true,
      signInReady: true,
      registered: true,
      // Tokens from before EisenQ asked for event names don't carry their scope.
      namesAllowed: false,
      calendarProvider: "Adapter-from-the-setting",
      calendars: [
        { slot: 1, state: "connected", lastReadAt: "2026-06-02T13:05:00Z", names: false },
        { slot: 2, state: "disconnected", lastReadAt: "2026-05-30T08:00:00Z", names: null },
      ],
    });
    // The sources, then the setting of the one connected calendar: never a name.
    expect(socle.calls).toEqual([
      { key: `GET ${PEOPLE}/sources`, authorization: `Bearer ${ACCESS}`, body: undefined },
      { key: NAMES_SETTING(1), authorization: `Bearer ${ACCESS}`, body: undefined },
    ]);
    expect(socle.tokenCalls).toEqual([]);
  });

  it("says when the tokens carry event names' scope, and leaves a calendar's setting open when Socle can't say", async () => {
    await seedSocleTokens(OWNER, { scopes: SCOPES_WITH_NAMES });
    fakeSocle({ [`GET ${PEOPLE}/sources`]: "sources.200", [NAMES_SETTING(1)]: "problem.503.availability-unavailable" });
    const status = await availabilityStatus(OWNER, PERSON);
    expect(status.namesAllowed).toBe(true);
    expect(status.calendars?.map((calendar) => calendar.names)).toEqual([null, null]);
  });

  it("shows no calendar for a person Socle doesn't have yet, says so, and registers nobody", async () => {
    const socle = fakeSocle({ [`GET ${PEOPLE}/sources`]: "problem.404.person-not-found" });
    const status = await availabilityStatus(OWNER, PERSON);
    expect(status.registered).toBe(false);
    expect(status.calendars).toEqual([
      { slot: 1, state: "none", lastReadAt: null, names: null },
      { slot: 2, state: "none", lastReadAt: null, names: null },
    ]);
    // Opening the screen only reads.
    expect(socle.keys()).toEqual([`GET ${PEOPLE}/sources`]);
  });

  it("doesn't say whether Socle has the person when Socle couldn't be asked", async () => {
    fakeSocle({ [`GET ${PEOPLE}/sources`]: "problem.503.availability-unavailable" });
    expect(await availabilityStatus(OWNER, PERSON)).not.toHaveProperty("registered");
  });

  it("refreshes a token that's about to end, without the person noticing", async () => {
    await seedSocleTokens(OWNER, { expiresAt: Date.now() - 1000 });
    const socle = fakeSocle({ [`GET ${PEOPLE}/sources`]: "sources.200" });
    expect(await availabilityStatus(OWNER, PERSON)).toMatchObject({ connected: true, calendars: [{ slot: 1 }, { slot: 2 }] });
    expect(socle.tokenCalls).toHaveLength(1);
    expect(socle.calls[0]!.authorization).toBe(`Bearer ${NEW_ACCESS}`);
  });

  it("says to connect again when Socle still refuses the token after one refresh", async () => {
    const socle = fakeSocle({ [`GET ${PEOPLE}/sources`]: "problem.401.invalid-token" });
    expect(await availabilityStatus(OWNER, PERSON)).toEqual({
      connected: true,
      signInReady: true,
      calendars: null,
      trouble: "sign-in-again",
    });
    // One refresh, one second try, and no more.
    expect(socle.tokenCalls).toHaveLength(1);
    expect(socle.keys()).toHaveLength(2);
  });

  it("reads as not connected once Socle's sign-in refuses the refresh token", async () => {
    await seedSocleTokens(OWNER, { expiresAt: Date.now() - 1000 });
    const socle = fakeSocle({}, { token: () => json({ error: "invalid_grant" }, 400) });
    expect(await availabilityStatus(OWNER, PERSON)).toEqual({
      connected: false,
      signInReady: true,
      calendars: null,
      trouble: "sign-in-again",
    });
    expect(socle.calls).toEqual([]);
  });

  it("says Socle can't be reached while another server's refresh doesn't end", async () => {
    await seedSocleTokens(OWNER, { expiresAt: Date.now() - 1000 });
    vi.useFakeTimers();
    await userSettingsCollection.updateOne({ userId: OWNER }, { $set: { socleRefreshingUntil: Date.now() + 86_400_000 } });
    const socle = fakeSocle();
    let done = false;
    const asked = whenFree(OWNER, PERSON).finally(() => (done = true));
    // The lease above outlasts every step, however slowly the machine runs.
    for (let steps = 0; !done && steps < 2000; steps++) await vi.advanceTimersByTimeAsync(250);
    expect(await asked).toEqual({ kind: "trouble", code: "socle-unreachable" });
    expect(socle.tokenCalls).toEqual([]);
    expect(socle.calls).toEqual([]);
  });

  it("calls nothing while EisenQ's client on Socle's sign-in isn't set up", async () => {
    testEnv.SOCLE_OAUTH_CLIENT_SECRET = undefined;
    expect(await availabilityStatus(OWNER, PERSON)).toEqual({
      connected: true,
      signInReady: false,
      calendars: null,
      trouble: "sign-in-not-ready",
    });
    const notReady = { kind: "trouble", code: "sign-in-not-ready" };
    expect(await whenFree(OWNER, PERSON)).toEqual(notReady);
    expect(await connectCalendar(OWNER, PERSON, 1, ADDRESS)).toEqual(notReady);
    expect(await disconnectCalendar(OWNER, PERSON, 1)).toEqual(notReady);
    expect(await removeAvailability(OWNER, PERSON)).toEqual(notReady);
    expect(await addToAvailability(OWNER, PERSON)).toEqual(notReady);
    expect(await startConnectSocle(OWNER)).toEqual(notReady);
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe("Connect Socle", () => {
  /** Leaves for Socle's sign-in, and gives what comes back. */
  async function leave() {
    const started = await startConnectSocle(OWNER);
    if (started.kind !== "ok") throw new Error("The sign-in didn't start.");
    const state = new URL(started.url).searchParams.get("state")!;
    const back = (query: string) => new URL(`https://www.eisenq.app/api/socle/callback?${query}&state=${state}`);
    return { started, back };
  }

  beforeEach(() => socleConnection.forget(OWNER));

  it("leaves for Socle's own sign-in, with the one-time values sealed", async () => {
    fakeSocle();
    const { started } = await leave();
    expect(new URL(started.url).origin).toBe(SIGN_IN);
    expect(started.url).not.toContain(CLIENT_SECRET);
    expect(started.sealed).not.toContain(new URL(started.url).searchParams.get("state")!);
  });

  it("saves the tokens, then checks with Socle that EisenQ's client is listed with Availability's scopes", async () => {
    const socle = fakeSocle({ [WHOAMI]: "whoami.200" }, { token: () => newTokens(ACCESS, REFRESH) });
    const { started, back } = await leave();
    expect(await finishConnectSocle(OWNER, back("code=made-up-code"), started.sealed)).toEqual({ kind: "ok" });
    expect(await connected()).toBe(true);
    expect(socle.calls).toEqual([{ key: WHOAMI, authorization: `Bearer ${ACCESS}`, body: undefined }]);
    expect(socle.revoked).toEqual([]);
    expect(await stored()).not.toContain(REFRESH);
  });

  it("revokes the refresh token that a sign-in while connected replaced (Allow event names)", async () => {
    await seedSocleTokens(OWNER);
    const socle = fakeSocle({ [WHOAMI]: "whoami.200" });
    const { started, back } = await leave();
    expect(await finishConnectSocle(OWNER, back("code=made-up-code"), started.sealed)).toEqual({ kind: "ok" });
    expect(socle.revoked).toEqual([REFRESH]);
    expect(socle.calls).toEqual([{ key: WHOAMI, authorization: `Bearer ${NEW_ACCESS}`, body: undefined }]);
    expect(await connected()).toBe(true);
  });

  it("stays connected with the new tokens when that revoke isn't confirmed, with only fixed words to log", async () => {
    await seedSocleTokens(OWNER);
    const socle = fakeSocle({ [WHOAMI]: "whoami.200" }, { revoke: () => new Response(null, { status: 500 }) });
    const { started, back } = await leave();
    const done = await finishConnectSocle(OWNER, back("code=made-up-code"), started.sealed);
    expect(done).toEqual({ kind: "ok", log: { status: 0, type: "replaced-token-not-revoked" } });
    expect(socle.calls).toEqual([{ key: WHOAMI, authorization: `Bearer ${NEW_ACCESS}`, body: undefined }]);
    expect(await connected()).toBe(true);
  });

  it("ends the connection again when Socle doesn't list EisenQ's client: every call would be refused", async () => {
    const socle = fakeSocle({ [WHOAMI]: "whoami.unlisted.200" }, { token: () => newTokens(ACCESS, REFRESH) });
    const { started, back } = await leave();
    expect(await finishConnectSocle(OWNER, back("code=made-up-code"), started.sealed)).toEqual({ kind: "trouble", code: "not-listed" });
    expect(socle.revoked).toEqual([REFRESH]);
    expect(await connected()).toBe(false);
  });

  it("ends it too when a scope Availability needs is missing", async () => {
    const socle = fakeSocle(
      { [WHOAMI]: () => json({ caller: { kind: "user", client: "eisenq", scopes: ["availability:read"] } }) },
      { token: () => newTokens(ACCESS, REFRESH) },
    );
    const { started, back } = await leave();
    expect(await finishConnectSocle(OWNER, back("code=made-up-code"), started.sealed)).toEqual({ kind: "trouble", code: "not-listed" });
    expect(socle.revoked).toEqual([REFRESH]);
  });

  it("stays connected when Socle can't be asked who is calling: the screen says what's wrong when it opens", async () => {
    fakeSocle({ [WHOAMI]: "problem.503.availability-unavailable" });
    const { started, back } = await leave();
    expect(await finishConnectSocle(OWNER, back("code=made-up-code"), started.sealed)).toEqual({ kind: "ok" });
    expect(await connected()).toBe(true);
  });

  it("says so when the person pressed Cancel on Socle's page", async () => {
    const socle = fakeSocle();
    const { started, back } = await leave();
    expect(await finishConnectSocle(OWNER, back("error=access_denied"), started.sealed)).toEqual({
      kind: "trouble",
      code: "sign-in-refused",
      log: { status: 0, type: "sign-in-callback-refused" },
    });
    expect(socle.tokenCalls).toEqual([]);
    expect(await connected()).toBe(false);
  });

  it("fails, with only fixed words to log, on a return that isn't the one that left or a code Socle's sign-in refuses", async () => {
    const socle = fakeSocle({}, { token: () => json({ error: "invalid_grant" }, 400) });
    const { started, back } = await leave();
    expect(await finishConnectSocle(OWNER, back("code=made-up-code"), undefined)).toEqual({
      kind: "trouble",
      code: "sign-in-failed",
      log: { status: 0, type: "sign-in-callback-invalid-callback" },
    });
    expect(socle.tokenCalls).toEqual([]);
    const refused = await finishConnectSocle(OWNER, back("code=made-up-code"), started.sealed);
    expect(refused).toEqual({ kind: "trouble", code: "sign-in-failed", log: { status: 400, type: "sign-in-exchange-refused" } });
    expect(JSON.stringify(refused)).not.toContain("made-up-code");
    expect(await connected()).toBe(false);
  });

  it("says Socle can't be reached when its sign-in doesn't answer", async () => {
    fakeSocle();
    const { started, back } = await leave();
    fakeSocle({}, { token: () => Promise.reject(new TypeError("fetch failed")) });
    expect(await finishConnectSocle(OWNER, back("code=made-up-code"), started.sealed)).toEqual({ kind: "trouble", code: "socle-unreachable" });
    expect(await connected()).toBe(false);
  });
});

describe("Add me to Availability", () => {
  it("registers the person with their time zone only, when Socle has no such person", async () => {
    const socle = fakeSocle({ [`GET ${PEOPLE}`]: "problem.404.person-not-found", [`PUT ${PEOPLE}`]: "person.200" });
    expect(await addToAvailability(OWNER, PERSON)).toEqual({ kind: "ok", added: true });
    expect(socle.keys()).toEqual([`GET ${PEOPLE}`, `PUT ${PEOPLE}`]);
    // The label and the zone: no working hours, no calendar, no name.
    expect(socle.calls[1]!.body).toEqual({ type: "person", timeZone: TZ });
  });

  it("never writes over a person Socle already has", async () => {
    const socle = fakeSocle({ [`GET ${PEOPLE}`]: "person.200" });
    expect(await addToAvailability(OWNER, PERSON)).toEqual({ kind: "ok", added: false });
    expect(socle.keys()).toEqual([`GET ${PEOPLE}`]);
  });

  it("writes nothing when Socle can't say whether it has the person", async () => {
    for (const [answer, code] of [
      ["problem.503.availability-unavailable", "socle-unreachable"],
      ["problem.403.insufficient-scope", "not-allowed"],
      ["problem.401.invalid-token", "sign-in-again"],
      ["problem.429.too-many-refused", "socle-unreachable"],
    ] as const) {
      await seedSocleTokens(OWNER);
      const socle = fakeSocle({ [`GET ${PEOPLE}`]: answer });
      expect(await addToAvailability(OWNER, PERSON), answer).toMatchObject({ kind: "trouble", code });
      expect(socle.keys(), answer).not.toContain(`PUT ${PEOPLE}`);
    }
  });

  it("says so when Socle refuses the registration, with only the status, the type and the request ID to log", async () => {
    fakeSocle({ [`GET ${PEOPLE}`]: "problem.404.person-not-found", [`PUT ${PEOPLE}`]: "problem.400.invalid-fields" });
    const result = await addToAvailability(OWNER, PERSON);
    expect(result).toMatchObject({ kind: "trouble", code: "failed", log: { status: 400, requestId: REQUEST_ID } });
    expect(JSON.stringify(result)).not.toContain(PERSON);
  });

  it("keeps nothing in EisenQ", async () => {
    const before = await stored();
    fakeSocle({ [`GET ${PEOPLE}`]: "problem.404.person-not-found", [`PUT ${PEOPLE}`]: "person.200" });
    await addToAvailability(OWNER, PERSON);
    expect(await stored()).toBe(before);
  });

  it("is never part of another action: opening the screen, Ask Socle, a disconnect or a removal registers nobody", async () => {
    const socle = fakeSocle({
      [WHOAMI]: "whoami.200",
      [`GET ${PEOPLE}/sources`]: "problem.404.person-not-found",
      [QUERY]: "problem.404.person-not-found",
      [SOURCES[0]]: "problem.404.person-not-found",
      [SOURCES[1]]: "problem.404.person-not-found",
      [`DELETE ${PEOPLE}`]: "problem.404.person-not-found",
    });
    const started = await startConnectSocle(OWNER);
    if (started.kind !== "ok") throw new Error("The sign-in didn't start.");
    const state = new URL(started.url).searchParams.get("state")!;
    await finishConnectSocle(OWNER, new URL(`https://www.eisenq.app/api/socle/callback?code=made-up-code&state=${state}`), started.sealed);
    await availabilityStatus(OWNER, PERSON);
    await whenFree(OWNER, PERSON);
    await disconnectCalendar(OWNER, PERSON, 1);
    await removeAvailability(OWNER, PERSON);
    await disconnectSocle(OWNER, PERSON);
    expect(socle.keys()).toContain(WHOAMI);
    expect(socle.keys().some((key) => key.startsWith("PUT "))).toBe(false);
  });
});

describe("Connect calendar", () => {
  const connect = {
    [`PUT ${PEOPLE}/sources/calendar-1`]: "source.calendar.pending.200",
    [`POST ${PEOPLE}/sources/calendar-1/connect`]: "connect.200",
  };

  it("registers the person first when Socle doesn't have them, with their zone and nothing else", async () => {
    const socle = fakeSocle({
      [`GET ${PEOPLE}`]: "problem.404.person-not-found",
      [`PUT ${PEOPLE}`]: "person.200",
      ...connect,
    });
    const result = await connectCalendar(OWNER, PERSON, 1, ` ${ADDRESS} `);
    expect(result).toEqual({ kind: "ok", url: "https://sign-in.example/connect?state=made-up-and-leads-nowhere" });
    expect(socle.keys()).toEqual([
      `GET ${PEOPLE}`,
      `PUT ${PEOPLE}`,
      `PUT ${PEOPLE}/sources/calendar-1`,
      `POST ${PEOPLE}/sources/calendar-1/connect`,
    ]);
    expect(socle.calls[1]!.body).toEqual({ type: "person", timeZone: TZ });
    expect(socle.calls[2]!.body).toEqual({ adapter: "adapter-from-the-setting", hardness: "hard" });
    expect(socle.calls[3]!.body).toEqual({
      expectedEmail: ADDRESS,
      returnUrl: "https://www.eisenq.app/dashboard?settings=availability",
    });
  });

  it("never writes over a person Socle already has", async () => {
    const socle = fakeSocle({ [`GET ${PEOPLE}`]: "person.200", ...connect });
    await connectCalendar(OWNER, PERSON, 1, ADDRESS);
    expect(socle.keys()).not.toContain(`PUT ${PEOPLE}`);
  });

  it("uses the second calendar's own neutral ID", async () => {
    const socle = fakeSocle({
      [`GET ${PEOPLE}`]: "person.200",
      [`PUT ${PEOPLE}/sources/calendar-2`]: "source.calendar.pending.200",
      [`POST ${PEOPLE}/sources/calendar-2/connect`]: "connect.200",
    });
    expect((await connectCalendar(OWNER, PERSON, 2, ADDRESS)).kind).toBe("ok");
    expect(socle.keys()).toContain(`POST ${PEOPLE}/sources/calendar-2/connect`);
  });

  it("sends nothing without a Google account's address", async () => {
    fakeSocle();
    for (const address of ["", "someone", "someone@", "two words@example.com", "a@example.com, b@example.com"]) {
      expect(await connectCalendar(OWNER, PERSON, 1, address)).toEqual({ kind: "trouble", code: "invalid-address" });
    }
    expect(fetch).not.toHaveBeenCalled();
  });

  it("asks for the link once: a second press is the person's, never a retry", async () => {
    const socle = fakeSocle({
      [`GET ${PEOPLE}`]: "person.200",
      [`PUT ${PEOPLE}/sources/calendar-1`]: "source.calendar.pending.200",
      [`POST ${PEOPLE}/sources/calendar-1/connect`]: "problem.503.calendars-not-set-up",
    });
    expect(await connectCalendar(OWNER, PERSON, 1, ADDRESS)).toMatchObject({ kind: "trouble", code: "calendars-not-set-up" });
    expect(socle.keys().filter((key) => key.endsWith("/connect"))).toHaveLength(1);
  });

  it("says when Socle already holds 2 accounts, with only the status, the type and the request ID to log", async () => {
    fakeSocle({
      [`GET ${PEOPLE}`]: "person.200",
      [`PUT ${PEOPLE}/sources/calendar-1`]: "source.calendar.pending.200",
      [`POST ${PEOPLE}/sources/calendar-1/connect`]: "problem.409.too-many-calendars",
    });
    expect(await connectCalendar(OWNER, PERSON, 1, ADDRESS)).toEqual({
      kind: "trouble",
      code: "too-many-calendars",
      log: { status: 409, type: "too-many-calendars", requestId: REQUEST_ID },
    });
  });

  it("stops at the first refusal", async () => {
    const socle = fakeSocle({ [`GET ${PEOPLE}`]: "problem.403.insufficient-scope" });
    expect(await connectCalendar(OWNER, PERSON, 1, ADDRESS)).toMatchObject({ kind: "trouble", code: "not-allowed" });
    expect(socle.keys()).toEqual([`GET ${PEOPLE}`]);
  });

  it("keeps neither the address nor the link", async () => {
    const before = await stored();
    fakeSocle({ [`GET ${PEOPLE}`]: "person.200", ...connect });
    await connectCalendar(OWNER, PERSON, 1, ADDRESS);
    expect(await stored()).toBe(before);
  });
});

describe("Disconnect, on a calendar", () => {
  it("deletes that source in Socle", async () => {
    const socle = fakeSocle({ [SOURCES[1]]: noContent });
    expect(await disconnectCalendar(OWNER, PERSON, 2)).toEqual({ kind: "ok" });
    expect(socle.keys()).toEqual([SOURCES[1]]);
  });

  it("counts one that's already gone as done", async () => {
    fakeSocle({ [SOURCES[0]]: "problem.404.person-not-found" });
    expect(await disconnectCalendar(OWNER, PERSON, 1)).toEqual({ kind: "ok" });
  });

  it("says when Socle can't be reached, after the shared client's two more tries, and leaves the tokens alone", async () => {
    const socle = fakeSocle({ [SOURCES[0]]: "problem.503.availability-unavailable" });
    expect(await disconnectCalendar(OWNER, PERSON, 1)).toMatchObject({ kind: "trouble", code: "socle-unreachable" });
    expect(socle.keys()).toHaveLength(3);
    expect(await connected()).toBe(true);
  });
});

describe("When am I free?", () => {
  it("asks about the next 7 days, in stretches of 15 minutes or more", async () => {
    const socle = fakeSocle({ [QUERY]: "entity-free.available.200" });
    await whenFree(OWNER, PERSON, now);
    expect(socle.calls[0]!.body).toEqual({
      entity: { kind: "person", id: PERSON },
      window: { start: "2026-06-02T13:00:00Z", end: "2026-06-09T13:00:00Z" },
      durationMinutes: 15,
    });
  });

  it("answers the free stretches, and what isn't free with its calendar's number", async () => {
    fakeSocle({ [QUERY]: "entity-free.available.200" });
    expect(await whenFree(OWNER, PERSON, now)).toEqual({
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
    fakeSocle({ [QUERY]: "entity-free.unavailable.200" });
    expect(await whenFree(OWNER, PERSON, now)).toMatchObject({ kind: "ok", answer: { status: "busy", free: [], reasons: ["busy"] } });
  });

  it("answers unknown, never free, when Socle can't read a calendar", async () => {
    fakeSocle({ [QUERY]: "entity-free.unknown.200" });
    expect(await whenFree(OWNER, PERSON, now)).toMatchObject({
      kind: "ok",
      answer: { status: "unknown", free: [], reasons: ["unknown_calendar_disconnected"], conflicts: [{ calendar: 2 }] },
    });
  });

  it("asks once more when the answer came cut off, then says it failed", async () => {
    const socle = fakeSocle({ [QUERY]: "entity-free.unclosed.200" });
    expect(await whenFree(OWNER, PERSON, now)).toMatchObject({ kind: "trouble", code: "failed" });
    expect(socle.keys()).toEqual([QUERY, QUERY]);
  });

  it("says to connect again when Socle refuses the token", async () => {
    fakeSocle({ [QUERY]: "problem.401.invalid-token" });
    expect(await whenFree(OWNER, PERSON, now)).toMatchObject({ kind: "trouble", code: "sign-in-again" });
  });

  it("says to connect a calendar first when Socle doesn't have the person", async () => {
    fakeSocle({ [QUERY]: "problem.404.person-not-found" });
    expect(await whenFree(OWNER, PERSON, now)).toMatchObject({ kind: "trouble", code: "not-registered" });
  });

  it("keeps nothing of the answer", async () => {
    const before = await stored();
    fakeSocle({ [QUERY]: "entity-free.available.200" });
    await whenFree(OWNER, PERSON, now);
    expect(await stored()).toBe(before);
  });
});

describe("Task Planning's busy time", () => {
  it("asks the same one question, about the next 13 days: inside what Socle reads of a calendar", async () => {
    const socle = fakeSocle({ [QUERY]: "entity-free.available.200" });
    await busyAhead(OWNER, PERSON, now);
    expect(socle.keys()).toEqual([QUERY]);
    expect(socle.calls[0]!.body).toEqual({
      entity: { kind: "person", id: PERSON },
      window: { start: "2026-06-02T13:00:00Z", end: "2026-06-15T13:00:00Z" },
      durationMinutes: 15,
    });
  });

  it("answers what isn't free, with its calendar's number and nothing of the event", async () => {
    fakeSocle({ [QUERY]: "entity-free.available.200" });
    expect(await busyAhead(OWNER, PERSON, now)).toEqual({
      kind: "ok",
      busy: {
        from: "2026-06-02T09:00:00-04:00",
        to: "2026-06-02T17:00:00-04:00",
        known: true,
        busy: [{ reason: "busy", start: "2026-06-02T10:00:00-04:00", end: "2026-06-02T12:00:00-04:00", calendar: 1 }],
        lastReadAt: "2026-06-02T09:05:00-04:00",
        // These tokens don't carry event names' scope: Socle isn't asked for a name.
        names: null,
        namesAsked: false,
      },
    });
  });

  it("asks for the names behind that busy time, over the same window, once the tokens carry their scope", async () => {
    await seedSocleTokens(OWNER, { scopes: SCOPES_WITH_NAMES });
    const socle = fakeSocle({ [QUERY]: "entity-free.available.200", [NAMES]: "event-titles.200" });
    const result = await busyAhead(OWNER, PERSON, now);
    expect(socle.keys()).toEqual([QUERY, NAMES]);
    expect(socle.calls[1]!.body).toBeUndefined();
    expect(result).toMatchObject({
      kind: "ok",
      busy: {
        namesAsked: true,
        names: {
          calendarsNotRead: 0,
          events: [
            { title: "Made-up clinic visit", start: "2026-06-02T14:00:00.000Z", end: "2026-06-02T15:00:00.000Z", allDay: false },
            { title: "Quarterly planning", start: "2026-06-02T15:00:00.000Z", end: "2026-06-02T16:00:00.000Z", allDay: false },
            { title: "Day off", start: "2026-06-08", end: "2026-06-09", allDay: true },
          ],
        },
      },
    });
    expect(result).not.toHaveProperty("log");
  });

  it("shows busy time as before when the names can't be read, with only the status, the type and the request ID to log", async () => {
    await seedSocleTokens(OWNER, { scopes: SCOPES_WITH_NAMES });
    fakeSocle({ [QUERY]: "entity-free.available.200", [NAMES]: "problem.503.calendars-not-set-up" });
    expect(await busyAhead(OWNER, PERSON, now)).toEqual({
      kind: "ok",
      busy: {
        from: "2026-06-02T09:00:00-04:00",
        to: "2026-06-02T17:00:00-04:00",
        known: true,
        busy: [{ reason: "busy", start: "2026-06-02T10:00:00-04:00", end: "2026-06-02T12:00:00-04:00", calendar: 1 }],
        lastReadAt: "2026-06-02T09:05:00-04:00",
        names: null,
        namesAsked: true,
      },
      log: { status: 503, type: "calendars-not-set-up", requestId: REQUEST_ID },
    });
  });

  it("asks for no name when the busy time itself couldn't be read", async () => {
    await seedSocleTokens(OWNER, { scopes: SCOPES_WITH_NAMES });
    const socle = fakeSocle({ [QUERY]: "problem.404.person-not-found" });
    expect(await busyAhead(OWNER, PERSON, now)).toMatchObject({ kind: "trouble", code: "not-registered" });
    expect(socle.keys()).toEqual([QUERY]);
  });

  it("keeps no name: nothing of the answer is stored", async () => {
    await seedSocleTokens(OWNER, { scopes: SCOPES_WITH_NAMES });
    const before = await stored();
    fakeSocle({ [QUERY]: "entity-free.available.200", [NAMES]: "event-titles.200" });
    await busyAhead(OWNER, PERSON, now);
    expect(await stored()).toBe(before);
  });
});

describe("Show event names, on a calendar", () => {
  it("turns them on in Socle with one call, once the tokens carry their scope", async () => {
    await seedSocleTokens(OWNER, { scopes: SCOPES_WITH_NAMES });
    const socle = fakeSocle({ [NAMES_SETTING(1, "PUT")]: "event-titles.setting.on.200" });
    expect(await setEventNames(OWNER, PERSON, 1, true)).toEqual({ kind: "ok", show: true });
    expect(socle.calls).toEqual([{ key: NAMES_SETTING(1, "PUT"), authorization: `Bearer ${ACCESS}`, body: { show: true } }]);
  });

  it("asks Socle nothing, and says to allow event names first, while the tokens don't carry the scope", async () => {
    const socle = fakeSocle();
    expect(await setEventNames(OWNER, PERSON, 1, true)).toEqual({ kind: "trouble", code: "names-not-allowed" });
    expect(socle.calls).toEqual([]);
  });

  it("turns them off with the calendars scope alone, on either calendar", async () => {
    const socle = fakeSocle({ [NAMES_SETTING(2, "PUT")]: "event-titles.setting.off.200" });
    expect(await setEventNames(OWNER, PERSON, 2, false)).toEqual({ kind: "ok", show: false });
    expect(socle.calls[0]).toMatchObject({ key: NAMES_SETTING(2, "PUT"), body: { show: false } });
  });

  it("counts a calendar Socle no longer has as off, and can't turn names on for it", async () => {
    await seedSocleTokens(OWNER, { scopes: SCOPES_WITH_NAMES });
    fakeSocle({ [NAMES_SETTING(1, "PUT")]: "problem.404.source-not-found" });
    expect(await setEventNames(OWNER, PERSON, 1, false)).toEqual({ kind: "ok", show: false });
    expect(await setEventNames(OWNER, PERSON, 1, true)).toMatchObject({ kind: "trouble", code: "failed" });
  });

  it("says so when Socle refuses, with only the status, the type and the request ID to log", async () => {
    await seedSocleTokens(OWNER, { scopes: SCOPES_WITH_NAMES });
    fakeSocle({ [NAMES_SETTING(1, "PUT")]: "problem.403.insufficient-scope" });
    expect(await setEventNames(OWNER, PERSON, 1, true)).toEqual({
      kind: "trouble",
      code: "not-allowed",
      log: { status: 403, type: "about:blank", requestId: REQUEST_ID },
    });
  });

  it("is never part of another action: only its own press turns names on", async () => {
    await seedSocleTokens(OWNER, { scopes: SCOPES_WITH_NAMES });
    const socle = fakeSocle({
      [`GET ${PEOPLE}/sources`]: "sources.200",
      [NAMES_SETTING(1)]: "event-titles.setting.off.200",
      [QUERY]: "entity-free.available.200",
      [NAMES]: "event-titles.not-read.200",
      [`GET ${PEOPLE}`]: "person.200",
    });
    await availabilityStatus(OWNER, PERSON);
    await whenFree(OWNER, PERSON);
    await busyAhead(OWNER, PERSON);
    await addToAvailability(OWNER, PERSON);
    expect(socle.keys().filter((key) => key.startsWith("PUT"))).toEqual([]);
  });

  it("keeps nothing in EisenQ", async () => {
    await seedSocleTokens(OWNER, { scopes: SCOPES_WITH_NAMES });
    const before = await stored();
    fakeSocle({ [NAMES_SETTING(1, "PUT")]: "event-titles.setting.on.200" });
    await setEventNames(OWNER, PERSON, 1, true);
    expect(await stored()).toBe(before);
  });

  it("hands over the stretch Socle can't tell about, so it's never drawn as free", async () => {
    fakeSocle({ [QUERY]: "entity-free.unknown.200" });
    expect(await busyAhead(OWNER, PERSON, now)).toMatchObject({
      kind: "ok",
      busy: {
        known: false,
        busy: [{ reason: "unknown_calendar_disconnected", start: "2026-06-02T09:00:00-04:00", end: "2026-06-02T17:00:00-04:00", calendar: 2 }],
      },
    });
  });

  it("says to connect again, or to connect a calendar first, as When am I free? does", async () => {
    fakeSocle({ [QUERY]: "problem.401.invalid-token" });
    expect(await busyAhead(OWNER, PERSON, now)).toMatchObject({ kind: "trouble", code: "sign-in-again" });
    fakeSocle({ [QUERY]: "problem.404.person-not-found" });
    expect(await busyAhead(OWNER, PERSON, now)).toMatchObject({ kind: "trouble", code: "not-registered" });
  });

  it("keeps nothing of the answer, and registers or removes nobody", async () => {
    const before = await stored();
    const socle = fakeSocle({ [QUERY]: "entity-free.available.200" });
    await busyAhead(OWNER, PERSON, now);
    expect(await stored()).toBe(before);
    expect(socle.keys()).toEqual([QUERY]);
  });
});

describe("Disconnect Socle", () => {
  it("disconnects both calendars in Socle first, then revokes the refresh token and deletes the tokens", async () => {
    // Whether the tokens were still saved as each calendar was disconnected.
    const tokensSaved: boolean[] = [];
    const disconnected = async () => {
      tokensSaved.push(await connected());
      return noContent();
    };
    const socle = fakeSocle({ [SOURCES[0]]: disconnected, [SOURCES[1]]: disconnected });
    expect(await disconnectSocle(OWNER, PERSON)).toEqual({ kind: "ok", calendarsDisconnected: true, revoked: true });
    expect(socle.keys()).toEqual(SOURCES);
    expect(tokensSaved).toEqual([true, true]);
    expect(socle.revoked).toEqual([REFRESH]);
    expect(await connected()).toBe(false);
    expect(await userSettingsCollection.findOne({ userId: OWNER })).not.toHaveProperty("socleTokensEnc");
  });

  it("deletes the tokens even when Socle's sign-in doesn't take the revocation, and says it wasn't confirmed", async () => {
    fakeSocle({ [SOURCES[0]]: noContent, [SOURCES[1]]: noContent }, { revoke: () => new Response(null, { status: 503 }) });
    expect(await disconnectSocle(OWNER, PERSON)).toEqual({ kind: "ok", calendarsDisconnected: true, revoked: false });
    expect(await connected()).toBe(false);
  });

  it("keeps the tokens on a 429 too: try again, and nothing is deleted", async () => {
    const socle = fakeSocle({ [SOURCES[0]]: "problem.429.too-many-refused" });
    expect(await disconnectSocle(OWNER, PERSON)).toMatchObject({ kind: "trouble", code: "socle-unreachable" });
    expect(socle.revoked).toEqual([]);
    expect(await connected()).toBe(true);
  });

  it("counts a calendar that was never connected, or a person Socle doesn't have, as done", async () => {
    fakeSocle({ [SOURCES[0]]: "problem.404.person-not-found", [SOURCES[1]]: "problem.404.person-not-found" });
    expect(await disconnectSocle(OWNER, PERSON)).toEqual({ kind: "ok", calendarsDisconnected: true, revoked: true });
    expect(await connected()).toBe(false);
  });

  it("keeps the tokens when Socle can't be reached, so no calendar is left being read", async () => {
    const socle = fakeSocle({ [SOURCES[0]]: noContent, [SOURCES[1]]: "problem.503.availability-unavailable" });
    expect(await disconnectSocle(OWNER, PERSON)).toMatchObject({ kind: "trouble", code: "socle-unreachable" });
    expect(socle.keys().filter((key) => key === SOURCES[0])).toHaveLength(1);
    expect(socle.revoked).toEqual([]);
    expect(await connected()).toBe(true);
    // The next press finishes it.
    fakeSocle({ [SOURCES[0]]: "problem.404.person-not-found", [SOURCES[1]]: noContent });
    expect(await disconnectSocle(OWNER, PERSON)).toEqual({ kind: "ok", calendarsDisconnected: true, revoked: true });
    expect(await connected()).toBe(false);
  });

  it("revokes and deletes tokens Socle no longer takes, and says the calendars weren't disconnected, with why to log", async () => {
    // A 401 counts only after one refresh and one more try: the newer refresh token is the one revoked.
    const refused = fakeSocle({ [SOURCES[0]]: "problem.401.invalid-token" });
    expect(await disconnectSocle(OWNER, PERSON)).toEqual({
      kind: "ok",
      calendarsDisconnected: false,
      revoked: true,
      log: { status: 401, type: "about:blank", requestId: REQUEST_ID },
    });
    expect(refused.tokenCalls).toHaveLength(1);
    expect(refused.keys()).toEqual([SOURCES[0], SOURCES[0]]);
    expect(refused.revoked).toEqual([NEW_REFRESH]);
    expect(await connected()).toBe(false);

    await seedSocleTokens(OWNER);
    // After a 403 the refresh token may still work at Socle's sign-in: revoked before it's erased.
    const forbidden = fakeSocle({ [SOURCES[0]]: "problem.403.insufficient-scope" });
    expect(await disconnectSocle(OWNER, PERSON)).toMatchObject({ kind: "ok", calendarsDisconnected: false, revoked: true, log: { status: 403 } });
    // It stops at the first refusal.
    expect(forbidden.keys()).toEqual([SOURCES[0]]);
    expect(forbidden.revoked).toEqual([REFRESH]);
    expect(await connected()).toBe(false);
  });

  it("deletes the tokens and says the calendars weren't disconnected once the refresh token is refused", async () => {
    await seedSocleTokens(OWNER, { expiresAt: Date.now() - 1000 });
    const socle = fakeSocle({}, { token: () => json({ error: "invalid_grant" }, 400) });
    // Nothing is left to revoke: Socle's sign-in refused that refresh token itself.
    expect(await disconnectSocle(OWNER, PERSON)).toEqual({ kind: "ok", calendarsDisconnected: false, revoked: false });
    expect(socle.calls).toEqual([]);
    expect(await connected()).toBe(false);
  });

  it("deletes EisenQ's copy and calls nothing while the sign-in isn't set up here", async () => {
    testEnv.SOCLE_OAUTH_CLIENT_ID = undefined;
    expect(await disconnectSocle(OWNER, PERSON)).toEqual({ kind: "ok", calendarsDisconnected: false, revoked: false });
    expect(await connected()).toBe(false);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("has nothing to do without tokens", async () => {
    await socleConnection.forget(OWNER);
    expect(await disconnectSocle(OWNER, PERSON)).toEqual({ kind: "ok", calendarsDisconnected: true, revoked: false });
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe("Remove my availability from Socle", () => {
  it("deletes the person in Availability with one call, and nothing in Contacts", async () => {
    const socle = fakeSocle({ [`DELETE ${PEOPLE}`]: noContent });
    expect(await removeAvailability(OWNER, PERSON)).toEqual({ kind: "ok" });
    expect(socle.keys()).toEqual([`DELETE ${PEOPLE}`]);
    expect(socle.calls[0]!.body).toBeUndefined();
    // Still connected to Socle: a calendar can be connected again.
    expect(socle.revoked).toEqual([]);
    expect(await connected()).toBe(true);
  });

  it("counts a person Socle doesn't have as done", async () => {
    fakeSocle({ [`DELETE ${PEOPLE}`]: "problem.404.person-not-found" });
    expect(await removeAvailability(OWNER, PERSON)).toEqual({ kind: "ok" });
  });

  it("says so when Socle didn't delete", async () => {
    for (const [answer, code] of [
      ["problem.503.availability-unavailable", "socle-unreachable"],
      ["problem.401.invalid-token", "sign-in-again"],
      ["problem.403.insufficient-scope", "not-allowed"],
    ] as const) {
      fakeSocle({ [`DELETE ${PEOPLE}`]: answer });
      expect(await removeAvailability(OWNER, PERSON), answer).toMatchObject({ kind: "trouble", code });
    }
  });

  it("is never part of another action: only its own press deletes the person", async () => {
    const socle = fakeSocle({
      [WHOAMI]: "whoami.200",
      [`GET ${PEOPLE}`]: "person.200",
      [`GET ${PEOPLE}/sources`]: "sources.200",
      [`PUT ${PEOPLE}/sources/calendar-1`]: "source.calendar.pending.200",
      [`POST ${PEOPLE}/sources/calendar-1/connect`]: "connect.200",
      [SOURCES[0]]: noContent,
      [SOURCES[1]]: noContent,
      [QUERY]: "entity-free.available.200",
    });
    const started = await startConnectSocle(OWNER);
    if (started.kind !== "ok") throw new Error("The sign-in didn't start.");
    const state = new URL(started.url).searchParams.get("state")!;
    await finishConnectSocle(OWNER, new URL(`https://www.eisenq.app/api/socle/callback?code=made-up-code&state=${state}`), started.sealed);
    await availabilityStatus(OWNER, PERSON);
    await connectCalendar(OWNER, PERSON, 1, ADDRESS);
    await whenFree(OWNER, PERSON);
    await disconnectCalendar(OWNER, PERSON, 1);
    await disconnectSocle(OWNER, PERSON);
    expect(socle.keys()).toContain(WHOAMI);
    expect(socle.keys()).not.toContain(`DELETE ${PEOPLE}`);
    expect(socle.keys().some((key) => key.includes("/contacts"))).toBe(false);
  });
});

describe("what a failure leaves to log", () => {
  const problems = readdirSync(RECORDINGS)
    .filter((file) => file.startsWith("problem."))
    .map((file) => file.replace(/\.json$/, ""));

  it("is the status, the problem's type and Socle's request ID, for every problem Socle can answer", async () => {
    expect(problems.length).toBeGreaterThanOrEqual(9);
    for (const name of problems) {
      await seedSocleTokens(OWNER);
      fakeSocle({ [QUERY]: name, [`GET ${PEOPLE}`]: name });
      for (const result of [await whenFree(OWNER, PERSON, now), await connectCalendar(OWNER, PERSON, 1, ADDRESS)]) {
        expect(result.kind, name).toBe("trouble");
        const { log } = result as { log?: Record<string, unknown> };
        expect(Object.keys(log ?? {}).filter((key) => !["status", "type", "requestId"].includes(key)), name).toEqual([]);
        // No token, ID, time, address or link: nothing of the request, and none of Socle's own words.
        const text = JSON.stringify(result);
        for (const secret of [ACCESS, REFRESH, NEW_ACCESS, NEW_REFRESH, PERSON, OWNER, ADDRESS, "2026-06", "https://", "detail", "title"]) {
          expect(text, `${name}: ${secret}`).not.toContain(secret);
        }
      }
    }
  });

  it("is fixed words only when Socle's sign-in fails a refresh", async () => {
    await seedSocleTokens(OWNER, { expiresAt: Date.now() - 1000 });
    fakeSocle({}, { token: () => json({ error: "server_error" }, 500) });
    const result = await whenFree(OWNER, PERSON, now);
    expect(result).toEqual({ kind: "trouble", code: "socle-unreachable", log: { status: 500, type: "sign-in-refresh-server-error" } });
  });
});
