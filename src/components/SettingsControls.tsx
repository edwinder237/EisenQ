"use client";

import type { ReactNode } from "react";
import type { MaintenanceSeason } from "~/lib/maintenance-schedule";

// Small controls shared by the Routines & maintenance settings screens:
// an accessible switch, a card section with a switch in its header, a
// segmented control, and a month + day picker for seasons.

export function Switch({ on, onToggle, label }: { on: boolean; onToggle: () => void; label: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      onClick={onToggle}
      className="relative shrink-0 rounded-full"
      style={{ width: 46, height: 28, background: on ? "var(--pill-active)" : "var(--field-bd)", transition: "background .15s" }}
    >
      <span className="absolute rounded-full" style={{ top: 3, left: on ? 21 : 3, width: 22, height: 22, background: on ? "var(--btn-fg)" : "var(--muted)", transition: "left .15s" }} />
    </button>
  );
}

/** A rounded card; its header row can carry a switch, and `children` show below it. */
export function ToggleCard({ title, hint, on, onToggle, children }: {
  title: string;
  hint?: string;
  on: boolean;
  onToggle: () => void;
  children?: ReactNode;
}) {
  return (
    <section className="rounded-[14px] overflow-hidden" style={{ background: "var(--field)", border: "1px solid var(--line2)" }}>
      <div className="flex items-center justify-between gap-3" style={{ padding: "12px 14px", minHeight: 52 }}>
        <span className="flex flex-col gap-0.5 min-w-0">
          <span className="text-[14.5px]" style={{ color: "var(--ink)" }}>{title}</span>
          {hint && <span className="text-[12px]" style={{ color: "var(--muted)" }}>{hint}</span>}
        </span>
        <Switch on={on} onToggle={onToggle} label={title} />
      </div>
      {on && children && <div style={{ padding: "0 14px 14px" }}>{children}</div>}
    </section>
  );
}

export function Segmented<T extends string>({ value, options, onChange, label }: {
  value: T;
  options: { id: T; label: string }[];
  onChange: (v: T) => void;
  label: string;
}) {
  return (
    <div role="radiogroup" aria-label={label} className="grid gap-1 rounded-[12px]"
      style={{ gridTemplateColumns: `repeat(${options.length}, minmax(0, 1fr))`, padding: 4, background: "var(--field)", border: "1px solid var(--field-bd)" }}>
      {options.map((o) => {
        const on = o.id === value;
        return (
          <button key={o.id} type="button" role="radio" aria-checked={on} onClick={() => onChange(o.id)}
            className="rounded-[9px] text-[13.5px] whitespace-nowrap"
            style={{ minHeight: 40, padding: "0 8px", fontWeight: on ? 600 : 400, color: on ? "var(--ink)" : "var(--muted)", background: on ? "var(--chip)" : "transparent" }}>
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

/** Uppercase field label used across the settings screens. */
export function FieldLabel({ children }: { children: ReactNode }) {
  return <span className="text-[11px] uppercase tracking-[0.14em]" style={{ color: "var(--muted)" }}>{children}</span>;
}

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"] as const;
const daysIn = (month: number) => new Date(2024, month, 0).getDate(); // leap year: Feb 29 allowed

/** "Starts" / "Ends" month + day pickers for a yearly season. */
export function SeasonPicker({ value, onChange }: { value: MaintenanceSeason; onChange: (s: MaintenanceSeason) => void }) {
  const one = (which: "start" | "end", label: string) => {
    const [mm = 1, dd = 1] = value[which].split("-").map(Number);
    const set = (m: number, d: number) =>
      onChange({ ...value, [which]: `${String(m).padStart(2, "0")}-${String(Math.min(d, daysIn(m))).padStart(2, "0")}` });
    const style = { minHeight: 44, padding: "0 10px", background: "var(--drawer)", border: "1px solid var(--field-bd)", color: "var(--ink)" } as const;
    return (
      <div className="flex flex-col gap-1">
        <span className="text-[12px]" style={{ color: "var(--muted)" }}>{label}</span>
        <div className="flex gap-1.5">
          <select aria-label={`${label} month`} value={mm} onChange={(e) => set(Number(e.target.value), dd)} className="flex-1 min-w-0 text-[14px] rounded-[10px] outline-none" style={style}>
            {MONTHS.map((name, i) => <option key={name} value={i + 1}>{name}</option>)}
          </select>
          <select aria-label={`${label} day`} value={dd} onChange={(e) => set(mm, Number(e.target.value))} className="w-[64px] text-[14px] rounded-[10px] outline-none" style={style}>
            {Array.from({ length: daysIn(mm) }, (_, i) => i + 1).map((d) => <option key={d} value={d}>{d}</option>)}
          </select>
        </div>
      </div>
    );
  };
  return <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">{one("start", "Starts")}{one("end", "Ends")}</div>;
}

/** From (optional) / Due by time inputs. */
export function TimeWindow({ startTime, dueTime, onChange }: {
  startTime: string;
  dueTime: string;
  onChange: (next: { startTime: string; dueTime: string }) => void;
}) {
  const style = { minHeight: 44, padding: "0 10px", background: "var(--drawer)", border: "1px solid var(--field-bd)", color: "var(--ink)" } as const;
  const invalid = hoursInvalid({ startTime, dueTime });
  return (
    <>
      <div className="grid grid-cols-2 gap-2.5">
        <label className="flex flex-col gap-1 text-[12px]" style={{ color: "var(--muted)" }}>
          From · optional
          <input type="time" value={startTime} onChange={(e) => onChange({ startTime: e.target.value, dueTime })} className="text-[14px] rounded-[10px] outline-none" style={style} />
        </label>
        <label className="flex flex-col gap-1 text-[12px]" style={{ color: "var(--muted)" }}>
          Due by
          <input type="time" value={dueTime} onChange={(e) => onChange({ startTime, dueTime: e.target.value })} className="text-[14px] rounded-[10px] outline-none" style={style} />
        </label>
      </div>
      {invalid && <div className="text-[12px] mt-1.5" style={{ color: "var(--tag-fg)" }}>The window has to end after it starts.</div>}
    </>
  );
}

/** True when both times are set and the window doesn't end after it starts. */
export function hoursInvalid(v: { startTime: string; dueTime: string }): boolean {
  return !!v.startTime && !!v.dueTime && v.startTime >= v.dueTime;
}
