"use client";

import { useCallback, useEffect, useState, type ReactNode } from "react";
import { CalendarClock, LayoutGrid, Sun, X } from "lucide-react";
import { cn } from "~/lib/utils";

// The modular layout, served at /v2 only. The dashboard page renders the same
// sections either way; these components wrap them in panels when `modular` is
// true and render nothing but their children when it is false, so /dashboard
// keeps its markup exactly.

export type PanelId = "planner" | "matrix" | "today";

// Left to right, in the row and in the dock.
const PANELS: { id: PanelId; label: string; icon: typeof X }[] = [
  { id: "matrix", label: "Matrix", icon: LayoutGrid },
  { id: "planner", label: "Planner", icon: CalendarClock },
  { id: "today", label: "Today", icon: Sun },
];

const ALL_OPEN: Record<PanelId, boolean> = { planner: true, matrix: true, today: true };
const STORAGE_KEY = "eisenq-v2-panels";

function readStored(): Record<PanelId, boolean> | null {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<Record<PanelId, unknown>>;
    // A panel the stored choice has never heard of starts open.
    const open = { planner: parsed.planner !== false, matrix: parsed.matrix !== false, today: parsed.today !== false };
    // A stored state with everything hidden would leave an empty page.
    return PANELS.some((p) => open[p.id]) ? open : null;
  } catch {
    return null;
  }
}

function store(key: string, value: unknown) {
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Private mode or a full disk: the choice lasts for this visit only.
  }
}

/** True on screens wide enough for the panels to sit side by side (Tailwind's lg). False until mounted. */
export function useIsLarge() {
  const [large, setLarge] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia("(min-width: 1024px)");
    const update = () => setLarge(mq.matches);
    update();
    mq.addEventListener("change", update);
    return () => mq.removeEventListener("change", update);
  }, []);
  return large;
}

/** Which panels are showing. Remembered on this device; at least one stays open. */
export function usePanels() {
  const [open, setOpen] = useState(ALL_OPEN);

  // Read after mount: the server render has no localStorage to agree with.
  useEffect(() => {
    const stored = readStored();
    if (stored) setOpen(stored);
  }, []);

  const toggle = useCallback((id: PanelId) => {
    setOpen((prev) => {
      const next = { ...prev, [id]: !prev[id] };
      if (!PANELS.some((p) => next[p.id])) return prev;
      store(STORAGE_KEY, next);
      return next;
    });
  }, []);

  return { open, toggle };
}

/**
 * A remembered set of hidden things (the matrix's quadrants), out of `total`.
 * The last one showing can't be hidden.
 */
export function useHiddenSet(storageKey: string, total: number) {
  const [hidden, setHidden] = useState<string[]>([]);

  useEffect(() => {
    try {
      const parsed: unknown = JSON.parse(window.localStorage.getItem(storageKey) ?? "[]");
      if (Array.isArray(parsed)) {
        const ids = parsed.filter((x): x is string => typeof x === "string");
        if (ids.length < total) setHidden(ids);
      }
    } catch {
      // Unreadable: show everything.
    }
  }, [storageKey, total]);

  const toggle = useCallback((id: string) => {
    setHidden((prev) => {
      const next = prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id];
      if (next.length >= total) return prev;
      store(storageKey, next);
      return next;
    });
  }, [storageKey, total]);

  return { hidden, toggle };
}

/** The row the panels sit in. On large screens it fills the window and each panel scrolls by itself. */
export function PanelRow({ modular, children }: { modular: boolean; children: ReactNode }) {
  if (!modular) return <>{children}</>;
  return (
    <div className="flex flex-col lg:flex-row gap-[14px] px-4 md:px-6 lg:pb-5 lg:flex-1 lg:min-h-0">
      {children}
    </div>
  );
}

export function Panel({ modular, open, title, onHide, actions, className, bodyClassName, children }: {
  modular: boolean;
  open: boolean;
  title: string;
  onHide: () => void;
  /** Controls for the panel's header. They drop under the title when the panel is narrow. */
  actions?: ReactNode;
  className?: string;
  bodyClassName?: string;
  children: ReactNode;
}) {
  if (!modular) return <>{children}</>;
  if (!open) return null;
  return (
    <section
      aria-label={title}
      className={cn("rounded-2xl flex flex-col min-w-0 lg:min-h-0", className)}
      // scrollbar-color is inherited: every scroller inside the panel (the planner's
      // grid too) gets a thumb in the theme's colors and no track, light or dark.
      style={{ background: "color-mix(in srgb, var(--ink) 5%, transparent)", border: "1px solid var(--line)", scrollbarColor: "var(--muted6) transparent" }}
    >
      <div className="@container shrink-0">
        <div className="flex flex-wrap items-center gap-x-2 pl-[18px] pr-1 py-1">
          <h2 style={{ fontFamily: "var(--font-serif)", color: "var(--ink)" }} className="flex-1 text-[20px] font-normal leading-tight whitespace-nowrap">
            {title}
          </h2>
          {actions && (
            <div className="order-last w-full pb-2 pr-3 @2xl:order-none @2xl:w-auto @2xl:pb-0 @2xl:pr-0">{actions}</div>
          )}
          <button
            onClick={onHide}
            aria-label={`Hide ${title}`}
            title={`Hide ${title}`}
            className="w-11 h-11 flex items-center justify-center rounded-[10px] opacity-70 hover:opacity-100 transition-opacity"
            style={{ color: "var(--ink3)" }}
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>
      {/* @container: what is inside lays itself out by the panel's width, not the window's. */}
      <div className={cn("@container px-[14px] pb-4 lg:flex-1 lg:min-h-0 lg:overflow-y-auto [scrollbar-width:thin]", bodyClassName)}>
        {children}
      </div>
    </section>
  );
}

/** One toggle per quadrant: pressed while that quadrant shows in the matrix. */
export function QuadrantFilter({ items, hidden, onToggle }: {
  items: { id: string; label: string; color: string }[];
  hidden: string[];
  onToggle: (id: string) => void;
}) {
  return (
    <div role="group" aria-label="Quadrants shown" className="flex flex-wrap items-center gap-1.5">
      {items.map(({ id, label, color }) => {
        const on = !hidden.includes(id);
        return (
          <button
            key={id}
            onClick={() => onToggle(id)}
            aria-pressed={on}
            title={on ? `Hide ${label}` : `Show ${label}`}
            className="flex items-center gap-[7px] h-8 px-[11px] rounded-full text-[12.5px] transition-colors"
            style={{
              color: on ? "var(--ink)" : "var(--muted5)",
              background: on ? "var(--surface)" : "transparent",
              border: `1px solid ${on ? "var(--surface-bd)" : "var(--line)"}`,
            }}
          >
            <span
              className="w-[8px] h-[8px] rounded-full shrink-0"
              style={on ? { background: color } : { border: `1.5px solid ${color}` }}
            />
            {label}
          </button>
        );
      })}
    </div>
  );
}

/**
 * The floating switchboard: one button per panel, pressed while that panel shows.
 * It rests over the middle of the page footer, which the page keeps clear for it.
 */
export function PanelDock({ open, onToggle }: { open: Record<PanelId, boolean>; onToggle: (id: PanelId) => void }) {
  return (
    <div
      role="toolbar"
      aria-label="Panels"
      className="fixed bottom-4 left-1/2 -translate-x-1/2 z-40 flex items-center gap-1 p-[5px] rounded-[15px]"
      style={{ background: "var(--ink)", boxShadow: "0 14px 30px -14px rgba(0,0,0,0.6)" }}
    >
      {PANELS.map(({ id, label, icon: Icon }) => {
        const on = open[id];
        return (
          <button
            key={id}
            onClick={() => onToggle(id)}
            aria-pressed={on}
            title={on ? `Hide ${label}` : `Show ${label}`}
            className="flex items-center gap-2 h-11 px-3 sm:px-4 rounded-[11px] text-[13.5px] font-medium transition-colors"
            style={{
              color: "var(--bg)",
              opacity: on ? 1 : 0.62,
              background: on ? "color-mix(in srgb, var(--bg) 18%, transparent)" : "transparent",
              boxShadow: on ? "inset 0 -2px 0 var(--muted6)" : "none",
            }}
          >
            <Icon className="w-[16px] h-[16px]" />
            {label}
          </button>
        );
      })}
    </div>
  );
}
