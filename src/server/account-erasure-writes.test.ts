import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { auth, clerkClient } from "@clerk/nextjs/server";
import { AccountErased, eraseAccount, isErased, tombstoneId } from "~/server/account-erasure";
import { hashCaptureToken } from "~/server/capture-token";
import { collections, type CollectionName } from "~/server/db/schema";
import type * as McpSettingsModule from "~/server/mcp-settings";
import { DEFAULT_NOTIFICATION_PREFERENCES } from "~/lib/notifications/types";
import { saveRoutine } from "~/server/assistant-routine";
import { createGoal } from "~/server/goal-service";
import { bellSessionFor } from "~/server/notification-bell";
import { runDigests } from "~/server/notification-digest";
import { applyAction, applyBulk, saveChannelsCopy, savePreferences } from "~/server/notification-service";
import { createTask } from "~/server/task-service";
import {
  accountDeletionsCollection,
  collectionsByName,
  notificationStatesCollection,
  resetFakeDb,
  tasksCollection,
  userSettingsCollection,
} from "~/test/fake-db";
import { fakeSocle, type FakeSocle } from "~/test/fake-socle";
import { OTHER, OWNER, fakeClerk, jsonRequest, seedSettings } from "~/test/helpers";
import { appSources, countCreatingWrites, unguardedWrites } from "~/test/source-scan";

// Nothing comes back once an account is erased (legal's rule, edwinder237/socle,
// docs/privacy/eisenq-account-deletion.md, point 5.3): every path that can
// create a document for a person refuses a tombstoned ID, and each cron run
// erases anything that came back anyway.

const testEnv = vi.hoisted(() => ({
  SOCLE_API_URL: "https://socle.test" as string | undefined,
  SOCLE_API_KEY: "k" as string | undefined,
  // Keys the tombstones.
  SETTINGS_ENCRYPTION_KEY: "0".repeat(64),
}));

vi.mock("~/server/db", () => import("~/test/fake-db"));
vi.mock("@clerk/nextjs/server", () => ({ auth: vi.fn(), clerkClient: vi.fn() }));
vi.mock("~/env", () => ({ env: testEnv }));
// The AI connectors are switched on for everyone here, so only the tombstone
// can refuse a write.
vi.mock("~/server/mcp-settings", async (importOriginal) => {
  const actual = await importOriginal<typeof McpSettingsModule>();
  return {
    ...actual,
    loadMcpSettings: vi.fn(async () => ({
      mcp: actual.normalizeMcpSettings({ enabled: true }),
      autoArchiveCompleted: false,
    })),
  };
});

const NOW = new Date("2026-11-27T12:05:00Z");
const NAMES = Object.keys(collections) as CollectionName[];
const SRC = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const TOKEN = "eqc_" + "t".repeat(43);
// Writes not checked for the tombstone, on purpose: the tombstone itself, the
// pending-Socle list, which exists for deleted accounts, and the backstop's
// erasure times, which hold no ID.
const EXEMPT = new Set(["accountDeletionsCollection", "notificationDeletionsCollection", "backstopErasuresCollection"]);

async function holding(userId: string): Promise<number> {
  let n = 0;
  for (const name of NAMES)
    n += await (collectionsByName[name] as { countDocuments(f: object): Promise<number> }).countDocuments({ userId });
  return n;
}

async function seedPerson(userId: string, extra: Record<string, unknown> = {}) {
  await seedSettings(userId, { notificationChannels: { email: true, bell: true, checkedAt: NOW }, ...extra });
  await tasksCollection.insertOne({
    title: "Overdue thing",
    quadrant: "urgent-important",
    priority: "high",
    status: "pending",
    userId,
    dueDate: new Date("2026-11-25T14:00:00Z"),
    createdAt: new Date("2026-11-01T12:00:00Z"),
    updatedAt: new Date("2026-11-01T12:00:00Z"),
  });
  await notificationStatesCollection.insertOne({ userId, id: "task_overdue:abc", readAt: NOW, updatedAt: NOW });
}

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? walk(path) : [path];
  });
}

let socle: FakeSocle;
let logs: string[];

beforeEach(async () => {
  resetFakeDb();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  vi.mocked(clerkClient).mockResolvedValue(fakeClerk() as never);
  socle = fakeSocle();
  vi.stubGlobal("fetch", socle.fetchImpl);
  await seedPerson(OWNER);
  await seedPerson(OTHER, {
    captureTokens: [{ hash: hashCaptureToken(TOKEN), label: "Chrome on macOS", createdAt: NOW }],
  });
  await eraseAccount(OTHER, socle.socle, NOW);
  // The deleted account's Clerk session is still alive.
  vi.mocked(auth).mockResolvedValue({ userId: OTHER } as never);
  logs = [];
  for (const level of ["info", "warn", "error", "log"] as const) {
    vi.spyOn(console, level).mockImplementation(
      (...args: unknown[]) => void logs.push(args.map(String).join(" ")),
    );
  }
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("after an account is erased, nothing comes back", () => {
  it("every Clerk-session route answers 401 to its session, and creates nothing", async () => {
    const routes = walk(join(SRC, "app", "api")).filter((f) => f.endsWith("/route.ts"));
    // Routes that take no Clerk session check their own credential instead.
    const ownCredential = ["capture", "contact", "cron/notifications-digest", "csp-report", "mcp", "webhooks/clerk"];
    const sessionRoutes = routes.filter((f) => !ownCredential.includes(relative(join(SRC, "app", "api"), dirname(f))));
    for (const file of sessionRoutes) {
      const text = readFileSync(file, "utf8");
      // No route reads Clerk's session directly: every one goes through the tombstone.
      expect(text, relative(SRC, file)).not.toMatch(/\bauth\(\)/);
      expect(text, relative(SRC, file)).toContain("sessionUserId()");
    }
    expect(sessionRoutes.length).toBeGreaterThan(25);

    // Reads no session and nothing of anyone's: a place-name look-up.
    const sessionless = ["GET /api/weather"];
    let calls = 0;
    for (const file of sessionRoutes) {
      type Handler = (req: Request, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>;
      const mod = (await import(file)) as Partial<Record<string, Handler>>;
      const path = "/" + relative(SRC, dirname(file)).replace(/^app\//, "").replace(/\[[^\]]+\]/g, "x");
      for (const method of ["GET", "POST", "PUT", "PATCH", "DELETE"] as const) {
        const handler = mod[method];
        if (typeof handler !== "function" || sessionless.includes(`${method} ${path}`)) continue;
        const body = method === "GET" || method === "DELETE" ? undefined : { title: "Should not exist", blockCompletion: true };
        const res = await handler(jsonRequest(path, method, body), {
          params: Promise.resolve({ id: "x", taskId: "x", checklistId: "x" }),
        });
        expect(res.status, `${method} ${path}`).toBe(401);
        calls++;
      }
    }
    expect(calls).toBeGreaterThan(50);
    expect(await holding(OTHER)).toBe(0);

    // A live account's session still gets through.
    vi.mocked(auth).mockResolvedValue({ userId: OWNER } as never);
    const { GET } = await import("~/app/api/settings/route");
    expect((await GET()).status).toBe(200);
  });

  it("a request already under way when the account went creates nothing: each insert and upsert refuses the ID", async () => {
    const refused = [
      createTask(OTHER, { title: "Should not exist", quadrant: "urgent-important" }),
      createGoal(OTHER, { title: "Should not exist", periodType: "week", periodKey: "2026-11-22" }),
      savePreferences(OTHER, DEFAULT_NOTIFICATION_PREFERENCES, NOW),
      applyAction(OTHER, "task_overdue:abc", { action: "read" }, NOW),
      saveRoutine(OTHER, "https://api.anthropic.com/v1/claude_code/routines/trig_x/fire", "token"),
      bellSessionFor(OTHER, socle.socle, NOW),
    ];
    for (const attempt of refused) await expect(attempt).rejects.toBeInstanceOf(AccountErased);
    // The digest's copy of Socle's switches answers false instead of throwing.
    expect(await saveChannelsCopy(OTHER, { email: true, bell: true }, NOW)).toBe(false);
    await applyBulk(OTHER, "read_all", NOW);
    expect(await holding(OTHER)).toBe(0);
    expect(socle.calls.filter((c) => c.path !== "/recipients/delete")).toEqual([]);
  });

  it("an AI connector's write after the deletion is refused, and creates nothing", async () => {
    const { handleVerifiedMcpRequest } = await import("~/server/mcp-handler");
    const res = await handleVerifiedMcpRequest(
      new Request("https://www.eisenq.app/api/mcp", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          "mcp-protocol-version": "2025-06-18",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "add_task", arguments: { title: "Should not exist", quadrant: "Do First" } },
        }),
      }),
      { token: "test", clientId: "https://claude.ai/oauth/mcp-oauth-client-metadata", scopes: [], extra: {} },
      OTHER,
    );
    expect(res.status).toBe(401);
    await res.text();
    expect(await holding(OTHER)).toBe(0);
  });

  it("the capture extension's token stops working, and the capture creates nothing", async () => {
    const { POST } = await import("~/app/api/capture/route");
    const res = await POST(
      jsonRequest(
        "/api/capture",
        "POST",
        { title: "Should not exist", quadrant: "urgent-important" },
        { "x-capture-token": TOKEN, "x-forwarded-for": "203.0.113.9" },
      ),
    );
    expect(res.status).toBe(401);
    expect(await holding(OTHER)).toBe(0);
  });

  it("each cron run erases anything that came back under a tombstoned ID, and logs only a count", async () => {
    // Writes that were under way when the account went.
    await tasksCollection.insertOne({ title: "Came back", userId: OTHER, createdAt: NOW, updatedAt: NOW });
    await userSettingsCollection.insertOne({ userId: OTHER, notificationChannels: { email: false, bell: true, checkedAt: NOW }, createdAt: NOW, updatedAt: NOW });
    await notificationStatesCollection.insertOne({ userId: OTHER, id: "task_overdue:def", readAt: NOW, updatedAt: NOW });
    const ownerBefore = await holding(OWNER);

    const summary = await runDigests({ socle: socle.socle, now: NOW, sleep: async () => undefined });
    expect(summary.erasure).toEqual({ swept: 3, expired: 0 });
    expect(await holding(OTHER)).toBe(0);
    // The owner's own: as before, plus the backstop's note that Clerk found them.
    expect(await holding(OWNER)).toBe(ownerBefore + 1);
    expect(socle.events().map((e) => e.recipient.id)).toEqual([OWNER]);
    const all = logs.join("\n");
    expect(all).toContain('"event":"account_erasure_swept","count":3');
    for (const leak of [OTHER, tombstoneId(OTHER), "Came back"]) expect(all).not.toContain(leak);

    // Nothing left: the next run says nothing about it.
    logs.length = 0;
    expect((await runDigests({ socle: socle.socle, now: NOW, sleep: async () => undefined })).erasure).toBeUndefined();
    expect(logs.join("\n")).not.toContain("account_erasure_swept");
  });

  it("keeps a tombstone 30 days, then the cron deletes it", async () => {
    // Deleted on 2026-11-27: still there 30 days on.
    await runDigests({ socle: null, now: new Date("2026-12-27T23:59:00Z") });
    expect(await isErased(OTHER)).toBe(true);
    const summary = await runDigests({ socle: null, now: new Date("2026-12-28T00:01:00Z") });
    expect(summary).toEqual({ status: "off", reason: "socle-not-configured", erasure: { swept: 0, expired: 1 } });
    expect(await isErased(OTHER)).toBe(false);
    expect(await accountDeletionsCollection.countDocuments({})).toBe(0);
    expect(logs.join("\n")).toContain('"event":"account_tombstones_expired","count":1');
  });

  it("every insert, and every write that can upsert, is guarded: a new one without the tombstone check fails here", () => {
    const unguarded = unguardedWrites(appSources(), EXEMPT);
    expect(unguarded).toEqual([]);
    expect(countCreatingWrites(appSources())).toBeGreaterThan(20);
  });

  it("checks each write, not each file: an unguarded one fails even next to a guarded one", () => {
    const fixture = [
      'import { refuseErased } from "~/server/account-erasure";',
      "export async function guarded(userId: string) {",
      "  await refuseErased(userId);",
      "  await tasksCollection.insertOne({ userId });",
      "}",
      "export async function unguarded(userId: string) {",
      "  await goalsCollection.insertOne({ userId });",
      "}",
      "export async function guardTooLate(userId: string) {",
      "  await userSettingsCollection.updateOne({ userId }, { $set: {} }, { upsert: true });",
      "  await refuseErased(userId);",
      "}",
      "export async function guardOutsideTheClosure(userId: string) {",
      "  await refuseErased(userId);",
      "  const later = () => notificationStatesCollection.bulkWrite([{ updateOne: { filter: { userId }, update: {}, upsert: true } }]);",
      "  await later();",
      "}",
      "export async function createsNothing(userId: string, upsert: boolean) {",
      "  await tasksCollection.updateOne({ userId }, { $set: {} });",
      "  await tasksCollection.updateOne({ userId }, { $set: {} }, { upsert: false });",
      "  await notificationDeletionsCollection.updateOne({ userId }, { $set: {} }, { upsert: true });",
      "  if (await isErased(userId)) return;",
      "  await goalsCollection.updateOne({ userId }, { $set: {} }, { upsert });",
      "}",
    ].join("\n");
    expect(unguardedWrites([{ file: "server/fixture.ts", text: fixture }], EXEMPT)).toEqual([
      "server/fixture.ts:7 goalsCollection.insertOne",
      "server/fixture.ts:10 userSettingsCollection.updateOne",
      "server/fixture.ts:15 notificationStatesCollection.bulkWrite",
    ]);
  });
});
