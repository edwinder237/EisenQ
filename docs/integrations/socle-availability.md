# Socle's Availability: the plan

**Status: prepared, not switched on.** Nothing in EisenQ calls Availability yet. This change
holds the plan, the request to Socle, the privacy note and a tested client. No screen, no route,
no live call, no deploy.

**In plain words.** Socle's Availability answers "who's free, when, and why not". EisenQ will
use it for one thing: to suggest when to do a task. Marc signs in to Socle from EisenQ,
EisenQ registers him as one person with his time zone and working hours, he connects his 2
Google calendars through Socle's link, and EisenQ asks "when am I free?". Socle reads the
calendars and holds their busy time. EisenQ keeps none of it.

- **Socle's guide** (complete on its own): edwinder237/socle,
  `docs/guides/domain/availability/README.md`, read on 2026-12-08 at commit `8a21279`.
- **The contract:** https://socle-services.app/v1/openapi.json, downloaded the same day.
- **The request to Socle:** [`socle-availability-request.md`](socle-availability-request.md).
- **The privacy note:** [`../privacy/socle-availability.md`](../privacy/socle-availability.md).
- **The client:** `src/server/socle-availability.ts`, tested against recorded answers only
  (`src/test/recordings/socle-availability/`).

## Two things to know first

1. **The notifications key can't be reused.** EisenQ reaches Socle today with an app's API
   key (`SOCLE_API_KEY`). Availability answers a key 403: every call must carry the signed-in
   person's own token. So EisenQ needs its own sign-in client on Socle's Clerk, which is what
   the request asks for. What is reused: Socle's address (`SOCLE_API_URL`) and its https
   rule, the way problems are read, the logging rule, and the one-module habit.
2. **Owner only.** Socle allows Availability for its owner alone for now, and calendars for
   his own Google accounts alone. EisenQ has other accounts, so the feature shows only for
   the one account a server setting names. Unset, nobody sees it.

## Where each call runs

Every call to Socle goes **from EisenQ's server** (a Vercel function, behind the person's
EisenQ session). The browser calls only EisenQ's own routes: Socle has no CORS, and the
person's Socle tokens never reach the page.

| Screen, and what the person does | EisenQ's route (server) | What the server calls |
| --- | --- | --- |
| **Settings → Integrations → Availability.** Presses "Sign in to Socle" | `GET /api/socle/sign-in` | Nothing at Socle. Sends the browser to Socle's Clerk sign-in, with PKCE, asking for `availability:read`, `availability:write`, `availability:calendars` and `offline_access` |
| Comes back from the sign-in | `GET /api/socle/callback` | Clerk's token endpoint (code for tokens), then `GET /v1/system/whoami` to check the name and scopes |
| Opens the Availability card | `GET /api/socle/availability` | `GET /people/{id}` and `GET /people/{id}/sources` |
| Sets the time zone and working hours, presses Save | `PUT /api/socle/availability/person` | `GET /people/{id}`, then `PUT /people/{id}` with the two fields changed. A PUT replaces the whole person, so it puts back what it read |
| Presses "Connect" on Calendar 1 or 2, and types that Google account's address | `POST /api/socle/availability/calendars/{1 or 2}/connect` | `PUT …/sources/calendar-{n}` the first time, then `POST …/sources/calendar-{n}/connect`. The link goes back to the page, which opens it at once |
| Comes back from Google | The dashboard page, with `availability_connect=connected`, `refused` or `failed` | Nothing more: the card opens and reads the sources again |
| Presses "Remove" on a calendar | `DELETE /api/socle/availability/calendars/{1 or 2}` | `DELETE …/sources/calendar-{n}` |
| **Task Planning.** Opens it, or presses "Refresh" | `POST /api/socle/availability/free` | `POST /queries/entity-free`: one question, from now to 7 days ahead |
| **A task.** Presses "Suggest a time" | None | Nothing: it picks from the answer the page already has |
| Presses "Remove my availability from Socle" | `DELETE /api/socle/availability` | `DELETE /people/{id}` |
| Deletes their EisenQ account | `POST /api/webhooks/clerk`, which exists | `DELETE /people/{id}` first, then EisenQ erases the account as it does today, tokens included |
| Presses "Sign out of Socle" | `POST /api/socle/sign-out` | Clerk's revocation endpoint, if it has one. Then EisenQ erases both tokens |

All Socle paths are under `https://socle-services.app/v1/availability`.

## How it behaves

- **One question covers every task.** EisenQ asks for free stretches of 15 minutes or more
  over the next 7 days, and fits each task's length into them in the page. Socle reads a
  calendar 14 days ahead at most, so the window stays inside that.
- **"Can't tell" is never shown as free.** When a calendar is disconnected or stale, Socle
  answers `unknown`. EisenQ shows "can't tell", why, and a way to reconnect.
- **No timers.** EisenQ asks when Task Planning opens and when the person presses Refresh.
  A page left open asks again only when the person comes back to it and its answer is over an
  hour old. No cron, no polling.
- **Retries.** A 503 is tried twice more at most (after 2 s, then 5 s). An answer that
  doesn't close is asked again once. On a 401 `invalid_token`, EisenQ refreshes the token
  once and tries once more; if that fails, the card says "Sign in to Socle again".
- **The connect link** goes to the signed-in person's browser and nowhere else: not a log,
  the database, an email, or an EisenQ address.
- **Logs** hold the status, the problem's type and Socle's request ID. Nothing else.
- **What EisenQ doesn't use:** groups, roles, things, pushed blocks, overrides, free-now,
  MCP tools. Tasks and their times stay in EisenQ: nothing about a task goes to Socle.

## Settings

| Setting | What it is | Where |
| --- | --- | --- |
| `SOCLE_API_URL` | Socle's address. Already set, for notifications | Vercel |
| `SOCLE_CALENDAR_ADAPTER` | **The calendar source's adapter name.** The one place it's written: `src/env.js`, with today's value as its default. If Socle changes how it reads calendars, only this value changes. A test fails if the name appears anywhere else in the code | `src/env.js`; Vercel only to override |
| `SOCLE_OAUTH_CLIENT_ID` | EisenQ's client ID on Socle's Clerk. Public. *Not added yet* | Vercel, once Socle sends it |
| `SOCLE_OAUTH_CLIENT_SECRET` | That client's secret. *Not added yet* | 1Password and Vercel (Production only). Never the repository, an issue or a log |
| `SOCLE_AVAILABILITY_ACCOUNT` | The one EisenQ account that sees the feature. *Not added yet* | Vercel |

Per account, EisenQ will store the person's Socle tokens, encrypted like every other
credential (`…Enc`, `SETTINGS_ENCRYPTION_KEY`), and the person's ID in Availability. That is
all: see the privacy note.

## The steps, and where it stops for Marc

1. **Now, this change.** Documents, client and tests. Recorded answers only.
2. **Marc:** EisenQ's own legal review of the privacy note, then the request goes on an
   issue in Socle. *Stop: opening that issue changes Socle, so Marc says go.*
3. **Socle:** legal's comment, the owner's approval, the client ID back, its line deployed.
4. **Build the sign-in and the screens** in EisenQ, behind `SOCLE_AVAILABILITY_ACCOUNT`.
5. **First try, made-up person only:** a random ID, made-up hours, no calendar. Check
   `whoami`, register, ask, delete. Real answers replace the recorded ones.
6. **Calendars.** *Stop: this touches real calendar data. Only with Marc's yes at the time,
   and Socle's owner's yes to real use.*
7. **Marc as the person.** *Stop: only once Socle's owner says real people are allowed.*

Nothing here costs money on EisenQ's side: no new provider, no new paid service, no other
integration. If a step would, it stops for Marc first.

## Open points

- **Which ID stands for the person.** Socle expects a Contacts person ID. EisenQ has no
  Contacts access and asks for none. Asked in the request.
- **Query 1 or query 3.** The plan uses query 1 (`entity-free`). If the first try shows it
  answers `unknown` for the whole window when only part can't be read, query 3 with one
  person answers the readable part and the uncertain time separately. The first try decides.
- **The contract misses one schema** and lists a 429 the guide doesn't. Both are in the
  request, for Socle.
