import "server-only";
import { createHmac, hkdfSync } from "node:crypto";
import type { Collection } from "mongodb";
import { env } from "~/env";
import { tombstoneDays } from "~/lib/data-retention";
import { accountDeletionsCollection, collectionsByName } from "~/server/db";
import type { CollectionName } from "~/server/db/schema";
import { RECIPIENT_ID, logNotifications } from "~/server/notification-access";
import { deleteAtSocle, queueDeletion } from "~/server/notification-deletion";
import type { CallOptions, SocleClient } from "~/server/socle";

// Deleting an EisenQ account erases all of its EisenQ data (Marc's decision,
// 2026-11-28; legal's rule, edwinder237/socle,
// docs/privacy/eisenq-account-deletion.md). Erase means deleteMany({ userId })
// in every collection that holds one: task text is free text that can name
// the person and other people, so stripping the ID wouldn't anonymize it.
//
// The order (the rule's point 5.1): Clerk's signature is checked by the
// webhook first; then the tombstone is written and Socle's delete is queued
// (notificationDeletions), every collection's documents for the ID are
// deleted, and Socle is called. A failure of EisenQ's own database throws, so
// the webhook answers 500 and Clerk sends the event again; should Clerk never
// get through, the cron's sweep queues Socle's delete (again, if it was
// queued already) and erases what's left, and its retries send Socle's delete.
// Every step can run again: a repeated event, an unknown ID or a run after a
// partial failure end in the same state.
//
// Nothing comes back (point 5.3): every path that can create a document for
// a person refuses a tombstoned ID. Clerk-session routes take the ID from
// sessionUserId() (~/server/session.ts); MCP, capture and the cron check
// isErased(); and each insert or upsert that holds a userId calls
// refuseErased() just before it writes, for a request already under way when
// the account went. Each cron run also sweeps (sweepErased): anything that
// came back under a tombstoned ID is erased again.
//
// Nothing about the person is logged: counts and outcomes only.

/**
 * What an account's erasure does to each collection. Every name in
 * `collections` must be here (the typecheck), and the test seeds each one and
 * checks that nothing with the ID is left.
 */
export const ON_ERASE = {
  tasks: "erase",
  goals: "erase",
  checklistItems: "erase",
  maintenanceItems: "erase",
  // The whole document: keys, tokens, iCal URLs, capture token hashes, AI
  // connector apps and activity, notification settings and records.
  userSettings: "erase",
  notificationStates: "erase",
  // The backstop's record of Clerk's answers.
  accountChecks: "erase",
  // The raw ID, only while Socle's delete waits for its 204.
  notificationDeletions: "kept until Socle confirms",
  // Holds no user ID: a keyed hash and a date.
  accountDeletions: "the tombstone",
  // The time of each of the backstop's erasures in the last day, without an ID.
  backstopErasures: "holds no user ID",
} as const satisfies Record<
  CollectionName,
  "erase" | "kept until Socle confirms" | "the tombstone" | "holds no user ID"
>;

const ERASED = (Object.keys(ON_ERASE) as CollectionName[])
  .filter((name) => ON_ERASE[name] === "erase")
  .map((name) => collectionsByName[name] as unknown as Collection<{ userId?: string }>);

/**
 * How long a tombstone stays (the rule's table): 30 days, or as long as the
 * database's backups are kept if that's longer. Atlas's backup policy isn't
 * recorded yet; once ops records it in ~/lib/data-retention.ts, this follows,
 * and so does the privacy notice.
 */
const TOMBSTONE_DAYS = tombstoneDays();

// The tombstone's key: HKDF-SHA-256 from SETTINGS_ENCRYPTION_KEY with a label
// of its own, so no new secret is needed and the key is never used to
// encrypt anything. If SETTINGS_ENCRYPTION_KEY is ever rotated, the
// tombstones still in their 30 days stop matching.
let tombstoneKey: Buffer | undefined;

function keyForTombstones(): Buffer {
  tombstoneKey ??= Buffer.from(
    hkdfSync(
      "sha256",
      Buffer.from(env.SETTINGS_ENCRYPTION_KEY, "hex"),
      Buffer.alloc(0),
      "eisenq account tombstone v1",
      32,
    ),
  );
  return tombstoneKey;
}

/** The tombstone's ID for an account: HMAC-SHA-256 of its user ID, hex. */
export function tombstoneId(userId: string): string {
  return createHmac("sha256", keyForTombstones()).update(userId, "utf8").digest("hex");
}

/** Whether the account was deleted: it has a tombstone. */
export async function isErased(userId: string): Promise<boolean> {
  return (
    (await accountDeletionsCollection.findOne(
      { _id: tombstoneId(userId) },
      { projection: { _id: 1 } },
    )) !== null
  );
}

/** Thrown by refuseErased(): the account was deleted, so nothing may be written for it. */
export class AccountErased extends Error {
  override name = "AccountErased";
  constructor() {
    super("This account was deleted.");
  }
}

/**
 * For every path that creates a document for a person (an insert, or an
 * upsert that sets userId): throws AccountErased for a deleted account's ID.
 */
export async function refuseErased(userId: string): Promise<void> {
  if (await isErased(userId)) throw new AccountErased();
}

/** The tombstone, once: a repeated event keeps the first day. */
async function writeTombstone(userId: string, now: Date) {
  await accountDeletionsCollection.updateOne(
    { _id: tombstoneId(userId) },
    { $setOnInsert: { deletedOn: now.toISOString().slice(0, 10) } },
    { upsert: true },
  );
}

/**
 * Throws unless it's one account's ID, in Clerk's form (RECIPIENT_ID). In a
 * filter, undefined matches every document without a userId, and an object
 * is a query ({ $ne: null } matches everyone's).
 */
function assertUserId(userId: unknown): asserts userId is string {
  if (typeof userId !== "string" || !RECIPIENT_ID.test(userId)) throw new TypeError("Not a user ID");
}

/** Deletes every document that holds the ID, in every collection ON_ERASE erases. Returns how many. */
export async function eraseDocuments(userId: string): Promise<number> {
  assertUserId(userId);
  let erased = 0;
  for (const collection of ERASED) erased += (await collection.deleteMany({ userId })).deletedCount;
  return erased;
}

/**
 * Erases a deleted account: the tombstone and Socle's delete queued, then
 * every collection, then Socle. "erased" once Socle confirmed too; "pending" while the daily job
 * still has to retry Socle (EisenQ's own data is gone either way). Throws
 * only when EisenQ's own database fails.
 */
export async function eraseAccount(
  userId: string,
  socle: SocleClient | null,
  now = new Date(),
  call: CallOptions & { noClientReason?: string } = {},
): Promise<"erased" | "pending"> {
  assertUserId(userId);
  await writeTombstone(userId, now);
  // Owed from here on, whatever happens next: the daily job retries it.
  await queueDeletion(userId, now);
  await eraseDocuments(userId);
  return (await deleteAtSocle(userId, socle, now, call)) === "deleted" ? "erased" : "pending";
}

const DAY_MS = 86_400_000;

/**
 * Each cron run's sweep (the rule's point 5.4):
 * - tombstones older than TOMBSTONE_DAYS are deleted;
 * - every account ID still in the database is read once, and anything held
 *   under a tombstoned one (a write that was under way when the account
 *   went, or an erasure that failed part-way) is erased again, with a count
 *   in the log if there was any. Socle's delete is queued for it first
 *   (queueDeletion leaves one already waiting as it is), so it's owed even if
 *   eraseAccount failed to queue it; the daily job sends it.
 * Answers the accounts that remain, for the backstop, and the counts.
 */
export async function sweepErased(now = new Date()): Promise<{ live: string[]; swept: number; expired: number }> {
  const oldest = new Date(now.getTime() - TOMBSTONE_DAYS * DAY_MS).toISOString().slice(0, 10);
  const { deletedCount: expired } = await accountDeletionsCollection.deleteMany({ deletedOn: { $lt: oldest } });
  if (expired > 0) logNotifications("info", "account_tombstones_expired", { count: expired });

  const ids = new Set<string>();
  for (const collection of ERASED)
    for (const id of await collection.distinct("userId"))
      if (typeof id === "string" && id !== "") ids.add(id);
  const byTombstone = new Map([...ids].map((id) => [tombstoneId(id), id]));
  const tombstoned =
    byTombstone.size === 0
      ? []
      : await accountDeletionsCollection
          .find({ _id: { $in: [...byTombstone.keys()] } }, { projection: { _id: 1 } })
          .toArray();
  let swept = 0;
  for (const { _id } of tombstoned) {
    const userId = byTombstone.get(_id)!;
    // Socle's delete first, as eraseAccount queues it: should saving it there
    // have failed after the tombstone, and Clerk never got through, it's
    // queued here, and the documents go only once it is.
    await queueDeletion(userId, now);
    swept += await eraseDocuments(userId);
    byTombstone.delete(_id);
  }
  if (swept > 0) logNotifications("warn", "account_erasure_swept", { count: swept });
  return { live: [...byTombstone.values()], swept, expired };
}
