"use client";

import { useCallback, useEffect, useState, type ReactNode } from "react";
import { CalendarDays, LayoutGrid, X } from "lucide-react";
import { cn } from "~/lib/utils";

// The modular layout, served at /v2 only. The dashboard page renders the same
// sections either way; these components wrap them in panels when `modular` is
// true and render nothing but their children when it is false, so /dashboard
// keeps its markup exactly.

export type PanelId = "today" | "matrix";

const PANELS: { id: PanelId; label: string; icon: typeof X }[] = [
  { id: "today", label: "Today", icon: CalendarDays },
  { id: "matrix", label: "Matrix", icon: LayoutGrid },
];

const ALL_OPEN: Record<PanelId, boolean> = { today: true, matrix: true };
const STORAGE_KEY = "eisenq-v2-panels";

function readStored(): Record<PanelId, boolean> | null {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<Record<PanelId, unknown>>;
    const open = { today: parsed.today !== false, matrix: parsed.matrix !== false };
    // A stored state with everything hidden would leave an empty page.
    return open.today || open.matrix ? open : null;
  } catch {
    return null;
  }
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
      if (!next.today && !next.matrix) return prev;
      try {
        window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
      } catch {
        // Private mode or a full disk: the choice lasts for this visit only.
      }
      return next;
    });
  }, []);

  return { open, toggle };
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

export function Panel({ modular, open, title, onHide, className, children }: {
  modular: boolean;
  open: boolean;
  title: string;
  onHide: () => void;
  className?: string;
  children: ReactNode;
}) {
  if (!modular) return <>{children}</>;
  if (!open) return null;
  return (
    <section
      aria-label={title}
      className={cn("rounded-2xl flex flex-col min-w-0 lg:min-h-0", className)}
      style={{ background: "color-mix(in srgb, var(--ink) 5%, transparent)", border: "1px solid var(--line)" }}
    >
      <div className="flex items-center gap-2 pl-[18px] pr-1 py-1 shrink-0">
        <h2 style={{ fontFamily: "var(--font-serif)", color: "var(--ink)" }} className="flex-1 text-[20px] font-normal leading-tight">
          {title}
        </h2>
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
      {/* @container: what is inside lays itself out by the panel's width, not the window's. */}
      <div className="@container px-[14px] pb-4 lg:flex-1 lg:min-h-0 lg:overflow-y-auto">
        {children}
      </div>
    </section>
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
            className="flex items-center gap-2 h-11 px-4 rounded-[11px] text-[13.5px] font-medium transition-colors"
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
