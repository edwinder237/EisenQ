"use client";

import { useEffect, useState, type ReactNode } from "react";
import { Check, ChevronRight, Plus, X } from "lucide-react";
import { isDone, isOwnSteps, linesOf, type PlannerTask } from "~/lib/planner-view";
import { Chevron, MENU_ROW, Menu, mix } from "~/components/planner/parts";
import { useSubtasks, type PlannerWrites } from "~/components/planner/usePlannerWrites";

export interface SavedChecklists {
  /** null while they load. */
  items: { id: string; name: string; stepCount: number }[] | null;
  connected: boolean;
  problem: string;
  load: () => void;
  connect: () => void;
  save: (name: string, steps: string[]) => Promise<boolean>;
}

function Row({ done, text, onTick, children }: { done: boolean; text: string; onTick: () => void; children: ReactNode }) {
  return (
    <div className="pv-step flex items-center h-[42px] pr-1.5">
      <button role="checkbox" aria-checked={done} aria-label={text} onClick={onTick} className="flex items-center justify-center w-12 h-[42px] shrink-0">
        <span className="flex items-center justify-center w-5 h-5 rounded-full" style={{ border: `1.5px solid ${done ? "var(--bar)" : "var(--muted)"}`, background: done ? "var(--bar)" : "transparent" }}>
          {done && <Check size={11} strokeWidth={3.6} color="#fffdf8" />}
        </span>
      </button>
      {children}
    </div>
  );
}

/** A step's words, edited in place. Saved when you leave it or press Enter; emptied means removed. */
function StepText({ text, done, onSave, onRemove, onGrow }: { text: string; done: boolean; onSave: (t: string) => void; onRemove: () => void; onGrow?: () => void }) {
  const [draft, setDraft] = useState(text);
  useEffect(() => setDraft(text), [text]);
  const leave = () => {
    const next = draft.trim();
    if (!next) onRemove();
    else if (next !== text) onSave(next);
  };
  return (
    <>
      <input aria-label="Step" value={draft} maxLength={5000} onChange={(e) => setDraft(e.target.value)} onBlur={leave}
        onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); if (e.key === "Escape") { e.stopPropagation(); setDraft(text); } }}
        className="pv-field flex-1 min-w-0 h-[42px] bg-transparent text-[15.5px]"
        style={{ color: done ? "var(--muted)" : "var(--ink)", textDecoration: done ? "line-through" : "none" }} />
      {onGrow && !done && (
        <button onClick={onGrow} className="pv-grow pv-row h-9 px-2.5 rounded-[9px] text-[14px] whitespace-nowrap" style={{ color: "var(--accent)" }}>Make it a task</button>
      )}
    </>
  );
}

/** One list for everything a task is made of: its own steps, its checklists, its subtasks, and steps that became tasks. */
export function Steps({ task, linked, writes, saved, onOpen, onToggle, onCount }: {
  task: PlannerTask;
  linked: PlannerTask[];
  writes: PlannerWrites;
  saved: SavedChecklists;
  onOpen: (id: string) => void;
  onToggle: (task: PlannerTask) => void;
  onCount: (id: string, total: number, done: number) => void;
}) {
  const subs = useSubtasks(task, onCount);
  const [typed, setTyped] = useState("");
  const [menu, setMenu] = useState(false);
  const [naming, setNaming] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const lists = [...(task.checklists ?? [])].sort((a, b) => a.order - b.order)
    .map((c) => ({ ...c, steps: c.steps.filter((s) => s.text.trim()) }));
  const all = [...subs.items.map(isDone), ...linked.map(isDone), ...lists.flatMap((c) => c.steps.map((s) => s.done))];
  const own = [...subs.items.map((t) => t.title), ...lists.filter(isOwnSteps).flatMap((c) => c.steps.map((s) => s.text))];

  const add = () => { if (typed.trim()) { writes.addSteps(task._id, [typed]); setTyped(""); } };
  const keep = async () => {
    if (!naming?.trim() || busy) return;
    setBusy(true);
    if (await saved.save(naming.trim(), own)) setNaming(null);
    setBusy(false);
  };

  return (
    <div className="pt-3" style={{ borderTop: "1px solid var(--line2)" }}>
      <div className="flex items-center gap-3 min-h-11 mb-1.5">
        <h3 className="text-[17px] font-semibold">Steps</h3>
        <span className="text-[14px]" style={{ color: "var(--muted)" }}>{all.length ? `${all.filter(Boolean).length} of ${all.length}` : ""}</span>
        <span className="flex-1" />
        {naming === null && (
          <Menu open={menu} onClose={() => setMenu(false)} label="Saved checklists" width={300} align="right" className="-mr-3"
            trigger={
              <button aria-haspopup="true" aria-expanded={menu} onClick={() => { if (!menu) saved.load(); setMenu(!menu); }}
                className="flex items-center gap-[7px] h-11 px-3 rounded-[10px] text-[14.5px] font-semibold"
                style={{ color: "var(--accent)", background: menu ? mix("var(--ink)", 11) : "transparent" }}>
                Checklists<Chevron size={15} />
              </button>
            }>
            {!saved.connected ? (
              <div className="p-2.5">
                <div className="text-[16px] font-semibold">Write it once, reuse it</div>
                <p className="mt-1.5 mb-3.5 text-[14.5px] leading-normal" style={{ color: "var(--ink2)" }}>Connect Myndlist to keep your checklists and add them to any task.</p>
                <button onClick={() => { setMenu(false); saved.connect(); }} className="h-11 px-[18px] rounded-[10px] text-[15px] font-semibold" style={{ background: "var(--btn)", color: "var(--btn-fg)" }}>Connect</button>
              </div>
            ) : (
              <>
                <div className="pv-scroll max-h-[290px] overflow-y-auto">
                  {saved.items?.map((v) => (
                    <button key={v.id} className={MENU_ROW} onClick={() => { setMenu(false); void writes.attachList(task._id, v.id); }}>
                      <span className="flex-1 min-w-0 truncate">{v.name}</span>
                      <span className="text-[14px] font-normal whitespace-nowrap" style={{ color: "var(--muted)" }}>{v.stepCount} {v.stepCount === 1 ? "step" : "steps"}</span>
                    </button>
                  ))}
                  {!saved.items?.length && (
                    <p className="px-3 py-3 text-[14.5px]" style={{ color: "var(--muted)" }}>
                      {saved.problem || (saved.items ? "No saved checklists yet." : "Loading…")}
                    </p>
                  )}
                </div>
                {own.length > 1 && (
                  <div className="mt-1.5 pt-1.5" style={{ borderTop: "1px solid var(--line)" }}>
                    <button className={MENU_ROW} style={{ color: "var(--accent)" }} onClick={() => { setMenu(false); setNaming(""); }}><Plus size={16} />Save these steps</button>
                  </div>
                )}
              </>
            )}
          </Menu>
        )}
      </div>

      {naming !== null && (
        <div className="flex items-center gap-1.5 mb-2.5 p-1 pl-3.5 rounded-[12px]" style={{ border: "1px solid var(--accent)" }}>
          <input autoFocus aria-label="Checklist name" placeholder="Name it, like Client handoff" value={naming} maxLength={200}
            onChange={(e) => setNaming(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter") void keep(); if (e.key === "Escape") { e.stopPropagation(); setNaming(null); } }}
            className="pv-field flex-1 min-w-0 h-10 bg-transparent text-[15px]" />
          <button onClick={() => setNaming(null)} className="h-10 px-2.5 text-[14.5px]" style={{ color: "var(--ink2)" }}>Cancel</button>
          <button onClick={() => void keep()} disabled={busy} className="h-10 px-4 rounded-[9px] text-[14.5px] font-semibold" style={{ background: "var(--go)", color: "var(--go-fg)" }}>Save</button>
        </div>
      )}

      <div className="rounded-[12px] overflow-hidden" style={{ border: "1px solid var(--edge)" }}>
        {linked.map((t) => (
          <Row key={t._id} done={isDone(t)} text={t.title} onTick={() => onToggle(t)}>
            <button onClick={() => onOpen(t._id)} className="flex flex-1 items-center min-w-0 h-[42px] text-[15.5px] text-left"
              style={{ color: isDone(t) ? "var(--muted)" : "var(--ink)", textDecoration: isDone(t) ? "line-through" : "none" }}>
              <span className="flex-1 min-w-0 truncate">{t.title}</span>
              <span className="flex items-center justify-center w-11 shrink-0" title="Open this task"><ChevronRight aria-hidden size={18} color="var(--accent)" /></span>
            </button>
          </Row>
        ))}
        {subs.items.map((t) => (
          <Row key={t._id} done={isDone(t)} text={t.title} onTick={() => subs.tick(t)}>
            <StepText text={t.title} done={isDone(t)} onSave={(v) => subs.rename(t, v)} onRemove={() => subs.remove(t)}
              onGrow={() => void writes.growTask(task, t.title, () => subs.remove(t))} />
          </Row>
        ))}
        {lists.map((c) => (
          <div key={c.id}>
            {!isOwnSteps(c) && (
              <div className="flex items-center h-10 pl-4" style={{ background: "var(--task)" }}>
                <span className="flex-1 min-w-0 truncate text-[14px] font-semibold" style={{ color: "var(--ink2)" }}>{c.name}</span>
                <button aria-label={`Remove ${c.name} from this task`} title="Remove from this task" onClick={() => writes.dropList(task._id, c.id)}
                  className="flex items-center justify-center w-11 h-10" style={{ color: "var(--muted)" }}><X size={14} /></button>
              </div>
            )}
            {c.steps.map((s) => (
              <Row key={s.id} done={s.done} text={s.text} onTick={() => writes.tickStep(task._id, c.id, s.id, !s.done)}>
                <StepText text={s.text} done={s.done} onSave={(v) => writes.renameStep(task._id, c.id, s.id, v)} onRemove={() => writes.removeStep(task._id, c.id, s.id)}
                  onGrow={() => void writes.growTask(task, s.text, () => writes.removeStep(task._id, c.id, s.id))} />
              </Row>
            ))}
          </div>
        ))}
        <div className="flex items-center h-[46px]" style={{ borderTop: all.length ? "1px solid var(--line2)" : undefined }}>
          <span className="flex justify-center w-12 shrink-0"><Plus size={16} color="var(--accent)" /></span>
          <input aria-label="Add a step" placeholder={all.length ? "Add a step" : "Write the first step"} value={typed} maxLength={5000}
            onChange={(e) => setTyped(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); add(); } }}
            onPaste={(e) => {
              const lines = linesOf(e.clipboardData.getData("text"));
              if (lines.length < 2) return;
              e.preventDefault();
              writes.addSteps(task._id, lines);
            }}
            className="pv-field flex-1 min-w-0 h-[46px] pr-3 bg-transparent text-[15.5px]" />
          {typed.trim() && (
            <button onClick={add} className="h-9 mr-[5px] px-3.5 shrink-0 rounded-[9px] text-[14.5px] font-semibold whitespace-nowrap" style={{ background: "var(--btn)", color: "var(--btn-fg)" }}>Add step</button>
          )}
        </div>
      </div>
    </div>
  );
}
