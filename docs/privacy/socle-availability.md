# Privacy note: EisenQ and Socle's Availability

**For EisenQ's own legal review.** One page, about a beta for one account
([how it's built](../integrations/socle-availability.md)). Marc approved the first version
on 2026-12-08. The beta is narrower in four places, listed at the end: they need his yes
too. Nothing real goes in before Socle's own review and Marc's yes.

**What it does.** EisenQ shows its owner when he's free. To know, it asks
Socle, which reads the busy time of up to 2 of his Google calendars. **For the owner's
account only:** no other EisenQ account sees the feature.

**The short version: EisenQ keeps no calendar data. Socle holds it.**

## What EisenQ stores

| What | Where | Until |
| --- | --- | --- |
| The person's Socle refresh token | EisenQ's database, encrypted (AES-256-GCM, key in Vercel and 1Password), read only by the server, never logged | "Disconnect Socle", or the account is deleted |
| The sign-in's one-time check values. *Not built yet: comes with the sign-in* | An encrypted cookie only the server reads | 10 minutes |

Database backups hold the token until the backups expire. Nothing else is stored. The
access token it's exchanged for lives in the server's memory for one request.

**A setting, not stored data:** the owner's ID in Availability (his Contacts person ID, a
UUID with no name in it) is a server setting in Vercel. It's never in the database, the
page, an address or a log.

**Never stored by EisenQ:** an event, a title, a place, a guest, a busy or free time, Socle's
answer, the Google account's address, Google's sign-in link, a Google token. EisenQ never
talks to Google: Socle does.

## What EisenQ shows, to the signed-in owner only

- His free stretches for the next 7 days, when he asks.
- Why a time isn't free: a reason word and a time range, such as "busy, 10:00 to 12:00".
  Never what the event is: Socle doesn't have that either.
- Each calendar as "Calendar 1" or "Calendar 2", with its status and when Socle last read it.
- "Can't tell", never "free", when Socle couldn't read a calendar.

An answer lives in the open page's memory and goes when the page closes. It isn't written to
the database, the browser's storage, a log, analytics, a notification or an export.

## What EisenQ sends, and to whom

| To | What | Why |
| --- | --- | --- |
| Socle | The person's ID, the label `person` and his time zone. Only if Socle doesn't have him yet | To register him |
| Socle | The Google account's address, typed at each connect and passed on once | So Socle refuses any other account. Socle keeps only a hash |
| Socle | A time window and a length in minutes | The question. Never a task's title, text or ID |

Every call goes from EisenQ's server, never from the browser. **Socle** holds the person
and the calendars' busy time, and its own review covers what it keeps and for
how long. Socle reads Google through **Nylas** today, which is Socle's provider, not EisenQ's.
**EisenQ adds no provider and no paid service.**

**Logs:** the status, the problem's type and Socle's request ID. Never a token, an ID, a
time, an address or the link. EisenQ's own addresses carry "calendar 1" or "2" at most, and
the return from Google carries one word (connected, refused or failed) and, when it failed, a
fixed reason word.

**AI:** none. An answer never reaches EisenQ's assistant, Gemini, or the AI connectors (MCP).

## Deleting

- **Disconnect, on a calendar:** Socle deletes its busy time at once and its access just
  after. The owner then removes the access in his Google Account, where it shows under the
  name Google's consent page showed, not "EisenQ" or "Socle". EisenQ tells him so.
- **Disconnect Socle:** EisenQ deletes the token. Nothing in Socle changes: a calendar still
  connected stays read until it's disconnected. EisenQ says so before he confirms.
- **Delete the EisenQ account:** EisenQ erases everything of the account as it does today,
  the token included. Nothing in Socle changes.
- **The person in Socle:** EisenQ never deletes him. He is the owner's own Contacts person,
  which other apps may use. The owner deletes him in Socle, as its guide says.

## What the owner must be told, in the app

- Google's consent page says "see and download": that is Google's wording for calendar read
  access. Socle reads busy time only.
- Only each account's primary calendar counts, a day back to 14 days ahead, and an answer
  can be an hour behind. So "free" can be wrong.
- Disconnecting Socle doesn't stop Socle reading a calendar that's still connected.

All three are on the screen.

## What changed since the version Marc approved

1. **One token, not two.** Only the refresh token is stored. The access token isn't.
2. **The person's ID is a setting,** not stored data.
3. **No "Remove my availability from Socle".** EisenQ doesn't delete the person, by button
   or when the account is deleted, because he is the owner's shared Contacts person.
4. **No working hours, no suggested times.** The beta sends a time zone and shows free time.

## For legal to decide

1. Does `/privacy` need a section on this before real use, while only the owner uses it?
2. After "Disconnect Socle" or an account deletion, Socle keeps reading a calendar that was
   left connected, until the owner disconnects it in Socle. Acceptable, with the warning?
3. Anything to add to the in-app wording above?

*Not part of this: EisenQ's older "Calendar feeds" (iCal addresses the person pastes) is a
separate feature and doesn't change.*
