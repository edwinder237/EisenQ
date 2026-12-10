# Privacy note: EisenQ and Socle's Availability

**Reviewed** by Socle's legal on edwinder237/socle#297, 2026-12-08, and approved by Marc as
reviewed. One page, about a feature that is planned and not built
([the plan](../integrations/socle-availability.md)). Nothing real goes in before Socle lists
EisenQ's client and Marc says yes at the time.

**What it does.** EisenQ suggests when to do a task. To know when its owner is free, it asks
Socle's Availability, which reads the busy time of up to 2 of his own Google calendars. **For
the owner's account only** (the one account a server setting names): no other EisenQ account
sees the feature, and no one else's data goes in.

**The short version: EisenQ keeps no calendar data. Socle holds it, and reads Google through
Nylas.**

## What EisenQ stores

| What | Where | Until |
| --- | --- | --- |
| The owner's Socle access and refresh tokens | EisenQ's database, encrypted (AES-256-GCM), read only by the server | "Sign out of Socle", or the account is deleted |
| The owner's person ID in Availability (a UUID, no name in it) | EisenQ's database | "Remove my availability from Socle", or the account is deleted |
| The sign-in's one-time check values | An encrypted cookie only the server reads | 10 minutes |

Database backups hold the first two until the backups expire. Nothing else is stored.

**Never stored by EisenQ:** an event, a title, a place, a guest, a busy or free time, Socle's
answer, the Google account's address, the connect link, a Google token. EisenQ's server never
talks to Google or Nylas: Socle does. The owner's browser opens Nylas's and Google's sign-in
pages through the connect link.

## What EisenQ shows, to the signed-in owner only

- His free stretches for the next 7 days, and suggested times for a task. In Task Planning,
  his busy time from now to 13 days ahead, as "Busy" with "Calendar 1" or "Calendar 2", and
  the free time around it. Both stay inside the 14 days Socle reads.
- Why a time isn't free: a reason word and a time range, such as "busy, 10:00 to 12:00".
  Never what the event is, except in Task Planning and on "Today's schedule" for a calendar
  whose event names he turned on ("Event names", below).
- Each calendar as "Calendar 1" or "Calendar 2", with its status and when Socle last read it.
- "Can't tell", never "free", when Socle couldn't read a calendar.

An answer lives in the open page's memory and goes when the page closes. It isn't written to
the database, the browser's storage, a log, analytics, an error report, a notification or an
export. EisenQ's routes that carry an answer or a connect link tell the browser not to keep it.

## What EisenQ sends, and to whom

| To | What | Why |
| --- | --- | --- |
| Socle | The person ID, the label `person`, the owner's time zone and working hours | To register him |
| Socle | The Google account's address, typed at each connect and passed on once | So Socle refuses any other account. Socle keeps a hash of it for the link. Once the calendar is connected, Socle and Nylas keep the account's address itself, because reading the busy time needs it, until the calendar is removed |
| Socle | A time window and a length in minutes | The question. Never a task's title, text or ID |

Every call goes from EisenQ's server, never from the browser. **Socle** holds the person, the
working hours, each calendar's address and connection, and busy time from a day back to 14 days
ahead, with a change log of IDs only for 12 months. Its own review covers what it keeps and
for how long. **Signing in to Socle** goes through Socle's Clerk, which keeps the owner's consent
to EisenQ and the tokens it issues. Socle reads Google through **Nylas**, which is Socle's
provider, not EisenQ's. Nylas runs on its free plan, which Nylas describes as for testing: if
Nylas stops reading a calendar, EisenQ shows "can't tell". Socle, its Clerk and Nylas are in the
United States. **EisenQ adds no provider and no paid service.**

**Logs:** the status, the problem's type and Socle's request ID. Never a token, an ID, a
time, an address or the link. EisenQ's own addresses carry "calendar 1" or "2" at most, and
the return from Google carries one word (connected, refused or failed) and, when it failed, a
fixed reason word. The return from Socle's sign-in carries a one-time code that is spent once
used, and Vercel's request log keeps it about a day.

**AI:** none. An answer never reaches EisenQ's assistant, Gemini, the AI connectors (MCP) or a
Claude session working on EisenQ. Suggestions are plain rules. Tests and recordings hold
made-up data only, never the owner's real calendar.

## Deleting

- **Remove a calendar:** Socle deletes its busy time at once, and its access at Nylas just
  after. The owner then removes the access in his Google Account, where it shows under the name
  Google's consent page showed, not "EisenQ" or "Socle". EisenQ tells him so.
- **Remove my availability from Socle:** Socle deletes the person, its calendars' busy time
  and their access at Nylas. EisenQ erases the ID. Socle's change log keeps its rows, IDs only,
  for 12 months.
- **Sign out of Socle:** EisenQ revokes the refresh token at Socle's sign-in, where that's
  offered, and erases both tokens.
- **Delete the EisenQ account:** the owner removes his availability first. The deletion also
  asks Socle to delete the person, then erases everything of the account as it does today,
  tokens included. If Socle can't be reached then, EisenQ erases its own data anyway and logs
  the outcome without any ID. The owner then removes the access in his Google Account the same
  day, and deletes what's left in Socle by Socle's runbook.

## What the owner is told, in the app

- Before the Google sign-in: Nylas may show its own notice first, and Google's consent page
  says "see and download". That's Google's wording for calendar read access: Socle reads busy
  time, and event names on a calendar where you turned them on. If the page asks for anything more than calendars and sign-in identity (mail,
  contacts, files), press Cancel.
- Only each account's primary calendar counts, a day back to 14 days ahead. Private events
  count as busy, and show their names where you turned names on. Events marked free don't
  count, and an invitation not yet answered counts as busy.
  An answer can be an hour behind. So "free" can be wrong.
- To disconnect fully: remove the calendar here, then remove the access in the Google Account.

## Decided on review (edwinder237/socle#297)

1. **/privacy:** no section for the beta, while only the owner's account sees the feature. It
   gets one, after a new review, before any other account sees it.
2. **Socle unreachable at account deletion:** acceptable while the owner is the only person,
   as "Deleting" says.
3. **In-app wording:** as above.
4. **Task Planning's 13 days** (edwinder237/socle#317, 2026-12-09): acceptable. It asks
   nothing Socle doesn't already hold, and EisenQ keeps none of it.

*Not part of this: EisenQ's older "Calendar feeds" (iCal addresses the person pastes) is a
separate feature and doesn't change.*

---

## Where the beta, as built, differs from the note above

*Added by EisenQ on 2026-12-08. Not part of legal's text above, which stays word for word.
Reviewed by Socle's legal on edwinder237/socle#297 (its second comment, 2026-12-08), as worded
here. A change to any line, or a new line, goes back to legal.*

| The note says | The beta | Legal, on #297 |
| --- | --- | --- |
| "Planned and not built" | Built for the owner's account. The sign-in and the refresh come with Socle's shared client | Fine. The sign-in keeps to the note when it's built |
| EisenQ stores the access and refresh tokens | Nothing is stored yet: there's no sign-in. With Socle's shared client, the whole token set (access token, refresh token, expiry, scopes), encrypted as one value | As the note says |
| The person ID is in EisenQ's database | A server setting, `SOCLE_OWNER_PERSON_ID`, in EisenQ's Vercel Production only, marked Sensitive, and in 1Password. Not in the database or its backups. The owner enters it himself, never through a Claude session. Neither "Remove my availability" nor deleting the account erases it: the owner removes it when he ends the beta | Accepted |
| The time zone and working hours go to Socle, and EisenQ suggests times for a task | The time zone only, sent only when Socle has no such person, never over one it has. No suggestions on tasks: free time shows on the Availability screen | Narrower. Adding either later stays within the note |
| "Remove my availability from Socle": EisenQ erases the ID | Built: `DELETE /people/{id}`, only when the owner presses it, after a confirmation. It removes him from Availability for every app (EisenQ is the only one in the beta). The ID stays in the setting and the token stays, so connecting a calendar again registers him again | Accepted |
| "Sign out of Socle" | Named "Disconnect Socle". First it deletes the two calendars EisenQ connected in Socle: their busy time at once, their access at Nylas just after. Then it signs out: it revokes the refresh token where Socle's sign-in offers that, and erases the tokens. The person stays in Socle: "Remove my availability" deletes it. If Socle can't be reached or fails, nothing is deleted and the owner tries again. If Socle no longer takes the token after one refresh and one more try, the tokens are erased anyway, and the screen says the calendars weren't disconnected and how to stop them | Accepted. It goes further than the note, and it's safer: no calendar goes on being read after EisenQ has erased its token |
| Deleting the EisenQ account asks Socle to delete the person first | It doesn't call Socle: it erases the tokens with the rest of the account. Before deleting the account, the owner presses "Remove my availability", then "Disconnect Socle", and the screen says so. If he didn't, he removes the access in his Google Account the same day and deletes what's left in Socle by Socle's runbook | Accepted while the owner is the only person ("Decided on review", point 2). Before another account sees the feature, account deletion does both itself, after a new review |
| "Remove a calendar" | Named "Disconnect". Same effect | Same |
| Nylas, by name | The screen says "Socle's calendar provider" | Fine for the beta. The screen names Nylas before another account sees the feature |

What the owner is told in the app is on the screen as the note lists it.

## Since that review: the sign-in is built

*Added by EisenQ on 2026-12-08, after legal's second comment. Not reviewed. Legal wrote there
that a sign-in which keeps to the note needs no new review, and that Socle's main session
checks any difference when this merges. The table above is legal's wording, unchanged: its
first two lines describe the beta before the sign-in.*

**As legal described it:**

- The sign-in and the refresh are Socle's shared client, copied and not edited.
- EisenQ stores the whole token set (access token, refresh token, expiry, scopes), encrypted
  as one value.
- The sign-in's one-time check values (a state and a PKCE verifier) are in an encrypted
  cookie for 10 minutes. Only EisenQ's server reads it, only the callback gets it, and it's
  deleted on every return.
- No code, state or token is logged. A failed sign-in logs a status and fixed words for the
  step.
- A 401 counts as "Socle no longer takes the token" only after one refresh and one more try
  (E9). "Unreachable", a failed refresh and a 429 count as "try again": nothing is deleted.
- "Disconnect Socle" ends with the shared client's sign-out: revoke, then erase, after a 401
  and after a 403 too (E10).
- The screen's words are legal's, word for word (E11), with the sentence under "Connect
  Socle" that legal suggested.

**Differences, for the main session's check:**

| What | The beta | Why |
| --- | --- | --- |
| The check after sign-in | EisenQ asks `whoami` and expects Socle's name `eisenq` and the three Availability scopes. It doesn't look for `offline_access` there | That scope is for Socle's sign-in, and Socle's recorded `whoami` answer doesn't list it. If the check fails, EisenQ signs out again at once (revoke, then erase) |
| An erase without a revoke | Two cases. Socle's sign-in itself refuses the refresh token: the shared client erases the tokens, and there's nothing left to revoke. Or EisenQ's client ID or secret is missing from its settings: "Disconnect Socle" can't reach Socle's sign-in, so it erases EisenQ's copy only | Neither can be revoked from EisenQ. The second can't happen while the settings stay in place |
| Whether the revoke was confirmed | After "Disconnect Socle", the screen says the token was revoked, or that Socle's sign-in didn't confirm it | So the owner can report it once, as E10 asks |
| A log line when the calendars weren't disconnected | `disconnect-socle-calendars-left`, with the status, the problem's type and the request ID only | Legal suggested it |
| "Add me to Availability" | One press, shown only when Socle is connected and has no such person. It reads the person and, on a 404, registers it with the label `person` and the time zone. It never writes over a person Socle has, and nothing but that press runs it: not opening the screen, not "Ask Socle" | Legal's option A for the made-up first try (E3), built as described there. With the owner's real ID, pressing it is the first real connect |
| Busy time in Task Planning (Marc, 2026-12-08) | With Socle connected, Task Planning shows Socle's busy time as "Busy" blocks with "Calendar 1" or "Calendar 2", and counts free time around them. It's one more question of the same kind, from now to **13 days** ahead (the note says 7), asked when the owner opens Task Planning or presses "Ask again", at most once an hour otherwise. The answer stays in the open page's memory: not stored, not logged, not sent to the assistant, the AI connectors, a notification or an export. "Can't tell" is drawn as "Can't tell", never as free | In the note since edwinder237/socle#317 (legal, 2026-12-09). |
| Account deletion | Unchanged: it erases the tokens and doesn't call the sign-out | Legal would like it to. It changes the account-deletion flow, so Marc decides |

## Event names (edwinder237/socle#317)

*Added by EisenQ on 2026-12-09. **Not reviewed yet:** legal reviews this section before any
calendar's names go on (T9). Built against Socle's pull request edwinder237/socle#324 with
made-up data only, and not tried against Socle.*

**What it does.** In Task Planning, the owner sees the name of each event that makes him
busy, in place of "Busy", for a calendar whose names he turned on. Marc decided it on
edwinder237/socle#317 on 2026-12-09: "Yes, private names too". Legal's conditions are T1 to
T12 there, with T3, T4, T8, T10 and T12 as its follow-up replaced them.

**Who.** The owner's account only, as for the rest (E1). His own calendars only (T1). The
screen says: turn names on for your own personal Google account only, and leave them off for
a work or client account unless that organisation allows outside apps to read event details.

**What EisenQ shows.** Each event's name, its start, its end and whether it's all day. Every
event that makes him busy, private ones included (T4, his choice). Nothing else: no
description, place, guest or link, which Socle doesn't read either. A name is plain text,
never HTML or a link. Where names can't be read, the time shows as "Busy" and a line says so.

**What EisenQ stores of it: nothing.** A name lives in the open page's memory and goes when
the page closes, when names are turned off, or after an hour. It isn't written to the
database, the browser's storage, a cache, a log, analytics or an error report, and it isn't
sent to the assistant, Gemini, the AI connectors (MCP), a notification, the digest or an
export. EisenQ's route that carries names answers `Cache-Control: no-store`. Whether a
calendar's names are on is Socle's setting: EisenQ doesn't keep that either.

**What EisenQ sends.**

| To | What | Why |
| --- | --- | --- |
| Socle's sign-in | One more scope, `availability:event-titles`, asked for with the others | Without it Socle answers no name and can't turn names on |
| Socle | "Show" or "hide", for Calendar 1 or Calendar 2 | The setting, kept by Socle, off by default |
| Socle | The same time window as the busy-time question (from now to 13 days ahead) | To read the names behind that busy time |

Every call goes from EisenQ's server with the owner's own token. Socle reads the names
through Nylas for that one call and keeps none (T2). So event names pass through Nylas's
free plan too, which Marc accepted (T11).

**When.** At Task Planning's pace: when the owner opens it, when he presses "Ask again", and
at most once an hour otherwise. No timer.

**What the owner is told,** before every turn-on, word for word (T10):

> Show event names from this calendar? Socle will read each event's name through Nylas, its
> calendar provider, when you open Task Planning, and pass it to EisenQ, which shows it on
> this page only. Nothing stores it. Every event that makes you busy shows its name, private
> ones included. A name can say who you meet or why. An invitation shows the name its sender
> gave it. Don't share this screen with Claude. You can turn this off at any time.

Turning names off needs no question and takes effect at once: the page drops what it holds.

**Logs:** the status, the problem's type and Socle's request ID. Never a name.

**AI and tests:** no name reaches a Claude session, a chat, an issue, a test or a recording.
Tests and recordings use made-up names. A first live check reports statuses and counts only.

**Deleting.** "Disconnect" on a calendar, "Remove my availability" and "Disconnect Socle"
work as before. Socle deletes a calendar's names setting with the calendar.

**For legal's check: where this differs from, or adds to, what #317 describes**

| What | As built | Why |
| --- | --- | --- |
| Getting the new scope | A button, "Allow event names", starts Socle's sign-in again while Socle stays connected. The new tokens replace the old ones in EisenQ, encrypted as before. **Then EisenQ revokes the refresh token they replaced** at Socle's sign-in, the way "Disconnect Socle" revokes one. If Socle's sign-in doesn't confirm that revoke, the new tokens stay, and EisenQ logs one fixed line saying so: no token, no ID | "Disconnect Socle" first would disconnect both calendars. Asked by Socle before go-live, so no refresh token EisenQ dropped stays usable. Not tried against Socle's sign-in yet: a first live check, as a status only |
| Reading the setting | Opening the Availability screen asks Socle whether each connected calendar's names are on (one call per calendar). The setting only, never a name | To show "event names on" or "off" |
| One more call when Task Planning opens | After the busy-time question, EisenQ asks for names whenever the tokens carry the scope, also when no calendar has names on. Socle then answers none | EisenQ doesn't keep which calendars have names on |
| An event also in a calendar feed | Shown once, as the feed's, when the name and the time are the same | No duplicates. Calendar feeds (iCal) are a separate feature, outside this note |
| The provider's name in T10's words | Read from the calendar adapter's one setting and capitalised, not written in the screen's code. Today that gives legal's words exactly | Marc's rule: the adapter's name is in one setting, since Socle may change provider. If it does, the words change with it, and legal sees them first |
| The personal-account reminder | A sentence on the screen, next to the setting, outside T10's words | T1 |
| **Today's schedule, and when EisenQ asks (Marc, 2026-12-10)** | With Socle connected, the dashboard's "Today's schedule" shows the rest of today from the same answer as Task Planning: an event's name where names are on, "Busy" otherwise, "Can't tell" where Socle can't tell. So EisenQ now asks (busy time, then names) **when the dashboard opens**, not only when Task Planning opens; Task Planning opening, "Ask again" and turning a calendar's names on or off ask again, at most once an hour otherwise. No timer. Same window (from now to 13 days ahead), same page memory, nothing stored, logged or sent anywhere else | Marc's ask: "otherwise I can't see what's planned for today". **T10's words say "when you open Task Planning" and aren't changed here:** legal's to reword. A suggestion: "…when you open EisenQ or Task Planning, and pass it to EisenQ, which shows it in Task Planning and Today's schedule only." |
