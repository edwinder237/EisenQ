import "server-only";
import { env } from "~/env";
import { eraseAccount, isErased } from "~/server/account-erasure";
import { accountChecksCollection, backstopErasuresCollection } from "~/server/db";
import type { AccountCheck } from "~/server/db/schema";
import {
  accountAddressFor,
  errorNameOf,
  logNotifications,
  type AccountAddress,
} from "~/server/notification-access";
import type { SocleClient } from "~/server/socle";

// The backstop for a missed user.deleted event (legal's rule, edwinder237/socle,
// docs/privacy/eisenq-account-deletion.md, point 5.5). Clerk's event can be
// missed: the webhook down for longer than Clerk retries, or an account
// deleted before the webhook existed. So every account in EisenQ's database
// (any collection that holds its ID, not only those with the summary or the
// bell on) is looked up in EisenQ's Clerk at least once every 7 days, by the
// cron, and the daily summary's own look-ups count too.
//
// A missed event now erases someone's tasks, so an account Clerk doesn't
// have is erased (eraseAccount) only when:
// - ACCOUNT_BACKSTOP_ERASE is "1". Unset, the backstop only marks such
//   accounts and logs counts, until ops has compared the database's user IDs
//   with Clerk's (docs/account-deletion.md). Clerk's own user.deleted event
//   erases at once either way (the webhook);
// - Clerk answered 404 twice, at least 24 hours apart, and the first 404's
//   mark is still there just before the second erases (a run overlapping
//   this one may have found the account and cleared it meanwhile);
// - the same run also found someone else in Clerk (when none of the run's
//   own look-ups did, it looks up one more account that Clerk found before,
//   as a control);
// - the run saw at most 5 404s. More looks like a Clerk key for the wrong
//   instance, not deletions: nobody is marked or erased;
// - across runs, at most 3 accounts are marked, and the backstop erased at
//   most 3 in the last 24 hours, this run's included. The run's own cap
//   can't see 404s spread over many runs (IDs from another Clerk instance,
//   say), so more holds every backstop erasure, with one warning a run.
// While erasing is off or held, a confirmed 404 isn't asked again before its
// weekly look-up, so it doesn't crowd out everyone else's.
// Each account's state is in accountChecks, which is erased with the account.
// Logs hold counts only. No email is sent.

const HOUR_MS = 60 * 60_000;
export const CHECK_EVERY_MS = 7 * 24 * HOUR_MS;
export const CLERK_MISSING_CONFIRM_MS = 24 * HOUR_MS;
export const CLERK_MISSING_TRIP = 5;
// More marked accounts, or more of the backstop's erasures in 24 hours, holds
// every backstop erasure.
const BACKSTOP_LIMIT = 3;
const DAY_MS = 24 * HOUR_MS;
export const CLERK_TIMEOUT_MS = 5_000;
// A run looks up at most this many accounts of its own, and never more than
// the trip leaves room for once the summaries' look-ups are counted, so the
// backstop alone never trips it. 5 a run, every 15 minutes, reaches over
// 3,000 accounts a week.
const MAX_CHECKS_PER_RUN = CLERK_MISSING_TRIP;
const MIN_CALL_MS = 500;

/** One run's answers from Clerk: how many accounts it found, which it didn't, and whom it already asked. */
export interface ClerkTally {
  found: number;
  missing: string[];
  asked: Set<string>;
}

export function newClerkTally(): ClerkTally {
  return { found: 0, missing: [], asked: new Set() };
}

/** The promise, or a TimeoutError after `ms`. For Clerk's SDK, which takes no timeout of its own. */
export function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    promise,
    new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(Object.assign(new Error("Timed out"), { name: "TimeoutError" })),
        Math.max(0, ms),
      );
    }),
  ]).finally(() => clearTimeout(timer));
}

// One record per account: a unique index on accountChecks.userId, created on
// first use (as ~/server/capture-token.ts creates its own) and awaited before
// any write, so two runs at once can't each create one. Should it fail, it's
// asked for again by the next write, and the backstop still holds: every
// write reaches each of an account's records, and an account counts as
// marked only if all of them are (loadChecks).
let checksIndex: Promise<void> | null = null;
let checksIndexWarned = false;

function ensureChecksIndex(): Promise<void> {
  checksIndex ??= accountChecksCollection
    .createIndex({ userId: 1 }, { unique: true, name: "userId_unique" })
    .then(
      () => undefined,
      (err: unknown) => {
        checksIndex = null;
        if (!checksIndexWarned)
          logNotifications("warn", "account_checks_index_failed", { errorName: errorNameOf(err) });
        checksIndexWarned = true;
      },
    );
  return checksIndex;
}

const isDuplicateKey = (err: unknown) =>
  typeof err === "object" && err !== null && (err as { code?: unknown }).code === 11000;

type CheckUpdate = { $set: Partial<AccountCheck>; $unset?: { missingSince: "" } };

/**
 * Writes the account's record (each of them, should there be more than one),
 * or creates it if there's none. Never for an erased account.
 */
async function writeCheck(userId: string, update: CheckUpdate): Promise<void> {
  await ensureChecksIndex();
  if (await isErased(userId)) return;
  if ((await accountChecksCollection.updateMany({ userId }, update)).matchedCount > 0) return;
  try {
    await accountChecksCollection.updateOne({ userId }, { ...update, $setOnInsert: { userId } }, { upsert: true });
  } catch (err) {
    // Another run created it a moment ago, and the unique index refused a second.
    if (!isDuplicateKey(err)) throw err;
    await accountChecksCollection.updateMany({ userId }, update);
  }
}

/**
 * Every account's record, by its ID. Should an account have two (from before
 * the unique index), it counts as checked when the latest was, and as marked
 * only if every one is, since the latest mark.
 */
async function loadChecks(): Promise<Map<string, AccountCheck>> {
  const latest = (a: Date | undefined, b: Date | undefined) => (a && b ? (a > b ? a : b) : (a ?? b));
  const checks = new Map<string, AccountCheck>();
  for (const check of await accountChecksCollection.find({}).toArray()) {
    const seen = checks.get(check.userId);
    if (!seen) {
      checks.set(check.userId, check);
      continue;
    }
    const checkedAt = latest(seen.checkedAt, check.checkedAt);
    const missingSince =
      seen.missingSince && check.missingSince ? latest(seen.missingSince, check.missingSince) : undefined;
    checks.set(check.userId, {
      userId: check.userId,
      ...(checkedAt ? { checkedAt } : {}),
      ...(missingSince ? { missingSince } : {}),
    } as AccountCheck);
  }
  return checks;
}

/** Clerk found the account: any earlier 404 was a blip, on each of its records, and it's checked for the week. */
export async function noteFound(userId: string, now: Date, tally: ClerkTally) {
  tally.found++;
  tally.asked.add(userId);
  await writeCheck(userId, { $set: { checkedAt: now }, $unset: { missingSince: "" } });
}

/** Clerk answered 404: decided at the run's end, once it knows how many (settleMissing). */
export function noteMissing(userId: string, tally: ClerkTally) {
  tally.asked.add(userId);
  if (!tally.missing.includes(userId)) tally.missing.push(userId);
}

type Lookup = (userId: string) => Promise<AccountAddress>;

const confirmable = (check: AccountCheck | undefined, now: Date) =>
  check?.missingSince !== undefined &&
  now.getTime() - check.missingSince.getTime() >= CLERK_MISSING_CONFIRM_MS;

const stale = (check: AccountCheck | undefined, now: Date) =>
  check?.checkedAt === undefined || now.getTime() - check.checkedAt.getTime() >= CHECK_EVERY_MS;

/** ACCOUNT_BACKSTOP_ERASE=1: ops has compared the IDs, and the backstop may erase. */
const erasingOn = () => env.ACCOUNT_BACKSTOP_ERASE === "1";

/**
 * Just before a confirmed 404 erases: true only if the account's mark is still
 * the one the run read at its start. A run that overlapped this one and found
 * the account has cleared it since (noteFound), or a later 404 has marked it
 * again, and either way this run's 404 is no second one. A conditional update,
 * so the check and the write are one step: the look-up time is set only on a
 * record still marked as the run saw it.
 */
async function stillMarked(userId: string, seen: Date, now: Date): Promise<boolean> {
  const { matchedCount } = await accountChecksCollection.updateMany(
    { userId, missingSince: seen },
    { $set: { checkedAt: now } },
  );
  return matchedCount > 0;
}

/** Across runs: how many accounts are marked now, and how many the backstop erased in the last 24 hours. */
async function acrossRuns(now: Date): Promise<{ marked: number; erasedToday: number }> {
  const marked = (await accountChecksCollection.distinct("userId", { missingSince: { $exists: true } })).length;
  const erasedToday = await backstopErasuresCollection.countDocuments({
    at: { $gt: new Date(now.getTime() - DAY_MS) },
  });
  return { marked, erasedToday };
}

/** Whether erasing `more` now would go past the limit across runs. */
const overLimit = ({ marked, erasedToday }: { marked: number; erasedToday: number }, more: number) =>
  marked > BACKSTOP_LIMIT || erasedToday + more > BACKSTOP_LIMIT;

/** One summary of the run's 404s: counts, and whether a limit held them. */
export interface ClerkMissing {
  marked: number;
  erased: number;
  /** Confirmed 404s left as they are: erasing off, a limit, or no control. */
  held: number;
  /** More than 5 404s in the run: nobody marked or erased. */
  misconfigured: boolean;
  /** The limit across runs held every erasure. */
  tripped: boolean;
}

/**
 * The run's own look-ups, after the summaries': first the accounts whose
 * first 404 is 24 hours old (only while the backstop may erase them), then
 * those never asked, then the longest unasked, skipping anyone the run
 * already asked; then, if a 404 could be confirmed but nobody was found,
 * one control. Then the run's 404s are settled. Answers counts only.
 */
export async function checkAccounts(
  live: readonly string[],
  tally: ClerkTally,
  opts: { socle: SocleClient | null; now: Date; left: () => number; lookup?: Lookup },
): Promise<{
  checked: number;
  unavailable: number;
  clerkMissing?: ClerkMissing;
}> {
  const { now, left } = opts;
  const lookup = opts.lookup ?? accountAddressFor;
  await ensureChecksIndex();
  // The backstop's erasures over a day old no longer count.
  await backstopErasuresCollection.deleteMany({ at: { $lte: new Date(now.getTime() - DAY_MS) } });
  const checks = await loadChecks();
  // A confirmable 404 goes first only while it could be erased.
  const erasing = erasingOn() && !overLimit(await acrossRuns(now), 0);
  const first = (check: AccountCheck | undefined) => erasing && confirmable(check, now);
  const at = (check: AccountCheck | undefined) => check?.checkedAt?.getTime() ?? -Infinity;
  const due = live
    .filter((id) => !tally.asked.has(id))
    .map((id) => ({ id, check: checks.get(id) }))
    .filter(({ check }) => first(check) || stale(check, now))
    .sort((a, b) => {
      const ca = first(a.check);
      const cb = first(b.check);
      if (ca !== cb) return ca ? -1 : 1;
      return at(a.check) - at(b.check);
    })
    .slice(0, Math.max(0, Math.min(MAX_CHECKS_PER_RUN, CLERK_MISSING_TRIP - tally.missing.length)))
    .map(({ id }) => id);

  let checked = 0;
  let unavailable = 0;
  const ask = async (userId: string) => {
    if (left() < MIN_CALL_MS) return false;
    checked++;
    tally.asked.add(userId);
    let address: AccountAddress;
    try {
      address = await withTimeout(lookup(userId), Math.min(CLERK_TIMEOUT_MS, left()));
    } catch {
      unavailable++;
      return true;
    }
    if (address.kind === "gone") noteMissing(userId, tally);
    else await noteFound(userId, now, tally);
    return true;
  };

  for (const userId of due) if (!(await ask(userId))) break;

  // A 404 that could be confirmed, in a run that found nobody: one account
  // Clerk found before, the most recently, as the control.
  if (erasing && tally.found === 0 && tally.missing.some((id) => confirmable(checks.get(id), now))) {
    const control = live
      .filter((id) => !tally.asked.has(id) && checks.get(id)?.missingSince === undefined && checks.has(id))
      .sort((a, b) => at(checks.get(b)) - at(checks.get(a)))[0];
    if (control) await ask(control);
  }

  if (unavailable > 0) logNotifications("warn", "account_check_unavailable", { count: unavailable });
  const clerkMissing =
    tally.missing.length > 0 ? await settleMissing(tally, checks, opts.socle, now, left) : undefined;
  return { checked, unavailable, ...(clerkMissing ? { clerkMissing } : {}) };
}

/**
 * The run's 404s, once it knows how many. More than 5: nobody is marked or
 * erased, and one warning gives the count. Otherwise a first 404 marks the
 * account (missingSince). A 404 at least 24 hours after its mark is
 * confirmed, and erases the account, here and in Socle, unless:
 * - ACCOUNT_BACKSTOP_ERASE isn't "1": kept, and one line gives the counts;
 * - the limit across runs is passed, this run's marks and erasures
 *   included: kept, and one warning a run gives the counts;
 * - this run found nobody in Clerk: kept (one line, the count), and a later
 *   run with a success does it;
 * - the mark is no longer the one the run read at its start (stillMarked):
 *   left as it is now, uncounted.
 */
async function settleMissing(
  tally: ClerkTally,
  checks: Map<string, AccountCheck>,
  socle: SocleClient | null,
  now: Date,
  left: () => number,
): Promise<ClerkMissing> {
  const { missing, found } = tally;
  if (missing.length > CLERK_MISSING_TRIP) {
    logNotifications("warn", "account_check_misconfigured", { count: missing.length });
    return { marked: 0, erased: 0, held: 0, misconfigured: true, tripped: false };
  }
  let marked = 0;
  // Each with the mark the run read at its start.
  const confirmed: { userId: string; seen: Date }[] = [];
  for (const userId of missing) {
    try {
      // Already erased: the sweep takes care of anything left.
      if (await isErased(userId)) continue;
      const check = checks.get(userId);
      if (check?.missingSince === undefined) {
        await writeCheck(userId, { $set: { checkedAt: now, missingSince: now } });
        marked++;
      } else if (confirmable(check, now)) {
        confirmed.push({ userId, seen: check.missingSince });
      } else {
        await writeCheck(userId, { $set: { checkedAt: now } });
      }
    } catch (err) {
      logNotifications("error", "account_check_failed", { errorName: errorNameOf(err) });
    }
  }

  let erased = 0;
  let held = 0;
  let tripped = false;
  if (marked + confirmed.length > 0) {
    const across = await acrossRuns(now);
    if (!erasingOn()) {
      held = confirmed.length;
      logNotifications("info", "account_erasures_off", { held, marked: across.marked });
    } else if (overLimit(across, confirmed.length)) {
      held = confirmed.length;
      tripped = true;
      logNotifications("warn", "account_erasures_tripped", { held, ...across });
    } else if (found === 0 && confirmed.length > 0) {
      held = confirmed.length;
      logNotifications("warn", "account_erasures_held", { count: held });
    }
  }
  for (const { userId, seen } of confirmed) {
    try {
      if (held > 0) {
        // Kept as it is, and asked again at its weekly look-up.
        await writeCheck(userId, { $set: { checkedAt: now } });
        continue;
      }
      // Its mark cleared or renewed since the run read it: left as it is now.
      if (!(await stillMarked(userId, seen, now))) continue;
      // Counted first: an erasure that fails part-way is finished by the sweep.
      await backstopErasuresCollection.insertOne({ at: now });
      // EisenQ's part always; Socle's waits for the deletions' retries if
      // time is short.
      const time = left();
      await eraseAccount(userId, time >= MIN_CALL_MS ? socle : null, now, {
        timeoutMs: time,
        noClientReason: "out-of-time",
      });
      erased++;
    } catch (err) {
      logNotifications("error", "account_check_failed", { errorName: errorNameOf(err) });
    }
  }
  if (marked + erased + held > 0) logNotifications("info", "account_check_missing", { marked, erased, held });
  return { marked, erased, held, misconfigured: false, tripped };
}
