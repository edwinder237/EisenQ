"use client";

import { useState } from "react";
import { Check, Pencil, X } from "lucide-react";
import { Panel, SERIF, type PanelPlace } from "~/components/planner/parts";

export interface RoutineRow { id: string; title: string; done: boolean; note?: string; late?: boolean; onToggle?: () => void }
export interface MissedRow { id: string; title: string; note: string; onDone: () => void; onDismiss: () => void }
export interface PaymentsLine {
  problem: boolean;
  /** null: payments aren't connected. */
  summary: { day: string; due: string; count: number; income: string; dayEnds: string; good: boolean } | null;
  onRetry: () => void;
  onOpen: () => void;
}

export function TodayPanel({ panel, routine, missed, payments, onManageRoutine }: {
  panel: PanelPlace;
  routine: RoutineRow[];
  missed: MissedRow[];
  payments: PaymentsLine;
  onManageRoutine: () => void;
}) {
  const [catchUp, setCatchUp] = useState(false);
  const done = routine.filter((r) => r.done).length;
  const tick = (on: boolean) => (
    <span className="flex items-center justify-center w-[18px] h-[18px] shrink-0 rounded-full" style={{ border: `1.5px solid ${on ? "var(--bar)" : "var(--muted)"}`, background: on ? "var(--bar)" : "transparent" }}>
      {on && <Check size={10} strokeWidth={3.6} color="#fffdf8" />}
    </span>
  );
  return (
    <Panel id="today" title="Today" {...panel}>
      <div className="px-5 pt-[18px] pb-3.5">
        <div className="flex items-baseline justify-between">
          <h3 className="text-[20px]" style={SERIF}>Routine</h3>
          {routine.length > 0 && <span className="text-[13.5px] whitespace-nowrap" style={{ color: "var(--muted)" }}>{done} of {routine.length} done</span>}
        </div>
        {routine.length === 0 ? (
          <div className="mt-2 text-[14.5px]" style={{ color: "var(--muted)" }}>
            {missed.length ? "Nothing on for today." : "The small things you do every day go here."}
            {!missed.length && <button onClick={onManageRoutine} className="block mt-1 h-10 font-semibold" style={{ color: "var(--accent)" }}>+ Build your routine</button>}
          </div>
        ) : (
          <>
            <div className="h-[5px] mt-2.5 mb-2 rounded-full overflow-hidden" style={{ background: "var(--line)" }}><div className="h-full rounded-full" style={{ width: `${(done / routine.length) * 100}%`, background: "var(--bar)" }} /></div>
            {routine.map((r) => (
              <button key={r.id} role="checkbox" aria-checked={r.done} disabled={!r.onToggle} onClick={r.onToggle} className="flex items-start gap-[11px] w-full py-[7px] text-left">
                <span className="pt-0.5">{tick(r.done)}</span>
                <span className="flex-1 min-w-0 text-[15px] leading-[1.45] break-words" style={{ color: r.done ? "var(--muted)" : "var(--ink)", textDecoration: r.done ? "line-through" : undefined }}>{r.title}</span>
                {r.note && !r.done && <span className="pt-px text-[13px] whitespace-nowrap" style={{ color: r.late ? "var(--late)" : "var(--muted)" }}>{r.note}</span>}
              </button>
            ))}
          </>
        )}
        {/* Seldom needed, so it comes after the list, in line with it. */}
        {(routine.length > 0 || missed.length > 0) && (
          <button onClick={onManageRoutine} className="flex items-center gap-[11px] h-11 -mb-1 text-[14px]" style={{ color: "var(--muted)" }}>
            <span className="flex justify-center w-[18px]"><Pencil aria-hidden size={14} /></span>Edit routine
          </button>
        )}
        {missed.length > 0 && (
          <div className="mt-2 pt-1.5" style={{ borderTop: "1px solid var(--line)" }}>
            <button onClick={() => setCatchUp(!catchUp)} aria-expanded={catchUp} className="flex items-center w-full h-10 text-[14px]">
              <span className="flex-1 text-left font-semibold">{missed.length} to catch up on</span><span style={{ color: "var(--accent)" }}>{catchUp ? "Hide" : "Show ›"}</span>
            </button>
            {catchUp && missed.map((m) => (
              <div key={m.id} className="flex items-start gap-[11px]">
                <button role="checkbox" aria-checked={false} onClick={m.onDone} className="flex flex-1 items-start gap-[11px] min-w-0 py-[7px] text-left">
                  <span className="pt-0.5">{tick(false)}</span>
                  <span className="min-w-0 text-[15px] leading-[1.45]">{m.title}<span className="block text-[13px]" style={{ color: "var(--muted)" }}>{m.note}</span></span>
                </button>
                <button onClick={m.onDismiss} aria-label={`Let go of ${m.title}`} title="Let it go" className="flex items-center justify-center w-9 h-9" style={{ color: "var(--muted)" }}><X size={14} /></button>
              </div>
            ))}
          </div>
        )}
      </div>
      {payments.problem ? (
        <div className="px-5 py-3.5 text-[14px]" style={{ borderTop: "1px solid var(--line)", color: "var(--muted)" }}>Couldn&apos;t load payments. <button onClick={payments.onRetry} className="font-semibold" style={{ color: "var(--accent)" }}>Retry</button></div>
      ) : payments.summary && (
        <button onClick={payments.onOpen} className="pv-row block w-full px-5 pt-4 pb-4 text-left" style={{ borderTop: "1px solid var(--line)" }}>
          <span className="block text-[11px] tracking-[0.12em] uppercase" style={{ color: "var(--muted)" }}>Payments due · {payments.summary.day}</span>
          <span className="block mt-2 text-[16px] font-semibold">
            {payments.summary.count ? <>{payments.summary.due} <span className="text-[13px] font-normal" style={{ color: "var(--muted)" }}>· {payments.summary.count} {payments.summary.count === 1 ? "payment" : "payments"}</span></> : "Nothing due"}
          </span>
          <span className="block mt-1.5 text-[13.5px]" style={{ color: "var(--muted)" }}>Income {payments.summary.income} · Day ends <span style={{ color: payments.summary.good ? undefined : "var(--late)" }}>{payments.summary.dayEnds}</span></span>
        </button>
      )}
    </Panel>
  );
}
