"use client";

import { useEffect, useRef, useState } from "react";
import { AlignLeft, CalendarPlus, Check, Target, X } from "lucide-react";
import { QUADRANTS, isDone, plannedLabel, plannedStart, shortMinutes, type PlannerTask, type TaskPatch } from "~/lib/planner-view";
import { Chevron, MENU_ROW, Menu, mix, planTone } from "~/components/planner/parts";
import { DueDate } from "~/components/planner/DueDate";
import { Steps, type SavedChecklists } from "~/components/planner/Steps";
import type { PlannerWrites } from "~/components/planner/usePlannerWrites";

export interface PlannerGoal {
  id: string;
  title: string;
  icon?: string;
  /** "This week", "This year", "Q2", "Q1 2027". */
  when: string;
  done: number;
  total: number;
  /** Another quarter's or year's: tasks can still link to it, but it isn't one to keep in view today. */
  notNow?: boolean;
}

const CHIP = "flex items-center gap-2 h-[34px] px-[13px] rounded-full text-[13.5px] whitespace-nowrap";
const LENGTHS = [15, 30, 45, 60, 90, 120, 180];

export function TaskDetails({ task, tasks, goals, now, picking, note, writes, saved, onNote, onSaveNote, onPlan, onToggle, onDelete, onClose, onOpen, onCount }: {
  task: PlannerTask;
  tasks: PlannerTask[];
  goals: PlannerGoal[];
  now: Date;
  picking: boolean;
  /** The description being typed, or null when nothing is unsaved. */
  note: string | null;
  writes: PlannerWrites;
  saved: SavedChecklists;
  onNote: (text: string | null) => void;
  onSaveNote: () => void;
  onPlan: () => void;
  onToggle: (task: PlannerTask) => void;
  onDelete: () => void;
  onClose: () => void;
  onOpen: (id: string) => void;
  onCount: (id: string, total: number, done: number) => void;
}) {
  const [menu, setMenu] = useState<"goal" | "quadrant" | "length" | null>(null);
  const [writing, setWriting] = useState(false);
  const [title, setTitle] = useState(task.title);
  const titleBox = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { setTitle(task.title); }, [task._id, task.title]);
  useEffect(() => { setWriting(false); setMenu(null); }, [task._id]);
  // The title grows with its words.
  useEffect(() => {
    const el = titleBox.current;
    if (el) { el.style.height = "0"; el.style.height = `${el.scrollHeight}px`; }
  }, [title]);

  const done = isDone(task);
  const at = plannedStart(task);
  const quadrant = QUADRANTS.find((q) => q.id === task.quadrant)!;
  const goal = goals.find((g) => g.id === task.goalId);
  const parent = task.linkedParentId ? tasks.find((t) => t._id === task.linkedParentId) : undefined;
  const save = (patch: TaskPatch) => { setMenu(null); void writes.patchTask(task._id, patch); };
  const toggleMenu = (m: typeof menu) => setMenu(menu === m ? null : m);
  const close = () => setMenu(null);
  const text = note ?? task.description ?? "";

  const saveTitle = () => {
    const next = title.replace(/\s+/g, " ").trim();
    if (!next) setTitle(task.title);
    else if (next !== task.title) void writes.patchTask(task._id, { title: next });
  };

  return (
    <div role="complementary" aria-label="Task details" className="flex flex-col min-w-0" style={{ flex: "999 1 480px" }}>
      <div className="relative flex flex-wrap items-center gap-2.5 py-3 pr-14 pl-[26px] max-sm:pl-4" style={{ borderBottom: "1px solid var(--line2)" }}>
        {!done && (
          <button onClick={onPlan} className="flex items-center gap-2 h-11 px-[18px] rounded-[11px] text-[15px] font-semibold whitespace-nowrap" style={planTone(picking, !!at, true)}>
            {at && !picking ? <Check size={17} strokeWidth={2.6} /> : <CalendarPlus size={17} />}
            {picking ? "Pick a time →" : at ? plannedLabel(at, now) : "Plan a time"}
          </button>
        )}
        <button onClick={() => onToggle(task)} aria-pressed={done} className="flex items-center gap-2 h-11 px-[18px] rounded-[11px] text-[15px] font-semibold whitespace-nowrap"
          style={at && !done && !picking ? { background: "var(--btn)", color: "var(--btn-fg)", border: "1px solid transparent" } : { border: "1px solid var(--edge)" }}>
          <Check size={18} strokeWidth={2.4} />{done ? "Reopen task" : "Mark complete"}
        </button>
        <button aria-label="Close task" onClick={onClose} className="absolute top-3 right-2 flex items-center justify-center w-11 h-11" style={{ color: "var(--muted)" }}><X size={18} /></button>
      </div>

      <div className="pv-scroll flex-1 min-h-0 overflow-y-auto p-[26px] max-sm:p-4">
        <div className="flex flex-col gap-[22px] max-w-[760px]">
          <div>
            <textarea ref={titleBox} aria-label="Title" rows={1} value={title} maxLength={500}
              onChange={(e) => setTitle(e.target.value)} onBlur={saveTitle}
              onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); e.currentTarget.blur(); } if (e.key === "Escape") { e.stopPropagation(); setTitle(task.title); } }}
              className="pv-field block w-[calc(100%+16px)] -mx-2 px-2 rounded-[8px] resize-none overflow-hidden bg-transparent text-[26px] max-sm:text-[22px] font-semibold leading-[1.25]"
              style={{ color: done ? "var(--muted)" : "var(--ink)", textDecoration: done ? "line-through" : "none" }} />
            <Menu open={menu === "goal"} onClose={close} label="Goal for this task" width={360} className="mt-3"
              trigger={
                <button aria-haspopup="true" aria-expanded={menu === "goal"} onClick={() => toggleMenu("goal")}
                  aria-label={goal ? `Goal: ${goal.title}. Change or remove` : "Add a goal"}
                  className="inline-flex items-center gap-2 max-w-full h-9 px-3.5 rounded-full text-[14.5px]"
                  style={goal ? { border: `1px solid ${mix("var(--accent)", 45)}`, background: mix("var(--accent)", 14), color: "var(--accent)", fontWeight: 600 } : { border: "1px dashed var(--line)", color: "var(--muted)" }}>
                  <Target size={16} strokeWidth={2.2} className="shrink-0" />
                  <span className="min-w-0 truncate">{goal?.title ?? "Add a goal"}</span>
                  {goal && <Chevron size={14} color="currentColor" />}
                </button>
              }>
              {goals.map((g) => {
                const on = g.id === task.goalId;
                return (
                  <button key={g.id} aria-pressed={on} className={MENU_ROW} onClick={() => save({ goalId: g.id })}
                    style={on ? { background: mix("var(--accent)", 14), color: "var(--accent)" } : undefined}>
                    <span className="flex-1 min-w-0 truncate">{g.title}</span>
                    <span className="text-[14px] font-normal whitespace-nowrap" style={{ color: "var(--muted)" }}>{g.when}</span>
                  </button>
                );
              })}
              {!goals.length && <p className="px-3 py-2.5 text-[14.5px]" style={{ color: "var(--muted)" }}>No goals set yet.</p>}
              {goal && (
                <div className="mt-1.5 pt-1.5" style={{ borderTop: "1px solid var(--line)" }}>
                  <button className={MENU_ROW} style={{ color: "var(--ink2)" }} onClick={() => save({ goalId: null })}>Remove from this goal</button>
                </div>
              )}
            </Menu>
          </div>

          <div className="flex flex-wrap items-center gap-x-2 gap-y-2.5">
            <Menu open={menu === "quadrant"} onClose={close} label="Quadrant" width={220}
              trigger={
                <button aria-haspopup="true" aria-expanded={menu === "quadrant"} aria-label={`${quadrant.name}. Move to another quadrant`} onClick={() => toggleMenu("quadrant")}
                  className={CHIP} style={{ background: "var(--chip)", border: `1px solid ${menu === "quadrant" ? "var(--accent)" : "transparent"}` }}>
                  <span className="w-2 h-2 rounded-full" style={{ background: quadrant.color }} />{quadrant.name}
                </button>
              }>
              {QUADRANTS.map((q) => (
                <button key={q.id} aria-pressed={q.id === task.quadrant} className={MENU_ROW} onClick={() => (q.id === task.quadrant ? close() : save({ quadrant: q.id }))}
                  style={q.id === task.quadrant ? { background: mix("var(--accent)", 14) } : undefined}>
                  <span className="w-2.5 h-2.5 rounded-full" style={{ background: q.color }} />{q.name}
                </button>
              ))}
            </Menu>
            <DueDate key={task._id} task={task} now={now} onChange={(patch) => void writes.patchTask(task._id, patch)} />
            {parent && <button onClick={() => onOpen(parent._id)} className={`${CHIP} max-w-full`} style={{ background: "var(--chip)" }}><span className="truncate">Part of {parent.title}</span></button>}
            <Menu open={menu === "length"} onClose={close} label="Duration" width={180}
              trigger={
                <button aria-haspopup="true" aria-expanded={menu === "length"} onClick={() => toggleMenu("length")} className={CHIP}
                  aria-label={task.duration ? `Takes ${shortMinutes(task.duration)}. Change the duration` : "Add a duration"}
                  style={task.duration ? { background: "var(--chip)", border: `1px solid ${menu === "length" ? "var(--accent)" : "transparent"}` } : { border: "1px dashed var(--line)", color: "var(--muted)" }}>
                  {task.duration ? shortMinutes(task.duration) : "+ Duration"}
                </button>
              }>
              {LENGTHS.map((m) => (
                <button key={m} aria-pressed={m === task.duration} className={MENU_ROW} onClick={() => save({ duration: m })}
                  style={m === task.duration ? { background: mix("var(--accent)", 14) } : undefined}>{shortMinutes(m)}</button>
              ))}
              {/* A duration is part of what makes a dashboard-planned task planned, so clearing it would drop its time. */}
              {task.duration && (!at || task.plannedAt) && (
                <div className="mt-1.5 pt-1.5" style={{ borderTop: "1px solid var(--line)" }}>
                  <button className={MENU_ROW} style={{ color: "var(--ink2)" }} onClick={() => save({ duration: null })}>Clear</button>
                </div>
              )}
            </Menu>
          </div>

          <div className="-my-2.5">
            {writing || text || note !== null ? (
              <textarea autoFocus={writing} aria-label="Description" placeholder="Anything worth remembering" rows={3} value={text} maxLength={5000}
                onChange={(e) => onNote(e.target.value === (task.description ?? "") ? null : e.target.value)}
                onBlur={() => setWriting(false)}
                className="pv-field block w-full mt-2 px-3.5 py-2.5 rounded-[11px] bg-transparent text-[15px] leading-normal resize-y"
                style={{ border: "1px solid var(--edge)" }} />
            ) : (
              <button onClick={() => setWriting(true)} className="flex items-center gap-2 h-10 text-[15px]" style={{ color: "var(--muted)" }}><AlignLeft size={17} />Add a description</button>
            )}
          </div>

          <Steps key={task._id} task={task} linked={tasks.filter((t) => t.linkedParentId === task._id)} writes={writes} saved={saved} onOpen={onOpen} onToggle={onToggle} onCount={onCount} />
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2.5 px-[26px] max-sm:px-4 py-[13px]" style={{ borderTop: "1px solid var(--line2)" }}>
        <button onClick={onDelete} className="h-11 px-1.5 text-[14.5px] font-medium" style={{ color: "var(--late)" }}>Delete</button>
        {note !== null && (
          <div className="flex items-center gap-2">
            <span className="mr-1.5 text-[14.5px]" style={{ color: "var(--muted)" }}>Description not saved</span>
            <button onClick={() => { onNote(null); setWriting(false); }} className="h-11 px-3 text-[14.5px]" style={{ color: "var(--ink2)" }}>Cancel</button>
            <button onClick={onSaveNote} className="h-11 px-[22px] rounded-[10px] text-[14.5px] font-semibold" style={{ background: "var(--btn)", color: "var(--btn-fg)" }}>Save</button>
          </div>
        )}
      </div>
    </div>
  );
}
