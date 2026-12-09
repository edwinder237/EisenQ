import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import { auth } from "@clerk/nextjs/server";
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
  json as answering,
  newTokens,
  noContent,
  seedSocleTokens,
  socleEnv,
} from "~/test/fake-socle-availability";
import type * as FakeSocle from "~/test/fake-socle-availability";
import { OTHER, OWNER, json, jsonRequest, seedSettings } from "~/test/helpers";
import type * as SocleClient from "~/vendor/socle-client";

// The routes behind Settings → Integrations → Availability: who may call
// them, what they answer, and what they log. Recorded answers and a made-up
// sign-in server only.

const testEnv = vi.hoisted(() => ({}) as ReturnType<typeof FakeSocle.socleEnv>);

vi.mock("~/server/db", () => import("~/test/fake-db"));
vi.mock("~/env", () => ({ env: testEnv }));
vi.mock("@clerk/nextjs/server", () => ({ auth: vi.fn(), clerkClient: vi.fn() }));
// The shared client as it is, without its waits before a retry.
vi.mock("~/vendor/socle-client", async (original) => {
  const real = await original<typeof SocleClient>();
  const createSocleClient: typeof real.createSocleClient = (config) =>
    real.createSocleClient({ ...config, pause: async () => undefined });
  return { ...real, createSocleClient };
});

const ADDRESS = "someone@example.com";
const QUERY = "POST /v1/availability/queries/entity-free";
const WHOAMI = "GET /v1/system/whoami";
const SOURCES = [`DELETE ${PEOPLE}/sources/calendar-1`, `DELETE ${PEOPLE}/sources/calendar-2`] as const;
const COOKIE = "socle_sign_in";
const NAMES = `GET ${PEOPLE}/event-titles`;
const NAMES_SETTING = `PUT ${PEOPLE}/sources/calendar-1/event-titles`;

const slot = (value: string) => ({ params: Promise.resolve({ slot: value }) });

const routes = {
  status: async () => (await import("~/app/api/socle/availability/route")).GET(),
  free: async () => (await import("~/app/api/socle/availability/free/route")).POST(),
  busy: async () => (await import("~/app/api/socle/availability/busy/route")).POST(),
  connect: async (n = "1", body: unknown = { expectedEmail: ADDRESS }) =>
    (await import("~/app/api/socle/availability/calendars/[slot]/connect/route")).POST(
      jsonRequest(`/api/socle/availability/calendars/${n}/connect`, "POST", body),
      slot(n),
    ),
  disconnectCalendar: async (n = "1") =>
    (await import("~/app/api/socle/availability/calendars/[slot]/route")).DELETE(
      jsonRequest(`/api/socle/availability/calendars/${n}`, "DELETE"),
      slot(n),
    ),
  names: async (n = "1", body: unknown = { show: true }) =>
    (await import("~/app/api/socle/availability/calendars/[slot]/names/route")).PUT(
      jsonRequest(`/api/socle/availability/calendars/${n}/names`, "PUT", body),
      slot(n),
    ),
  disconnectSocle: async () => (await import("~/app/api/socle/connection/route")).DELETE(),
  remove: async () => (await import("~/app/api/socle/availability/route")).DELETE(),
  addMe: async () => (await import("~/app/api/socle/availability/route")).POST(),
  connectSocle: async () => (await import("~/app/api/socle/connect/route")).POST(),
  /** The return from Socle's sign-in: its query, and the cookie the browser sends back. */
  callback: async (query = "code=made-up-code&state=made-up", sealed?: string) =>
    (await import("~/app/api/socle/callback/route")).GET(
      new NextRequest(`https://www.eisenq.app/api/socle/callback?${query}`, {
        headers: sealed === undefined ? {} : { cookie: `${COOKIE}=${encodeURIComponent(sealed)}` },
      }),
    ),
  settings: async () => (await import("~/app/api/settings/route")).GET(),
};
const everyRoute = [
  routes.status,
  routes.free,
  routes.busy,
  routes.connect,
  routes.disconnectCalendar,
  routes.names,
  routes.disconnectSocle,
  routes.remove,
  routes.addMe,
  routes.connectSocle,
  routes.callback,
];

const connected = () => socleConnection.connected(OWNER);
const everythingLogged = (...spies: MockInstance[]) => JSON.stringify(spies.map((spy) => spy.mock.calls));

let warn: MockInstance<typeof console.warn>;

beforeEach(async () => {
  resetFakeDb();
  vi.mocked(auth).mockResolvedValue({ userId: OWNER } as never);
  Object.assign(testEnv, socleEnv(), { SOCLE_AVAILABILITY_ACCOUNT: OWNER, SOCLE_OWNER_PERSON_ID: PERSON });
  await seedSettings(OWNER);
  await seedSettings(OTHER);
  await seedSocleTokens(OWNER);
  warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("who may call", () => {
  it("nobody signed out", async () => {
    vi.mocked(auth).mockResolvedValue({ userId: null } as never);
    for (const route of everyRoute) expect((await route()).status).toBe(401);
    expect(await connected()).toBe(true);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("no other account: the routes aren't there for them", async () => {
    vi.mocked(auth).mockResolvedValue({ userId: OTHER } as never);
    for (const route of everyRoute) expect((await route()).status).toBe(404);
    expect(fetch).not.toHaveBeenCalled();
    expect(await connected()).toBe(true);
    expect(await socleConnection.connected(OTHER)).toBe(false);
  });

  it("nobody at all while either setting is unset", async () => {
    testEnv.SOCLE_OWNER_PERSON_ID = undefined;
    for (const route of everyRoute) expect((await route()).status).toBe(404);
    Object.assign(testEnv, { SOCLE_OWNER_PERSON_ID: PERSON, SOCLE_AVAILABILITY_ACCOUNT: undefined });
    for (const route of everyRoute) expect((await route()).status).toBe(404);
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe("while EisenQ's client on Socle's sign-in isn't set up", () => {
  beforeEach(() => {
    testEnv.SOCLE_OAUTH_CLIENT_ID = undefined;
  });

  it("opens the screen without calling Socle, tokens saved or not", async () => {
    const res = await routes.status();
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await json(res)).toEqual({
      connected: true,
      signInReady: false,
      calendars: null,
      trouble: "sign-in-not-ready",
      error: "Socle's sign-in isn't set up in EisenQ yet.",
    });

    await socleConnection.forget(OWNER);
    expect(await json(await routes.status())).toEqual({ connected: false, signInReady: false, calendars: null });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("answers every action 503, and calls nothing", async () => {
    for (const route of [routes.free, routes.busy, routes.connect, routes.disconnectCalendar, routes.remove, routes.addMe, routes.connectSocle]) {
      const res = await route();
      expect(res.status).toBe(503);
      expect(await json(res)).toEqual({ error: "Socle's sign-in isn't set up in EisenQ yet.", code: "sign-in-not-ready" });
    }
    expect(fetch).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
  });

  it("sends a return back to the dashboard, saying why", async () => {
    const res = await routes.callback();
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe(
      "https://www.eisenq.app/dashboard?settings=availability&socle_connect=failed&socle_reason=not_set_up",
    );
  });

  it("lets Disconnect Socle delete EisenQ's copy of the tokens, with no call", async () => {
    expect(await json(await routes.disconnectSocle())).toEqual({ calendarsDisconnected: false, revoked: false });
    expect(await connected()).toBe(false);
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe("Connect Socle", () => {
  /** Presses "Connect Socle": the address to open, and the cookie the browser keeps. */
  async function leave() {
    const res = await routes.connectSocle();
    const { url } = await json<{ url: string }>(res);
    const cookie = res.cookies.get(COOKIE)!;
    return { res, url, cookie, state: new URL(url).searchParams.get("state")! };
  }

  beforeEach(() => socleConnection.forget(OWNER));

  it("answers Socle's sign-in address, and keeps the one-time values in a cookie only the callback gets", async () => {
    fakeSocle();
    const { res, url, cookie, state } = await leave();
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(new URL(url).origin).toBe(SIGN_IN);
    expect(new URL(url).searchParams.get("redirect_uri")).toBe("https://www.eisenq.app/api/socle/callback");
    expect(url).not.toContain(CLIENT_SECRET);
    expect(cookie).toMatchObject({ httpOnly: true, secure: true, sameSite: "lax", path: "/api/socle/callback", maxAge: 600 });
    // Sealed: neither the state nor anything else can be read from it.
    expect(cookie.value).not.toContain(state);
    expect(await connected()).toBe(false);
  });

  it("comes back, saves the tokens encrypted, and lands on the dashboard with one word", async () => {
    const socle = fakeSocle({ [WHOAMI]: "whoami.200" }, { token: () => newTokens(ACCESS, REFRESH) });
    const { cookie, state } = await leave();
    const res = await routes.callback(`code=made-up-code&state=${state}`, cookie.value);
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("https://www.eisenq.app/dashboard?settings=availability&socle_connect=connected");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("referrer-policy")).toBe("no-referrer");
    // The cookie is spent.
    expect(res.cookies.get(COOKIE)).toMatchObject({ value: "", maxAge: 0, path: "/api/socle/callback" });
    expect(await connected()).toBe(true);
    const kept = JSON.stringify(await userSettingsCollection.findOne({ userId: OWNER }));
    for (const secret of [ACCESS, REFRESH, "made-up-code"]) expect(kept).not.toContain(secret);
    expect(socle.keys()).toEqual([WHOAMI]);
    expect(warn).not.toHaveBeenCalled();
  });

  it("revokes the token a second sign-in replaced; if that isn't confirmed, logs one fixed line and still connects", async () => {
    await seedSocleTokens(OWNER);
    const confirmed = fakeSocle({ [WHOAMI]: "whoami.200" });
    const first = await leave();
    const ok = await routes.callback(`code=made-up-code&state=${first.state}`, first.cookie.value);
    expect(ok.headers.get("location")).toBe("https://www.eisenq.app/dashboard?settings=availability&socle_connect=connected");
    expect(confirmed.revoked).toEqual([REFRESH]);
    expect(warn).not.toHaveBeenCalled();

    await seedSocleTokens(OWNER);
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    fakeSocle({ [WHOAMI]: "whoami.200" }, { revoke: () => new Response(null, { status: 500 }) });
    const second = await leave();
    const res = await routes.callback(`code=made-up-code&state=${second.state}`, second.cookie.value);
    expect(res.headers.get("location")).toBe("https://www.eisenq.app/dashboard?settings=availability&socle_connect=connected");
    expect(await connected()).toBe(true);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith("[socle-availability] connect-socle", { status: 0, type: "replaced-token-not-revoked" });
    const logged = everythingLogged(log, warn, error);
    for (const secret of [REFRESH, NEW_REFRESH, ACCESS, NEW_ACCESS, "made-up-code", second.state, OWNER]) expect(logged).not.toContain(secret);
  });

  it("connects nothing on a return without the cookie, with another's cookie, or with another state", async () => {
    const socle = fakeSocle();
    const { cookie, state } = await leave();
    const failed = "https://www.eisenq.app/dashboard?settings=availability&socle_connect=failed";
    expect((await routes.callback(`code=made-up-code&state=${state}`)).headers.get("location")).toBe(failed);
    expect((await routes.callback("code=made-up-code&state=someone-elses", cookie.value)).headers.get("location")).toBe(failed);
    expect((await routes.callback(`code=made-up-code&state=${state}`, "not:the:cookie")).headers.get("location")).toBe(failed);
    expect(socle.tokenCalls).toEqual([]);
    expect(await connected()).toBe(false);
  });

  it("says refused when the person pressed Cancel on Socle's page", async () => {
    fakeSocle();
    const { cookie, state } = await leave();
    const res = await routes.callback(`error=access_denied&state=${state}`, cookie.value);
    expect(res.headers.get("location")).toBe("https://www.eisenq.app/dashboard?settings=availability&socle_connect=refused");
    expect(await connected()).toBe(false);
  });

  it("ends the connection again, and says why, when Socle doesn't list EisenQ's client", async () => {
    const socle = fakeSocle({ [WHOAMI]: "whoami.unlisted.200" }, { token: () => newTokens(ACCESS, REFRESH) });
    const { cookie, state } = await leave();
    const res = await routes.callback(`code=made-up-code&state=${state}`, cookie.value);
    expect(res.headers.get("location")).toBe(
      "https://www.eisenq.app/dashboard?settings=availability&socle_connect=failed&socle_reason=not_listed",
    );
    expect(socle.revoked).toEqual([REFRESH]);
    expect(await connected()).toBe(false);
  });

  it("logs the status and a fixed word for the step: never the code, the state, a token or the address", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    fakeSocle({}, { token: () => answering({ error: "invalid_client" }, 401) });
    const { url, cookie, state } = await leave();
    const res = await routes.callback(`code=made-up-code&state=${state}`, cookie.value);
    expect(res.headers.get("location")).toBe("https://www.eisenq.app/dashboard?settings=availability&socle_connect=failed");
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith("[socle-availability] connect-socle", { status: 401, type: "sign-in-exchange-refused" });
    const logged = everythingLogged(log, warn, error);
    for (const secret of ["made-up-code", state, cookie.value, url, CLIENT_SECRET, OWNER, PERSON]) expect(logged).not.toContain(secret);
  });

  it("says Socle can't be reached when its sign-in doesn't answer", async () => {
    fakeSocle();
    const { cookie, state } = await leave();
    fakeSocle({}, { token: () => Promise.reject(new TypeError("fetch failed")) });
    const res = await routes.callback(`code=made-up-code&state=${state}`, cookie.value);
    expect(res.headers.get("location")).toBe(
      "https://www.eisenq.app/dashboard?settings=availability&socle_connect=failed&socle_reason=unreachable",
    );
  });
});

describe("Disconnect Socle", () => {
  it("disconnects both calendars in Socle, then revokes and deletes the tokens, and nothing else", async () => {
    const socle = fakeSocle({ [SOURCES[0]]: noContent, [SOURCES[1]]: noContent });
    const res = await routes.disconnectSocle();
    expect(res.status).toBe(200);
    expect(await json(res)).toEqual({ calendarsDisconnected: true, revoked: true });
    expect(socle.keys()).toEqual(SOURCES);
    expect(socle.revoked).toEqual([REFRESH]);
    const doc = (await userSettingsCollection.findOne({ userId: OWNER })) as Record<string, unknown>;
    expect(doc).not.toHaveProperty("socleTokensEnc");
    expect(doc.mcp).toBeDefined();
    // Pressed again, it's still done, and Socle isn't called.
    expect(await json(await routes.disconnectSocle())).toEqual({ calendarsDisconnected: true, revoked: false });
    expect(socle.calls).toHaveLength(2);
    expect(warn).not.toHaveBeenCalled();
  });

  it("keeps the tokens and answers 409 when Socle refuses a calendar's delete for another reason", async () => {
    const socle = fakeSocle({ [SOURCES[0]]: "problem.409.too-many-calendars" });
    const res = await routes.disconnectSocle();
    expect(res.status).toBe(409);
    expect(socle.revoked).toEqual([]);
    expect(await connected()).toBe(true);
    expect(warn).toHaveBeenCalledWith("[socle-availability] disconnect-socle", expect.objectContaining({ status: 409 }));
  });

  it("deletes tokens Socle no longer takes, and tells the page the calendars weren't disconnected", async () => {
    fakeSocle({ [SOURCES[0]]: "problem.401.invalid-token" });
    const res = await routes.disconnectSocle();
    expect(res.status).toBe(200);
    expect(await json(res)).toEqual({ calendarsDisconnected: false, revoked: true });
    expect(await connected()).toBe(false);
    // A fixed line says the calendars were left, with the status, the type and the request ID only.
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith("[socle-availability] disconnect-socle-calendars-left", {
      status: 401,
      type: "about:blank",
      requestId: REQUEST_ID,
    });
  });
});

describe("Add me to Availability", () => {
  it("registers the person from the server, with their own token, and tells the page it did", async () => {
    const socle = fakeSocle({ [`GET ${PEOPLE}`]: "problem.404.person-not-found", [`PUT ${PEOPLE}`]: "person.200" });
    const res = await routes.addMe();
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await json(res)).toEqual({ added: true });
    expect(socle.keys()).toEqual([`GET ${PEOPLE}`, `PUT ${PEOPLE}`]);
    expect(socle.calls.every((call) => call.authorization === `Bearer ${ACCESS}`)).toBe(true);
    expect(warn).not.toHaveBeenCalled();
  });

  it("changes nothing for a person Socle already has", async () => {
    const socle = fakeSocle({ [`GET ${PEOPLE}`]: "person.200" });
    expect(await json(await routes.addMe())).toEqual({ added: false });
    expect(socle.keys()).toEqual([`GET ${PEOPLE}`]);
  });

  it("says so, and logs no ID, when Socle refuses", async () => {
    fakeSocle({ [`GET ${PEOPLE}`]: "problem.403.insufficient-scope" });
    const res = await routes.addMe();
    expect(res.status).toBe(403);
    expect(await json(res)).toMatchObject({ code: "not-allowed" });
    const logged = everythingLogged(warn);
    expect(logged).toContain("add-to-availability");
    for (const secret of [ACCESS, PERSON, OWNER]) expect(logged).not.toContain(secret);
  });

  it("tells the page whether Socle has the person, so the button shows only when it doesn't", async () => {
    fakeSocle({ [`GET ${PEOPLE}/sources`]: "problem.404.person-not-found" });
    expect(await json(await routes.status())).toMatchObject({ connected: true, registered: false });
    fakeSocle({ [`GET ${PEOPLE}/sources`]: "sources.200" });
    expect(await json(await routes.status())).toMatchObject({ connected: true, registered: true });
  });

  it("is what Ask Socle points to when Socle doesn't have the person, without registering them", async () => {
    const socle = fakeSocle({ [QUERY]: "problem.404.person-not-found" });
    const res = await routes.free();
    expect(res.status).toBe(409);
    expect(await json(res)).toEqual({
      error: 'Socle doesn\'t have you yet. Press "Add me to Availability", or connect a calendar, first.',
      code: "not-registered",
    });
    expect(socle.keys()).toEqual([QUERY]);
  });
});

describe("Remove my availability from Socle", () => {
  it("deletes the person in Availability, from the server, with the person's own token", async () => {
    const socle = fakeSocle({ [`DELETE ${PEOPLE}`]: noContent });
    const res = await routes.remove();
    expect(res.status).toBe(204);
    expect(socle.calls).toEqual([{ key: `DELETE ${PEOPLE}`, authorization: `Bearer ${ACCESS}`, body: undefined }]);
    expect(socle.revoked).toEqual([]);
    expect(await connected()).toBe(true);
  });

  it("says so, and logs no ID, when Socle refuses", async () => {
    fakeSocle({ [`DELETE ${PEOPLE}`]: "problem.403.insufficient-scope" });
    const res = await routes.remove();
    expect(res.status).toBe(403);
    expect(await json(res)).toMatchObject({ code: "not-allowed" });
    const logged = everythingLogged(warn);
    expect(logged).toContain("remove-availability");
    for (const secret of [ACCESS, PERSON, OWNER]) expect(logged).not.toContain(secret);
  });
});

describe("connected to Socle", () => {
  it("shows the calendars, calling Socle from the server with the person's own token", async () => {
    const socle = fakeSocle({ [`GET ${PEOPLE}/sources`]: "sources.200", [`GET ${PEOPLE}/sources/calendar-1/event-titles`]: "event-titles.setting.on.200" });
    const body = await json<{ calendars: unknown }>(await routes.status());
    expect(body.calendars).toEqual([
      { slot: 1, state: "connected", lastReadAt: "2026-06-02T13:05:00Z", names: true },
      { slot: 2, state: "disconnected", lastReadAt: "2026-05-30T08:00:00Z", names: null },
    ]);
    expect(socle.calls).toEqual([
      { key: `GET ${PEOPLE}/sources`, authorization: `Bearer ${ACCESS}`, body: undefined },
      { key: `GET ${PEOPLE}/sources/calendar-1/event-titles`, authorization: `Bearer ${ACCESS}`, body: undefined },
    ]);
  });

  it("turns a calendar's event names on or off, and refuses anything but the setting", async () => {
    await seedSocleTokens(OWNER, { scopes: SCOPES_WITH_NAMES });
    const socle = fakeSocle({ [NAMES_SETTING]: "event-titles.setting.on.200" });
    const on = await routes.names("1", { show: true });
    expect(on.status).toBe(200);
    expect(on.headers.get("cache-control")).toBe("no-store");
    expect(await json(on)).toEqual({ show: true });
    expect(socle.calls).toEqual([{ key: NAMES_SETTING, authorization: `Bearer ${ACCESS}`, body: { show: true } }]);

    for (const body of [{}, { show: "yes" }, { show: true, calendar: 2 }, null]) expect((await routes.names("1", body)).status).toBe(400);
    expect((await routes.names("3")).status).toBe(404);
    expect(socle.calls).toHaveLength(1);
  });

  it("says to allow event names first while the tokens don't carry their scope, and asks Socle nothing", async () => {
    const socle = fakeSocle();
    const res = await routes.names("1", { show: true });
    expect(res.status).toBe(409);
    expect(await json(res)).toMatchObject({ code: "names-not-allowed" });
    expect(socle.calls).toEqual([]);
  });

  it("answers Task Planning the names behind the busy time, never cached, and logs none of them", async () => {
    await seedSocleTokens(OWNER, { scopes: SCOPES_WITH_NAMES });
    const spies = [warn, ...(["log", "error", "info", "debug"] as const).map((level) => vi.spyOn(console, level).mockImplementation(() => undefined))];
    fakeSocle({ [QUERY]: "entity-free.available.200", [NAMES]: "event-titles.200" });
    const res = await routes.busy();
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = await json<{ names: { events: { title: string }[] } }>(res);
    expect(body.names.events.map((event) => event.title)).toEqual(["Made-up clinic visit", "Quarterly planning", "Day off"]);
    for (const spy of spies) expect(spy).not.toHaveBeenCalled();
    // And nothing of the answer was saved.
    expect(JSON.stringify(await userSettingsCollection.findOne({ userId: OWNER }))).not.toMatch(/clinic|Quarterly|Day off/);
  });

  it("still answers the busy time when the names can't be read, and logs the status, the type and the request ID only", async () => {
    await seedSocleTokens(OWNER, { scopes: SCOPES_WITH_NAMES });
    fakeSocle({ [QUERY]: "entity-free.available.200", [NAMES]: "problem.503.calendars-not-set-up" });
    const res = await routes.busy();
    expect(res.status).toBe(200);
    expect(await json(res)).toMatchObject({ known: true, busy: [{ reason: "busy" }], names: null, namesAsked: true });
    expect(warn.mock.calls).toEqual([["[socle-availability] busy-names", { status: 503, type: "calendars-not-set-up", requestId: REQUEST_ID }]]);
  });

  it("hands Google's sign-in link to the page, and keeps and logs none of it", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    fakeSocle({
      [`GET ${PEOPLE}`]: "person.200",
      [`PUT ${PEOPLE}/sources/calendar-2`]: "source.calendar.pending.200",
      [`POST ${PEOPLE}/sources/calendar-2/connect`]: "connect.200",
    });
    const res = await routes.connect("2");
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const { url } = await json<{ url: string }>(res);
    expect(url).toBe("https://sign-in.example/connect?state=made-up-and-leads-nowhere");
    const kept = JSON.stringify(await userSettingsCollection.findOne({ userId: OWNER }));
    expect(kept).not.toContain(url);
    expect(kept).not.toContain(ADDRESS);
    for (const spy of [log, warn, error]) expect(spy).not.toHaveBeenCalled();
  });

  it("refuses a calendar that isn't 1 or 2, and a body without an address", async () => {
    fakeSocle();
    expect((await routes.connect("3")).status).toBe(404);
    expect((await routes.connect("calendar-1")).status).toBe(404);
    expect((await routes.disconnectCalendar("0")).status).toBe(404);
    for (const body of [{}, { expectedEmail: 7 }, { expectedEmail: "someone" }, "not an object"]) {
      const res = await routes.connect("1", body);
      expect(res.status).toBe(400);
      expect(await json(res)).toEqual({ error: "Enter the Google account's email address.", code: "invalid-address" });
    }
    expect(fetch).not.toHaveBeenCalled();
  });

  it("logs a refusal's status, type and request ID: nothing else", async () => {
    fakeSocle({
      [`GET ${PEOPLE}`]: "person.200",
      [`PUT ${PEOPLE}/sources/calendar-1`]: "source.calendar.pending.200",
      [`POST ${PEOPLE}/sources/calendar-1/connect`]: "problem.409.too-many-calendars",
    });
    const res = await routes.connect();
    expect(res.status).toBe(409);
    expect(await json(res)).toEqual({
      error: "Socle already holds 2 Google accounts for you. Disconnect one first.",
      code: "too-many-calendars",
    });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith("[socle-availability] connect", {
      status: 409,
      type: "too-many-calendars",
      requestId: REQUEST_ID,
    });
    const logged = everythingLogged(warn);
    for (const secret of [ACCESS, REFRESH, PERSON, ADDRESS, OWNER]) expect(logged).not.toContain(secret);
  });

  it("disconnects a calendar", async () => {
    const socle = fakeSocle({ [SOURCES[1]]: noContent });
    const res = await routes.disconnectCalendar("2");
    expect(res.status).toBe(204);
    expect(socle.keys()).toEqual([SOURCES[1]]);
    expect(await connected()).toBe(true);
  });

  it("answers when the person is free, and tells them to connect again when the token is refused", async () => {
    fakeSocle({ [QUERY]: "entity-free.unknown.200" });
    const res = await routes.free();
    expect(res.status).toBe(200);
    expect(await json(res)).toMatchObject({ status: "unknown", free: [] });

    fakeSocle({ [QUERY]: "problem.401.invalid-token" });
    const refused = await routes.free();
    expect(refused.status).toBe(409);
    expect(await json(refused)).toMatchObject({ code: "sign-in-again" });
  });

  it("answers Task Planning's busy time, with nothing logged, and says so when Socle can't be asked", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const socle = fakeSocle({ [QUERY]: "entity-free.available.200" });
    const res = await routes.busy();
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(await json(res)).toMatchObject({ known: true, busy: [{ reason: "busy", calendar: 1 }] });
    expect(socle.keys()).toEqual([QUERY]);
    for (const spy of [log, warn]) expect(spy).not.toHaveBeenCalled();

    fakeSocle({ [QUERY]: "problem.404.person-not-found" });
    const missing = await routes.busy();
    expect(missing.status).toBe(409);
    expect(await json(missing)).toMatchObject({ code: "not-registered" });
    expect(everythingLogged(warn)).not.toContain(PERSON);
  });

  it("refreshes the tokens when they're about to end, and logs nothing of it", async () => {
    await seedSocleTokens(OWNER, { expiresAt: Date.now() - 1000 });
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const socle = fakeSocle({ [QUERY]: "entity-free.available.200" });
    expect((await routes.free()).status).toBe(200);
    expect(socle.tokenCalls).toHaveLength(1);
    expect(socle.calls[0]!.authorization).toBe(`Bearer ${NEW_ACCESS}`);
    const kept = JSON.stringify(await userSettingsCollection.findOne({ userId: OWNER }));
    for (const secret of [NEW_ACCESS, NEW_REFRESH]) expect(kept).not.toContain(secret);
    for (const spy of [log, warn]) expect(spy).not.toHaveBeenCalled();
  });
});

describe("GET /api/settings", () => {
  type Settings = { socle: { offered: boolean; connected: boolean } };

  it("tells the page whether to show Availability, and never sends a token or the person's ID", async () => {
    const res = await routes.settings();
    const text = await res.text();
    expect((JSON.parse(text) as Settings).socle).toEqual({ offered: true, connected: true });
    expect(text).not.toContain("socleTokens");
    for (const secret of [ACCESS, REFRESH, PERSON]) expect(text).not.toContain(secret);
  });

  it("offers it to nobody else", async () => {
    vi.mocked(auth).mockResolvedValue({ userId: OTHER } as never);
    expect((await json<Settings>(await routes.settings())).socle).toEqual({ offered: false, connected: false });
    vi.mocked(auth).mockResolvedValue({ userId: OWNER } as never);
    testEnv.SOCLE_AVAILABILITY_ACCOUNT = undefined;
    expect((await json<Settings>(await routes.settings())).socle.offered).toBe(false);
  });
});
