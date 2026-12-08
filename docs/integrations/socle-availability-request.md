# What EisenQ sends Socle: its request for a sign-in client

**Not sent yet.** This is the text for EisenQ's issue in Socle's repository, labelled
`needs-legal`, filled in as the guide's section "What to send Socle" asks. It goes once
EisenQ's own legal review is done and Marc says go. All of it is public: it holds no secret,
no token and no real person's details.

The plan behind it: [`socle-availability.md`](socle-availability.md). The privacy note:
[`../privacy/socle-availability.md`](../privacy/socle-availability.md).

## The request

| What | EisenQ's answer |
| --- | --- |
| **The app, and what it does with availability** | EisenQ, a to-do list on the web (an Eisenhower matrix), with its own server. For its owner's account only, it registers him as one person with his time zone and working hours, connects up to 2 of his own Google calendars as calendar sources through Socle's connect link, and asks "is this one free?" (query 1) to suggest when to do a task. It pushes no blocks and uses no groups, roles, things, overrides or free-now |
| **Its Socle name** | `eisenq` |
| **Its redirect URI** | `https://www.eisenq.app/api/socle/callback` (Production only. No Preview or local address) |
| **Public or confidential** | Confidential: EisenQ has its own server, which makes every call. The secret stays in 1Password and Vercel. PKCE on every sign-in as well. It uses Availability's own routes, not MCP |
| **The scopes** | `availability:read` (read the person and the sources, ask the question), `availability:write` (register the person and the sources, delete them), `availability:calendars` (register a calendar source, ask for the connect link), and `offline_access` for a refresh token. Nothing else |
| **Where it runs, what it keeps, its logs, any AI use** | **Runs** on EisenQ's server on Vercel. The browser never calls Socle. **Keeps,** per account: the person's Socle access and refresh tokens, encrypted, and the person's ID in Availability. It keeps no calendar data, no busy or free time, no answer, no connect link and no Google account address. **Logs** the status, the problem's type and the request ID only. **AI:** none. An answer never goes to EisenQ's assistant, its AI connectors (MCP), a notification, an export or analytics |
| **How it deletes a contact's availability** | EisenQ has no contacts and deletes none. It deletes the one person it registered with `DELETE /people/{id}`: when the person presses "Remove my availability from Socle", and when their EisenQ account is deleted, before EisenQ erases their tokens |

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

1. **Which ID stands for the person?** The guide says a person is a Contacts person ID.
   EisenQ has no Contacts scope and asks for none. EisenQ proposes: a random UUID it makes
   for the made-up person of the first try, and, for real use, whichever ID the owner names
   for himself, typed once into EisenQ. Say if it should be otherwise.
2. **No group.** The guide's checklist puts a made-up person in a group. Query 1 needs none,
   so EisenQ plans to make none. Is that fine for the check?
3. **The same name twice.** EisenQ's notifications key may already go by `eisenq`. If a
   sign-in client can't share it, EisenQ takes `eisenq-web`.
4. **When Socle can't be reached as an EisenQ account is deleted.** EisenQ erases its own
   data anyway, tokens included, and can't ask again. The person stays in the owner's own
   space in Socle, for him to delete by hand as the guide's "Deleting" says. Is that
   acceptable while the owner is the only person?

## What EisenQ follows, from the guide's rules

- Made-up people only, until Socle's owner says otherwise. No real contact ID in a test, a
  fixture, an issue, a log or a Claude session.
- Calendars: the owner's own Google accounts only, each signed in by him, and only after his
  yes to real use.
- Neutral IDs: the sources are `calendar-1` and `calendar-2`, the person's type is `person`.
- No timers: a call when the app is opened or someone acts, and a refresh hourly at most.
- The connect link only to the signed-in person, in the app.
- PKCE on every sign-in. Tokens never in a file, a log, an error report, an issue or a chat.
