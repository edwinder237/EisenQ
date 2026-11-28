import { type NextRequest, NextResponse } from "next/server";
import { sessionUserId } from "~/server/session";
import { z } from "zod";
import ical, { type VEvent } from "node-ical";
import { userSettingsCollection } from "~/server/db";
import { decrypt } from "~/server/crypto";
import { safeFetch } from "~/server/safe-fetch";

// Simple in-memory rate limiting
const rateLimitMap = new Map<string, { count: number; resetTime: number }>();
const RATE_LIMIT = 10; // requests per window (each request fetches N feeds)
const RATE_WINDOW = 60_000;

function checkRateLimit(ip: string): boolean {
  const now = Date.now();
  for (const [key, val] of rateLimitMap) {
    if (now > val.resetTime) rateLimitMap.delete(key);
  }
  const entry = rateLimitMap.get(ip);
  if (!entry || now > entry.resetTime) {
    rateLimitMap.set(ip, { count: 1, resetTime: now + RATE_WINDOW });
    return true;
  }
  if (entry.count >= RATE_LIMIT) return false;
  entry.count++;
  return true;
}

// Limits, so one feed can't hold a request for long: its size, the window
// asked for (the month view, padded to whole weeks, is the widest), and how
// many occurrences one recurring event, and a whole feed, may produce.
const MAX_FEED_BYTES = 5_000_000;
const MAX_RANGE_MS = 62 * 24 * 60 * 60 * 1000;
const MAX_OCCURRENCES_PER_EVENT = 500;
const MAX_EVENTS_PER_FEED = 2000;

// The feeds are the signed-in person's saved ones, read below: a feed's
// address is a secret, so the browser never holds it or sends it.
const bodySchema = z
  .object({
    timezone: z.string().max(50).default("UTC"),
    // Optional explicit window (ISO strings). When omitted, defaults to "today".
    rangeStart: z.string().datetime().optional(),
    rangeEnd: z.string().datetime().optional(),
  })
  .refine(
    ({ rangeStart, rangeEnd }) => {
      if (!rangeStart || !rangeEnd) return true;
      const span = Date.parse(rangeEnd) - Date.parse(rangeStart);
      return span >= 0 && span <= MAX_RANGE_MS;
    },
    { message: "The calendar window must end after it starts, and span at most 62 days" },
  );

export interface CalendarEvent {
  id: string;
  title: string;
  start: string;
  end: string;
  allDay: boolean;
  location?: string;
}

export interface CalendarGroup {
  name: string;
  events: CalendarEvent[];
  error: boolean;
}

/**
 * Returns start-of-day and end-of-day in the given IANA timezone as UTC Dates.
 * Uses the toLocaleString trick: parse "now" as a local date string in the target
 * timezone, extract y/m/d, then shift back to UTC.
 */
function getTodayBounds(timezone: string): { todayStart: Date; todayEnd: Date } {
  const now = new Date();
  // Represent now in the user's timezone as a parseable local datetime
  const localNow = new Date(now.toLocaleString("en-US", { timeZone: timezone }));
  const y = localNow.getFullYear();
  const m = localNow.getMonth();
  const d = localNow.getDate();
  // UTC offset: positive means the timezone is behind UTC (e.g. GMT-4 → +14400000ms)
  const utcOffset = now.getTime() - localNow.getTime();
  return {
    todayStart: new Date(new Date(y, m, d, 0, 0, 0, 0).getTime() + utcOffset),
    todayEnd:   new Date(new Date(y, m, d, 23, 59, 59, 999).getTime() + utcOffset),
  };
}

async function savedFeeds(userId: string): Promise<string[]> {
  const doc = await userSettingsCollection.findOne({ userId }, { projection: { icalUrlsEnc: 1 } });
  if (!doc?.icalUrlsEnc) return [];
  try {
    const urls = JSON.parse(decrypt(doc.icalUrlsEnc)) as unknown;
    return Array.isArray(urls) ? urls.filter((u): u is string => typeof u === "string").slice(0, 10) : [];
  } catch {
    return []; // corrupt/rotated key
  }
}

/** The body as text, or null once it passes `max` bytes (declared or actual). */
async function readCapped(res: Response, max: number): Promise<string | null> {
  const declared = Number(res.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > max) {
    await res.body?.cancel().catch(() => undefined);
    return null;
  }
  if (!res.body) return "";
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

async function parseFeed(
  url: string,
  index: number,
  rangeStart: Date,
  rangeEnd: Date,
): Promise<CalendarGroup> {
  const fallbackName = `Calendar ${index + 1}`;
  try {
    const feedRes = await safeFetch(url, {
      headers: { "User-Agent": "EisenQ Calendar/1.0" },
    });
    if (!feedRes.ok) return { name: fallbackName, events: [], error: true };

    const feedText = await readCapped(feedRes, MAX_FEED_BYTES);
    if (feedText === null) return { name: fallbackName, events: [], error: true };
    const calendarName = /^X-WR-CALNAME:(.+)$/m.exec(feedText)?.[1]?.trim() ?? fallbackName;
    const allComponents = ical.parseICS(feedText);

    const todayStart = rangeStart;
    const todayEnd = rangeEnd;

    const todayEvents: CalendarEvent[] = [];

    for (const component of Object.values(allComponents)) {
      if (todayEvents.length >= MAX_EVENTS_PER_FEED) break;
      if (!component || component.type !== "VEVENT") continue;
      // eslint-disable-next-line @typescript-eslint/no-unnecessary-type-assertion
      const event = component as VEvent;

      const start = event.start ? new Date(event.start) : null;
      const end = event.end ? new Date(event.end) : start;
      if (!start) continue;

      const eventTitle = typeof event.summary === "string" ? event.summary : "Untitled";
      const eventLocation = typeof event.location === "string" ? event.location : undefined;

      if (event.rrule) {
        const duration = end ? end.getTime() - start.getTime() : 0;
        let occurrences: Date[];
        try {
          // node-ical's recurrence library throws past 10,000 iterations: skip
          // that one event rather than lose the whole feed.
          occurrences = event.rrule.between(todayStart, todayEnd, true).slice(0, MAX_OCCURRENCES_PER_EVENT);
        } catch {
          continue;
        }
        for (const occ of occurrences.slice(0, MAX_EVENTS_PER_FEED - todayEvents.length)) {
          todayEvents.push({
            id: `${event.uid ?? ""}-${occ.toISOString()}`,
            title: eventTitle,
            start: occ.toISOString(),
            end: new Date(occ.getTime() + duration).toISOString(),
            allDay: event.datetype === "date",
            location: eventLocation,
          });
        }
        continue;
      }

      const eventEnd = end ?? start;
      if (start <= todayEnd && eventEnd >= todayStart) {
        todayEvents.push({
          id: String(event.uid ?? start.toISOString()),
          title: eventTitle,
          start: start.toISOString(),
          end: eventEnd.toISOString(),
          allDay: event.datetype === "date",
          location: eventLocation,
        });
      }
    }

    todayEvents.sort((a, b) => new Date(a.start).getTime() - new Date(b.start).getTime());
    return { name: calendarName, events: todayEvents, error: false };
  } catch {
    return { name: fallbackName, events: [], error: true };
  }
}

export async function POST(req: NextRequest) {
  try {
    const userId = await sessionUserId();
    if (!userId) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? "unknown";
    if (!checkRateLimit(ip)) {
      return NextResponse.json({ error: "Too many requests" }, { status: 429 });
    }

    let body: unknown;
    try {
      body = await req.json();
    } catch {
      return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
    }

    const parsed = bodySchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Invalid input" }, { status: 400 });
    }

    const { timezone, rangeStart, rangeEnd } = parsed.data;

    let start: Date;
    let end: Date;
    if (rangeStart && rangeEnd) {
      start = new Date(rangeStart);
      end = new Date(rangeEnd);
    } else {
      const bounds = getTodayBounds(timezone);
      start = bounds.todayStart;
      end = bounds.todayEnd;
    }

    const urls = await savedFeeds(userId);
    const groups = await Promise.all(urls.map((url, i) => parseFeed(url, i, start, end)));

    // POST responses are user-specific — must not be cached by CDN
    return NextResponse.json({ groups }, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    console.error("Calendar feeds API error:", err);
    return NextResponse.json({ error: "Failed to fetch calendar feeds" }, { status: 500 });
  }
}
