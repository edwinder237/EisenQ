import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clerkClient } from "@clerk/nextjs/server";
import { isErased, tombstoneId } from "~/server/account-erasure";
import { runDigests } from "~/server/notification-digest";
import {
  accountChecksCollection,
  accountDeletionsCollection,
  backstopErasuresCollection,
  collectionsByName,
  notificationStatesCollection,
  resetFakeDb,
  tasksCollection,
} from "~/test/fake-db";
import { fakeSocle, type FakeSocle } from "~/test/fake-socle";
import { OWNER, fakeClerk, seedSettings } from "~/test/helpers";

// The backstop for a missed user.deleted event (legal's rule, edwinder237/socle,
// docs/privacy/eisenq-account-deletion.md, point 5.5): every account in the
// database is looked up in Clerk at least weekly, and one Clerk doesn't have is
// erased after two 404s at least 24 hours apart, in a run that found someone
// else, with at most 5 404s in the run.

const testEnv = vi.hoisted(() => ({
  SOCLE_API_URL: "https://socle.test" as string | undefined,
  SOCLE_API_KEY: "k" as string | undefined,
  // Keys the tombstones.
  SETTINGS_ENCRYPTION_KEY: "0".repeat(64),
  // The backstop may erase: on here, except where a test turns it off.
  ACCOUNT_BACKSTOP_ERASE: "1" as string | undefined,
}));

vi.mock("~/server/db", () => import("~/test/fake-db"));
vi.mock("@clerk/nextjs/server", () => ({ auth: vi.fn(), clerkClient: vi.fn() }));
vi.mock("~/env", () => ({ env: testEnv }));

// Friday 2026-11-27, 07:05 in Toronto.
const T0 = new Date("2026-11-27T12:05:00Z");
const at = (minutes: number) => new Date(T0.getTime() + minutes * 60_000);
const HOURS = 60;
const DAYS = 24 * HOURS;

// Made-up accounts that the summary never reads.
const TASKS_ONLY = "user_2tasksTasksTasks0011"; // a task, and no settings document
const BELL_OFF = "user_2bellOffBellOff00012"; // both switches off in EisenQ's copy
const STATES_ONLY = "user_2statesStates0000013"; // only the bell's state

async function task(userId: string, extra: Record<string, unknown> = {}) {
  await tasksCollection.insertOne({
    title: "Something",
    quadrant: "important-not-urgent",
    priority: "medium",
    status: "pending",
    userId,
    createdAt: new Date("2026-11-01T12:00:00Z"),
    updatedAt: new Date("2026-11-01T12:00:00Z"),
    ...extra,
  });
}

const overdue = { quadrant: "urgent-important", dueDate: new Date("2026-11-25T14:00:00Z") };

async function holding(userId: string): Promise<number> {
  let n = 0;
  for (const c of Object.values(collectionsByName)) n += await c.countDocuments({ userId });
  return n;
}

let socle: FakeSocle;
let logs: string[];
let clerk: ReturnType<typeof fakeClerk>;
const asked = () => clerk.users.getUser.mock.calls.map(([id]) => id);

function clerkWithout(...gone: string[]) {
  clerk = fakeClerk({ gone });
  vi.mocked(clerkClient).mockResolvedValue(clerk as never);
}

const run = (now: Date, extra: Partial<Parameters<typeof runDigests>[0]> = {}) =>
  runDigests({ socle: socle.socle, now, sleep: async () => undefined, ...extra });

beforeEach(async () => {
  resetFakeDb();
  testEnv.ACCOUNT_BACKSTOP_ERASE = "1";
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(T0);
  clerkWithout();
  socle = fakeSocle();
  // The owner has the bell on and nothing to report: the summary never asks Clerk.
  await seedSettings(OWNER);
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

describe("the missed-event backstop", () => {
  it("covers every account in the database, not only those the summary or the bell reads", async () => {
    await task(TASKS_ONLY);
    await seedSettings(BELL_OFF, { notificationChannels: { email: false, bell: false, checkedAt: T0 } });
    await notificationStatesCollection.insertOne({ userId: STATES_ONLY, id: "task_overdue:x", readAt: T0, updatedAt: T0 });

    const summary = await run(at(0));
    // The summary itself read only the owner, and asked nobody.
    expect(summary).toMatchObject({ scanned: 1, outcomes: { empty: 1 }, accounts: { checked: 4, unavailable: 0 } });
    expect(asked().sort()).toEqual([OWNER, TASKS_ONLY, BELL_OFF, STATES_ONLY].sort());
    for (const id of [OWNER, TASKS_ONLY, BELL_OFF, STATES_ONLY])
      expect(await accountChecksCollection.findOne({ userId: id })).toMatchObject({ userId: id, checkedAt: at(0) });
    // Nothing reached Socle, and nobody was emailed.
    expect(socle.calls).toEqual([]);
  });

  it("asks about each account at least once a week, and no more often", async () => {
    await task(TASKS_ONLY);
    await run(at(0));
    expect(asked()).toHaveLength(2);
    // Every 15 minutes for the rest of the week: nobody is asked again.
    await run(at(15));
    await run(at(6 * DAYS + 23 * HOURS));
    expect(asked()).toHaveLength(2);
    // A week on, again.
    expect(await run(at(7 * DAYS))).toMatchObject({ accounts: { checked: 2 } });
    expect(asked()).toHaveLength(4);
  });

  it("asks 5 a run at most, those never asked first, then the longest unasked, so every account is reached", async () => {
    const ids = Array.from({ length: 11 }, (_, i) => `user_2manyManyMany000${String(i).padStart(2, "0")}`);
    for (const id of ids) await task(id);
    expect(await run(at(0))).toMatchObject({ accounts: { checked: 5 } });
    expect(await run(at(15))).toMatchObject({ accounts: { checked: 5 } });
    expect(await run(at(30))).toMatchObject({ accounts: { checked: 2 } });
    expect(await run(at(45))).not.toHaveProperty("accounts");
    expect(new Set(asked())).toEqual(new Set([OWNER, ...ids]));
    expect(asked()).toHaveLength(12);
    // A week after the first run: the first five, who've waited longest.
    await run(at(7 * DAYS));
    expect(asked().slice(12)).toEqual(asked().slice(0, 5));
  });

  it("erases an account Clerk doesn't have only after two 404s at least 24 hours apart, and sends no email", async () => {
    await task(TASKS_ONLY, { description: "Ask Noor about the lease" });
    await notificationStatesCollection.insertOne({ userId: TASKS_ONLY, id: "task_overdue:x", readAt: T0, updatedAt: T0 });
    clerkWithout(TASKS_ONLY);

    // First 404: marked only.
    expect(await run(at(0))).toMatchObject({ clerkMissing: { marked: 1, erased: 0, misconfigured: false } });
    expect(await accountChecksCollection.findOne({ userId: TASKS_ONLY })).toMatchObject({ missingSince: at(0) });

    // Not asked again before the 24 hours are up, so nothing happens.
    await run(at(23 * HOURS + 59));
    expect(asked().filter((id) => id === TASKS_ONLY)).toHaveLength(1);
    expect(await holding(TASKS_ONLY)).toBe(3);

    // 24 hours on: a second 404, the owner asked as the control, and erased.
    expect(await run(at(24 * HOURS))).toMatchObject({
      accounts: { checked: 2 },
      clerkMissing: { marked: 0, erased: 1, misconfigured: false },
    });
    expect(asked().slice(-2)).toEqual([TASKS_ONLY, OWNER]);
    expect(await holding(TASKS_ONLY)).toBe(0);
    expect(await isErased(TASKS_ONLY)).toBe(true);
    expect(socle.to("/recipients/delete").map((c) => c.body.recipientId)).toEqual([TASKS_ONLY]);
    expect(socle.events()).toEqual([]);

    const all = logs.join("\n");
    expect(all).toContain('"event":"account_check_missing","marked":1,"erased":0');
    expect(all).toContain('"event":"account_check_missing","marked":0,"erased":1');
    for (const leak of [TASKS_ONLY, tombstoneId(TASKS_ONLY), "Noor"]) expect(all).not.toContain(leak);
  });

  it("a second 404 within 24 hours erases nothing, even in a run that finds someone", async () => {
    // Due a summary at 07:00 every day, so the summary asks Clerk every run.
    const GONE = "user_2goneGoneGoneGone000005";
    await seedSettings(GONE);
    await task(GONE, overdue);
    // And someone with something to report, found at 08:05.
    const FOUND = "user_2foundFoundFound00007";
    await seedSettings(FOUND, { notifications: { digest: { sendAt: "08:00" } } });
    await task(FOUND, overdue);
    clerkWithout(GONE);

    await run(at(0));
    expect(await run(at(1 * HOURS))).toMatchObject({
      outcomes: { sent: 1, "missing-in-clerk": 1 },
      clerkMissing: { marked: 0, erased: 0 },
    });
    expect(await isErased(GONE)).toBe(false);
    expect(await holding(GONE)).toBeGreaterThan(0);
    // The next morning's summary asks again, 24 hours after the first: erased.
    expect(await run(at(24 * HOURS))).toMatchObject({ clerkMissing: { erased: 1 } });
    expect(await holding(GONE)).toBe(0);
  });

  it("erases nobody in a run that finds nobody: with a Clerk key for the wrong instance, even the control 404s", async () => {
    await task(TASKS_ONLY);
    clerkWithout(OWNER, TASKS_ONLY);
    expect(await run(at(0))).toMatchObject({ clerkMissing: { marked: 2, erased: 0 } });
    expect(await run(at(24 * HOURS))).toMatchObject({ clerkMissing: { marked: 0, erased: 0, misconfigured: false } });
    expect(logs.join("\n")).toContain('"event":"account_erasures_held","count":2');
    for (const id of [OWNER, TASKS_ONLY]) {
      expect(await isErased(id)).toBe(false);
      expect(await holding(id)).toBe(2);
    }
    expect(socle.calls).toEqual([]);

    // The key is fixed: Clerk finds the owner, whose mark goes, and the real
    // deletion goes through.
    clerkWithout(TASKS_ONLY);
    expect(await run(at(24 * HOURS + 15))).toMatchObject({ clerkMissing: { erased: 1 } });
    expect(await accountChecksCollection.findOne({ userId: OWNER })).not.toHaveProperty("missingSince");
    expect(await isErased(OWNER)).toBe(false);
    expect(await holding(TASKS_ONLY)).toBe(0);
  });

  it("erases nobody when more than 5 are missing in one run, and never trips that by itself", async () => {
    // Six due a summary today, all 404: the summary's own look-ups trip it.
    const due = [1, 2, 3, 4, 5, 6].map((n) => `user_2dueDueDueDue00000${n}`);
    for (const id of due) {
      await seedSettings(id);
      await task(id, overdue);
      await accountChecksCollection.insertOne({ userId: id, checkedAt: at(-25 * HOURS), missingSince: at(-25 * HOURS) });
    }
    await accountChecksCollection.insertOne({ userId: OWNER, checkedAt: at(-1 * HOURS) });
    clerkWithout(...due);
    expect(await run(at(0))).toMatchObject({ clerkMissing: { marked: 0, erased: 0, misconfigured: true } });
    expect(logs.join("\n")).toContain('"event":"account_check_misconfigured","count":6');
    for (const id of due) expect(await isErased(id)).toBe(false);

    // Three of the summary's 404s leave the backstop room for two of its own.
    resetFakeDb();
    await seedSettings(OWNER);
    const quiet = [1, 2, 3, 4].map((n) => `user_2quietQuietQuiet000${n}`);
    for (const id of due.slice(0, 3)) {
      await seedSettings(id);
      await task(id, overdue);
    }
    for (const id of quiet) await task(id);
    clerkWithout(...due, ...quiet);
    clerk.users.getUser.mockClear();
    expect(await run(at(0))).toMatchObject({
      outcomes: { "missing-in-clerk": 3 },
      accounts: { checked: 2 },
      clerkMissing: { marked: 5, misconfigured: false },
    });
  });

  it("clears a mark when Clerk finds the account again", async () => {
    await task(TASKS_ONLY);
    clerkWithout(TASKS_ONLY);
    await run(at(0));
    clerkWithout();
    expect(await run(at(24 * HOURS))).toMatchObject({ accounts: { checked: 1 } });
    expect(await accountChecksCollection.findOne({ userId: TASKS_ONLY })).toEqual(
      expect.objectContaining({ checkedAt: at(24 * HOURS) }),
    );
    expect(await accountChecksCollection.findOne({ userId: TASKS_ONLY })).not.toHaveProperty("missingSince");
    expect(socle.calls).toEqual([]);
  });

  it("keeps one record per account when two runs overlap, so a single later 404 erases nothing", async () => {
    await task(TASKS_ONLY);
    // As MongoDB without a unique index: two upserts at once can both insert.
    accountChecksCollection.racyUpserts = true;
    // Clerk misses the account once, in two runs at the same moment.
    clerkWithout(TASKS_ONLY);
    await Promise.all([run(at(0)), run(at(0))]);
    expect(accountChecksCollection.uniqueIndexes).toContainEqual(["userId"]);

    // 24 hours on, Clerk finds it: the blip's mark goes.
    clerkWithout();
    await run(at(24 * HOURS));
    // One more 404, a blip too: nothing is erased.
    clerkWithout(TASKS_ONLY);
    await run(at(24 * HOURS + 15));
    expect(await isErased(TASKS_ONLY)).toBe(false);
    expect(await holding(TASKS_ONLY)).toBe(2);
    for (const id of [OWNER, TASKS_ONLY]) expect(await accountChecksCollection.countDocuments({ userId: id })).toBe(1);
    expect(await accountChecksCollection.countDocuments({ missingSince: { $exists: true } })).toBe(0);

    // A week on it's asked again: a first 404 marks it, and that's all.
    expect(await run(at(8 * DAYS))).toMatchObject({ clerkMissing: { marked: 1, erased: 0 } });
    expect(await isErased(TASKS_ONLY)).toBe(false);
  });

  it("erases nothing on a 404 whose mark a run overlapping it has cleared since it read it", async () => {
    await task(TASKS_ONLY);
    clerkWithout(TASKS_ONLY);
    await run(at(0));
    expect(await accountChecksCollection.findOne({ userId: TASKS_ONLY })).toMatchObject({ missingSince: at(0) });

    // 24 hours on, two runs at once. The first reads the mark and asks Clerk,
    // whose 404 (a blip) comes back only once the second run has found the
    // account and cleared the mark. Clerk finds everyone else.
    const gone = fakeClerk({ gone: [TASKS_ONLY] }).users.getUser;
    let asking!: () => void;
    const askedFirst = new Promise<void>((resolve) => (asking = resolve));
    let answer!: () => void;
    const late = new Promise<void>((resolve) => (answer = resolve));
    clerk.users.getUser.mockImplementation(fakeClerk().users.getUser).mockImplementationOnce(async (id: string) => {
      asking();
      await late;
      return gone(id);
    });

    const first = run(at(24 * HOURS));
    await askedFirst;
    expect(await run(at(24 * HOURS))).toMatchObject({ accounts: { checked: 1 } });
    expect(await accountChecksCollection.findOne({ userId: TASKS_ONLY })).not.toHaveProperty("missingSince");
    answer();

    // The first run's 404 is a lone one now: nothing is erased.
    expect(await first).toMatchObject({ clerkMissing: { marked: 0, erased: 0 } });
    expect(asked()).toEqual([TASKS_ONLY, OWNER, TASKS_ONLY, TASKS_ONLY, OWNER]);
    expect(await isErased(TASKS_ONLY)).toBe(false);
    expect(await holding(TASKS_ONLY)).toBe(2);
    expect(await backstopErasuresCollection.countDocuments({})).toBe(0);
    expect(socle.calls).toEqual([]);
  });

  it("clears the mark on every record an account has, should it have two from before the unique index", async () => {
    await task(TASKS_ONLY);
    // Put in as they are: the unique index would refuse the second.
    const marked = { userId: TASKS_ONLY, checkedAt: at(-25 * HOURS), missingSince: at(-25 * HOURS) };
    accountChecksCollection.docs.push({ ...marked }, { ...marked });
    // Clerk has it after all.
    await run(at(0));
    expect(await accountChecksCollection.countDocuments({ userId: TASKS_ONLY, missingSince: { $exists: true } })).toBe(0);
    expect(await accountChecksCollection.countDocuments({ userId: TASKS_ONLY, checkedAt: at(0) })).toBe(2);

    // Only one of two marked: the account doesn't count as marked, so a 404
    // marks it and erases nothing.
    resetFakeDb();
    await seedSettings(OWNER);
    await task(TASKS_ONLY);
    const unmarked = { userId: TASKS_ONLY, checkedAt: at(-8 * DAYS) };
    accountChecksCollection.docs.push(unmarked, { ...unmarked, missingSince: at(-8 * DAYS) });
    await accountChecksCollection.insertOne({ userId: OWNER, checkedAt: at(-1 * HOURS) });
    clerkWithout(TASKS_ONLY);
    expect(await run(at(0))).toMatchObject({ clerkMissing: { marked: 1, erased: 0 } });
    expect(await isErased(TASKS_ONLY)).toBe(false);
    expect(await accountChecksCollection.countDocuments({ userId: TASKS_ONLY, missingSince: at(0) })).toBe(2);
  });

  it("decides nothing when Clerk can't answer, and asks again at the next run", async () => {
    await task(TASKS_ONLY);
    clerk.users.getUser.mockRejectedValue(Object.assign(new Error("Service unavailable"), { status: 503 }));
    expect(await run(at(0))).toMatchObject({ accounts: { checked: 2, unavailable: 2 } });
    expect(await accountChecksCollection.countDocuments({})).toBe(0);
    expect(logs.join("\n")).toContain('"event":"account_check_unavailable","count":2');
    clerkWithout();
    expect(await run(at(15))).toMatchObject({ accounts: { checked: 2, unavailable: 0 } });
  });

  it("starts no look-up once the run is out of time", async () => {
    await task(TASKS_ONLY);
    expect(await run(at(0), { elapsed: () => 49_800 })).not.toHaveProperty("accounts");
    expect(asked()).toEqual([]);
  });
});

describe("the backstop's limits across runs, and its switch", () => {
  it("holds every erasure once more than 3 accounts are marked: 40 IDs Clerk doesn't know are all kept", async () => {
    // IDs from another Clerk instance, say: none of them is in EisenQ's Clerk.
    const foreign = Array.from({ length: 40 }, (_, i) => `user_2foreignForeign0${String(i).padStart(3, "0")}`);
    for (const id of foreign) await task(id);
    clerkWithout(...foreign);

    // Every 15 minutes for 2 days, then a week on, when each is asked again.
    for (let minutes = 0; minutes <= 2 * DAYS; minutes += 15) await run(at(minutes));
    await run(at(8 * DAYS));
    await run(at(8 * DAYS + 15));

    for (const id of foreign) {
      expect(await isErased(id)).toBe(false);
      expect(await holding(id)).toBe(2);
    }
    expect(await accountDeletionsCollection.countDocuments({})).toBe(0);
    expect(socle.calls).toEqual([]);
    expect(await accountChecksCollection.countDocuments({ missingSince: { $exists: true } })).toBe(40);

    // One warning a run, counts only.
    const all = logs.join("\n");
    expect(all).toContain('"event":"account_erasures_tripped","held":0,"marked":5,"erasedToday":0');
    expect(all).toMatch(/"event":"account_erasures_tripped","held":5,"marked":40,"erasedToday":0/);
    for (const id of foreign) expect(all).not.toContain(id);
  });

  it("holds them too once the backstop erased 3 in the last 24 hours, and erases when the oldest is a day old", async () => {
    await task(TASKS_ONLY);
    await accountChecksCollection.insertOne({ userId: TASKS_ONLY, checkedAt: at(-8 * DAYS), missingSince: at(-8 * DAYS) });
    await accountChecksCollection.insertOne({ userId: OWNER, checkedAt: at(-1 * HOURS) });
    for (const minutes of [-23 * HOURS, -2 * HOURS, -1 * HOURS]) await backstopErasuresCollection.insertOne({ at: at(minutes) });
    clerkWithout(TASKS_ONLY);

    expect(await run(at(0))).toMatchObject({ clerkMissing: { marked: 0, erased: 0, held: 1, tripped: true } });
    expect(await isErased(TASKS_ONLY)).toBe(false);
    expect(logs.join("\n")).toContain('"event":"account_erasures_tripped","held":1,"marked":1,"erasedToday":3');

    // An hour on, the oldest of the three is more than 24 hours old.
    expect(await run(at(1 * HOURS + 1))).toMatchObject({ clerkMissing: { erased: 1, held: 0, tripped: false } });
    expect(await isErased(TASKS_ONLY)).toBe(true);
    // The day's erasures, without the one that's past it. No ID in any of them.
    expect(await backstopErasuresCollection.countDocuments({})).toBe(3);
    expect(JSON.stringify(backstopErasuresCollection.docs)).not.toContain(TASKS_ONLY);
  });

  it("only marks and counts while ACCOUNT_BACKSTOP_ERASE isn't 1, and erases once it is", async () => {
    testEnv.ACCOUNT_BACKSTOP_ERASE = undefined;
    await task(TASKS_ONLY);
    clerkWithout(TASKS_ONLY);

    expect(await run(at(0))).toMatchObject({ clerkMissing: { marked: 1, erased: 0 } });
    // 24 hours on, and when it's asked again a week on: confirmed, and kept.
    await run(at(24 * HOURS));
    expect(await isErased(TASKS_ONLY)).toBe(false);
    expect(await run(at(7 * DAYS))).toMatchObject({ clerkMissing: { marked: 0, erased: 0, held: 1 } });
    expect(await isErased(TASKS_ONLY)).toBe(false);
    expect(await holding(TASKS_ONLY)).toBe(2);
    expect(socle.calls).toEqual([]);
    const all = logs.join("\n");
    expect(all).toContain('"event":"account_erasures_off","held":0,"marked":1');
    expect(all).toContain('"event":"account_erasures_off","held":1,"marked":1');
    expect(all).not.toContain(TASKS_ONLY);

    // Ops has compared the IDs, and switches it on.
    testEnv.ACCOUNT_BACKSTOP_ERASE = "1";
    expect(await run(at(7 * DAYS + 15))).toMatchObject({ clerkMissing: { erased: 1 } });
    expect(await holding(TASKS_ONLY)).toBe(0);
  });

  it("while erasures are held, a confirmed 404 waits for its weekly look-up, so everyone else is still reached", async () => {
    testEnv.ACCOUNT_BACKSTOP_ERASE = undefined;
    const gone = [1, 2, 3, 4, 5].map((n) => `user_2heldHeldHeldHeld0000${n}`);
    for (const id of gone) {
      await task(id);
      await accountChecksCollection.insertOne({ userId: id, checkedAt: at(-25 * HOURS), missingSince: at(-25 * HOURS) });
    }
    await task(TASKS_ONLY);
    clerkWithout(...gone);
    await run(at(0));
    expect(asked().sort()).toEqual([OWNER, TASKS_ONLY].sort());
  });
});
