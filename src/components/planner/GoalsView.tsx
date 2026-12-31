"use client";

import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { Check, ChevronLeft, ChevronRight, Target, Trash2, X } from "lucide-react";
import { QUADRANTS, compareTasks, dueLabel, isDone, type PlannerTask } from "~/lib/planner-view";
import {
  QUARTERS, countTasks, countText, dayOfYear, goalShare, goalsOfYear, quarterOf, roadFor, yearShare, yearText, yearToOpen,
  type GoalCount, type QuarterNumber, type RoadLayout, type YearGoal,
} from "~/lib/year-goals";
import { useConfirm } from "~/components/ConfirmDialog";
import { Landscape } from "~/components/planner/Landscape";
import { SERIF } from "~/components/planner/parts";

// The goals page (/v2/goals): the year as a road with a stop per quarter. The
// rules are in src/lib/year-goals.ts; the page around it (PlannerView's header)
// and the saves come from src/app/dashboard/page.tsx.

type Panel =
  | { at: "quarter"; n: QuarterNumber }
  | { at: "all" }
  | { at: "goal"; id: string; from?: Panel }
  | { at: "new"; quarter?: QuarterNumber; from?: Panel }
  | null;

/** The row the map and the panel share: side by side from here on. */
const SIDE_BY_SIDE = 960;
/** Room for a quarter to open over the map, above its stop, instead of beside it. */
const ROOMY = 1500;
const POP_WIDTH = 400;

const CARD: CSSProperties = { border: "1px solid var(--edge)", borderRadius: 18 };
const QUIET = "h-11 px-[18px] rounded-[12px] text-[15px] font-semibold whitespace-nowrap";
const EDGE: CSSProperties = { border: "1px solid var(--edge)" };
const LINE: CSSProperties = { borderTop: "1px solid var(--line)" };
const GO: CSSProperties = { background: "var(--go)", color: "var(--go-fg)" };
const ICON = "flex items-center justify-center w-11 h-11 shrink-0 rounded-[10px]";

export interface GoalsViewProps<T extends PlannerTask, G extends YearGoal> {
  goals: G[];
  /** Every task, with the finished ones that were archived: they still count. */
  tasks: T[];
  /** False until the goals are loaded. */
  ready: boolean;
  /** The first letter of the person's name, for "you are here". */
  initial: string;
  /** The line under the title, in the person's own words. */
  focus: string;
  onFocusLine: (text: string) => void;
  onCreate: (title: string, year: number, quarter?: QuarterNumber) => Promise<G | null>;
  onChange: (id: string, patch: { title?: string; quarter?: QuarterNumber | null }) => void;
  onAchieve: (goal: G) => void;
  onDelete: (id: string) => void;
  onAddTask: (title: string, goalId: string) => Promise<boolean>;
  onToggleTask: (task: T) => void;
  onOpenTask: (task: T) => void;
}

export function GoalsView<T extends PlannerTask, G extends YearGoal>({ goals, tasks, ready, initial, focus, onFocusLine, onCreate, onChange, onAchieve, onDelete, onAddTask, onToggleTask, onOpenTask }: GoalsViewProps<T, G>) {
  const confirm = useConfirm();
  const now = new Date();
  const [picked, setPicked] = useState<number | null>(null);
  const year = picked ?? yearToOpen(goals, now);
  const mine = useMemo(() => goalsOfYear(goals, year), [goals, year]);
  const counts = useMemo(() => countTasks(tasks), [tasks]);
  const share = yearShare(mine, counts);

  // ---- Sizes ----
  const row = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(() => (typeof window === "undefined" ? ROOMY : window.innerWidth - 48));
  useLayoutEffect(() => {
    const el = row.current;
    if (!el) return;
    setWidth(el.clientWidth);
    const seen = new ResizeObserver(() => setWidth(el.clientWidth));
    seen.observe(el);
    return () => seen.disconnect();
  }, []);

  // ---- What is open: undefined until something is opened or closed ----
  const [asked, setAsked] = useState<Panel | undefined>(undefined);
  const beside = width >= SIDE_BY_SIDE;
  const roomy = width >= ROOMY;
  const today: QuarterNumber = year === now.getFullYear() ? quarterOf(now) : year > now.getFullYear() ? 1 : 4;
  const wanted: Panel = asked === undefined ? (roomy && ready ? { at: "quarter", n: today } : null) : asked;
  const open = wanted?.at === "goal" ? mine.find((g) => g._id === wanted.id) : undefined;
  const panel = wanted?.at === "goal" && !open ? null : wanted;
  const close = () => setAsked(null);
  const show = (next: Panel) => setAsked(next);
  const openGoal = (g: G, from?: Panel) => show({ at: "goal", id: g._id, from });

  const inQuarter = (n: QuarterNumber) => mine.filter((g) => g.quarter === n);
  // Over the map when the whole list fits above its stop, clear of the title.
  const height = (width * 890) / 1872;
  const wide = roadFor("wide");
  const popFits = panel?.at === "quarter" && roomy &&
    (wide.stops[panel.n]!.y / wide.h) * height - 44 - (panel.n > 2 ? 8 : 205) >= 145 + inQuarter(panel.n).length * 68;
  const aside = !!panel && !popFits;
  const layout: RoadLayout = width < 700 ? "tall" : beside && !aside ? "wide" : "side";
  const road = useMemo(() => roadFor(layout), [layout]);
  const mapWidth = beside && aside ? width - 16 - Math.min(456, Math.max(376, width * 0.27)) : width;

  // Escape closes what is open. Below the map (phones, tablets) it comes into view.
  const box = useRef<HTMLElement>(null);
  const openKey = asked ? JSON.stringify({ ...asked, from: null }) : "";
  useEffect(() => {
    if (!openKey) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape" && !e.defaultPrevented && !document.querySelector("[role=dialog],[role=alertdialog]")) setAsked(null); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [openKey]);
  useEffect(() => {
    if (!openKey || beside) return;
    const top = box.current?.getBoundingClientRect().top ?? 0;
    if (top < 0 || top > window.innerHeight * 0.55) box.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  }, [openKey, beside]);

  const at = road.at(share);
  const px = (v: number) => `${((v / road.w) * 100).toFixed(2)}%`;
  const py = (v: number) => `${((v / road.h) * 100).toFixed(2)}%`;
  const scale = mapWidth / road.w;
  // On a stop, you stand over it so its number still shows.
  const lifted = road.stops.slice(1).some((s) => Math.hypot(s.x - at.x, s.y - at.y) * scale < 46);
  const arrows = (past: boolean) => road.arrows.filter((a) => a.length < at.length === past).map(({ x, y, angle }) => {
    const c = Math.cos(angle), s = Math.sin(angle);
    return ([[-2.5, -3.6], [1.6, 0], [-2.5, 3.6]] as const).map(([u, v], i) => `${i ? "L" : "M"}${(x + u * c - v * s).toFixed(1)},${(y + u * s + v * c).toFixed(1)}`).join("");
  }).join("");
  const lit = panel?.at === "quarter" ? panel.n : panel?.at === "goal" ? open?.quarter : panel?.at === "new" ? panel.quarter : undefined;

  const list = (items: G[], from: Panel, withQuarter = false) => items.map((g) => (
    <GoalRow key={g._id} goal={g} count={counts.get(g._id)} quarter={withQuarter ? (g.quarter ? `Q${g.quarter}` : "Later") : undefined} onOpen={() => openGoal(g, from)} />
  ));
  const quarterBody = (n: QuarterNumber) => {
    const q = QUARTERS[n - 1]!, items = inQuarter(n);
    return (
      <>
        <div className="flex items-start justify-between gap-3 pt-3.5 pr-2 pb-3 pl-[18px]">
          <div className="min-w-0">
            <h2 className="text-[23px] leading-[1.2]" style={SERIF}>{q.name} · {q.place}</h2>
            <p className="mt-1 text-[14px]" style={{ color: "var(--muted)" }}>{q.dates} · {items.length ? `${items.filter((g) => g.status === "achieved").length} of ${items.length} achieved` : "No goals yet"}</p>
          </div>
          <button onClick={close} aria-label="Close" className={`${ICON} -mt-1.5`} style={{ color: "var(--muted)" }}><X size={18} /></button>
        </div>
        {list(items, { at: "quarter", n })}
        <div className="px-[18px] pt-3 pb-4" style={LINE}>
          <button onClick={() => show({ at: "new", quarter: n, from: { at: "quarter", n } })} className={`${QUIET} pv-row w-full`} style={EDGE}>+ New goal</button>
        </div>
      </>
    );
  };

  const title = (
    <div className={layout === "tall" ? "px-5 pt-5" : "absolute z-[1] top-[3.4%] left-[1.9%]"} style={{ width: layout === "tall" ? undefined : `clamp(270px, 40%, 560px)` }}>
      <div className="flex items-center gap-2">
        <h1 className="whitespace-nowrap leading-none" style={{ ...SERIF, fontSize: layout === "tall" ? 34 : `clamp(30px, ${(mapWidth * 0.031).toFixed(1)}px, 58px)` }}>My {year} <span style={{ color: "var(--accent)" }}>goals</span></h1>
        <span className="flex shrink-0">
          {([[-1, ChevronLeft, "Year before"], [1, ChevronRight, "Year after"]] as const).map(([step, Icon, label]) => (
            <button key={label} aria-label={`${label}, ${year + step}`} title={String(year + step)} onClick={() => { setPicked(year + step); setAsked(undefined); }}
              className="pv-row flex items-center justify-center w-9 h-11 rounded-[10px]" style={{ color: "var(--muted)" }}><Icon size={20} /></button>
          ))}
        </span>
      </div>
      <FocusLine text={focus} onSave={onFocusLine} />
      <div className="h-2.5 max-w-[340px] rounded-full overflow-hidden" style={{ marginTop: mapWidth > 1100 ? 16 : 8, background: "var(--line)" }}>
        <div className="pv-year h-full rounded-full" style={{ width: `${share * 100}%`, background: "var(--go)" }} />
      </div>
      <p aria-live="polite" className="mt-2 text-[15px] leading-[1.4] whitespace-nowrap">{ready && <><strong className="font-semibold">{yearText(mine)}</strong> · {dayOfYear(year, now)}</>}</p>
    </div>
  );

  return (
    <div ref={row} className={`flex flex-1 items-start gap-4 mx-6 max-sm:mx-3 ${beside ? "" : "flex-col"}`}>
      <section aria-label={`My ${year} goals`} className="relative min-w-0 w-full overflow-hidden" style={{ ...CARD, ...(beside ? { flex: "1 1 0", position: "sticky", top: 14 } : {}) }}>
        {layout === "tall" && title}
        <div className="relative" style={{ aspectRatio: layout === "tall" ? "400 / 520" : `${road.w} / ${road.h}` }}>
          <svg aria-hidden viewBox={`0 0 ${road.w} ${road.h}`} className="absolute inset-0 w-full h-full">
            <Landscape layout={layout} />
            <g fill="none" strokeLinecap="round" strokeLinejoin="round">
              <path d={road.d} stroke="var(--roade)" strokeWidth={17} />
              <path d={road.d} stroke="var(--road)" strokeWidth={13.5} />
              {share > 0 && <path className="pv-walk" d={road.d} stroke="var(--go)" strokeWidth={13.5} strokeDasharray={`${at.length.toFixed(1)} 9999`} />}
              <path d={arrows(false)} stroke="var(--muted)" strokeWidth={2.1} />
              <path d={arrows(true)} stroke="var(--go-fg)" strokeWidth={2.1} />
            </g>
          </svg>
          {layout !== "tall" && title}
          <span aria-hidden className="absolute w-4 h-4 -m-2 rounded-full" style={{ left: px(road.stops[0]!.x), top: py(road.stops[0]!.y), border: "2px solid var(--go-fg)", background: "var(--go)" }} />

          {QUARTERS.map(({ n, name, place }) => {
            const items = inQuarter(n), won = items.filter((g) => g.status === "achieved").length, stop = road.stops[n]!;
            const on = lit === n, full = items.length > 0 && won === items.length && !on;
            // Beside the road, never on it; on the right edge it stays inside the card.
            const under = layout === "tall" ? n === 2 || n === 3 : n < 3;
            const label: CSSProperties = layout === "tall" && !under
              ? { right: 54, top: 12 }
              : under ? { left: "50%", top: 56, transform: "translateX(-50%)" }
                : n === 4 && (1 - stop.x / road.w) * mapWidth < 90 ? { right: -14, top: 52 } : { left: 34, top: 50 };
            return (
              <button key={n} onClick={() => (panel?.at === "quarter" && panel.n === n ? close() : show({ at: "quarter", n }))}
                aria-label={`${name}, ${place}: ${won} of ${items.length} goals achieved`} aria-expanded={panel?.at === "quarter" && panel.n === n}
                className="pv-stop absolute w-[52px] h-[52px] -m-[26px]" style={{ left: px(stop.x), top: py(stop.y), zIndex: on ? 3 : 1 }}>
                <span className="pv-dot flex items-center justify-center rounded-full font-bold"
                  style={{ width: on ? 52 : 38, height: on ? 52 : 38, margin: on ? 0 : 7, fontSize: on ? 22 : 16, border: on ? "4px solid var(--task)" : `2px solid var(${full ? "--go" : "--roade"})`, ...(on || full ? GO : { background: "var(--task)" }) }}>
                  {full ? <Check size={17} strokeWidth={3} /> : n}
                </span>
                <span className="absolute px-2.5 py-[3px] rounded-[9px] text-[14px] font-bold leading-[1.4] whitespace-nowrap"
                  style={{ ...label, ...(on ? { ...GO, border: "1px solid var(--go)" } : { background: "var(--task)", border: "1px solid var(--edge)" }) }}>
                  {name} <span className="font-medium">{won}/{items.length}</span>
                </span>
              </button>
            );
          })}

          <span aria-hidden className="pv-me absolute z-[2] flex items-center justify-center w-[42px] h-[42px] -m-[21px] rounded-full text-[16px] font-bold pointer-events-none"
            style={{ left: px(at.x), top: lifted ? `calc(${py(at.y)} - 42px)` : py(at.y), border: "3px solid var(--go)", background: "var(--btn)", color: "var(--btn-fg)", boxShadow: "0 0 0 3px var(--bg)" }}>{initial}</span>

          {popFits && panel?.at === "quarter" && (
            <section aria-label={QUARTERS[panel.n - 1]!.name} className="absolute z-[4]"
              style={{ width: POP_WIDTH, left: px(road.stops[panel.n]!.x), bottom: `calc(${(100 - (road.stops[panel.n]!.y / road.h) * 100).toFixed(2)}% + 44px)`, transform: `translateX(${panel.n === 4 ? "-80%" : "-50%"})` }}>
              <div className="rounded-[16px]" style={{ ...EDGE, background: "var(--task)", boxShadow: "0 24px 48px -14px rgba(0,0,0,0.6)" }}>{quarterBody(panel.n)}</div>
              <span aria-hidden className="absolute -bottom-2 w-[15px] h-[15px] -ml-2 rotate-45" style={{ left: panel.n === 4 ? "80%" : "50%", background: "var(--task)", borderRight: "1px solid var(--edge)", borderBottom: "1px solid var(--edge)" }} />
            </section>
          )}
        </div>
        <button onClick={() => (panel?.at === "all" ? close() : show({ at: "all" }))} aria-expanded={panel?.at === "all"}
          className={`${QUIET} pv-lift ${layout === "tall" ? "block w-[calc(100%-40px)] mx-5 my-4" : "absolute z-[1] top-[3.2%] right-[1.5%]"}`} style={{ ...EDGE, background: "var(--task)" }}>All goals</button>
      </section>

      {aside && (
        <aside ref={box} aria-label={panel.at === "all" ? "All goals" : panel.at === "quarter" ? QUARTERS[panel.n - 1]!.name : "Goal"} className="flex flex-col w-full scroll-mt-3"
          style={{ ...CARD, background: "var(--task)", ...(beside ? { flex: `0 0 ${width - 16 - mapWidth}px`, width: 0, minHeight: (mapWidth * road.h) / road.w } : {}) }}>
          {panel.at === "quarter" && quarterBody(panel.n)}
          {panel.at === "all" && (
            <>
              <Head onClose={close}><h2 className="text-[24px]" style={SERIF}>All goals</h2></Head>
              {list(mine, { at: "all" }, true)}
              {!mine.length && <p className="px-[22px] py-4 text-[15.5px]" style={{ ...LINE, color: "var(--muted)" }}>Nothing set for {year} yet.</p>}
              <div className="mt-auto px-[22px] pt-3.5 pb-[18px]" style={LINE}><button onClick={() => show({ at: "new", from: { at: "all" } })} className={`${QUIET} pv-row w-full`} style={EDGE}>+ New goal</button></div>
            </>
          )}
          {panel.at === "goal" && open && (
            <OpenGoal key={open._id} goal={open} count={counts.get(open._id)} tasks={tasks.filter((t) => t.goalId === open._id)} now={now}
              onBack={panel.from ? () => show(panel.from!) : undefined} onClose={close} onRename={(t) => onChange(open._id, { title: t })} onQuarter={(q) => onChange(open._id, { quarter: q ?? null })}
              onAchieve={() => onAchieve(open)} onAddTask={(t) => onAddTask(t, open._id)} onToggleTask={onToggleTask} onOpenTask={onOpenTask}
              onDelete={async () => {
                if (!(await confirm({ title: `Delete “${open.title}”?`, message: "Its tasks stay in your lists.", confirmLabel: "Delete", destructive: true }))) return;
                show(panel.from ?? null);
                onDelete(open._id);
              }} />
          )}
          {panel.at === "new" && (
            <NewGoal quarter={panel.quarter} onQuarter={(quarter) => show({ ...panel, quarter })} onBack={panel.from ? () => show(panel.from!) : undefined} onClose={close}
              onCreate={async (t) => {
                const made = await onCreate(t, year, panel.quarter);
                if (made) show({ at: "goal", id: made._id, from: panel.from });
                return !!made;
              }} />
          )}
        </aside>
      )}
    </div>
  );
}

function Head({ children, tools, onClose }: { children: ReactNode; tools?: ReactNode; onClose: () => void }) {
  return (
    <div className="flex items-center justify-between gap-2 min-h-[60px] pt-1.5 pr-2.5 pl-[22px]">
      <div className="flex-1 min-w-0 flex">{children}</div>
      {tools}
      <button onClick={onClose} aria-label="Close" className={ICON} style={{ color: "var(--muted)" }}><X size={18} /></button>
    </div>
  );
}

/** "Q2 goal · Apr 1 to Jun 30", which goes back to the list it was opened from. */
function Kind({ quarter, onBack }: { quarter?: number; onBack?: () => void }) {
  const q = quarter ? QUARTERS[quarter - 1] : undefined;
  const text = q ? `${q.name} goal · ${q.dates}` : "Goal for later";
  const look = "flex items-center gap-[9px] min-w-0 text-[15px]";
  return onBack
    ? <button onClick={onBack} aria-label={`Back to the list. ${text}`} className={`${look} pv-row h-11 -ml-2.5 pl-1 pr-2.5 rounded-[10px]`} style={{ color: "var(--muted)" }}><ChevronLeft size={19} color="var(--accent)" className="shrink-0" /><span className="truncate">{text}</span></button>
    : <span className={look} style={{ color: "var(--muted)" }}><Target aria-hidden size={19} strokeWidth={2.2} color="var(--accent)" className="shrink-0" /><span className="truncate">{text}</span></span>;
}

const Done = () => <span aria-hidden className="flex items-center justify-center w-5 h-5 shrink-0 rounded-full" style={GO}><Check size={11} strokeWidth={3.6} /></span>;

function GoalRow({ goal, count, quarter, onOpen }: { goal: YearGoal; count?: GoalCount; quarter?: string; onOpen: () => void }) {
  const text = countText(goal, count);
  return (
    <button onClick={onOpen} className="pv-row flex items-start gap-3 w-full min-h-[60px] px-[18px] py-[11px] text-left" style={LINE}>
      <span className="mt-px flex">{goal.status === "achieved" ? <Done /> : <Target aria-hidden size={19} strokeWidth={2.2} color="var(--accent)" />}</span>
      <span className="flex-1 min-w-0">
        <span className="block text-[15.5px] font-semibold leading-[1.35] break-words">{goal.title}</span>
        <span className="flex items-center gap-2.5 mt-[7px]">
          <Bar share={goalShare(goal, count)} className="h-1" />
          <span className="shrink-0 text-[13.5px]" style={{ color: "var(--muted)" }}>{quarter ? `${quarter} · ${text}` : text}</span>
        </span>
      </span>
    </button>
  );
}

const Bar = ({ share, className }: { share: number; className: string }) => (
  <span className={`block flex-1 rounded-full overflow-hidden ${className}`} style={{ background: "var(--line)" }}><span className="pv-year block h-full rounded-full" style={{ width: `${share * 100}%`, background: "var(--go)" }} /></span>
);

function QuarterChoice({ value, onPick }: { value?: number; onPick: (q?: QuarterNumber) => void }) {
  return (
    <div role="group" aria-label="Quarter" className="flex gap-1 mt-5 p-1 rounded-[12px]" style={{ border: "1px solid var(--field-bd)", background: "var(--drawer)" }}>
      {[...QUARTERS.map(({ n, name }) => ({ n, name })), { n: undefined, name: "Later" }].map(({ n, name }) => (
        <button key={name} type="button" aria-pressed={value === n} onClick={() => onPick(n)} className="flex-1 h-11 rounded-[9px] text-[15px] font-semibold" style={value === n ? GO : { color: "var(--ink2)" }}>{name}</button>
      ))}
    </div>
  );
}

/** A name that grows with its words. Enter or leaving it saves. */
function GoalName({ value, onValue, onDone, autoFocus }: { value: string; onValue: (v: string) => void; onDone: () => void; autoFocus?: boolean }) {
  const el = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    if (el.current) { el.current.style.height = "0"; el.current.style.height = `${el.current.scrollHeight}px`; }
  }, [value]);
  return (
    <textarea ref={el} rows={1} maxLength={200} autoFocus={autoFocus} aria-label="Goal name" placeholder="What do you want to achieve?" value={value} onChange={(e) => onValue(e.target.value)} onBlur={onDone}
      onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); e.currentTarget.blur(); } }}
      className="pv-field block w-[calc(100%+16px)] -mx-2 px-2 py-1 rounded-[9px] bg-transparent resize-none overflow-hidden text-[27px] leading-[1.25]" style={SERIF} />
  );
}

function NewGoal({ quarter, onQuarter, onBack, onClose, onCreate }: {
  quarter?: QuarterNumber; onQuarter: (q?: QuarterNumber) => void; onBack?: () => void; onClose: () => void; onCreate: (title: string) => Promise<boolean>;
}) {
  const [name, setName] = useState("");
  const [saving, setSaving] = useState(false);
  const title = name.replace(/\s+/g, " ").trim();
  const save = async () => {
    if (!title || saving) return;
    setSaving(true);
    if (!(await onCreate(title))) setSaving(false);
  };
  return (
    <form className="flex flex-col flex-1" onSubmit={(e) => { e.preventDefault(); void save(); }}
      onKeyDown={(e) => { if (e.key === "Enter" && e.target instanceof HTMLTextAreaElement) void save(); }}>
      <Head onClose={onClose}><Kind quarter={quarter} onBack={onBack} /></Head>
      <div className="px-[22px] pt-0.5 pb-5">
        <GoalName value={name} onValue={setName} onDone={() => undefined} autoFocus />
        <QuarterChoice value={quarter} onPick={onQuarter} />
      </div>
      <div className="mt-auto px-[22px] pt-3.5 pb-[18px]" style={LINE}>
        <button type="submit" disabled={!title || saving} className="w-full h-12 rounded-[12px] text-[15.5px] font-semibold" style={title ? { ...GO, border: "1px solid var(--go)" } : { ...EDGE, color: "var(--muted)" }}>Add goal</button>
      </div>
    </form>
  );
}

function OpenGoal<T extends PlannerTask>({ goal, count, tasks, now, onBack, onClose, onRename, onQuarter, onAchieve, onDelete, onAddTask, onToggleTask, onOpenTask }: {
  goal: YearGoal;
  count?: GoalCount;
  tasks: T[];
  now: Date;
  onBack?: () => void;
  onClose: () => void;
  onRename: (title: string) => void;
  onQuarter: (q?: QuarterNumber) => void;
  onAchieve: () => void;
  onDelete: () => void;
  onAddTask: (title: string) => Promise<boolean>;
  onToggleTask: (task: T) => void;
  onOpenTask: (task: T) => void;
}) {
  const [name, setName] = useState(goal.title);
  const [unfolded, setUnfolded] = useState(false);
  const [adding, setAdding] = useState("");
  const [saving, setSaving] = useState(false);
  useEffect(() => setName(goal.title), [goal.title]);
  const todo = tasks.filter((t) => !isDone(t)).sort(compareTasks), finished = tasks.filter(isDone);
  const achieved = goal.status === "achieved", ready = !achieved && tasks.length > 0 && !todo.length;
  const rename = () => {
    const next = name.replace(/\s+/g, " ").trim();
    if (!next || next === goal.title) setName(goal.title);
    else onRename(next);
  };
  const add = async () => {
    const title = adding.trim();
    if (!title || saving) return;
    setSaving(true);
    if (await onAddTask(title)) setAdding("");
    setSaving(false);
  };
  const tick = (t: T, on: boolean) => (
    <button role="checkbox" aria-checked={on} aria-label={t.title} onClick={() => onToggleTask(t)} className="flex items-center justify-center w-[46px] h-[46px] shrink-0">
      {on ? <Done /> : <span className="w-[21px] h-[21px] rounded-full" style={{ border: "1.5px solid var(--muted)" }} />}
    </button>
  );
  return (
    <>
      <Head onClose={onClose} tools={<button onClick={onDelete} aria-label="Delete goal" title="Delete goal" className={`${ICON} -mr-2`} style={{ color: "var(--muted)" }}><Trash2 size={17} /></button>}>
        <Kind quarter={goal.quarter} onBack={onBack} />
      </Head>
      <div className="px-[22px] pt-0.5 pb-5">
        <GoalName value={name} onValue={setName} onDone={rename} />
        <div className="flex items-center gap-3 mt-3"><Bar share={goalShare(goal, count)} className="h-2" /><span className="text-[15px] font-semibold whitespace-nowrap">{countText(goal, count)}</span></div>
        <QuarterChoice value={goal.quarter} onPick={onQuarter} />
      </div>
      <h3 className="px-[22px] pt-3.5 pb-[9px] text-[15px] font-semibold" style={LINE}>
        {todo.length ? `${todo.length} ${todo.length === 1 ? "task" : "tasks"} left` : tasks.length ? "Every task is done" : "What’s the first step?"}
      </h3>
      {todo.map((t) => (
        <div key={t._id} className="flex items-center min-h-[58px] pr-[22px] pl-[9px]" style={LINE}>
          {tick(t, false)}
          <button onClick={() => onOpenTask(t)} className="flex-1 min-w-0 py-[9px] text-left">
            <span className="block text-[15.5px] font-medium leading-[1.35] break-words">{t.title}</span>
            <span className="block mt-0.5 text-[13.5px]" style={{ color: "var(--muted)" }}>{[QUADRANTS.find((q) => q.id === t.quadrant)?.name, dueLabel(t, now)].filter(Boolean).join(" · ")}</span>
          </button>
        </div>
      ))}
      <form onSubmit={(e) => { e.preventDefault(); void add(); }} className="flex items-center min-h-[54px] pr-[22px] pl-[9px]" style={LINE}>
        <span aria-hidden className="w-[46px] shrink-0 text-center text-[21px]" style={{ color: "var(--accent)" }}>+</span>
        <input value={adding} onChange={(e) => setAdding(e.target.value)} maxLength={500} autoComplete="off" enterKeyHint="done" aria-label="Add a task to this goal" placeholder="Add a task to this goal"
          className="pv-field flex-1 min-w-0 h-11 px-2 -ml-2 rounded-[9px] bg-transparent text-[15.5px]" />
        {adding.trim() && <button className="h-9 px-3.5 ml-2 rounded-[10px] text-[14.5px] font-semibold" style={GO}>Add</button>}
      </form>
      {finished.length > 0 && (
        <>
          <button onClick={() => setUnfolded(!unfolded)} aria-expanded={unfolded} className="pv-row flex items-center gap-[9px] w-full min-h-12 px-[22px] text-[15px] text-left" style={{ ...LINE, color: "var(--muted)" }}>
            <ChevronRight size={15} strokeWidth={2.2} style={{ transform: unfolded ? "rotate(90deg)" : undefined }} />{finished.length} done
          </button>
          {unfolded && finished.map((t) => (
            <div key={t._id} className="flex items-center min-h-[46px] pr-[22px] pl-[9px]">{tick(t, true)}<span className="min-w-0 text-[15.5px] line-through break-words" style={{ color: "var(--muted)" }}>{t.title}</span></div>
          ))}
        </>
      )}
      <div className="mt-auto px-[22px] pt-3.5 pb-[18px]" style={LINE}>
        <button onClick={onAchieve} className="w-full h-12 rounded-[12px] text-[15.5px] font-semibold" style={ready ? { ...GO, border: "1px solid var(--go)" } : EDGE}>{achieved ? "Achieved · Undo" : "Mark as achieved"}</button>
      </div>
    </>
  );
}

/** One line to keep in mind all year. Enter or leaving it saves. */
function FocusLine({ text, onSave }: { text: string; onSave: (text: string) => void }) {
  const [value, setValue] = useState(text);
  useEffect(() => setValue(text), [text]);
  return (
    <input value={value} onChange={(e) => setValue(e.target.value)} maxLength={120} autoComplete="off" enterKeyHint="done" aria-label="What to keep in mind every day" placeholder="What do you want to keep in mind?"
      onBlur={() => { const next = value.trim(); setValue(next); if (next !== text) onSave(next); }}
      onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }}
      className="pv-field block w-[calc(100%+16px)] h-9 mt-1.5 -mx-2 px-2 rounded-[9px] bg-transparent text-[16px] text-ellipsis" />
  );
}
