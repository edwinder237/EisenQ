# Socle's Availability: the beta

**Status: built for one account, never run against Socle.** The screens, the routes, the
sign-in, the token refresh and the token store are in. The sign-in and the refresh are
Socle's shared client (`packages/socle-client`), copied into `src/vendor/socle-client`.
Everything is tested against recorded answers and a made-up sign-in server only. "Connect
Socle" stays switched off until Marc sets EisenQ's client ID and secret in Vercel.

**In plain words.** Socle's Availability answers "who's free, when, and why not". In the beta,
Marc connects Socle from EisenQ's Settings, connects up to 2 Google calendars through Socle's
link, and asks "when am I free?". Socle reads the calendars and holds their busy time. EisenQ
keeps none of it.

- **Socle's guide** (complete on its own): edwinder237/socle,
  `docs/guides/domain/availability/README.md`, read on 2026-12-08 at commit `8a21279`.
- **The contract:** https://socle-services.app/v1/openapi.json, downloaded the same day.
- **The request to Socle:** [`socle-availability-request.md`](socle-availability-request.md),
  open as edwinder237/socle#297 in its first version.
- **The privacy note:** [`../privacy/socle-availability.md`](../privacy/socle-availability.md):
  legal's text from that issue, and where the beta differs.
- **Socle's record of the beta:** edwinder237/socle,
  `docs/decisions/2026-12-08-beta-eisenq-availability.md`.

## Three things to know first

1. **EisenQ's login doesn't change.** People still sign in with EisenQ's own Clerk. "Connect
   Socle" is a separate link to Socle's Clerk, like connecting a Google account.
2. **The notifications key can't be reused.** Availability answers an app's API key 403:
   every call carries the connected person's own token.
3. **One account only.** The screen and its routes exist only for the account
   `SOCLE_AVAILABILITY_ACCOUNT` names, and only once `SOCLE_OWNER_PERSON_ID` is set too.
   Everyone else gets no screen and a 404 from every route.

## The screen: Settings → Integrations → Availability (beta)

| What the person does | EisenQ's route (server) | What the server calls at Socle |
| --- | --- | --- |
| Opens the screen | `GET /api/socle/availability` | `GET /people/{id}/sources`, only when Socle is connected. Then `GET …/sources/calendar-{n}/event-titles` for each connected calendar: whether its names are on, never a name |
| **Connect Socle** | `POST /api/socle/connect` answers Socle's sign-in address, and the page goes there | Nothing yet: the person signs in on Socle's own page (Socle's Clerk, with PKCE) |
| Comes back from Socle's sign-in | `GET /api/socle/callback`, then the dashboard, at `?settings=availability&socle_connect=connected`, `refused` or `failed` | The sign-in's token endpoint, once, to swap the one-time code for tokens. Then `GET /v1/system/whoami`, to check Socle lists EisenQ's client with the three Availability scopes |
| **Add me to Availability**, shown only when Socle is connected and has no such person | `POST /api/socle/availability` | `GET /people/{id}`; `PUT /people/{id}` only if Socle answers 404 |
| **Connect calendar** (1 or 2), types that Google account's address, presses "Continue to Google" | `POST /api/socle/availability/calendars/{1 or 2}/connect` | `GET /people/{id}`; `PUT /people/{id}` only if Socle answers 404; `PUT …/sources/calendar-{n}`; `POST …/sources/calendar-{n}/connect` |
| Comes back from Google | The dashboard, at `?settings=availability&availability_connect=connected`, `refused` or `failed` | Nothing more: the screen opens and reads the sources again |
| **Disconnect**, on a calendar | `DELETE /api/socle/availability/calendars/{1 or 2}` | `DELETE …/sources/calendar-{n}` |
| **Ask Socle**, under "When am I free?" | `POST /api/socle/availability/free` | `POST /queries/entity-free`: one question, from now to 7 days ahead, stretches of 15 minutes or more |
| Opens the **dashboard** or **Task Planning**, or presses "Ask again" there | `POST /api/socle/availability/busy` | `POST /queries/entity-free`: the same one question, from now to 13 days ahead. Then, when the tokens carry event names' scope, `GET /people/{id}/event-titles` over the same window. At most once an hour, unless "Ask again" is pressed |
| **Show event names** on a calendar, after legal's words, or **Hide event names** | `PUT /api/socle/availability/calendars/{1 or 2}/names` | `PUT …/sources/calendar-{n}/event-titles`, with `{ "show": true }` or `false` |
| **Allow event names**, shown when the tokens don't carry the scope yet | `POST /api/socle/connect`, as "Connect Socle" | Nothing yet: the person signs in on Socle's own page again. The calendars stay connected |
| **Disconnect Socle** | `DELETE /api/socle/connection` | `DELETE …/sources/calendar-1` and `…/calendar-2` first. Then the refresh token is revoked at Socle's sign-in, and EisenQ deletes its tokens |
| **Remove my availability**, after a confirmation | `DELETE /api/socle/availability` | `DELETE /people/{id}` |

All Socle paths are under `https://socle-services.app/v1/availability`, except `whoami`.
Every call goes **from EisenQ's server**: Socle has no CORS, and no token reaches the page.

**Full-page redirects, no popups.** "Connect Socle" and "Continue to Google" each ask
EisenQ's server for an address, then send the whole page to it. The page comes back to the
dashboard.

## Connect Socle, step by step

1. The person presses **Connect Socle**. EisenQ's server makes the sign-in's one-time values
   (a state and a PKCE verifier), seals them (encrypted, and tied to the person's EisenQ
   account) in a cookie that only the callback gets back, and answers Socle's sign-in address.
2. The person signs in on Socle's own page and agrees, or presses Cancel.
3. Socle's sign-in sends the page back to `https://www.eisenq.app/api/socle/callback` with a
   one-time code. The server checks the return against the cookie, swaps the code for an
   access token and a refresh token (with the client's secret, server to server), and saves
   both as one encrypted value. The cookie is spent on every return.
4. The server asks Socle who is calling. If Socle doesn't list EisenQ's client, or a scope
   Availability needs is missing, the connection is ended again at once (revoked and deleted)
   and the screen says so.

The return's address holds the code: it is never logged or passed on. What a failure logs is
the status and fixed words for the step, such as `sign-in-exchange-refused`.

## The tokens, and the refresh

- **One encrypted value** per person (`socleTokensEnc`, AES-256-GCM with
  `SETTINGS_ENCRYPTION_KEY`): the access token, the refresh token, when the access token
  ends, and the scopes. Read only in `src/server/socle-connection.ts`. Never sent to the
  browser, never logged.
- **The refresh is the shared client's.** It runs before a call when the access token is
  about to end, and once when Socle answers 401. New tokens are saved before they're used.
- **One refresh at a time.** Socle's sign-in lets a refresh token work once: using one twice
  ends the whole connection. Inside one server the shared client shares a running refresh.
  Across servers, EisenQ takes a short lease on the person's settings
  (`socleRefreshingUntil`, 30 seconds, taken in one atomic update). A server that finds it
  taken waits, then uses the other server's new tokens without a refresh of its own.
- **Refused refresh token:** the tokens are deleted, the screen shows Socle as not connected,
  and the person connects again.
- **A refresh can't bring back a deleted connection.** Its save only replaces tokens that are
  still there.

## How it behaves

- **"Can't tell" is never shown as free.** When a calendar is disconnected or stale, Socle
  answers `unknown`. The screen says "Can't tell", why, and lists nothing as free.
- **No timers.** EisenQ asks Socle when the screen opens and when a button is pressed.
- **Task Planning uses Socle's busy time** once Socle is connected (Marc, 2026-12-08). All
  four views (day, grid, week, month) show it, and the grid's "free" count is worked out
  from it. Socle gives busy time only, so a block reads "Busy", with "Calendar 1" or
  "Calendar 2". Calendar feeds (iCal) are an optional extra: a feed's event has a name, so
  where one covers the same time, the named event is shown and Socle's "Busy" isn't drawn
  twice. Busy time that fills a day reads "Busy all day" and nothing that day counts as
  free. What Socle can't tell about is drawn as "Can't tell", never left looking free.
  Past 13 days ahead, and when Socle couldn't be asked, the grid says so and doesn't say
  "free". EisenQ asks when Task Planning opens, and again only after an hour or when "Ask
  again" is pressed. The answer stays in the open page's memory.
- **Today's schedule uses it too** (Marc, 2026-12-10: "otherwise I can't see what's planned
  for today"). The dashboard's card shows the rest of today from the same answer: names where
  they're on, "Busy" otherwise, "Can't tell" where Socle can't tell, with the feeds' events
  and timed tasks. So EisenQ asks when the dashboard opens; Task Planning opening asks again
  only once the answer is an hour old. Turning a calendar's names on or off asks again at once.
  T10's words still say "when you open Task Planning": listed for legal in the privacy note.
- **Event names, from Socle** (Marc's yes on edwinder237/socle#317, 2026-12-09: "Yes,
  private names too"). Built against Socle's pull request edwinder237/socle#324 (merged
  2026-12-09), tried live by Marc on 2026-12-09. A calendar's names are off until Marc turns them on for that
  calendar, on the Availability screen, after reading legal's words (T10), every time. Then
  Task Planning shows each event's name in place of "Busy", private events included. What
  holds, in the code and its tests:
  - **Its own scope.** EisenQ asks for `availability:event-titles` at Socle's sign-in.
    Tokens from before don't carry it: the screen shows "Allow event names", which signs in
    to Socle once more and keeps the calendars connected.
  - **Passed through.** Socle reads the names through its calendar provider for that one
    call and keeps none. EisenQ hands them to the open page and keeps none: no database, no
    browser storage, no cache (`no-store`), no log. A name never goes to the assistant, the
    AI connectors, a notification, the digest or an export.
  - **A name is text.** Shown as plain text, cut at 200 characters, never as HTML or a link.
  - **A failed read changes nothing else.** The busy time shows as "Busy", and the line
    under the date says names couldn't be read. The log holds the status, the problem's
    type and the request ID.
  - **Turning names on or off drops what the page holds at once,** and Task Planning asks
    again when it opens.
  - **No duplicates.** An event a calendar feed already shows, with the same name over the
    same time, is shown once.
  - **The provider's name in legal's words** comes from the adapter's one setting, so it's
    still written in one place.
- **Add me to Availability** is the first part of "Connect calendar", by itself: it
  registers the person with the time zone only, no calendar and no working hours, and only
  when Socle has no such person. Only the person's own press does it. Opening the screen and
  "Ask Socle" never register anybody. It's there for the made-up first try (legal's E3), and
  stays after it.
- **It never writes over a person.** The ID is Marc's Contacts person ID, so the person may
  already exist in Socle. EisenQ registers it (label `person` and the time zone from
  EisenQ's settings) only when Socle answers that it has no such person.
- **Disconnect Socle stops Socle first.** It disconnects both calendars in Socle (deletes
  the two calendar sources), then revokes the refresh token at Socle's sign-in and deletes
  EisenQ's tokens (Marc, 2026-12-08). If Socle can't be reached, nothing is deleted and the
  person tries again, so no calendar is left being read behind deleted tokens. One
  exception: when Socle no longer takes the tokens (still refused after one refresh and one
  more try, or a 403), no later try can work, so they're revoked and deleted anyway. The
  screen then says the calendars weren't disconnected, and how to stop them in the Google
  Account. The screen also says whether Socle's sign-in confirmed the revoke.
- **Remove my availability from Socle** deletes the person in Availability, with their
  calendars' busy time and Socle's access to them. It can't be undone. Only the owner's own
  press does it, after a confirmation: no other action, and nothing automatic, calls it.
  EisenQ never calls Contacts, so the contact isn't touched. The tokens stay.
- **Retries** are the shared client's. A 503 is tried twice more at most (after 2 s, then
  5 s), except "calendars aren't set up". An answer that doesn't close is asked again once.
  A 429 is never retried.
- **Logs** hold the status, the problem's type and Socle's request ID. Nothing else.
- **Kept by EisenQ:** the person's tokens from Socle's sign-in, encrypted. Nothing else: see
  the privacy note.

## Settings

| Setting | What it is | Where |
| --- | --- | --- |
| `SOCLE_API_URL` | Socle's address. Already set, for notifications | Vercel |
| `SOCLE_AVAILABILITY_ACCOUNT` | Marc's EisenQ account: his Clerk user ID (`user_…`). The one account that sees the beta | Vercel. **Marc sets it** |
| `SOCLE_OWNER_PERSON_ID` | Marc's Contacts person ID, a UUID: who he is in Availability (his answer on edwinder237/socle#304). EisenQ never calls Contacts: it only holds and sends the ID. For the made-up first try, a random UUID that exists nowhere | Vercel and 1Password. **Marc sets it.** Never in the repository, a test, an issue, a log or a chat |
| `SOCLE_CALENDAR_ADAPTER` | The calendar source's adapter name. Written once, in `src/env.js`, as its default. If Socle changes how it reads calendars, only this value changes. A test fails if the name appears anywhere else | `src/env.js`; Vercel only to override |
| `SETTINGS_ENCRYPTION_KEY` | Already there. Encrypts the tokens and the sign-in's cookie, like every other credential EisenQ stores | Vercel and 1Password, already |
| `SOCLE_OAUTH_CLIENT_ID` | The ID of EisenQ's client in Socle's Clerk. Not a secret | Vercel, Production. **Marc sets it** |
| `SOCLE_OAUTH_CLIENT_SECRET` | That client's secret. Sent to Socle's sign-in only, from the server | Vercel, Production, marked Sensitive, and 1Password. **Marc sets it.** Never in the repository, an issue, a log or a chat |

Unset either of the first two and the beta is off for everyone. Unset the client's ID or its
secret and "Connect Socle" is shown switched off.

The redirect URI is fixed in the code: `https://www.eisenq.app/api/socle/callback`. A
preview deployment can't sign in, since the client lists that one address.

## Where the code is

| File | What it holds |
| --- | --- |
| `src/vendor/socle-client/` | Socle's shared client: the sign-in, the refresh, the retries. **A copy, never edited here** |
| `src/server/socle-availability.ts` | Availability's calls and types, on top of the shared client. Tested against recorded answers only (`src/test/recordings/socle-availability/`) |
| `src/server/socle-connection.ts` | Who is offered the beta, EisenQ's client on Socle's sign-in, the tokens (saved encrypted, read, deleted) and the lease |
| `src/server/availability.ts` | What each button does |
| `src/server/availability-http.ts`, `src/server/socle-sign-in-cookie.ts` and `src/app/api/socle/` | The routes |
| `src/components/SocleAvailabilityPanel.tsx` | The screen |
| `src/lib/planner-busy.ts`, `src/hooks/useSocleBusy.ts` | Task Planning and Today's schedule: Socle's busy time as blocks, event names from Socle and from the feeds on top, and when it's asked for |
| `src/test/fake-socle-availability.ts` | The tests' Socle and sign-in server. No network |

## Socle's shared client: the copy

`src/vendor/socle-client` is `@socle/client` 0.1.0, copied from edwinder237/socle at commit
`540862d` (the `VERSION` file says which). Its own test checks the copy against
`SHA256SUMS`, so an edit here fails the tests. To take a newer version, in a checkout of
Socle:

```bash
cd packages/socle-client && node scripts/vendor.ts <path to EisenQ>/src/vendor/socle-client
```

The "no leftovers" test's exception for `socle-availability.ts` is gone: nothing waits.

## The steps, and where it stops for Marc

1. **Done:** the prep, the beta without the sign-in, then the sign-in and the refresh with
   Socle's shared client (merged in Socle as `packages/socle-client`).
2. **Done, by Socle's main session:** the request is edwinder237/socle#297, and legal
   reviewed it.
3. **Marc:** create EisenQ's client in Socle's Clerk from ops' steps (edwinder237/socle#298),
   and set four values in Vercel, Production: `SOCLE_AVAILABILITY_ACCOUNT`,
   `SOCLE_OWNER_PERSON_ID`, `SOCLE_OAUTH_CLIENT_ID` and `SOCLE_OAUTH_CLIENT_SECRET`. The
   secret and the person ID go in 1Password too, and in no chat, issue or log.
4. **Socle:** lists EisenQ's client as `eisenq` with the three Availability scopes, and
   fixes the two contract gaps (#299).
5. **Done:** merged and deployed (edwinder237/EisenQ#83), with the four settings in Vercel.
6. **A made-up first try** (legal's E3): a fresh random ID that exists nowhere, the time
   zone only, no calendar. Marc presses "Connect Socle", "Add me to Availability", "Ask
   Socle" (with no calendar and no hours it should answer free), "Remove my availability",
   then "Disconnect Socle". The results go on edwinder237/socle#297: statuses, problem
   types, the name and scopes from `whoami`, and whether the sign-out was confirmed. Never
   an ID.
7. **Live test with Marc.** *Stop: this touches his real calendars, so only with his yes at
   the time, and by his own hand (legal's E4).* Connect Socle, connect a calendar, ask
   "when am I free?", and check the answer against his calendar.

Nothing here costs money on EisenQ's side: no new provider, no new paid service.

## Legal's conditions, and where the beta stands

From legal's two reviews on edwinder237/socle#297. The first read the prep. The second
(2026-12-08) read the beta at commit `2daddbf`, before the sign-in: every difference is
acceptable, E1 to E8 still apply, and E9 to E12 are new.

| # | In short | The beta |
| --- | --- | --- |
| E1 | Owner only, by a server setting | **Met.** Two settings; either unset, nobody sees it |
| E2 | The client as requested: confidential, PKCE, one Production redirect URI, four scopes | **Met on EisenQ's side.** PKCE (S256), the secret sent server to server only, the four scopes, and the one redirect URI `https://www.eisenq.app/api/socle/callback`. Creating the client is Marc's and Socle's part |
| E3 | A made-up first try: a fresh random ID, the time zone only, no calendar, ending with `DELETE /people/{id}` | **Met on EisenQ's side.** "Add me to Availability" is legal's option A: one press that registers the person with the time zone only, never over one Socle has, never on its own. "Remove my availability" is the delete. The try itself is Marc's |
| E4 | Marc connects by his own hand, and reports what Google's page showed | Marc's. The screen tells him when to press Cancel |
| E5 | Keeps, sends and logs no more than the note says. `no-store` on answers and links. Tests prove what a log line holds | **Met.** `src/server/availability.test.ts` checks every recorded problem; `src/app/api/socle/availability.test.ts` checks the routes |
| E6 | Made-up test data only | **Met** |
| E7 | Revoke the refresh token on sign-out and at account deletion. "Remove my availability from Socle" before deleting the account | **Met, by legal's second review:** "Disconnect Socle" signs out through the shared client (E10), and the screen says to press "Remove", then "Disconnect Socle", before deleting the account. Account deletion itself erases the tokens and doesn't revoke them: accepted while the owner is the only person |
| E8 | The note replaced by legal's text. No `/privacy` section for the beta | **Met,** with the differences under it in legal's own wording, and what changed since under that |
| E9 | A 401 counts as "Socle no longer takes the token" only after one refresh and one more try. Unreachable, a failed refresh and a 429 mean "try again": nothing is deleted | **Met.** Every call goes through the shared client's `request()` |
| E10 | "Disconnect Socle" ends with the shared client's `signOut()` (revoke, then erase), never an erase alone. Report once whether the first sign-out answered "revoked" | **Met,** with two cases listed in the privacy note where nothing can be revoked. The screen says whether the revoke was confirmed, so Marc can report it |
| E11 | The screen's words, as legal wrote them | **Met.** A test holds them word for word |
| E12 | The person ID setting: entered by Marc himself, Production only, Sensitive, and 1Password. A fresh random UUID for the try, his Contacts person ID only at step 7. Removed by him when the beta ends | Marc's |

## Event names: what's left before they show

1. **Socle** merged edwinder237/socle#324 on 2026-12-09, at the commit EisenQ was built
   against. Its database change is in Production, and the scope
   `availability:event-titles` is on EisenQ's client in its Clerk (edwinder237/socle#328),
   both since 2026-12-09. EisenQ's change went live after that (edwinder237/EisenQ#86).
2. **Legal** reviews the new section of the privacy note ("Event names").
3. **Marc** presses "Allow event names" (one more sign-in to Socle), then "Show event
   names" on one calendar, a personal account first.
4. **A first live check**, by Marc: the names in Task Planning against his calendar.
   Results as statuses and counts only: never a name in a chat, an issue or a Claude session.

"Allow event names" is a sign-in while Socle is connected. Once the new tokens are saved,
EisenQ revokes the refresh token they replaced at Socle's sign-in. If that revoke isn't
confirmed, the new tokens stay and one fixed line is logged
(`replaced-token-not-revoked`): no token and no ID.

**First live check, 2026-12-09, by Marc:** "Allow event names" completed and no
`replaced-token-not-revoked` line was logged; "Show event names" answered 200 for both
calendars; Marc reported that names show in Task Planning. Statuses only: no name was shared.

Legal's conditions for EisenQ are T9 and T10 on edwinder237/socle#317, with T1 (Marc alone,
his own accounts). Marc paused legal's turn-on checks while EisenQ is in testing (recorded
on that issue); they come back before EisenQ goes live.

## Not in the beta

- **Working hours.** The person is registered with a time zone only. If Marc already has
  working hours in Socle, they stay as they are.
- **Suggesting a time on a task from Socle's answer.** Task Planning shows Socle's busy
  time and counts free time around it. Its task suggestions are EisenQ's own plain rules,
  as before.
- **Account deletion calling Socle.** Deleting the EisenQ account erases the tokens with the
  rest. It doesn't revoke them, disconnect the calendars or delete the person: the owner
  presses "Remove my availability" and "Disconnect Socle" first (legal's E7). "Remove" is
  the owner's press only (Marc, 2026-12-08), so nothing automatic calls it.
- **Signing in from a preview deployment.** The client lists Production's address only.
- Groups, roles, things, pushed blocks, overrides, free-now, MCP tools.

## Open points

- **Never run against Socle.** Every test uses recorded answers and a made-up sign-in
  server. The first real sign-in is the made-up first try, once Marc has set the client's ID
  and secret and Socle lists the client.
- **Query 1 or query 3.** The beta uses query 1 (`entity-free`). If the live test shows it
  answers `unknown` for the whole window when only part can't be read, query 3 with one
  person answers the readable part and the uncertain time separately.
- **The contract misses one schema** and lists a 429 the guide doesn't. Both are in the
  request, for Socle.
