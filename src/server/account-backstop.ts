import "server-only";
import { eraseAccount, isErased } from "~/server/account-erasure";
import { accountChecksCollection } from "~/server/db";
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
// - Clerk answered 404 twice, at least 24 hours apart;
// - the same run also found someone else in Clerk (when none of the run's
//   own look-ups did, it looks up one more account that Clerk found before,
//   as a control);
// - the run saw at most 5 404s. More looks like a Clerk key for the wrong
//   instance, not deletions: nobody is marked or erased.
// Each account's state is in accountChecks, which is erased with the account.
// Logs hold counts only. No email is sent.

const HOUR_MS = 60 * 60_000;
export const CHECK_EVERY_MS = 7 * 24 * HOUR_MS;
export const CLERK_MISSING_CONFIRM_MS = 24 * HOUR_MS;
export const CLERK_MISSING_TRIP = 5;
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

/** Clerk found the account: any earlier 404 was a blip, and it's checked for the week. */
export async function noteFound(userId: string, now: Date, tally: ClerkTally) {
  tally.found++;
  tally.asked.add(userId);
  if (await isErased(userId)) return;
  await accountChecksCollection.updateOne(
    { userId },
    { $set: { checkedAt: now }, $unset: { missingSince: "" }, $setOnInsert: { userId } },
    { upsert: true },
  );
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

/**
 * The run's own look-ups, after the summaries': first the accounts whose
 * first 404 is 24 hours old, then those never asked, then the longest
 * unasked, skipping anyone the run already asked; then, if a 404 could be
 * confirmed but nobody was found, one control. Then the run's 404s are
 * settled. Answers counts only.
 */
export async function checkAccounts(
  live: readonly string[],
  tally: ClerkTally,
  opts: { socle: SocleClient | null; now: Date; left: () => number; lookup?: Lookup },
): Promise<{
  checked: number;
  unavailable: number;
  clerkMissing?: { marked: number; erased: number; misconfigured: boolean };
}> {
  const { now, left } = opts;
  const lookup = opts.lookup ?? accountAddressFor;
  const checks = new Map(
    (await accountChecksCollection.find({}).toArray()).map((c) => [c.userId, c]),
  );
  const at = (check: AccountCheck | undefined) => check?.checkedAt?.getTime() ?? -Infinity;
  const due = live
    .filter((id) => !tally.asked.has(id))
    .map((id) => ({ id, check: checks.get(id) }))
    .filter(({ check }) => confirmable(check, now) || stale(check, now))
    .sort((a, b) => {
      const ca = confirmable(a.check, now);
      const cb = confirmable(b.check, now);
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
  if (tally.found === 0 && tally.missing.some((id) => confirmable(checks.get(id), now))) {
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
 * account (missingSince), and a 404 at least 24 hours after its mark erases
 * it, here and in Socle, but only if this run also found someone in Clerk.
 * If it found nobody, the marks stay, nobody is erased (one line, the count),
 * and a later run with a success does it.
 */
async function settleMissing(
  tally: ClerkTally,
  checks: Map<string, AccountCheck>,
  socle: SocleClient | null,
  now: Date,
  left: () => number,
): Promise<{ marked: number; erased: number; misconfigured: boolean }> {
  const { missing, found } = tally;
  if (missing.length > CLERK_MISSING_TRIP) {
    logNotifications("warn", "account_check_misconfigured", { count: missing.length });
    return { marked: 0, erased: 0, misconfigured: true };
  }
  const held = found === 0 ? missing.filter((id) => confirmable(checks.get(id), now)).length : 0;
  if (held > 0) logNotifications("warn", "account_erasures_held", { count: held });
  let marked = 0;
  let erased = 0;
  for (const userId of missing) {
    try {
      // Already erased: the sweep takes care of anything left.
      if (await isErased(userId)) continue;
      const check = checks.get(userId);
      if (check?.missingSince === undefined) {
        await accountChecksCollection.updateOne(
          { userId },
          { $set: { checkedAt: now, missingSince: now }, $setOnInsert: { userId } },
          { upsert: true },
        );
        marked++;
      } else if (found > 0 && confirmable(check, now)) {
        // EisenQ's part always; Socle's waits for the deletions' retries if
        // time is short.
        const time = left();
        await eraseAccount(userId, time >= MIN_CALL_MS ? socle : null, now, {
          timeoutMs: time,
          noClientReason: "out-of-time",
        });
        erased++;
      } else {
        await accountChecksCollection.updateOne({ userId }, { $set: { checkedAt: now } });
      }
    } catch (err) {
      logNotifications("error", "account_check_failed", { errorName: errorNameOf(err) });
    }
  }
  if (marked + erased > 0) logNotifications("info", "account_check_missing", { marked, erased });
  return { marked, erased, misconfigured: false };
}
