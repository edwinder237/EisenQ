"use client";

import type { MaintenanceSeason } from "~/lib/maintenance-schedule";

// "Hours" (from / due by) and "Season" (active between two days every year),
// shared by the routine and maintenance editors. Empty strings / null = unset.

export interface HoursSeasonValue {
  startTime: string;
  dueTime: string;
  season: MaintenanceSeason | null;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;
const FIELD = { background: "var(--field)", border: "1px solid var(--field-bd)", color: "var(--ink)" } as const;

/** True when both times are set and the window doesn't end after it starts. */
export function hoursInvalid(v: Pick<HoursSeasonValue, "startTime" | "dueTime">): boolean {
  return !!v.startTime && !!v.dueTime && v.startTime >= v.dueTime;
}

function daysIn(month: number) {
  return new Date(2024, month, 0).getDate(); // leap year: Feb 29 allowed
}

export function HoursSeasonFields({ value, onChange, quietNote }: {
  value: HoursSeasonValue;
  onChange: (next: HoursSeasonValue) => void;
  /** What "quiet" means for this kind of item, shown under the season. */
  quietNote: string;
}) {
  const label = (t: string) => (
    <div className="text-[11px] uppercase tracking-[0.08em] mb-1.5" style={{ color: "var(--muted)" }}>{t}</div>
  );

  const monthDay = (which: "start" | "end") => {
    const [mm = 1, dd = 1] = (value.season?.[which] ?? "01-01").split("-").map(Number);
    const set = (m: number, d: number) => {
      if (!value.season) return;
      const day = Math.min(d, daysIn(m));
      onChange({ ...value, season: { ...value.season, [which]: `${String(m).padStart(2, "0")}-${String(day).padStart(2, "0")}` } });
    };
    const style = { ...FIELD, padding: "6px 8px" } as const;
    return (
      <span className="inline-flex gap-1">
        <select aria-label={`Season ${which} month`} value={mm} onChange={(e) => set(Number(e.target.value), dd)} className="text-[13px] rounded-[9px] outline-none" style={style}>
          {MONTHS.map((name, i) => <option key={name} value={i + 1}>{name}</option>)}
        </select>
        <select aria-label={`Season ${which} day`} value={dd} onChange={(e) => set(mm, Number(e.target.value))} className="text-[13px] rounded-[9px] outline-none" style={style}>
          {Array.from({ length: daysIn(mm) }, (_, i) => i + 1).map((d) => <option key={d} value={d}>{d}</option>)}
        </select>
      </span>
    );
  };

  const timeInput = (key: "startTime" | "dueTime", aria: string) => (
    <input type="time" value={value[key]} aria-label={aria}
      onChange={(e) => onChange({ ...value, [key]: e.target.value })}
      className="text-[13px] rounded-[9px] outline-none" style={{ ...FIELD, padding: "6px 9px" }} />
  );

  return (
    <>
      <div className="mb-3.5">
        {label("Hours · optional")}
        <div className="flex flex-wrap items-center gap-2 text-[12.5px]" style={{ color: "var(--ink3)" }}>
          <span>From</span>
          {timeInput("startTime", "From")}
          <span>due by</span>
          {timeInput("dueTime", "Due by")}
          {(value.startTime || value.dueTime) && (
            <button type="button" onClick={() => onChange({ ...value, startTime: "", dueTime: "" })} className="text-[12px]" style={{ color: "var(--muted)" }}>Clear</button>
          )}
        </div>
        {hoursInvalid(value) && <div className="text-[11.5px] mt-1" style={{ color: "var(--tag-fg)" }}>The window has to end after it starts.</div>}
      </div>
      <div className="mb-3.5">
        {label("Season · optional")}
        {value.season ? (
          <>
            <div className="flex flex-wrap items-center gap-2 text-[12.5px]" style={{ color: "var(--ink3)" }}>
              <span>Active</span>
              {monthDay("start")}
              <span>→</span>
              {monthDay("end")}
              <span>every year</span>
              <button type="button" onClick={() => onChange({ ...value, season: null })} className="text-[12px]" style={{ color: "var(--muted)" }}>Remove</button>
            </div>
            <div className="text-[11.5px] mt-1" style={{ color: "var(--muted)" }}>{quietNote}</div>
          </>
        ) : (
          <button type="button" onClick={() => onChange({ ...value, season: { start: "04-01", end: "12-01" } })}
            className="text-[12.5px] rounded-[8px]" style={{ padding: "6px 12px", color: "var(--ink3)", background: "var(--chip)" }}>
            + Only part of the year
          </button>
        )}
      </div>
    </>
  );
}
