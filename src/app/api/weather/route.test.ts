import { beforeEach, describe, expect, it, vi } from "vitest";
import { auth } from "@clerk/nextjs/server";
import { encrypt } from "~/server/crypto";
import { resetFakeDb } from "~/test/fake-db";
import { OTHER, OWNER, json, jsonRequest, seedSettings } from "~/test/helpers";

// POST /api/weather: the what-to-wear line. It uses the signed-in person's own
// Gemini key, read on the server, and sends it to Google in a header.

vi.mock("~/server/db", () => import("~/test/fake-db"));
vi.mock("@clerk/nextjs/server", () => ({ auth: vi.fn(), clerkClient: vi.fn() }));

const KEY = "AIzaFAKEgeminiKEY000000000000000000wxyz";

const weather = {
  temp: 4,
  feelsLike: 1,
  condition: "Light rain",
  hourlyForecast: [{ time: "3PM", temp: 3, condition: "Rain" }],
  activity: "",
};

let calls: { url: string; init?: RequestInit }[];

async function post(signedIn: string | null, body: unknown = weather, ip = "198.51.100.1") {
  vi.mocked(auth).mockResolvedValue({ userId: signedIn } as never);
  const { POST } = await import("~/app/api/weather/route");
  return POST(jsonRequest("/api/weather", "POST", body, { "x-forwarded-for": ip }));
}

beforeEach(async () => {
  resetFakeDb();
  await seedSettings(OWNER, { geminiApiKeyEnc: encrypt(KEY) });
  await seedSettings(OTHER);
  calls = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url: String(url), init });
      return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: "A raincoat." }] } }] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }),
  );
});

describe("POST /api/weather", () => {
  it("uses the saved key, in Google's header and never in the address", async () => {
    const res = await post(OWNER);
    expect(res.status).toBe(200);
    expect(await json(res)).toEqual({ suggestion: "A raincoat." });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).not.toContain(KEY);
    expect(calls[0]!.url).not.toContain("key=");
    expect(new Headers(calls[0]!.init?.headers).get("x-goog-api-key")).toBe(KEY);
  });

  it("ignores a key sent by the browser", async () => {
    await post(OWNER, { ...weather, apiKey: "AIzaSENTbyTHEbrowser0000000000000000" }, "198.51.100.2");
    expect(new Headers(calls[0]!.init?.headers).get("x-goog-api-key")).toBe(KEY);
  });

  it("asks for a key in Settings when none is saved, without calling Google", async () => {
    const res = await post(OTHER, weather, "198.51.100.3");
    expect(res.status).toBe(400);
    expect(calls).toHaveLength(0);
  });

  it("answers 401 to someone signed out", async () => {
    const res = await post(null, weather, "198.51.100.4");
    expect(res.status).toBe(401);
    expect(calls).toHaveLength(0);
  });
});
