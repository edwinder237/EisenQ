"use client";

import { useMemo, useState, type DragEvent } from "react";
import { addDays, addMonths, differenceInCalendarDays, format, isSameDay, isSameMonth, startOfDay, startOfMonth } from "date-fns";
import { ChevronLeft, ChevronRight, ListFilter, Sparkles, X } from "lucide-react";
import {
  QUADRANTS, bestSlot, clock, columns, dueLabel, eventSpan, freeSlots, isDone, isLate, minutesOf, monthGrid, plannedStart, slotReason, weekOf, within,
  type Busy, type CalendarItem, type PlannerTask, type Slot,
} from "~/lib/planner-view";
import { CheckRow, Menu, Panel, mix, tone, type PanelPlace } from "~/components/planner/parts";

export type PlannerSpan = "day" | "week" | "month";

const HOUR = 56;
export const CALENDAR_COLORS = ["#6fa3a0", "#a98bb5", "#c98f7a", "#948a74"];
export const colorOfTask = (t: PlannerTask) => QUADRANTS.find((q) => q.id === t.quadrant)!.color;
const HATCH = `repeating-linear-gradient(135deg, ${mix("var(--ink)", 7)} 0 6px, transparent 6px 12px)`;
const stripe = (color: string) => `inset 4px 0 0 ${color}`;
const span = (s: number, e: number) => {
  const a = new Date(s), b = new Date(e);
  const sameHalf = a.getHours() < 12 === b.getHours() < 12;
  return `${format(a, sameHalf ? "h:mm" : "h:mm a")} – ${format(b, "h:mm a")}`;
};

type Block =
  | { kind: "task"; start: number; end: number; title: string; task: PlannerTask; draft: boolean }
  | { kind: "event"; start: number; end: number; title: string; calendar: string; hidden: boolean };

interface DayData { day: Date; blocks: Block[]; allDay: { title: string; calendar: string }[]; due: PlannerTask[]; busy: Busy[] }

/** Everything on one day, and what makes its hours taken. */
export function dayData(day: Date, tasks: PlannerTask[], events: CalendarItem[], hidden: string[], drafts: Map<string, Date> | null, skip: string | null): DayData {
  const blocks: Block[] = [];
  const allDay: DayData["allDay"] = [];
  const busy: Busy[] = [];
  for (const e of events) {
    const { start, end } = eventSpan(e);
    const part = within(day, start, end);
    if (!part) continue;
    const off = hidden.includes(e.calendar);
    if (e.allDay) {
      if (!off) allDay.push({ title: e.title, calendar: e.calendar });
      if (e.blocks) busy.push({ ...part, title: e.title });
      continue;
    }
    blocks.push({ kind: "event", ...part, title: e.title, calendar: e.calendar, hidden: off });
    busy.push({ ...part, title: off ? e.calendar : e.title });
  }
  const due: PlannerTask[] = [];
  for (const t of tasks) {
    const draft = drafts?.get(t._id);
    const at = draft ?? plannedStart(t);
    if (at && isSameDay(at, day)) {
      const start = at.getTime();
      const end = start + minutesOf(t) * 60_000;
      blocks.push({ kind: "task", start, end, title: t.title, task: t, draft: !!draft });
      if (t._id !== skip) busy.push({ start, end, title: t.title });
    } else if (t.dueDate && !isDone(t) && isSameDay(new Date(t.dueDate), day) && (!at || t.plannedAt)) {
      due.push(t);
    }
  }
  return { day, blocks, allDay, due, busy: busy.sort((a, b) => a.start - b.start) };
}

export function CalendarPanel({ panel, view, anchor, now, tasks, events, calendars, hidden, armed, dragging, drafts, canDraft, canUndo, loading, onView, onAnchor, onHidden, onAddCalendar, onPick, onRelease, onUnplan, onOpen, onDragTask, onDraft, onKeepDraft, onDropDraft, onLeaveOut, onUndo }: {
  panel: PanelPlace;
  view: PlannerSpan;
  anchor: Date;
  now: Date;
  tasks: PlannerTask[];
  events: CalendarItem[];
  calendars: string[];
  hidden: string[];
  armed: PlannerTask | undefined;
  /** The armed task is being dragged, not picked for. */
  dragging: boolean;
  drafts: Map<string, Date> | null;
  canDraft: boolean;
  canUndo: boolean;
  loading: boolean;
  onView: (v: PlannerSpan, day?: Date) => void;
  onAnchor: (d: Date) => void;
  onHidden: (names: string[]) => void;
  onAddCalendar: () => void;
  onPick: (at: Date) => void;
  onRelease: () => void;
  onUnplan: () => void;
  onOpen: (id: string) => void;
  onDragTask: (id: string, e: DragEvent) => void;
  onDraft: () => void;
  onKeepDraft: () => void;
  onDropDraft: () => void;
  onLeaveOut: (id: string) => void;
  onUndo: () => void;
}) {
  const [menu, setMenu] = useState(false);
  const [over, setOver] = useState<number | null>(null);
  const days = useMemo(() => (view === "day" ? [startOfDay(anchor)] : view === "week" ? weekOf(anchor) : monthGrid(anchor)), [view, anchor]);
  const data = useMemo(() => days.map((d) => dayData(d, tasks, events, hidden, drafts, armed?._id ?? null)), [days, tasks, events, hidden, drafts, armed]);
  const colorOf = (name: string) => CALENDAR_COLORS[Math.max(0, calendars.indexOf(name)) % CALENDAR_COLORS.length]!;

  // The hours shown: 8 to 8, stretched to whatever sits outside, and to leave room for tonight.
  const hoursOf = (ms: number, day: Date) => (ms - startOfDay(day).getTime()) / 3_600_000;
  const shownToday = days.some((d) => isSameDay(d, now));
  const from = Math.min(8, ...data.flatMap((d) => d.blocks.map((b) => Math.floor(hoursOf(b.start, d.day)))));
  const to = Math.min(24, Math.max(20, shownToday ? now.getHours() + 3 : 0, ...data.flatMap((d) => d.blocks.map((b) => Math.ceil(hoursOf(b.end, d.day))))));

  const minutes = armed ? minutesOf(armed) : 60;
  const slots = armed && view !== "month" ? data.map((d) => freeSlots(d.day, from, to, d.busy, minutes, now)) : [];
  // One suggestion on the whole calendar: today if there's room, else the next day with some.
  const bestDay = dragging ? -1 : slots.findIndex((s) => s.length > 0);
  const best = bestDay >= 0 ? bestSlot(slots[bestDay]!, minutes) : undefined;

  const current = view === "day" ? isSameDay(anchor, now) : view === "week" ? days.some((d) => isSameDay(d, now)) : isSameMonth(anchor, now);
  const first = days[0]!, last = days.at(-1)!;
  const year = (d: Date) => (d.getFullYear() === now.getFullYear() ? "" : `, ${d.getFullYear()}`);
  const title = view === "day" ? format(anchor, "EEE, MMM d") + year(anchor)
    : view === "week" ? (isSameMonth(first, last) ? `${format(first, "MMMM d")} – ${format(last, "d")}${year(last)}` : `${format(first, "MMM d")} – ${format(last, "MMM d")}${year(last)}`)
      : format(anchor, "MMMM") + (year(anchor) && ` ${anchor.getFullYear()}`);
  const step = (by: number) => onAnchor(view === "day" ? addDays(anchor, by) : view === "week" ? addDays(anchor, by * 7) : addMonths(startOfMonth(anchor), by));
  const away = differenceInCalendarDays(anchor, now);

  const wide = view !== "day";
  const shownCount = calendars.length - hidden.filter((h) => calendars.includes(h)).length;
  const counts = (name: string) => {
    const week = weekOf(anchor);
    return events.filter((e) => { const s = eventSpan(e); return e.calendar === name && week.some((d) => within(d, s.start, s.end)); }).length;
  };

  const controls = (
    <div className="flex items-center gap-0.5">
        <Menu open={menu} onClose={() => setMenu(false)} label="Calendars shown" width={288} align="right"
          trigger={
            <button aria-haspopup="true" aria-expanded={menu} aria-label={`Calendars, ${shownCount} of ${calendars.length} shown`} title="Calendars" onClick={() => setMenu(!menu)}
              className={`relative flex items-center justify-center gap-2 h-11 min-w-11 rounded-[11px] text-[14.5px] font-medium whitespace-nowrap ${wide ? "px-3.5" : ""}`}
              style={tone(menu || (wide && shownCount < calendars.length))}>
              <ListFilter size={18} color={shownCount < calendars.length ? "var(--accent)" : "currentColor"} />
              {wide && <span className="max-sm:hidden">{shownCount < calendars.length ? `${shownCount} of ${calendars.length} calendars` : "Calendars"}</span>}
              {!wide && shownCount < calendars.length && <span aria-hidden className="absolute top-[9px] right-2 w-2 h-2 rounded-full" style={{ background: "var(--go)" }} />}
            </button>
          }>
          {calendars.map((name) => (
            <CheckRow key={name} label={name} on={!hidden.includes(name)} color={colorOf(name)} tick="var(--go-fg)" count={`${counts(name)} this week`}
              onClick={() => onHidden(hidden.includes(name) ? hidden.filter((h) => h !== name) : [...hidden, name])} />
          ))}
          {!calendars.length && <p className="px-3 py-2.5 text-[14.5px]" style={{ color: "var(--muted)" }}>{loading ? "Loading your calendars…" : "No calendar connected yet."}</p>}
          <div className="flex items-center mt-1.5 px-1 pt-1" style={{ borderTop: "1px solid var(--surface-bd)", color: "var(--accent)" }}>
            {calendars.length > 0 && <button onClick={() => onHidden(shownCount < calendars.length ? [] : calendars)} className="h-11 px-2 text-[14.5px]">{shownCount < calendars.length ? "Show all" : "Hide all"}</button>}
            <button onClick={() => { setMenu(false); onAddCalendar(); }} className="ml-auto h-11 px-2 text-[14.5px]">Add a calendar ›</button>
          </div>
        </Menu>
        <div role="group" aria-label="Planner shows" className="flex gap-0.5">
          {(["day", "week", "month"] as const).map((v) => (
            <button key={v} aria-pressed={view === v} onClick={() => onView(v)} className="h-11 px-[13px] md:max-xl:px-[10px] rounded-[11px] text-[14.5px] font-medium capitalize" style={tone(view === v)}>{v}</button>
          ))}
        </div>
    </div>
  );

  return (
    <Panel id="planner" title="Planner" controls={controls} {...panel}>
      <div className="flex flex-col px-4 pt-3.5 pb-4 min-w-0">
        {/* What's on the calendar, or what it's waiting for */}
        {armed ? (
          <div className="flex items-center gap-2.5 min-h-[54px] mb-2.5 py-1 pr-1 pl-3.5 rounded-[12px]" role="status" style={{ border: "1px solid var(--edge)", background: "var(--task)" }}>
            <span className="flex-1 min-w-0 text-[15px] leading-[1.3]">
              {dragging ? "Drop on a time:" : "Pick a time for"} <strong className="font-semibold">{armed.title}</strong>
              <span className="block mt-0.5 text-[13.5px]" style={{ color: "var(--muted)" }}>
                {view === "month" ? "Open a week to see the times" : dragging ? "Any empty time works" : best ? "The gold one, or any empty time" : "Nothing free that long here. Try another day"}
              </span>
            </span>
            {plannedStart(armed) && !dragging && <button onClick={onUnplan} className="h-11 px-2 text-[14px] underline">Unplan</button>}
            <button onClick={onRelease} className="h-11 px-3 text-[14px] underline">Cancel</button>
          </div>
        ) : drafts ? (
          <div className="flex items-center gap-2.5 min-h-[54px] mb-2.5 py-[5px] pr-[5px] pl-3.5 rounded-[12px]" role="status" style={{ border: "1px solid var(--accent)", background: "var(--task)" }}>
            <Sparkles size={18} color="var(--accent)" className="shrink-0" />
            <span className="flex-1 min-w-0 leading-[1.3]">
              <span className="block text-[15px] font-semibold">{drafts.size} {drafts.size === 1 ? "task" : "tasks"} drafted</span>
              <span className="block text-[13px]" style={{ color: "var(--muted)" }}>Late ones first{view === "week" ? ". The weekend stays free." : ""}</span>
            </span>
            <button onClick={onDropDraft} className="h-11 px-2 text-[14.5px]" style={{ color: "var(--ink2)" }}>Cancel</button>
            <button onClick={onKeepDraft} className="h-11 px-4 rounded-[9px] text-[15px] font-semibold whitespace-nowrap" style={{ background: "var(--go)", color: "var(--go-fg)" }}>Keep plan</button>
          </div>
        ) : null}

        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 min-h-[50px] pb-3">
          <div className="flex flex-[1_0_auto] items-center -ml-2">
            <button aria-label={`Previous ${view}`} onClick={() => step(-1)} className="pv-row flex items-center justify-center w-9 h-11 shrink-0 rounded-[10px]" style={{ color: "var(--ink2)" }}><ChevronLeft size={18} /></button>
            <div className="min-w-0 px-0.5">
              <div className="text-[17px] font-semibold whitespace-nowrap" aria-live="polite">{title}</div>
              {current
                ? <div className="text-[14px]" style={{ color: "var(--accent)" }}>{view === "day" ? "Today" : view === "week" ? "This week" : "Pick a day to open its week"}</div>
                : <button onClick={() => onAnchor(startOfDay(now))} className="block text-[14px] underline underline-offset-2" style={{ color: "var(--accent)" }}>
                    {view === "day" && away === 1 ? "Tomorrow · back to today" : view === "day" && away === -1 ? "Yesterday · back to today" : "Back to today"}
                  </button>}
            </div>
            <button aria-label={`Next ${view}`} onClick={() => step(1)} className="pv-row flex items-center justify-center w-9 h-11 shrink-0 rounded-[10px]" style={{ color: "var(--ink2)" }}><ChevronRight size={18} /></button>
          </div>
          {!armed && !drafts && canUndo && <button onClick={onUndo} className="h-11 px-2.5 text-[15px] underline" style={{ color: "var(--accent)" }}>Undo plan</button>}
          {!armed && !drafts && !canUndo && canDraft && current && view !== "month" && (
            <button onClick={onDraft} className="pv-row flex items-center gap-2 h-11 px-3.5 rounded-[11px] text-[15px] font-semibold whitespace-nowrap" style={{ color: "var(--accent)", border: `1px solid ${mix("var(--accent)", 60)}` }}>
              <Sparkles size={17} />{view === "week" ? "Plan my week" : "Plan my day"}
            </button>
          )}
        </div>

        {view === "month"
          ? <Month data={data} anchor={anchor} now={now} colorOf={colorOf} onDay={(d) => onView("week", d)} />
          : (
            <div className={wide ? "pv-scroll overflow-x-auto" : undefined}>
              <div style={{ minWidth: wide ? 840 : undefined }}>
                <Heads data={data} wide={wide} now={now} colorOf={colorOf} onOpen={onOpen} onDragTask={onDragTask} onRelease={onRelease} />
                <div className="grid" style={{ gridTemplateColumns: `${wide ? 64 : 58}px repeat(${days.length}, minmax(0, 1fr))` }}>
                  <div>
                    {Array.from({ length: to - from }, (_, i) => (
                      <div key={i} className="pr-2.5 text-right text-[13px] whitespace-nowrap" style={{ height: HOUR, color: "var(--muted)" }}>
                        <span className="relative -top-2">{i === 0 && wide ? "" : format(new Date(2026, 0, 1, from + i), "h a")}</span>
                      </div>
                    ))}
                  </div>
                  {data.map((d, i) => (
                    <DayColumn key={d.day.getTime()} data={d} from={from} to={to} wide={wide} now={now} armed={!!armed} dragging={dragging} slots={slots[i] ?? []} best={bestDay === i ? best : undefined}
                      over={over} colorOf={colorOf} onOver={setOver} onPick={(at) => { setOver(null); onPick(at); }} onOpen={onOpen} onDragTask={onDragTask}
                      onRelease={() => { setOver(null); onRelease(); }} onLeaveOut={onLeaveOut} />
                  ))}
                </div>
              </div>
            </div>
          )}
        {view === "day" && !armed && !drafts && !data[0]!.blocks.length && (
          <p className="mt-3 mx-1 text-[14px] leading-normal" style={{ color: "var(--muted)" }}>{loading ? "Loading your calendars…" : "Drag a task here, or press Plan and pick a time."}</p>
        )}
      </div>
    </Panel>
  );
}

function Heads({ data, wide, now, colorOf, onOpen, onDragTask, onRelease }: {
  data: DayData[]; wide: boolean; now: Date; colorOf: (n: string) => string; onOpen: (id: string) => void; onDragTask: (id: string, e: DragEvent) => void; onRelease: () => void;
}) {
  const any = data.some((d) => d.allDay.length || d.due.length);
  const chip = "block w-full min-h-7 px-2.5 rounded-[7px] text-[13.5px] font-semibold text-left truncate leading-7";
  return (
    <div className="grid" style={{ gridTemplateColumns: `${wide ? 64 : 58}px repeat(${data.length}, minmax(0, 1fr))` }}>
      {wide && (
        <>
          <span />
          {data.map(({ day }) => {
            const today = isSameDay(day, now);
            return (
              <div key={day.getTime()} className="flex items-center justify-center gap-2 h-[54px]" style={{ color: today ? "var(--accent)" : day < startOfDay(now) ? "var(--muted)" : "var(--ink)" }}>
                <span className="text-[15px]">{format(day, "EEE")}</span>
                <span className="flex items-center justify-center min-w-[34px] h-[34px] px-1.5 rounded-full text-[19px] font-semibold" style={today ? { background: "var(--go)", color: "var(--go-fg)" } : undefined}>{day.getDate()}</span>
              </div>
            );
          })}
        </>
      )}
      {any && (
        <>
          <span className="pt-[7px] pr-2.5 text-right text-[13px] whitespace-nowrap" style={{ color: "var(--muted)" }}>All day</span>
          {data.map(({ day, allDay, due }) => {
            const rows = [
              ...allDay.map((e, i) => <span key={`e${i}`} title={e.title} className={chip} style={{ background: "rgba(128,128,128,0.2)", boxShadow: stripe(colorOf(e.calendar)) }}>{e.title}</span>),
              ...due.map((t) => (
                <button key={t._id} draggable onDragStart={(e) => onDragTask(t._id, e)} onDragEnd={onRelease} onClick={() => onOpen(t._id)} title={`${t.title}: ${dueLabel(t, now)}`} className={chip}
                  style={{ background: mix(colorOfTask(t), 16), color: isLate(t, now) ? "var(--late)" : "var(--ink)" }}>Due: {t.title}</button>
              )),
            ];
            const most = wide ? 2 : 4;
            return (
              <div key={day.getTime()} className="flex flex-col gap-1 min-w-0 px-1 py-[3px]" style={{ borderLeft: wide ? "1px solid var(--line)" : undefined }}>
                {rows.length > most ? rows.slice(0, most - 1) : rows}
                {rows.length > most && <span className="px-2.5 text-[13px]" style={{ color: "var(--muted)" }}>+ {rows.length - most + 1} more</span>}
              </div>
            );
          })}
        </>
      )}
      {/* Room for the first hour's label, which sits on its line. */}
      <div className="col-span-full h-2.5" />
    </div>
  );
}

function DayColumn({ data, from, to, wide, now, armed, dragging, slots, best, over, colorOf, onOver, onPick, onOpen, onDragTask, onRelease, onLeaveOut }: {
  data: DayData; from: number; to: number; wide: boolean; now: Date; armed: boolean; dragging: boolean; slots: Slot[]; best: Slot | undefined; over: number | null;
  colorOf: (n: string) => string; onOver: (at: number | null) => void; onPick: (at: Date) => void; onOpen: (id: string) => void;
  onDragTask: (id: string, e: DragEvent) => void; onRelease: () => void; onLeaveOut: (id: string) => void;
}) {
  const { day, blocks, busy } = data;
  const midnight = startOfDay(day).getTime();
  const top = (ms: number) => ((ms - midnight) / 3_600_000 - from) * HOUR;
  const today = isSameDay(day, now);
  const placed = columns(blocks.filter((b) => b.kind === "task" || !b.hidden || armed));
  return (
    <div className="relative min-w-0" style={{
      height: (to - from) * HOUR,
      borderLeft: wide ? "1px solid var(--line)" : undefined,
      background: `repeating-linear-gradient(to bottom, var(--line) 0 1px, transparent 1px ${HOUR}px)${wide && today ? `, ${mix("var(--accent)", 7)}` : ""}`,
    }}>
      {placed.map((b) => {
        const height = Math.max(24, (b.end - b.start) / 3_600_000 * HOUR - 5);
        const box = { top: top(b.start) + 3, height, left: `calc(${(b.col / b.cols) * 100}% + ${wide ? 4 : 0}px)`, width: `calc(${100 / b.cols}% - ${wide ? 8 : b.cols > 1 ? 4 : 0}px)` };
        const roomy = height >= 42;
        const past = b.end < now.getTime();
        const words = (color: string, done = false, sub: string, small = "var(--muted)") => (
          <>
            <span className={`block ${wide ? "text-[14px]" : "text-[15px]"} font-semibold leading-[1.3] truncate`} style={{ color, textDecoration: done ? "line-through" : undefined }}>{b.title}</span>
            {roomy && <span className="block text-[13px] leading-[1.35] truncate" style={{ color: small }}>{sub}</span>}
          </>
        );
        const shape = `absolute flex flex-col overflow-hidden rounded-[9px] text-left ${roomy ? "px-3 pt-1.5" : "px-3 justify-center"}`;
        if (b.kind === "event") {
          if (b.hidden) return <div key={`${b.start}${b.title}`} className={`${shape} justify-center text-[14px]`} style={{ ...box, background: HATCH, color: "var(--muted)" }}><span className="truncate">Busy · {b.calendar}</span></div>;
          return (
            <div key={`${b.start}${b.title}`} title={`${b.title}, ${span(b.start, b.end)}, ${b.calendar}`} className={shape}
              style={{ ...box, background: mix("#8a8068", 26, "var(--card)"), border: "1px solid rgba(128,128,128,0.55)", boxShadow: stripe(colorOf(b.calendar)), opacity: armed || past ? 0.6 : 1 }}>
              {words("var(--ink)", false, wide ? clock(new Date(b.start), true) : `${clock(new Date(b.start))} · ${b.calendar}`)}
            </div>
          );
        }
        const color = colorOfTask(b.task);
        if (b.draft) {
          return (
            <div key={b.task._id} className="absolute flex items-center overflow-hidden rounded-[9px] pl-3" style={{ ...box, background: mix(color, 15, "var(--card)"), border: "1.5px dashed var(--go)" }}>
              <span className="flex-1 min-w-0">{words("var(--ink)", false, clock(new Date(b.start)), "var(--ink2)")}</span>
              <button aria-label={`Leave out: ${b.title}`} title="Leave it out" onClick={() => onLeaveOut(b.task._id)} className="flex items-center justify-center w-9 h-full shrink-0" style={{ color: "var(--ink2)" }}><X size={15} /></button>
            </div>
          );
        }
        const done = isDone(b.task);
        return (
          <button key={b.task._id} draggable={!done} onDragStart={(e) => onDragTask(b.task._id, e)} onDragEnd={onRelease} onClick={() => onOpen(b.task._id)}
            title={`${b.title}, ${span(b.start, b.end)}`} className={shape}
            style={{ ...box, background: mix(color, 26, "var(--card)"), border: `1px solid ${color}`, opacity: armed ? 0.6 : past ? 0.75 : 1, cursor: done ? "pointer" : "grab" }}>
            {words(done ? "var(--muted)" : "var(--ink)", done, wide ? clock(new Date(b.start), true) : span(b.start, b.end), "var(--ink2)")}
          </button>
        );
      })}
      {slots.map((s) => {
        const at = s.start.getTime();
        const isBest = best?.start.getTime() === at;
        const isOver = dragging && over === at;
        const tall = s.minutes === 60;
        return (
          <button key={at} className={`pv-slot ${isBest || isOver ? "lit" : ""} absolute flex flex-col justify-center rounded-[9px] text-left font-semibold ${wide ? "px-2 text-[13px]" : "px-3 text-[15px]"}`}
            aria-label={`Plan for ${format(s.start, "EEEE")} at ${clock(s.start)}${isBest ? ", the best time" : ""}`}
            onClick={() => onPick(s.start)}
            onDragEnter={(e) => { e.preventDefault(); onOver(at); }}
            onDragOver={(e) => { e.preventDefault(); if (over !== at) onOver(at); }}
            onDragLeave={() => { if (over === at) onOver(null); }}
            onDrop={(e) => { e.preventDefault(); onPick(s.start); }}
            style={{ top: top(at) + 3, height: (tall ? HOUR : HOUR / 2) - 5, left: wide ? 4 : 0, right: wide ? 4 : 0, ...(isBest || isOver ? { background: "var(--go)", color: "var(--go-fg)" } : {}) }}>
            <span className="truncate max-w-full">{isOver ? `${wide ? "Drop at" : "Drop here ·"} ${clock(s.start, wide)}` : dragging ? "" : isBest ? `${wide ? "Best" : "Best time ·"} ${clock(s.start)}` : `Plan at ${clock(s.start)}`}</span>
            {isBest && tall && !wide && <span className="truncate max-w-full text-[13px] font-medium">{slotReason(s, busy)}</span>}
          </button>
        );
      })}
    </div>
  );
}

function Month({ data, anchor, now, colorOf, onDay }: { data: DayData[]; anchor: Date; now: Date; colorOf: (n: string) => string; onDay: (d: Date) => void }) {
  return (
    <div className="pv-scroll overflow-x-auto">
      <div className="grid min-w-[840px]" style={{ gridTemplateColumns: "repeat(7, minmax(0, 1fr))" }}>
        {data.slice(0, 7).map(({ day }) => <span key={day.getTime()} className="px-3.5 pt-1 pb-2.5 text-[14px]" style={{ color: "var(--muted)" }}>{format(day, "EEE")}</span>)}
        {data.map(({ day, blocks, allDay, due }, i) => {
          const today = isSameDay(day, now);
          const items = [
            ...allDay.map((e) => ({ title: e.title, bg: "rgba(128,128,128,0.2)", bar: stripe(colorOf(e.calendar)) })),
            ...due.map((t) => ({ title: `Due: ${t.title}`, bg: mix(colorOfTask(t), 16), bar: "none" })),
            ...blocks.filter((b) => b.kind === "task" || !b.hidden).sort((a, b) => a.start - b.start).map((b) => (b.kind === "task"
              ? { title: b.title, bg: mix(colorOfTask(b.task), 26, "var(--card)"), bar: "none" }
              : { title: b.title, bg: mix("#8a8068", 26, "var(--card)"), bar: stripe(colorOf(b.calendar)) })),
          ];
          const shown = items.length > 3 ? items.slice(0, 2) : items;
          const dim = !isSameMonth(day, anchor) || day < startOfDay(now);
          return (
            <button key={day.getTime()} onClick={() => onDay(day)} aria-label={`${format(day, "MMMM d")}, ${items.length} ${items.length === 1 ? "item" : "items"}. Open its week`}
              className="pv-row flex flex-col items-stretch gap-1 min-w-0 h-[124px] pt-2 px-2 text-left"
              style={{ borderTop: "1px solid var(--line)", borderLeft: i % 7 ? "1px solid var(--line)" : undefined, color: dim ? "var(--muted)" : "var(--ink)" }}>
              <span className="self-start flex items-center justify-center min-w-7 h-7 px-1.5 rounded-full text-[15px] font-semibold" style={today ? { background: "var(--go)", color: "var(--go-fg)" } : undefined}>{day.getDate()}</span>
              {shown.map((x, k) => <span key={k} className="px-2 py-px rounded-[6px] text-[13px] leading-[1.4] truncate" style={{ background: x.bg, boxShadow: x.bar }}>{x.title}</span>)}
              {items.length > 3 && <span className="px-2 text-[13px]" style={{ color: "var(--muted)" }}>+ {items.length - 2} more</span>}
            </button>
          );
        })}
      </div>
    </div>
  );
}
