import { createHmac, randomBytes } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { clerkClient } from "@clerk/nextjs/server";
import { ON_ERASE, eraseAccount, eraseDocuments, isErased, tombstoneId } from "~/server/account-erasure";
import { collections, type CollectionName } from "~/server/db/schema";
import { runDigests } from "~/server/notification-digest";
import {
  accountDeletionsCollection,
  collectionsByName,
  notificationDeletionsCollection,
  resetFakeDb,
  tasksCollection,
} from "~/test/fake-db";
import { fakeSocle, type FakeSocle } from "~/test/fake-socle";
import { OTHER, OWNER, fakeClerk, json } from "~/test/helpers";
import { appSources, openedCollections } from "~/test/source-scan";

// Deleting an EisenQ account erases all of its EisenQ data (legal's rule,
// edwinder237/socle, docs/privacy/eisenq-account-deletion.md). Clerk's signed
// "user.deleted" event writes the tombstone, deletes every collection's
// documents for the ID and calls Socle's recipients/delete; until Socle
// confirms, the daily job retries it.

const SECRET = `whsec_${randomBytes(32).toString("base64")}`;
const testEnv = vi.hoisted(() => ({
  SOCLE_API_URL: "https://socle.test" as string | undefined,
  SOCLE_API_KEY: "k" as string | undefined,
  CLERK_WEBHOOK_SIGNING_SECRET: undefined as string | undefined,
  // Keys the tombstones.
  SETTINGS_ENCRYPTION_KEY: "0".repeat(64),
  // The backstop's erasing is off: Clerk's event erases at once all the same.
  ACCOUNT_BACKSTOP_ERASE: undefined as string | undefined,
}));

vi.mock("~/server/db", () => import("~/test/fake-db"));
vi.mock("@clerk/nextjs/server", () => ({ auth: vi.fn(), clerkClient: vi.fn() }));
vi.mock("~/env", () => ({ env: testEnv }));

const NOW = new Date("2026-11-27T12:05:00Z");
const NAMES = Object.keys(collections) as CollectionName[];

/** A request signed as Clerk's webhooks are (Standard Webhooks, via Svix). */
function signed(payload: unknown, secret = SECRET) {
  const body = JSON.stringify(payload);
  const id = `msg_${randomBytes(8).toString("hex")}`;
  const timestamp = String(Math.floor(Date.now() / 1000));
  const key = Buffer.from(secret.replace(/^whsec_/, ""), "base64");
  const signature = createHmac("sha256", key)
    .update(`${id}.${timestamp}.${body}`)
    .digest("base64");
  return new NextRequest("https://www.eisenq.app/api/webhooks/clerk", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "svix-id": id,
      "svix-timestamp": timestamp,
      "svix-signature": `v1,${signature}`,
    },
    body,
  });
}

const deleted = (id: string) => ({
  type: "user.deleted",
  object: "event",
  data: { id, object: "user", deleted: true },
});

async function post(req: NextRequest) {
  const { POST } = await import("~/app/api/webhooks/clerk/route");
  return POST(req);
}

// A made-up document for each collection, holding the person's ID. A
// collection added to `collections` without a sample here still gets one: the
// test then checks that it's erased too.
const SAMPLES: Partial<Record<CollectionName, Record<string, unknown>>> = {
  tasks: {
    title: "Overdue thing",
    quadrant: "urgent-important",
    priority: "high",
    status: "pending",
    dueDate: new Date("2026-11-25T14:00:00Z"),
    source: { kind: "gmail", url: "https://mail.google.com/x", from: "someone@example.com", capturedAt: NOW },
    createdAt: new Date("2026-11-01T12:00:00Z"),
    updatedAt: new Date("2026-11-01T12:00:00Z"),
  },
  goals: { title: "Run a 10k", periodType: "month", periodKey: "2026-11", status: "active", createdAt: NOW, updatedAt: NOW },
  checklistItems: { title: "Water plants", frequency: "daily", completedDates: [], sortOrder: 0, createdAt: NOW, updatedAt: NOW },
  maintenanceItems: { title: "Furnace filter", intervalDays: 90, nextDueDate: "2026-12-01", createdAt: NOW, updatedAt: NOW },
  userSettings: {
    geminiApiKeyEnc: "enc:gemini",
    icalUrlsEnc: "enc:ical",
    assistantRoutineTokenEnc: "enc:token",
    captureTokens: [{ hash: "a".repeat(64), label: "Chrome on macOS", createdAt: NOW }],
    mcp: {
      enabled: true,
      clients: [{ clientId: "c", name: "Claude", firstSeenAt: NOW, lastUsedAt: NOW, blocked: false }],
      activity: [{ at: NOW, clientId: "c", clientName: "Claude", tool: "add_task", summary: "Added “Call the accountant”" }],
      preferences: { timeZone: "America/Toronto" },
    },
    notifications: { digest: { sendAt: "07:00" } },
    notificationChannels: { email: true, bell: true, checkedAt: NOW },
    notificationDigest: { day: "2026-11-26", key: "k", status: "sent" },
    notificationTests: { day: "2026-11-27", count: 1 },
    createdAt: NOW,
    updatedAt: NOW,
  },
  notificationStates: { id: "task_overdue:abc", readAt: NOW, updatedAt: NOW },
  // Left over from an earlier attempt whose Socle call failed.
  notificationDeletions: { since: NOW, attempts: 1 },
};

/** The person in every collection but those that never hold an ID. Their task names someone else. */
async function seedEverywhere(userId: string, note: string) {
  for (const name of NAMES) {
    if (ON_ERASE[name] === "the tombstone" || ON_ERASE[name] === "holds no user ID") continue;
    const collection = collectionsByName[name] as { insertOne(d: Record<string, unknown>): Promise<unknown> } | undefined;
    if (!collection) throw new Error(`~/test/fake-db has no collection for "${name}": add it to collectionsByName there`);
    await collection.insertOne({
      ...(SAMPLES[name] ?? { createdAt: NOW }),
      ...(name === "tasks" ? { description: note } : {}),
      userId,
    });
  }
}

/** Each collection's documents holding the ID. */
async function holding(userId: string): Promise<Record<string, number>> {
  const counts: Record<string, number> = {};
  for (const name of NAMES) {
    const collection = collectionsByName[name] as { countDocuments(f: Record<string, unknown>): Promise<number> };
    counts[name] = await collection.countDocuments({ userId });
  }
  return counts;
}

const none = Object.fromEntries(NAMES.map((n) => [n, 0]));

/** Everything stored, as text, to look for the ID anywhere at all. */
const everything = () =>
  JSON.stringify(Object.fromEntries(NAMES.map((n) => [n, (collectionsByName[n] as { docs: unknown[] }).docs])));

let socle: FakeSocle;
let logs: string[];

beforeEach(async () => {
  resetFakeDb();
  testEnv.CLERK_WEBHOOK_SIGNING_SECRET = SECRET;
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  vi.mocked(clerkClient).mockResolvedValue(fakeClerk() as never);
  socle = fakeSocle();
  vi.stubGlobal("fetch", socle.fetchImpl);
  await seedEverywhere(OWNER, "Ask Sam about the lease");
  await seedEverywhere(OTHER, "Ask Noor about the lease");
  // OWNER has nothing pending at Socle.
  await notificationDeletionsCollection.deleteMany({ userId: OWNER });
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

describe("POST /api/webhooks/clerk, user.deleted: all of the account's EisenQ data is erased", () => {
  it("leaves no document with the ID in any collection, calls Socle's delete, and leaves the other person untouched", async () => {
    const before = await holding(OWNER);
    const ownersDocs = JSON.stringify(
      NAMES.map((n) => (collectionsByName[n] as { docs: { userId?: string }[] }).docs.filter((d) => d.userId === OWNER)),
    );

    const res = await post(signed(deleted(OTHER)));
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");

    // Nothing of theirs, anywhere: tasks with their text and the sender of a
    // captured email, goals, routines, maintenance, the whole settings
    // document (keys, iCal, capture tokens, AI connector apps and activity,
    // notifications), the bell's state, and the pending-Socle entry once
    // Socle confirmed.
    expect(await holding(OTHER)).toEqual(none);
    expect(everything()).not.toContain(OTHER);
    expect(everything()).not.toContain("Ask Noor");

    expect(socle.to("/recipients/delete")).toHaveLength(1);
    expect(socle.to("/recipients/delete")[0]).toMatchObject({
      url: "https://socle.test/v1/notifications/recipients/delete",
      method: "POST",
      body: { recipientId: OTHER },
    });
    expect(socle.calls).toHaveLength(1);

    // Nobody else's.
    expect(await holding(OWNER)).toEqual(before);
    expect(
      JSON.stringify(
        NAMES.map((n) => (collectionsByName[n] as { docs: { userId?: string }[] }).docs.filter((d) => d.userId === OWNER)),
      ),
    ).toBe(ownersDocs);
    expect(await isErased(OWNER)).toBe(false);

    // No log line holds the ID, or anything else about them.
    for (const leak of [OTHER, tombstoneId(OTHER), "other@example.com", "Overdue thing"])
      expect(logs.join("\n")).not.toContain(leak);
    expect(logs.join("\n")).toContain('"event":"account_erased","outcome":"erased"');
  });

  it("keeps a tombstone in its own collection: a keyed hash of the ID and the date, nothing else", async () => {
    await post(signed(deleted(OTHER)));
    const tombstones = await accountDeletionsCollection.find({}).toArray();
    expect(tombstones).toEqual([{ _id: tombstoneId(OTHER), deletedOn: "2026-11-27" }]);
    expect(tombstoneId(OTHER)).toMatch(/^[0-9a-f]{64}$/);
    // Keyed: not a plain hash of the ID.
    const { createHash } = await import("node:crypto");
    expect(tombstoneId(OTHER)).not.toBe(createHash("sha256").update(OTHER).digest("hex"));
    expect(tombstoneId(OTHER)).not.toBe(tombstoneId(OWNER));
    expect(await isErased(OTHER)).toBe(true);
  });

  it("covers every collection in the schema: one added without joining the erasure fails here", () => {
    // ON_ERASE says what happens to each, and the seeding above put the
    // person in every one that may hold an ID.
    expect(Object.keys(ON_ERASE).sort()).toEqual([...NAMES].sort());
    expect(Object.keys(collectionsByName).sort()).toEqual([...NAMES].sort());
    // Only the tombstone and the backstop's erasure times keep anything after
    // Socle confirms, and neither holds an ID.
    expect(NAMES.filter((n) => ON_ERASE[n] !== "erase").sort()).toEqual([
      "accountDeletions",
      "backstopErasures",
      "notificationDeletions",
    ]);

    // ~/server/db opens every collection by its name in `collections`, and
    // no other file anywhere in src/ opens one, so no collection is outside
    // that list.
    const opened = openedCollections(appSources());
    expect(opened.filter(({ at }) => !at.startsWith("server/db/index.ts:"))).toEqual([]);
    expect(opened.map(({ name }) => name).sort()).toEqual(NAMES.map((n) => `collections.${n}`).sort());
  });

  it("finds a collection opened in any file of src/, not only in ~/server/db", () => {
    expect(
      openedCollections([
        { file: "server/db/index.ts", text: "export const t = db.collection<Task>(collections.tasks);" },
        {
          file: "server/audit.ts",
          text: 'const audit = client.db().collection("audit");\nawait db.createCollection<{ userId: string }>("trail");',
        },
      ]),
    ).toEqual([
      { at: "server/db/index.ts:1", name: "collections.tasks" },
      { at: "server/audit.ts:1", name: '"audit"' },
      { at: "server/audit.ts:2", name: '"trail"' },
    ]);
  });

  it("is safe to repeat: the same event again, or an unknown ID, ends in the same state with no error", async () => {
    expect((await post(signed(deleted(OTHER)))).status).toBe(200);
    const state = everything();

    // Clerk sends it again the next day.
    vi.setSystemTime(new Date("2026-11-28T09:00:00Z"));
    expect((await post(signed(deleted(OTHER)))).status).toBe(200);
    expect(everything()).toBe(state);
    expect(await accountDeletionsCollection.find({}).toArray()).toEqual([
      { _id: tombstoneId(OTHER), deletedOn: "2026-11-27" },
    ]);
    expect(socle.to("/recipients/delete")).toHaveLength(2);

    // An ID EisenQ never had.
    const STRANGER = "user_2strangerStranger0009";
    expect((await post(signed(deleted(STRANGER)))).status).toBe(200);
    expect(await isErased(STRANGER)).toBe(true);
    expect(await holding(OWNER)).not.toEqual(none);
  });

  it("answers 500 only when EisenQ's own database fails, and Clerk's retry finishes the job", async () => {
    const deleteMany = tasksCollection.deleteMany.bind(tasksCollection);
    const spy = vi.spyOn(tasksCollection, "deleteMany").mockImplementationOnce(async () => {
      throw Object.assign(new Error("connection reset by mongodb://secret@host"), { name: "MongoNetworkError" });
    });
    const failed = await post(signed(deleted(OTHER)));
    expect(failed.status).toBe(500);
    // The tombstone went first, so nothing can come back meanwhile; Socle
    // isn't called until EisenQ's part is done.
    expect(await isErased(OTHER)).toBe(true);
    expect(socle.calls).toEqual([]);
    expect(logs.join("\n")).toContain('"event":"account_erase_failed","errorName":"MongoNetworkError"');
    expect(logs.join("\n")).not.toContain("secret@host");
    spy.mockImplementation(deleteMany);

    expect((await post(signed(deleted(OTHER)))).status).toBe(200);
    expect(await holding(OTHER)).toEqual(none);
    expect(socle.to("/recipients/delete")).toHaveLength(1);
  });

  it("answers 200 when only Socle fails: EisenQ's data is gone, and only the ID waits for Socle", async () => {
    socle.answerNext("/recipients/delete", { status: 503 });
    expect((await post(signed(deleted(OTHER)))).status).toBe(200);
    expect(await holding(OTHER)).toEqual({ ...none, notificationDeletions: 1 });
    expect(logs.join("\n")).toContain('"event":"account_erased","outcome":"pending"');
  });

  it("refuses an event without Clerk's signature, and touches nothing", async () => {
    const before = everything();
    const forged = signed(deleted(OTHER), `whsec_${randomBytes(32).toString("base64")}`);
    const res = await post(forged);
    expect(res.status).toBe(400);
    expect(socle.calls).toEqual([]);

    const unsigned = new NextRequest("https://www.eisenq.app/api/webhooks/clerk", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(deleted(OTHER)),
    });
    expect((await post(unsigned)).status).toBe(400);
    expect(socle.calls).toEqual([]);
    expect(everything()).toBe(before);
    expect(await isErased(OTHER)).toBe(false);
  });

  it("isn't there without CLERK_WEBHOOK_SIGNING_SECRET", async () => {
    testEnv.CLERK_WEBHOOK_SIGNING_SECRET = undefined;
    expect((await post(signed(deleted(OTHER)))).status).toBe(404);
    expect(socle.calls).toEqual([]);
    expect(await isErased(OTHER)).toBe(false);
  });

  it("acknowledges other events and leaves everything alone", async () => {
    const before = everything();
    const res = await post(
      signed({ type: "user.updated", object: "event", data: { id: OTHER } }),
    );
    expect(res.status).toBe(200);
    expect(socle.calls).toEqual([]);
    expect(everything()).toBe(before);
  });

  it("answers the result as JSON with nothing about the person", async () => {
    const res = await post(signed(deleted(OTHER)));
    expect(await json(res)).toEqual({ received: true });
  });

  it("a summary run after the deletion sends nothing and creates nothing", async () => {
    socle.setChoices(OTHER, { email: true });
    socle.setChoices(OWNER, { email: true });
    await post(signed(deleted(OTHER)));
    await runDigests({ socle: socle.socle, now: NOW, sleep: async () => undefined });
    expect(socle.events().map((e) => e.recipient.id)).toEqual([OWNER]);
    expect(await holding(OTHER)).toEqual(none);
    expect(logs.join("\n")).not.toContain(OTHER);
  });
});

describe("eraseDocuments and eraseAccount: one account's ID, and nothing else", () => {
  it("throw for undefined, the empty string or an object, and erase nothing", async () => {
    // A task with no userId, from before accounts: { userId: undefined } would match it.
    await tasksCollection.insertOne({ title: "Nobody's", createdAt: NOW, updatedAt: NOW });
    const before = everything();
    const bad: unknown[] = [undefined, null, "", { $ne: null }, { $exists: true }, {}, [OTHER], 42, "user 2", "u".repeat(65)];
    for (const id of bad) {
      await expect(eraseDocuments(id as string), JSON.stringify(id) ?? "undefined").rejects.toThrow(TypeError);
      await expect(eraseAccount(id as string, socle.socle, NOW), JSON.stringify(id) ?? "undefined").rejects.toThrow(TypeError);
    }
    // No document went, no tombstone was written, and Socle wasn't called.
    expect(everything()).toBe(before);
    expect(await accountDeletionsCollection.countDocuments({})).toBe(0);
    expect(socle.calls).toEqual([]);
  });
});

describe("Socle's part, retried by the daily job", () => {
  beforeEach(async () => {
    await notificationDeletionsCollection.deleteMany({});
  });

  it("keeps only the ID when Socle can't confirm, and the daily job retries until it does", async () => {
    socle.answerNext("/recipients/delete", { status: 503 });
    expect((await post(signed(deleted(OTHER)))).status).toBe(200);
    // EisenQ's own data is already gone.
    expect(await holding(OTHER)).toEqual({ ...none, notificationDeletions: 1 });
    const waiting = await notificationDeletionsCollection.find({}).toArray();
    expect(waiting).toHaveLength(1);
    expect(waiting[0]).toMatchObject({ userId: OTHER, attempts: 1 });
    expect(Object.keys(waiting[0]!).sort()).toEqual(
      ["_id", "attempts", "lastTriedAt", "since", "userId"].sort(),
    );

    // Still down at the next run: kept, one more attempt.
    socle.answerNext("/recipients/delete", { status: 503 });
    const first = await runDigests({ socle: socle.socle, now: NOW, sleep: async () => undefined });
    expect(first.deletions).toEqual({ done: 0, pending: 1 });
    expect((await notificationDeletionsCollection.findOne({ userId: OTHER }))?.attempts).toBe(2);

    // Then Socle answers 204: done, and the ID goes.
    const second = await runDigests({
      socle: socle.socle,
      now: new Date("2026-11-27T12:20:00Z"),
      sleep: async () => undefined,
    });
    expect(second.deletions).toEqual({ done: 1, pending: 0 });
    expect(await holding(OTHER)).toEqual(none);
    expect(
      socle.to("/recipients/delete").map((c) => c.body.recipientId),
    ).toEqual([OTHER, OTHER, OTHER]);
    expect(logs.join("\n")).not.toContain(OTHER);
  });

  it("queues Socle's delete with the tombstone: if EisenQ's part fails and Clerk never gets through, the cron does both", async () => {
    const spy = vi.spyOn(tasksCollection, "deleteMany").mockRejectedValue(
      Object.assign(new Error("connection reset"), { name: "MongoNetworkError" }),
    );
    // Clerk's event, and each of its retries: EisenQ's database fails after the tombstone.
    for (let attempt = 0; attempt < 3; attempt++) expect((await post(signed(deleted(OTHER)))).status).toBe(500);
    expect(await isErased(OTHER)).toBe(true);
    expect(socle.calls).toEqual([]);
    expect(await notificationDeletionsCollection.findOne({ userId: OTHER })).toMatchObject({ attempts: 0, since: NOW });
    spy.mockRestore();

    // The next cron run: the sweep erases what's left, and Socle's delete goes.
    const summary = await runDigests({ socle: socle.socle, now: NOW, sleep: async () => undefined });
    expect(summary.deletions).toEqual({ done: 1, pending: 0 });
    expect(await holding(OTHER)).toEqual(none);
    expect(socle.to("/recipients/delete").map((c) => c.body.recipientId)).toEqual([OTHER]);
  });

  it("queues Socle's delete from the sweep too: if saving it fails just after the tombstone and Clerk never gets through, the cron queues and sends it", async () => {
    const spy = vi.spyOn(notificationDeletionsCollection, "updateOne").mockRejectedValue(
      Object.assign(new Error("connection reset"), { name: "MongoNetworkError" }),
    );
    // Clerk's event, and each of its retries: the tombstone is written, and
    // saving Socle's delete fails.
    for (let attempt = 0; attempt < 3; attempt++) expect((await post(signed(deleted(OTHER)))).status).toBe(500);
    expect(await isErased(OTHER)).toBe(true);
    expect(await notificationDeletionsCollection.countDocuments({})).toBe(0);
    expect(socle.calls).toEqual([]);
    spy.mockRestore();

    // The next cron run, with Socle down: the sweep erases what's left, and
    // Socle's delete is queued.
    socle.answerNext("/recipients/delete", { status: 503 });
    const first = await runDigests({ socle: socle.socle, now: NOW, sleep: async () => undefined });
    expect(first.deletions).toEqual({ done: 0, pending: 1 });
    expect(await holding(OTHER)).toEqual({ ...none, notificationDeletions: 1 });

    // The run after sends it.
    const second = await runDigests({
      socle: socle.socle,
      now: new Date("2026-11-27T12:20:00Z"),
      sleep: async () => undefined,
    });
    expect(second.deletions).toEqual({ done: 1, pending: 0 });
    expect(await holding(OTHER)).toEqual(none);
    expect(socle.to("/recipients/delete").map((c) => c.body.recipientId)).toEqual([OTHER, OTHER]);
  });

  it("stops retrying at the first one Socle doesn't confirm, so a run's time goes to the summaries", async () => {
    socle.answerNext("/recipients/delete", { status: 503 }, { status: 503 });
    await post(signed(deleted(OTHER)));
    vi.setSystemTime(new Date(NOW.getTime() + 1000));
    await post(signed(deleted(OWNER)));
    expect(await notificationDeletionsCollection.countDocuments({})).toBe(2);

    socle.answerNext("/recipients/delete", { status: 503 });
    const run = await runDigests({ socle: socle.socle, now: NOW, sleep: async () => undefined });
    expect(run.deletions).toEqual({ done: 0, pending: 2 });
    // The oldest was tried; the other waits for the next run.
    expect(socle.to("/recipients/delete").map((c) => c.body.recipientId)).toEqual([
      OTHER,
      OWNER,
      OTHER,
    ]);
  });

  it("tries the longest-untried first, and carries on past one ID Socle refuses", async () => {
    socle.answerNext("/recipients/delete", { status: 503 }, { status: 503 });
    await post(signed(deleted(OTHER)));
    vi.setSystemTime(new Date(NOW.getTime() + 1000));
    await post(signed(deleted(OWNER)));

    // OTHER was tried longest ago: first. Refused (422): it stays, OWNER goes.
    socle.answerNext("/recipients/delete", {
      status: 422,
      body: { type: "https://socle-services.app/problems/recipient-invalid" },
    });
    vi.setSystemTime(new Date(NOW.getTime() + 60_000));
    const first = await runDigests({ socle: socle.socle, now: new Date(), sleep: async () => undefined });
    expect(first.deletions).toEqual({ done: 1, pending: 1 });
    expect(socle.to("/recipients/delete").slice(2).map((c) => c.body.recipientId)).toEqual([OTHER, OWNER]);
    expect(logs.join("\n")).toContain('"event":"notification_deletion_refused"');

    // A third deletion, tried just now: OTHER (tried a minute ago) is still
    // ahead of it, and a 503 on OTHER stops the run's retries there.
    const THIRD = "user_2thirdThirdThird000006";
    socle.answerNext("/recipients/delete", { status: 503 });
    vi.setSystemTime(new Date(NOW.getTime() + 90_000));
    await post(signed(deleted(THIRD)));
    socle.answerNext("/recipients/delete", { status: 503 });
    vi.setSystemTime(new Date(NOW.getTime() + 120_000));
    const second = await runDigests({ socle: socle.socle, now: new Date(), sleep: async () => undefined });
    expect(second.deletions).toEqual({ done: 0, pending: 2 });
    expect(socle.to("/recipients/delete").slice(-1).map((c) => c.body.recipientId)).toEqual([OTHER]);

    // Now THIRD is the longest untried: it goes first.
    vi.setSystemTime(new Date(NOW.getTime() + 180_000));
    await runDigests({ socle: socle.socle, now: new Date(), sleep: async () => undefined });
    expect(socle.to("/recipients/delete").slice(-2).map((c) => c.body.recipientId)).toEqual([THIRD, OTHER]);
    expect(await notificationDeletionsCollection.countDocuments({})).toBe(0);
  });
});
