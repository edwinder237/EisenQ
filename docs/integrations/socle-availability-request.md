# What EisenQ sends Socle: its request for a sign-in client

**Sent, in its first version.** Socle's main session opened edwinder237/socle#297 on
2026-12-08 with this file's text as it stood at commit `a8c2e47`. Socle's legal reviewed
that version there: approve with conditions E1 to E8
([where the beta stands on each](socle-availability.md#legals-conditions-and-where-the-beta-stands)).

**The text below is newer than what was sent.** It describes the beta as built, which is
different in three rows: what it does, what it keeps and how it deletes. Socle has these
changes only as Marc passed them on. Nothing here holds a secret, a token or a real person's details.

The plan behind it: [`socle-availability.md`](socle-availability.md). The privacy note:
[`../privacy/socle-availability.md`](../privacy/socle-availability.md).

## The request

| What | EisenQ's answer |
| --- | --- |
| **The app, and what it does with availability** | EisenQ, a to-do list on the web (an Eisenhower matrix), with its own server. For its owner's account only, it registers him as one person with his time zone (only if Socle doesn't have him yet), connects up to 2 of his own Google calendars as calendar sources through Socle's connect link, and asks "is this one free?" (query 1) to show him when he's free. It pushes no blocks and uses no groups, roles, things, overrides or free-now |
| **Its Socle name** | `eisenq` |
| **Its redirect URI** | `https://www.eisenq.app/api/socle/callback` (Production only. No Preview or local address) |
| **Public or confidential** | Confidential: EisenQ has its own server, which makes every call. The secret stays in 1Password and Vercel. PKCE on every sign-in as well. It uses Availability's own routes, not MCP |
| **The scopes** | `availability:read` (read the person and the sources, ask the question), `availability:write` (register the person and the sources, delete them), `availability:calendars` (register a calendar source, ask for the connect link), and `offline_access` for a refresh token. Nothing else |
| **Where it runs, what it keeps, its logs, any AI use** | **Runs** on EisenQ's server on Vercel. The browser never calls Socle. **Keeps,** for that one account: the person's access and refresh tokens from Socle's sign-in, as one encrypted value. The person's ID is a server setting, not in the database. It keeps no calendar data, no busy or free time, no answer, no connect link and no Google account address. **Logs** the status, the problem's type and the request ID only. **AI:** none. An answer never goes to EisenQ's assistant, its AI connectors (MCP), a notification, an export or analytics |
| **How it deletes a contact's availability** | EisenQ has no contacts and deletes none. "Remove my availability from Socle" deletes the one person with `DELETE /people/{id}`, after a confirmation, on the owner's own press only. "Disconnect" on a calendar deletes that source (`DELETE …/sources/{sourceId}`). "Disconnect Socle" deletes both calendar sources, then revokes the refresh token at Socle's sign-in and deletes EisenQ's tokens. Deleting the EisenQ account erases the tokens and doesn't call Socle: the owner removes his availability and disconnects Socle first |

What EisenQ expects back: its client ID and secret, set by Marc in Vercel and 1Password as
`SOCLE_OAUTH_CLIENT_ID` and `SOCLE_OAUTH_CLIENT_SECRET` (never in a chat, an issue or a log),
and word that its line in Socle's code is deployed.

## Where the guide and the contract differ

The guide asks apps to say so. Both were read on 2026-12-08: the guide at commit `8a21279`,
the contract with SHA-256 `e854fd78…a5529e`.

1. **The contract names a schema it doesn't define.** `POST …/sources/{sourceId}/connect`
   takes `#/components/schemas/AvailabilityConnectRequest`, for people and for things, and
   `components.schemas` has no such entry. EisenQ's client follows the guide: `expectedEmail`,
   and `returnUrl` when there's one.
2. **The contract lists a 429 the guide doesn't.** Every route can answer 429, "too many
   refused credentials from this address recently", with `Retry-After`. The guide's Errors
   table has no 429. EisenQ's client reports it and doesn't try again.

## Questions for Socle's owner

1. **Which ID stands for the person?** Answered by the owner on edwinder237/socle#304: his
   own Contacts person ID, kept as the server setting `SOCLE_OWNER_PERSON_ID`. EisenQ never
   calls Contacts: it only holds and sends the ID. Legal's two terms apply: he enters it
   himself, never through a chat, an issue or a log, and if he deletes that contact he
   removes his availability the same day. The made-up first try uses a random ID.
2. **No group.** The guide's checklist puts a made-up person in a group. Query 1 needs none,
   so EisenQ plans to make none. Is that fine for the check?
3. **The same name twice.** EisenQ's notifications key may already go by `eisenq`. If a
   sign-in client can't share it, EisenQ takes `eisenq-web`.
4. **When Socle can't be reached as an EisenQ account is deleted.** Answered by legal on
   edwinder237/socle#297: acceptable while the owner is the only person, if he removes his
   availability in EisenQ first. In the beta the deletion doesn't call Socle at all yet, so
   that press is what removes it.

## What EisenQ follows, from the guide's rules

- Made-up people only, until Socle's owner says otherwise. No real contact ID in a test, a
  fixture, an issue, a log or a Claude session.
- Calendars: the owner's own Google accounts only, each signed in by him, and only after his
  yes to real use.
- Neutral IDs: the sources are `calendar-1` and `calendar-2`, the person's type is `person`.
- No timers: a call when the app is opened or someone acts, and a refresh hourly at most.
- The connect link only to the signed-in person, in the app.
- PKCE on every sign-in. Tokens never in a file, a log, an error report, an issue or a chat.
