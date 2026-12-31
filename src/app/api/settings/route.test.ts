import { beforeEach, describe, expect, it, vi } from "vitest";
import { auth } from "@clerk/nextjs/server";
import { decrypt, encrypt } from "~/server/crypto";
import { resetFakeDb, userSettingsCollection } from "~/test/fake-db";
import { OWNER, json, jsonRequest, seedSettings } from "~/test/helpers";

// GET /api/settings sends the browser whether each key and calendar feed is
// saved, and its last four characters: never the key or the feed's address.
// PUT still replaces or clears each one.

vi.mock("~/server/db", () => import("~/test/fake-db"));
vi.mock("@clerk/nextjs/server", () => ({ auth: vi.fn(), clerkClient: vi.fn() }));

// Made-up values in each service's format.
const GEMINI = "AIzaFAKEgeminiKEY000000000000000000wxyz";
const CLAUDE = "sk-ant-api03-FAKEclaudeKEY0000000000000abcd";
const CASHFOLD = "cf_live_FAKEcashfoldKEY0000000000efgh";
const MYNDLIST = "mynd_FAKEmyndlistKEY000000000000ijkl";
const FEED_A = "https://calendar.example.com/ical/someone%40example.com/private-0000aaaa1111/basic.ics";
const FEED_B = "https://p01-caldav.example.net/published/2/FAKEfeedTOKENbbbb2222";
const FEED_C = "https://outlook.example.org/owa/calendar/x@example.org/FAKEcccc3333/calendar.ics";
const FEED_D = "https://calendar.example.com/new/FAKEdddd4444.ics";

type Status = { configured: boolean; last4: string };
type Answer = Record<string, unknown> & {
  geminiApiKey: Status;
  anthropicApiKey: Status;
  financeApiKey: Status;
  myndlistApiKey: Status;
  icalFeeds: Status[];
};

async function get() {
  const { GET } = await import("~/app/api/settings/route");
  return GET();
}

async function put(body: unknown) {
  const { PUT } = await import("~/app/api/settings/route");
  return PUT(jsonRequest("/api/settings", "PUT", body));
}

async function saved() {
  return (await userSettingsCollection.findOne({ userId: OWNER }))!;
}

beforeEach(async () => {
  resetFakeDb();
  vi.mocked(auth).mockResolvedValue({ userId: OWNER } as never);
  await seedSettings(OWNER, {
    geminiApiKeyEnc: encrypt(GEMINI),
    anthropicApiKeyEnc: encrypt(CLAUDE),
    financeApiKeyEnc: encrypt(CASHFOLD),
    financeApiUrlEnc: encrypt("https://api.cashfold.example/v1/day/{date}"),
    myndlistApiKeyEnc: encrypt(MYNDLIST),
    myndlistApiUrlEnc: encrypt("https://myndlist.example.com"),
    icalUrlsEnc: encrypt(JSON.stringify([FEED_A, FEED_B, FEED_C])),
  });
});

describe("GET /api/settings", () => {
  it("never sends a key or a calendar feed's address to the browser", async () => {
    const res = await get();
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const text = await res.text();
    for (const secret of [GEMINI, CLAUDE, CASHFOLD, MYNDLIST, FEED_A, FEED_B, FEED_C]) {
      expect(text).not.toContain(secret);
    }
    expect(text).not.toContain("private-0000aaaa1111");
  });

  it("says which keys and feeds are saved, with their last four characters", async () => {
    const body = await json<Answer>(await get());
    expect(body.geminiApiKey).toEqual({ configured: true, last4: "wxyz" });
    expect(body.anthropicApiKey).toEqual({ configured: true, last4: "abcd" });
    expect(body.financeApiKey).toEqual({ configured: true, last4: "efgh" });
    expect(body.myndlistApiKey).toEqual({ configured: true, last4: "ijkl" });
    // Before the fixed file name, so each feed reads differently.
    expect(body.icalFeeds).toEqual([
      { configured: true, last4: "1111" },
      { configured: true, last4: "2222" },
      { configured: true, last4: "3333" },
    ]);
    // The address to paste into an AI app, from MCP_ORIGIN (unset here).
    expect(body.mcpConnectorUrl).toBe("https://www.eisenq.app/api/mcp");
    // Addresses that aren't keys are still shown, so they can be edited.
    expect(body.financeApiUrl).toBe("https://api.cashfold.example/v1/day/{date}");
    expect(body.myndlistApiUrl).toBe("https://myndlist.example.com");
  });

  it("says nothing is saved for someone with no settings", async () => {
    resetFakeDb();
    const body = await json<Answer>(await get());
    expect(body.geminiApiKey).toEqual({ configured: false, last4: "" });
    expect(body.icalFeeds).toEqual([]);
  });
});

describe("PUT /api/settings", () => {
  it("replaces a key, clears another, and leaves the rest alone", async () => {
    expect((await put({ geminiApiKey: "AIzaREPLACEDkey00000000000000000000zzzz", anthropicApiKey: "" })).status).toBe(200);
    const doc = await saved();
    expect(decrypt(doc.geminiApiKeyEnc!)).toBe("AIzaREPLACEDkey00000000000000000000zzzz");
    expect(doc.anthropicApiKeyEnc).toBeUndefined();
    expect(decrypt(doc.financeApiKeyEnc!)).toBe(CASHFOLD);
    expect(decrypt(doc.myndlistApiKeyEnc!)).toBe(MYNDLIST);
  });

  it("keeps the feeds the browser still lists, by position, and adds new ones", async () => {
    expect((await put({ icalFeeds: { keep: [0, 2], add: [FEED_D] } })).status).toBe(200);
    expect(JSON.parse(decrypt((await saved()).icalUrlsEnc!))).toEqual([FEED_A, FEED_C, FEED_D]);
  });

  it("removes every feed when none is kept or added", async () => {
    await put({ icalFeeds: { keep: [], add: [] } });
    expect((await saved()).icalUrlsEnc).toBeUndefined();
  });

  it("ignores a position that no longer exists, and never keeps more than ten feeds", async () => {
    await put({ icalFeeds: { keep: [1, 7], add: [] } });
    expect(JSON.parse(decrypt((await saved()).icalUrlsEnc!))).toEqual([FEED_B]);

    const many = Array.from({ length: 10 }, (_, i) => `https://calendar.example.com/feed/${i}/FAKEtoken${i}.ics`);
    expect((await put({ icalFeeds: { keep: [0], add: many } })).status).toBe(400);
  });

  it("no longer takes a full list of feed addresses from the browser", async () => {
    await put({ icalUrls: [FEED_D] });
    expect(JSON.parse(decrypt((await saved()).icalUrlsEnc!))).toEqual([FEED_A, FEED_B, FEED_C]);
  });
});

describe("the line to keep in mind on the goals page", () => {
  it("is saved trimmed, sent back, cleared when emptied, and kept short", async () => {
    expect((await put({ yearFocus: "  Made-up line  " })).status).toBe(200);
    expect((await json<Answer>(await get())).yearFocus).toBe("Made-up line");
    await put({ autoArchiveCompleted: true });
    expect((await saved()).yearFocus).toBe("Made-up line");
    await put({ yearFocus: " " });
    expect((await saved()).yearFocus).toBeUndefined();
    expect((await json<Answer>(await get())).yearFocus).toBe("");
    expect((await put({ yearFocus: "x".repeat(121) })).status).toBe(400);
  });
});
