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
- **Google Calendar:** users must use the *Secret address in iCal format*; the public URL only
  works for public calendars.
