"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type DragEvent, type ReactNode, type SetStateAction } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import toast from "react-hot-toast";
import { startOfDay } from "date-fns";
import { CalendarDays, ChevronLeft, LayoutGrid, Moon, Search, Sun, SunMedium, Target } from "lucide-react";
import {
  QUADRANTS, bestSlot, draftPlan, freeSlots, isDone, minutesOf, planPatch, plannedStart, restorePatch, unplanPatch, weekOf,
  type PlannerTask, type Quadrant,
} from "~/lib/planner-view";
import type { BusyAnswer } from "~/lib/planner-busy";
import { useConfirm } from "~/components/ConfirmDialog";
import { Chevron, Menu, SERIF, mix, tone, type PanelPlace } from "~/components/planner/parts";
import { CalendarPanel, dayData, type PlannerSpan } from "~/components/planner/CalendarPanel";
import { PrioritiesPanel } from "~/components/planner/PrioritiesPanel";
import { TaskDetails, type PlannerGoal } from "~/components/planner/TaskDetails";
import { TodayPanel, type MissedRow, type PaymentsLine, type RoutineRow } from "~/components/planner/TodayPanel";
import type { SavedChecklists } from "~/components/planner/Steps";
import { useCalendars } from "~/components/planner/useCalendars";
import { usePlannerWrites } from "~/components/planner/usePlannerWrites";

// The planner view (/v2): the same tasks, routine, goals and calendars as the
// dashboard, laid out to plan a day. Three panels (Today, Priorities, Planner)
// that can be moved and hidden. The page itself (src/app/dashboard/page.tsx)
// loads the data and owns the drawers and dialogs both layouts share.

type PanelId = "today" | "priorities" | "planner";
const PANELS: { id: PanelId; label: string; Icon: typeof Sun }[] = [
  { id: "today", label: "Today", Icon: SunMedium },
  { id: "priorities", label: "Priorities", Icon: LayoutGrid },
  { id: "planner", label: "Planner", Icon: CalendarDays },
];
const IDS = PANELS.map((p) => p.id);
const KEPT = "eisenq-planner-view";
/** Below this the list and an open task don't fit side by side. */
const SIDE_BY_SIDE = 900;

interface Kept { on: PanelId[]; order: PanelId[]; quadrants: Quadrant[]; hiddenCalendars: string[] }

const readKept = (): Partial<Kept> => {
  try {
    const raw = JSON.parse(localStorage.getItem(KEPT) ?? "{}") as Partial<Record<keyof Kept, unknown>>;
    const list = <T extends string>(v: unknown, allowed?: readonly T[]) =>
      Array.isArray(v) ? [...new Set(v.filter((x): x is T => typeof x === "string" && (!allowed || allowed.includes(x as T))))] : [];
    const on = list(raw.on, IDS);
    const order = list(raw.order, IDS);
    const quadrants = list(raw.quadrants, QUADRANTS.map((q) => q.id));
    return {
      ...(on.length ? { on } : {}),
      ...(order.length === IDS.length ? { order } : {}),
      ...(quadrants.length ? { quadrants } : {}),
      hiddenCalendars: list(raw.hiddenCalendars),
    };
  } catch {
    return {};
  }
};

export interface PlannerViewProps<T extends PlannerTask> {
  tasks: T[];
  setTasks: Dispatch<SetStateAction<T[]>>;
  loading: boolean;
  /** "Good evening, Alex · Wednesday, December 23 · -4°" */
  line: string;
  goals: PlannerGoal[];
  dark: boolean;
  bell: ReactNode;
  account: ReactNode;
  routine: RoutineRow[];
  missed: MissedRow[];
  payments: PaymentsLine;
  feeds: number;
  socle: BusyAnswer | null;
  saved: SavedChecklists;
  /** A task to open, asked for from outside (search, the bell). A new object each time. */
  request: { id: string } | null;
  onTheme: () => void;
  onSearch: () => void;
  onAdd: (q: Quadrant) => void;
  /** The year's road (/v2/goals), shown in place of the panels while it is open. */
  goalsPage: ReactNode;
  onGoals: () => void;
  onBackToDay: () => void;
  /** The weekly and monthly goals' drawer. */
  onWeekGoals: () => void;
  onRoutine: () => void;
  onAddCalendar: () => void;
  onToggleComplete: (task: T) => Promise<void> | void;
  onDelete: (task: T) => Promise<void> | void;
}

export function PlannerView<T extends PlannerTask>({ tasks, setTasks, loading, line, goals, dark, bell, account, routine, missed, payments, feeds, socle, saved, request, goalsPage, onTheme, onSearch, onAdd, onGoals, onBackToDay, onWeekGoals, onRoutine, onAddCalendar, onToggleComplete, onDelete }: PlannerViewProps<T>) {
  const confirm = useConfirm();
  const router = useRouter();
  const writes = usePlannerWrites(tasks, setTasks);
  const latest = useRef(tasks);
  latest.current = tasks;

  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const tick = () => setNow(new Date());
    const timer = setInterval(tick, 60_000);
    window.addEventListener("focus", tick);
    return () => { clearInterval(timer); window.removeEventListener("focus", tick); };
  }, []);

  // ---- Panels ----
  const [on, setOn] = useState<PanelId[]>(IDS);
  const [order, setOrder] = useState<PanelId[]>(IDS);
  const [quadrants, setQuadrants] = useState<Quadrant[]>(["important-not-urgent"]);
  const [hiddenCalendars, setHiddenCalendars] = useState<string[]>([]);
  const [span, setSpan] = useState<PlannerSpan>("day");
  // Today was put away to make room for a week or month, and comes back with the day.
  const [todayWaits, setTodayWaits] = useState(false);
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const kept = readKept();
    if (kept.on) setOn(kept.on);
    if (kept.order) setOrder(kept.order);
    if (kept.quadrants) setQuadrants(kept.quadrants);
    if (kept.hiddenCalendars) setHiddenCalendars(kept.hiddenCalendars);
    setReady(true);
  }, []);
  useEffect(() => {
    if (!ready) return;
    const kept: Kept = { on: todayWaits && !on.includes("today") ? [...on, "today"] : on, order, quadrants, hiddenCalendars };
    try { localStorage.setItem(KEPT, JSON.stringify(kept)); } catch { /* storage unavailable */ }
  }, [ready, on, order, quadrants, hiddenCalendars, todayWaits]);

  const has = (id: PanelId) => on.includes(id);
  const show = (id: PanelId) => setOn((prev) => (prev.includes(id) ? prev : [...prev, id]));
  const wide = span !== "day" && has("planner");

  const held = useRef<PanelId | null>(null);
  const place = (id: PanelId, flex: string): PanelPlace => ({
    order: order.indexOf(id),
    flex,
    onGrab: () => { held.current = id; },
    onDropPanel: () => {
      const from = held.current;
      held.current = null;
      if (!from || from === id) return !!from;
      setOrder((prev) => { const next = prev.filter((p) => p !== from); next.splice(prev.indexOf(id), 0, from); return next; });
      return true;
    },
  });

  // ---- The calendar ----
  const [anchor, setAnchor] = useState(() => startOfDay(new Date()));
  const calendars = useCalendars(feeds, anchor, socle);
  const seeSpan = (next: PlannerSpan, day?: Date) => {
    if (day) setAnchor(day);
    // Back from a week that isn't this one: the day it opens on is that week's, or today when it holds today.
    else if (next !== "month" && weekOf(anchor).some((d) => d.getTime() === startOfDay(now).getTime())) setAnchor(startOfDay(now));
    if (next !== "day" && span === "day" && has("today") && on.length > 1) { setTodayWaits(true); setOn(on.filter((p) => p !== "today")); }
    if (next === "day" && todayWaits) { setTodayWaits(false); show("today"); }
    setSpan(next);
  };
  const togglePanel = (id: PanelId) => {
    if (id === "today") setTodayWaits(false);
    if (!has(id)) { show(id); return; }
    if (on.length === 1) return;
    const hide = () => setOn((prev) => prev.filter((p) => p !== id));
    if (id === "priorities" && openId) leaveTask(() => { setOpenId(null); hide(); });
    else hide();
    if (id === "planner") release();
  };

  // ---- Picking a time, by button or by dragging ----
  const [armedId, setArmedId] = useState<string | null>(null);
  const [draggedId, setDraggedId] = useState<string | null>(null);
  const dragging = useRef<string | null>(null);
  const armed = tasks.find((t) => t._id === armedId && !isDone(t));
  const release = useCallback(() => { dragging.current = null; setArmedId(null); setDraggedId(null); }, []);
  // Picking a time: the suggested one is brought into view when it isn't
  // (lower down the day, or on a phone, where the planner sits below the list).
  const picking = !!armedId && !draggedId;
  useEffect(() => {
    if (!picking) return;
    const el = document.querySelector('.pv-slot.lit') ?? document.querySelector('[data-panel="planner"]');
    const top = el?.getBoundingClientRect().top ?? 0;
    if (top < 0 || top > window.innerHeight - 140) el?.scrollIntoView({ behavior: "smooth", block: "center" });
  }, [picking, armedId, span]);
  const arm = (id: string) => {
    if (armedId === id) { release(); return; }
    setArmedId(id);
    if (anchor < startOfDay(now)) setAnchor(startOfDay(now));
    show("planner");
  };
  const dragTask = (id: string, e: DragEvent) => {
    e.stopPropagation();
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData("text/plain", latest.current.find((t) => t._id === id)?.title ?? "");
    dragging.current = id;
    // After the browser has taken its picture of the row: changing the page now would cancel the drag.
    setTimeout(() => { if (dragging.current === id) { setArmedId(id); setDraggedId(id); show("planner"); } }, 0);
  };
  const planTask = (id: string, at: Date) => {
    const task = latest.current.find((t) => t._id === id);
    return task ? writes.patchTask(id, planPatch(task, at), "Couldn't plan that task") : Promise.resolve(false);
  };
  const pick = (at: Date) => {
    const id = dragging.current ?? armedId;
    release();
    if (!id) return;
    setUndo(null);
    leaveOut(id);
    void planTask(id, at);
  };

  // ---- Plan my day / week ----
  const [drafts, setDrafts] = useState<Map<string, Date> | null>(null);
  const [undo, setUndo] = useState<T[] | null>(null);
  const leaveOut = (id: string) => setDrafts((prev) => {
    if (!prev?.has(id)) return prev;
    const next = new Map(prev);
    next.delete(id);
    return next.size ? next : null;
  });
  const busyOn = useCallback((day: Date) => dayData(day, tasks, calendars.events, [], null, null).busy, [tasks, calendars.events]);
  const planDays = useMemo(() => (span === "week" ? weekOf(anchor) : [startOfDay(anchor)]), [span, anchor]);
  const proposal = useMemo(() => (span === "month" ? new Map<string, Date>() : draftPlan(tasks, planDays, busyOn, now)), [span, tasks, planDays, busyOn, now]);
  const keepDraft = () => {
    if (!drafts) return;
    const before = tasks.filter((t) => drafts.has(t._id));
    drafts.forEach((at, id) => void planTask(id, at));
    setDrafts(null);
    setUndo(before);
  };
  const undoPlan = () => {
    undo?.forEach((t) => void writes.patchTask(t._id, restorePatch(t)));
    setUndo(null);
  };

  const moveToToday = (list: PlannerTask[]) => {
    const today = startOfDay(now);
    const busy = [...busyOn(today)];
    let placed = 0;
    for (const task of list) {
      const minutes = minutesOf(task);
      const slot = bestSlot(freeSlots(today, 8, 22, busy, minutes, now).filter((s) => s.start.getHours() * 60 + s.start.getMinutes() + minutes <= 22 * 60), minutes);
      if (!slot) continue;
      busy.push({ start: slot.start.getTime(), end: slot.start.getTime() + minutes * 60_000, title: task.title });
      void planTask(task._id, slot.start);
      placed++;
    }
    setUndo(null);
    if (placed === list.length) { setAnchor(today); show("planner"); return; }
    toast(placed ? `${placed} moved. No room left today for the rest.` : "No room left today. Pick another day.");
    if (!placed && list[0]) { setArmedId(list[0]._id); if (span === "day") seeSpan("week"); show("planner"); }
  };

  // ---- The open task ----
  const [openId, setOpenId] = useState<string | null>(null);
  const open = tasks.find((t) => t._id === openId);
  // The description as typed. Everything else saves by itself; this waits for Save.
  const [note, setNote] = useState<string | null>(null);
  const [leaving, setLeaving] = useState<(() => void) | null>(null);
  const unsaved = !!open && note !== null;
  const leaveTask = (then: () => void) => { if (unsaved) setLeaving(() => then); else { setNote(null); then(); } };
  const openTask = (id: string) => {
    if (id === openId) return;
    leaveTask(() => { setOpenId(id); setNote(null); show("priorities"); });
  };
  const saveNote = () => { if (open && note !== null) void writes.patchTask(open._id, { description: note.trim() }, "Couldn't save the description"); setNote(null); };
  const closeTask = () => leaveTask(() => setOpenId(null));

  const requested = useRef(request);
  useEffect(() => {
    if (!request || requested.current === request) return;
    requested.current = request;
    openTask(request.id);
    // Only a new request opens a task.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [request]);
  useEffect(() => {
    if (!unsaved) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [unsaved]);

  // Opened from further down the list, the calendar or the search: its panel comes into view.
  useEffect(() => {
    if (!openId) return;
    const el = document.querySelector('[data-panel="priorities"]');
    const top = el?.getBoundingClientRect().top ?? 0;
    if (top < 0 || top > window.innerHeight * 0.6) el?.scrollIntoView({ behavior: "smooth", block: "start" });
  }, [openId]);

  const toggleComplete = async (task: PlannerTask) => {
    if (armedId === task._id) release();
    // The page answers with the whole task: whatever is still being saved goes first.
    await writes.settled(task._id);
    const fresh = latest.current.find((t) => t._id === task._id);
    if (fresh) await onToggleComplete(fresh);
  };
  const deleteTask = async () => {
    if (!open) return;
    if (!(await confirm({ title: `Delete “${open.title}”?`, message: "Its steps go with it.", confirmLabel: "Delete", destructive: true }))) return;
    release();
    leaveOut(open._id);
    setNote(null);
    setOpenId(null);
    await writes.settled(open._id);
    await onDelete(open);
  };
  const changeCounts = useCallback((id: string, more: number, moreDone: number) => {
    setTasks((prev) => prev.map((t) => (t._id !== id ? t : {
      ...t, subtaskCount: (t.subtaskCount ?? 0) + more, subtaskCompletedCount: (t.subtaskCompletedCount ?? 0) + moreDone,
    })));
  }, [setTasks]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      if (leaving) setLeaving(null);
      else if (armedId) release();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [leaving, armedId, release]);

  // Whether the list and an open task fit side by side.
  const [listWidth, setListWidth] = useState(SIDE_BY_SIDE);
  const watching = useRef<ResizeObserver | null>(null);
  const listBox = useCallback((el: HTMLElement | null) => {
    watching.current?.disconnect();
    if (!el) return;
    watching.current = new ResizeObserver(([entry]) => setListWidth(entry?.contentRect.width ?? SIDE_BY_SIDE));
    watching.current.observe(el);
  }, []);

  const [goalsOpen, setGoalsOpen] = useState(false);
  const closeGoals = useCallback(() => setGoalsOpen(false), []);
  const week = goals.find((g) => g.when === "This week");
  const button = "flex items-center justify-center w-11 h-11 rounded-[12px]";

  return (
    <div className="planner-view flex flex-col min-h-screen pb-[18px]" style={{ color: "var(--ink)" }}>
      <header className="relative z-[7] flex flex-wrap items-center gap-x-3.5 gap-y-2.5 px-6 max-sm:px-3 py-3.5">
        <div className="flex-[1_1_300px] min-w-0">
          <div className="flex items-baseline gap-3.5">
            <h1 className="text-[30px] leading-[1.15]" style={SERIF}>EisenQ</h1>
            {!goalsPage && <Link href="/dashboard" onClick={(e) => { if (unsaved) { e.preventDefault(); leaveTask(() => router.push("/dashboard")); } }}
              className="text-[14px] whitespace-nowrap hover:underline" style={{ color: "var(--accent)" }}>‹ Dashboard</Link>}
          </div>
          <p className="mt-1 text-[15px]" style={{ color: "var(--muted)" }}>{line}</p>
          {goalsPage ? (
            <button onClick={onBackToDay} className="pv-row flex items-center gap-[7px] h-8 mt-0.5 -ml-1.5 pl-1 pr-2.5 rounded-[10px] text-[15.5px] font-semibold">
              <ChevronLeft aria-hidden size={18} strokeWidth={2.2} color="var(--accent)" />Back to your day
            </button>
          ) : <Menu open={goalsOpen} onClose={closeGoals} label="My goals" width={400} className="w-fit max-w-full mt-0.5 -ml-2"
            trigger={
              <button aria-haspopup="true" aria-expanded={goalsOpen} onClick={() => setGoalsOpen(!goalsOpen)}
                className="pv-row flex items-center gap-[9px] max-w-full h-8 pl-2 pr-2.5 rounded-[10px] text-[15.5px]" style={goalsOpen ? { background: mix("var(--ink)", 9) } : undefined}>
                <Target aria-hidden size={19} strokeWidth={2.2} color="var(--accent)" className="shrink-0" />
                {week ? <><span className="whitespace-nowrap" style={{ color: "var(--muted)" }}>This week’s goal</span><span className="min-w-0 truncate font-semibold">{week.title}</span></>
                  : <span style={{ color: "var(--muted)" }}>No goal for this week yet</span>}
                <Chevron size={15} up={goalsOpen} color="var(--muted)" />
              </button>
            }>
            {goals.filter((g) => !g.notNow).map((g) => (
              <div key={g.id} className="flex gap-3.5 px-3 py-[9px]">
                <span className="w-[46px] shrink-0 pt-px text-[14px]" style={{ color: "var(--accent)" }}>{g.when.replace(/^This (\w)/, (_, c: string) => c.toUpperCase())}</span>
                <div className="flex-1 min-w-0">
                  <div className="text-[16px] font-semibold leading-[1.35] break-words">{g.title}</div>
                  {g.total > 0 && (
                    <div className="flex items-center gap-2.5 mt-[7px]">
                      <div className="flex-1 h-1 rounded-full overflow-hidden" style={{ background: "var(--line)" }}><div className="h-full" style={{ width: `${(g.done / g.total) * 100}%`, background: "var(--bar)" }} /></div>
                      <span className="text-[13px]" style={{ color: "var(--muted)" }}>{g.done} / {g.total}</span>
                    </div>
                  )}
                </div>
              </div>
            ))}
            <div className="flex justify-between">
              <button onClick={() => { setGoalsOpen(false); leaveTask(onGoals); }} className="h-11 px-3 text-[14px] font-semibold" style={{ color: "var(--accent)" }}>Manage goals ›</button>
              <button onClick={() => { setGoalsOpen(false); onWeekGoals(); }} className="h-11 px-3 text-[14px]" style={{ color: "var(--ink2)" }}>{week ? "Week and month" : "Set this week’s goal"}</button>
            </div>
          </Menu>}
        </div>
        <button onClick={onSearch} className="searchbar flex items-center gap-[9px] h-11 px-4 rounded-[11px] text-left text-[14px] max-sm:order-last max-sm:w-full sm:flex-[0_1_300px] cursor-text"
          style={{ background: "var(--drawer)", border: "1px solid var(--field-bd)", color: "var(--muted)" }}>
          <Search size={17} className="shrink-0" />Search tasks…
        </button>
        <button onClick={() => onAdd("important-not-urgent")} className="cta h-11 px-5 rounded-[12px] text-[15px] font-semibold whitespace-nowrap" style={{ background: "var(--btn)", color: "var(--btn-fg)" }}>+ Add task</button>
        <div className="pv-bell flex">{bell}</div>
        <button onClick={onTheme} aria-label={dark ? "Switch to light mode" : "Switch to dark mode"} title={dark ? "Switch to light mode" : "Switch to dark mode"}
          className={button} style={{ background: "var(--drawer)", border: "1px solid var(--field-bd)", color: "var(--ink2)" }}>{dark ? <Sun size={18} /> : <Moon size={18} />}</button>
        <div className="flex items-center">{account}</div>
      </header>

      {goalsPage}

      {!goalsPage && <div className={`${wide ? "pv-wide " : ""}pv-panels flex flex-1 flex-wrap items-stretch gap-4 px-6 max-sm:px-3`}>
        {has("priorities") && (
          <PrioritiesPanel
            panel={place("priorities", wide ? "1 1 400px" : "var(--pv-list-grow, 999) 1 var(--pv-list, 560px)")}
            box={listBox}
            tasks={tasks} goals={goals} now={now} loading={loading} shown={quadrants} openId={open ? openId : null} armedId={armedId} draggedId={draggedId} drafts={drafts} wide={wide} width={listWidth}
            listHidden={!!open && (wide || listWidth < SIDE_BY_SIDE)}
            onShown={setQuadrants} onOpen={openTask} onPlan={arm} onDragTask={dragTask} onRelease={release} onMoveToToday={moveToToday} onAdd={onAdd}
            onPickDay={(id) => { setArmedId(id); if (span === "day") seeSpan("week"); show("planner"); }}
            onEliminate={(id) => { if (armedId === id) release(); void eliminate(id); }}
            details={open && (
              <TaskDetails
                task={open} tasks={tasks} goals={goals} now={now} picking={armedId === open._id && !draggedId} note={note} writes={writes} saved={saved}
                onNote={setNote} onSaveNote={saveNote} onPlan={() => arm(open._id)} onToggle={(t) => void toggleComplete(t)} onDelete={() => void deleteTask()}
                onClose={closeTask} onOpen={openTask} onCount={changeCounts}
              />
            )}
          />
        )}
        {has("planner") && (
          <CalendarPanel
            panel={place("planner", wide ? "999 1 860px" : "1 1 var(--pv-day, 400px)")}
            view={span} anchor={anchor} now={now} tasks={tasks} events={calendars.events} calendars={calendars.names} hidden={hiddenCalendars} loading={calendars.loading}
            armed={armed} dragging={!!draggedId} drafts={drafts} canDraft={proposal.size > 0} canUndo={!!undo}
            onView={seeSpan} onAnchor={setAnchor} onHidden={setHiddenCalendars} onAddCalendar={onAddCalendar} onPick={pick} onRelease={release}
            onUnplan={() => { const t = armed; release(); if (t && plannedStart(t)) void writes.patchTask(t._id, unplanPatch(t)); }}
            onOpen={openTask} onDragTask={dragTask}
            onDraft={() => { release(); setDrafts(proposal); }} onKeepDraft={keepDraft} onDropDraft={() => setDrafts(null)} onLeaveOut={leaveOut} onUndo={undoPlan}
          />
        )}
        {has("today") && <TodayPanel panel={place("today", `${wide ? "1" : "var(--pv-today-grow, 1)"} 1 var(--pv-today, 340px)`)} routine={routine} missed={missed} payments={payments} onManageRoutine={onRoutine} />}
      </div>}

      {!goalsPage && <div role="toolbar" aria-label="Panels" className="sticky bottom-[18px] max-sm:bottom-2.5 z-[6] self-center flex items-center gap-1 mt-4 p-1.5 rounded-[20px]"
        style={{ background: mix("var(--bg)", 58), backdropFilter: "blur(20px) saturate(1.5)", WebkitBackdropFilter: "blur(20px) saturate(1.5)", border: `1px solid ${mix("var(--ink)", 16)}`, boxShadow: `0 16px 40px -12px rgba(0,0,0,0.55), inset 0 1px 0 ${mix("var(--ink)", 10)}` }}>
        <span className="pl-3.5 pr-3 text-[14px] max-sm:hidden" style={{ color: "var(--muted)" }}>Panels</span>
        {PANELS.map(({ id, label, Icon }) => (
          <button key={id} aria-pressed={has(id)} onClick={() => togglePanel(id)} className="flex items-center gap-[9px] h-[46px] px-[18px] max-sm:px-3 rounded-[14px] text-[15px] font-medium" style={tone(has(id))}>
            <Icon aria-hidden size={18} strokeWidth={1.8} color={has(id) ? "var(--accent)" : "var(--muted)"} />{label}
          </button>
        ))}
      </div>}

      {leaving && open && (
        <div className="fixed inset-0 z-[80] flex items-center justify-center p-4">
          <div aria-hidden onClick={() => setLeaving(null)} className="absolute inset-0" style={{ background: "rgba(10,8,4,0.62)" }} />
          <div role="alertdialog" aria-modal="true" aria-labelledby="pv-leave" aria-describedby="pv-leave-why" className="relative w-full max-w-[460px] p-[26px] rounded-[18px]" style={{ background: "var(--task)", border: "1px solid var(--edge)", boxShadow: "0 32px 70px -16px rgba(0,0,0,0.8)" }}>
            <h2 id="pv-leave" className="text-[21px] font-semibold leading-[1.3]">Save the description?</h2>
            <p id="pv-leave-why" className="mt-2 mb-[22px] text-[16px] leading-normal" style={{ color: "var(--ink2)" }}>You changed it on “{open.title}” and haven’t saved it yet.</p>
            <div className="flex flex-wrap items-center gap-2">
              <button autoFocus onClick={() => { saveNote(); setLeaving(null); leaving(); }} className="h-11 px-[22px] rounded-[11px] text-[15px] font-bold" style={{ background: "var(--go)", color: "var(--go-fg)" }}>Save</button>
              <button onClick={() => { setNote(null); setLeaving(null); leaving(); }} className="h-11 px-4 rounded-[11px] text-[15px] font-semibold" style={{ border: "1px solid var(--edge)" }}>Don’t save</button>
              <span className="flex-1" />
              <button onClick={() => setLeaving(null)} className="h-11 px-2.5 text-[15px]" style={{ color: "var(--ink2)" }}>Keep editing</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );

  // Out of the way: its old time goes too, or it would come straight back as left over.
  function eliminate(id: string) {
    const task = latest.current.find((t) => t._id === id);
    return task ? writes.patchTask(id, { quadrant: "not-urgent-not-important", ...unplanPatch(task) }) : Promise.resolve(false);
  }
}
