# Privacy note: EisenQ and Socle's Availability

**For EisenQ's own legal review.** One page, about a feature that is planned and not built
([the plan](../integrations/socle-availability.md)). Legal advises and Marc decides. Nothing
real goes in before that review, Socle's own, and Marc's yes.

**What it does.** EisenQ suggests when to do a task. To know when its owner is free, it asks
Socle, which reads the busy time of up to 2 of his Google calendars. **For the owner's
account only:** no other EisenQ account sees the feature.

**The short version: EisenQ keeps no calendar data. Socle holds it.**

## What EisenQ stores

| What | Where | Until |
| --- | --- | --- |
| The person's Socle access and refresh tokens | EisenQ's database, encrypted (AES-256-GCM), read only by the server | "Sign out of Socle", or the account is deleted |
| The person's ID in Availability (a random-looking UUID, no name in it) | EisenQ's database | "Remove my availability from Socle", or the account is deleted |
| The sign-in's one-time check values | An encrypted cookie only the server reads | 10 minutes |

Database backups hold the first two until the backups expire. Nothing else is stored.

**Never stored by EisenQ:** an event, a title, a place, a guest, a busy or free time, Socle's
answer, the Google account's address, Google's sign-in link, a Google token. EisenQ never
talks to Google: Socle does.

## What EisenQ shows, to the signed-in owner only

- His free stretches for the next 7 days, and suggested times for a task.
- Why a time isn't free: a reason word and a time range, such as "busy, 10:00 to 12:00".
  Never what the event is: Socle doesn't have that either.
- Each calendar as "Calendar 1" or "Calendar 2", with its status and when Socle last read it.
- "Can't tell", never "free", when Socle couldn't read a calendar.

An answer lives in the open page's memory and goes when the page closes. It isn't written to
the database, the browser's storage, a log, analytics, a notification or an export.

## What EisenQ sends, and to whom

| To | What | Why |
| --- | --- | --- |
| Socle | The person's ID, the label `person`, his time zone and working hours | To register him |
| Socle | The Google account's address, typed at each connect and passed on once | So Socle refuses any other account. Socle keeps only a hash |
| Socle | A time window and a length in minutes | The question. Never a task's title, text or ID |

Every call goes from EisenQ's server, never from the browser. **Socle** holds the person, the
working hours and the calendars' busy time, and its own review covers what it keeps and for
how long. Socle reads Google through **Nylas** today, which is Socle's provider, not EisenQ's.
**EisenQ adds no provider and no paid service.**

**Logs:** the status, the problem's type and Socle's request ID. Never a token, an ID, a
time, an address or the link. EisenQ's own addresses carry "calendar 1" or "2" at most, and
the return from Google carries one word (connected, refused or failed) and, when it failed, a
fixed reason word.

**AI:** none. An answer never reaches EisenQ's assistant, Gemini, or the AI connectors (MCP).
Suggestions are plain rules.

## Deleting

- **Remove a calendar:** Socle deletes its busy time at once and its access just after. The
  owner then removes the access in his Google Account, where it shows under the name
  Google's consent page showed, not "EisenQ" or "Socle". EisenQ tells him so.
- **Remove my availability from Socle:** Socle deletes the person, the sources and the busy
  time. EisenQ erases the ID.
- **Sign out of Socle:** EisenQ erases both tokens.
- **Delete the EisenQ account:** EisenQ asks Socle to delete the person, then erases
  everything of the account as it does today, tokens included.

## What the owner must be told, in the app

- Google's consent page says "see and download": that is Google's wording for calendar read
  access. Socle reads busy time only.
- Only each account's primary calendar counts, a day back to 14 days ahead, and an answer
  can be an hour behind. So "free" can be wrong.

## For legal to decide

1. Does `/privacy` need a section on this before real use, while only the owner uses it?
2. If Socle can't be reached as an account is deleted, EisenQ erases its own data anyway and
   the person stays in the owner's space in Socle, for him to delete by hand. Acceptable?
3. Anything to add to the in-app wording above?

*Not part of this: EisenQ's older "Calendar feeds" (iCal addresses the person pastes) is a
separate feature and doesn't change.*
