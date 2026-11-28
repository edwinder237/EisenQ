# Calendar feeds (iCal)

Today's events from up to 10 `.ics` feeds, shown beside the routine. Read-only.

- **Settings:** Integrations → Calendar feeds. `icalUrlsEnc`: an encrypted JSON array. A secret iCal URL is a
  credential, hence the encryption, and it never reaches the browser: Settings shows each feed as
  "configured · …last4", the last four characters before a fixed file name such as `/basic.ics`.
  `PUT /api/settings` takes `icalFeeds: { keep, add }`: the saved feeds to keep, by position, and
  the new addresses.
- **Route:** `POST /api/calendar/feeds` reads the signed-in person's saved feeds, fetches them and
  returns the events grouped by calendar, for today (start and end of day in the browser's time
  zone) or for `rangeStart`–`rangeEnd`. It uses `safeFetch`, sends
  `User-Agent: EisenQ Calendar/1.0`, takes the calendar name from `X-WR-CALNAME`, and
  rate-limits per IP (in memory, per instance).
- **Limits:** a feed over 5 MB is given up on (shown as an error), the window may span at most 62
  days (400 otherwise; the month view's padded weeks fit), one recurring event expands to at most
  500 occurrences, and a feed returns at most 2,000 events. A recurring event whose rule can't be
  expanded is skipped; the rest of its feed still shows.
- **Google Calendar:** users must use the *Secret address in iCal format*; the public URL only
  works for public calendars.
