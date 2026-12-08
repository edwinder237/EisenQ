# Socle's Availability: the beta

**Status: built for one account, waiting for Socle's sign-in.** The screens, the routes, the
token store and the client are in. The sign-in and the token refresh are not: they come from
Socle's shared client (`packages/socle-client`), which isn't merged yet. Until then "Connect
Socle" is shown switched off, and nothing in EisenQ calls Socle's Availability.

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
| **Connect Socle** | `GET /api/socle/connect`, then `GET /api/socle/callback`. *Not built: waits for the shared client* | Socle's Clerk sign-in, with PKCE |
| **Connect calendar** (1 or 2), types that Google account's address, presses "Continue to Google" | `POST /api/socle/availability/calendars/{1 or 2}/connect` | `GET /people/{id}`; `PUT /people/{id}` only if Socle answers 404; `PUT …/sources/calendar-{n}`; `POST …/sources/calendar-{n}/connect` |
| Comes back from Google | The dashboard, at `?settings=availability&availability_connect=connected`, `refused` or `failed` | Nothing more: the screen opens and reads the sources again |
| **Disconnect**, on a calendar | `DELETE /api/socle/availability/calendars/{1 or 2}` | `DELETE …/sources/calendar-{n}` |
| **Ask Socle**, under "When am I free?" | `POST /api/socle/availability/free` | `POST /queries/entity-free`: one question, from now to 7 days ahead, stretches of 15 minutes or more |
| **Disconnect Socle** | `DELETE /api/socle/connection` | `DELETE …/sources/calendar-1` and `…/calendar-2` first. Then EisenQ deletes its token |
| **Remove my availability**, after a confirmation | `DELETE /api/socle/availability` | `DELETE /people/{id}` |

All Socle paths are under `https://socle-services.app/v1/availability`. Every call goes
**from EisenQ's server**: Socle has no CORS, and the token never reaches the page.

**Full-page redirects, no popups.** "Continue to Google" asks EisenQ's server for Socle's
link, then sends the whole page to it. Socle sends the page back to the dashboard.

## How it behaves

- **"Can't tell" is never shown as free.** When a calendar is disconnected or stale, Socle
  answers `unknown`. The screen says "Can't tell", why, and lists nothing as free.
- **No timers.** EisenQ asks Socle when the screen opens and when a button is pressed.
- **It never writes over a person.** The ID is Marc's Contacts person ID, so the person may
  already exist in Socle. EisenQ registers it (label `person` and the time zone from
  EisenQ's settings) only when Socle answers that it has no such person.
- **Disconnect Socle stops Socle first.** It disconnects both calendars in Socle (deletes
  the two calendar sources), then deletes EisenQ's token (Marc, 2026-12-08). If Socle can't
  be reached, nothing is deleted and the person tries again, so no calendar is left being
  read behind a deleted token. One exception: when Socle no longer takes the token, no
  later try can work, so the token is deleted anyway and the screen says the calendars
  weren't disconnected.
- **Remove my availability from Socle** deletes the person in Availability, with their
  calendars' busy time and Socle's access to them. It can't be undone. Only the owner's own
  press does it, after a confirmation: no other action, and nothing automatic, calls it.
  EisenQ never calls Contacts, so the contact isn't touched. The token stays.
- **Retries.** A 503 is tried twice more at most (after 2 s, then 5 s). An answer that
  doesn't close is asked again once.
- **Logs** hold the status, the problem's type and Socle's request ID. Nothing else.
- **Kept by EisenQ:** the refresh token, encrypted. Nothing else: see the privacy note.

## Settings

| Setting | What it is | Where |
| --- | --- | --- |
| `SOCLE_API_URL` | Socle's address. Already set, for notifications | Vercel |
| `SOCLE_AVAILABILITY_ACCOUNT` | Marc's EisenQ account: his Clerk user ID (`user_…`). The one account that sees the beta | Vercel. **Marc sets it** |
| `SOCLE_OWNER_PERSON_ID` | Marc's Contacts person ID, a UUID: who he is in Availability (his answer on edwinder237/socle#304). EisenQ never calls Contacts: it only holds and sends the ID. For the made-up first try, a random UUID that exists nowhere | Vercel and 1Password. **Marc sets it.** Never in the repository, a test, an issue, a log or a chat |
| `SOCLE_CALENDAR_ADAPTER` | The calendar source's adapter name. Written once, in `src/env.js`, as its default. If Socle changes how it reads calendars, only this value changes. A test fails if the name appears anywhere else | `src/env.js`; Vercel only to override |
| `SETTINGS_ENCRYPTION_KEY` | Already there. Encrypts the refresh token, like every other credential EisenQ stores | Vercel and 1Password, already |
| Socle's OAuth client ID and secret | *Not added yet.* The shared client says how they're named | Vercel and 1Password, once Socle sends them |

Unset either of the first two and the beta is off for everyone.

## Where the code is

| File | What it holds |
| --- | --- |
| `src/server/socle-availability.ts` | The client: Socle's calls and types. Tested against recorded answers only (`src/test/recordings/socle-availability/`) |
| `src/server/socle-connection.ts` | Who is offered the beta, and the refresh token: saved encrypted, read, deleted. **The two places the shared client changes are marked there** |
| `src/server/availability.ts` | What each button does |
| `src/server/availability-http.ts` and `src/app/api/socle/` | The routes |
| `src/components/SocleAvailabilityPanel.tsx` | The screen |

## What waits for Socle's shared client

1. `GET /api/socle/connect` and `GET /api/socle/callback`: the sign-in, asking for
   `availability:read`, `availability:write`, `availability:calendars` and `offline_access`,
   then `GET /v1/system/whoami` to check the scopes, then `socleConnection.save()`.
2. The refresh, inside `socleAccess()`.
3. `SOCLE_SIGN_IN_READY` set to true, which switches "Connect Socle" on.
4. The "no leftovers" test's one exception (`src/leftovers.test.ts`) removed. It covers
   `socle-availability.ts` only, and fails by itself once nothing there is waiting.

## The steps, and where it stops for Marc

1. **Done:** the prep, then this beta without the sign-in.
2. **Done, by Socle's main session:** the request is edwinder237/socle#297, and legal
   reviewed it.
3. **Marc:** set `SOCLE_AVAILABILITY_ACCOUNT` and `SOCLE_OWNER_PERSON_ID` in Vercel, and
   create EisenQ's client in Socle's Clerk from ops' steps (edwinder237/socle#298).
4. **Socle:** lists EisenQ's client and fixes the two contract gaps (#299), and merges
   `packages/socle-client` (#300).
5. **Then:** the sign-in and the refresh, in EisenQ.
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
| E2 | The client as requested: confidential, PKCE, one Production redirect URI, four scopes | Socle's and Marc's part. EisenQ's side comes with the sign-in. The redirect URI stays `https://www.eisenq.app/api/socle/callback` |
| E3 | A made-up first try, ending with `DELETE /people/{id}` | **Partly.** A random UUID in `SOCLE_OWNER_PERSON_ID` gives the made-up person, and "Remove my availability" is the delete. But the beta registers a person only when a calendar is connected, so with no calendar there's nobody to ask about yet |
| E4 | Marc connects by his own hand, and reports what Google's page showed | Marc's. The screen tells him when to press Cancel |
| E5 | Keeps, sends and logs no more than the note says. `no-store` on answers and links. Tests prove what a log line holds | **Met.** `src/server/availability.test.ts` checks every recorded problem; `src/app/api/socle/availability.test.ts` checks the routes |
| E6 | Made-up test data only | **Met** |
| E7 | Revoke the refresh token on sign-out and at account deletion. "Remove my availability from Socle" before deleting the account | **Partly.** "Remove" is built, and the screen says to press it before deleting the account. Revoking comes with the sign-in. Account deletion itself doesn't call Socle yet |
| E8 | The note replaced by legal's text. No `/privacy` section for the beta | **Met,** with the beta's differences listed under it |

## Not in the beta

- **Working hours.** The person is registered with a time zone only. If Marc already has
  working hours in Socle, they stay as they are.
- **Suggesting a time on a task.** "When am I free?" lives on the Availability screen only.
- **Account deletion calling Socle.** Deleting the EisenQ account erases the token with the
  rest. It doesn't disconnect the calendars or delete the person: the owner presses "Remove
  my availability" first (legal's E7). It needs the refresh, so it comes after the sign-in.
- Groups, roles, things, pushed blocks, overrides, free-now, MCP tools.

## Open points

- **Query 1 or query 3.** The beta uses query 1 (`entity-free`). If the live test shows it
  answers `unknown` for the whole window when only part can't be read, query 3 with one
  person answers the readable part and the uncertain time separately.
- **The contract misses one schema** and lists a 429 the guide doesn't. Both are in the
  request, for Socle.
