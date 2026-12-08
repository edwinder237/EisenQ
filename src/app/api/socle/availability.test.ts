import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import { auth } from "@clerk/nextjs/server";
import type * as SocleConnection from "~/server/socle-connection";
import { socleAccess, socleConnection } from "~/server/socle-connection";
import { resetFakeDb, userSettingsCollection } from "~/test/fake-db";
import { OTHER, OWNER, json, jsonRequest, seedSettings } from "~/test/helpers";

// The routes behind Settings → Integrations → Availability: who may call
// them, what they answer, and what they log. Recorded answers only.

const testEnv = vi.hoisted(() => ({
  SETTINGS_ENCRYPTION_KEY: "0".repeat(64),
  SOCLE_API_URL: "https://socle.test" as string | undefined,
  SOCLE_CALENDAR_ADAPTER: "adapter-from-the-setting" as string | undefined,
  SOCLE_AVAILABILITY_ACCOUNT: undefined as string | undefined,
  SOCLE_OWNER_PERSON_ID: undefined as string | undefined,
  MCP_ORIGIN: undefined as string | undefined,
}));

vi.mock("~/server/db", () => import("~/test/fake-db"));
vi.mock("~/env", () => ({ env: testEnv }));
vi.mock("@clerk/nextjs/server", () => ({ auth: vi.fn(), clerkClient: vi.fn() }));
// The refresh isn't built: by default it answers as it does in production,
// and a test that needs Socle's answer hands it a made-up access token.
vi.mock("~/server/socle-connection", async (original) => {
  const real = await original<typeof SocleConnection>();
  return { ...real, socleAccess: vi.fn(real.socleAccess) };
});

const RECORDINGS = join(dirname(fileURLToPath(import.meta.url)), "../../../test/recordings/socle-availability");
const PERSON = "3f2a1b0c-9d8e-4f7a-8b6c-5d4e3f2a1b0c";
const TOKEN = "made-up-header.made-up-payload.made-up-signature";
const REFRESH = "made-up-refresh-token-0000000000000000";
const REQUEST_ID = "7900067e-3fbe-4bd7-8b2b-f7ac13e48b72";
const ADDRESS = "someone@example.com";
const PEOPLE = `/v1/availability/people/${PERSON}`;

function recorded(name: string): Response {
  const { status, headers, body } = JSON.parse(readFileSync(join(RECORDINGS, `${name}.json`), "utf8")) as {
    status: number;
    headers: Record<string, string>;
    body?: unknown;
  };
  return new Response(body === undefined ? null : JSON.stringify(body), { status, headers });
}

/** Socle answers with a made-up access token in hand. Returns the calls made. */
function socleAnswers(answers: Record<string, string>) {
  vi.mocked(socleAccess).mockResolvedValue({ kind: "ok", accessToken: TOKEN });
  const calls: { key: string; authorization: string | null }[] = [];
  vi.mocked(fetch).mockImplementation(async (url, init) => {
    const address = new URL(url instanceof Request ? url.url : url.toString());
    const key = `${init?.method} ${address.origin}${address.pathname}`;
    calls.push({ key, authorization: new Headers(init?.headers).get("authorization") });
    const name = answers[`${init?.method} ${address.pathname}`];
    if (!name) throw new Error(`The route made a call the test didn't expect: ${key}`);
    return recorded(name);
  });
  return calls;
}

const slot = (value: string) => ({ params: Promise.resolve({ slot: value }) });

const routes = {
  status: async () => (await import("~/app/api/socle/availability/route")).GET(),
  free: async () => (await import("~/app/api/socle/availability/free/route")).POST(),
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
  disconnectSocle: async () => (await import("~/app/api/socle/connection/route")).DELETE(),
  remove: async () => (await import("~/app/api/socle/availability/route")).DELETE(),
  settings: async () => (await import("~/app/api/settings/route")).GET(),
};
const everyRoute = [routes.status, routes.free, routes.connect, routes.disconnectCalendar, routes.disconnectSocle, routes.remove];

let warn: MockInstance<typeof console.warn>;

beforeEach(async () => {
  resetFakeDb();
  vi.mocked(socleAccess).mockReset();
  vi.mocked(auth).mockResolvedValue({ userId: OWNER } as never);
  Object.assign(testEnv, { SOCLE_AVAILABILITY_ACCOUNT: OWNER, SOCLE_OWNER_PERSON_ID: PERSON });
  await seedSettings(OWNER);
  await seedSettings(OTHER);
  await socleConnection.save(OWNER, REFRESH);
  warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("who may call", () => {
  it("nobody signed out", async () => {
    vi.mocked(auth).mockResolvedValue({ userId: null } as never);
    for (const route of everyRoute) expect((await route()).status).toBe(401);
    expect(await socleConnection.connected(OWNER)).toBe(true);
  });

  it("no other account: the routes aren't there for them", async () => {
    vi.mocked(auth).mockResolvedValue({ userId: OTHER } as never);
    for (const route of everyRoute) expect((await route()).status).toBe(404);
    expect(socleAccess).not.toHaveBeenCalled();
    expect(await socleConnection.connected(OWNER)).toBe(true);
  });

  it("nobody at all while either setting is unset", async () => {
    testEnv.SOCLE_OWNER_PERSON_ID = undefined;
    for (const route of everyRoute) expect((await route()).status).toBe(404);
    Object.assign(testEnv, { SOCLE_OWNER_PERSON_ID: PERSON, SOCLE_AVAILABILITY_ACCOUNT: undefined });
    for (const route of everyRoute) expect((await route()).status).toBe(404);
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe("as the app is today, without Socle's sign-in", () => {
  it("opens the screen without calling Socle, token saved or not", async () => {
    const res = await routes.status();
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await json(res)).toEqual({
      connected: true,
      signInReady: false,
      calendars: null,
      trouble: "sign-in-not-ready",
      error: "Socle's sign-in isn't available in EisenQ yet.",
    });

    await socleConnection.remove(OWNER);
    expect(await json(await routes.status())).toEqual({ connected: false, signInReady: false, calendars: null });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("answers every action 503, and calls nothing", async () => {
    for (const route of [routes.free, routes.connect, routes.disconnectCalendar, routes.remove]) {
      const res = await route();
      expect(res.status).toBe(503);
      expect(await json(res)).toEqual({
        error: "Socle's sign-in isn't available in EisenQ yet.",
        code: "sign-in-not-ready",
      });
    }
    expect(fetch).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
  });

  it("answers 409 to someone who hasn't connected Socle", async () => {
    await socleConnection.remove(OWNER);
    const res = await routes.free();
    expect(res.status).toBe(409);
    expect(await json(res)).toEqual({ error: "Connect Socle first.", code: "not-connected" });
  });
});

describe("Disconnect Socle", () => {
  it("disconnects both calendars in Socle, then deletes the token and nothing else", async () => {
    const calls = socleAnswers({});
    vi.mocked(fetch).mockImplementation(async (url, init) => {
      calls.push({ key: `${init?.method} ${url instanceof Request ? url.url : url.toString()}`, authorization: null });
      return new Response(null, { status: 204 });
    });
    const res = await routes.disconnectSocle();
    expect(res.status).toBe(200);
    expect(await json(res)).toEqual({ calendarsDisconnected: true });
    expect(calls.map((call) => call.key)).toEqual([
      `DELETE https://socle.test${PEOPLE}/sources/calendar-1`,
      `DELETE https://socle.test${PEOPLE}/sources/calendar-2`,
    ]);
    const doc = (await userSettingsCollection.findOne({ userId: OWNER })) as Record<string, unknown>;
    expect(doc).not.toHaveProperty("socleRefreshTokenEnc");
    expect(doc.mcp).toBeDefined();
    // Pressed again, it's still done, and Socle isn't called.
    vi.mocked(socleAccess).mockImplementation(async () => ({ kind: "not-connected" }));
    expect(await json(await routes.disconnectSocle())).toEqual({ calendarsDisconnected: true });
    expect(calls).toHaveLength(2);
  });

  it("keeps the token and answers 409 when Socle refuses a calendar's delete for another reason", async () => {
    socleAnswers({ [`DELETE ${PEOPLE}/sources/calendar-1`]: "problem.409.too-many-calendars" });
    const res = await routes.disconnectSocle();
    expect(res.status).toBe(409);
    expect(await socleConnection.connected(OWNER)).toBe(true);
    expect(warn).toHaveBeenCalledWith("[socle-availability] disconnect-socle", expect.objectContaining({ status: 409 }));
  });

  it("deletes a token Socle no longer takes, and tells the page the calendars weren't disconnected", async () => {
    socleAnswers({ [`DELETE ${PEOPLE}/sources/calendar-1`]: "problem.401.invalid-token" });
    const res = await routes.disconnectSocle();
    expect(res.status).toBe(200);
    expect(await json(res)).toEqual({ calendarsDisconnected: false });
    expect(await socleConnection.connected(OWNER)).toBe(false);
  });

  it("as the app is today, deletes the token with no call to Socle", async () => {
    expect(await json(await routes.disconnectSocle())).toEqual({ calendarsDisconnected: false });
    expect(await socleConnection.connected(OWNER)).toBe(false);
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe("Remove my availability from Socle", () => {
  it("deletes the person in Availability, from the server, with the person's own token", async () => {
    vi.mocked(socleAccess).mockResolvedValue({ kind: "ok", accessToken: TOKEN });
    vi.mocked(fetch).mockResolvedValue(new Response(null, { status: 204 }));
    const res = await routes.remove();
    expect(res.status).toBe(204);
    expect(fetch).toHaveBeenCalledTimes(1);
    const [address, init] = vi.mocked(fetch).mock.calls[0]!;
    expect(address).toBe(`https://socle.test${PEOPLE}`);
    expect(init?.method).toBe("DELETE");
    expect(new Headers(init?.headers).get("authorization")).toBe(`Bearer ${TOKEN}`);
    expect(await socleConnection.connected(OWNER)).toBe(true);
  });

  it("says so, and logs no ID, when Socle refuses", async () => {
    socleAnswers({ [`DELETE ${PEOPLE}`]: "problem.403.insufficient-scope" });
    const res = await routes.remove();
    expect(res.status).toBe(403);
    expect(await json(res)).toMatchObject({ code: "not-allowed" });
    const logged = JSON.stringify(warn.mock.calls);
    expect(logged).toContain("remove-availability");
    for (const secret of [TOKEN, PERSON, OWNER]) expect(logged).not.toContain(secret);
  });
});

describe("with a token for Socle", () => {
  it("shows the calendars, calling Socle from the server with the person's own token", async () => {
    const calls = socleAnswers({ [`GET ${PEOPLE}/sources`]: "sources.200" });
    const body = await json<{ calendars: unknown }>(await routes.status());
    expect(body.calendars).toEqual([
      { slot: 1, state: "connected", lastReadAt: "2026-06-02T13:05:00Z" },
      { slot: 2, state: "disconnected", lastReadAt: "2026-05-30T08:00:00Z" },
    ]);
    expect(calls).toEqual([{ key: `GET https://socle.test${PEOPLE}/sources`, authorization: `Bearer ${TOKEN}` }]);
    expect(socleAccess).toHaveBeenCalledWith(OWNER);
  });

  it("hands Google's sign-in link to the page, and keeps and logs none of it", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    socleAnswers({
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
    const calls = socleAnswers({});
    expect((await routes.connect("3")).status).toBe(404);
    expect((await routes.connect("calendar-1")).status).toBe(404);
    expect((await routes.disconnectCalendar("0")).status).toBe(404);
    for (const body of [{}, { expectedEmail: 7 }, { expectedEmail: "someone" }, "not an object"]) {
      const res = await routes.connect("1", body);
      expect(res.status).toBe(400);
      expect(await json(res)).toEqual({ error: "Enter the Google account's email address.", code: "invalid-address" });
    }
    expect(calls).toEqual([]);
  });

  it("logs a refusal's status, type and request ID: nothing else", async () => {
    socleAnswers({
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
    const logged = JSON.stringify(warn.mock.calls);
    for (const secret of [TOKEN, REFRESH, PERSON, ADDRESS, OWNER]) expect(logged).not.toContain(secret);
  });

  it("disconnects a calendar", async () => {
    vi.mocked(socleAccess).mockResolvedValue({ kind: "ok", accessToken: TOKEN });
    vi.mocked(fetch).mockResolvedValue(new Response(null, { status: 204 }));
    const res = await routes.disconnectCalendar("2");
    expect(res.status).toBe(204);
    const [address, init] = vi.mocked(fetch).mock.calls[0]!;
    expect(address).toBe(`https://socle.test${PEOPLE}/sources/calendar-2`);
    expect(init?.method).toBe("DELETE");
    expect(await socleConnection.connected(OWNER)).toBe(true);
  });

  it("answers when the person is free, and tells them to connect again when the token is refused", async () => {
    socleAnswers({ "POST /v1/availability/queries/entity-free": "entity-free.unknown.200" });
    const res = await routes.free();
    expect(res.status).toBe(200);
    expect(await json(res)).toMatchObject({ status: "unknown", free: [] });

    socleAnswers({ "POST /v1/availability/queries/entity-free": "problem.401.invalid-token" });
    const refused = await routes.free();
    expect(refused.status).toBe(409);
    expect(await json(refused)).toMatchObject({ code: "sign-in-again" });
  });
});

describe("GET /api/settings", () => {
  type Settings = { socle: { offered: boolean; connected: boolean } };

  it("tells the page whether to show Availability, and never sends the token or the person's ID", async () => {
    const res = await routes.settings();
    const text = await res.text();
    expect((JSON.parse(text) as Settings).socle).toEqual({ offered: true, connected: true });
    expect(text).not.toContain("socleRefreshToken");
    expect(text).not.toContain(REFRESH);
    expect(text).not.toContain(PERSON);
  });

  it("offers it to nobody else", async () => {
    vi.mocked(auth).mockResolvedValue({ userId: OTHER } as never);
    expect((await json<Settings>(await routes.settings())).socle).toEqual({ offered: false, connected: false });
    vi.mocked(auth).mockResolvedValue({ userId: OWNER } as never);
    testEnv.SOCLE_AVAILABILITY_ACCOUNT = undefined;
    expect((await json<Settings>(await routes.settings())).socle.offered).toBe(false);
  });
});
