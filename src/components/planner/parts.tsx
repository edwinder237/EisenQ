"use client";

import { useEffect, useRef, type CSSProperties, type ReactNode, type Ref } from "react";
import { Check, ChevronDown } from "lucide-react";

// Small pieces the planner view's panels share. Colours are the app's own
// variables, plus the few `.planner-view` sets (src/styles/globals.css).

export const SERIF: CSSProperties = { fontFamily: "var(--font-serif)" };
export const mix = (color: string, percent: number, into = "transparent") => `color-mix(in srgb, ${color} ${percent}%, ${into})`;

/** Six dots: this can be dragged. */
export function Grip({ size = 17 }: { size?: number }) {
  return (
    <svg aria-hidden width={size} height={size} viewBox="0 0 24 24" fill="var(--muted)" className="shrink-0 opacity-75">
      {[5, 12, 19].map((y) => [9, 15].map((x) => <circle key={`${x}-${y}`} cx={x} cy={y} r="1.9" />))}
    </svg>
  );
}

/** Where a panel sits among the others, and how it is moved. */
export interface PanelPlace {
  order: number;
  flex: string;
  onGrab: () => void;
  /** True when a panel was being dragged and landed here. */
  onDropPanel: () => boolean;
}

/** A panel: border, title you drag it by, and its controls. */
export function Panel({ id, title, order, flex, controls, onGrab, onDropPanel, children, box }: PanelPlace & {
  id: string;
  title: string;
  controls?: ReactNode;
  children: ReactNode;
  box?: Ref<HTMLElement>;
}) {
  return (
    <section
      ref={box}
      aria-label={title}
      data-panel={id}
      onDragOver={(e) => { if (e.dataTransfer.types.includes("application/x-eisenq-panel")) e.preventDefault(); }}
      onDrop={(e) => { if (onDropPanel()) e.preventDefault(); }}
      className="pv-panel min-w-0 flex flex-col rounded-[18px]"
      style={{ background: "var(--card)", border: "1px solid var(--edge)", order, flex }}
    >
      <div className="relative z-[4] flex flex-wrap items-center gap-x-2 gap-y-1 pl-5 pr-3.5 pt-2.5 pb-2" style={{ borderBottom: "1px solid var(--line)" }}>
        <div
          draggable
          title="Drag to move this panel"
          onDragStart={(e) => { e.dataTransfer.setData("application/x-eisenq-panel", id); e.dataTransfer.effectAllowed = "move"; onGrab(); }}
          className="flex flex-1 items-center gap-1.5 min-h-11 -ml-1.5 cursor-grab"
        >
          <Grip size={18} />
          <h2 className="text-[22px] whitespace-nowrap" style={SERIF}>{title}</h2>
        </div>
        {controls}
      </div>
      {children}
    </section>
  );
}

/**
 * A menu under its button. Clicking away or Escape closes it. It is moved back
 * inside the window when it would stick out of it.
 */
export function Menu({ open, onClose, label, width, align = "left", trigger, children, className }: {
  open: boolean;
  onClose: () => void;
  label: string;
  width: number;
  align?: "left" | "right";
  trigger: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const el = box.current;
    if (el) {
      const r = el.getBoundingClientRect();
      const shift = r.left < 12 ? 12 - r.left : r.right > window.innerWidth - 12 ? window.innerWidth - 12 - r.right : 0;
      if (shift) el.style.marginLeft = `${shift}px`;
    }
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); onClose(); } };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [open, onClose]);
  return (
    <div className={`relative ${className ?? ""}`}>
      {trigger}
      {open && (
        <>
          <div aria-hidden onClick={onClose} className="fixed inset-0 z-10" />
          <div ref={box} role="group" aria-label={label} className="absolute top-[calc(100%+6px)] z-20 rounded-[14px] p-2"
            style={{ [align]: 0, width, maxWidth: "calc(100vw - 24px)", background: "var(--task)", border: "1px solid var(--edge)", boxShadow: "0 24px 48px -14px rgba(0,0,0,0.6)" }}>
            {children}
          </div>
        </>
      )}
    </div>
  );
}

export const MENU_ROW = "pv-row flex items-center gap-3 w-full min-h-11 px-3 py-1.5 rounded-[9px] text-[15.5px] font-medium text-left";

/** A row in a menu with a coloured tick box. */
export function CheckRow({ on, color, tick = "#fffdf8", label, count, onClick }: {
  on: boolean; color: string; tick?: string; label: string; count: string | number; onClick: () => void;
}) {
  return (
    <button role="checkbox" aria-checked={on} onClick={onClick} className={MENU_ROW} style={{ color: on ? "var(--ink)" : "var(--muted)" }}>
      <span className="flex items-center justify-center w-[22px] h-[22px] shrink-0 rounded-[6px]"
        style={{ border: `1.5px solid ${on ? color : "var(--muted)"}`, background: on ? color : "transparent" }}>
        {on && <Check size={14} strokeWidth={3.4} color={tick} />}
      </span>
      <span className="flex-1 min-w-0 truncate">{label}</span>
      <span className="text-[14px] font-normal" style={{ color: "var(--muted)" }}>{count}</span>
    </button>
  );
}

export const Chevron = ({ up = false, size = 16, color = "var(--accent)" }: { up?: boolean; size?: number; color?: string }) => (
  <ChevronDown aria-hidden size={size} strokeWidth={2.2} color={color} className="shrink-0" style={{ transform: up ? "rotate(180deg)" : undefined }} />
);

/** The look of a button that is on in a row of choices. */
export const tone = (on: boolean): CSSProperties => ({ color: on ? "var(--ink)" : "var(--muted)", background: on ? mix("var(--ink)", 11) : "transparent" });

/** The Plan button's three looks: picking a time, planned (green), not planned yet (gold when it's the one to do). */
export const planTone = (picking: boolean, planned: boolean, loud: boolean): CSSProperties =>
  picking ? { color: "#fffdf8", background: "var(--bar)", border: "1px solid transparent" }
    : planned ? { color: mix("#16a34a", 38, "var(--ink)"), background: mix("#16a34a", 26, "var(--task)"), border: `1px solid ${mix("#16a34a", 62, "var(--task)")}` }
      : loud ? { color: "var(--go-fg)", background: "var(--go)", border: "1px solid transparent" }
        : { color: "var(--accent)", background: "transparent", border: `1px solid ${mix("var(--accent)", 60)}` };
