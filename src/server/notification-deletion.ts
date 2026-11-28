import "server-only";
import { notificationDeletionsCollection } from "~/server/db";
import { logNotifications } from "~/server/notification-access";
import type { CallOptions, SocleClient } from "~/server/socle";

// Socle's part of a deleted account's erasure (legal's rules, edwinder237/socle,
// docs/privacy/eisenq-notifications-deletion.md and
// docs/privacy/eisenq-account-deletion.md). EisenQ's own part is
// eraseAccount() in ~/server/account-erasure.ts, which calls deleteAtSocle
// once EisenQ's data is gone:
// - Socle deletes its stored choices and everything at delivery
//   (POST /v1/notifications/recipients/delete).
// - If Socle doesn't confirm, only the user ID waits in notificationDeletions,
//   and the daily job retries it each run until Socle answers 204.
// Nothing about the person is logged.

export const MAX_DELETIONS_PER_RUN = 20;

/**
 * Puts the person on the deletions list as their tombstone is written, before
 * EisenQ's own part runs. If that part (or this) fails and Clerk's retries
 * never get through, the cron's sweep calls this too before it erases what's
 * left, and the daily job still sends Socle's delete. A first entry has no
 * attempt yet; one already waiting is left as it is. deleteAtSocle, tried
 * straight after, takes it off once Socle confirms.
 */
export async function queueDeletion(userId: string, now: Date) {
  await notificationDeletionsCollection.updateOne(
    { userId },
    { $setOnInsert: { userId, since: now, attempts: 0 } },
    { upsert: true },
  );
}

/**
 * Puts the person on the deletions list (again), for the daily job to send
 * Socle's delete: after a failure, or after an event that reached Socle once
 * its delete had already run.
 */
export async function requeueDeletion(userId: string, now: Date) {
  await keepPending(userId, now);
}

async function keepPending(userId: string, now: Date) {
  await notificationDeletionsCollection.updateOne(
    { userId },
    {
      $setOnInsert: { userId, since: now },
      $set: { lastTriedAt: now },
      $inc: { attempts: 1 },
    },
    { upsert: true },
  );
}

/**
 * Socle's delete for the person: "deleted" once Socle confirmed; "pending"
 * while the daily job still has to retry it. With no Socle client (not set
 * up, or no time left in a run), it's pending straight away.
 */
export async function deleteAtSocle(
  userId: string,
  socle: SocleClient | null,
  now = new Date(),
  call: CallOptions & { noClientReason?: string } = {},
): Promise<"deleted" | "pending"> {
  const result = socle
    ? await socle.deleteRecipient(userId, { ...(call.timeoutMs !== undefined ? { timeoutMs: call.timeoutMs } : {}) })
    : null;
  if (result?.kind === "deleted") {
    await notificationDeletionsCollection.deleteMany({ userId });
    return "deleted";
  }
  if (result?.kind === "problem")
    logNotifications("warn", "notification_deletion_pending", {
      status: result.status,
    });
  else
    logNotifications("warn", "notification_deletion_pending", {
      unreachable: result?.reason ?? call.noClientReason ?? "not-configured",
    });
  await keepPending(userId, now);
  return "pending";
}

/**
 * The daily job's retries, the longest untried first, so an ID Socle keeps
 * refusing moves to the back instead of blocking the others.
 * - Socle confirms (204): done, and the ID goes.
 * - Socle refuses this one ID (a 4xx): it stays, and the next is tried.
 * - Socle is down or busy (a 5xx, a 429, or unreachable): it stays, and the
 *   rest wait for the next run, whose time is the summaries'.
 */
export async function retryPendingDeletions(
  socle: SocleClient,
  now = new Date(),
  opts: { max?: number; left?: () => number } = {},
): Promise<{ done: number; pending: number }> {
  const max = opts.max ?? MAX_DELETIONS_PER_RUN;
  // The time this part of the run may still use; each call gets no more.
  const left = opts.left ?? (() => Infinity);
  const waiting = await notificationDeletionsCollection
    .find({})
    .sort({ lastTriedAt: 1 })
    .limit(max)
    .toArray();
  let done = 0;
  for (const { userId } of waiting) {
    if (left() < 500) break;
    const result = await socle.deleteRecipient(userId, { timeoutMs: left() });
    if (result.kind === "deleted") {
      await notificationDeletionsCollection.deleteMany({ userId });
      done++;
      continue;
    }
    await keepPending(userId, now);
    if (result.kind === "unreachable" || result.status >= 500 || result.status === 429) break;
    logNotifications("warn", "notification_deletion_refused", { status: result.status });
  }
  const pending =
    waiting.length === 0
      ? 0
      : await notificationDeletionsCollection.countDocuments({});
  return { done, pending };
}
