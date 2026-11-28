import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { auth } from "@clerk/nextjs/server";
import { encrypt } from "~/server/crypto";
import { safeFetch } from "~/server/safe-fetch";
import { resetFakeDb } from "~/test/fake-db";
import { OTHER, OWNER, json, jsonRequest, seedSettings } from "~/test/helpers";

// POST /api/calendar/feeds: the signed-in person's own calendar feeds, read
// from their saved settings on the server. The browser never holds them.

vi.mock("~/server/db", () => import("~/test/fake-db"));
vi.mock("@clerk/nextjs/server", () => ({ auth: vi.fn(), clerkClient: vi.fn() }));
vi.mock("~/server/safe-fetch", () => ({ safeFetch: vi.fn() }));

const FEED = "https://calendar.example.com/ical/FAKEtoken0001/basic.ics";
const SENT_BY_BROWSER = "https://attacker.example.com/feed.ics";

function ics(events: string[], name = "Work"): string {
  return ["BEGIN:VCALENDAR", "VERSION:2.0", `X-WR-CALNAME:${name}`, ...events, "END:VCALENDAR"].join("\r\n");
}

function event(uid: string, start: string, end: string, summary: string, extra: string[] = []): string {
  return ["BEGIN:VEVENT", `UID:${uid}`, `DTSTART:${start}`, `DTEND:${end}`, `SUMMARY:${summary}`, ...extra, "END:VEVENT"].join("\r\n");
}

type Groups = { groups: { name: string; events: { title: string; start: string }[]; error: boolean }[] };

let ip = 0;
async function post(signedIn: string | null, body: unknown) {
  vi.mocked(auth).mockResolvedValue({ userId: signedIn } as never);
  const { POST } = await import("~/app/api/calendar/feeds/route");
  ip += 1;
  return POST(jsonRequest("/api/calendar/feeds", "POST", body, { "x-forwarded-for": `198.51.100.${ip}` }));
}

const range = { rangeStart: "2026-11-28T05:00:00.000Z", rangeEnd: "2026-11-29T04:59:59.999Z" };

beforeEach(async () => {
  resetFakeDb();
  await seedSettings(OWNER, { icalUrlsEnc: encrypt(JSON.stringify([FEED])) });
  await seedSettings(OTHER);
  vi.mocked(safeFetch).mockReset();
  vi.mocked(safeFetch).mockImplementation(
    async () => new Response(ics([event("a", "20261128T150000Z", "20261128T160000Z", "Team standup")]), { status: 200 }),
  );
});

describe("POST /api/calendar/feeds: whose feeds", () => {
  it("reads the person's saved feeds, and never one sent by the browser", async () => {
    const res = await post(OWNER, { urls: [SENT_BY_BROWSER], timezone: "America/Toronto", ...range });
    expect(res.status).toBe(200);
    expect(vi.mocked(safeFetch).mock.calls.map((c) => c[0])).toEqual([FEED]);
    const body = await json<Groups>(res);
    expect(body.groups).toHaveLength(1);
    expect(body.groups[0]!.events.map((e) => e.title)).toEqual(["Team standup"]);
  });

  it("answers no groups, without fetching anything, for someone with no feeds", async () => {
    const res = await post(OTHER, { timezone: "UTC" });
    expect(res.status).toBe(200);
    expect(await json<Groups>(res)).toEqual({ groups: [] });
    expect(safeFetch).not.toHaveBeenCalled();
  });

  it("answers 401 to someone signed out", async () => {
    expect((await post(null, { timezone: "UTC" })).status).toBe(401);
  });
});

describe("POST /api/calendar/feeds: limits", () => {
  const serve = (body: string, headers: Record<string, string> = {}) =>
    vi.mocked(safeFetch).mockImplementation(async () => new Response(body, { status: 200, headers }));

  it("refuses a window longer than 62 days, or one that ends before it starts", async () => {
    const long = await post(OWNER, { timezone: "UTC", rangeStart: "2026-01-01T00:00:00.000Z", rangeEnd: "2026-03-05T00:00:00.000Z" });
    expect(long.status).toBe(400);
    const backwards = await post(OWNER, { timezone: "UTC", rangeStart: "2026-02-01T00:00:00.000Z", rangeEnd: "2026-01-01T00:00:00.000Z" });
    expect(backwards.status).toBe(400);
    expect(safeFetch).not.toHaveBeenCalled();
    // A month view, padded to whole weeks, still fits.
    const month = await post(OWNER, { timezone: "UTC", rangeStart: "2026-11-01T04:00:00.000Z", rangeEnd: "2026-12-13T04:59:59.999Z" });
    expect(month.status).toBe(200);
  });

  it("gives up on a feed over 5 MB, whatever it claims", async () => {
    serve("x", { "content-length": String(6_000_000) });
    let body = await json<Groups>(await post(OWNER, { timezone: "UTC", ...range }));
    expect(body.groups[0]).toMatchObject({ error: true, events: [] });

    const padding = `X-PADDING:${"x".repeat(70)}\r\n`.repeat(Math.ceil(5_300_000 / 82));
    serve(ics([event("a", "20261128T150000Z", "20261128T160000Z", "Team standup"), padding]));
    body = await json<Groups>(await post(OWNER, { timezone: "UTC", ...range }));
    expect(body.groups[0]).toMatchObject({ error: true, events: [] });
  });

  it("caps how far one recurring event expands, and keeps the rest of the feed", async () => {
    serve(
      ics([
        event("one", "20261128T150000Z", "20261128T160000Z", "Team standup"),
        event("hourly", "20261101T000000Z", "20261101T000500Z", "Hourly ping", ["RRULE:FREQ=HOURLY"]),
        event("minutely", "20261101T000000Z", "20261101T000100Z", "Every minute", ["RRULE:FREQ=MINUTELY"]),
      ]),
    );
    const res = await post(OWNER, { timezone: "UTC", rangeStart: "2026-11-01T00:00:00.000Z", rangeEnd: "2026-12-01T00:00:00.000Z" });
    const group = (await json<Groups>(res)).groups[0]!;
    expect(group.error).toBe(false);
    expect(group.events.some((e) => e.title === "Team standup")).toBe(true);
    expect(group.events.filter((e) => e.title === "Hourly ping")).toHaveLength(500);
    expect(group.events.filter((e) => e.title === "Every minute").length).toBeLessThanOrEqual(500);
    expect(group.events.length).toBeLessThanOrEqual(2000);
  });
});

describe("GET /api/calendar", () => {
  // It took a secret feed address in the query string, where logs and caches
  // keep it, and answered with a publicly cacheable response. Nothing used it.
  it("no longer exists", () => {
    expect(existsSync(fileURLToPath(new URL("../route.ts", import.meta.url)))).toBe(false);
  });
});
