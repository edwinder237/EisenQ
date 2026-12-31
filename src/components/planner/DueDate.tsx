"use client";

import { useState } from "react";
import { addDays, addMonths, format, isSameDay, isSameMonth, startOfDay, startOfMonth } from "date-fns";
import { Calendar, ChevronLeft, ChevronRight } from "lucide-react";
import { DAY_ONLY_HOUR, clock, dueLabel, dueTimeMatters, isLate, monthGrid, type PlannerTask, type TaskPatch } from "~/lib/planner-view";
import { Menu, SERIF, mix } from "~/components/planner/parts";

const CHIP = "flex items-center gap-[7px] h-[34px] px-[13px] rounded-full text-[13.5px] whitespace-nowrap";
const SQUARE = "flex items-center justify-center w-10 h-10 rounded-[10px]";

/** The due date chip and its calendar. Picking a day saves; a time is only there once asked for. */
export function DueDate({ task, now, onChange }: { task: PlannerTask; now: Date; onChange: (patch: TaskPatch) => void }) {
  const [open, setOpen] = useState(false);
  const due = task.dueDate ? new Date(task.dueDate) : null;
  const timed = dueTimeMatters(task);
  const late = isLate(task, now);
  const today = startOfDay(now);
  const [month, setMonth] = useState(startOfMonth(now));
  const show = () => { setMonth(startOfMonth(due && due > now ? due : now)); setOpen(!open); };

  const set = (day: Date, minutes: number | null) => {
    const at = startOfDay(day);
    at.setMinutes(minutes ?? DAY_ONLY_HOUR * 60);
    onChange({ dueDate: at.toISOString(), dueHasTime: minutes !== null });
  };
  const minutes = due && timed ? due.getHours() * 60 + due.getMinutes() : null;
  const nudge = (by: number) => { if (due && minutes !== null) set(due, Math.min(23 * 60 + 30, Math.max(0, minutes + by))); };

  return (
    <Menu open={open} onClose={() => setOpen(false)} label="Due date" width={324}
      trigger={
        <button onClick={show} aria-haspopup="true" aria-expanded={open} className={CHIP}
          aria-label={due ? `${dueLabel(task, now)}. Change the due date` : "Add a due date"}
          style={due
            ? { border: `1px solid ${open ? "var(--accent)" : "transparent"}`, background: late ? mix("#dc2626", 22, "var(--task)") : "var(--chip)", color: late ? "var(--late)" : "inherit", fontWeight: late ? 600 : 400 }
            : { border: "1px dashed var(--line)", color: "var(--muted)" }}>
          {due ? <><Calendar size={14} className="shrink-0" />{dueLabel(task, now)}</> : "+ Due date"}
        </button>
      }>
      <div className="p-1.5">
        <div className="flex gap-1.5">
          {([["Today", 0], ["Tomorrow", 1], ["Next week", 7]] as const).map(([name, days]) => {
            const day = addDays(today, days);
            const on = !!due && isSameDay(due, day);
            return (
              <button key={name} onClick={() => { set(day, minutes); setOpen(false); }}
                className="flex-auto h-[38px] px-2 rounded-[10px] text-[14px] font-semibold whitespace-nowrap"
                style={on ? { background: "var(--go)", color: "var(--go-fg)", border: "1px solid transparent" } : { border: "1px solid var(--line)" }}>
                {name}
              </button>
            );
          })}
        </div>
        <div className="flex items-center mt-2.5 mb-0.5">
          <span aria-live="polite" className="flex-1 pl-2.5 text-[20px]" style={SERIF}>{format(month, month.getFullYear() === now.getFullYear() ? "MMMM" : "MMMM yyyy")}</span>
          <button className={SQUARE} aria-label="Earlier month" disabled={isSameMonth(month, now)} onClick={() => setMonth(addMonths(month, -1))}
            style={{ color: "var(--ink2)", opacity: isSameMonth(month, now) ? 0.35 : 1 }}><ChevronLeft size={18} /></button>
          <button className={SQUARE} aria-label="Later month" onClick={() => setMonth(addMonths(month, 1))} style={{ color: "var(--ink2)" }}><ChevronRight size={18} /></button>
        </div>
        <div className="grid grid-cols-7 justify-items-center gap-y-0.5">
          {["M", "T", "W", "T", "F", "S", "S"].map((w, i) => <span key={i} aria-hidden className="h-6 text-[13px] leading-6" style={{ color: "var(--muted)" }}>{w}</span>)}
          {monthGrid(month).map((day) => {
            if (!isSameMonth(day, month)) return <span key={day.getTime()} className="w-[38px] h-[38px]" />;
            const past = day < today;
            const on = !!due && isSameDay(day, due);
            const isNow = isSameDay(day, now);
            return (
              <button key={day.getTime()} disabled={past} aria-pressed={on} onClick={() => set(day, minutes)}
                aria-label={`${format(day, "EEEE, MMMM d")}${isNow ? ", today" : ""}`}
                className="w-[38px] h-[38px] rounded-full text-[14.5px]"
                style={{
                  border: `1.5px solid ${isNow && !on ? "var(--accent)" : "transparent"}`,
                  background: on ? (past ? mix("#dc2626", 45, "var(--task)") : "var(--go)") : "transparent",
                  color: on && !past ? "var(--go-fg)" : "var(--ink)", fontWeight: on || isNow ? 700 : 400, opacity: past && !on ? 0.4 : 1,
                }}>
                {day.getDate()}
              </button>
            );
          })}
        </div>
        {due && (
          <div className="flex items-center min-h-11 mt-2.5 pt-2" style={{ borderTop: "1px solid var(--line)" }}>
            {minutes === null ? (
              <button onClick={() => set(due < today ? today : due, 17 * 60)} className="h-10 px-2.5 text-[14.5px] font-semibold" style={{ color: "var(--accent)" }}>+ Add a time</button>
            ) : (
              <>
                <button className={`${SQUARE} text-[20px]`} aria-label="30 minutes earlier" onClick={() => nudge(-30)} style={{ color: "var(--ink2)" }}>−</button>
                <span aria-live="polite" className="min-w-[76px] text-[15px] font-semibold text-center">{clock(due)}</span>
                <button className={`${SQUARE} text-[20px]`} aria-label="30 minutes later" onClick={() => nudge(30)} style={{ color: "var(--ink2)" }}>+</button>
              </>
            )}
            <span className="flex-1" />
            <button onClick={() => { onChange({ dueDate: null }); setOpen(false); }} className="h-10 px-2.5 text-[14.5px]" style={{ color: "var(--ink2)" }}>Clear</button>
          </div>
        )}
      </div>
    </Menu>
  );
}
