"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { addDays } from "date-fns";
import { monthGrid, type CalendarItem } from "~/lib/planner-view";
import { busyEvents, type BusyAnswer } from "~/lib/planner-busy";

const FRESH_MS = 5 * 60_000;

/**
 * The person's calendar events around a day: their feeds, a month at a time
 * and kept while the page is open, so flipping between day, week and month
 * asks nothing new; and Socle's busy time on top when it's connected.
 */
export function useCalendars(connected: number, anchor: Date, socle: BusyAnswer | null) {
  const [months, setMonths] = useState<Record<string, CalendarItem[]>>({});
  const [loading, setLoading] = useState(false);
  const askedAt = useRef(new Map<string, number>());
  const key = `${anchor.getFullYear()}-${anchor.getMonth()}`;

  const load = useCallback(async (month: Date, id: string) => {
    if (Date.now() - (askedAt.current.get(id) ?? 0) < FRESH_MS) return;
    askedAt.current.set(id, Date.now());
    setLoading(true);
    try {
      const grid = monthGrid(month);
      const res = await fetch("/api/calendar/feeds", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
          rangeStart: grid[0]!.toISOString(),
          rangeEnd: addDays(grid.at(-1)!, 1).toISOString(),
        }),
      });
      if (!res.ok) throw new Error();
      const data = (await res.json()) as { groups?: { name: string; events: Omit<CalendarItem, "calendar">[] }[] };
      setMonths((prev) => ({ ...prev, [id]: (data.groups ?? []).flatMap((g) => g.events.map((e) => ({ ...e, calendar: g.name }))) }));
    } catch {
      // Asked again next time this month is opened, or the window is.
      askedAt.current.delete(id);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    // Feeds were added or removed: what's kept is no longer the whole picture.
    askedAt.current.clear();
    setMonths({});
  }, [connected]);

  useEffect(() => {
    if (!connected) return;
    const [year, month] = key.split("-").map(Number);
    const ask = () => void load(new Date(year!, month!, 1), key);
    ask();
    window.addEventListener("focus", ask);
    return () => window.removeEventListener("focus", ask);
  }, [connected, key, load]);

  const events = useMemo(() => {
    const feeds = months[key] ?? [];
    return socle ? [...feeds, ...busyEvents(socle.busy, feeds, socle.names?.events ?? [])] : feeds;
  }, [months, key, socle]);

  // Every calendar seen so far, so one doesn't leave the list in a month it has nothing in.
  const names = useMemo(
    () => [...new Set([...Object.values(months).flat(), ...events].map((e) => e.calendar))],
    [months, events],
  );
  return { events, names, loading };
}
