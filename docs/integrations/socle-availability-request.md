# What EisenQ sends Socle: its request for a sign-in client

**Not sent yet.** This is the text for EisenQ's issue in Socle's repository, labelled
`needs-legal`, filled in as the guide's section "What to send Socle" asks. Marc approved
EisenQ's privacy note. It goes once Marc says go. All of it is public: it holds no secret,
no token and no real person's details.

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
| **Where it runs, what it keeps, its logs, any AI use** | **Runs** on EisenQ's server on Vercel. The browser never calls Socle. **Keeps,** for that one account: the person's Socle refresh token, encrypted. The person's ID is a server setting, not in the database. It keeps no calendar data, no busy or free time, no answer, no connect link and no Google account address. **Logs** the status, the problem's type and the request ID only. **AI:** none. An answer never goes to EisenQ's assistant, its AI connectors (MCP), a notification, an export or analytics |
| **How it deletes a contact's availability** | EisenQ has no contacts and deletes none. "Disconnect" on a calendar deletes that source (`DELETE …/sources/{sourceId}`). "Disconnect Socle" and deleting the EisenQ account delete EisenQ's token. In the beta EisenQ never deletes the person: he is the owner's own Contacts person, so that stays with the owner, in Socle |

What EisenQ expects back: its client ID, and word that its line in Socle's code is deployed.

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

1. **Which ID stands for the person?** Answered by the owner: his own Contacts person ID,
   kept as the server setting `SOCLE_OWNER_PERSON_ID`. EisenQ has no Contacts scope and
   asks for none.
2. **No group.** The guide's checklist puts a made-up person in a group. Query 1 needs none,
   so EisenQ plans to make none. Is that fine for the check?
3. **The same name twice.** EisenQ's notifications key may already go by `eisenq`. If a
   sign-in client can't share it, EisenQ takes `eisenq-web`.
4. **Calendars left connected.** "Disconnect Socle" and deleting the EisenQ account delete
   EisenQ's token and nothing in Socle. A calendar still connected stays read until the
   owner disconnects it, in EisenQ first or in Socle. EisenQ says so before he confirms.
   Is that acceptable while the owner is the only person?

## What EisenQ follows, from the guide's rules

- Made-up people only, until Socle's owner says otherwise. No real contact ID in a test, a
  fixture, an issue, a log or a Claude session.
- Calendars: the owner's own Google accounts only, each signed in by him, and only after his
  yes to real use.
- Neutral IDs: the sources are `calendar-1` and `calendar-2`, the person's type is `person`.
- No timers: a call when the app is opened or someone acts, and a refresh hourly at most.
- The connect link only to the signed-in person, in the app.
- PKCE on every sign-in. Tokens never in a file, a log, an error report, an issue or a chat.
