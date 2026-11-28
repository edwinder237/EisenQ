// What EisenQ keeps after an account is deleted depends on three facts that
// ops records (edwinder237/socle, docs/operations.md; legal's rule,
// docs/privacy/eisenq-account-deletion.md, sections 2 and 6). They fill the
// privacy notice's "Deleting your account" section (~/lib/privacy-notice.ts)
// and set how long a tombstone is kept (~/server/account-erasure.ts).
//
// Until all three are recorded, /privacy leaves that section out rather than
// publish a guess, and a tombstone is kept 30 days. None of them is personal
// or secret.

export interface RetentionFacts {
  /** MongoDB Atlas's region for EisenQ's database, as the notice names it. */
  backupRegion: { en: string; fr: string } | null;
  /** The longest Atlas keeps a backup of EisenQ's database, in days. */
  backupDays: number | null;
  /** Whether Clerk lets people delete their own account in their account settings. */
  selfDeletion: boolean | null;
}

export const RETENTION_FACTS: RetentionFacts = {
  backupRegion: null,
  backupDays: null,
  selfDeletion: null,
};

/**
 * How long a deleted account's tombstone is kept: 30 days, or as long as the
 * database's backups if that's longer, so a restored backup can be erased
 * again (legal's rule, section 1).
 */
export function tombstoneDays(facts: RetentionFacts = RETENTION_FACTS): number {
  return Math.max(30, facts.backupDays ?? 0);
}
