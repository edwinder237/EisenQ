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
| `backstopErasures` | Holds no ID: the time of each of the backstop's erasures, kept one day |

A new collection that holds a `userId` has to join `ON_ERASE` in the same change. Until it
does, the typecheck fails, and so does `src/server/account-erasure.test.ts`. That test also
reads every file in `src/`, and fails if any of them but `src/server/db/index.ts` opens a
collection.

## On Clerk's `user.deleted` event

`POST /api/webhooks/clerk` (`src/server/account-erasure.ts`, `eraseAccount`) runs in this order:

1. It checks Clerk's signature with `CLERK_WEBHOOK_SIGNING_SECRET`. Without the secret, the
   route answers 404.
2. It writes the tombstone, and puts the ID in `notificationDeletions`, Socle's deletions list.
3. It deletes every erased collection's documents for the ID.
4. It calls Socle's `POST /v1/notifications/recipients/delete`. Once Socle answers 204, the ID
   leaves `notificationDeletions`. Until then it waits there, and each cron run retries it.
5. It answers 200. It answers 500 only when EisenQ's own database failed, so Clerk sends the
   event again. If Clerk's retries never get through, the next cron run's sweep erases what's
   left (the tombstone is already there). Before it does, it puts the ID on Socle's list too, in
   case saving it there failed just after the tombstone, and its retries send Socle's delete.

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
  `src/server/account-erasure-writes.test.ts` parses every file in `src/` and checks each such
  write on its own: it fails on a new one without a guard before it in the same function, even
  in a file that already has one. Only writes to `accountDeletions`, `notificationDeletions`
  and `backstopErasures` are exempt.
- **The daily summary** checks just before each send, including a send with the day's kept
  counts. If a send reached Socle after the deletion, it puts the ID back on Socle's list.
- **Each cron run** first reads every account ID in the database once, and erases anything
  held under a tombstoned one. It puts that ID on Socle's deletions list first (an entry
  already waiting stays as it is), so Socle's delete is sent again. The log gets a count only
  (`account_erasure_swept`).

## The missed-event backstop

`src/server/account-backstop.ts`, run by the cron after the summaries, covers every account in
the database, not only those with the summary or the bell on:
- **How often:** each account is looked up in EisenQ's Clerk at least once every 7 days. A run
  asks up to 5, in this order: accounts whose first 404 is 24 hours old (only while the backstop
  may erase them), then accounts never asked, then the longest unasked. The summaries' own
  look-ups count too.
- **It erases only when `ACCOUNT_BACKSTOP_ERASE` is `1`.** Unset, or `0`, it only marks accounts
  Clerk answers 404 for, and logs counts (`account_erasures_off`). Ops sets it once the
  database's user IDs have been compared with Clerk's (below). Clerk's `user.deleted` event
  erases at once either way.
- **When an account is erased:** only when Clerk answered 404 twice, at least 24 hours apart.
  The same run must also have found someone else in Clerk. If none of its look-ups did, it asks
  one account Clerk found before, as a control. Just before it erases, the run checks that the
  first 404's mark is still the one it read when it started, with a conditional update. If a
  run overlapping it found the account and cleared the mark meanwhile, nothing is erased.
- **More than 5 404s in a run:** nobody is marked or erased (`account_check_misconfigured`).
  The backstop never asks more than that limit leaves room for, so it can't trip it on its own.
- **Its limit across runs:** if more than 3 accounts are marked, or the backstop would have
  erased more than 3 in the last 24 hours with this run's, every backstop erasure is held, and
  each run that marks or holds one logs one warning with the counts
  (`account_erasures_tripped`). That catches 404s spread over many runs, which the run's own
  limit can't see: IDs from another Clerk instance, for example. It holds until the marks are
  3 or fewer again; ops reports it to Marc, who decides about that data.
- **While erasing is off or held,** a confirmed 404 isn't asked again before its weekly
  look-up, so it doesn't crowd out everyone else's.
- **Where its state is kept:** `accountChecks`, as `checkedAt` and `missingSince`, one record
  per account: a unique index on `userId` (`userId_unique`), created on first use, keeps two
  runs at once from each creating one. Clerk finding an account clears the mark on every
  record it has, and one that has two counts as marked only if both are. Also
  `backstopErasures`, the time of each erasure, without an ID, for the 24-hour count. Each run
  deletes those over a day old.

Builds before #105 kept the first 404 in `userSettings.clerkMissingSince`. Nothing reads that
field now, so those marks start again.

### Before setting `ACCOUNT_BACKSTOP_ERASE=1` (ops, read-only)

Compare the user IDs in EisenQ's database with the users in EisenQ's production Clerk instance.
Post counts only on the issue, never an ID.
1. In Atlas, list the distinct `userId` values in `tasks`, `goals`, `checklistItems`,
   `maintenanceItems`, `userSettings`, `notificationStates` and `accountChecks`, as one set.
2. List the user IDs of EisenQ's Clerk production instance.
3. Count the IDs in the database that Clerk doesn't have. Once the backstop has run for a week
   with the variable unset, `account_erasures_off` gives its own count, as `marked`.
4. If each of them is an account that was deleted, and there are 3 or fewer, set
   `ACCOUNT_BACKSTOP_ERASE=1` in the `eisenq` Vercel project, Production, and redeploy. If any
   could come from another Clerk instance, or there are more, leave it unset and ask Marc.

## Logs

The logs hold counts and outcomes only, never a user ID, a tombstone, task text, a key or a
token.

| Event | Means |
| --- | --- |
| `account_erased` | The webhook erased an account: `outcome` is `erased`, or `pending` while Socle's part waits |
| `account_erase_failed` | EisenQ's database failed, so the webhook answered 500 and Clerk retries |
| `account_erasure_swept` | A cron run erased `count` documents that came back under a tombstoned ID |
| `account_tombstones_expired` | A cron run deleted `count` tombstones past their period |
| `account_check_missing` | The backstop `marked` first 404s, `erased` confirmed ones, and `held` confirmed ones it kept |
| `account_erasures_held` | A run found nobody in Clerk, so `count` confirmed 404s wait |
| `account_erasures_off` | `ACCOUNT_BACKSTOP_ERASE` isn't `1`, so the run's `held` confirmed 404s were kept. `marked` is every account marked now |
| `account_erasures_tripped` | The limit across runs held the run's `held` confirmed 404s: `marked` accounts are marked, and the backstop erased `erasedToday` in the last 24 hours |
| `account_check_misconfigured` | More than 5 404s in a run (`count`), so nobody was marked or erased |
| `account_checks_index_failed` | The unique index on `accountChecks.userId` couldn't be created (`errorName`), once per server instance. It's asked for again at the next write. If it's a duplicate-key error, ops reports it: two records for one account are left from before the index |
| `account_check_unavailable` | Clerk couldn't answer `count` look-ups. They're asked again at the next run |

## Still to record (ops, then eng)

`src/lib/data-retention.ts` holds three facts. Until all three are filled in, `/privacy` leaves
out its "Deleting your account" section, and a tombstone is kept 30 days:
- MongoDB Atlas's region for EisenQ's database, in English and French.
- The longest Atlas keeps a backup, in days.
- Whether Clerk's self-service account deletion is on.
