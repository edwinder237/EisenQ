import "server-only";
import { createHmac, hkdfSync } from "node:crypto";
import type { Collection } from "mongodb";
import { env } from "~/env";
import { accountDeletionsCollection, collectionsByName } from "~/server/db";
import type { CollectionName } from "~/server/db/schema";
import { deleteAtSocle } from "~/server/notification-deletion";
import type { CallOptions, SocleClient } from "~/server/socle";

// Deleting an EisenQ account erases all of its EisenQ data (Marc's decision,
// 2026-11-28; legal's rule, edwinder237/socle,
// docs/privacy/eisenq-account-deletion.md). Erase means deleteMany({ userId })
// in every collection that holds one: task text is free text that can name
// the person and other people, so stripping the ID wouldn't anonymize it.
//
// The order (the rule's point 5.1): Clerk's signature is checked by the
// webhook first; then the tombstone is written, every collection's documents
// for the ID are deleted, and Socle is called. A failure of EisenQ's own
// database throws, so the webhook answers 500 and Clerk sends the event again.
// Every step can run again: a repeated event, an unknown ID or a run after a
// partial failure end in the same state.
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
  // The raw ID, only while Socle's delete waits for its 204.
  notificationDeletions: "kept until Socle confirms",
  // Holds no user ID: a keyed hash and a date.
  accountDeletions: "the tombstone",
} as const satisfies Record<CollectionName, "erase" | "kept until Socle confirms" | "the tombstone">;

const ERASED = (Object.keys(ON_ERASE) as CollectionName[])
  .filter((name) => ON_ERASE[name] === "erase")
  .map((name) => collectionsByName[name] as unknown as Collection<{ userId?: string }>);

/**
 * How long a tombstone stays (the rule's table): 30 days, or as long as the
 * database's backups are kept if that's longer. Atlas's backup policy isn't
 * recorded yet; when ops records one longer than 30 days, this rises to it,
 * and so does the privacy notice.
 */
export const TOMBSTONE_DAYS = 30;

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

/** The tombstone, once: a repeated event keeps the first day. */
async function writeTombstone(userId: string, now: Date) {
  await accountDeletionsCollection.updateOne(
    { _id: tombstoneId(userId) },
    { $setOnInsert: { deletedOn: now.toISOString().slice(0, 10) } },
    { upsert: true },
  );
}

/** Deletes every document that holds the ID, in every collection ON_ERASE erases. Returns how many. */
export async function eraseDocuments(userId: string): Promise<number> {
  let erased = 0;
  for (const collection of ERASED) erased += (await collection.deleteMany({ userId })).deletedCount;
  return erased;
}

/**
 * Erases a deleted account: the tombstone, then every collection, then
 * Socle. "erased" once Socle confirmed too; "pending" while the daily job
 * still has to retry Socle (EisenQ's own data is gone either way). Throws
 * only when EisenQ's own database fails.
 */
export async function eraseAccount(
  userId: string,
  socle: SocleClient | null,
  now = new Date(),
  call: CallOptions & { noClientReason?: string } = {},
): Promise<"erased" | "pending"> {
  await writeTombstone(userId, now);
  await eraseDocuments(userId);
  return (await deleteAtSocle(userId, socle, now, call)) === "deleted" ? "erased" : "pending";
}
