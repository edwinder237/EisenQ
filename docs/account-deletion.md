# Deleting an account

Deleting an EisenQ account erases all of its EisenQ data. Marc decided this on 2026-11-28, and
legal wrote the rule: edwinder237/socle, `docs/privacy/eisenq-account-deletion.md` (#105).
"Erase" means `deleteMany({ userId })`. Removing the ID and keeping the rest isn't enough,
because task text is free text that can name the person and other people.

## What's erased

`ON_ERASE` in `src/server/account-erasure.ts` lists every collection in
`src/server/db/schema.ts`:

| Collection | On deletion |
| --- | --- |
| `tasks`, `goals`, `checklistItems`, `maintenanceItems`, `notificationStates` | Erased |
| `userSettings` | The whole document is erased: keys, tokens, iCal URLs, capture token hashes, AI connector apps and activity, and notification settings and records |
| `accountChecks` | Erased (the backstop's record, below) |
| `notificationDeletions` | The raw ID, kept only until Socle answers 204 |
| `accountDeletions` | The tombstone, which holds no ID |

A new collection that holds a `userId` has to join `ON_ERASE` in the same change. Until it
does, the typecheck fails, and so does `src/server/account-erasure.test.ts`.

## On Clerk's `user.deleted` event

`POST /api/webhooks/clerk` (`src/server/account-erasure.ts`, `eraseAccount`) runs in this order:

1. It checks Clerk's signature with `CLERK_WEBHOOK_SIGNING_SECRET`. Without the secret, the
   route answers 404.
2. It writes the tombstone.
3. It deletes every erased collection's documents for the ID.
4. It calls Socle's `POST /v1/notifications/recipients/delete`. If Socle doesn't answer 204,
   the ID waits in `notificationDeletions`, and each cron run retries it.
5. It answers 200. It answers 500 only when EisenQ's own database failed, so Clerk sends the
   event again.

Running it again is always safe: a repeated event, an unknown ID, or a retry after a partial
failure all end in the same state. No email is sent, because keeping the address to confirm
would go against the deletion.

## The tombstone

The tombstone lives in its own collection, `accountDeletions`, as `{ _id, deletedOn }`:
- `_id` is the HMAC-SHA-256 of the user ID, hex.
- `deletedOn` is the UTC date.

Its key comes from `SETTINGS_ENCRYPTION_KEY` through HKDF-SHA-256, with a label of its own, so
it needs no new variable. If `SETTINGS_ENCRYPTION_KEY` is ever rotated, the tombstones still
inside their period stop matching.

Each cron run deletes tombstones older than `tombstoneDays()` (`src/lib/data-retention.ts`).
That's 30 days, or as long as the database's backups if that's longer.

## Nothing comes back

Every path that can create a document for a person refuses a tombstoned ID:
- **Clerk-session routes** take the ID from `sessionUserId()` (`src/server/session.ts`), which
  answers null for a tombstoned account, so the route answers 401. No API route calls
  `auth()` directly.
- **MCP** answers 401. Whether Clerk revokes an app's OAuth tokens when a user is deleted is
  unverified.
- **The capture extension:** its token stops working once its hash is erased, and the capture
  route checks again before it inserts.
- **Every insert, and every upsert that sets `userId`,** calls `refuseErased()` just before it
  writes. This catches a request that was already under way when the account went.
  `src/server/account-erasure-writes.test.ts` fails on a new one that doesn't.
- **The daily summary** checks just before each send, including a send with the day's kept
  counts. If a send reached Socle after the deletion, it puts the ID back on Socle's list.
- **Each cron run** first reads every account ID in the database once, and erases anything
  held under a tombstoned one. The log gets a count only (`account_erasure_swept`).

## The missed-event backstop

`src/server/account-backstop.ts`, run by the cron after the summaries, covers every account in
the database, not only those with the summary or the bell on:
- **How often:** each account is looked up in EisenQ's Clerk at least once every 7 days. A run
  asks up to 5, in this order: accounts whose first 404 is 24 hours old, then accounts never
  asked, then the longest unasked. The summaries' own look-ups count too.
- **When an account is erased:** only when Clerk answered 404 twice, at least 24 hours apart.
  The same run must also have found someone else in Clerk. If none of its look-ups did, it asks
  one account Clerk found before, as a control.
- **More than 5 404s in a run:** nobody is marked or erased (`account_check_misconfigured`).
  The backstop never asks more than that limit leaves room for, so it can't trip it on its own.
- **Where its state is kept:** `accountChecks`, as `checkedAt` and `missingSince`.

Builds before #105 kept the first 404 in `userSettings.clerkMissingSince`. Nothing reads that
field now, so those marks start again.

## Logs

The logs hold counts and outcomes only, never a user ID, a tombstone, task text, a key or a
token.

| Event | Means |
| --- | --- |
| `account_erased` | The webhook erased an account: `outcome` is `erased`, or `pending` while Socle's part waits |
| `account_erase_failed` | EisenQ's database failed, so the webhook answered 500 and Clerk retries |
| `account_erasure_swept` | A cron run erased `count` documents that came back under a tombstoned ID |
| `account_tombstones_expired` | A cron run deleted `count` tombstones past their period |
| `account_check_missing` | The backstop `marked` first 404s and `erased` confirmed ones |
| `account_erasures_held` | A run found nobody in Clerk, so `count` confirmed 404s wait |
| `account_check_misconfigured` | More than 5 404s in a run (`count`), so nobody was marked or erased |
| `account_check_unavailable` | Clerk couldn't answer `count` look-ups. They're asked again at the next run |

## Still to record (ops, then eng)

`src/lib/data-retention.ts` holds three facts. Until all three are filled in, `/privacy` leaves
out its "Deleting your account" section, and a tombstone is kept 30 days:
- MongoDB Atlas's region for EisenQ's database, in English and French.
- The longest Atlas keeps a backup, in days.
- Whether Clerk's self-service account deletion is on.
