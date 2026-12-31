"use client";

import { useState, type DragEvent, type ReactNode, type Ref } from "react";
import { CalendarPlus, Check, Target } from "lucide-react";
import {
  QUADRANTS, compareTasks, dueLabel, isDone, isLate, isLeftover, isListed, leftoverTitle, plannedLabel, plannedStart, shortMinutes,
  type PlannerTask, type Quadrant,
} from "~/lib/planner-view";
import { CheckRow, Chevron, Grip, Menu, Panel, SERIF, mix, planTone, tone, type PanelPlace } from "~/components/planner/parts";
import type { PlannerGoal } from "~/components/planner/TaskDetails";

/** Rows shown per quadrant while more than one is on. */
const FEW = 4;

export function PrioritiesPanel({ panel, box, tasks, goals, now, loading, shown, openId, armedId, draggedId, drafts, wide, listHidden, details, onShown, onOpen, onPlan, onDragTask, onRelease, onMoveToToday, onPickDay, onEliminate, onAdd }: {
  panel: PanelPlace;
  box: Ref<HTMLElement>;
  tasks: PlannerTask[];
  goals: PlannerGoal[];
  now: Date;
  loading: boolean;
  shown: Quadrant[];
  openId: string | null;
  armedId: string | null;
  draggedId: string | null;
  drafts: Map<string, Date> | null;
  /** The planner has taken the room (week or month): the quadrants fold into a menu. */
  wide: boolean;
  /** The open task takes the list's place. */
  listHidden: boolean;
  details: ReactNode;
  onShown: (q: Quadrant[]) => void;
  onOpen: (id: string) => void;
  onPlan: (id: string) => void;
  onDragTask: (id: string, e: DragEvent) => void;
  onRelease: () => void;
  onMoveToToday: (tasks: PlannerTask[]) => void;
  onPickDay: (id: string) => void;
  onEliminate: (id: string) => void;
  onAdd: (q: Quadrant) => void;
}) {
  const [menu, setMenu] = useState(false);
  const [leftOpen, setLeftOpen] = useState(false);

  const listed = tasks.filter((t) => isListed(t, now)).sort(compareTasks);
  // A drafted leftover is on the calendar already, waiting to be kept.
  const left = listed.filter((t) => isLeftover(t, now) && !drafts?.has(t._id));
  const rest = listed.filter((t) => !isLeftover(t, now) || drafts?.has(t._id));
  const inQuadrant = (q: Quadrant) => rest.filter((t) => t.quadrant === q);
  const openIn = (q: Quadrant) => inQuadrant(q).filter((t) => !isDone(t));
  const single = shown.length === 1;
  const roomy = single && !openId && !wide;
  const tight = wide || !!openId;
  // The one row that says what to do next: the first task of the first quadrant shown, once nothing is left over.
  const lead = left.length ? undefined : QUADRANTS.filter((q) => shown.includes(q.id)).map((q) => openIn(q.id)[0]).find(Boolean);

  const toggle = (q: Quadrant) => {
    const next = shown.includes(q) ? shown.filter((x) => x !== q) : [...shown, q];
    if (next.length) onShown(next);
  };
  const all = shown.length === QUADRANTS.length;
  const showAll = () => onShown(all ? ["important-not-urgent"] : QUADRANTS.map((q) => q.id));

  const controls = wide ? (
    <Menu open={menu} onClose={() => setMenu(false)} label="Quadrants shown" width={264} align="right"
      trigger={
        <button aria-haspopup="true" aria-expanded={menu} aria-label={`Quadrants, ${shown.length} of 4 shown`} onClick={() => setMenu(!menu)}
          className="flex items-center gap-[9px] h-11 pl-3.5 pr-3 rounded-[11px] text-[15px] font-medium whitespace-nowrap" style={{ background: "var(--chip)" }}>
          {QUADRANTS.filter((q) => shown.includes(q.id)).map((q) => <span key={q.id} aria-hidden className="w-[9px] h-[9px] rounded-full" style={{ background: q.color }} />)}
          {all ? "All" : single ? QUADRANTS.find((q) => q.id === shown[0])!.name : `${shown.length} quadrants`}
          <Chevron />
        </button>
      }>
      {QUADRANTS.map((q) => <CheckRow key={q.id} label={q.name} color={q.color} on={shown.includes(q.id)} count={openIn(q.id).length} onClick={() => toggle(q.id)} />)}
      <div className="mt-1.5 px-1 pt-1" style={{ borderTop: "1px solid var(--surface-bd)" }}>
        <button onClick={showAll} className="h-11 px-2 text-[14.5px]" style={{ color: "var(--accent)" }}>{all ? "Only Schedule" : "Show all"}</button>
      </div>
    </Menu>
  ) : (
    <div role="group" aria-label="Quadrants shown" className="flex flex-wrap gap-1.5">
      <button aria-pressed={all} onClick={showAll} className="h-9 px-3.5 rounded-full text-[14px]" style={all ? { background: "var(--chip)" } : { color: "var(--muted)" }}>All</button>
      {QUADRANTS.map((q) => {
        const on = shown.includes(q.id);
        return (
          <button key={q.id} aria-pressed={on} onClick={() => toggle(q.id)} className="flex items-center gap-[7px] h-9 px-[13px] rounded-full text-[14px] whitespace-nowrap"
            style={on ? { background: "var(--chip)" } : { color: "var(--muted)" }}>
            <span className="w-2 h-2 rounded-full" style={{ border: `1.5px solid ${q.color}`, background: on ? q.color : "transparent" }} />
            {q.name} <span style={{ color: "var(--muted)" }}>{openIn(q.id).length}</span>
          </button>
        );
      })}
    </div>
  );

  const row = (t: PlannerTask, first: boolean) => {
    const done = isDone(t);
    const isLead = t === lead;
    const at = plannedStart(t);
    const draft = drafts?.get(t._id);
    const late = isLate(t, now);
    const picking = armedId === t._id && !draggedId;
    const goal = goals.find((g) => g.id === t.goalId);
    const color = QUADRANTS.find((q) => q.id === t.quadrant)!.color;
    const meta = done ? "Done" : [dueLabel(t, now), t.duration ? shortMinutes(t.duration) : ""].filter(Boolean).join(" · ") || "No date";
    const planText = picking ? "Pick a time" : draft ? `Draft ${plannedLabel(draft, now).replace(/^Today /, "")}` : at ? plannedLabel(at, now) : "Plan";
    return (
      <div key={t._id} draggable={!done} onDragStart={(e) => onDragTask(t._id, e)} onDragEnd={onRelease}
        className={`flex items-center gap-x-3 gap-y-2.5 px-2.5 py-[9px] rounded-[13px] ${isLead ? "flex-wrap min-h-[88px]" : "min-h-[66px]"}`}
        style={{
          cursor: done ? undefined : "grab", opacity: draggedId === t._id ? 0.45 : 1,
          background: done ? "transparent" : first ? mix(color, 17, "var(--task)") : "var(--task)",
          border: `1px ${draggedId === t._id ? "dashed" : "solid"} ${picking || t._id === openId ? "var(--accent)" : first && !done ? mix(color, 50, "var(--task)") : "var(--task-bd)"}`,
        }}>
        {done ? <span className="w-[17px] shrink-0" /> : <Grip />}
        <button onClick={() => onOpen(t._id)} className="min-w-0 text-left" style={{ flex: `1 1 ${isLead ? "200px" : "0"}` }}>
          {isLead && <span className="block mb-[3px] text-[14px] font-semibold" style={{ color: "var(--accent)" }}>{late ? "Late. Do this first" : "Do this next"}</span>}
          <span className="block font-semibold leading-[1.3] break-words" style={{ fontSize: isLead ? (roomy ? 23 : 19) : 17, color: done ? "var(--muted)" : "var(--ink)", textDecoration: done ? "line-through" : undefined }}>{t.title}</span>
          <span className="flex items-center gap-3 mt-0.5 text-[14px]" style={{ color: late ? "var(--late)" : "var(--muted)" }}>
            <span className="whitespace-nowrap">{meta}</span>
            {goal && (
              <span title={`Goal: ${goal.title}`} className="flex items-center gap-1.5 min-w-0" style={{ color: "var(--accent)" }}>
                {goal.icon ? <span aria-hidden className="text-[13px] leading-none">{goal.icon}</span> : <Target aria-hidden size={15} strokeWidth={2.2} className="shrink-0" />}
                {roomy && <span className="min-w-0 truncate max-sm:hidden">{goal.title}</span>}
              </span>
            )}
          </span>
        </button>
        {!done && (
          <button onClick={() => onPlan(t._id)} aria-label={`${at ? `Planned for ${plannedLabel(at, now)}, change the time` : "Plan a time"}: ${t.title}`}
            className="flex items-center gap-2 h-11 px-3.5 shrink-0 rounded-[11px] text-[14.5px] font-semibold whitespace-nowrap" style={planTone(picking, !!at && !draft, isLead && !draft)}>
            {at && !picking && !draft ? <Check size={17} strokeWidth={2.6} /> : <CalendarPlus size={17} />}{planText}
          </button>
        )}
      </div>
    );
  };

  const smallButton = "h-10 px-[11px] rounded-[9px] text-[14.5px] whitespace-nowrap";
  return (
    <Panel id="priorities" title="Priorities" controls={controls} box={box} {...panel}>
      {/* As tall as the window or the panel beside it, whichever is more; the list and the task scroll inside. */}
      <div className="flex flex-1 items-stretch min-w-0 md:[contain:size] md:min-h-[max(740px,calc(100vh-210px))]">
        {!listHidden && (
          <div className="pv-scroll flex flex-col gap-3.5 min-w-0 p-3.5 overflow-y-auto" style={{ flex: openId ? "0 1 440px" : "1 1 100%", borderRight: openId ? "1px solid var(--edge)" : undefined }}>
            {left.length > 0 && (
              <section aria-label={leftoverTitle(left, now)} className="mb-1.5 rounded-[13px]" style={{ border: "1px solid var(--task-bd)", background: "var(--task)" }}>
                <div className="flex flex-wrap items-center gap-x-3 gap-y-2 min-h-[76px] pl-3 pr-2.5 py-2.5">
                  <button onClick={() => setLeftOpen(!leftOpen)} aria-expanded={leftOpen} className="flex-1 min-w-[200px] text-left">
                    <span className="flex items-center gap-2">
                      <span className="inline-flex items-center h-7 px-3 rounded-full text-[15px] font-semibold whitespace-nowrap" style={{ background: "#dc2626", color: "#fff" }}>{leftoverTitle(left, now)}</span>
                      <Chevron up={leftOpen} color="var(--muted)" />
                    </span>
                    {!leftOpen && <span className="block mt-[5px] pl-0.5 text-[14px] truncate" style={{ color: "var(--muted)" }}>{left.map((t) => t.title).join(", ")}</span>}
                  </button>
                  <button onClick={() => onMoveToToday(left)} className="h-11 px-4 shrink-0 rounded-[11px] text-[14.5px] font-semibold whitespace-nowrap" style={{ background: "var(--go)", color: "var(--go-fg)" }}>{left.length > 1 && !tight ? "Move all to today" : "Move to today"}</button>
                </div>
                {leftOpen && (
                  <div className="px-2.5 pb-1">
                    {left.map((t) => {
                      const picking = armedId === t._id && !draggedId;
                      return (
                        <div key={t._id} draggable onDragStart={(e) => onDragTask(t._id, e)} onDragEnd={onRelease} className="flex flex-wrap items-center min-h-10 cursor-grab"
                          style={{ borderTop: "1px solid var(--line)", opacity: draggedId === t._id ? 0.45 : 1 }}>
                          <Grip />
                          <button onClick={() => onOpen(t._id)} className="flex flex-1 items-center gap-2.5 min-w-[120px] h-10 pl-3 text-[15.5px] text-left">
                            <span className="min-w-0 truncate">{t.title}</span>
                            {!tight && <span className="text-[14px] whitespace-nowrap max-sm:hidden" style={{ color: "var(--muted)" }}>{QUADRANTS.find((q) => q.id === t.quadrant)!.name}</span>}
                          </button>
                          {!tight && <button onClick={() => onMoveToToday([t])} aria-label={`Move to today: ${t.title}`} className={`${smallButton} font-semibold`} style={{ color: "var(--accent)" }}>Today</button>}
                          <button onClick={() => (picking ? onRelease() : onPickDay(t._id))} aria-label={`Pick a day: ${t.title}`} className={smallButton} style={picking ? { background: "var(--go)", color: "var(--go-fg)" } : { color: "var(--ink2)" }}>Pick a day</button>
                          {!tight && t.quadrant !== "not-urgent-not-important" && <button onClick={() => onEliminate(t._id)} aria-label={`Move to Eliminate: ${t.title}`} className={smallButton} style={{ color: "var(--muted)" }}>Eliminate</button>}
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>
            )}
            <div className="flex flex-wrap items-stretch gap-3.5">
              {QUADRANTS.filter((q) => shown.includes(q.id)).map((q) => {
                const rows = inQuadrant(q.id);
                const need = openIn(q.id).filter((t) => !plannedStart(t) && !drafts?.has(t._id)).length;
                const few = !single && rows.length > FEW ? rows.slice(0, FEW) : rows;
                return (
                  <section key={q.id} aria-label={q.name} className="min-w-0 rounded-[14px]"
                    style={{ flex: `1 1 ${openId ? "100%" : "min(430px, 100%)"}`, ...(single ? { paddingTop: 4 } : { border: "1px solid var(--surface-bd)", padding: "14px 10px 10px" }) }}>
                    <div className="flex items-baseline gap-2.5 px-2 pb-2.5">
                      <span className="w-[11px] h-[11px] shrink-0 rounded-full" style={{ background: q.color }} />
                      <h3 className="text-[21px] font-medium leading-[1.2] whitespace-nowrap" style={SERIF}>{q.name}</h3>
                      <span className="flex-1" />
                      {!loading && openIn(q.id).length > 0 && (
                        <span className="text-[14.5px] font-semibold whitespace-nowrap" style={{ color: need ? "var(--accent)" : "var(--muted)" }}>{need ? `${need} ${need === 1 ? "needs" : "need"} a time` : "All planned"}</span>
                      )}
                    </div>
                    <div className="flex flex-col gap-2">
                      {loading && !tasks.length ? [0, 1, 2].map((i) => <div key={i} className="skel h-[66px]" style={{ borderRadius: 13 }} />)
                        : few.map((t, i) => row(t, i === 0 && !left.length))}
                      {!loading && !rows.length && (
                        <div className="flex flex-wrap items-center gap-x-3 px-2 py-2 text-[15px]" style={{ color: "var(--muted)" }}>
                          {q.empty}<button onClick={() => onAdd(q.id)} className="h-11 font-semibold" style={{ color: "var(--accent)" }}>+ Add a task</button>
                        </div>
                      )}
                      {few.length < rows.length && (
                        <button onClick={() => onShown([q.id])} className="h-11 px-3.5 rounded-[11px] text-[14.5px] font-medium text-left" style={{ ...tone(false), color: "var(--accent)" }}>{rows.length - few.length} more ›</button>
                      )}
                    </div>
                  </section>
                );
              })}
            </div>
          </div>
        )}
        {details}
      </div>
    </Panel>
  );
}
