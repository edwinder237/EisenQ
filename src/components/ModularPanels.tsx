"use client";

import { Children, isValidElement, useCallback, useEffect, useState, type ReactElement, type ReactNode, type Ref } from "react";
import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  pointerWithin,
  useSensor,
  useSensors,
  type CollisionDetection,
  type DragEndEvent,
  type Modifier,
} from "@dnd-kit/core";
import { SortableContext, arrayMove, horizontalListSortingStrategy, sortableKeyboardCoordinates, useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { CalendarClock, GripVertical, LayoutGrid, Sun, X } from "lucide-react";
import { cn } from "~/lib/utils";

// The modular layout, served at /v2 only. The dashboard page renders the same
// sections either way; these components wrap them in panels when `modular` is
// true and render nothing but their children when it is false, so /dashboard
// keeps its markup exactly.

export type PanelId = "planner" | "matrix" | "today";

// Left to right, in the row and in the dock, until the person drags them around.
const PANELS: { id: PanelId; label: string; icon: typeof X }[] = [
  { id: "today", label: "Today", icon: Sun },
  { id: "matrix", label: "Matrix", icon: LayoutGrid },
  { id: "planner", label: "Planner", icon: CalendarClock },
];

const ALL_OPEN: Record<PanelId, boolean> = { planner: true, matrix: true, today: true };
const DEFAULT_ORDER: PanelId[] = PANELS.map((p) => p.id);
const STORAGE_KEY = "eisenq-v2-panels";
const ORDER_KEY = "eisenq-v2-panel-order";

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

/** The remembered order: each known panel once, any it doesn't name at the end. */
function readOrder(): PanelId[] {
  try {
    const parsed: unknown = JSON.parse(window.localStorage.getItem(ORDER_KEY) ?? "[]");
    const named = Array.isArray(parsed) ? DEFAULT_ORDER.filter((id) => parsed.includes(id)).sort((a, b) => parsed.indexOf(a) - parsed.indexOf(b)) : [];
    return [...named, ...DEFAULT_ORDER.filter((id) => !named.includes(id))];
  } catch {
    return DEFAULT_ORDER;
  }
}

function store(key: string, value: unknown) {
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Private mode or a full disk: the choice lasts for this visit only.
  }
}

/** True while the window is at least `px` wide. False until mounted. */
export function useMinWidth(px: number) {
  const [wide, setWide] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia(`(min-width: ${px}px)`);
    const update = () => setWide(mq.matches);
    update();
    mq.addEventListener("change", update);
    return () => mq.removeEventListener("change", update);
  }, [px]);
  return wide;
}

/** Which panels are showing, and in what order. Remembered on this device; at least one stays open. */
export function usePanels() {
  const [open, setOpen] = useState(ALL_OPEN);
  const [order, setOrder] = useState(DEFAULT_ORDER);

  // Read after mount: the server render has no localStorage to agree with.
  useEffect(() => {
    const stored = readStored();
    if (stored) setOpen(stored);
    setOrder(readOrder());
  }, []);

  const toggle = useCallback((id: PanelId) => {
    setOpen((prev) => {
      const next = { ...prev, [id]: !prev[id] };
      if (!PANELS.some((p) => next[p.id])) return prev;
      store(STORAGE_KEY, next);
      return next;
    });
  }, []);

  /** Put `id` where `target` is; the panels between them shift along. */
  const move = useCallback((id: PanelId, target: PanelId) => {
    setOrder((prev) => {
      const next = arrayMove(prev, prev.indexOf(id), prev.indexOf(target));
      store(ORDER_KEY, next);
      return next;
    });
  }, []);

  return { open, order, toggle, move };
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

// The panel under the pointer. By centers alone, a narrow panel would have to
// cross half of the wide matrix before the two change places. The keyboard has
// no pointer, so it goes by centers.
const underPointer: CollisionDetection = (args) => {
  const hits = pointerWithin(args);
  return hits.length > 0 ? hits : closestCenter(args);
};
const alongTheRow: Modifier = ({ transform }) => ({ ...transform, y: 0 });

/**
 * The row the panels sit in, in the person's order. On large screens it fills
 * the window, each panel scrolls by itself, and a panel is dragged by its title.
 */
export function PanelRow({ modular, order, onMove, children }: {
  modular: boolean;
  order: PanelId[];
  onMove: (id: PanelId, target: PanelId) => void;
  children: ReactNode;
}) {
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  if (!modular) return <>{children}</>;

  // toArray keeps each panel's key, so changing places moves it without remounting it.
  const panels = Children.toArray(children)
    .filter((c): c is ReactElement<{ id: PanelId; open: boolean }> => isValidElement(c))
    .sort((a, b) => order.indexOf(a.props.id) - order.indexOf(b.props.id));

  const onDragEnd = ({ active, over }: DragEndEvent) => {
    if (over && over.id !== active.id) onMove(active.id as PanelId, over.id as PanelId);
  };

  return (
    <DndContext id="panels" sensors={sensors} collisionDetection={underPointer} modifiers={[alongTheRow]} onDragEnd={onDragEnd}>
      <SortableContext items={panels.filter((p) => p.props.open).map((p) => p.props.id)} strategy={horizontalListSortingStrategy}>
        <div className="flex flex-col lg:flex-row gap-[14px] px-4 md:px-6 lg:pb-5 lg:flex-1 lg:min-h-0">
          {panels}
        </div>
      </SortableContext>
    </DndContext>
  );
}

interface PanelProps {
  id: PanelId;
  modular: boolean;
  open: boolean;
  title: string;
  onHide: () => void;
  /** Controls for the panel's header. They drop under the title when the panel is narrow. */
  actions?: ReactNode;
  /**
   * A drawer inside the panel: it opens beside the panel's content, under the
   * same header, and the content narrows to make room. `slotRef` receives the
   * element to render into, which is there whether or not the drawer is open.
   */
  drawer?: { open: boolean; slotRef: Ref<HTMLDivElement> };
  className?: string;
  bodyClassName?: string;
  children: ReactNode;
}

export function Panel(props: PanelProps) {
  if (!props.modular) return <>{props.children}</>;
  if (!props.open) return null;
  return <OpenPanel {...props} />;
}

function OpenPanel({ id, title, onHide, actions, drawer, className, bodyClassName, children }: PanelProps) {
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({ id });
  const drawerOpen = drawer?.open ?? false;
  return (
    <section
      ref={setNodeRef}
      aria-label={title}
      className={cn("rounded-2xl flex flex-col min-w-0 lg:min-h-0", className)}
      style={{
        // Solid while it is carried over the others.
        background: isDragging ? "color-mix(in srgb, var(--ink) 8%, var(--bg))" : "color-mix(in srgb, var(--ink) 5%, transparent)",
        border: "1px solid var(--line)",
        boxShadow: isDragging ? "0 24px 60px -20px rgba(0,0,0,0.55)" : undefined,
        // scrollbar-color is inherited: every scroller inside the panel (the planner's
        // grid too) gets a thumb in the theme's colors and no track, light or dark.
        scrollbarColor: "var(--muted6) transparent",
        transform: CSS.Translate.toString(transform),
        transition,
        position: isDragging ? "relative" : undefined,
        zIndex: isDragging ? 30 : undefined,
      }}
    >
      <div className="@container shrink-0">
        <div className={cn("flex flex-wrap items-center gap-x-2 pl-[18px] lg:pl-1.5 py-1", drawerOpen ? "pr-3.5" : "pr-1")}>
          <div {...listeners} className={cn("flex-1 flex items-center min-h-11 select-none", isDragging ? "lg:cursor-grabbing" : "lg:cursor-grab")}>
            <button
              ref={setActivatorNodeRef}
              {...attributes}
              aria-label={`Move ${title}`}
              title="Drag to move this panel"
              className="hidden lg:flex w-6 h-9 items-center justify-center rounded-[8px] opacity-50 hover:opacity-100 focus-visible:opacity-100 transition-opacity cursor-[inherit]"
              style={{ color: "var(--ink3)" }}
            >
              <GripVertical className="w-4 h-4" />
            </button>
            <h2 style={{ fontFamily: "var(--font-serif)", color: "var(--ink)" }} className="text-[20px] font-normal leading-tight whitespace-nowrap">
              {title}
            </h2>
          </div>
          {actions && (
            <div className="order-last w-full pb-2 pr-3 lg:pl-3 @2xl:order-none @2xl:w-auto @2xl:pb-0 @2xl:pr-0 @2xl:pl-0">{actions}</div>
          )}
          {/* The open drawer has a close button in this corner: two would be one too many. */}
          {!drawerOpen && (
            <button
              onClick={onHide}
              aria-label={`Hide ${title}`}
              title={`Hide ${title}`}
              className="w-11 h-11 flex items-center justify-center rounded-[10px] opacity-70 hover:opacity-100 transition-opacity"
              style={{ color: "var(--ink3)" }}
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>
      </div>
      <div className="flex min-w-0 lg:flex-1 lg:min-h-0">
        {/* @container: what is inside lays itself out by this column's width, not the window's. */}
        <div className={cn(
          "@container min-w-0 px-[14px] pb-4 lg:min-h-0 lg:overflow-y-auto [scrollbar-width:thin]",
          drawerOpen ? "w-[clamp(320px,40%,480px)] shrink-0" : "flex-1",
          bodyClassName,
        )}>
          {children}
        </div>
        {drawer && (
          <div
            ref={drawer.slotRef}
            className={drawerOpen ? "flex flex-1 min-w-0 min-h-0 overflow-hidden rounded-br-[15px] rounded-tl-2xl" : "hidden"}
            style={drawerOpen ? { background: "var(--surface)", borderTop: "1px solid var(--surface-bd)", borderLeft: "1px solid var(--surface-bd)" } : undefined}
          />
        )}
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
export function PanelDock({ open, order, onToggle }: { open: Record<PanelId, boolean>; order: PanelId[]; onToggle: (id: PanelId) => void }) {
  const buttons = [...PANELS].sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
  return (
    <div
      role="toolbar"
      aria-label="Panels"
      className="fixed bottom-4 left-1/2 -translate-x-1/2 z-40 flex items-center gap-1 p-[5px] rounded-[15px]"
      style={{ background: "var(--ink)", boxShadow: "0 14px 30px -14px rgba(0,0,0,0.6)" }}
    >
      {buttons.map(({ id, label, icon: Icon }) => {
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
