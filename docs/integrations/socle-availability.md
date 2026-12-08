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
| Opens the screen | `GET /api/socle/availability` | `GET /people/{id}/sources`, only when Socle is connected |
| **Connect Socle** | `POST /api/socle/connect` answers Socle's sign-in address, and the page goes there | Nothing yet: the person signs in on Socle's own page (Socle's Clerk, with PKCE) |
| Comes back from Socle's sign-in | `GET /api/socle/callback`, then the dashboard, at `?settings=availability&socle_connect=connected`, `refused` or `failed` | The sign-in's token endpoint, once, to swap the one-time code for tokens. Then `GET /v1/system/whoami`, to check Socle lists EisenQ's client with the three Availability scopes |
| **Connect calendar** (1 or 2), types that Google account's address, presses "Continue to Google" | `POST /api/socle/availability/calendars/{1 or 2}/connect` | `GET /people/{id}`; `PUT /people/{id}` only if Socle answers 404; `PUT …/sources/calendar-{n}`; `POST …/sources/calendar-{n}/connect` |
| Comes back from Google | The dashboard, at `?settings=availability&availability_connect=connected`, `refused` or `failed` | Nothing more: the screen opens and reads the sources again |
| **Disconnect**, on a calendar | `DELETE /api/socle/availability/calendars/{1 or 2}` | `DELETE …/sources/calendar-{n}` |
| **Ask Socle**, under "When am I free?" | `POST /api/socle/availability/free` | `POST /queries/entity-free`: one question, from now to 7 days ahead, stretches of 15 minutes or more |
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
- **It never writes over a person.** The ID is Marc's Contacts person ID, so the person may
  already exist in Socle. EisenQ registers it (label `person` and the time zone from
  EisenQ's settings) only when Socle answers that it has no such person.
- **Disconnect Socle stops Socle first.** It disconnects both calendars in Socle (deletes
  the two calendar sources), then revokes the refresh token at Socle's sign-in and deletes
  EisenQ's tokens (Marc, 2026-12-08). If Socle can't be reached, nothing is deleted and the
  person tries again, so no calendar is left being read behind deleted tokens. One
  exception: when Socle no longer takes the tokens, no later try can work, so they're
  deleted anyway and the screen says the calendars weren't disconnected.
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
5. **Merge and deploy** this pull request. Until step 3 is done it changes nothing anyone
   sees.
6. **A made-up first try** (legal's E3): a random ID that exists nowhere, no calendar.
7. **Live test with Marc.** *Stop: this touches his real calendars, so only with his yes at
   the time, and by his own hand (legal's E4).* Connect Socle, connect a calendar, ask
   "when am I free?", and check the answer against his calendar.

Nothing here costs money on EisenQ's side: no new provider, no new paid service.

## Legal's conditions, and where the beta stands

From legal's review on edwinder237/socle#297, which read the first version, before the beta.

| # | In short | The beta |
| --- | --- | --- |
| E1 | Owner only, by a server setting | **Met.** Two settings; either unset, nobody sees it |
| E2 | The client as requested: confidential, PKCE, one Production redirect URI, four scopes | **Met on EisenQ's side.** PKCE (S256), the secret sent server to server only, the four scopes, and the one redirect URI `https://www.eisenq.app/api/socle/callback`. Creating the client is Marc's and Socle's part |
| E3 | A made-up first try, ending with `DELETE /people/{id}` | **Partly.** A random UUID in `SOCLE_OWNER_PERSON_ID` gives the made-up person, and "Remove my availability" is the delete. But the beta registers a person only when a calendar is connected, so with no calendar there's nobody to ask about yet |
| E4 | Marc connects by his own hand, and reports what Google's page showed | Marc's. The screen tells him when to press Cancel |
| E5 | Keeps, sends and logs no more than the note says. `no-store` on answers and links. Tests prove what a log line holds | **Met.** `src/server/availability.test.ts` checks every recorded problem; `src/app/api/socle/availability.test.ts` checks the routes |
| E6 | Made-up test data only | **Met** |
| E7 | Revoke the refresh token on sign-out and at account deletion. "Remove my availability from Socle" before deleting the account | **Partly.** "Disconnect Socle" revokes the refresh token at Socle's sign-in. "Remove" is built, and the screen says to press it before deleting the account. Account deletion erases the tokens with the rest, so nobody can use them, but it doesn't revoke them at Socle's sign-in: the owner presses "Disconnect Socle" first |
| E8 | The note replaced by legal's text. No `/privacy` section for the beta | **Met,** with the beta's differences listed under it |

## Not in the beta

- **Working hours.** The person is registered with a time zone only. If Marc already has
  working hours in Socle, they stay as they are.
- **Suggesting a time on a task.** "When am I free?" lives on the Availability screen only.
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
- **The made-up first try has nobody to ask about.** A person is registered only when a
  calendar is connected, so with no calendar "Ask Socle" answers "Socle doesn't have you
  yet". The try still checks the sign-in, `whoami`, the screen and "Disconnect Socle".

- **Query 1 or query 3.** The beta uses query 1 (`entity-free`). If the live test shows it
  answers `unknown` for the whole window when only part can't be read, query 3 with one
  person answers the readable part and the uncertain time separately.
- **The contract misses one schema** and lists a 429 the guide doesn't. Both are in the
  request, for Socle.
