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

describe("GET /api/calendar", () => {
  // It took a secret feed address in the query string, where logs and caches
  // keep it, and answered with a publicly cacheable response. Nothing used it.
  it("no longer exists", () => {
    expect(existsSync(fileURLToPath(new URL("../route.ts", import.meta.url)))).toBe(false);
  });
});
