"use client";

import { useState, useEffect, useRef, useCallback, useMemo, Fragment, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { isBlankStep, requiredStepsLeft, stepProgress } from "~/lib/checklist-steps";
import { LinkifiedText } from "~/components/LinkifiedText";
import { AssistantPanel, type AssistantSuggestion } from "~/components/AssistantPanel";
import { describeSource } from "~/lib/task-source";
import { NOT_CONFIGURED, icalFeedStatus, keyChange, secretLabel, statusAfter, type SecretStatus } from "~/lib/secret-status";
import { AiConnectorsPanel, DEFAULT_MCP_CONFIG, browserTimeZone, mcpConfigEqual, mcpConfigFrom, type McpConfigDraft } from "~/components/AiConnectorsPanel";
import { DelegateQuadrant } from "~/components/DelegateQuadrant";
import { useConfirm } from "~/components/ConfirmDialog";
import { FieldLabel, Segmented, SeasonPicker, Switch, TimeWindow, ToggleCard, hoursInvalid } from "~/components/SettingsControls";
import { SocleBell } from "~/vendor/socle-bell";
import { BELL_APPEARANCE, BELL_LABELS, BELL_MARK_DONE_TYPES } from "~/components/notifications-bell-theme";
import { bellFooterText } from "~/lib/notifications/footer";
import { NotificationsSettings, notificationPrefsEqual } from "~/components/NotificationsSettings";
import { SocleAvailabilityPanel, availabilityReturnFrom, type AvailabilityReturn } from "~/components/SocleAvailabilityPanel";
import { ReminderPicker } from "~/components/ReminderPicker";
import { createMockNotificationsApi, getNotificationsMode, liveNotificationsApi, type NotificationsMode } from "~/lib/notifications/client";
import type { DeriveInput } from "~/lib/notifications/derive";
import { REMINDER_LEAD_LABELS, type NotificationPreferences, type NotificationTarget } from "~/lib/notifications/types";
import { PlanningGrid } from "~/components/PlanningGrid";
import { useSocleBusy } from "~/hooks/useSocleBusy";
import { busyEvents, busyNote, cantTellAt, socleEventsOn } from "~/lib/planner-busy";
import type { AssistantRunView } from "~/lib/delegate-prototype";
import { hasWeekdays, hoursLabel, maintenanceState, pastDueTime, seasonLabel, untilLabel, weekdaysLabel, type MaintenanceSeason, type MaintenanceState } from "~/lib/maintenance-schedule";
import { isOnWeek, isScheduledOn, nextScheduledDay } from "~/lib/routine";
import { carriesOver, everyWeeksLabel, intervalLabel, missedDates, missedLabel, relativeDayLabel, weeklyLabel } from "~/lib/routine";

// The Delegate quadrant with hand-offs: Assistant hand-offs are real (Claude
// routine); household hand-offs are a prototype kept in localStorage.
// Set to false to bring back the classic quadrant card.
const DELEGATE_PROTOTYPE = true;
import {
  CircleDashed,
  CircleDot,
  ListChecks,
  Search,
  Sun,
  Moon,
  Settings,
  Plus,
  Trash2,
  Calendar,
  CheckCircle2,
  AlertCircle,
  X,
  CalendarDays,
  CalendarRange,
  Columns2,
  CalendarPlus,
  CalendarClock,
  Clock,
  ChevronLeft,
  ChevronRight,
  ChevronDown,
  ChevronUp,
  ChevronsUp,
  GripVertical,
  ArrowRight,
  Share2,
  Download,
  Repeat,
  Edit3,
  Cloud,
  MapPin,
  Loader2,
  Copy,
  Star,
  ArrowLeftRight,
  Unlink,
  Link2,
  Info,
  Archive,
  Sparkles,
  Puzzle,
} from "lucide-react";
import {
  startOfWeek,
  endOfWeek,
  startOfMonth,
  endOfMonth,
  eachDayOfInterval,
  isSameDay,
  isSameMonth,
  addMonths,
  subMonths,
  addWeeks,
  subWeeks,
  addYears,
  subYears,
  addDays,
  subDays,
  isToday,
  startOfDay,
  endOfDay
} from "date-fns";
import { format } from "date-fns";
import { cn } from "~/lib/utils";
import { addToCalendar } from "~/lib/calendar-export";
import toast, { Toaster } from "react-hot-toast";
import { UserButton, useUser } from "@clerk/nextjs";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Panel, PanelDock, PanelRow, QuadrantFilter, useHiddenSet, useMinWidth, usePanels, type PanelId } from "~/components/ModularPanels";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import * as Dialog from "@radix-ui/react-dialog";
import {
  DndContext,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
  type Modifier,
} from "@dnd-kit/core";
import {
  SortableContext,
  arrayMove,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { useAudioFeedback } from "~/hooks/useAudioFeedback";

type TaskQuadrant = "urgent-important" | "important-not-urgent" | "urgent-not-important" | "not-urgent-not-important";
type TaskPriority = "high" | "medium" | "low";
type TaskStatus = "pending" | "in-progress" | "completed";
type CalendarView = "day" | "grid" | "week" | "month";

interface Task {
  _id: string;
  title: string;
  description?: string;
  quadrant: TaskQuadrant;
  priority: TaskPriority;
  status: TaskStatus;
  dueDate?: string;
  duration?: number;
  createdAt: string;
  updatedAt: string;
  parentTaskId?: string;
  linkedParentId?: string;
  goalId?: string;
  sortOrder?: number;
  quadrantSince?: string; // when it entered its current quadrant; older tasks lack it
  archivedAt?: string;
  completedAt?: string;
  subtaskCount?: number;
  subtaskCompletedCount?: number;
  checklists?: TaskChecklist[];
  // Set by the capture extension, or by an AI connector ("agent", title = app name)
  source?: { kind: "gmail" | "page" | "selection" | "agent"; title?: string; url?: string };
  // Set while the task is handed to the Assistant (a Claude routine); see DelegateQuadrant
  assistantRun?: AssistantRunView | null;
  // Set when a routine item was put on the schedule; see routine-links
  routineRef?: RoutineRef;
}

interface RoutineRef {
  kind: "checklist" | "maintenance";
  itemId: string;
  date: string;
}

// A reusable checklist copied onto a task. Distinct from ChecklistItem below,
// which is the daily/weekly routine habit — same word, unrelated feature.
interface TaskChecklistStep {
  id: string;
  text: string;
  order: number;
  done: boolean;
  doneAt?: string;
  optional?: boolean; // never blocks completion
  note?: string;      // read-only reference from Myndlist
}

interface TaskChecklist {
  id: string;
  sourceId: string | null;
  name: string;
  blockCompletion: boolean;
  order: number;
  steps: TaskChecklistStep[];
}

// A row in the Myndlist library (the reusable original, not an attached copy).
interface MyndlistTemplateStep {
  id: string;
  text: string;
  optional?: boolean;
  note?: string;
}

interface MyndlistTemplate {
  id: string;
  name: string;
  steps: MyndlistTemplateStep[];
  stepCount: number;
  usageCount: number;
  blockCompletion: boolean;
}

/** "12 steps · 2 optional" for a library row. */
function templateStepSummary(template: MyndlistTemplate): string {
  const optional = template.steps.filter((s) => s.optional).length;
  const steps = `${template.stepCount} step${template.stepCount === 1 ? "" : "s"}`;
  return optional ? `${steps} · ${optional} optional` : steps;
}

type GoalPeriodType = "week" | "month" | "year" | "custom";
type GoalStatus = "active" | "achieved" | "dropped";

interface Goal {
  _id: string;
  title: string;
  icon?: string;
  note?: string;
  periodType: GoalPeriodType;
  periodKey: string;
  startDate?: string;
  endDate?: string;
  status: GoalStatus;
  pinned?: boolean;
  parentGoalId?: string;
  createdAt: string;
  updatedAt: string;
}


type ChecklistFrequency = "daily" | "weekly";

interface ChecklistItem {
  _id: string;
  title: string;
  description?: string;
  frequency: ChecklistFrequency;
  daysOfWeek?: number[];
  everyWeeks?: number;    // weekly only: every N weeks; unset = every week
  weeksFrom?: string;     // with everyWeeks: a day in a week it comes up
  completedDates: string[];
  carryOver?: boolean;
  caughtUpThrough?: string;
  checklists?: RoutineChecklistRef[];
  // Optional hours and season; see ~/lib/maintenance-schedule.ts
  startTime?: string;
  dueTime?: string;
  season?: MaintenanceSeason;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
}

interface MaintenanceItem {
  _id: string;
  title: string;
  description?: string;
  intervalDays: number;
  lastCompletedDate?: string;
  nextDueDate: string;
  checklists?: RoutineChecklistRef[];
  // Optional schedule detail; see ~/lib/maintenance-schedule.ts
  daysOfWeek?: number[];
  startTime?: string;
  dueTime?: string;
  season?: MaintenanceSeason;
}

// A Myndlist checklist attached to a routine item; a fresh copy goes onto each run.
interface RoutineChecklistRef {
  sourceId: string;
  name: string;
}

interface PaymentLineItem {
  label: string;
  amount: number;
}

interface PaymentAccount {
  id: string;
  shortName: string;
  total: number;
  items: PaymentLineItem[];
}

interface PaymentsDueData {
  configured: boolean;
  date?: string;
  totalIncome?: number;
  finalBalance?: number;
  accounts?: PaymentAccount[];
  budgets?: PaymentLineItem[];
}

const INTERVAL_PRESETS = [
  { label: "Monthly", days: 30 },
  { label: "3 months", days: 90 },
  { label: "6 months", days: 180 },
  { label: "Yearly", days: 365 },
] as const;

const DAY_LABELS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;
const DAY_FULL = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"] as const;

// The maintenance editor's fields. Empty strings / [] / null mean "not set".
interface MaintenanceForm {
  title: string;
  description: string;
  intervalDays: number;
  nextDueDate: string;
  checklists: RoutineChecklistRef[];
  daysOfWeek: number[];   // [] = every intervalDays
  startTime: string;      // "" = no window start
  dueTime: string;        // "" = any time that day
  season: MaintenanceSeason | null;
}
const EMPTY_MAINTENANCE_FORM: MaintenanceForm = {
  title: "", description: "", intervalDays: 90, nextDueDate: "", checklists: [],
  daysOfWeek: [], startTime: "", dueTime: "", season: null,
};
function maintenanceFormFrom(m: MaintenanceItem): MaintenanceForm {
  return {
    title: m.title, description: m.description ?? "", intervalDays: m.intervalDays, nextDueDate: m.nextDueDate,
    checklists: m.checklists ?? [], daysOfWeek: m.daysOfWeek ?? [], startTime: m.startTime ?? "",
    dueTime: m.dueTime ?? "", season: m.season ?? null,
  };
}
/** The schedule fields as the API takes them; null clears on update. */
function maintenanceScheduleBody(f: MaintenanceForm) {
  return {
    daysOfWeek: f.daysOfWeek.length ? f.daysOfWeek : null,
    startTime: f.startTime || null,
    dueTime: f.dueTime || null,
    season: f.season,
  };
}
/** "↻ Mon & Wed · by 12:30 PM · Apr 1 → Dec 1" style summary pieces. */
function maintenanceScheduleParts(m: Pick<MaintenanceItem, "intervalDays" | "daysOfWeek" | "startTime" | "dueTime" | "season">): string[] {
  return [
    hasWeekdays(m) ? weekdaysLabel(m.daysOfWeek!) : intervalLabel(m.intervalDays),
    hoursLabel(m),
    m.season ? seasonLabel(m.season) : "",
  ].filter(Boolean);
}

const WEATHER_CODE_MAP: Record<number, { label: string; icon: string }> = {
  0: { label: "Clear sky", icon: "sun" },
  1: { label: "Mostly clear", icon: "sun" },
  2: { label: "Partly cloudy", icon: "cloud" },
  3: { label: "Overcast", icon: "cloud" },
  45: { label: "Foggy", icon: "fog" },
  48: { label: "Rime fog", icon: "fog" },
  51: { label: "Light drizzle", icon: "drizzle" },
  53: { label: "Drizzle", icon: "drizzle" },
  55: { label: "Dense drizzle", icon: "drizzle" },
  61: { label: "Light rain", icon: "rain" },
  63: { label: "Rain", icon: "rain" },
  65: { label: "Heavy rain", icon: "rain" },
  71: { label: "Light snow", icon: "snow" },
  73: { label: "Snow", icon: "snow" },
  75: { label: "Heavy snow", icon: "snow" },
  77: { label: "Snow grains", icon: "snow" },
  80: { label: "Light showers", icon: "rain" },
  81: { label: "Showers", icon: "rain" },
  82: { label: "Heavy showers", icon: "rain" },
  85: { label: "Snow showers", icon: "snow" },
  86: { label: "Heavy snow showers", icon: "snow" },
  95: { label: "Thunderstorm", icon: "lightning" },
  96: { label: "Thunderstorm + hail", icon: "lightning" },
  99: { label: "Thunderstorm + heavy hail", icon: "lightning" },
};

function safeGetItem(key: string): string | null {
  try { return localStorage.getItem(key); } catch { return null; }
}
function safeSetItem(key: string, value: string): void {
  try { localStorage.setItem(key, value); } catch { /* ignore */ }
}
function safeRemoveItem(key: string): void {
  try { localStorage.removeItem(key); } catch { /* ignore */ }
}

// Curated markers for goals. Emoji stay distinguishable at the small size used
// beside tasks in the matrix, where a monochrome icon set would not.
const GOAL_ICONS = [
  "🏃", "💪", "🧘", "🥗", "😴", "🩺",
  "💍", "❤️", "🏡", "👨‍👩‍👧", "✈️", "🌱",
  "💼", "📈", "🎯", "🧑‍💻", "📚", "✍️",
  "💰", "🏦", "📊", "🧠", "🎨", "⭐",
];

// A goal's marker. Falls back to a leading emoji already typed into the title,
// so goals written before icons existed still render one.
const LEADING_EMOJI = /^\s*(\p{Extended_Pictographic}(?:\uFE0F)?(?:\u200D\p{Extended_Pictographic}(?:\uFE0F)?)*)/u;
function goalIconOf(goal: { icon?: string; title: string } | undefined): string | undefined {
  if (!goal) return undefined;
  if (goal.icon?.trim()) return goal.icon;
  return LEADING_EMOJI.exec(goal.title)?.[1];
}

// Task editor: attribute "chips". A chip reads as filled when the attribute is
// set and as a dashed "+ Add" affordance when it isn't.
const CHIP_BASE = "inline-flex items-center gap-[7px] text-[13px] rounded-full px-[13px] py-[6px] outline-none transition-colors hover:brightness-[0.97]";
const CHIP_SET = { background: "var(--chip)", border: "1px solid var(--field-bd)", color: "var(--ink2)" };
const CHIP_UNSET = { border: "1px dashed var(--check-bd)", color: "var(--muted5)", background: "transparent" };
const MENU_CLS = "min-w-[196px] max-w-[300px] rounded-[12px] p-1.5 shadow-lg z-[200] bg-[var(--drawer)] border border-[var(--drawer-bd)]";
const MENU_ITEM = "flex items-center gap-2 px-3 py-2 rounded-md text-[13px] cursor-pointer outline-none hover:bg-[var(--hover)] text-[var(--ink2)]";

const QUADRANT_SHORT: Record<TaskQuadrant, string> = {
  "urgent-important": "Urgent & important",
  "important-not-urgent": "Important, not urgent",
  "urgent-not-important": "Urgent, not important",
  "not-urgent-not-important": "Not urgent or important",
};
const PRIORITY_META: Record<TaskPriority, { label: string; color: string }> = {
  high: { label: "High", color: "var(--q-do-first)" },
  medium: { label: "Medium", color: "var(--q-schedule)" },
  low: { label: "Low", color: "var(--q-eliminate)" },
};
const DURATION_OPTIONS = [15, 30, 45, 60, 90, 120, 180, 240, 480];

// Routine rows: the title and its chips share one wrapping line, so a long
// title pushes the chips underneath instead of past the card's edge.
const ROW_BODY = "flex flex-wrap items-center gap-x-[8px] gap-y-[5px] min-w-0 flex-1";
const ROW_TITLE = "text-[13.5px] leading-[20px] min-w-0 break-words";

// Two tabs: General (how the app behaves) and Integrations (everything it
// connects to, in one list with a status each, so they're easy to manage).
const SETTINGS_SECTIONS = [
  { id: "general", label: "General" },
  // Hidden only if notifications are switched off; see ~/lib/notifications.
  { id: "notifications", label: "Notifications" },
  { id: "integrations", label: "Integrations" },
] as const;
type SettingsSection = (typeof SETTINGS_SECTIONS)[number]["id"];
type IntegrationView = "ai" | "assistant" | "gemini" | "calendar" | "cashfold" | "myndlist" | "socle";
// Where each integration's "Help" link lands on /help/integrations.
// Availability ("socle") has none: it's a beta, offered to one account.
const INTEGRATION_HELP_ANCHOR: Record<Exclude<IntegrationView, "socle">, string> = {
  ai: "ai-connectors",
  assistant: "assistant",
  gemini: "gemini",
  calendar: "calendar",
  cashfold: "cashfold",
  myndlist: "myndlist",
};
// Category tabs above the Integrations list.
const INTEGRATION_CATEGORIES = [
  { id: "all", label: "All" },
  { id: "ai", label: "AI & agents" },
  { id: "calendar", label: "Calendar" },
  { id: "finance", label: "Finance" },
  { id: "tools", label: "Tools" },
] as const;
type IntegrationCategory = (typeof INTEGRATION_CATEGORIES)[number]["id"];
const INTEGRATION_TITLES: Record<IntegrationView, string> = {
  ai: "AI connectors",
  assistant: "Claude assistant",
  gemini: "Google Gemini",
  calendar: "Calendar feeds",
  cashfold: "CashFold",
  myndlist: "Myndlist",
  socle: "Availability",
};

// "yyyy-MM-dd" → local Date (avoids the UTC shift of new Date("2026-07-28"))
function parseYmd(s: string): Date {
  const [y, m, d] = s.split("-").map(Number);
  return new Date(y ?? 1970, (m ?? 1) - 1, d ?? 1);
}

// Today in the browser's own timezone. Never toISOString() for this: that
// converts to UTC and hands back yesterday for anyone west of Greenwich.
function todayYmd(): string {
  return format(new Date(), "yyyy-MM-dd");
}

// Steps a "yyyy-MM-dd" by whole days without leaving local calendar time.
// Anchored at noon so a DST jump can never push the result into the adjacent
// day; setDate handles month and year rollover on its own.
function shiftYmd(s: string, days: number): string {
  const d = parseYmd(s);
  d.setHours(12, 0, 0, 0);
  d.setDate(d.getDate() + days);
  return format(d, "yyyy-MM-dd");
}

// Per-quadrant "next action" choice: a task id pins that task as the headline,
// NEXT_ACTION_CLEARED leaves the slot deliberately empty. Absent = auto-pick.
const NEXT_ACTION_CLEARED = "__none__";
const NEXT_ACTION_KEY = "eisenq-next-action";

// Matrix rows only travel up and down their own list.
const lockToVerticalAxis: Modifier = ({ transform }) => ({ ...transform, x: 0 });

type SortableRowHandle = Pick<ReturnType<typeof useSortable>, "listeners" | "setActivatorNodeRef" | "isDragging">;

// One "Up next" row. The grip inside is the drag handle; rows that follow their
// due date (or are done) render the same but stay put.
function SortableTaskRow({ id, disabled, selected, children }: {
  id: string;
  disabled: boolean;
  /** Modular layout: this row's task is the one open in the middle pane. */
  selected?: boolean;
  children: (handle: SortableRowHandle) => ReactNode;
}) {
  const { listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } =
    useSortable({ id, disabled });
  return (
    <div ref={setNodeRef} className="group flex items-center gap-[11px] rounded-[8px]"
      style={{
        transform: CSS.Translate.toString(transform),
        transition,
        position: "relative",
        zIndex: isDragging ? 10 : undefined,
        background: isDragging ? "var(--surface)" : selected ? "var(--chip)" : undefined,
        boxShadow: isDragging ? "0 0 0 6px var(--surface), 0 10px 24px -10px rgba(0,0,0,0.45)" : selected ? "0 0 0 6px var(--chip)" : undefined,
      }}>
      {children({ listeners, setActivatorNodeRef, isDragging })}
    </div>
  );
}

export default function HomePage() {
  const confirm = useConfirm();
  // /v2 serves this same page in the modular layout: the sections below as
  // panels (src/components/ModularPanels.tsx). Every class that differs is
  // chosen by `modular`, so /dashboard renders what it always has.
  const modular = usePathname() === "/v2";
  const panels = usePanels();
  // Modular layout: quadrants its matrix filter hides, and whether the Planner
  // panel (Task Planning's day grid, on the page) is showing.
  const quadrantFilter = useHiddenSet("eisenq-v2-quadrants", 4);
  const plannerPanelOn = modular && panels.open.planner;
  // Modular layout: the "Wear" advice shows two lines until it is clicked.
  const [wearOpen, setWearOpen] = useState(false);
  // Modular layout, large screens: the task editor opens as a drawer inside the
  // matrix panel instead of over the page. `taskSlot` is that drawer.
  const isLarge = useMinWidth(1024);
  const fitsPlannerToo = useMinWidth(1280);
  const fitsTodayToo = useMinWidth(1440);
  const [taskSlot, setTaskSlot] = useState<HTMLDivElement | null>(null);
  const taskDocked = modular && isLarge && taskSlot !== null;
  const dockTask = (node: ReactNode) => (taskDocked && taskSlot ? createPortal(node, taskSlot) : node);
  // Modular layout: every scrollbar on the page (drawers and dialogs too) takes
  // the theme's colors, so none shows a white track in dark mode.
  useEffect(() => {
    if (!modular) return;
    const root = document.documentElement;
    const before = root.style.scrollbarColor;
    root.style.scrollbarColor = "var(--muted6) transparent";
    return () => { root.style.scrollbarColor = before; };
  }, [modular]);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [nextActionChoice, setNextActionChoice] = useState<Partial<Record<TaskQuadrant, string>>>({});
  // The "Up next" row whose grip menu is open. Controlled so the grip opens it
  // on click and stays free to start a drag on press.
  const [rowMenuTaskId, setRowMenuTaskId] = useState<string | null>(null);
  // "Nest under task" picker (searchable + quadrant-filterable)
  const [nestPickerOpen, setNestPickerOpen] = useState(false);
  const [nestSearch, setNestSearch] = useState("");
  const [nestQuadrantFilter, setNestQuadrantFilter] = useState<TaskQuadrant | "all">("all");
  const [editingTask, setEditingTask] = useState<Task | null>(null);
  const [darkMode, setDarkMode] = useState<boolean | null>(null);
  // Use dark mode as default during SSR/initial render to prevent flash
  const isDarkMode = darkMode ?? true;
  const { user } = useUser();
  const { playCompletionSound, playUncompleteSound } = useAudioFeedback();
  const [isInfoModalOpen, setIsInfoModalOpen] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [taskOperationLoading, setTaskOperationLoading] = useState<Record<string, boolean>>({});
  const [quadrantLoading, setQuadrantLoading] = useState<Record<TaskQuadrant, boolean>>({
    "urgent-important": false,
    "important-not-urgent": false,
    "urgent-not-important": false,
    "not-urgent-not-important": false,
  });
  const [formData, setFormData] = useState<{
    title: string;
    description: string;
    quadrant: TaskQuadrant;
    priority: TaskPriority;
    dueDate: string;
    dueTime: string;
    duration: number | "";
    goalId: string;
    linkedParentId: string;
  }>({
    title: "",
    description: "",
    quadrant: "urgent-important",
    priority: "medium",
    dueDate: "",
    dueTime: "12:00",
    duration: "",
    goalId: "",
    linkedParentId: ""
  });
  const [quickTaskInputs, setQuickTaskInputs] = useState<Record<TaskQuadrant, string>>({
    "urgent-important": "",
    "important-not-urgent": "",
    "urgent-not-important": "",
    "not-urgent-not-important": ""
  });

  // Calendar state
  const [calendarView, setCalendarView] = useState<CalendarView>("day");
  // Grid view shows one or two days side by side; remembered per browser
  const [gridDays, setGridDays] = useState<1 | 2>(1);
  useEffect(() => {
    try { if (localStorage.getItem("eisenq.gridDays") === "2") setGridDays(2); } catch { /* storage unavailable */ }
  }, []);
  const changeGridDays = (n: 1 | 2) => {
    setGridDays(n);
    try { localStorage.setItem("eisenq.gridDays", String(n)); } catch { /* storage unavailable */ }
  };
  const [selectedDate, setSelectedDate] = useState(new Date());
  const [isCalendarDrawerOpen, setIsCalendarDrawerOpen] = useState(false);
  const [isAssistantOpen, setIsAssistantOpen] = useState(false);
  const [isCalendarTaskModalOpen, setIsCalendarTaskModalOpen] = useState(false);
  const [editingCalendarTask, setEditingCalendarTask] = useState<Task | null>(null);
  const [calendarTaskForm, setCalendarTaskForm] = useState({
    title: "",
    description: "",
    time: "09:00",
    duration: 30,
    quadrant: "urgent-important" as TaskQuadrant,
    priority: "medium" as TaskPriority,
    date: new Date(),
    goalId: "",
  });

  // Stats drawer state

  // Settings state
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  // Saved keys and calendar feeds stay on the server: the browser only knows
  // whether each is set, and its last four characters (~/lib/secret-status).
  // A key's draft is what was typed ("" untouched), or null once removed.
  const [geminiKey, setGeminiKey] = useState<SecretStatus>(NOT_CONFIGURED);
  // Claude key for the AI assistant (experimental).
  const [anthropicKey, setAnthropicKey] = useState<SecretStatus>(NOT_CONFIGURED);
  const [draftAnthropicKey, setDraftAnthropicKey] = useState<string | null>("");
  const [autoArchiveCompleted, setAutoArchiveCompleted] = useState(false);
  const [draftAutoArchive, setDraftAutoArchive] = useState(false);
  // AI connectors (MCP): applied config from the server, and the Settings draft.
  const [mcpConfig, setMcpConfig] = useState<McpConfigDraft>(DEFAULT_MCP_CONFIG);
  const [draftMcp, setDraftMcp] = useState<McpConfigDraft>(DEFAULT_MCP_CONFIG);
  const [settingsSection, setSettingsSection] = useState<SettingsSection>("general");
  // Which integration's page is open in Settings → Integrations; null shows the list.
  const [integrationView, setIntegrationView] = useState<IntegrationView | null>(null);
  const [integrationCategory, setIntegrationCategory] = useState<IntegrationCategory>("all");
  // Availability's beta (Socle): whether this account is offered it and has
  // connected Socle, and how the person came back from Google's sign-in.
  const [socleOffer, setSocleOffer] = useState({ offered: false, connected: false });
  const [socleReturn, setSocleReturn] = useState<AvailabilityReturn | null>(null);
  const setSocleConnected = useCallback((connected: boolean) => setSocleOffer((o) => (o.connected === connected ? o : { ...o, connected })), []);
  const [financeApiUrl, setFinanceApiUrl] = useState("");
  const [financeKey, setFinanceKey] = useState<SecretStatus>(NOT_CONFIGURED);
  const [draftFinanceUrl, setDraftFinanceUrl] = useState("");
  const [draftFinanceKey, setDraftFinanceKey] = useState<string | null>("");
  const [financeUserId, setFinanceUserId] = useState("");
  const [draftFinanceUserId, setDraftFinanceUserId] = useState("");
  const [financeTesting, setFinanceTesting] = useState(false);
  const [financeTestResult, setFinanceTestResult] = useState<{ ok: boolean; message: string } | null>(null);
  // Myndlist: the reusable-checklist library lives in a separate app the user owns.
  const [myndlistApiUrl, setMyndlistApiUrl] = useState("");
  const [myndlistKey, setMyndlistKey] = useState<SecretStatus>(NOT_CONFIGURED);
  const [draftMyndlistUrl, setDraftMyndlistUrl] = useState("");
  const [draftMyndlistKey, setDraftMyndlistKey] = useState<string | null>("");
  const [myndlistTesting, setMyndlistTesting] = useState(false);
  const [myndlistTestResult, setMyndlistTestResult] = useState<{ ok: boolean; message: string } | null>(null);

  // ===== Checklist library (Myndlist) and attached instances =====
  // Instances live on the Task document, so `tasks` and `editingTask` are the
  // only stores for them — there is no separate instance cache to drift.
  const [myndlistDrawerOpen, setMyndlistDrawerOpen] = useState(false);
  const [myndlistTemplates, setMyndlistTemplates] = useState<MyndlistTemplate[]>([]);
  const [myndlistConfigured, setMyndlistConfigured] = useState(true);
  const [myndlistLoading, setMyndlistLoading] = useState(false);
  const [myndlistError, setMyndlistError] = useState("");
  const [myndlistFetchedAt, setMyndlistFetchedAt] = useState(0);
  const [expandedTemplateId, setExpandedTemplateId] = useState<string | null>(null);
  // Draft steps keep their Myndlist id (new ones get a "new-" id) so saving can update items in place.
  const [templateDraft, setTemplateDraft] = useState<{ name: string; blockCompletion: boolean; steps: MyndlistTemplateStep[] } | null>(null);
  const [templateSaving, setTemplateSaving] = useState(false);
  const [newTemplateStep, setNewTemplateStep] = useState("");

  const [expandedTaskChecklistIds, setExpandedTaskChecklistIds] = useState<Set<string>>(new Set());
  const [attachPickerOpen, setAttachPickerOpen] = useState(false);
  const [attachSearch, setAttachSearch] = useState("");
  const [attachBusyId, setAttachBusyId] = useState<string | null>(null);
  const [newChecklistStep, setNewChecklistStep] = useState<Record<string, string>>({});
  const [gateHintTaskId, setGateHintTaskId] = useState<string | null>(null);

  // Ticking a step is optimistic and the write is coalesced per checklist.
  // Refs, not state: a state-held timer id is stale inside the timeout closure,
  // and re-rendering this component on every tick is the dominant cost.
  const stepFlushTimers = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());
  const pendingStepOps = useRef<Map<string, {
    taskId: string;
    checklistId: string;
    steps: Map<string, boolean>;
    snapshot: TaskChecklistStep[];
  }>>(new Map());
  const [archivedTasks, setArchivedTasks] = useState<Task[]>([]);
  const [settingsKeyInput, setSettingsKeyInput] = useState<string | null>("");
  const [icalFeeds, setIcalFeeds] = useState<SecretStatus[]>([]);
  const [settingsIcalInput, setSettingsIcalInput] = useState("");
  const [settingsIcalError, setSettingsIcalError] = useState("");
  // Settings modal edits are staged as drafts and applied together on Save.
  // A saved feed is kept by its position in the saved list; a new one is its address.
  const [draftIcalFeeds, setDraftIcalFeeds] = useState<({ keep: number; status: SecretStatus } | { add: string })[]>([]);

  // Calendar feed state
  interface CalendarEvent { id: string; title: string; start: string; end: string; allDay: boolean; location?: string; }
  interface CalendarGroup { name: string; events: CalendarEvent[]; error?: boolean; }
  const [calendarGroups, setCalendarGroups] = useState<CalendarGroup[]>([]);
  const [calendarLoading, setCalendarLoading] = useState(false);
  // Flattened iCal events (with source calendar name) for the viewed Task Planning range
  type PlanningEvent = CalendarEvent & { calendar: string; blocks?: boolean };
  const [planningEvents, setPlanningEvents] = useState<PlanningEvent[]>([]);
  const [planningLoading, setPlanningLoading] = useState(false);
  // With Socle's Availability connected, its busy time is Task Planning's and
  // Today's schedule's calendar, and the feeds' events are the detail on top
  // of it. Asked when the dashboard opens; Task Planning opening replaces an
  // answer older than an hour.
  const socleBusy = useSocleBusy(true, socleOffer.connected, isCalendarDrawerOpen);
  const socleBusyAnswer = socleBusy.answer;
  const plannerEvents = useMemo<PlanningEvent[]>(
    () => (socleBusyAnswer ? [...planningEvents, ...busyEvents(socleBusyAnswer.busy, planningEvents, socleBusyAnswer.names?.events ?? [])] : planningEvents),
    [planningEvents, socleBusyAnswer],
  );
  const plannerCantTell = useCallback((at: Date) => cantTellAt(socleBusyAnswer, at), [socleBusyAnswer]);

  // Weather widget state
  const [weatherLocation, setWeatherLocation] = useState("Montreal, Quebec");
  const [weatherData, setWeatherData] = useState<{
    temp: number;
    feelsLike: number;
    weatherCode: number;
    hourly: Array<{ time: string; temp: number; weatherCode: number }>;
  } | null>(null);
  const [weatherLoading, setWeatherLoading] = useState(false);
  const [weatherError, setWeatherError] = useState("");
  const [locationInput, setLocationInput] = useState("");
  const [clothingSuggestion, setClothingSuggestion] = useState("");
  const [clothingLoading, setClothingLoading] = useState(false);

  // Checklist state
  const [checklistItems, setChecklistItems] = useState<ChecklistItem[]>([]);
  const [checklistLoading, setChecklistLoading] = useState(false);
  const [showChecklistForm, setShowChecklistForm] = useState(false);
  const [checklistTab, setChecklistTab] = useState<"all" | "maintenance">("all");
  // Routine list: arrows to reorder only while this is on.
  const [routineReorder, setRoutineReorder] = useState(false);
  const [maintenanceItems, setMaintenanceItems] = useState<MaintenanceItem[]>([]);
  const [showMaintenanceForm, setShowMaintenanceForm] = useState(false);
  const [editingMaintenanceItem, setEditingMaintenanceItem] = useState<MaintenanceItem | null>(null);
  const [maintenanceFormData, setMaintenanceFormData] = useState<MaintenanceForm>(EMPTY_MAINTENANCE_FORM);

  // ===== Notifications =====
  // Live by default (NEXT_PUBLIC_NOTIFICATIONS_MODE can turn it off). Read
  // after mount: ?notifications= can override it for one page load.
  const [notifMode, setNotifMode] = useState<NotificationsMode>("off");
  useEffect(() => { setNotifMode(getNotificationsMode()); }, []);
  // What the mock derives from; refreshed every render so it's never stale.
  const notifSourceRef = useRef<Omit<DeriveInput, "now" | "prefs" | "itemLeads">>({ tasks: [], maintenance: [], missedRoutines: [] });
  const notifEmail = user?.primaryEmailAddress?.emailAddress;
  const notifApi = useMemo(
    () => (notifMode === "live" ? liveNotificationsApi : notifMode === "mock" ? createMockNotificationsApi(() => notifSourceRef.current, notifEmail) : null),
    [notifMode, notifEmail],
  );
  const [notifPrefs, setNotifPrefs] = useState<NotificationPreferences | null>(null);
  const [draftNotifPrefs, setDraftNotifPrefs] = useState<NotificationPreferences | null>(null);
  // The bell's footer, read each time the panel opens, as Marc's bell did.
  // From EisenQ's copy of the email switch: opening the bell never asks Socle.
  const [bellFooter, setBellFooter] = useState(() => bellFooterText(null));
  const refreshBellFooter = useCallback(() => {
    notifApi?.getPreferences({ cached: true }).then((p) => setBellFooter(bellFooterText(p)), () => setBellFooter(bellFooterText(null)));
  }, [notifApi]);
  const [paymentsData, setPaymentsData] = useState<PaymentsDueData | null>(null);
  const [paymentsError, setPaymentsError] = useState(false);
  // Which day the payments bar is showing. Always a local calendar date.
  const [paymentsDate, setPaymentsDate] = useState<string>(() => todayYmd());
  const [expandedPaymentAccounts, setExpandedPaymentAccounts] = useState<Set<string>>(new Set());
  const [paidPaymentAccounts, setPaidPaymentAccounts] = useState<Set<string>>(new Set());
  const [editingChecklistItem, setEditingChecklistItem] = useState<ChecklistItem | null>(null);
  const [checklistFormData, setChecklistFormData] = useState({
    title: "",
    description: "",
    frequency: "daily" as ChecklistFrequency,
    daysOfWeek: [] as number[],
    everyWeeks: 1,   // 1 = every week
    weeksFrom: "",   // with everyWeeks > 1: a day in a week it comes up
    carryOver: null as boolean | null, // null = the default for its frequency
    checklists: [] as RoutineChecklistRef[],
    startTime: "",
    dueTime: "",
    season: null as MaintenanceSeason | null,
  });
  // Inline "put it on the schedule" panel under a routine row. Keyed by kind:itemId:date.
  const [routineSchedule, setRoutineSchedule] = useState<(RoutineRef & { title: string; taskId?: string; value: string }) | null>(null);

  // Calm Editorial redesign drawers
  const [routineDrawerOpen, setRoutineDrawerOpen] = useState(false);
  // Missed routine items sit in a collapsed "Catch up" line, apart from today's list.
  const [catchUpOpen, setCatchUpOpen] = useState(false);
  const [paymentsDrawerOpen, setPaymentsDrawerOpen] = useState(false);

  // Goals state
  const [goals, setGoals] = useState<Goal[]>([]);
  const [goalsLoading, setGoalsLoading] = useState(false);
  const [isGoalsExpanded, setIsGoalsExpanded] = useState(false);
  const [goalsPanelPeriodType, setGoalsPanelPeriodType] = useState<GoalPeriodType>("week");
  const [showUnfinishedGoals, setShowUnfinishedGoals] = useState(false);
  const [goalsPanelDate, setGoalsPanelDate] = useState(new Date());
  const [showGoalForm, setShowGoalForm] = useState(false);
  const [editingGoal, setEditingGoal] = useState<Goal | null>(null);
  const [goalFormData, setGoalFormData] = useState({ title: "", icon: "", note: "", parentGoalId: "", startDate: "", endDate: "" });

  // Subtask state (for edit modal)
  const [subtasks, setSubtasks] = useState<Task[]>([]);
  const [newSubtaskTitle, setNewSubtaskTitle] = useState("");
  const [subtasksLoading, setSubtasksLoading] = useState(false);
  const [editingSubtaskId, setEditingSubtaskId] = useState<string | null>(null);
  const [editingSubtaskTitle, setEditingSubtaskTitle] = useState("");

  // Helper to extract time from dueDate
  const getTimeFromDate = (dateString: string) => {
    return format(new Date(dateString), "HH:mm");
  };

  // Calendar task handlers
  const openCalendarTaskForEdit = (task: Task) => {
    setEditingCalendarTask(task);
    const taskDate = task.dueDate ? new Date(task.dueDate) : new Date();
    setCalendarTaskForm({
      title: task.title,
      description: task.description ?? "",
      time: task.dueDate ? getTimeFromDate(task.dueDate) : "09:00",
      duration: task.duration ?? 30,
      quadrant: task.quadrant,
      priority: task.priority,
      date: taskDate,
      goalId: task.goalId ?? "",
    });
    setIsCalendarTaskModalOpen(true);
  };

  // Planning grid: put a task at a time (or move/resize it). Optimistic.
  const scheduleTaskAt = async (task: Task, start: Date, duration: number) => {
    const before = tasks.find(t => t._id === task._id);
    const dueDate = start.toISOString();
    setTasks(prev => prev.map(t => t._id === task._id ? { ...t, dueDate, duration } : t));
    try {
      const res = await fetch("/api/tasks", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ _id: task._id, dueDate, duration }),
      });
      if (!res.ok) throw new Error(String(res.status));
      const updated = await res.json() as Task;
      setTasks(prev => prev.map(t => t._id === updated._id ? { ...t, ...updated } : t));
      toast.success(`${task.title} · ${format(start, "EEE h:mm a")}`);
    } catch {
      if (before) setTasks(prev => prev.map(t => t._id === before._id ? before : t));
      toast.error("Couldn't schedule that task");
    }
  };

  const openCalendarTaskForCreateAt = (start: Date) => {
    setEditingCalendarTask(null);
    setCalendarTaskForm({
      title: "",
      description: "",
      time: format(start, "HH:mm"),
      duration: 30,
      quadrant: "important-not-urgent",
      priority: "medium",
      date: start,
      goalId: "",
    });
    setIsCalendarTaskModalOpen(true);
  };

  const openCalendarTaskForCreate = () => {
    setEditingCalendarTask(null);
    setCalendarTaskForm({
      title: "",
      description: "",
      time: "09:00",
      duration: 30,
      quadrant: "important-not-urgent",
      priority: "medium",
      date: selectedDate,
      goalId: "",
    });
    setIsCalendarTaskModalOpen(true);
  };

  const closeCalendarTaskModal = () => {
    setIsCalendarTaskModalOpen(false);
    setEditingCalendarTask(null);
  };

  const handleSaveCalendarTask = async () => {
    if (!calendarTaskForm.title.trim()) {
      toast.error("Please enter a task title");
      return;
    }

    // Combine date and time into full datetime (using local timezone)
    const dateObj = calendarTaskForm.date;
    const [hours, minutes] = calendarTaskForm.time.split(':');
    const fullDateTime = new Date(
      dateObj.getFullYear(),
      dateObj.getMonth(),
      dateObj.getDate(),
      parseInt(hours ?? "9"),
      parseInt(minutes ?? "0"),
      0,
      0
    );

    try {
      if (editingCalendarTask) {
        // Update existing task
        const response = await fetch("/api/tasks", {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            _id: editingCalendarTask._id,
            title: calendarTaskForm.title,
            description: calendarTaskForm.description,
            quadrant: calendarTaskForm.quadrant,
            priority: calendarTaskForm.priority,
            dueDate: fullDateTime.toISOString(),
            duration: calendarTaskForm.duration,
            goalId: calendarTaskForm.goalId || null,
          })
        });

        if (response.ok) {
          const updatedTask = await response.json() as Task;
          setTasks(prev => prev.map(task =>
            task._id === updatedTask._id ? { ...task, ...updatedTask } : task
          ));
          toast.success("Task updated successfully!");
        } else {
          toast.error("Failed to update task");
        }
      } else {
        // Create new task
        const response = await fetch("/api/tasks", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            title: calendarTaskForm.title,
            description: calendarTaskForm.description,
            quadrant: calendarTaskForm.quadrant,
            priority: calendarTaskForm.priority,
            dueDate: fullDateTime.toISOString(),
            duration: calendarTaskForm.duration,
            goalId: calendarTaskForm.goalId || undefined,
          })
        });

        if (response.ok) {
          const newTask = await response.json() as Task;
          setTasks(prev => [...prev, newTask]);
          toast.success("Task created successfully!");
        } else {
          toast.error("Failed to create task");
        }
      }
      closeCalendarTaskModal();
    } catch {
      toast.error("Error saving task");
    }
  };

  const handleDeleteCalendarTask = async () => {
    if (editingCalendarTask) {
      try {
        const response = await fetch(`/api/tasks?id=${editingCalendarTask._id}`, {
          method: "DELETE"
        });

        if (response.ok) {
          setTasks(prev => prev.filter(task => task._id !== editingCalendarTask._id));
          toast.success("Task deleted successfully!");
          closeCalendarTaskModal();
        } else {
          toast.error("Failed to delete task");
        }
      } catch {
        toast.error("Error deleting task");
      }
    }
  };

  const handleMoveToTomorrow = async () => {
    if (!editingCalendarTask) return;

    // Get tomorrow's date with the same time
    const currentDate = editingCalendarTask.dueDate
      ? new Date(editingCalendarTask.dueDate)
      : new Date();
    const tomorrow = addDays(currentDate, 1);

    try {
      const response = await fetch("/api/tasks", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          _id: editingCalendarTask._id,
          dueDate: tomorrow.toISOString(),
        })
      });

      if (response.ok) {
        const updatedTask = await response.json() as Task;
        // Merge, don't replace: the list carries fields the PUT answer lacks
        // (subtask counts, assistant run), and the card reads them.
        setTasks(prev => prev.map(task =>
          task._id === updatedTask._id ? { ...task, ...updatedTask } : task
        ));
        // The move is done: close, so the updated card is what's on screen.
        closeCalendarTaskModal();
        toast.success(`Moved to ${format(tomorrow, "EEE, MMM d")}`);
        void fetchTasks();
      } else {
        toast.error("Failed to move task");
      }
    } catch {
      toast.error("Error moving task");
    }
  };

  // Quick-sync a scheduled task to an external calendar, straight from its card.
  // Reschedule an overdue task to tomorrow, keeping its original time of day.
  // Helper functions for calendar
  const getTasksForDate = (date: Date) => {
    return tasks.filter(task => {
      if (!task.dueDate) return false;
      const taskDate = new Date(task.dueDate);
      return isSameDay(taskDate, date);
    });
  };

  const getEventsForDate = (date: Date) => {
    const dayStart = startOfDay(date).getTime();
    const dayEnd = endOfDay(date).getTime();
    return plannerEvents
      .filter(ev => {
        const s = new Date(ev.start).getTime();
        const e = new Date(ev.end).getTime();
        // An event that ends at midnight belongs to the day before, not to this one.
        return s <= dayEnd && (e > dayStart || s >= dayStart);
      })
      .sort((a, b) => new Date(a.start).getTime() - new Date(b.start).getTime());
  };

  const getWeekDays = () => {
    const start = startOfWeek(selectedDate, { weekStartsOn: 0 });
    const end = endOfWeek(selectedDate, { weekStartsOn: 0 });
    return eachDayOfInterval({ start, end });
  };

  const getMonthDays = () => {
    const start = startOfMonth(selectedDate);
    const end = endOfMonth(selectedDate);
    const monthDays = eachDayOfInterval({ start, end });

    // Add padding days from previous month
    const startDay = start.getDay();
    const paddingStart = startDay > 0
      ? eachDayOfInterval({ start: subDays(start, startDay), end: subDays(start, 1) })
      : [];

    // Add padding days for next month to complete the grid
    const totalDays = paddingStart.length + monthDays.length;
    const paddingEnd = totalDays % 7 !== 0
      ? eachDayOfInterval({ start: addDays(end, 1), end: addDays(end, 7 - (totalDays % 7)) })
      : [];

    return [...paddingStart, ...monthDays, ...paddingEnd];
  };

  const navigateCalendar = (direction: "prev" | "next") => {
    if (calendarView === "day" || calendarView === "grid") {
      setSelectedDate(direction === "prev" ? subDays(selectedDate, 1) : addDays(selectedDate, 1));
    } else if (calendarView === "week") {
      setSelectedDate(direction === "prev" ? subWeeks(selectedDate, 1) : addWeeks(selectedDate, 1));
    } else {
      setSelectedDate(direction === "prev" ? subMonths(selectedDate, 1) : addMonths(selectedDate, 1));
    }
  };

  useEffect(() => {
    void fetchTasks();
    void fetchGoals();
    void fetchChecklistItems();
    void fetchMaintenanceItems();
    void ensureRoutineRuns();
  }, []);

  // Reload whenever the viewed day changes, and swap in that day's paid set so
  // the ticks belong to the date on screen rather than to today.
  useEffect(() => {
    void fetchPaymentsDue(paymentsDate);
    try {
      const stored = localStorage.getItem(`eisenq-payments-paid-${paymentsDate}`);
      setPaidPaymentAccounts(stored ? new Set(JSON.parse(stored) as string[]) : new Set());
    } catch {
      setPaidPaymentAccounts(new Set());
    }
  }, [paymentsDate]);

  // Initialize dark mode from localStorage or system preference
  useEffect(() => {
    const stored = localStorage.getItem("eisenq-dark-mode");
    if (stored !== null) {
      setDarkMode(stored === "true");
    } else {
      // Use system preference
      const mediaQuery = window.matchMedia("(prefers-color-scheme: dark)");
      setDarkMode(mediaQuery.matches);

      // Listen for system preference changes
      const handler = (e: MediaQueryListEvent) => {
        // Only update if user hasn't set a preference
        if (localStorage.getItem("eisenq-dark-mode") === null) {
          setDarkMode(e.matches);
        }
      };
      mediaQuery.addEventListener("change", handler);
      return () => mediaQuery.removeEventListener("change", handler);
    }
  }, []);


  // Initialize the weather location, and what's saved in Settings.
  // Keys and calendar feeds are never cached in the browser: earlier builds
  // kept the Gemini key and the feeds in localStorage, so clear those copies.
  useEffect(() => {
    const stored = safeGetItem("eisenq-weather-location");
    if (stored) setWeatherLocation(stored);
    safeRemoveItem("eisenq-gemini-api-key");
    safeRemoveItem("eisenq-ical-urls");
    const storedNextAction = safeGetItem(NEXT_ACTION_KEY);
    if (storedNextAction) {
      try { setNextActionChoice(JSON.parse(storedNextAction) as Partial<Record<TaskQuadrant, string>>); } catch { /* ignore */ }
    }

    // Hydrate from the server and refresh the cache.
    void (async () => {
      try {
        const res = await fetch("/api/settings");
        if (!res.ok) return;
        const data = (await res.json()) as { geminiApiKey?: SecretStatus; icalFeeds?: SecretStatus[]; autoArchiveCompleted?: boolean; financeApiUrl?: string; financeApiKey?: SecretStatus; financeUserId?: string; myndlistApiUrl?: string; myndlistApiKey?: SecretStatus; anthropicApiKey?: SecretStatus; mcp?: unknown; socle?: { offered?: boolean; connected?: boolean } };
        if (data.socle?.offered) {
          setSocleOffer({ offered: true, connected: data.socle.connected === true });
          // Back from a sign-in (Socle's own, or Google's for a calendar) with
          // its outcome. Read it, take it out of the address, and open the screen.
          const returned = availabilityReturnFrom(new URLSearchParams(window.location.search));
          if (returned) {
            window.history.replaceState(null, "", window.location.pathname);
            setSocleReturn(returned);
            setSettingsSection("integrations"); setIntegrationView("socle"); setIsSettingsOpen(true);
          }
        }
        if (data.mcp) {
          const mcp = mcpConfigFrom(data.mcp);
          setMcpConfig(mcp);
          setDraftMcp(mcp);
        }
        if (data.anthropicApiKey) setAnthropicKey(data.anthropicApiKey);
        if (data.geminiApiKey) setGeminiKey(data.geminiApiKey);
        if (typeof data.autoArchiveCompleted === "boolean") {
          setAutoArchiveCompleted(data.autoArchiveCompleted);
          setDraftAutoArchive(data.autoArchiveCompleted);
        }
        if (typeof data.financeApiUrl === "string") {
          setFinanceApiUrl(data.financeApiUrl);
          setDraftFinanceUrl(data.financeApiUrl);
        }
        if (data.financeApiKey) setFinanceKey(data.financeApiKey);
        if (typeof data.myndlistApiUrl === "string") {
          setMyndlistApiUrl(data.myndlistApiUrl);
          setDraftMyndlistUrl(data.myndlistApiUrl);
        }
        if (data.myndlistApiKey) setMyndlistKey(data.myndlistApiKey);
        if (typeof data.financeUserId === "string") {
          setFinanceUserId(data.financeUserId);
          setDraftFinanceUserId(data.financeUserId);
        }
        if (Array.isArray(data.icalFeeds)) setIcalFeeds(data.icalFeeds);
      } catch { /* offline — keep cached values */ }
    })();
  }, []);

  // Persist settings to the encrypted DB. Resolves once saved (or failed), for
  // callers whose next request reads what was just saved on the server.
  const persistSettings = useCallback((partial: { geminiApiKey?: string; icalFeeds?: { keep: number[]; add: string[] }; autoArchiveCompleted?: boolean; financeApiUrl?: string; financeApiKey?: string; financeUserId?: string; myndlistApiUrl?: string; myndlistApiKey?: string; anthropicApiKey?: string; mcp?: McpConfigDraft & { preferences: { timeZone?: string } } }) =>
    fetch("/api/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(partial),
    }).then(() => undefined, () => undefined),
  []);

  // Runs one real request against whatever is typed in the Integrations form,
  // so credentials can be checked before saving them.
  const handleTestFinanceConnection = useCallback(async () => {
    setFinanceTesting(true);
    setFinanceTestResult(null);
    try {
      const res = await fetch("/api/payments/test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          financeApiUrl: draftFinanceUrl.trim(),
          // Untouched: left out, so the server tests the saved key.
          financeApiKey: keyChange(draftFinanceKey, financeKey),
          financeUserId: draftFinanceUserId.trim(),
          date: format(new Date(), "yyyy-MM-dd"),
        }),
      });
      const data = (await res.json()) as { ok?: boolean; message?: string; error?: string };
      setFinanceTestResult({
        ok: data.ok === true,
        message: data.message ?? data.error ?? "The test could not be run.",
      });
    } catch {
      setFinanceTestResult({ ok: false, message: "The test could not be run. Check your connection." });
    } finally {
      setFinanceTesting(false);
    }
  }, [draftFinanceUrl, draftFinanceKey, draftFinanceUserId, financeKey]);

  // Runs one real request against whatever is typed in the Myndlist fields,
  // so a key can be checked before saving it.
  const handleTestMyndlistConnection = useCallback(async () => {
    setMyndlistTesting(true);
    setMyndlistTestResult(null);
    try {
      const res = await fetch("/api/myndlist/test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          myndlistApiUrl: draftMyndlistUrl.trim(),
          myndlistApiKey: keyChange(draftMyndlistKey, myndlistKey),
        }),
      });
      const data = (await res.json()) as { ok?: boolean; message?: string; error?: string };
      setMyndlistTestResult({
        ok: data.ok === true,
        message: data.message ?? data.error ?? "The test could not be run.",
      });
    } catch {
      setMyndlistTestResult({ ok: false, message: "The test could not be run. Check your connection." });
    } finally {
      setMyndlistTesting(false);
    }
  }, [draftMyndlistUrl, draftMyndlistKey, myndlistKey]);

  // ===== Checklist library =====
  // Fetched lazily, never on mount: a user who has not connected Myndlist should
  // not see a failed request just for loading the dashboard.
  const fetchMyndlistTemplates = useCallback(async (force = false) => {
    if (!force && myndlistFetchedAt && Date.now() - myndlistFetchedAt < 60_000) return;
    setMyndlistLoading(true);
    setMyndlistError("");
    try {
      const res = await fetch("/api/myndlist/checklists");
      const data = (await res.json()) as { configured?: boolean; templates?: MyndlistTemplate[]; error?: string };
      if (!res.ok) {
        setMyndlistError(data.error ?? "Couldn't load your checklists.");
        return;
      }
      setMyndlistConfigured(data.configured !== false);
      setMyndlistTemplates(data.templates ?? []);
      setMyndlistFetchedAt(Date.now());
    } catch {
      setMyndlistError("Couldn't reach the checklist library.");
    } finally {
      setMyndlistLoading(false);
    }
  }, [myndlistFetchedAt]);

  // The routine and maintenance forms offer the library for attaching, so load
  // it as soon as either form opens rather than when the picker is clicked.
  useEffect(() => {
    if (showChecklistForm || showMaintenanceForm) void fetchMyndlistTemplates();
  }, [showChecklistForm, showMaintenanceForm, fetchMyndlistTemplates]);

  const openChecklistLibrary = useCallback((templateId?: string) => {
    setMyndlistDrawerOpen(true);
    setExpandedTemplateId(templateId ?? null);
    setTemplateDraft(null);
    void fetchMyndlistTemplates();
  }, [fetchMyndlistTemplates]);

  const closeChecklistLibrary = useCallback(() => {
    setMyndlistDrawerOpen(false);
    setExpandedTemplateId(null);
    setTemplateDraft(null);
    setNewTemplateStep("");
  }, []);

  const startEditTemplate = (template: MyndlistTemplate) => {
    setExpandedTemplateId(template.id);
    setTemplateDraft({
      name: template.name,
      blockCompletion: template.blockCompletion,
      steps: template.steps.map((s) => ({ ...s })),
    });
    setNewTemplateStep("");
  };

  const handleCreateTemplate = async (name: string, steps: string[] = []) => {
    setTemplateSaving(true);
    try {
      const res = await fetch("/api/myndlist/checklists", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, steps }),
      });
      const data = (await res.json()) as { template?: MyndlistTemplate; error?: string };
      if (!res.ok || !data.template) {
        toast.error(data.error ?? "Couldn't create the checklist");
        return null;
      }
      setMyndlistTemplates((prev) => [data.template!, ...prev]);
      return data.template;
    } catch {
      toast.error("Couldn't create the checklist");
      return null;
    } finally {
      setTemplateSaving(false);
    }
  };

  const handleSaveTemplate = async (templateId: string) => {
    if (!templateDraft) return;
    setTemplateSaving(true);
    try {
      const res = await fetch(`/api/myndlist/checklists/${templateId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: templateDraft.name.trim() || "Untitled checklist",
          steps: templateDraft.steps
            .filter((s) => s.text.trim())
            .map((s) => ({
              ...(s.id.startsWith("new-") ? {} : { id: s.id }),
              text: s.text,
              optional: Boolean(s.optional),
            })),
          blockCompletion: templateDraft.blockCompletion,
        }),
      });
      const data = (await res.json()) as { template?: MyndlistTemplate; error?: string };
      if (!res.ok || !data.template) {
        toast.error(data.error ?? "Couldn't save the checklist");
        return;
      }
      const saved = data.template;
      setMyndlistTemplates((prev) => prev.map((t) => (t.id === templateId ? { ...saved, usageCount: t.usageCount } : t)));
      setExpandedTemplateId(null);
      setTemplateDraft(null);
    } catch {
      toast.error("Couldn't save the checklist");
    } finally {
      setTemplateSaving(false);
    }
  };

  const handleDeleteTemplate = async (templateId: string) => {
    try {
      const res = await fetch(`/api/myndlist/checklists/${templateId}`, { method: "DELETE" });
      if (!res.ok) {
        const data = (await res.json()) as { error?: string };
        toast.error(data.error ?? "Couldn't delete the checklist");
        return;
      }
      setMyndlistTemplates((prev) => prev.filter((t) => t.id !== templateId));
      setExpandedTemplateId(null);
      setTemplateDraft(null);
      // Copies already attached to tasks survive on purpose; they just lose the
      // link back. Reload so their menus reflect that.
      void fetchTasks();
    } catch {
      toast.error("Couldn't delete the checklist");
    }
  };

  // Whether the Settings drafts differ from the applied values
  const settingsDirty =
    locationInput.trim() !== weatherLocation ||
    keyChange(settingsKeyInput, geminiKey) !== undefined ||
    keyChange(draftAnthropicKey, anthropicKey) !== undefined ||
    draftIcalFeeds.length !== icalFeeds.length ||
    draftIcalFeeds.some((f, i) => !("keep" in f) || f.keep !== i) ||
    draftAutoArchive !== autoArchiveCompleted ||
    draftFinanceUrl.trim() !== financeApiUrl ||
    keyChange(draftFinanceKey, financeKey) !== undefined ||
    draftMyndlistUrl.trim() !== myndlistApiUrl ||
    keyChange(draftMyndlistKey, myndlistKey) !== undefined ||
    draftFinanceUserId.trim() !== financeUserId ||
    !mcpConfigEqual(draftMcp, mcpConfig) ||
    !notificationPrefsEqual(draftNotifPrefs, notifPrefs);

  // Apply all staged Settings drafts at once
  const handleSaveSettings = () => {
    if (notifApi && draftNotifPrefs && !notificationPrefsEqual(draftNotifPrefs, notifPrefs)) {
      notifApi.savePreferences(draftNotifPrefs).then(
        (saved) => { setNotifPrefs(saved); setDraftNotifPrefs(saved); },
        (e: unknown) => toast.error(e instanceof Error ? e.message : "Couldn't save notification settings"),
      );
    }
    const loc = locationInput.trim();
    if (loc && loc !== weatherLocation) {
      setWeatherLocation(loc);
      safeSetItem("eisenq-weather-location", loc);
    }
    // The Gemini and calendar requests read what's saved on the server, so
    // their state changes once the save has landed.
    const gKey = keyChange(settingsKeyInput, geminiKey);
    if (gKey !== undefined) {
      if (!gKey) setClothingSuggestion("");
      void persistSettings({ geminiApiKey: gKey }).then(() => setGeminiKey(statusAfter(gKey, geminiKey)));
    }
    const aKey = keyChange(draftAnthropicKey, anthropicKey);
    if (aKey !== undefined) {
      setAnthropicKey(statusAfter(aKey, anthropicKey));
      void persistSettings({ anthropicApiKey: aKey });
    }
    const feedsChanged =
      draftIcalFeeds.length !== icalFeeds.length || draftIcalFeeds.some((f, i) => !("keep" in f) || f.keep !== i);
    if (feedsChanged) {
      const keep = draftIcalFeeds.flatMap((f) => ("keep" in f ? [f.keep] : []));
      const add = draftIcalFeeds.flatMap((f) => ("add" in f ? [f.add] : []));
      const next = draftIcalFeeds.map((f) => ("keep" in f ? f.status : icalFeedStatus(f.add)));
      if (!next.length) setCalendarGroups([]);
      void persistSettings({ icalFeeds: { keep, add } }).then(() => setIcalFeeds(next));
    }
    if (draftAutoArchive !== autoArchiveCompleted) {
      setAutoArchiveCompleted(draftAutoArchive);
      void persistSettings({ autoArchiveCompleted: draftAutoArchive });
    }
    const fUrl = draftFinanceUrl.trim();
    const fKey = keyChange(draftFinanceKey, financeKey);
    const fUid = draftFinanceUserId.trim();
    if (fUrl !== financeApiUrl || fKey !== undefined || fUid !== financeUserId) {
      setFinanceApiUrl(fUrl);
      setFinanceKey(statusAfter(fKey, financeKey));
      setFinanceUserId(fUid);
      // The day-ends strip is driven by this endpoint, so refresh it once saved.
      void persistSettings({ financeApiUrl: fUrl, financeApiKey: fKey, financeUserId: fUid }).then(() => fetchPaymentsDue(paymentsDate));
    }
    const mUrl = draftMyndlistUrl.trim();
    const mKey = keyChange(draftMyndlistKey, myndlistKey);
    if (mUrl !== myndlistApiUrl || mKey !== undefined) {
      setMyndlistApiUrl(mUrl);
      setMyndlistKey(statusAfter(mKey, myndlistKey));
      void persistSettings({ myndlistApiUrl: mUrl, myndlistApiKey: mKey });
      // The library is fetched lazily, so just drop the cache; the next open refetches.
      setMyndlistTemplates([]);
      setMyndlistFetchedAt(0);
    }
    if (!mcpConfigEqual(draftMcp, mcpConfig)) {
      setMcpConfig(draftMcp);
      // The browser's zone rides along, so "due Friday" from an AI app means
      // 9:00 on this person's Friday.
      void persistSettings({ mcp: { ...draftMcp, preferences: { ...draftMcp.preferences, timeZone: browserTimeZone() } } });
    }
    setSettingsIcalInput("");
    setSettingsIcalError("");
    setIsSettingsOpen(false);
  };

  // Stage a new iCal feed into the draft list (validation + dedup)
  const addDraftIcalUrl = () => {
    const trimmed = settingsIcalInput.trim();
    if (!trimmed) return;
    try {
      new URL(trimmed);
    } catch {
      setSettingsIcalError("Enter a valid URL.");
      return;
    }
    if (draftIcalFeeds.some((f) => "add" in f && f.add === trimmed)) {
      setSettingsIcalError("This URL is already added.");
      return;
    }
    setDraftIcalFeeds([...draftIcalFeeds, { add: trimmed }]);
    setSettingsIcalInput("");
    setSettingsIcalError("");
  };

  // Lock body scroll when any modal/drawer is open
  useEffect(() => {
    const isAnyModalOpen = isModalOpen || isInfoModalOpen || isCalendarDrawerOpen || isCalendarTaskModalOpen || routineDrawerOpen || isGoalsExpanded || paymentsDrawerOpen || myndlistDrawerOpen;

    if (isAnyModalOpen) {
      document.body.style.overflow = 'hidden';
    } else {
      document.body.style.overflow = '';
    }

    return () => {
      document.body.style.overflow = '';
    };
  }, [isModalOpen, isInfoModalOpen, isCalendarDrawerOpen, isCalendarTaskModalOpen, routineDrawerOpen, isGoalsExpanded, paymentsDrawerOpen, myndlistDrawerOpen]);

  useEffect(() => {
    const onLeave = () => { void flushAllStepOps(); };
    window.addEventListener("beforeunload", onLeave);
    return () => {
      window.removeEventListener("beforeunload", onLeave);
      void flushAllStepOps();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const fetchTasks = async () => {
    try {
      setIsLoading(true);
      const response = await fetch("/api/tasks");
      if (response.ok) {
        const data = await response.json() as Task[];
        setTasks(data);
      } else {
        toast.error("Failed to fetch tasks");
      }
    } catch {
      toast.error("Error loading tasks");
    } finally {
      setIsLoading(false);
    }
  };

  // Weather functions
  const lastWeatherHashRef = useRef("");
  const clothingCacheRef = useRef<Map<string, string>>(new Map());
  const WEATHER_CACHE_MS = 30 * 60 * 1000; // 30 minutes
  const WEATHER_CACHE_KEY = "eisenq-weather-cache";

  const getWeatherCache = () => {
    try {
      const raw = localStorage.getItem(WEATHER_CACHE_KEY);
      if (!raw) return null;
      return JSON.parse(raw) as { city: string; data: NonNullable<typeof weatherData>; fetchedAt: number };
    } catch { return null; }
  };

  const setWeatherCache = (city: string, data: NonNullable<typeof weatherData>) => {
    safeSetItem(WEATHER_CACHE_KEY, JSON.stringify({ city, data, fetchedAt: Date.now() }));
  };

  const fetchWeather = useCallback(async (city: string, signal?: AbortSignal, forceRefresh = false) => {
    // Check localStorage cache: same city + within 30 min → skip fetch
    if (!forceRefresh) {
      const cache = getWeatherCache();
      if (cache && cache.city === city && Date.now() - cache.fetchedAt < WEATHER_CACHE_MS) {
        setWeatherData(cache.data);
        setWeatherError("");
        setWeatherLoading(false);
        return;
      }
    }

    setWeatherLoading(true);
    setWeatherError("");
    try {
      const res = await fetch(`/api/weather?city=${encodeURIComponent(city)}`, { signal });
      if (!res.ok) {
        const errData = (await res.json().catch(() => null)) as { error?: string } | null;
        setWeatherError(errData?.error ?? "Could not load weather");
        return;
      }
      const data = (await res.json()) as {
        temp: number;
        feelsLike: number;
        weatherCode: number;
        city: string;
        hourly: Array<{ time: string; temp: number; weatherCode: number }>;
      };
      const weatherResult = { temp: data.temp, feelsLike: data.feelsLike, weatherCode: data.weatherCode, hourly: data.hourly };
      setWeatherData(weatherResult);
      setWeatherCache(city, weatherResult);
    } catch {
      if (signal?.aborted) return;
      setWeatherError("Could not load weather");
    } finally {
      if (!signal?.aborted) setWeatherLoading(false);
    }
  }, []);

  const fetchClothingSuggestion = useCallback(async (activity?: string, signal?: AbortSignal) => {
    if (!geminiKey.configured || !weatherData) return;

    // Check cache — skip API call if we already have a suggestion for this combo
    const cacheKey = `${weatherLocation}-${weatherData.temp}-${weatherData.weatherCode}-${activity ?? ""}`;
    const cached = clothingCacheRef.current.get(cacheKey);
    if (cached) {
      setClothingSuggestion(cached);
      return;
    }

    setClothingLoading(true);
    try {
      const condition = WEATHER_CODE_MAP[weatherData.weatherCode]?.label ?? "Unknown";
      const hourlyForecast = weatherData.hourly.map(h => ({
        time: h.time,
        temp: h.temp,
        condition: WEATHER_CODE_MAP[h.weatherCode]?.label ?? "Unknown",
      }));
      const res = await fetch("/api/weather", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal,
        body: JSON.stringify({
          temp: weatherData.temp,
          feelsLike: weatherData.feelsLike,
          condition,
          hourlyForecast,
          activity: activity ?? "",
        }),
      });
      if (res.ok) {
        const data = (await res.json()) as { suggestion: string };
        if (!signal?.aborted) {
          setClothingSuggestion(data.suggestion);
          clothingCacheRef.current.set(cacheKey, data.suggestion);
        }
      } else if (!signal?.aborted) {
        const errData = (await res.json().catch(() => null)) as { error?: string } | null;
        // Show error inline — rule-based fallback still renders below
        setClothingSuggestion(errData?.error ?? "AI suggestion unavailable. Try again later.");
      }
    } catch {
      // Fall back silently — rule-based suggestion will show
    } finally {
      if (!signal?.aborted) setClothingLoading(false);
    }
  }, [geminiKey, weatherData, weatherLocation]);

  useEffect(() => {
    const controller = new AbortController();
    void fetchWeather(weatherLocation, controller.signal);
    return () => controller.abort();
  }, [weatherLocation, fetchWeather]);

  // Clear clothing cache when weather/location changes materially
  useEffect(() => {
    if (!weatherData) return;
    const hash = `${weatherLocation}-${weatherData.temp}-${weatherData.weatherCode}`;
    if (hash !== lastWeatherHashRef.current) {
      lastWeatherHashRef.current = hash;
      clothingCacheRef.current.clear();
      setClothingSuggestion("");
    }
  }, [weatherData, weatherLocation]);

  // Fetch the AI what-to-wear line for the masthead once weather + a Gemini key are available
  useEffect(() => {
    if (!weatherData || !geminiKey.configured) return;
    const controller = new AbortController();
    void fetchClothingSuggestion(undefined, controller.signal);
    return () => controller.abort();
  }, [weatherData, geminiKey, fetchClothingSuggestion]);

  // Calendar feed functions. The server reads the person's saved feeds.
  const fetchCalendarEvents = useCallback(async (signal?: AbortSignal) => {
    setCalendarLoading(true);
    try {
      const res = await fetch("/api/calendar/feeds", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ timezone: Intl.DateTimeFormat().resolvedOptions().timeZone }),
        signal,
      });
      if (signal?.aborted) return;
      if (!res.ok) return;
      const data = (await res.json()) as { groups: CalendarGroup[] };
      if (signal?.aborted) return;
      setCalendarGroups(data.groups);
    } catch (err) {
      if (err instanceof Error && err.name === "AbortError") return;
    } finally {
      if (!signal?.aborted) setCalendarLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!icalFeeds.length) return;
    const controller = new AbortController();
    void fetchCalendarEvents(controller.signal);
    return () => controller.abort();
  }, [icalFeeds, fetchCalendarEvents]);

  // Refresh calendar when tab regains focus
  useEffect(() => {
    if (!icalFeeds.length) return;
    const onFocus = () => { void fetchCalendarEvents(); };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [icalFeeds, fetchCalendarEvents]);

  // Fetch iCal events for an arbitrary date range (used by Task Planning)
  const fetchPlanningEvents = useCallback(async (rangeStart: Date, rangeEnd: Date, signal?: AbortSignal) => {
    setPlanningLoading(true);
    try {
      const res = await fetch("/api/calendar/feeds", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
          rangeStart: rangeStart.toISOString(),
          rangeEnd: rangeEnd.toISOString(),
        }),
        signal,
      });
      if (signal?.aborted || !res.ok) return;
      const data = (await res.json()) as { groups: CalendarGroup[] };
      if (signal?.aborted) return;
      setPlanningEvents(data.groups.flatMap(g => g.events.map(e => ({ ...e, calendar: g.name }))));
    } catch (err) {
      if (err instanceof Error && err.name === "AbortError") return;
    } finally {
      if (!signal?.aborted) setPlanningLoading(false);
    }
  }, []);

  // Refetch planning events whenever the drawer opens or the viewed range changes
  // (and, in the modular layout, while the Planner panel shows the day).
  useEffect(() => {
    if (!(isCalendarDrawerOpen || plannerPanelOn) || !icalFeeds.length) { setPlanningEvents([]); setPlanningLoading(false); return; }
    let rangeStart: Date;
    let rangeEnd: Date;
    if (calendarView === "day") {
      rangeStart = startOfDay(selectedDate);
      rangeEnd = endOfDay(selectedDate);
    } else if (calendarView === "grid") {
      rangeStart = startOfDay(selectedDate);
      rangeEnd = endOfDay(addDays(selectedDate, gridDays - 1));
    } else if (calendarView === "week") {
      rangeStart = startOfWeek(selectedDate, { weekStartsOn: 0 });
      rangeEnd = endOfWeek(selectedDate, { weekStartsOn: 0 });
    } else {
      // Month grid includes padding days from adjacent months
      rangeStart = startOfWeek(startOfMonth(selectedDate), { weekStartsOn: 0 });
      rangeEnd = endOfWeek(endOfMonth(selectedDate), { weekStartsOn: 0 });
    }
    const controller = new AbortController();
    void fetchPlanningEvents(rangeStart, rangeEnd, controller.signal);
    return () => controller.abort();
  }, [isCalendarDrawerOpen, plannerPanelOn, calendarView, gridDays, selectedDate, icalFeeds, fetchPlanningEvents]);

  // Checklist functions
  const fetchChecklistItems = async () => {
    try {
      const response = await fetch("/api/checklist");
      if (response.ok) {
        const data = await response.json() as ChecklistItem[];
        setChecklistItems(data);
      }
    } catch {
      // Silently fail
    }
  };

  const todayStr = format(new Date(), "yyyy-MM-dd");

  // Its weekdays, inside its season (off-season items stay quiet).
  const isChecklistItemVisibleToday = (item: ChecklistItem) => isScheduledOn(item, todayStr);

  const isChecklistItemCompletedToday = (item: ChecklistItem) => {
    return item.completedDates.includes(todayStr);
  };

  const todaysChecklistItems = checklistItems.filter(isChecklistItemVisibleToday);
  const completedCount = todaysChecklistItems.filter(isChecklistItemCompletedToday).length;

  // Maintenance items that are due today / overdue (or were completed today, so
  // they show as done before rescheduling out of view). Surfaced in the routine card.
  const isMaintenanceDoneToday = (m: MaintenanceItem) => m.lastCompletedDate === todayStr;
  const maintenanceDaysLate = (m: MaintenanceItem) =>
    Math.round((new Date(todayStr).getTime() - new Date(m.nextDueDate).getTime()) / 86400000);
  const dueMaintenanceItems = maintenanceItems
    .filter(m => m.nextDueDate <= todayStr || isMaintenanceDoneToday(m))
    .sort((a, b) => a.nextDueDate.localeCompare(b.nextDueDate));
  const routineTotal = todaysChecklistItems.length + dueMaintenanceItems.length;
  const routineDone = completedCount + dueMaintenanceItems.filter(isMaintenanceDoneToday).length;

  // Past occurrences that weren't done and still carry over (weekly by default).
  // They sit on the card until done or dismissed; they're extra, not part of
  // today's progress.
  const carriedChecklistItems = checklistItems
    .filter(carriesOver)
    .map(item => ({ item, missed: missedDates(item, todayStr) }))
    .filter(c => c.missed.length > 0);

  // Notifications read from the same data the dashboard shows.
  notifSourceRef.current = {
    tasks,
    maintenance: maintenanceItems,
    missedRoutines: carriedChecklistItems.map(({ item, missed }) => ({ _id: item._id, title: item.title, missed })),
  };
  const notifRefreshKey = useMemo(
    () => [
      tasks.map(t => `${t._id}${t.status}${t.dueDate ?? ""}${t.archivedAt ?? ""}`).join(),
      maintenanceItems.map(m => `${m._id}${m.nextDueDate}${m.lastCompletedDate ?? ""}`).join(),
      checklistItems.map(c => `${c._id}${c.completedDates.length}${c.caughtUpThrough ?? ""}`).join(),
    ].join("|"),
    [tasks, maintenanceItems, checklistItems],
  );

  // Create today's runs for routine items with checklists attached (idempotent).
  const ensureRoutineRuns = async () => {
    try {
      const res = await fetch("/api/routine/runs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ today: format(new Date(), "yyyy-MM-dd") }),
      });
      if (!res.ok) return;
      const { created, updated } = await res.json() as { created: number; updated: number };
      if (created + updated > 0) void fetchTasks();
    } catch { /* runs are retried on the next load */ }
  };

  // A run whose checklist is set to block completion keeps its routine item
  // from being ticked until the required steps are done. Returns true if blocked.
  const routineBlocked = (kind: RoutineRef["kind"], itemId: string, date: string) => {
    const run = linkedRoutineTask(kind, itemId, date);
    const gate = run && run.status !== "completed" ? checklistGate(run) : null;
    if (!gate) return false;
    toast.error(`${gate.remaining} required step${gate.remaining === 1 ? "" : "s"} left on ${gate.name}`);
    playUncompleteSound();
    return true;
  };

  // The open task a routine occurrence was scheduled as, if any.
  const linkedRoutineTask = (kind: RoutineRef["kind"], itemId: string, date: string) =>
    tasks.find(t => t.routineRef?.kind === kind && t.routineRef.itemId === itemId && t.routineRef.date === date && !t.archivedAt);

  // Today's app tasks (with a due date) shown alongside calendar events in the side panel
  const todaysScheduledTasks = tasks
    .filter(t => t.dueDate && isSameDay(new Date(t.dueDate), new Date()))
    .sort((a, b) => new Date(a.dueDate!).getTime() - new Date(b.dueDate!).getTime());

  // Combined Today's schedule: in-app timed tasks + today's iCal calendar events
  // (calendarGroups is fetched on mount with today's bounds, across all feeds).
  const todaysCalendarEvents = calendarGroups.flatMap(g =>
    g.events.map(e => ({ ...e, calendar: g.name }))
  );
  const calendarFeedError = calendarGroups.some(g => g.error);
  // Socle's events today (names where they're on, "Busy" otherwise), on top of the feeds'.
  const todaysSocleEvents: PlanningEvent[] =
    socleOffer.connected && socleBusyAnswer ? socleEventsOn(socleBusyAnswer, todaysCalendarEvents, new Date()) : [];
  type ScheduleItem =
    | { kind: "task"; id: string; time: number; task: Task }
    | { kind: "event"; id: string; time: number; event: PlanningEvent };
  const todaysScheduleItems: ScheduleItem[] = [
    ...todaysScheduledTasks.map(t => ({
      kind: "task" as const, id: t._id,
      time: t.dueDate ? new Date(t.dueDate).getTime() : 0, task: t,
    })),
    ...[...todaysCalendarEvents, ...todaysSocleEvents].map(e => ({
      kind: "event" as const, id: e.id,
      time: new Date(e.start).getTime(), event: e,
    })),
  ].sort((a, b) => a.time - b.time);

  const handleToggleChecklistItem = async (id: string) => {
    const current = checklistItems.find(i => i._id === id);
    if (current && !current.completedDates.includes(todayStr) && routineBlocked("checklist", id, todayStr)) return;
    // Optimistic update
    setChecklistItems(prev =>
      prev.map(item => {
        if (item._id !== id) return item;
        const isCompleted = item.completedDates.includes(todayStr);
        return {
          ...item,
          completedDates: isCompleted
            ? item.completedDates.filter(d => d !== todayStr)
            : [...item.completedDates, todayStr],
        };
      })
    );

    const item = checklistItems.find(i => i._id === id);
    if (item) {
      const wasCompleted = item.completedDates.includes(todayStr);
      if (wasCompleted) {
        playUncompleteSound();
      } else {
        playCompletionSound();
      }
    }

    try {
      const res = await fetch("/api/checklist", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ _id: id, date: todayStr, today: todayStr }),
      });
      if (!res.ok) {
        toast.error(((await res.json()) as { error?: string }).error ?? "Failed to update routine item");
        void fetchChecklistItems();
        return;
      }
      // A task scheduled for this item follows the tick on the server.
      if (linkedRoutineTask("checklist", id, todayStr)) void fetchTasks();
    } catch {
      // Revert on failure
      void fetchChecklistItems();
    }
  };

  // Settle a carried-over miss: "complete" records the latest one as done late,
  // "dismiss" lets it go. Either way every earlier miss is resolved with it.
  const handleResolveMissed = async (item: ChecklistItem, date: string, resolve: "complete" | "dismiss") => {
    if (resolve === "complete" && routineBlocked("checklist", item._id, date)) return;
    setChecklistItems(prev => prev.map(i => i._id !== item._id ? i : {
      ...i,
      caughtUpThrough: date,
      completedDates: resolve === "complete" ? [...i.completedDates, date] : i.completedDates,
    }));
    if (resolve === "complete") playCompletionSound();
    try {
      const res = await fetch("/api/checklist", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ _id: item._id, date, resolve, today: todayStr }),
      });
      if (!res.ok) throw new Error();
      if (linkedRoutineTask("checklist", item._id, date)) void fetchTasks();
      toast.success((t) => (
        <span className="flex items-center gap-3">
          {resolve === "complete" ? `${item.title} — caught up` : `${item.title} — let go`}
          <button className="font-semibold" style={{ color: "var(--accent)" }}
            onClick={() => { toast.dismiss(t.id); void undoResolveMissed(item); }}>Undo</button>
        </span>
      ), { duration: 6000 });
    } catch {
      void fetchChecklistItems();
      toast.error("Failed to update routine item");
    }
  };

  // Put the item back as it was before it was resolved.
  const undoResolveMissed = async (before: ChecklistItem) => {
    setChecklistItems(prev => prev.map(i => i._id === before._id ? before : i));
    try {
      await fetch("/api/checklist", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ _id: before._id, caughtUpThrough: before.caughtUpThrough ?? null, completedDates: before.completedDates }),
      });
    } finally {
      void fetchChecklistItems();
    }
  };

  // Default time for a new schedule slot: the next full hour today.
  const nextHourLocal = () => {
    const d = new Date();
    d.setHours(d.getHours() + 1, 0, 0, 0);
    return format(d, "yyyy-MM-dd'T'HH:mm");
  };

  // `at` ("HH:mm"): the item's own time, e.g. a maintenance window's start.
  const openRoutineScheduler = (ref: RoutineRef, title: string, at?: string) => {
    const existing = linkedRoutineTask(ref.kind, ref.itemId, ref.date);
    setRoutineSchedule({
      ...ref,
      title,
      taskId: existing?._id,
      value: existing?.dueDate ? format(new Date(existing.dueDate), "yyyy-MM-dd'T'HH:mm") : at ? `${ref.date}T${at}` : nextHourLocal(),
    });
  };

  // Creates (or moves) the task a routine occurrence is scheduled as. It lands
  // in Schedule and on Today's schedule; ticking either side ticks both.
  const handleSaveRoutineSchedule = async () => {
    if (!routineSchedule?.value) return;
    const dueDate = new Date(routineSchedule.value).toISOString();
    try {
      const res = routineSchedule.taskId
        ? await fetch("/api/tasks", {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ _id: routineSchedule.taskId, dueDate }),
          })
        : await fetch("/api/tasks", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              title: routineSchedule.title,
              quadrant: "important-not-urgent",
              priority: "medium",
              dueDate,
              routineRef: { kind: routineSchedule.kind, itemId: routineSchedule.itemId, date: routineSchedule.date },
            }),
          });
      if (!res.ok) throw new Error();
      toast.success(`Scheduled for ${format(new Date(dueDate), "EEE h:mm a")}`);
      setRoutineSchedule(null);
      void fetchTasks();
    } catch {
      toast.error("Couldn't schedule it");
    }
  };

  const handleUnscheduleRoutine = async (taskId: string) => {
    try {
      // A run keeps its checklist progress: just take its time away. A plain
      // scheduled task has nothing else to it, so it goes.
      const hasChecklist = !!tasks.find(t => t._id === taskId)?.checklists?.length;
      const res = hasChecklist
        ? await fetch("/api/tasks", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ _id: taskId, dueDate: null }) })
        : await fetch(`/api/tasks?id=${taskId}`, { method: "DELETE" });
      if (!res.ok) throw new Error();
      setRoutineSchedule(null);
      void fetchTasks();
    } catch {
      toast.error("Couldn't remove it from the schedule");
    }
  };

  const resetChecklistForm = () => {
    setChecklistFormData({ title: "", description: "", frequency: "daily", daysOfWeek: [], everyWeeks: 1, weeksFrom: "", carryOver: null, checklists: [], startTime: "", dueTime: "", season: null });
    setEditingChecklistItem(null);
    setShowChecklistForm(false);
  };

  // Move a routine item within the list currently on screen. Items hidden by the
  // active tab keep their absolute slots, so reordering a filtered view behaves
  // the way it looks.
  const handleReorderChecklistItem = async (item: ChecklistItem, dir: "up" | "down", visible: ChecklistItem[]) => {
    const idx = visible.findIndex(i => i._id === item._id);
    const swapWith = dir === "up" ? idx - 1 : idx + 1;
    if (idx === -1 || swapWith < 0 || swapWith >= visible.length) return;
    const reordered = [...visible];
    [reordered[idx], reordered[swapWith]] = [reordered[swapWith]!, reordered[idx]!];

    const visibleIds = new Set(visible.map(i => i._id));
    let k = 0;
    const full = checklistItems.map(i => visibleIds.has(i._id) ? reordered[k++]! : i);
    const items = full.map((i, sortOrder) => ({ _id: i._id, sortOrder }));

    setChecklistItems(full.map((i, sortOrder) => ({ ...i, sortOrder })));
    try {
      const res = await fetch("/api/checklist/reorder", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ items }),
      });
      if (!res.ok) void fetchChecklistItems();
    } catch {
      void fetchChecklistItems();
    }
  };

  const handleAddChecklistItem = async () => {
    if (!checklistFormData.title.trim()) return;
    setChecklistLoading(true);
    try {
      const response = await fetch("/api/checklist", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: checklistFormData.title.trim(),
          description: checklistFormData.description.trim() || undefined,
          frequency: checklistFormData.frequency,
          daysOfWeek: checklistFormData.frequency === "weekly" ? checklistFormData.daysOfWeek : undefined,
          ...(checklistFormData.frequency === "weekly" && checklistFormData.everyWeeks > 1
            ? { everyWeeks: checklistFormData.everyWeeks, weeksFrom: checklistFormData.weeksFrom || todayStr }
            : {}),
          carryOver: checklistFormData.carryOver ?? undefined,
          checklists: checklistFormData.checklists,
          ...(checklistFormData.startTime ? { startTime: checklistFormData.startTime } : {}),
          ...(checklistFormData.dueTime ? { dueTime: checklistFormData.dueTime } : {}),
          ...(checklistFormData.season ? { season: checklistFormData.season } : {}),
        }),
      });
      if (response.ok) {
        const newItem = await response.json() as ChecklistItem;
        setChecklistItems(prev => [...prev, newItem]);
        resetChecklistForm();
        if (newItem.checklists?.length) void ensureRoutineRuns();
        toast.success("Routine item added");
      }
    } catch {
      toast.error("Failed to add routine item");
    } finally {
      setChecklistLoading(false);
    }
  };

  const handleUpdateChecklistItem = async () => {
    if (!editingChecklistItem || !checklistFormData.title.trim()) return;
    setChecklistLoading(true);
    try {
      const response = await fetch("/api/checklist", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          _id: editingChecklistItem._id,
          title: checklistFormData.title.trim(),
          description: checklistFormData.description.trim() || null,
          frequency: checklistFormData.frequency,
          daysOfWeek: checklistFormData.frequency === "weekly" ? checklistFormData.daysOfWeek : null,
          ...(checklistFormData.frequency === "weekly" && checklistFormData.everyWeeks > 1
            ? { everyWeeks: checklistFormData.everyWeeks, weeksFrom: checklistFormData.weeksFrom || todayStr }
            : { everyWeeks: null }),
          ...(checklistFormData.carryOver !== null ? { carryOver: checklistFormData.carryOver } : {}),
          checklists: checklistFormData.checklists,
          startTime: checklistFormData.startTime || null,
          dueTime: checklistFormData.dueTime || null,
          season: checklistFormData.season,
        }),
      });
      if (response.ok) {
        const updated = await response.json() as ChecklistItem;
        setChecklistItems(prev => prev.map(i => i._id === updated._id ? updated : i));
        resetChecklistForm();
        if (updated.checklists?.length) void ensureRoutineRuns();
        toast.success("Routine item updated");
      }
    } catch {
      toast.error("Failed to update routine item");
    } finally {
      setChecklistLoading(false);
    }
  };

  const handleDeleteChecklistItem = async (id: string) => {
    setChecklistItems(prev => prev.filter(i => i._id !== id));
    try {
      const response = await fetch(`/api/checklist?id=${id}`, { method: "DELETE" });
      if (!response.ok) {
        void fetchChecklistItems();
        toast.error("Failed to delete routine item");
      }
    } catch {
      void fetchChecklistItems();
      toast.error("Failed to delete routine item");
    }
  };

  const openChecklistItemForEdit = (item: ChecklistItem) => {
    setEditingChecklistItem(item);
    setChecklistFormData({
      title: item.title,
      description: item.description ?? "",
      frequency: item.frequency,
      daysOfWeek: item.daysOfWeek ?? [],
      everyWeeks: item.everyWeeks ?? 1,
      weeksFrom: item.weeksFrom ?? "",
      carryOver: item.carryOver ?? null,
      checklists: item.checklists ?? [],
      startTime: item.startTime ?? "",
      dueTime: item.dueTime ?? "",
      season: item.season ?? null,
    });
    setShowChecklistForm(true);
  };

  // Maintenance item functions
  const fetchMaintenanceItems = async () => {
    try {
      // ?today lets the server roll weekday / seasonal items to the occurrence that applies now.
      const res = await fetch(`/api/maintenance?today=${format(new Date(), "yyyy-MM-dd")}`);
      if (res.ok) setMaintenanceItems(await res.json() as MaintenanceItem[]);
    } catch { /* silently fail */ }
  };

  const handleAddMaintenanceItem = async () => {
    if (!maintenanceFormData.title.trim()) return;
    // Empty: one interval from today, or the first weekday occurrence from today.
    const nextDue = maintenanceFormData.nextDueDate || (hasWeekdays(maintenanceFormData) ? todayStr : (() => {
      const d = new Date();
      d.setDate(d.getDate() + maintenanceFormData.intervalDays);
      return format(d, "yyyy-MM-dd");
    })());
    try {
      const res = await fetch("/api/maintenance", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: maintenanceFormData.title.trim(), description: maintenanceFormData.description.trim() || undefined, intervalDays: maintenanceFormData.intervalDays, nextDueDate: nextDue, checklists: maintenanceFormData.checklists, ...maintenanceScheduleBody(maintenanceFormData) }),
      });
      if (res.ok) {
        await fetchMaintenanceItems();
        if (maintenanceFormData.checklists.length) void ensureRoutineRuns();
        setMaintenanceFormData(EMPTY_MAINTENANCE_FORM);
        setShowMaintenanceForm(false);
      }
    } catch { /* silently fail */ }
  };

  const handleUpdateMaintenanceItem = async () => {
    if (!editingMaintenanceItem || !maintenanceFormData.title.trim()) return;
    try {
      const res = await fetch("/api/maintenance", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          _id: editingMaintenanceItem._id,
          title: maintenanceFormData.title.trim(),
          description: maintenanceFormData.description.trim() || null,
          intervalDays: maintenanceFormData.intervalDays,
          checklists: maintenanceFormData.checklists,
          ...maintenanceScheduleBody(maintenanceFormData),
          ...(maintenanceFormData.nextDueDate ? { nextDueDate: maintenanceFormData.nextDueDate } : {}),
        }),
      });
      if (res.ok) {
        await fetchMaintenanceItems();
        if (maintenanceFormData.checklists.length) void ensureRoutineRuns();
        setMaintenanceFormData(EMPTY_MAINTENANCE_FORM);
        setEditingMaintenanceItem(null);
        setShowMaintenanceForm(false);
      }
    } catch { /* silently fail */ }
  };

  const handleDeleteMaintenanceItem = async (id: string) => {
    setMaintenanceItems(prev => prev.filter(i => i._id !== id));
    try {
      const res = await fetch(`/api/maintenance?id=${id}`, { method: "DELETE" });
      if (!res.ok) void fetchMaintenanceItems();
    } catch { void fetchMaintenanceItems(); }
  };

  const handleMarkMaintenanceDone = async (id: string) => {
    const m = maintenanceItems.find(i => i._id === id);
    if (m && routineBlocked("maintenance", id, m.nextDueDate)) return;
    try {
      const res = await fetch("/api/maintenance", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ _id: id, today: todayStr }),
      });
      if (res.ok) {
        await fetchMaintenanceItems();
        if (tasks.some(t => t.routineRef?.kind === "maintenance" && t.routineRef.itemId === id)) void fetchTasks();
      } else {
        toast.error(((await res.json()) as { error?: string }).error ?? "Couldn't mark it done");
      }
    } catch { /* silently fail */ }
  };

  const resetMaintenanceForm = () => {
    setMaintenanceFormData(EMPTY_MAINTENANCE_FORM);
    setEditingMaintenanceItem(null);
    setShowMaintenanceForm(false);
  };

  // Goals functions
  const weekKeyOf = (d: Date) => format(startOfWeek(d, { weekStartsOn: 0 }), "yyyy-MM-dd");
  const monthKeyOf = (d: Date) => format(d, "yyyy-MM");
  const yearKeyOf = (d: Date) => format(d, "yyyy");
  const keyOfPeriod = (pt: GoalPeriodType, d: Date) =>
    pt === "week" ? weekKeyOf(d) : pt === "month" ? monthKeyOf(d) : yearKeyOf(d);
  const currentWeekKey = weekKeyOf(new Date());
  const currentMonthKey = monthKeyOf(new Date());
  const currentYearKey = yearKeyOf(new Date());
  // Custom goals aren't navigable by a single period; the panel lists them all.
  const isCustomPeriod = goalsPanelPeriodType === "custom";
  const goalsPanelKey = isCustomPeriod ? "" : keyOfPeriod(goalsPanelPeriodType, goalsPanelDate);
  const goalsPanelCurrentKey = isCustomPeriod ? "" : keyOfPeriod(goalsPanelPeriodType, new Date());
  const isViewingPastPeriod = !isCustomPeriod && goalsPanelKey < goalsPanelCurrentKey;

  // Goals whose period has already ended and that were never achieved. These are
  // easy to lose track of, since finding them otherwise means paging back
  // through each period one at a time.
  const pastUnfinishedGoals = goals
    .filter(g => g.status === "active")
    .filter(g => g.periodType === "custom"
      ? !!g.endDate && g.endDate < todayStr
      : g.periodKey < keyOfPeriod(g.periodType, new Date()))
    .sort((a, b) => (b.endDate ?? b.periodKey).localeCompare(a.endDate ?? a.periodKey));

  const currentWeekGoals = goals.filter(g => g.periodType === "week" && g.periodKey === currentWeekKey);
  const currentMonthGoals = goals.filter(g => g.periodType === "month" && g.periodKey === currentMonthKey);
  const currentYearGoals = goals.filter(g => g.periodType === "year" && g.periodKey === currentYearKey);
  const goalsPanelGoals = isCustomPeriod
    ? goals
        .filter(g => g.periodType === "custom")
        .sort((a, b) => (a.endDate ?? "").localeCompare(b.endDate ?? ""))
    : goals.filter(g => g.periodType === goalsPanelPeriodType && g.periodKey === goalsPanelKey);

  const goalsById = useMemo(() => new Map(goals.map(g => [g._id, g])), [goals]);

  const goalTaskCounts = useMemo(() => {
    const counts = new Map<string, { done: number; total: number }>();
    for (const task of tasks) {
      if (!task.goalId) continue;
      const entry = counts.get(task.goalId) ?? { done: 0, total: 0 };
      // A task with subtasks contributes its subtasks (the real unit of work);
      // a standalone task contributes itself. Keeps goal progress meaningful
      // when a goal is driven by one task's checklist.
      const subtaskCount = task.subtaskCount ?? 0;
      if (subtaskCount > 0) {
        entry.total += subtaskCount;
        entry.done += task.subtaskCompletedCount ?? 0;
      } else {
        entry.total += 1;
        if (task.status === "completed") entry.done += 1;
      }
      counts.set(task.goalId, entry);
    }
    return counts;
  }, [tasks]);

  // Goals selectable as the parent for the goal being added/edited in the panel.
  // Weekly goals link up to the month they fall in; monthly goals to their year.
  const parentGoalOptions = (() => {
    let candidates: Goal[] = [];
    if (goalsPanelPeriodType === "week") {
      const monthKey = goalsPanelKey.slice(0, 7);
      candidates = goals.filter(g => g.periodType === "month" && g.periodKey === monthKey && g.status === "active");
    } else if (goalsPanelPeriodType === "month") {
      const yearKey = goalsPanelKey.slice(0, 4);
      candidates = goals.filter(g => g.periodType === "year" && g.periodKey === yearKey && g.status === "active");
    } else {
      return [];
    }
    // Keep the currently-linked parent selectable when editing, even if achieved/dropped/other period
    if (editingGoal?.parentGoalId && !candidates.some(g => g._id === editingGoal.parentGoalId)) {
      const linked = goalsById.get(editingGoal.parentGoalId);
      if (linked) return [linked, ...candidates];
    }
    return candidates;
  })();
  const canLinkParent = goalsPanelPeriodType === "week" || goalsPanelPeriodType === "month";
  const parentLinkPlaceholder = goalsPanelPeriodType === "week"
    ? "Link to a monthly goal (optional)"
    : "Link to a yearly goal (optional)";

  const fetchGoals = async () => {
    try {
      const response = await fetch("/api/goals");
      if (response.ok) {
        const data = await response.json() as Goal[];
        setGoals(data);
      }
    } catch {
      // Silently fail
    }
  };

  const resetGoalForm = () => {
    setGoalFormData({ title: "", icon: "", note: "", parentGoalId: "", startDate: "", endDate: "" });
    setEditingGoal(null);
    setShowGoalForm(false);
  };

  // A custom goal's date range is valid when both dates are set and ordered
  const customRangeValid = !isCustomPeriod ||
    (!!goalFormData.startDate && !!goalFormData.endDate && goalFormData.endDate >= goalFormData.startDate);

  // Set a custom range starting today, ending `days` out (30/60/90 presets)
  const applyCustomPreset = (days: number) => {
    const today = new Date();
    setGoalFormData(p => ({
      ...p,
      startDate: format(today, "yyyy-MM-dd"),
      endDate: format(addDays(today, days), "yyyy-MM-dd"),
    }));
  };

  const handleAddGoal = async () => {
    if (!goalFormData.title.trim() || !customRangeValid) return;
    setGoalsLoading(true);
    try {
      const response = await fetch("/api/goals", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: goalFormData.title.trim(),
          icon: goalFormData.icon || undefined,
          note: goalFormData.note.trim() || undefined,
          periodType: goalsPanelPeriodType,
          periodKey: isCustomPeriod ? goalFormData.startDate : goalsPanelKey,
          startDate: isCustomPeriod ? goalFormData.startDate : undefined,
          endDate: isCustomPeriod ? goalFormData.endDate : undefined,
          parentGoalId: canLinkParent ? (goalFormData.parentGoalId || undefined) : undefined,
        }),
      });
      if (response.ok) {
        const newGoal = await response.json() as Goal;
        setGoals(prev => [...prev, newGoal]);
        resetGoalForm();
        toast.success("Goal added");
      } else {
        toast.error("Failed to add goal");
      }
    } catch {
      toast.error("Failed to add goal");
    } finally {
      setGoalsLoading(false);
    }
  };

  const handleUpdateGoal = async () => {
    if (!editingGoal || !goalFormData.title.trim() || !customRangeValid) return;
    setGoalsLoading(true);
    try {
      const response = await fetch("/api/goals", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          _id: editingGoal._id,
          title: goalFormData.title.trim(),
          icon: goalFormData.icon || null,
          note: goalFormData.note.trim() || null,
          ...(editingGoal.periodType === "week" || editingGoal.periodType === "month"
            ? { parentGoalId: goalFormData.parentGoalId || null }
            : {}),
          ...(editingGoal.periodType === "custom"
            ? { startDate: goalFormData.startDate, endDate: goalFormData.endDate }
            : {}),
        }),
      });
      if (response.ok) {
        const updated = await response.json() as Goal;
        setGoals(prev => prev.map(g => g._id === updated._id ? updated : g));
        resetGoalForm();
        toast.success("Goal updated");
      } else {
        toast.error("Failed to update goal");
      }
    } catch {
      toast.error("Failed to update goal");
    } finally {
      setGoalsLoading(false);
    }
  };

  const handleSetGoalStatus = async (goal: Goal, status: GoalStatus) => {
    // Optimistic update
    setGoals(prev => prev.map(g => g._id === goal._id ? { ...g, status } : g));
    if (status === "achieved") {
      playCompletionSound();
    } else if (goal.status === "achieved") {
      playUncompleteSound();
    }
    try {
      const response = await fetch("/api/goals", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ _id: goal._id, status }),
      });
      if (!response.ok) void fetchGoals();
    } catch {
      void fetchGoals();
    }
  };

  const handleToggleGoalAchieved = (goal: Goal) => {
    void handleSetGoalStatus(goal, goal.status === "achieved" ? "active" : "achieved");
  };

  const handleToggleGoalPinned = async (goal: Goal) => {
    const pinned = !goal.pinned;
    // Optimistic update
    setGoals(prev => prev.map(g => g._id === goal._id ? { ...g, pinned } : g));
    try {
      const response = await fetch("/api/goals", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ _id: goal._id, pinned }),
      });
      if (!response.ok) void fetchGoals();
    } catch {
      void fetchGoals();
    }
  };

  // Move a goal to a different period. Week/Month/Year target the current
  // period; Custom starts a 90-day window from today (editable afterward).
  const handleMoveGoal = async (goal: Goal, target: GoalPeriodType) => {
    if (goal.periodType === target && target !== "custom") return;
    const today = new Date();
    const targetKey = target === "week" ? currentWeekKey
      : target === "month" ? currentMonthKey
      : target === "year" ? currentYearKey
      : format(today, "yyyy-MM-dd");
    const startDate = target === "custom" ? format(today, "yyyy-MM-dd") : undefined;
    const endDate = target === "custom" ? format(addDays(today, 90), "yyyy-MM-dd") : undefined;
    const label = target === "week" ? "this week" : target === "month" ? "this month" : target === "year" ? "this year" : "Custom";
    // Optimistic: re-file the goal and detach any children that linked to it.
    setGoals(prev => prev.map(g => {
      if (g._id === goal._id) return { ...g, periodType: target, periodKey: targetKey, startDate, endDate, parentGoalId: undefined };
      if (g.parentGoalId === goal._id) return { ...g, parentGoalId: undefined };
      return g;
    }));
    try {
      const response = await fetch("/api/goals", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ _id: goal._id, periodType: target, periodKey: targetKey, ...(target === "custom" ? { startDate, endDate } : {}) }),
      });
      if (response.ok) {
        const updated = await response.json() as Goal;
        setGoals(prev => prev.map(g => g._id === updated._id ? updated : g));
        toast.success(`Moved to ${label}`);
      } else {
        void fetchGoals();
        toast.error("Failed to move goal");
      }
    } catch {
      void fetchGoals();
      toast.error("Failed to move goal");
    }
  };

  const handleDeleteGoal = async (id: string) => {
    // Optimistic: mirror the server-side cascade locally
    setGoals(prev => prev
      .filter(g => g._id !== id)
      .map(g => g.parentGoalId === id ? { ...g, parentGoalId: undefined } : g)
    );
    setTasks(prev => prev.map(t => t.goalId === id ? { ...t, goalId: undefined } : t));
    if (editingGoal?._id === id) resetGoalForm();
    try {
      const response = await fetch(`/api/goals?id=${id}`, { method: "DELETE" });
      if (!response.ok) {
        void fetchGoals();
        void fetchTasks();
        toast.error("Failed to delete goal");
      }
    } catch {
      void fetchGoals();
      void fetchTasks();
      toast.error("Failed to delete goal");
    }
  };

  const handleCopyGoalToCurrentPeriod = async (goal: Goal) => {
    // A custom goal has no "current period" to land in, so it gets a fresh
    // window of the same length starting today.
    let customRange: { startDate: string; endDate: string } | undefined;
    if (goal.periodType === "custom") {
      const days = goal.startDate && goal.endDate
        ? Math.max(1, Math.round((new Date(goal.endDate).getTime() - new Date(goal.startDate).getTime()) / 86400000))
        : 90;
      const today = new Date();
      customRange = {
        startDate: format(today, "yyyy-MM-dd"),
        endDate: format(addDays(today, days), "yyyy-MM-dd"),
      };
    }
    const targetKey = goal.periodType === "week" ? currentWeekKey
      : goal.periodType === "month" ? currentMonthKey
      : goal.periodType === "custom" ? (customRange?.startDate ?? "")
      : currentYearKey;
    // Keep the parent link only if the parent belongs to the current parent period
    const parent = goal.parentGoalId ? goalsById.get(goal.parentGoalId) : undefined;
    const parentCurrentKey = goal.periodType === "week" ? currentMonthKey : currentYearKey;
    const keepParent = parent && parent.periodKey === parentCurrentKey;
    try {
      const response = await fetch("/api/goals", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: goal.title,
          icon: goal.icon,
          note: goal.note,
          periodType: goal.periodType,
          periodKey: targetKey,
          ...(customRange ?? {}),
          parentGoalId: keepParent ? goal.parentGoalId : undefined,
        }),
      });
      if (response.ok) {
        const newGoal = await response.json() as Goal;
        setGoals(prev => [...prev, newGoal]);
        const label = goal.periodType === "week" ? "this week"
          : goal.periodType === "month" ? "this month"
          : goal.periodType === "custom" ? "a new window"
          : "this year";
        toast.success(`Brought forward to ${label}`);
      } else {
        toast.error("Failed to copy goal");
      }
    } catch {
      toast.error("Failed to copy goal");
    }
  };

  const openGoalForEdit = (goal: Goal) => {
    setEditingGoal(goal);
    setGoalFormData({
      title: goal.title,
      icon: goal.icon ?? "",
      note: goal.note ?? "",
      parentGoalId: goal.parentGoalId ?? "",
      startDate: goal.startDate ?? "",
      endDate: goal.endDate ?? "",
    });
    setShowGoalForm(true);
  };

  const navigateGoalsPeriod = (direction: "prev" | "next") => {
    resetGoalForm();
    setGoalsPanelDate(d => {
      if (goalsPanelPeriodType === "week") {
        return direction === "prev" ? subWeeks(d, 1) : addWeeks(d, 1);
      }
      if (goalsPanelPeriodType === "month") {
        return direction === "prev" ? subMonths(d, 1) : addMonths(d, 1);
      }
      return direction === "prev" ? subYears(d, 1) : addYears(d, 1);
    });
  };

  // Compact goal row used in the "This Week / This Month" strip
  // Label for a goal option in the task-form selects, with period context for stale goals
  const goalOptionLabel = (goal: Goal) => {
    if (goal.periodType === "week" && goal.periodKey === currentWeekKey) return goal.title;
    if (goal.periodType === "month" && goal.periodKey === currentMonthKey) return goal.title;
    if (goal.periodType === "year" && goal.periodKey === currentYearKey) return goal.title;
    if (goal.periodType === "week") {
      const [y = 0, m = 1, d = 1] = goal.periodKey.split("-").map(Number);
      return `${goal.title} (week of ${format(new Date(y, m - 1, d), "MMM d")})`;
    }
    if (goal.periodType === "month") {
      const [y = 0, m = 1] = goal.periodKey.split("-").map(Number);
      return `${goal.title} (${format(new Date(y, m - 1, 1), "MMMM yyyy")})`;
    }
    if (goal.periodType === "year") {
      return `${goal.title} (${goal.periodKey})`;
    }
    // custom
    if (goal.startDate && goal.endDate) {
      return `${goal.title} (${format(new Date(goal.startDate), "MMM d")} – ${format(new Date(goal.endDate), "MMM d")})`;
    }
    return goal.title;
  };

  // Options for the "Goal (optional)" select in both task forms. Active goals of the
  // current periods are always offered; a linked goal outside those (past period,
  // achieved/dropped) stays selectable so editing never silently drops the link.
  const renderGoalSelectOptions = (selectedGoalId: string) => {
    const today = format(new Date(), "yyyy-MM-dd");
    const weekOptions = currentWeekGoals.filter(g => g.status === "active");
    const monthOptions = currentMonthGoals.filter(g => g.status === "active");
    const yearOptions = currentYearGoals.filter(g => g.status === "active");
    // Custom goals whose range is currently active
    const customOptions = goals.filter(g =>
      g.periodType === "custom" && g.status === "active" &&
      (g.startDate ?? "") <= today && (g.endDate ?? "") >= today);
    const selected = selectedGoalId ? goalsById.get(selectedGoalId) : undefined;
    const selectedIsListed = !!selected &&
      [weekOptions, monthOptions, yearOptions, customOptions].some(list => list.some(g => g._id === selected._id));
    return (
      <>
        <option value="">No goal</option>
        {selected && !selectedIsListed && (
          <option value={selected._id}>{goalOptionLabel(selected)}</option>
        )}
        {weekOptions.length > 0 && (
          <optgroup label="This Week">
            {weekOptions.map(g => (
              <option key={g._id} value={g._id}>{g.title}</option>
            ))}
          </optgroup>
        )}
        {monthOptions.length > 0 && (
          <optgroup label="This Month">
            {monthOptions.map(g => (
              <option key={g._id} value={g._id}>{g.title}</option>
            ))}
          </optgroup>
        )}
        {yearOptions.length > 0 && (
          <optgroup label="This Year">
            {yearOptions.map(g => (
              <option key={g._id} value={g._id}>{g.title}</option>
            ))}
          </optgroup>
        )}
        {customOptions.length > 0 && (
          <optgroup label="Custom">
            {customOptions.map(g => (
              <option key={g._id} value={g._id}>{goalOptionLabel(g)}</option>
            ))}
          </optgroup>
        )}
      </>
    );
  };

  // Payments due (external finance API, grouped by account). The date is a
  // local calendar string end to end — it is never turned into a Date and back,
  // so no timezone conversion can shift the day the user asked for.
  const fetchPaymentsDue = async (date: string) => {
    setPaymentsError(false);
    try {
      const res = await fetch(`/api/payments?date=${date}`);
      if (res.ok) {
        setPaymentsData(await res.json() as PaymentsDueData);
      } else {
        setPaymentsError(true);
      }
    } catch {
      setPaymentsError(true);
    }
  };

  // Paid state is per-day and local-only until the finance API supports
  // write-back. It keys off the day being viewed, so ticking something off
  // while browsing another date can't land on today's list.
  const paidPaymentsStorageKey = () => `eisenq-payments-paid-${paymentsDate}`;

  const togglePaymentAccountPaid = (accountId: string) => {
    const wasPaid = paidPaymentAccounts.has(accountId);
    if (wasPaid) {
      playUncompleteSound();
    } else {
      playCompletionSound();
    }
    const next = new Set(paidPaymentAccounts);
    if (wasPaid) {
      next.delete(accountId);
    } else {
      next.add(accountId);
    }
    setPaidPaymentAccounts(next);
    try {
      localStorage.setItem(paidPaymentsStorageKey(), JSON.stringify([...next]));
    } catch { /* ignore */ }
  };

  const togglePaymentAccountExpanded = (accountId: string) => {
    setExpandedPaymentAccounts(prev => {
      const next = new Set(prev);
      if (next.has(accountId)) {
        next.delete(accountId);
      } else {
        next.add(accountId);
      }
      return next;
    });
  };

  const handleAddTask = async () => {
    try {
      setTaskOperationLoading(prev => ({ ...prev, addTask: true }));
      setQuadrantLoading(prev => ({ ...prev, [formData.quadrant]: true }));

      // Convert date and time to ISO datetime if provided
      let dueDateValue: string | undefined = undefined;
      if (formData.dueDate) {
        const dateParts = formData.dueDate.split('-').map(Number);
        const timeParts = formData.dueTime.split(':').map(Number);
        const year = dateParts[0] ?? 2025;
        const month = dateParts[1] ?? 1;
        const day = dateParts[2] ?? 1;
        const hours = timeParts[0] ?? 12;
        const minutes = timeParts[1] ?? 0;

        const newDate = new Date(year, month - 1, day, hours, minutes, 0, 0);
        dueDateValue = newDate.toISOString();
      }

      const response = await fetch("/api/tasks", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: formData.title,
          description: formData.description,
          quadrant: formData.quadrant,
          priority: formData.quadrant === "urgent-important" ? "high" : formData.priority,
          dueDate: dueDateValue,
          duration: formData.duration || undefined,
          goalId: formData.goalId || undefined
        })
      });

      if (response.ok) {
        const newTask = await response.json() as Task;
        setTasks(prev => [...prev, newTask]);
        closeModal();
        toast.success("Task added successfully!");
      } else {
        toast.error("Failed to add task");
      }
    } catch {
      toast.error("Error adding task");
    } finally {
      setTaskOperationLoading(prev => ({ ...prev, addTask: false }));
      setQuadrantLoading(prev => ({ ...prev, [formData.quadrant]: false }));
    }
  };

  const handleQuickAddTask = async (quadrant: TaskQuadrant, title: string) => {
    if (!title.trim()) return;
    
    try {
      setTaskOperationLoading(prev => ({ ...prev, [`quickAdd-${quadrant}`]: true }));
      setQuadrantLoading(prev => ({ ...prev, [quadrant]: true }));
      
      const response = await fetch("/api/tasks", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: title.trim(),
          quadrant,
          priority: quadrant === "urgent-important" ? "high" : "medium",
          status: "pending"
        })
      });
      
      if (response.ok) {
        const newTask = await response.json() as Task;
        setTasks(prev => [...prev, newTask]);
        setQuickTaskInputs(prev => ({ ...prev, [quadrant]: "" }));
        toast.success("Task added!");
      } else {
        toast.error("Failed to add task");
      }
    } catch {
      toast.error("Error adding task");
    } finally {
      setTaskOperationLoading(prev => ({ ...prev, [`quickAdd-${quadrant}`]: false }));
      setQuadrantLoading(prev => ({ ...prev, [quadrant]: false }));
    }
  };

  // Returns the saved task (or null on failure). `silent` skips the "updated"
  // toast, for callers that follow the save with their own action.
  const handleUpdateTask = async (opts: { silent?: boolean } = {}): Promise<Task | null> => {
    if (!editingTask) return null;

    // Save returns the full task document and the client replaces state with it,
    // so any tick still in the debounce window would be silently discarded.
    await flushAllStepOps();

    try {
      setTaskOperationLoading(prev => ({ ...prev, updateTask: true }));
      // Set loading for both old and new quadrants if they differ
      setQuadrantLoading(prev => ({ 
        ...prev, 
        [editingTask.quadrant]: true,
        [formData.quadrant]: true 
      }));
      
      // Convert date and time to ISO datetime if provided, or null to clear
      let dueDateValue: string | null = null;
      if (formData.dueDate) {
        // Parse the date string parts to avoid timezone issues
        const dateParts = formData.dueDate.split('-').map(Number);
        const timeParts = formData.dueTime.split(':').map(Number);
        const year = dateParts[0] ?? 2025;
        const month = dateParts[1] ?? 1;
        const day = dateParts[2] ?? 1;
        const hours = timeParts[0] ?? 12;
        const minutes = timeParts[1] ?? 0;

        // Create date in local timezone with the specified time
        const newDate = new Date(year, month - 1, day, hours, minutes, 0, 0);
        dueDateValue = newDate.toISOString();
      }

      const response = await fetch("/api/tasks", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          _id: editingTask._id,
          title: formData.title,
          description: formData.description,
          quadrant: formData.quadrant,
          priority: formData.quadrant === "urgent-important" ? "high" : formData.priority,
          dueDate: dueDateValue,
          duration: formData.duration || null,
          goalId: formData.goalId || null,
          linkedParentId: formData.linkedParentId || null
        })
      });

      if (response.ok) {
        const updatedTask = await response.json() as Task;
        const linkChanged = (editingTask.linkedParentId ?? "") !== (formData.linkedParentId || "");
        // Preserve subtask counts - use current subtasks array as source of truth
        // since editingTask might have stale values due to closure
        setTasks(prev => {
          const existingTask = prev.find(t => t._id === updatedTask._id);
          return prev.map(task =>
            task._id === updatedTask._id
              ? {
                  ...updatedTask,
                  subtaskCount: existingTask?.subtaskCount ?? 0,
                  subtaskCompletedCount: existingTask?.subtaskCompletedCount ?? 0
                }
              : task
          );
        });
        // A changed soft-link shifts another task's subtask counts; reconcile from server.
        if (linkChanged) void fetchTasks();
        closeModal();
        if (!opts.silent) toast.success("Task updated successfully!");
        return updatedTask;
      } else {
        toast.error("Failed to update task");
      }
    } catch {
      toast.error("Error updating task");
    } finally {
      setTaskOperationLoading(prev => ({ ...prev, updateTask: false }));
      setQuadrantLoading(prev => ({ 
        ...prev, 
        [editingTask.quadrant]: false,
        [formData.quadrant]: false 
      }));
    }
    return null;
  };

  // "Mark done" / "Reopen" from the task editor: saves any edits first, so
  // nothing typed is lost, then completes through the same path as the row's
  // circle (checklist gate, auto-archive, sounds). The gate is checked before
  // saving, and said out loud: the row hint isn't visible behind the editor.
  const handleCompleteFromEditor = async () => {
    if (!editingTask) return;
    const current = tasks.find(t => t._id === editingTask._id) ?? editingTask;
    if (current.status !== "completed") {
      const gate = checklistGate(current);
      if (gate) {
        toast.error(`${gate.remaining} required step${gate.remaining === 1 ? "" : "s"} left on ${gate.name}`);
        playUncompleteSound();
        return;
      }
    }
    const saved = await handleUpdateTask({ silent: true });
    if (saved) await handleToggleComplete({ ...current, ...saved });
  };

  // Export the task being edited to a calendar provider / .ics, using its due
  // date + time and duration (defaults to 30 min).
  const exportEditingTaskToCalendar = (provider: Parameters<typeof addToCalendar>[1]) => {
    if (!formData.dueDate) return;
    const [y, m, d] = formData.dueDate.split("-").map(Number);
    const [hh, mm] = (formData.dueTime || "09:00").split(":").map(Number);
    const startDate = new Date(y ?? 1970, (m ?? 1) - 1, d ?? 1, hh ?? 9, mm ?? 0);
    const durationMin = (typeof formData.duration === "number" ? formData.duration : 0) || 30;
    const endDate = new Date(startDate.getTime() + durationMin * 60 * 1000);
    addToCalendar({ title: formData.title, description: formData.description, startDate, endDate }, provider);
  };

  // Archive a task: it leaves the matrix but is kept until deleted from settings.
  const handleArchiveTask = async (task: Task, opts?: { silent?: boolean }) => {
    setTasks(prev => prev.filter(t => t._id !== task._id));
    try {
      const res = await fetch("/api/tasks", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ _id: task._id, archived: true }),
      });
      if (!res.ok) {
        void fetchTasks();
        toast.error("Failed to archive task");
      } else if (!opts?.silent) {
        toast.success("Task archived");
      }
    } catch {
      void fetchTasks();
      toast.error("Failed to archive task");
    }
  };

  const fetchArchivedTasks = async () => {
    try {
      const res = await fetch("/api/tasks/archived");
      if (res.ok) setArchivedTasks(await res.json() as Task[]);
    } catch { /* non-critical */ }
  };

  // Put an archived task back into its quadrant.
  const handleRestoreTask = async (task: Task) => {
    setArchivedTasks(prev => prev.filter(t => t._id !== task._id));
    try {
      const res = await fetch("/api/tasks", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ _id: task._id, archived: false }),
      });
      if (res.ok) {
        void fetchTasks();
        toast.success("Task restored");
      } else {
        void fetchArchivedTasks();
        toast.error("Failed to restore task");
      }
    } catch {
      void fetchArchivedTasks();
      toast.error("Failed to restore task");
    }
  };

  const handleDeleteArchivedTasks = async () => {
    try {
      const res = await fetch("/api/tasks/archived", { method: "DELETE" });
      if (res.ok) {
        const { deleted } = await res.json() as { deleted: number };
        setArchivedTasks([]);
        toast.success(deleted === 1 ? "1 archived task deleted" : `${deleted} archived tasks deleted`);
      } else {
        toast.error("Failed to delete archived tasks");
      }
    } catch {
      toast.error("Failed to delete archived tasks");
    }
  };

  // Delete the task being edited (its subtasks cascade server-side).
  const handleDeleteTask = async (task: Task) => {
    setTasks(prev => prev.filter(t => t._id !== task._id));
    closeModal();
    try {
      const res = await fetch(`/api/tasks?id=${task._id}`, { method: "DELETE" });
      if (res.ok) {
        toast.success("Task deleted");
      } else {
        void fetchTasks();
        toast.error("Failed to delete task");
      }
    } catch {
      void fetchTasks();
      toast.error("Failed to delete task");
    }
  };

  // ===== Attached checklists =====
  // Instances live on the task, so there are exactly two stores to keep in step:
  // `tasks` and the `editingTask` snapshot the modal holds. Everything goes
  // through here. `fn` MUST be pure — it runs once per store, and an impure one
  // diverges them in a way that only shows after closing and reopening the modal.
  const applyTaskChecklists = useCallback((taskId: string, fn: (lists: TaskChecklist[]) => TaskChecklist[]) => {
    setTasks(prev => prev.map(t => (t._id === taskId ? { ...t, checklists: fn(t.checklists ?? []) } : t)));
    setEditingTask(prev => (prev && prev._id === taskId ? { ...prev, checklists: fn(prev.checklists ?? []) } : prev));
  }, []);

  const mapChecklist = (checklistId: string, f: (c: TaskChecklist) => TaskChecklist) =>
    (lists: TaskChecklist[]) => lists.map(c => (c.id === checklistId ? f(c) : c));

  /** Required steps outstanding on any checklist that opted into gating, or null. Optional steps never block. */
  const checklistGate = (task: Task): { remaining: number; name: string; checklistId: string } | null => {
    let remaining = 0;
    let name = "";
    let checklistId = "";
    for (const c of task.checklists ?? []) {
      if (!c.blockCompletion) continue;
      const left = requiredStepsLeft(c.steps);
      if (left > 0) {
        if (remaining === 0) { name = c.name; checklistId = c.id; }
        remaining += left;
      }
    }
    return remaining > 0 ? { remaining, name, checklistId } : null;
  };

  // Ticking is the highest-frequency write in the feature, so a run of ticks is
  // coalesced into one request rather than one per step.
  const flushStepOps = useCallback(async (key: string) => {
    const entry = pendingStepOps.current.get(key);
    if (!entry) return;
    pendingStepOps.current.delete(key);
    const timer = stepFlushTimers.current.get(key);
    if (timer) { clearTimeout(timer); stepFlushTimers.current.delete(key); }

    try {
      const res = await fetch(`/api/tasks/${entry.taskId}/checklists/${entry.checklistId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          op: "setSteps",
          steps: [...entry.steps].map(([id, done]) => ({ id, done })),
        }),
      });
      if (!res.ok) throw new Error("save failed");
    } catch {
      // Revert to the state before this batch, not before the last tick.
      applyTaskChecklists(entry.taskId, mapChecklist(entry.checklistId, c => ({ ...c, steps: entry.snapshot })));
      toast.error("Couldn't save checklist progress");
    }
  }, [applyTaskChecklists]);

  const flushAllStepOps = useCallback(async () => {
    await Promise.all([...pendingStepOps.current.keys()].map(k => flushStepOps(k)));
  }, [flushStepOps]);

  const handleToggleChecklistStep = (taskId: string, checklist: TaskChecklist, stepId: string) => {
    const step = checklist.steps.find(s => s.id === stepId);
    if (!step) return;
    // A step added moments ago has not been given its real id yet; ticking it
    // would queue a write against an id the server has never seen.
    if (step.id.startsWith("tmp-")) return;
    const next = !step.done;
    if (next) playCompletionSound(); else playUncompleteSound();

    const nowIso = new Date().toISOString();
    applyTaskChecklists(taskId, mapChecklist(checklist.id, c => ({
      ...c,
      steps: c.steps.map(x => (x.id === stepId ? { ...x, done: next, doneAt: next ? nowIso : undefined } : x)),
    })));

    const key = `${taskId}:${checklist.id}`;
    let entry = pendingStepOps.current.get(key);
    if (!entry) {
      // Snapshot once per batch — a per-tick snapshot reverts to a mid-batch state.
      entry = { taskId, checklistId: checklist.id, steps: new Map(), snapshot: checklist.steps };
      pendingStepOps.current.set(key, entry);
    }
    entry.steps.set(stepId, next);

    const existing = stepFlushTimers.current.get(key);
    if (existing) clearTimeout(existing);
    stepFlushTimers.current.set(key, setTimeout(() => void flushStepOps(key), 600));
  };

  const handleAttachChecklist = async (taskId: string, sourceId: string) => {
    setAttachBusyId(sourceId);
    try {
      const res = await fetch(`/api/tasks/${taskId}/checklists`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sourceId }),
      });
      const data = (await res.json()) as { checklist?: TaskChecklist; error?: string };
      if (!res.ok || !data.checklist) {
        toast.error(data.error ?? "Couldn't attach that checklist");
        return;
      }
      const attached = data.checklist;
      // Not optimistic: step ids are minted server-side by the deep copy.
      applyTaskChecklists(taskId, lists => [...lists, attached]);
      setExpandedTaskChecklistIds(prev => new Set(prev).add(attached.id));
      setAttachPickerOpen(false);
      setAttachSearch("");
      setMyndlistFetchedAt(0); // usage counts moved
    } catch {
      toast.error("Couldn't attach that checklist");
    } finally {
      setAttachBusyId(null);
    }
  };

  const handleDetachChecklist = async (taskId: string, checklistId: string) => {
    const removed = (editingTask?.checklists ?? []).find(c => c.id === checklistId);
    applyTaskChecklists(taskId, lists => lists.filter(c => c.id !== checklistId));
    try {
      const res = await fetch(`/api/tasks/${taskId}/checklists/${checklistId}`, { method: "DELETE" });
      if (!res.ok) throw new Error("detach failed");
      setMyndlistFetchedAt(0);
    } catch {
      // Put it back where it was rather than refetching — fetchTasks() sets the
      // loading flag and flashes the whole matrix to skeletons.
      if (removed) {
        applyTaskChecklists(taskId, lists => {
          const next = [...lists];
          next.splice(Math.min(removed.order, next.length), 0, removed);
          return next;
        });
      }
      toast.error("Couldn't detach that checklist");
    }
  };

  const patchChecklist = async (taskId: string, checklistId: string, body: Record<string, unknown>) => {
    const res = await fetch(`/api/tasks/${taskId}/checklists/${checklistId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!res.ok) throw new Error("patch failed");
    return (await res.json()) as { checklist: TaskChecklist };
  };

  const handleAddChecklistStep = async (taskId: string, checklistId: string, text: string) => {
    const trimmed = text.trim();
    if (!trimmed) return;
    const tempId = `tmp-${Date.now()}`;
    applyTaskChecklists(taskId, mapChecklist(checklistId, c => ({
      ...c,
      steps: [...c.steps, { id: tempId, text: trimmed, order: c.steps.length, done: false }],
    })));
    setNewChecklistStep(prev => ({ ...prev, [checklistId]: "" }));
    try {
      const { checklist } = await patchChecklist(taskId, checklistId, { op: "addStep", text: trimmed });
      // Swap in the server's copy so the real step id lands before it can be ticked.
      applyTaskChecklists(taskId, mapChecklist(checklistId, () => checklist));
    } catch {
      applyTaskChecklists(taskId, mapChecklist(checklistId, c => ({ ...c, steps: c.steps.filter(x => x.id !== tempId) })));
      toast.error("Couldn't add that step");
    }
  };

  const handleRemoveChecklistStep = async (taskId: string, checklistId: string, stepId: string) => {
    const before = (editingTask?.checklists ?? []).find(c => c.id === checklistId)?.steps;
    applyTaskChecklists(taskId, mapChecklist(checklistId, c => ({ ...c, steps: c.steps.filter(x => x.id !== stepId) })));
    try {
      await patchChecklist(taskId, checklistId, { op: "removeStep", stepId });
    } catch {
      if (before) applyTaskChecklists(taskId, mapChecklist(checklistId, c => ({ ...c, steps: before })));
      toast.error("Couldn't remove that step");
    }
  };

  const handleToggleStepOptional = async (taskId: string, checklistId: string, stepId: string) => {
    if (stepId.startsWith("tmp-")) return;
    const before = (editingTask?.checklists ?? []).find(c => c.id === checklistId)?.steps;
    const step = before?.find(s => s.id === stepId);
    if (!step) return;
    const optional = !step.optional;
    applyTaskChecklists(taskId, mapChecklist(checklistId, c => ({
      ...c, steps: c.steps.map(x => (x.id === stepId ? { ...x, optional } : x)),
    })));
    try {
      await patchChecklist(taskId, checklistId, { op: "setOptional", stepId, optional });
    } catch {
      if (before) applyTaskChecklists(taskId, mapChecklist(checklistId, c => ({ ...c, steps: before })));
      toast.error("Couldn't change that step");
    }
  };

  const handleResetChecklist = async (taskId: string, checklistId: string) => {
    // Drop any pending batch first, or the in-flight write re-ticks what we reset.
    const key = `${taskId}:${checklistId}`;
    const timer = stepFlushTimers.current.get(key);
    if (timer) clearTimeout(timer);
    stepFlushTimers.current.delete(key);
    pendingStepOps.current.delete(key);

    const before = (editingTask?.checklists ?? []).find(c => c.id === checklistId)?.steps;
    applyTaskChecklists(taskId, mapChecklist(checklistId, c => ({
      ...c, steps: c.steps.map(x => ({ ...x, done: false, doneAt: undefined })),
    })));
    try {
      await patchChecklist(taskId, checklistId, { op: "reset" });
    } catch {
      if (before) applyTaskChecklists(taskId, mapChecklist(checklistId, c => ({ ...c, steps: before })));
      toast.error("Couldn't reset that checklist");
    }
  };

  const handlePushChecklistToTemplate = async (taskId: string, checklistId: string) => {
    try {
      await flushAllStepOps();
      await patchChecklist(taskId, checklistId, { op: "pushToTemplate" });
      setMyndlistFetchedAt(0);
      toast.success("Saved to your checklist library");
    } catch {
      toast.error("Couldn't save those changes to the library");
    }
  };

  const handleToggleComplete = async (task: Task) => {
    // Only completing is gated. Un-completing must never be blocked, or a gated
    // task completed by another path would be stuck completed forever.
    if (task.status !== "completed") {
      const gate = checklistGate(task);
      if (gate) {
        setGateHintTaskId(task._id);
        setTimeout(() => setGateHintTaskId(prev => (prev === task._id ? null : prev)), 4000);
        playUncompleteSound();
        return;
      }
    }
    // A tick still sitting in the debounce would be clobbered by the full task
    // document this PUT returns, so land it first.
    await flushAllStepOps();
    try {
      setTaskOperationLoading(prev => ({ ...prev, [`toggle-${task._id}`]: true }));
      setQuadrantLoading(prev => ({ ...prev, [task.quadrant]: true }));
      
      const newStatus = task.status === "completed" ? "pending" : "completed";
      
      const response = await fetch("/api/tasks", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          _id: task._id,
          status: newStatus,
          completedAt: task.status === "completed" ? null : new Date().toISOString()
        })
      });
      
      if (response.ok) {
        const updatedTask = await response.json() as Task;
        // If this task is soft-linked under a parent, keep that parent's completed
        // count in step so goal progress and the parent's checklist stay accurate.
        const delta = task.status === "completed" ? -1 : 1;
        setTasks(prev => prev.map(t => {
          if (t._id === task._id) return updatedTask;
          if (task.linkedParentId && t._id === task.linkedParentId) {
            return { ...t, subtaskCompletedCount: Math.max(0, (t.subtaskCompletedCount ?? 0) + delta) };
          }
          return t;
        }));

        if (task.status === "completed") {
          toast.success("Task marked as pending");
          playUncompleteSound();
        } else {
          toast.success(autoArchiveCompleted ? "Task completed — archived 🎉" : "Task completed! 🎉");
          playCompletionSound();
          // With auto-archive on, a completed task leaves the board immediately
          // instead of sitting crossed off at the bottom.
          if (autoArchiveCompleted) void handleArchiveTask({ ...task, status: "completed" }, { silent: true });
        }
        // The routine item it was scheduled from was ticked on the server too.
        if (task.routineRef) {
          void fetchChecklistItems();
          void fetchMaintenanceItems();
        }
      } else {
        toast.error("Failed to update task");
      }
    } catch {
      toast.error("Error updating task");
    } finally {
      setTaskOperationLoading(prev => ({ ...prev, [`toggle-${task._id}`]: false }));
      setQuadrantLoading(prev => ({ ...prev, [task.quadrant]: false }));
    }
  };

  // Subtask handlers
  const handleAddSubtask = async () => {
    if (!editingTask || !newSubtaskTitle.trim()) return;

    try {
      const response = await fetch("/api/tasks", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: newSubtaskTitle.trim(),
          parentTaskId: editingTask._id,
          quadrant: editingTask.quadrant,
          priority: "medium",
        })
      });

      if (response.ok) {
        const newSubtask = await response.json() as Task;
        setSubtasks(prev => [...prev, newSubtask]);
        setNewSubtaskTitle("");

        // Update parent task's subtask count in local state
        setTasks(prev => prev.map(t =>
          t._id === editingTask._id
            ? {
                ...t,
                subtaskCount: (t.subtaskCount ?? 0) + 1,
                subtaskCompletedCount: t.subtaskCompletedCount ?? 0
              }
            : t
        ));
        // Also update editingTask
        setEditingTask(prev => prev ? {
          ...prev,
          subtaskCount: (prev.subtaskCount ?? 0) + 1,
          subtaskCompletedCount: prev.subtaskCompletedCount ?? 0
        } : null);

        toast.success("Subtask added");
      } else {
        toast.error("Failed to add subtask");
      }
    } catch {
      toast.error("Error adding subtask");
    }
  };

  const handleToggleSubtaskComplete = async (subtask: Task) => {
    const newStatus = subtask.status === "completed" ? "pending" : "completed";

    try {
      const response = await fetch("/api/tasks", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          _id: subtask._id,
          status: newStatus,
        })
      });

      if (response.ok) {
        const updatedSubtask = await response.json() as Task;
        setSubtasks(prev => prev.map(s =>
          s._id === subtask._id ? updatedSubtask : s
        ));

        // Calculate new completed count
        const newCompletedCount = subtasks.filter(s =>
          s._id === subtask._id ? newStatus === "completed" : s.status === "completed"
        ).length;

        // Update parent's completed count, and — for a soft-linked task that also
        // lives in the matrix — its own status so both views stay in sync.
        setTasks(prev => prev.map(t => {
          if (t._id === editingTask?._id) return { ...t, subtaskCompletedCount: newCompletedCount };
          if (t._id === subtask._id) return { ...t, status: newStatus };
          return t;
        }));
        setEditingTask(prev => prev ? {
          ...prev,
          subtaskCompletedCount: newCompletedCount
        } : null);

        // Check if all subtasks are now complete - prompt to complete parent
        const allComplete = subtasks.every(s =>
          s._id === subtask._id ? newStatus === "completed" : s.status === "completed"
        );

        if (allComplete && editingTask?.status !== "completed" && subtasks.length > 0 && !(editingTask && checklistGate(editingTask))) {
          toast((t) => (
            <div className="flex items-center gap-3">
              <span>All subtasks complete! Complete parent task?</span>
              <button
                onClick={() => {
                  void handleCompleteParentTask();
                  toast.dismiss(t.id);
                }}
                className="px-3 py-1 bg-green-600 text-white rounded text-sm"
              >
                Yes
              </button>
              <button
                onClick={() => toast.dismiss(t.id)}
                className="px-3 py-1 bg-gray-600 text-white rounded text-sm"
              >
                No
              </button>
            </div>
          ), { duration: 10000 });
        }
      }
    } catch {
      toast.error("Failed to update subtask");
    }
  };

  const handleDeleteSubtask = async (subtaskId: string) => {
    try {
      const response = await fetch(`/api/tasks?id=${subtaskId}`, {
        method: "DELETE"
      });

      if (response.ok) {
        const deletedSubtask = subtasks.find(s => s._id === subtaskId);
        setSubtasks(prev => prev.filter(s => s._id !== subtaskId));

        // Update parent task counts
        setTasks(prev => prev.map(t =>
          t._id === editingTask?._id
            ? {
                ...t,
                subtaskCount: Math.max(0, (t.subtaskCount ?? 1) - 1),
                subtaskCompletedCount: deletedSubtask?.status === "completed"
                  ? Math.max(0, (t.subtaskCompletedCount ?? 1) - 1)
                  : t.subtaskCompletedCount
              }
            : t
        ));
        setEditingTask(prev => prev ? {
          ...prev,
          subtaskCount: Math.max(0, (prev.subtaskCount ?? 1) - 1),
          subtaskCompletedCount: deletedSubtask?.status === "completed"
            ? Math.max(0, (prev.subtaskCompletedCount ?? 1) - 1)
            : prev.subtaskCompletedCount
        } : null);

        toast.success("Subtask deleted");
      }
    } catch {
      toast.error("Failed to delete subtask");
    }
  };

  // Remove a soft-linked task from this parent's checklist without deleting it —
  // it stays a top-level task in the matrix.
  const handleUnlinkSubtask = async (subtask: Task) => {
    const wasCompleted = subtask.status === "completed";
    setSubtasks(prev => prev.filter(s => s._id !== subtask._id));
    setTasks(prev => prev.map(t => {
      if (t._id === subtask._id) return { ...t, linkedParentId: undefined };
      if (t._id === editingTask?._id) {
        return {
          ...t,
          subtaskCount: Math.max(0, (t.subtaskCount ?? 1) - 1),
          subtaskCompletedCount: wasCompleted ? Math.max(0, (t.subtaskCompletedCount ?? 1) - 1) : t.subtaskCompletedCount,
        };
      }
      return t;
    }));
    setEditingTask(prev => prev ? {
      ...prev,
      subtaskCount: Math.max(0, (prev.subtaskCount ?? 1) - 1),
      subtaskCompletedCount: wasCompleted ? Math.max(0, (prev.subtaskCompletedCount ?? 1) - 1) : prev.subtaskCompletedCount,
    } : null);
    try {
      const response = await fetch("/api/tasks", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ _id: subtask._id, linkedParentId: null }),
      });
      if (response.ok) toast.success("Task unlinked");
      else { void fetchTasks(); toast.error("Failed to unlink task"); }
    } catch {
      void fetchTasks();
      toast.error("Failed to unlink task");
    }
  };

  const startEditSubtask = (subtask: Task) => {
    setEditingSubtaskId(subtask._id);
    setEditingSubtaskTitle(subtask.title);
  };

  const cancelEditSubtask = () => {
    setEditingSubtaskId(null);
    setEditingSubtaskTitle("");
  };

  const handleUpdateSubtaskTitle = async (subtaskId: string) => {
    const trimmed = editingSubtaskTitle.trim();
    const current = subtasks.find(s => s._id === subtaskId);
    if (!trimmed || trimmed === current?.title) { cancelEditSubtask(); return; }
    try {
      const response = await fetch("/api/tasks", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ _id: subtaskId, title: trimmed }),
      });
      if (response.ok) {
        const updatedSubtask = await response.json() as Task;
        setSubtasks(prev => prev.map(s => s._id === subtaskId ? updatedSubtask : s));
        cancelEditSubtask();
      } else {
        toast.error("Failed to update subtask");
      }
    } catch {
      toast.error("Error updating subtask");
    }
  };

  const handleCompleteParentTask = async () => {
    if (!editingTask) return;

    try {
      const response = await fetch("/api/tasks", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          _id: editingTask._id,
          status: "completed",
        })
      });

      if (response.ok) {
        const updatedTask = await response.json() as Task;
        setTasks(prev => prev.map(t =>
          t._id === editingTask._id ? { ...t, ...updatedTask } : t
        ));
        setEditingTask(prev => prev ? { ...prev, ...updatedTask } : null);
        toast.success("Task completed!");
      }
    } catch {
      toast.error("Failed to complete task");
    }
  };

  const resetFormState = () => {
    setFormData({
      title: "",
      description: "",
      quadrant: "urgent-important",
      priority: "medium",
      dueDate: "",
      dueTime: "12:00",
      duration: "",
      goalId: "",
      linkedParentId: ""
    });
    setEditingTask(null);
  };

  const closeModal = () => {
    void flushAllStepOps();
    setIsModalOpen(false);
    resetFormState();
    setSubtasks([]);
    setNewSubtaskTitle("");
    cancelEditSubtask();
    setNestPickerOpen(false);
    setNestSearch("");
    setNestQuadrantFilter("all");
  };

  const openModalForQuadrant = (quadrant: TaskQuadrant) => {
    setEditingTask(null);
    setFormData({
      title: "",
      description: "",
      quadrant,
      priority: quadrant === "urgent-important" ? "high" : "medium",
      dueDate: "",
      dueTime: "12:00",
      duration: "",
      goalId: "",
      linkedParentId: ""
    });
    setIsModalOpen(true);
  };

  const taskFormOf = (task: Task) => {
    const taskDate = task.dueDate ? new Date(task.dueDate) : null;
    const duration: number | "" = task.duration ?? "";
    return {
      title: task.title,
      description: task.description ?? "",
      quadrant: task.quadrant,
      priority: task.priority,
      dueDate: taskDate ? format(taskDate, "yyyy-MM-dd") : "",
      dueTime: taskDate ? format(taskDate, "HH:mm") : "12:00",
      duration,
      goalId: task.goalId ?? "",
      linkedParentId: task.linkedParentId ?? ""
    };
  };

  // Docked editor only: the matrix stays clickable beside it, so opening
  // another task (or a new one) could drop edits that Save hasn't sent yet.
  // Ask first. True when it is fine to go on.
  const leaveDockedTask = async () => {
    if (!taskDocked || !isModalOpen) return true;
    const saved = editingTask ? taskFormOf(editingTask) : null;
    const dirty = saved
      ? (Object.keys(saved) as (keyof typeof saved)[]).some((k) => String(formData[k]) !== String(saved[k]))
      : formData.title.trim() !== "" || formData.description.trim() !== "";
    if (dirty && !(await confirm({
      title: "Discard unsaved changes?",
      message: `Your edits to "${formData.title || "this task"}" haven't been saved.`,
      confirmLabel: "Discard",
      destructive: true,
    }))) return false;
    void flushAllStepOps();
    setNewSubtaskTitle("");
    cancelEditSubtask();
    setNestPickerOpen(false);
    return true;
  };

  const openTaskForEdit = async (task: Task) => {
    if (editingTask?._id !== task._id && !(await leaveDockedTask())) return;
    setEditingTask(task);
    setFormData(taskFormOf(task));
    setIsModalOpen(true);

    // Fetch subtasks if this is a parent task (not a subtask itself)
    if (!task.parentTaskId && task.subtaskCount !== undefined && task.subtaskCount > 0) {
      setSubtasksLoading(true);
      try {
        const response = await fetch(`/api/tasks/${task._id}/subtasks`);
        if (response.ok) {
          const data = await response.json() as Task[];
          setSubtasks(data);
        }
      } catch {
        toast.error("Failed to load subtasks");
      } finally {
        setSubtasksLoading(false);
      }
    } else {
      setSubtasks([]);
    }
  };

  // searchQuery is shared with the command palette, so a task also matches on the
  // name of a checklist attached to it — otherwise searching a checklist name in
  // the palette blanks the matrix behind it.
  const filteredTasks = tasks.filter(task => {
    // A routine run stays on the routine card until it's given a time.
    if (task.routineRef && !task.dueDate) return false;
    const q = searchQuery.toLowerCase();
    return (
      task.title.toLowerCase().includes(q) ||
      (task.description?.toLowerCase().includes(q) ?? false) ||
      (task.checklists ?? []).some(c => c.name.toLowerCase().includes(q))
    );
  });

  const getTasksByQuadrant = (quadrant: TaskQuadrant) =>
    filteredTasks.filter(task => task.quadrant === quadrant);

  // ===== "Calm Editorial" redesign: theming + derived view models =====

  // Drive the token theme: paper background + .dark class, scoped to the dashboard.
  useEffect(() => {
    document.body.classList.add("paper");
    document.body.classList.remove("bg-gray-950", "text-white");
    return () => {
      document.body.classList.remove("paper");
      document.body.classList.add("bg-gray-950", "text-white");
    };
  }, []);
  useEffect(() => {
    document.documentElement.classList.toggle("dark", isDarkMode);
  }, [isDarkMode]);

  const greeting = (() => {
    const h = new Date().getHours();
    if (h < 12) return "Good morning";
    if (h < 18) return "Good afternoon";
    return "Good evening";
  })();
  const firstName = user?.firstName ?? "";

  // Per-quadrant editorial config (name, subtitle, semantic color, index, contextual copy)
  const MATRIX_META: Record<TaskQuadrant, {
    name: string; subtitle: string; color: string; index: string;
    nextLabel: string; addLabel: string; emptyTitle: string; emptySub: string;
  }> = {
    "urgent-important": {
      name: "Do First", subtitle: "Urgent & Important", color: "var(--q-do-first)", index: "01",
      nextLabel: "Next action", addLabel: "Add a task",
      emptyTitle: "Nothing urgent right now.", emptySub: "A clear, calm start to the day.",
    },
    "important-not-urgent": {
      name: "Schedule", subtitle: "Important & Not Urgent", color: "var(--q-schedule)", index: "02",
      nextLabel: "Next action", addLabel: "Add a task",
      emptyTitle: "Nothing scheduled yet.", emptySub: "Plan what matters before it turns urgent.",
    },
    "urgent-not-important": {
      name: "Delegate", subtitle: "Urgent & Not Important", color: "var(--q-delegate)", index: "03",
      nextLabel: "Next action", addLabel: "Add a task to hand off",
      emptyTitle: "Nothing to hand off.", emptySub: "You're holding only what's yours.",
    },
    "not-urgent-not-important": {
      name: "Eliminate", subtitle: "Not Urgent & Not Important", color: "var(--q-eliminate)", index: "04",
      nextLabel: "Let go of", addLabel: "Add a task to drop",
      emptyTitle: "Nothing to drop.", emptySub: "No busywork cluttering your day.",
    },
  };
  const MATRIX_ORDER: TaskQuadrant[] = [
    "urgent-important", "important-not-urgent", "urgent-not-important", "not-urgent-not-important",
  ];

  // A quadrant's visible tasks in display order. A manual sortOrder (set by the
  // reorder controls) takes priority — "manual order wins"; tasks without one
  // fall back to overdue → earliest due date → oldest created.
  const getOrderedQuadrantTasks = (quadrant: TaskQuadrant) => {
    return [...getTasksByQuadrant(quadrant)].sort((a, b) => {
      // Completed tasks stay visible but sink below all live work.
      const aDone = a.status === "completed";
      const bDone = b.status === "completed";
      if (aDone !== bDone) return aDone ? 1 : -1;
      // Scheduled tasks (with a due date) always lead; unscheduled sink to the
      // bottom — they still need a date.
      const aSched = !!a.dueDate;
      const bSched = !!b.dueDate;
      if (aSched !== bSched) return aSched ? -1 : 1;
      // Scheduled tasks read strictly by date, soonest first (overdue dates are
      // in the past, so they surface at the top naturally).
      if (aSched) return new Date(a.dueDate!).getTime() - new Date(b.dueDate!).getTime();
      // Unscheduled tasks have no date to order by, so a manual sortOrder wins.
      const ao = a.sortOrder ?? Infinity;
      const bo = b.sortOrder ?? Infinity;
      if (ao !== bo) return ao - bo;
      return new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
    });
  };

  // Persist the per-quadrant next-action choice (a pinned task id, or cleared).
  const setNextActionFor = (quadrant: TaskQuadrant, value: string | undefined) => {
    setNextActionChoice(prev => {
      const next = { ...prev };
      if (value === undefined) delete next[quadrant];
      else next[quadrant] = value;
      safeSetItem(NEXT_ACTION_KEY, JSON.stringify(next));
      return next;
    });
  };

  // Split a quadrant's ordered tasks into the single "next action" + the "up next"
  // list. An explicit choice wins: a pinned task becomes the headline, and a
  // cleared quadrant deliberately shows no next action.
  const getQuadrantView = (quadrant: TaskQuadrant) => {
    const sorted = getOrderedQuadrantTasks(quadrant);
    const choice = nextActionChoice[quadrant];
    if (choice === NEXT_ACTION_CLEARED) {
      return { nextAction: undefined as Task | undefined, upNext: sorted, cleared: sorted.length > 0 };
    }
    const pinnedIdx = choice ? sorted.findIndex(t => t._id === choice && t.status !== "completed") : -1;
    // Otherwise prefer the first incomplete task as the headline "next action"
    const headlineIdx = pinnedIdx !== -1 ? pinnedIdx : sorted.findIndex(t => t.status !== "completed");
    const idx = headlineIdx === -1 ? 0 : headlineIdx;
    const nextAction = sorted[idx];
    const upNext = sorted.filter((_, i) => i !== idx);
    return { nextAction, upNext, cleared: false };
  };

  // Give an unscheduled task a due date in one tap (defaults to 9am).
  const handleQuickSchedule = async (task: Task, when: "today" | "tomorrow" | "nextWeek") => {
    const base = when === "today" ? new Date() : when === "tomorrow" ? addDays(new Date(), 1) : addDays(new Date(), 7);
    const due = new Date(base.getFullYear(), base.getMonth(), base.getDate(), 9, 0, 0, 0);
    const iso = due.toISOString();
    setTasks(prev => prev.map(t => t._id === task._id ? { ...t, dueDate: iso } : t));
    try {
      const res = await fetch("/api/tasks", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ _id: task._id, dueDate: iso }),
      });
      if (res.ok) {
        const updated = await res.json() as Task;
        setTasks(prev => prev.map(t => t._id === updated._id ? { ...t, ...updated } : t));
        toast.success(`Scheduled for ${format(due, "MMM d")}`);
      } else {
        void fetchTasks();
        toast.error("Failed to schedule task");
      }
    } catch {
      void fetchTasks();
      toast.error("Failed to schedule task");
    }
  };

  // Promote a task to be the quadrant's headline. Pinned explicitly, since
  // scheduled tasks are ordered by date and can't be moved by sortOrder.
  // Open Settings with every draft reset to the saved values.
  const openSettings = (section: SettingsSection, view: IntegrationView | null = null) => {
    setSettingsKeyInput(""); setDraftAnthropicKey(""); setLocationInput(weatherLocation);
    setDraftIcalFeeds(icalFeeds.map((status, keep) => ({ keep, status }))); setSettingsIcalInput(""); setSettingsIcalError(""); setDraftAutoArchive(autoArchiveCompleted);
    setDraftFinanceUrl(financeApiUrl); setDraftFinanceKey(""); setDraftFinanceUserId(financeUserId); setFinanceTestResult(null);
    setDraftMyndlistUrl(myndlistApiUrl); setDraftMyndlistKey(""); setMyndlistTestResult(null);
    setDraftMcp(mcpConfig);
    setDraftNotifPrefs(notifPrefs);
    if (notifApi) {
      notifApi.getPreferences().then(
        (p) => { setNotifPrefs(p); setDraftNotifPrefs(p); },
        () => { setNotifPrefs(null); setDraftNotifPrefs(null); },
      );
    }
    setSettingsSection(section); setIntegrationView(view); void fetchArchivedTasks(); setIsSettingsOpen(true);
  };

  // Where tapping a notification goes.
  const openNotificationTarget = (target: NotificationTarget) => {
    if (target.type === "task") {
      const task = tasks.find(t => t._id === target.id);
      if (task) void openTaskForEdit(task);
      else toast.error("That task no longer exists");
    } else if (target.type === "maintenance") {
      const m = maintenanceItems.find(i => i._id === target.id);
      setChecklistTab("maintenance");
      setRoutineDrawerOpen(true);
      if (m) {
        setEditingMaintenanceItem(m);
        setMaintenanceFormData(maintenanceFormFrom(m));
        setShowMaintenanceForm(true);
      }
    } else if (target.type === "routine") {
      setChecklistTab("all");
      setRoutineDrawerOpen(true);
    }
  };

  // Apply one assistant suggestion through the same paths the matrix uses.
  const handleApplySuggestion = async (s: AssistantSuggestion): Promise<boolean> => {
    const task = tasks.find(t => t._id === s.taskId);
    if (!task) {
      toast.error("That task changed or no longer exists");
      return false;
    }
    if (s.action === "move_to_top") {
      await handleReorderTask(task, "top");
      return true;
    }
    // Everything else is applied by the server, through the same task rules as
    // the matrix and AI connectors (Do First ⇒ high, goal checks, due dates at
    // 9:00 in this browser's zone).
    try {
      const res = await fetch("/api/assistant/apply", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          taskId: task._id,
          action: s.action,
          value: s.value,
          timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        }),
      });
      if (!res.ok) {
        toast.error("Couldn't apply that suggestion");
        return false;
      }
      if (s.action === "archive") {
        setTasks(prev => prev.filter(t => t._id !== task._id));
      } else {
        const updated = await res.json() as Task;
        setTasks(prev => prev.map(t => t._id === updated._id ? { ...t, ...updated } : t));
      }
      return true;
    } catch {
      toast.error("Couldn't apply that suggestion");
      return false;
    }
  };

  const handleMakeNextAction = (task: Task) => {
    setNextActionFor(task.quadrant, task._id);
  };

  // Step the headline down: clear the quadrant's next action, leaving it empty
  // until one is picked again.
  const handleDemoteNextAction = (quadrant: TaskQuadrant) => {
    setNextActionFor(quadrant, NEXT_ACTION_CLEARED);
  };

  // Reorder a task within its quadrant (unscheduled tasks only — dated ones
  // follow their due date).
  const handleReorderTask = async (task: Task, dir: "up" | "down" | "top") => {
    const ordered = getOrderedQuadrantTasks(task.quadrant);
    const idx = ordered.findIndex(t => t._id === task._id);
    if (idx === -1) return;
    const arr = [...ordered];
    if (dir === "top") {
      if (idx === 0) return;
      arr.splice(idx, 1);
      arr.unshift(task);
    } else if (dir === "up") {
      if (idx === 0) return;
      [arr[idx - 1], arr[idx]] = [arr[idx]!, arr[idx - 1]!];
    } else {
      if (idx === arr.length - 1) return;
      [arr[idx + 1], arr[idx]] = [arr[idx]!, arr[idx + 1]!];
    }
    await saveQuadrantOrder(arr);
  };

  // Drag-to-reorder for the "Up next" rows. Only unscheduled, open tasks can be
  // picked up or dropped on, so a move never leaves that block of the quadrant.
  const taskSensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 5 } }));

  const handleTaskDragEnd = ({ active, over }: DragEndEvent) => {
    if (!over || active.id === over.id) return;
    const task = tasks.find(t => t._id === active.id);
    if (!task) return;
    // Move within the full ordered quadrant (headline included), so the next
    // action keeps its slot whether it was pinned or auto-picked.
    const ordered = getOrderedQuadrantTasks(task.quadrant);
    const from = ordered.findIndex(t => t._id === active.id);
    const to = ordered.findIndex(t => t._id === over.id);
    if (from === -1 || to === -1) return;
    void saveQuadrantOrder(arrayMove(ordered, from, to));
  };

  // Save a quadrant's order as manual sort positions: shown at once, then
  // persisted; a failed save reloads the real order.
  const saveQuadrantOrder = async (arr: Task[]) => {
    const items = arr.map((t, i) => ({ id: t._id, sortOrder: i }));
    const orderMap = new Map(items.map(it => [it.id, it.sortOrder]));
    setTasks(prev => prev.map(t => orderMap.has(t._id) ? { ...t, sortOrder: orderMap.get(t._id) } : t));
    try {
      const res = await fetch("/api/tasks/reorder", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ items }),
      });
      if (!res.ok) void fetchTasks();
    } catch {
      void fetchTasks();
    }
  };

  const isTaskOverdue = (task: Task) =>
    !!task.dueDate && task.status !== "completed" && new Date(task.dueDate) < startOfDay(new Date());

  // Title of the task this one is soft-linked under (shown as a matrix hint), if any.
  // How long an open Do First task has sat there. Silent for the first 3 days;
// turns the overdue red at a week, the cue to do, delegate or drop it. Counts
// from when it entered Do First, so a freshly promoted task isn't "old".
  const staleAge = (t: Task, size: number) => {
    if (t.quadrant !== "urgent-important" || t.status === "completed") return null;
    const since = new Date(t.quadrantSince ?? t.createdAt).getTime();
    const days = Math.floor((Date.now() - since) / 86_400_000);
    if (!Number.isFinite(days) || days < 3) return null;
    const text = days < 14 ? `${days}d` : `${Math.floor(days / 7)}w`;
    return (
      <span className="font-normal shrink-0 tabular-nums" style={{ fontSize: size, color: days >= 7 ? "var(--tag-fg)" : "var(--muted4)" }}
        title={`In Do First for ${days} days`}>
        {text}
      </span>
    );
  };
  // A small mark on tasks that didn't start in EisenQ: a sparkle for AI apps,
// a puzzle piece for the Chrome extension. Hand-made tasks get nothing.
  const sourceIcon = (t: Task, size: number, className: string) => {
    const src = describeSource(t.source);
    if (src.kind === "app" || (src.kind === "ai" && !mcpConfig.preferences.labelAiTasks)) return null;
    const Icon = src.kind === "ai" ? Sparkles : Puzzle;
    return (
      <span className={className} title={`Added via ${src.label}`} style={{ color: "var(--muted3)" }}>
        <Icon style={{ width: size, height: size }} />
      </span>
    );
  };
  const linkedParentTitle = (task: Task) =>
    task.linkedParentId ? tasks.find(t => t._id === task.linkedParentId)?.title : undefined;

  // The Schedule quadrant is the one whose whole point is giving important work a
  // date, so the "needs scheduling" nudge is scoped to it.
  const SCHEDULE_QUADRANT: TaskQuadrant = "important-not-urgent";

  // Red "Schedule" pill for Schedule-quadrant tasks without a due date —
  // a nudge that they still need to be scheduled. One tap sets a date.
  const renderScheduleButton = (task: Task, size: "sm" | "md" = "sm") => (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>
        <button
          className={cn(
            "shrink-0 inline-flex items-center gap-[4px] rounded-[6px] outline-none transition-colors",
            size === "md" ? "text-[11px] px-[8px] py-[3px]" : "text-[10.5px] px-[7px] py-[2px]"
          )}
          style={{ color: "var(--tag-fg)", background: "var(--tag-bg)" }}
          title="Schedule this task"
        >
          <CalendarPlus className={size === "md" ? "w-[12px] h-[12px]" : "w-[11px] h-[11px]"} />
          Schedule
        </button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content align="end" sideOffset={5}
          className="min-w-[160px] rounded-lg p-1.5 shadow-lg z-[200] bg-[var(--drawer)] border border-[var(--drawer-bd)]">
          {([
            ["today", "Today"],
            ["tomorrow", "Tomorrow"],
            ["nextWeek", "Next week"],
          ] as const).map(([when, label]) => (
            <DropdownMenu.Item key={when} onSelect={() => void handleQuickSchedule(task, when)}
              className="flex items-center gap-2 px-3 py-2 rounded-md text-[13px] cursor-pointer outline-none hover:bg-[var(--hover)] text-[var(--ink2)]">
              <CalendarDays className="w-4 h-4" style={{ color: "var(--muted2)" }} />
              {label}
            </DropdownMenu.Item>
          ))}
          <DropdownMenu.Separator className="h-px my-1 bg-[var(--line3)]" />
          <DropdownMenu.Item onSelect={() => void openTaskForEdit(task)}
            className="flex items-center gap-2 px-3 py-2 rounded-md text-[13px] cursor-pointer outline-none hover:bg-[var(--hover)] text-[var(--ink2)]">
            <Calendar className="w-4 h-4" style={{ color: "var(--muted2)" }} />
            Pick a date…
          </DropdownMenu.Item>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );

  // Checklists attached to a routine or maintenance item, edited in its form.
  // Each time the item comes up, a fresh copy of these goes onto that day's run.
  const renderRoutineChecklistPicker = (value: RoutineChecklistRef[], onChange: (next: RoutineChecklistRef[]) => void) => {
    const available = myndlistTemplates.filter(t => !value.some(v => v.sourceId === t.id));
    return (
      <div className="mb-3">
        <div className="text-[11.5px] mb-1.5" style={{ color: "var(--muted)" }}>Checklist · a fresh copy comes up with it every time</div>
        {value.length > 0 && (
          <div className="flex flex-wrap gap-1.5 mb-2">
            {value.map(c => (
              <span key={c.sourceId} className="flex items-center gap-1.5 text-[12px] rounded-[8px]" style={{ padding: "4px 6px 4px 10px", background: "var(--chip)", color: "var(--ink2)" }}>
                <ListChecks className="w-[12px] h-[12px]" style={{ color: "var(--muted2)" }} />
                {c.name}
                <button onClick={() => onChange(value.filter(v => v.sourceId !== c.sourceId))} title="Detach" style={{ color: "var(--muted2)" }}>
                  <X className="w-[12px] h-[12px]" />
                </button>
              </span>
            ))}
          </div>
        )}
        {myndlistConfigured === false ? (
          <div className="text-[12px]" style={{ color: "var(--muted)" }}>Connect Myndlist in Settings to attach a checklist.</div>
        ) : (
          <select value="" disabled={myndlistLoading && myndlistTemplates.length === 0}
            onFocus={() => void fetchMyndlistTemplates()}
            onChange={(e) => {
              const t = myndlistTemplates.find(x => x.id === e.target.value);
              if (t) onChange([...value, { sourceId: t.id, name: t.name }]);
            }}
            className="w-full text-[13px] rounded-[10px] outline-none" style={{ padding: "9px 12px", background: "var(--field)", border: "1px solid var(--field-bd)", color: "var(--ink3)" }}>
            <option value="">{myndlistLoading && myndlistTemplates.length === 0 ? "Loading checklists…" : myndlistError ? myndlistError : "+ Attach a checklist…"}</option>
            {available.map(t => <option key={t.id} value={t.id}>{t.name} · {t.stepCount} steps</option>)}
          </select>
        )}
      </div>
    );
  };

  // Small "i" affordance on a routine row — click to read that item's description.
  const renderDescriptionInfo = (title: string, description: string) => (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>
        <button onClick={(e) => e.stopPropagation()} title="Show details"
          className="shrink-0 p-0.5 rounded outline-none opacity-50 hover:opacity-100 transition-opacity"
          style={{ color: "var(--muted2)" }}>
          <Info className="w-[13px] h-[13px]" />
        </button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content align="start" sideOffset={6}
          className="max-w-[280px] rounded-[11px] p-3 shadow-lg z-[200] bg-[var(--drawer)] border border-[var(--drawer-bd)]">
          <div className="text-[12.5px] font-semibold mb-1" style={{ color: "var(--ink)" }}>{title}</div>
          <div className="text-[12.5px] whitespace-pre-wrap" style={{ color: "var(--ink3)" }}>{description}</div>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );

  // Compact duration label for the matrix rows, e.g. 30 → "30m", 90 → "1h30".
  const formatShortDuration = (min?: number): string | null => {
    if (!min || min <= 0) return null;
    if (min < 60) return `${min}m`;
    const h = Math.floor(min / 60);
    const m = min % 60;
    return m ? `${h}h${m}` : `${h}h`;
  };

  // Masthead focus stack: the active goals in play right now across all periods
  // (this week/month/year, plus any custom goal whose window includes today),
  // ordered by horizon. We surface the first few and link to the rest.
  const FOCUS_STACK_LIMIT = 3;
  const focusPeriodLabel: Record<GoalPeriodType, string> = { week: "Week", month: "Month", year: "Year", custom: "Custom" };
  // Length of a custom goal's window in days, or null if not a dated custom goal.
  const goalDurationDays = (goal: Goal): number | null => {
    if (goal.periodType !== "custom" || !goal.startDate || !goal.endDate) return null;
    return Math.round((new Date(goal.endDate).getTime() - new Date(goal.startDate).getTime()) / 86400000);
  };
  // Period tag for the focus stack — custom goals show their length ("90 days").
  const goalTagLabel = (goal: Goal): string => {
    const days = goalDurationDays(goal);
    return days !== null ? `${days} days` : focusPeriodLabel[goal.periodType];
  };
  const activeFocusGoals = (() => {
    const today = format(new Date(), "yyyy-MM-dd");
    const order: Record<GoalPeriodType, number> = { week: 0, month: 1, year: 2, custom: 3 };
    return goals
      .filter(g => g.status === "active" && (
        (g.periodType === "week" && g.periodKey === currentWeekKey) ||
        (g.periodType === "month" && g.periodKey === currentMonthKey) ||
        (g.periodType === "year" && g.periodKey === currentYearKey) ||
        (g.periodType === "custom" && (g.startDate ?? "") <= today && (g.endDate ?? "") >= today)
      ))
      .sort((a, b) => order[a.periodType] - order[b.periodType]);
  })();
  // If any current goals are starred, the stack shows only those; otherwise it
  // falls back to the smart auto-selection so the masthead is never empty.
  const pinnedFocusGoals = activeFocusGoals.filter(g => g.pinned);
  const focusSource = pinnedFocusGoals.length > 0 ? pinnedFocusGoals : activeFocusGoals;
  const focusGoals = focusSource.slice(0, FOCUS_STACK_LIMIT);
  const focusMoreCount = focusSource.length - focusGoals.length;

  // Weather summary for the masthead line
  const weatherSummary = weatherData
    ? {
        temp: Math.round(weatherData.temp),
        label: WEATHER_CODE_MAP[weatherData.weatherCode]?.label ?? "—",
        feels: Math.round(weatherData.feelsLike),
      }
    : null;

  // Payments summary for the slim due-bar
  const paymentsDateIsToday = paymentsDate === todayYmd();

  // Day picker for the payments strip. Every value here is a "yyyy-MM-dd"
  // string: the native date input reads and writes local calendar dates
  // directly, and shiftYmd stays in local time, so nothing can slip a day.
  const renderPaymentsDateNav = () => (
    <div className="flex items-center gap-1" onClick={(e) => e.stopPropagation()}>
      <button
        onClick={() => setPaymentsDate(shiftYmd(paymentsDate, -1))}
        aria-label="Previous day"
        title="Previous day"
        className="w-[22px] h-[22px] rounded-[7px] flex items-center justify-center text-[13px] leading-none"
        style={{ background: "var(--chip)", color: "var(--muted5)" }}
      >
        ‹
      </button>

      <label className="relative flex items-center">
        <span
          className="text-[12px] px-1.5 cursor-pointer whitespace-nowrap"
          style={{ color: paymentsDateIsToday ? "var(--muted)" : "var(--ink3)" }}
        >
          {paymentsDateIsToday ? "Today" : format(parseYmd(paymentsDate), "EEE, MMM d")}
        </span>
        <input
          type="date"
          value={paymentsDate}
          onChange={(e) => { if (e.target.value) setPaymentsDate(e.target.value); }}
          aria-label="Show payments for a specific date"
          className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
        />
      </label>

      <button
        onClick={() => setPaymentsDate(shiftYmd(paymentsDate, 1))}
        aria-label="Next day"
        title="Next day"
        className="w-[22px] h-[22px] rounded-[7px] flex items-center justify-center text-[13px] leading-none"
        style={{ background: "var(--chip)", color: "var(--muted5)" }}
      >
        ›
      </button>

      {!paymentsDateIsToday && (
        <button
          onClick={() => setPaymentsDate(todayYmd())}
          className="text-[11.5px] font-semibold ml-1"
          style={{ color: "var(--accent)" }}
        >
          Today
        </button>
      )}
    </div>
  );

  const paymentsSummary = (() => {
    if (!paymentsData?.configured) return null;
    const accounts = paymentsData.accounts ?? [];
    const budgets = paymentsData.budgets ?? [];
    const budgetTotal = budgets.reduce((s, b) => s + b.amount, 0);
    const totalDue = Math.abs(accounts.reduce((s, a) => s + a.total, 0) + budgetTotal);
    const count = accounts.length + budgets.length;
    const income = paymentsData.totalIncome ?? 0;
    const dayEnds = paymentsData.finalBalance ?? income - totalDue;
    return { totalDue, count, income, dayEnds, hasDue: count > 0 };
  })();

  const fmtMoney = (n: number) =>
    `$${Math.abs(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

  // The greeting, the weather line and the focus goals: under the masthead on
  // /dashboard. In the modular layout the top bar carries the greeting, and
  // the rest is a strip above the quadrants (or, with the matrix hidden, a
  // card at the top of the Today panel): one row where its panel is wide,
  // stacked where it is narrow.
  const greetingBlock = (
    <div className={modular ? "flex flex-col @3xl:flex-row @3xl:items-start @3xl:justify-between gap-4 @3xl:gap-10 rounded-2xl mb-[14px]" : "flex flex-col md:flex-row md:items-start md:justify-between gap-5 md:gap-10 mb-[22px] pb-[22px]"}
      style={modular ? { background: "var(--card)", border: "1px solid var(--card-bd)", padding: "16px 22px" } : { borderBottom: "1px solid var(--line)" }}>
      {(!modular || weatherSummary) && (
      <div className={modular ? "min-w-0 @3xl:flex-1" : undefined}>
        {!modular && (
        <>
        <div style={{ fontFamily: "var(--font-serif)" }} className="text-[27px] md:text-[34px] font-normal leading-[1.1]">
          {greeting}{firstName ? `, ${firstName}` : ""}.
        </div>
        <div className="text-[14px] mt-1.5" style={{ color: "var(--muted)" }}>
          {format(new Date(), "EEEE, MMMM d")} · here&apos;s what deserves your attention today.
        </div>
        </>
        )}
        {weatherSummary && (
          <div className={modular ? "flex flex-wrap items-center gap-x-3 gap-y-2 text-[13px]" : "flex flex-wrap items-center gap-x-3 gap-y-2 mt-3 text-[13px]"} style={{ color: "var(--muted5)" }}>
            <span className="flex items-center gap-1.5">
              <Cloud className="w-[15px] h-[15px]" />
              <span style={{ fontFamily: "var(--font-serif)", color: "var(--ink)" }} className="text-[17px] leading-none">
                {weatherSummary.temp}°
              </span>
              {weatherSummary.label} · feels {weatherSummary.feels}°
            </span>
            {clothingSuggestion && (modular ? (
              // On a line of its own under the weather and the place; click for all of it.
              <button type="button" onClick={() => setWearOpen((v) => !v)} aria-expanded={wearOpen}
                title={wearOpen ? "Show less" : "Show all"}
                className={cn("order-last basis-full text-left leading-[1.5]", !wearOpen && "line-clamp-2")}>
                <span className="text-[10px] tracking-[0.1em] uppercase" style={{ color: "var(--muted2)" }}>Wear</span>
                &nbsp;&nbsp;{clothingSuggestion}
              </button>
            ) : (
              <>
                <span className="w-[3px] h-[3px] rounded-full" style={{ background: "var(--muted6)" }} />
                <span>
                  <span className="text-[10px] tracking-[0.1em] uppercase" style={{ color: "var(--muted2)" }}>Wear</span>
                  &nbsp;&nbsp;{clothingSuggestion}
                </span>
              </>
            ))}
            <span className={modular ? "hidden" : "w-[3px] h-[3px] rounded-full"} style={{ background: "var(--muted6)" }} />
            <span className="flex items-center gap-1.5"><MapPin className="w-[13px] h-[13px]" />{weatherLocation}</span>
          </div>
        )}
      </div>
      )}
      {/* in focus — active goals across all periods */}
      <div className={modular ? "@3xl:text-right @3xl:shrink-0 @3xl:min-w-[220px] @3xl:max-w-[40%]" : "md:text-right md:shrink-0 md:pt-2 md:min-w-[240px]"}>
        <div className="text-[10px] tracking-[0.14em] uppercase mb-[9px]" style={{ color: "var(--muted2)" }}>In focus</div>
        {focusGoals.length > 0 ? (
          <div className="flex flex-col gap-[13px]">
            {focusGoals.map((goal) => {
              const counts = goalTaskCounts.get(goal._id);
              return (
                <div key={goal._id} onClick={() => setIsGoalsExpanded(true)} className="cursor-pointer">
                  <div className={modular ? "flex items-baseline gap-2 @3xl:justify-end" : "flex items-baseline gap-2 md:justify-end"}>
                    <span className="text-[9px] tracking-[0.1em] uppercase shrink-0" style={{ color: "var(--muted3)" }}>{goalTagLabel(goal)}</span>
                    <span style={{ fontFamily: "var(--font-serif)", color: "var(--ink)" }} className="text-[17px] leading-[1.2]">{goal.title}</span>
                  </div>
                  {counts && counts.total > 0 && (
                    <div className={modular ? "flex items-center gap-2 @3xl:justify-end mt-[6px]" : "flex items-center gap-2 md:justify-end mt-[6px]"}>
                      <div className="w-[80px] h-[4px] rounded-full overflow-hidden" style={{ background: "var(--line3)" }}>
                        <div className="h-full" style={{ width: `${(counts.done / counts.total) * 100}%`, background: "var(--pill-active)" }} />
                      </div>
                      <span className="text-[11px]" style={{ color: "var(--muted)" }}>{counts.done} / {counts.total}</span>
                    </div>
                  )}
                </div>
              );
            })}
            <div className={modular ? "flex items-center gap-3 @3xl:justify-end" : "flex items-center gap-3 md:justify-end"}>
              {focusMoreCount > 0 && (
                <button onClick={() => setIsGoalsExpanded(true)} className="text-[12px] font-semibold" style={{ color: "var(--accent)" }}>
                  +{focusMoreCount} more
                </button>
              )}
              <button onClick={() => { setShowUnfinishedGoals(false); setIsGoalsExpanded(true); }}
                className="text-[12px] font-semibold inline-flex items-center gap-1.5" style={{ color: "var(--accent)" }}>
                Manage goals ›
                {pastUnfinishedGoals.length > 0 && (
                  <span className="text-[10px] rounded-full px-[6px] py-px" style={{ background: "var(--chip)", color: "var(--muted5)" }}>
                    {pastUnfinishedGoals.length} unfinished
                  </span>
                )}
              </button>
            </div>
          </div>
        ) : (
          <>
            <div onClick={() => setIsGoalsExpanded(true)} style={{ fontFamily: "var(--font-serif)", color: "var(--muted3)" }}
              className="text-[19px] leading-[1.25] cursor-pointer">
              No goal set yet
            </div>
            <button onClick={() => setIsGoalsExpanded(true)} className="inline-block mt-[9px] text-[12.5px] font-semibold" style={{ color: "var(--accent)" }}>
              + Add a focus ›
            </button>
          </>
        )}
      </div>
    </div>
  );

  // Today's sections (routine, schedule, payments): above the matrix on
  // /dashboard, in the right-hand panel in the modular layout.
  const todaySections = (
    <>
      {/* ===== Today (routine + schedule) ===== */}
      <div className={modular ? "mb-[14px]" : "mx-auto max-w-[1320px] px-5 md:px-10 mb-[22px]"}>
        {!modular && (
        <div className="flex flex-wrap items-baseline gap-3 mt-1 mb-4">
          <span style={{ fontFamily: "var(--font-serif)" }} className="text-[23px] md:text-[26px]">Today</span>
          <span className="text-[13px]" style={{ color: "var(--muted)" }}>your routine and what&apos;s on the calendar</span>
        </div>
        )}
        <div className={modular ? "grid grid-cols-1 @4xl:grid-cols-[1fr_340px] gap-[14px]" : "grid grid-cols-1 lg:grid-cols-[1fr_340px] gap-[22px]"}>
          {/* Today's routine */}
          <div className="rounded-2xl min-w-0" style={{ background: "var(--card)", border: "1px solid var(--card-bd)", padding: "22px 24px" }}>
            <div className="flex items-baseline justify-between mb-3">
              <span style={{ fontFamily: "var(--font-serif)", color: "var(--ink)" }} className="text-[20px]">Today&apos;s routine</span>
              <button onClick={() => setRoutineDrawerOpen(true)} className="text-[12px]" style={{ color: "var(--accent)" }}>Manage ›</button>
            </div>
            {routineTotal === 0 ? (
              <div className="py-1">
                <div className="text-[14px]" style={{ color: "var(--ink3)" }}>No routine yet.</div>
                <div className="text-[12.5px] mt-1 mb-3" style={{ color: "var(--muted)" }}>Add the small daily things you want to stay on top of.</div>
                <button onClick={() => setRoutineDrawerOpen(true)} className="text-[12.5px] font-semibold" style={{ color: "var(--accent)" }}>+ Build your routine</button>
              </div>
            ) : (
              <>
                <div className="flex items-center gap-3 mb-[22px]">
                  <div className="flex-1 h-[6px] rounded-full overflow-hidden" style={{ background: "var(--line3)" }}>
                    <div className="h-full rounded-full" style={{ width: `${routineTotal ? (routineDone / routineTotal) * 100 : 0}%`, background: "var(--pill-active)" }} />
                  </div>
                  <span className="text-[12px] whitespace-nowrap" style={{ color: "var(--muted)" }}>{routineDone} of {routineTotal} done</span>
                </div>
                {/* Split into two explicit columns so the sequence runs down the
                    first column before continuing in the second, rather than
                    zig-zagging across rows. */}
                {(() => {
                  const chip = (text: string, tone: "muted" | "late" = "muted", title?: string) => (
                    <span title={title} className="text-[10px] px-[7px] py-px rounded-[5px] shrink-0 whitespace-nowrap"
                      style={tone === "late" ? { color: "var(--tag-fg)", background: "var(--tag-bg)" } : { color: "var(--muted5)", background: "var(--chip)" }}>
                      {text}
                    </span>
                  );
                  // Scheduled time if it's on the schedule, else a calendar button on hover.
                  const scheduleControl = (ref: RoutineRef, title: string, at?: string) => {
                    const linked = linkedRoutineTask(ref.kind, ref.itemId, ref.date);
                    if (linked?.dueDate && linked.status !== "completed") {
                      const due = new Date(linked.dueDate);
                      return (
                        <button onClick={() => openRoutineScheduler(ref, title, at)} title="On your schedule — click to move it"
                          className="flex items-center gap-1 text-[10px] px-[7px] py-px rounded-[5px] shrink-0 whitespace-nowrap"
                          style={{ color: "var(--accent)", background: "var(--chip)" }}>
                          <CalendarClock className="w-[11px] h-[11px]" />
                          {format(due, todayStr === format(due, "yyyy-MM-dd") ? "h:mm a" : "EEE h:mm a")}
                        </button>
                      );
                    }
                    return (
                      <button onClick={() => openRoutineScheduler(ref, title, at)} title="Put it on your schedule"
                        className="shrink-0 p-0.5 rounded opacity-50 sm:opacity-0 group-hover:opacity-100 focus:opacity-100 transition-opacity"
                        style={{ color: "var(--muted2)" }}>
                        <CalendarPlus className="w-[13px] h-[13px]" />
                      </button>
                    );
                  };
                  // Step progress of this occurrence's run; opens its checklist.
                  const runChip = (ref: RoutineRef) => {
                    const run = linkedRoutineTask(ref.kind, ref.itemId, ref.date);
                    if (!run?.checklists?.length) return null;
                    const p = run.checklists.reduce((acc, c) => {
                      const sp = stepProgress(c.steps);
                      return { done: acc.done + sp.done + sp.optionalDone, total: acc.total + sp.total + sp.optionalTotal };
                    }, { done: 0, total: 0 });
                    const finished = run.status === "completed" || (p.total > 0 && p.done === p.total);
                    return (
                      <button onClick={() => void openTaskForEdit(run)} title={`Open ${run.checklists.map(c => c.name).join(", ")}`}
                        className="flex items-center gap-1 text-[10px] px-[7px] py-px rounded-[5px] shrink-0 whitespace-nowrap tabular-nums"
                        style={{ color: finished ? "var(--muted5)" : "var(--accent)", background: "var(--chip)" }}>
                        <ListChecks className="w-[11px] h-[11px]" />
                        {p.done}/{p.total}
                      </button>
                    );
                  };
                  const schedulerPanel = (ref: RoutineRef) => {
                    const r = routineSchedule;
                    if (!r || r.kind !== ref.kind || r.itemId !== ref.itemId || r.date !== ref.date) return null;
                    return (
                      <div className="flex flex-wrap items-center gap-2 mt-2 ml-[25px] rounded-[10px]" style={{ padding: "8px 10px", background: "var(--form-bg)", border: "1px solid var(--form-bd)" }}>
                        <input type="datetime-local" value={r.value} autoFocus
                          onChange={(e) => setRoutineSchedule(prev => prev ? { ...prev, value: e.target.value } : prev)}
                          onKeyDown={(e) => { if (e.key === "Enter") void handleSaveRoutineSchedule(); if (e.key === "Escape") setRoutineSchedule(null); }}
                          className="text-[12.5px] rounded-[8px] outline-none" style={{ padding: "5px 8px", background: "var(--field)", border: "1px solid var(--field-bd)", color: "var(--ink)", colorScheme: "inherit" }} />
                        <button onClick={() => void handleSaveRoutineSchedule()} disabled={!r.value}
                          className="text-[12px] font-semibold rounded-[8px] disabled:opacity-50" style={{ padding: "5px 12px", color: "var(--btn-fg)", background: "var(--btn-primary)" }}>
                          {r.taskId ? "Move" : "Schedule"}
                        </button>
                        {r.taskId && (
                          <button onClick={() => void handleUnscheduleRoutine(r.taskId!)} className="text-[12px]" style={{ color: "var(--tag-fg)" }}>Unschedule</button>
                        )}
                        <button onClick={() => setRoutineSchedule(null)} className="text-[12px]" style={{ color: "var(--muted)" }}>Cancel</button>
                      </div>
                    );
                  };
                  // Carried over from earlier days: done late, or let go. Kept out of
                  // today's list so a glance shows what to do now; they live in
                  // the "Catch up" line below instead.
                  const missedRows = carriedChecklistItems.map(({ item, missed }) => {
                      const latest = missed[0]!;
                      const ref: RoutineRef = { kind: "checklist", itemId: item._id, date: latest };
                      const cadence = item.frequency === "weekly" ? weeklyLabel(item.daysOfWeek, item.everyWeeks) : "Daily";
                      return (
                        <div key={`missed-${item._id}`} className="group flex flex-col">
                          <div className="flex items-start gap-[10px]">
                            <span className="w-[15px] shrink-0" />
                            <span className="qcheck mt-[2px]" title="Done — mark it caught up" onClick={() => void handleResolveMissed(item, latest, "complete")} />
                            <div className={ROW_BODY}>
                            <span className={ROW_TITLE} style={{ color: "var(--ink2)" }}>{item.title}</span>
                            {item.description && renderDescriptionInfo(item.title, item.description)}
                            {chip(missedLabel(missed, todayStr), "muted", missed.length > 1 ? `Missed ${missed.map(d => relativeDayLabel(d, todayStr)).join(", ")}` : undefined)}
                            {cadence && chip(`↻ ${cadence}`)}
                            {runChip(ref)}
                            {scheduleControl(ref, item.title)}
                            <button onClick={() => void handleResolveMissed(item, latest, "dismiss")} title="Let it go — stop carrying it"
                              className="shrink-0 p-0.5 rounded opacity-50 sm:opacity-0 group-hover:opacity-100 focus:opacity-100 transition-opacity"
                              style={{ color: "var(--muted2)" }}>
                              <X className="w-[13px] h-[13px]" />
                            </button>
                            </div>
                          </div>
                          {schedulerPanel(ref)}
                        </div>
                      );
                    });
                  const rows = [
                    ...todaysChecklistItems.map((item, idx) => {
                      const done = isChecklistItemCompletedToday(item);
                      const ref: RoutineRef = { kind: "checklist", itemId: item._id, date: todayStr };
                      const cadence = item.frequency === "weekly" ? weeklyLabel(item.daysOfWeek, item.everyWeeks) : null;
                      // Daily items don't carry over; a quiet count of recent misses instead.
                      const recentMisses = item.frequency === "daily" && !carriesOver(item)
                        ? missedDates({ ...item, caughtUpThrough: undefined }, todayStr, 7).length : 0;
                      return (
                        <div key={item._id} className="group flex flex-col">
                          <div className="flex items-start gap-[10px]">
                            <span className="text-[11px] tabular-nums w-[15px] text-right shrink-0 mt-[3px]" style={{ color: "var(--muted4)" }}>{idx + 1}</span>
                            <span className={cn("qcheck mt-[2px]", done && "checked")} onClick={() => void handleToggleChecklistItem(item._id)} />
                            <div className={ROW_BODY}>
                            <span className={ROW_TITLE} style={{ color: done ? "var(--strike)" : "var(--ink2)", textDecoration: done ? "line-through" : undefined }}>{item.title}</span>
                            {item.description && renderDescriptionInfo(item.title, item.description)}
                            {!done && (item.dueTime ?? item.startTime) && (pastDueTime({ intervalDays: 1, nextDueDate: todayStr, dueTime: item.dueTime }, todayStr, format(new Date(), "HH:mm"))
                              ? chip(`Missed ${hoursLabel({ dueTime: item.dueTime }).replace("by ", "")}`, "late")
                              : chip(hoursLabel(item)))}
                            {cadence && chip(`↻ ${cadence}`, undefined, item.season ? `Active ${seasonLabel(item.season)}` : undefined)}
                            {recentMisses > 0 && (
                              <span className="text-[10.5px] shrink-0 whitespace-nowrap" style={{ color: "var(--muted4)" }} title="Days missed in the last week">
                                {7 - recentMisses}/7
                              </span>
                            )}
                            {runChip(ref)}
                            {!done && scheduleControl(ref, item.title, item.startTime ?? item.dueTime)}
                            </div>
                          </div>
                          {schedulerPanel(ref)}
                        </div>
                      );
                    }),
                    ...dueMaintenanceItems.map((m) => {
                      const done = isMaintenanceDoneToday(m);
                      const late = !done && maintenanceDaysLate(m) > 0;
                      const ref: RoutineRef = { kind: "maintenance", itemId: m._id, date: m.nextDueDate };
                      return (
                        <div key={m._id} className="group flex flex-col">
                          <div className="flex items-start gap-[10px]">
                            <span className="w-[15px] shrink-0" />
                            <span className={cn("qcheck mt-[2px]", done && "checked")} onClick={() => { if (!done) void handleMarkMaintenanceDone(m._id); }} />
                            <div className={ROW_BODY}>
                            <span className={ROW_TITLE} style={{ color: done ? "var(--strike)" : "var(--ink2)", textDecoration: done ? "line-through" : undefined }}>{m.title}</span>
                            {m.description && renderDescriptionInfo(m.title, m.description)}
                            {!done && (late
                              ? chip(`Late${maintenanceDaysLate(m) > 1 ? ` ${maintenanceDaysLate(m)}d` : ""}`, "late")
                              : pastDueTime(m, todayStr, format(new Date(), "HH:mm"))
                                ? chip(`Missed ${hoursLabel({ dueTime: m.dueTime }).replace("by ", "")}`, "late")
                                : chip(m.dueTime || m.startTime ? `Today ${hoursLabel(m)}` : "Due today"))}
                            {chip(`↻ ${hasWeekdays(m) ? weekdaysLabel(m.daysOfWeek!) : intervalLabel(m.intervalDays)}`, "muted", [m.season ? `Active ${seasonLabel(m.season)}` : "", m.lastCompletedDate ? `Last done ${m.lastCompletedDate}` : ""].filter(Boolean).join(" · ") || undefined)}
                            {runChip(ref)}
                            {!done && scheduleControl(ref, m.title, m.startTime ?? m.dueTime)}
                            </div>
                          </div>
                          {schedulerPanel(ref)}
                        </div>
                      );
                    }),
                  ];
                  const half = Math.ceil(rows.length / 2);
                  const missedCount = carriedChecklistItems.length;
                  return (
                    <>
                    {rows.length > 0 && (
                    <div className={modular ? "grid grid-cols-1 @md:grid-cols-2 gap-x-10 gap-y-[18px]" : "grid grid-cols-1 sm:grid-cols-2 gap-x-10 gap-y-[18px]"}>
                      <div className="flex flex-col gap-[18px] min-w-0">{rows.slice(0, half)}</div>
                      {rows.length > half && (
                        <div className="flex flex-col gap-[18px] min-w-0">{rows.slice(half)}</div>
                      )}
                    </div>
                    )}
                    {missedCount > 0 && (
                      <div className={rows.length > 0 ? "mt-[22px] pt-[14px]" : ""} style={rows.length > 0 ? { borderTop: "1px solid var(--line2)" } : undefined}>
                        <button onClick={() => setCatchUpOpen(v => !v)} aria-expanded={catchUpOpen}
                          className="w-full flex items-center gap-2 text-left min-w-0">
                          <span className="w-[6px] h-[6px] rounded-full shrink-0" style={{ background: "var(--tag-fg)" }} />
                          <span className="text-[12.5px] font-semibold shrink-0" style={{ color: "var(--ink3)" }}>Catch up</span>
                          <span className="text-[12px] shrink-0 tabular-nums" style={{ color: "var(--muted)" }}>· {missedCount} missed</span>
                          {!catchUpOpen && (
                            <span className="text-[12px] truncate min-w-0 hidden sm:inline" style={{ color: "var(--muted4)" }}>
                              {carriedChecklistItems.map(c => c.item.title).join(", ")}
                            </span>
                          )}
                          <span className="ml-auto text-[12px] shrink-0" style={{ color: "var(--accent)" }}>{catchUpOpen ? "Hide" : "Show ›"}</span>
                        </button>
                        {catchUpOpen && (
                          <div className={modular ? "grid grid-cols-1 @md:grid-cols-2 gap-x-10 gap-y-[14px] mt-[14px]" : "grid grid-cols-1 sm:grid-cols-2 gap-x-10 gap-y-[14px] mt-[14px]"}>
                            {missedRows}
                          </div>
                        )}
                      </div>
                    )}
                    </>
                  );
                })()}
              </>
            )}
          </div>
          {/* Today's schedule. Modular layout: only while the Planner panel, which shows the same day, is hidden. */}
          {(!modular || !panels.open.planner) && (
          <div className="rounded-2xl overflow-hidden" style={{ background: "var(--card)", border: "1px solid var(--card-bd)" }}>
            <div style={{ padding: "22px 24px" }}>
              <div className="flex items-baseline justify-between mb-3">
                <span style={{ fontFamily: "var(--font-serif)", color: "var(--ink)" }} className="text-[17px]">Today&apos;s schedule</span>
                <button onClick={() => setIsCalendarDrawerOpen(true)} className="text-[12px]" style={{ color: "var(--accent)" }}>Open ›</button>
              </div>
              {todaysScheduleItems.length === 0 ? (
                <div className="pt-1">
                  <div className="text-[13.5px]" style={{ color: "var(--ink3)" }}>
                    {socleOffer.connected && socleBusy.loading ? "Asking Socle…" : "Nothing scheduled today."}
                  </div>
                  <div className="text-[12px] mt-1" style={{ color: "var(--muted)" }}>
                    {socleOffer.connected
                      ? socleBusy.trouble ?? "Nothing else from Socle for the rest of today."
                      : "Add a task with a time, or connect a calendar in settings."}
                  </div>
                </div>
              ) : (
                <div className="flex flex-col gap-0.5">
                  {todaysScheduleItems.map((item) => {
                    if (item.kind === "task") {
                      const t = item.task;
                      const doFirst = t.quadrant === "urgent-important";
                      return (
                        <div key={`task-${t._id}`} className="flex gap-3 cursor-pointer" onClick={() => void openTaskForEdit(t)}>
                          <span className="text-[11px] w-[52px] text-right pt-0.5 shrink-0" style={{ color: "var(--muted2)" }}>{t.dueDate ? format(new Date(t.dueDate), "h:mm") : ""}</span>
                          <div className="flex-1 pb-3 pl-[14px] ml-0.5" style={{ borderLeft: `2px solid ${doFirst ? "var(--q-do-first)" : "var(--form-bd)"}` }}>
                            <div className="flex items-center gap-2">
                              <span className="text-[13.5px]" style={t.status === "completed" ? { color: "var(--strike)", textDecoration: "line-through" } : { color: "var(--ink)" }}>{t.title}</span>
                              {doFirst && <span className="text-[10px] px-[7px] py-px rounded-[5px]" style={{ color: "var(--tag-fg)", background: "var(--tag-bg)" }}>Do First</span>}
                            </div>
                            <div className="text-[11.5px]" style={{ color: "var(--muted)" }}>
                              {t.dueDate ? format(new Date(t.dueDate), "h:mm a") : ""}{t.duration ? ` · ${t.duration} min` : ""}
                            </div>
                          </div>
                        </div>
                      );
                    }
                    const ev = item.event;
                    // Socle is asked from now on: a block it cut at that time is under way.
                    const underway = !ev.allDay && new Date(ev.start).getTime() <= Date.now() && new Date(ev.end).getTime() > Date.now();
                    return (
                      <div key={`event-${ev.id}`} className="flex gap-3">
                        <span className="text-[11px] w-[52px] text-right pt-0.5 shrink-0" style={{ color: "var(--muted2)" }}>
                          {ev.allDay ? "all day" : underway ? "now" : format(new Date(ev.start), "h:mm")}
                        </span>
                        <div className="flex-1 pb-3 pl-[14px] ml-0.5" style={{ borderLeft: "2px solid var(--form-bd)" }}>
                          <div className="text-[13.5px]" style={{ color: "var(--ink2)" }}>{ev.title}</div>
                          <div className="text-[11.5px]" style={{ color: "var(--muted)" }}>
                            {ev.allDay ? ev.calendar : `${format(new Date(ev.start), "h:mm a")}–${format(new Date(ev.end), "h:mm a")} · ${ev.calendar}`}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                  {socleOffer.connected && socleBusy.trouble && (
                    <div role="alert" className="flex items-center gap-1.5 pt-1 text-[11.5px]" style={{ color: "var(--muted)" }}>
                      <AlertCircle className="w-3 h-3" />
                      {socleBusy.trouble}
                    </div>
                  )}
                  {calendarFeedError && (
                    <div className="flex items-center gap-1.5 pt-1 text-[11.5px]" style={{ color: "var(--muted)" }}>
                      <AlertCircle className="w-3 h-3" />
                      A calendar feed couldn&apos;t be loaded — check its URL in settings.
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
          )}
        </div>
      </div>
      {/* Payments load failure — otherwise invisible */}
      {paymentsError && (
        <div className={modular ? "mb-1" : "mx-auto max-w-[1320px] px-5 md:px-10 mb-1"}>
          <div className="flex items-center gap-2 px-1 text-[12.5px]" style={{ color: "var(--muted)" }}>
            <AlertCircle className="w-3.5 h-3.5" />
            Couldn&apos;t load payments
            <button onClick={() => void fetchPaymentsDue(paymentsDate)} className="font-semibold" style={{ color: "var(--accent)" }}>Retry</button>
          </div>
        </div>
      )}

      {/* ===== Payments due bar ===== */}
      {paymentsSummary && (
        <div className={modular ? "mb-1" : "mx-auto max-w-[1320px] px-5 md:px-10 mb-1"}>
          {paymentsSummary.hasDue ? (
            <div onClick={() => setPaymentsDrawerOpen(true)}
              className="flex flex-wrap items-center justify-between gap-x-[22px] gap-y-[14px] rounded-[14px] px-[22px] py-[15px] cursor-pointer"
              style={{ background: "var(--card)", border: "1px solid var(--card-bd)" }}>
              <div className={modular ? "flex flex-wrap items-center gap-x-[13px] gap-y-2 min-w-0" : "flex items-center gap-[13px]"}>
                <span className="text-[11px] tracking-[0.12em] uppercase" style={{ color: "var(--muted2)" }}>Payments due</span>
                {renderPaymentsDateNav()}
                <span className="w-[13px] h-[13px] rounded-full shrink-0" style={{ border: "1.5px solid var(--accent)" }} />
                <span className="text-[15px] font-semibold" style={{ color: "var(--ink)" }}>{fmtMoney(paymentsSummary.totalDue)}</span>
                <span className="text-[12px]" style={{ color: "var(--muted)" }}>· {paymentsSummary.count} payment{paymentsSummary.count === 1 ? "" : "s"}</span>
              </div>
              <div className={modular ? "flex flex-wrap items-center gap-x-5 gap-y-1 text-[12.5px]" : "flex items-center gap-5 text-[12.5px]"} style={{ color: "var(--muted)" }}>
                <span>Income <span style={{ color: "var(--ink3)" }}>{fmtMoney(paymentsSummary.income)}</span></span>
                <span>Day ends <span className="font-semibold" style={{ color: paymentsSummary.dayEnds >= 0 ? "#16a34a" : "var(--tag-fg)" }}>
                  {paymentsSummary.dayEnds >= 0 ? "+" : "−"}{fmtMoney(paymentsSummary.dayEnds)}
                </span></span>
              </div>
            </div>
          ) : (
            <div className={modular ? "flex flex-wrap items-center gap-x-[10px] gap-y-1 px-1 pt-1.5 pb-0.5 text-[12.5px]" : "flex items-center gap-[10px] px-1 pt-1.5 pb-0.5 text-[12.5px]"} style={{ color: "var(--muted)" }}>
              <span className="w-[15px] h-[15px] rounded-full flex items-center justify-center text-[9px]" style={{ border: "1.5px solid var(--accent)", color: "var(--accent)" }}>✓</span>
              {renderPaymentsDateNav()}
              Nothing due{paymentsDateIsToday ? " today" : ""} — day ends <span className="font-semibold" style={{ color: "var(--ink3)" }}>+{fmtMoney(paymentsSummary.income)}</span>
            </div>
          )}
        </div>
      )}
    </>
  );

  // Modular layout: the quadrants the matrix's filter leaves showing, and a
  // grid that puts as many across as its panel has room for.
  const visibleQuadrants = modular ? MATRIX_ORDER.filter((q) => !quadrantFilter.hidden.includes(q)) : MATRIX_ORDER;
  const matrixGridCls = !modular
    ? "grid grid-cols-1 md:grid-cols-2 gap-[22px]"
    : [
        "grid grid-cols-1 gap-[14px]",
        "grid grid-cols-1 @2xl:grid-cols-2 gap-[14px]",
        "grid grid-cols-1 @2xl:grid-cols-2 @5xl:grid-cols-3 gap-[14px]",
        "grid grid-cols-1 @2xl:grid-cols-2 @7xl:grid-cols-4 gap-[14px]",
      ][visibleQuadrants.length - 1];
  // A side panel's width beside the matrix; alone, a panel takes the row.
  const sidePanelCls = "lg:w-[300px] xl:w-[320px] 2xl:w-[360px] lg:shrink-0";
  // Modular layout with a task open: the matrix panel holds both, its quadrants
  // as a list and the task in a drawer beside them.
  const taskOpen = taskDocked && isModalOpen;
  // Hiding the matrix takes its drawer along, so the open task closes first.
  const togglePanel = async (id: PanelId) => {
    if (id === "matrix" && taskOpen) {
      if (!panels.open.planner && !panels.open.today) return; // the last panel stays
      if (!(await leaveDockedTask())) return;
      closeModal();
    }
    panels.toggle(id);
  };

  return (
    <div className={modular ? "min-h-screen lg:h-dvh lg:flex lg:flex-col lg:overflow-hidden" : "min-h-screen"} style={{ color: "var(--ink)" }}>
      {/* ===== Masthead ===== */}
      <div className={modular ? "px-4 md:px-6 pt-4 md:pt-5 lg:shrink-0" : "mx-auto max-w-[1320px] px-5 md:px-10 pt-6 md:pt-8"}>
        {/* top bar */}
        <div className={modular ? "flex flex-wrap items-center justify-between gap-4 mb-4" : "flex flex-wrap items-center justify-between gap-4 mb-7"}>
          <div className={modular ? "flex flex-wrap items-baseline gap-x-4 gap-y-1" : "flex items-baseline gap-4"}>
            <span style={{ fontFamily: "var(--font-serif)" }} className="text-[28px] font-medium leading-none">EisenQ</span>
            {modular ? (
              <>
                <span style={{ fontFamily: "var(--font-serif)" }} className="text-[20px] leading-none">{greeting}{firstName ? `, ${firstName}` : ""}.</span>
                <span className="text-[13px]" style={{ color: "var(--muted5)" }}>{format(new Date(), "EEEE, MMMM d")}</span>
                <Link href="/dashboard" className="text-[12px] font-semibold" style={{ color: "var(--accent)" }}>Classic view ›</Link>
              </>
            ) : (
              <span className="text-[12px] tracking-[0.14em] uppercase" style={{ color: "var(--muted)" }}>Decide &amp; Do</span>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-3 flex-1 md:flex-none justify-end">
            <button
              onClick={() => { setSearchOpen(true); void fetchMyndlistTemplates(); }}
              className="searchbar flex items-center gap-2 flex-1 min-w-[200px] md:flex-none md:w-[280px] px-4 py-[9px] rounded-[11px] text-left cursor-text"
              style={{ background: "var(--drawer)", border: "1px solid var(--field-bd)" }}
            >
              <Search className="w-4 h-4" style={{ color: "var(--muted)" }} />
              <span className="text-[13px] flex-1 truncate" style={{ color: searchQuery ? "var(--ink)" : "var(--muted)" }}>
                {searchQuery || "Search tasks…"}
              </span>
              {searchQuery && (
                <span
                  role="button"
                  onClick={(e) => { e.stopPropagation(); setSearchQuery(""); }}
                  className="text-[11px] px-1.5 py-0.5 rounded"
                  style={{ background: "var(--chip)", color: "var(--muted)" }}
                >
                  clear
                </span>
              )}
            </button>
            <div className="flex gap-1">
              {anthropicKey.configured && (
                <button className="navbtn" onClick={() => setIsAssistantOpen(true)} title="Assistant">
                  <Sparkles className="w-[17px] h-[17px]" />
                </button>
              )}
              {notifApi && (
                // Socle's bell (src/vendor/socle-bell, never edited here): EisenQ's
                // reminders, plus the notices sent through Socle in live mode, in
                // EisenQ's own look and words (notifications-bell-theme.ts).
                <SocleBell
                  sessionUrl={notifMode === "live" ? "/api/notifications/bell-session" : null}
                  reminders={notifApi}
                  refreshKey={notifRefreshKey}
                  onOpen={openNotificationTarget}
                  onMarkDone={(target) => { if (target.type !== "task") return; const t = tasks.find(x => x._id === target.id); if (t && t.status !== "completed") void handleToggleComplete(t); }}
                  markDoneTypes={BELL_MARK_DONE_TYPES}
                  onOpenSettings={() => openSettings("notifications")}
                  onOpenChange={(open) => { if (open) refreshBellFooter(); }}
                  footer={bellFooter}
                  appearance={BELL_APPEARANCE}
                  labels={BELL_LABELS}
                />
              )}
              <button className="navbtn" onClick={() => setIsCalendarDrawerOpen(true)} title="Today's calendar">
                <CalendarDays className="w-[17px] h-[17px]" />
              </button>
              <button className="navbtn" onClick={() => openChecklistLibrary()} title="Checklist library">
                <ListChecks className="w-[17px] h-[17px]" />
              </button>
              <button className="navbtn" onClick={() => setIsInfoModalOpen(true)} title="About the matrix"
                style={{ fontFamily: "var(--font-serif)", fontStyle: "italic", fontSize: "18px" }}>
                i
              </button>
              <button className="navbtn" onClick={() => {
                const newValue = !isDarkMode;
                setDarkMode(newValue);
                localStorage.setItem("eisenq-dark-mode", String(newValue));
              }} title="Toggle theme">
                {isDarkMode ? <Sun className="w-[17px] h-[17px]" /> : <Moon className="w-[17px] h-[17px]" />}
              </button>
              <button className="navbtn" onClick={() => openSettings("general")} title="Settings">
                <Settings className="w-[17px] h-[17px]" />
              </button>
              <UserButton
                appearance={{ elements: { avatarBox: "w-[38px] h-[38px] rounded-[11px]" } }}
              />
            </div>
          </div>
        </div>

        {/* greeting + weather line + this week's focus */}
        {!modular && greetingBlock}
      </div>

      {/* Calendar Planning Drawer */}
      <AssistantPanel
        open={isAssistantOpen}
        onOpenChange={setIsAssistantOpen}
        onApply={handleApplySuggestion}
        onOpenSettings={() => { setIsAssistantOpen(false); openSettings("integrations", "assistant"); }}
      />

      <Dialog.Root open={isCalendarDrawerOpen} onOpenChange={setIsCalendarDrawerOpen}>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 bg-black/50 z-40 data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0" />
          <Dialog.Content
            className={cn(
              "fixed right-0 top-0 h-full w-full max-w-2xl z-50 shadow-xl",
              "data-[state=open]:animate-in data-[state=closed]:animate-out",
              "data-[state=closed]:slide-out-to-right data-[state=open]:slide-in-from-right",
              "duration-300 ease-in-out",
              "bg-[var(--drawer)] text-[var(--ink)]"
            )}
          >
            <div className="flex flex-col h-full">
              {/* Drawer Header */}
              <div className={cn("flex items-center justify-between p-4 border-b", "border-[var(--drawer-bd)]")}>
                <div className="flex items-center gap-3">
                  <div className="p-2 rounded-lg bg-[#7f6a45]/20">
                    <CalendarDays className="w-5 h-5 text-[var(--accent)]" />
                  </div>
                  <div>
                    <Dialog.Title className="text-lg font-semibold">Task Planning</Dialog.Title>
                    <Dialog.Description className={cn("text-sm", "text-[var(--ink3)]")}>
                      Schedule and organize your tasks
                    </Dialog.Description>
                  </div>
                </div>
                <Dialog.Close asChild>
                  <button
                    className={cn(
                      "p-2 rounded-lg transition-colors",
                      "hover:bg-[var(--hover)] text-[var(--ink3)]"
                    )}
                  >
                    <X className="w-5 h-5" />
                  </button>
                </Dialog.Close>
              </div>

              {/* View Tabs */}
              <div className={cn("p-4 border-b", "border-[var(--drawer-bd)]")}>
                <div className={cn("flex rounded-lg p-1", "bg-[var(--chip)]")}>
                  <button
                    onClick={() => setCalendarView("day")}
                    className={cn(
                      "flex-1 px-4 py-2 rounded-md text-sm font-medium transition-colors flex items-center justify-center gap-2",
                      calendarView === "day"
                        ? "bg-[var(--btn-primary)] text-[var(--btn-fg)]"
                        : "text-[var(--ink3)] hover:text-[var(--ink)]"
                    )}
                  >
                    <Clock className="w-4 h-4" />
                    My Day
                  </button>
                  <button
                    onClick={() => setCalendarView("grid")}
                    className={cn(
                      "flex-1 px-4 py-2 rounded-md text-sm font-medium transition-colors flex items-center justify-center gap-2",
                      calendarView === "grid"
                        ? "bg-[var(--btn-primary)] text-[var(--btn-fg)]"
                        : "text-[var(--ink3)] hover:text-[var(--ink)]"
                    )}
                  >
                    <Columns2 className="w-4 h-4" />
                    Grid
                  </button>
                  <button
                    onClick={() => setCalendarView("week")}
                    className={cn(
                      "flex-1 px-4 py-2 rounded-md text-sm font-medium transition-colors flex items-center justify-center gap-2",
                      calendarView === "week"
                        ? "bg-[var(--btn-primary)] text-[var(--btn-fg)]"
                        : "text-[var(--ink3)] hover:text-[var(--ink)]"
                    )}
                  >
                    <CalendarRange className="w-4 h-4" />
                    My Week
                  </button>
                  <button
                    onClick={() => setCalendarView("month")}
                    className={cn(
                      "flex-1 px-4 py-2 rounded-md text-sm font-medium transition-colors flex items-center justify-center gap-2",
                      calendarView === "month"
                        ? "bg-[var(--btn-primary)] text-[var(--btn-fg)]"
                        : "text-[var(--ink3)] hover:text-[var(--ink)]"
                    )}
                  >
                    <Calendar className="w-4 h-4" />
                    My Month
                  </button>
                </div>
              </div>

              {/* Scrollable Content */}
              <div className="flex-1 overflow-y-auto p-4">
                {/* Navigation */}
                <div className="flex items-center justify-between mb-4">
                  <button
                    onClick={() => navigateCalendar("prev")}
                    className={cn(
                      "p-2 rounded-lg transition-colors",
                      "hover:bg-[var(--hover)] text-[var(--ink3)]"
                    )}
                  >
                    <ChevronLeft className="w-5 h-5" />
                  </button>
                  <div className="text-center">
                    <h3 className="font-semibold text-lg flex items-center justify-center gap-2">
                      {calendarView === "day" && format(selectedDate, "EEEE, MMMM d, yyyy")}
                      {calendarView === "grid" && (gridDays === 1
                        ? format(selectedDate, "EEEE, MMMM d, yyyy")
                        : `${format(selectedDate, "EEE MMM d")} – ${format(addDays(selectedDate, 1), "EEE MMM d")}`)}
                      {calendarView === "week" && `${format(startOfWeek(selectedDate), "MMM d")} - ${format(endOfWeek(selectedDate), "MMM d, yyyy")}`}
                      {calendarView === "month" && format(selectedDate, "MMMM yyyy")}
                      {(planningLoading || socleBusy.loading) && <Loader2 className="w-4 h-4 animate-spin text-[var(--muted)]" />}
                    </h3>
                    {isToday(selectedDate) && (calendarView === "day" || calendarView === "grid") && (
                      <span className="text-xs text-[var(--accent)] font-medium">Today</span>
                    )}
                  </div>
                  <button
                    onClick={() => navigateCalendar("next")}
                    className={cn(
                      "p-2 rounded-lg transition-colors",
                      "hover:bg-[var(--hover)] text-[var(--ink3)]"
                    )}
                  >
                    <ChevronRight className="w-5 h-5" />
                  </button>
                </div>

                {socleOffer.connected && (
                  <p
                    role={socleBusy.trouble || (socleBusyAnswer && !socleBusyAnswer.known) ? "alert" : undefined}
                    className="text-xs text-center text-[var(--muted)] -mt-2 mb-4"
                  >
                    {busyNote(socleBusy, icalFeeds.length > 0)}
                    {!socleBusy.loading && (
                      <>
                        {" · "}
                        <button type="button" onClick={socleBusy.askAgain} className="underline hover:text-[var(--ink)]">
                          Ask again
                        </button>
                      </>
                    )}
                  </p>
                )}

                {/* My Day View */}
                {calendarView === "day" && (() => {
                  const dayTasks = getTasksForDate(selectedDate);
                  const dayEvents = getEventsForDate(selectedDate);
                  const showEventSkeleton = planningLoading && icalFeeds.length > 0;
                  return (
                  <div className="space-y-3">
                    {!showEventSkeleton && dayTasks.length === 0 && dayEvents.length === 0 ? (
                      <div className={cn("text-center py-12 rounded-lg", "bg-[var(--tint)]")}>
                        <CalendarDays className={cn("w-12 h-12 mx-auto mb-3", "text-[var(--muted)]")} />
                        <p className={cn("text-sm", "text-[var(--ink3)]")}>
                          No tasks scheduled for this day
                        </p>
                        <p className={cn("text-xs mt-1", "text-[var(--muted)]")}>
                          Add tasks with due dates to see them here
                        </p>
                      </div>
                    ) : (
                      <>
                      {showEventSkeleton && [1, 2, 3].map((i) => (
                        <div
                          key={`event-skeleton-${i}`}
                          className={cn(
                            "flex items-start gap-4 p-4 rounded-lg border-l-4 border-l-[var(--field-bd)]",
                            "bg-[var(--tint)]"
                          )}
                        >
                          <div className={cn("h-7 w-16 rounded-lg animate-pulse flex-shrink-0", "bg-[var(--line3)]")} />
                          <div className="flex-1 space-y-2">
                            <div className={cn("h-4 w-1/2 rounded animate-pulse", "bg-[var(--line3)]")} />
                            <div className={cn("h-3 w-24 rounded animate-pulse", "bg-[var(--line3)]")} />
                          </div>
                        </div>
                      ))}
                      {!showEventSkeleton && dayEvents.map((ev) => (
                        <div
                          key={ev.id}
                          className={cn(
                            "flex items-start gap-4 p-4 rounded-lg border-l-4 border-l-[var(--accent)]",
                            "bg-[var(--tint)]"
                          )}
                        >
                          <div className={cn(
                            "flex-shrink-0 px-3 py-1 rounded-lg text-sm font-medium",
                            "bg-[var(--field)] border border-[var(--field-bd)]"
                          )}>
                            {ev.allDay ? "All day" : format(new Date(ev.start), "HH:mm")}
                          </div>
                          <div className="flex-1">
                            <h4 className="font-medium flex items-center gap-1.5">
                              <Calendar className="w-3.5 h-3.5 text-[var(--accent)] flex-shrink-0" />
                              {ev.title}
                            </h4>
                            {ev.location && (
                              <p className={cn("text-sm mt-1", "text-[var(--ink3)]")}>
                                {ev.location}
                              </p>
                            )}
                            <span className="inline-flex items-center gap-1 text-xs px-2 py-1 rounded mt-2 bg-[#7f6a45]/15 text-[var(--accent)]">
                              <Calendar className="w-3 h-3" />
                              {ev.calendar}
                            </span>
                          </div>
                        </div>
                      ))}
                      {dayTasks.map((task) => (
                        <div
                          key={task._id}
                          onClick={() => openCalendarTaskForEdit(task)}
                          className={cn(
                            "flex items-start gap-4 p-4 rounded-lg border-l-4 transition-colors cursor-pointer",
                            task.quadrant === "urgent-important" && "border-l-red-500",
                            task.quadrant === "important-not-urgent" && "border-l-yellow-500",
                            task.quadrant === "urgent-not-important" && "border-l-blue-500",
                            task.quadrant === "not-urgent-not-important" && "border-l-green-500",
                            "bg-[var(--tint)] hover:bg-[var(--hover)]"
                          )}
                        >
                          <div className={cn(
                            "flex-shrink-0 px-3 py-1 rounded-lg text-sm font-medium",
                            "bg-[var(--field)] border border-[var(--field-bd)]"
                          )}>
                            {task.dueDate ? format(new Date(task.dueDate), "HH:mm") : "--:--"}
                          </div>
                          <div className="flex-1">
                            <h4 className="font-medium">{task.title}</h4>
                            <p className={cn("text-sm mt-1", "text-[var(--ink3)]")}>
                              {task.description}
                            </p>
                            <div className="flex items-center gap-3 mt-2">
                              <span className={cn(
                                "text-xs px-2 py-1 rounded",
                                task.priority === "high"
                                  ? "bg-red-500/20 text-red-400"
                                  : task.priority === "medium"
                                  ? "bg-yellow-500/20 text-yellow-400"
                                  : "bg-green-500/20 text-green-400"
                              )}>
                                {task.priority}
                              </span>
                              {task.duration && (
                                <span className={cn("text-xs", "text-[var(--muted)]")}>
                                  {task.duration} min
                                </span>
                              )}
                              {task.subtaskCount !== undefined && task.subtaskCount > 0 && (
                                <span className={cn(
                                  "text-xs flex items-center gap-1",
                                  task.subtaskCompletedCount === task.subtaskCount
                                    ? "text-green-500"
                                    : "text-[var(--muted)]"
                                )}>
                                  <CheckCircle2 className="w-3 h-3" />
                                  {task.subtaskCompletedCount}/{task.subtaskCount}
                                </span>
                              )}
                            </div>
                          </div>
                        </div>
                      ))}
                      </>
                    )}
                  </div>
                  );
                })()}

                {/* Grid View */}
                {calendarView === "grid" && (
                  <div className="space-y-3">
                    <div className="flex items-center justify-between">
                      <p className="text-xs text-[var(--muted)]">Click a free slot to plan it · drag a task to move it</p>
                      <div className="flex rounded-md p-0.5 bg-[var(--chip)] text-xs">
                        {([1, 2] as const).map(n => (
                          <button
                            key={n}
                            onClick={() => changeGridDays(n)}
                            className={cn(
                              "px-2.5 py-1 rounded font-medium transition-colors",
                              gridDays === n ? "bg-[var(--btn-primary)] text-[var(--btn-fg)]" : "text-[var(--ink3)] hover:text-[var(--ink)]"
                            )}
                          >
                            {n === 1 ? "1 day" : "2 days"}
                          </button>
                        ))}
                      </div>
                    </div>
                    <PlanningGrid
                      days={Array.from({ length: gridDays }, (_, i) => addDays(startOfDay(selectedDate), i))}
                      events={plannerEvents}
                      tasks={tasks}
                      goals={goals}
                      loading={(planningLoading && icalFeeds.length > 0) || socleBusy.loading}
                      cantTell={socleOffer.connected ? plannerCantTell : undefined}
                      onSchedule={scheduleTaskAt}
                      onOpenTask={openCalendarTaskForEdit}
                      onCreateAt={openCalendarTaskForCreateAt}
                    />
                  </div>
                )}

                {/* My Week View */}
                {calendarView === "week" && (
                  <div className="grid grid-cols-7 gap-2">
                    {/* Day headers */}
                    {["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map((day) => (
                      <div key={day} className={cn("text-center text-xs font-medium py-2", "text-[var(--muted)]")}>
                        {day}
                      </div>
                    ))}
                    {/* Week days */}
                    {getWeekDays().map((day) => {
                      const dayTasks = getTasksForDate(day);
                      const dayEvents = getEventsForDate(day);
                      const shownEvents = dayEvents.slice(0, 2);
                      const shownTasks = dayTasks.slice(0, 3);
                      const overflow = (dayEvents.length - shownEvents.length) + (dayTasks.length - shownTasks.length);
                      return (
                        <div
                          key={day.toISOString()}
                          onClick={() => {
                            setSelectedDate(day);
                            setCalendarView("day");
                          }}
                          className={cn(
                            "min-h-[120px] p-2 rounded-lg cursor-pointer transition-colors border",
                            isToday(day) && "ring-2 ring-[var(--pill-active)]",
                            "bg-[var(--tint)] border-[var(--field-bd)] hover:bg-[var(--hover)]"
                          )}
                        >
                          <div className={cn(
                            "text-sm font-medium mb-2",
                            isToday(day) ? "text-[var(--accent)]" : "text-[var(--ink2)]"
                          )}>
                            {format(day, "d")}
                          </div>
                          <div className="space-y-1">
                            {shownEvents.map((ev) => (
                              <div
                                key={ev.id}
                                data-tooltip={`${ev.allDay ? "All day" : format(new Date(ev.start), "HH:mm")} - ${ev.title} (${ev.calendar})`}
                                className="tooltip-task text-xs p-1.5 rounded truncate bg-[#7f6a45]/15 text-[var(--accent)]"
                              >
                                {ev.allDay ? "" : format(new Date(ev.start), "HH:mm") + " "}{ev.title}
                              </div>
                            ))}
                            {shownTasks.map((task) => (
                              <div
                                key={task._id}
                                data-tooltip={`${task.dueDate ? format(new Date(task.dueDate), "HH:mm") + " - " : ""}${task.title}`}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  openCalendarTaskForEdit(task);
                                }}
                                className={cn(
                                  "tooltip-task text-xs p-1.5 rounded truncate cursor-pointer hover:opacity-80 transition-opacity",
                                  task.quadrant === "urgent-important" && "bg-red-500/20 text-red-400",
                                  task.quadrant === "important-not-urgent" && "bg-yellow-500/20 text-yellow-400",
                                  task.quadrant === "urgent-not-important" && "bg-blue-500/20 text-[var(--accent)]",
                                  task.quadrant === "not-urgent-not-important" && "bg-green-500/20 text-green-400"
                                )}
                              >
                                {task.dueDate ? format(new Date(task.dueDate), "HH:mm") : ""} {task.title}
                              </div>
                            ))}
                            {overflow > 0 && (
                              <div className={cn("text-xs", "text-[var(--muted)]")}>
                                +{overflow} more
                              </div>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}

                {/* My Month View */}
                {calendarView === "month" && (
                  <div>
                    {/* Day headers */}
                    <div className="grid grid-cols-7 gap-1 mb-2">
                      {["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map((day) => (
                        <div key={day} className={cn("text-center text-xs font-medium py-2", "text-[var(--muted)]")}>
                          {day}
                        </div>
                      ))}
                    </div>
                    {/* Month days */}
                    <div className="grid grid-cols-7 gap-1">
                      {getMonthDays().map((day, index) => {
                        const dayTasks = getTasksForDate(day);
                        const dayEvents = getEventsForDate(day);
                        const isCurrentMonth = isSameMonth(day, selectedDate);
                        return (
                          <div
                            key={index}
                            onClick={() => {
                              setSelectedDate(day);
                              setCalendarView("day");
                            }}
                            className={cn(
                              "min-h-[80px] p-1.5 rounded-lg cursor-pointer transition-colors border",
                              isToday(day) && "ring-2 ring-[var(--pill-active)]",
                              !isCurrentMonth && "opacity-40",
                              darkMode
                                ? "bg-[var(--tint)] border-[var(--field-bd)] hover:bg-[var(--hover)]"
                                : "bg-[var(--tint)] border-[var(--field-bd)] hover:bg-[var(--hover)]"
                            )}
                          >
                            <div className={cn(
                              "text-xs font-medium mb-1",
                              isToday(day) ? "text-[var(--accent)]" : "text-[var(--ink2)]"
                            )}>
                              {format(day, "d")}
                            </div>
                            <div className="space-y-0.5">
                              {dayEvents.slice(0, 1).map((ev) => (
                                <div
                                  key={ev.id}
                                  data-tooltip={`${ev.allDay ? "All day" : format(new Date(ev.start), "HH:mm")} - ${ev.title} (${ev.calendar})`}
                                  className="tooltip-task text-xs p-1 rounded truncate bg-[#7f6a45]/15 text-[var(--accent)]"
                                >
                                  {ev.title}
                                </div>
                              ))}
                              {dayTasks.slice(0, 2).map((task) => (
                                <div
                                  key={task._id}
                                  data-tooltip={`${task.dueDate ? format(new Date(task.dueDate), "HH:mm") + " - " : ""}${task.title}`}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    openCalendarTaskForEdit(task);
                                  }}
                                  className={cn(
                                    "tooltip-task text-xs p-1 rounded truncate cursor-pointer hover:opacity-80 transition-opacity",
                                    task.quadrant === "urgent-important" && "bg-red-500/20 text-red-400",
                                    task.quadrant === "important-not-urgent" && "bg-yellow-500/20 text-yellow-400",
                                    task.quadrant === "urgent-not-important" && "bg-blue-500/20 text-[var(--accent)]",
                                    task.quadrant === "not-urgent-not-important" && "bg-green-500/20 text-green-400"
                                  )}
                                >
                                  {task.title}
                                </div>
                              ))}
                              {/* Dots indicator for additional tasks/events */}
                              {(dayTasks.length > 2 || dayEvents.length > 1) && (
                                <div className="flex gap-0.5">
                                  {dayEvents.slice(1, 4).map((ev) => (
                                    <div
                                      key={ev.id}
                                      data-tooltip={`${ev.allDay ? "All day" : format(new Date(ev.start), "HH:mm")} - ${ev.title} (${ev.calendar})`}
                                      className="tooltip-task w-1.5 h-1.5 rounded-full bg-[var(--accent)]"
                                    />
                                  ))}
                                  {dayTasks.slice(2, 5).map((task) => (
                                    <div
                                      key={task._id}
                                      data-tooltip={`${task.dueDate ? format(new Date(task.dueDate), "HH:mm") + " - " : ""}${task.title}`}
                                      className={cn(
                                        "tooltip-task w-1.5 h-1.5 rounded-full cursor-pointer",
                                        task.quadrant === "urgent-important" && "bg-red-500",
                                        task.quadrant === "important-not-urgent" && "bg-yellow-500",
                                        task.quadrant === "urgent-not-important" && "bg-blue-500",
                                        task.quadrant === "not-urgent-not-important" && "bg-green-500"
                                      )}
                                    />
                                  ))}
                                  {dayTasks.length > 5 && (
                                    <span className={cn("text-xs", "text-[var(--muted)]")}>
                                      +{dayTasks.length - 5}
                                    </span>
                                  )}
                                </div>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>

              {/* Drawer Footer */}
              <div className={cn("p-4 border-t flex gap-3", "border-[var(--drawer-bd)]")}>
                <button
                  onClick={() => setSelectedDate(new Date())}
                  className={cn(
                    "flex-1 px-4 py-2 rounded-lg text-sm font-medium transition-colors",
                    "bg-[var(--chip)] hover:brightness-95 text-[var(--ink)]"
                  )}
                >
                  Go to Today
                </button>
                <button
                  onClick={openCalendarTaskForCreate}
                  className="flex-1 px-4 py-2 bg-[var(--btn-primary)] text-[var(--btn-fg)] rounded-lg text-sm font-medium hover:brightness-95 transition-colors flex items-center justify-center gap-2"
                >
                  <Plus className="w-4 h-4" />
                  Add Task
                </button>
              </div>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

      {/* Calendar Task Edit Modal */}
      <Dialog.Root open={isCalendarTaskModalOpen} onOpenChange={setIsCalendarTaskModalOpen}>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 bg-black/50 z-[100]" />
          <Dialog.Content
            className={cn(
              "fixed left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 z-[101]",
              "w-[calc(100%-2rem)] max-w-md max-h-[85vh] overflow-y-auto rounded-lg p-4 md:p-6",
              "bg-[var(--drawer)] text-[var(--ink)]"
            )}
          >
            <div className="flex items-center justify-between mb-4 md:mb-6">
              <div className="flex items-center gap-3">
                <Dialog.Title className="text-lg md:text-xl font-semibold">
                  {editingCalendarTask ? "Edit Task" : "New Task"}
                </Dialog.Title>
                {editingCalendarTask && (
                  <>
                    <button
                      onClick={handleMoveToTomorrow}
                      className={cn(
                        "flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium transition-colors",
                        darkMode
                          ? "bg-[#7f6a45]/20 text-[var(--accent)] hover:brightness-110"
                          : "bg-[var(--chip)] text-[var(--accent)] hover:brightness-95"
                      )}
                    >
                      <ArrowRight className="w-3.5 h-3.5" />
                      Tomorrow
                    </button>
                    <DropdownMenu.Root>
                      <DropdownMenu.Trigger asChild>
                        <button
                          className={cn(
                            "flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium transition-colors",
                            darkMode
                              ? "bg-green-600/20 text-green-400 hover:bg-green-600/30"
                              : "bg-green-100 text-green-700 hover:bg-green-200"
                          )}
                        >
                          <Share2 className="w-3.5 h-3.5" />
                          Export
                        </button>
                      </DropdownMenu.Trigger>
                      <DropdownMenu.Portal>
                        <DropdownMenu.Content
                          className={cn(
                            "min-w-[180px] rounded-lg p-1.5 shadow-lg z-[200]",
                            "bg-[var(--drawer)] border border-[var(--drawer-bd)]"
                          )}
                          sideOffset={5}
                        >
                          <DropdownMenu.Item
                            className={cn(
                              "flex items-center gap-2 px-3 py-2 rounded-md text-sm cursor-pointer outline-none",
                              "hover:bg-[var(--hover)] text-[var(--ink2)]"
                            )}
                            onClick={() => {
                              const dateObj = calendarTaskForm.date;
                              const [hours, minutes] = calendarTaskForm.time.split(':');
                              const startDate = new Date(dateObj.getFullYear(), dateObj.getMonth(), dateObj.getDate(), parseInt(hours ?? "9"), parseInt(minutes ?? "0"));
                              const endDate = new Date(startDate.getTime() + (calendarTaskForm.duration || 30) * 60 * 1000);
                              addToCalendar({ title: calendarTaskForm.title, description: calendarTaskForm.description, startDate, endDate }, 'google');
                              toast.success("Opening Google Calendar");
                            }}
                          >
                            <Calendar className="w-4 h-4 text-red-500" />
                            Google Calendar
                          </DropdownMenu.Item>
                          <DropdownMenu.Item
                            className={cn(
                              "flex items-center gap-2 px-3 py-2 rounded-md text-sm cursor-pointer outline-none",
                              "hover:bg-[var(--hover)] text-[var(--ink2)]"
                            )}
                            onClick={() => {
                              const dateObj = calendarTaskForm.date;
                              const [hours, minutes] = calendarTaskForm.time.split(':');
                              const startDate = new Date(dateObj.getFullYear(), dateObj.getMonth(), dateObj.getDate(), parseInt(hours ?? "9"), parseInt(minutes ?? "0"));
                              const endDate = new Date(startDate.getTime() + (calendarTaskForm.duration || 30) * 60 * 1000);
                              addToCalendar({ title: calendarTaskForm.title, description: calendarTaskForm.description, startDate, endDate }, 'outlook');
                              toast.success("Opening Outlook Calendar");
                            }}
                          >
                            <Calendar className="w-4 h-4 text-[var(--accent)]" />
                            Outlook.com
                          </DropdownMenu.Item>
                          <DropdownMenu.Item
                            className={cn(
                              "flex items-center gap-2 px-3 py-2 rounded-md text-sm cursor-pointer outline-none",
                              "hover:bg-[var(--hover)] text-[var(--ink2)]"
                            )}
                            onClick={() => {
                              const dateObj = calendarTaskForm.date;
                              const [hours, minutes] = calendarTaskForm.time.split(':');
                              const startDate = new Date(dateObj.getFullYear(), dateObj.getMonth(), dateObj.getDate(), parseInt(hours ?? "9"), parseInt(minutes ?? "0"));
                              const endDate = new Date(startDate.getTime() + (calendarTaskForm.duration || 30) * 60 * 1000);
                              addToCalendar({ title: calendarTaskForm.title, description: calendarTaskForm.description, startDate, endDate }, 'office365');
                              toast.success("Opening Office 365 Calendar");
                            }}
                          >
                            <Calendar className="w-4 h-4 text-blue-600" />
                            Office 365
                          </DropdownMenu.Item>
                          <DropdownMenu.Item
                            className={cn(
                              "flex items-center gap-2 px-3 py-2 rounded-md text-sm cursor-pointer outline-none",
                              "hover:bg-[var(--hover)] text-[var(--ink2)]"
                            )}
                            onClick={() => {
                              const dateObj = calendarTaskForm.date;
                              const [hours, minutes] = calendarTaskForm.time.split(':');
                              const startDate = new Date(dateObj.getFullYear(), dateObj.getMonth(), dateObj.getDate(), parseInt(hours ?? "9"), parseInt(minutes ?? "0"));
                              const endDate = new Date(startDate.getTime() + (calendarTaskForm.duration || 30) * 60 * 1000);
                              addToCalendar({ title: calendarTaskForm.title, description: calendarTaskForm.description, startDate, endDate }, 'yahoo');
                              toast.success("Opening Yahoo Calendar");
                            }}
                          >
                            <Calendar className="w-4 h-4 text-purple-500" />
                            Yahoo Calendar
                          </DropdownMenu.Item>
                          <DropdownMenu.Separator className={cn("h-px my-1", "bg-[var(--line3)]")} />
                          <DropdownMenu.Item
                            className={cn(
                              "flex items-center gap-2 px-3 py-2 rounded-md text-sm cursor-pointer outline-none",
                              "hover:bg-[var(--hover)] text-[var(--ink2)]"
                            )}
                            onClick={() => {
                              const dateObj = calendarTaskForm.date;
                              const [hours, minutes] = calendarTaskForm.time.split(':');
                              const startDate = new Date(dateObj.getFullYear(), dateObj.getMonth(), dateObj.getDate(), parseInt(hours ?? "9"), parseInt(minutes ?? "0"));
                              const endDate = new Date(startDate.getTime() + (calendarTaskForm.duration || 30) * 60 * 1000);
                              addToCalendar({ title: calendarTaskForm.title, description: calendarTaskForm.description, startDate, endDate }, 'ics');
                              toast.success("Downloading .ics file");
                            }}
                          >
                            <Download className="w-4 h-4 text-[var(--muted)]" />
                            Download .ics
                          </DropdownMenu.Item>
                        </DropdownMenu.Content>
                      </DropdownMenu.Portal>
                    </DropdownMenu.Root>
                  </>
                )}
              </div>
              <Dialog.Close asChild>
                <button
                  className={cn(
                    "p-1.5 md:p-2 rounded-lg",
                    "hover:bg-[var(--hover)]"
                  )}
                >
                  <X className="w-4 h-4 md:w-5 md:h-5" />
                </button>
              </Dialog.Close>
            </div>

            <div className="space-y-4">
              {/* Title */}
              <div>
                <label className={cn("block text-sm font-medium mb-2", "text-[var(--ink2)]")}>
                  Task Title
                </label>
                <input
                  type="text"
                  value={calendarTaskForm.title}
                  onChange={(e) => setCalendarTaskForm(prev => ({ ...prev, title: e.target.value }))}
                  placeholder="Enter task title..."
                  className={cn(
                    "w-full px-4 py-2 rounded-lg border focus:outline-none focus:ring-2 focus:ring-[var(--pill-active)]",
                    darkMode
                      ? "bg-[var(--field)] border-[var(--field-bd)] text-[var(--ink)]"
                      : "bg-[var(--field)] border-[var(--field-bd)] text-[var(--ink)]"
                  )}
                />
              </div>

              {/* Description */}
              <div>
                <label className={cn("block text-sm font-medium mb-2", "text-[var(--ink2)]")}>
                  Description
                </label>
                <textarea
                  value={calendarTaskForm.description}
                  onChange={(e) => setCalendarTaskForm(prev => ({ ...prev, description: e.target.value }))}
                  placeholder="Add task description..."
                  rows={2}
                  className={cn(
                    "w-full px-4 py-2 rounded-lg border focus:outline-none focus:ring-2 focus:ring-[var(--pill-active)]",
                    darkMode
                      ? "bg-[var(--field)] border-[var(--field-bd)] text-[var(--ink)]"
                      : "bg-[var(--field)] border-[var(--field-bd)] text-[var(--ink)]"
                  )}
                />
              </div>

              {/* Date and Time Row */}
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className={cn("block text-sm font-medium mb-2", "text-[var(--ink2)]")}>
                    Date
                  </label>
                  <input
                    type="date"
                    min={format(new Date(), "yyyy-MM-dd")}
                    value={format(calendarTaskForm.date, "yyyy-MM-dd")}
                    onChange={(e) => {
                      // Parse date parts to avoid timezone shift issues
                      const [year, month, day] = e.target.value.split('-').map(Number);
                      const newDate = new Date(year ?? 2025, (month ?? 1) - 1, day ?? 1, 12, 0, 0);
                      // Ignore past dates — scheduling is forward-only
                      if (newDate < startOfDay(new Date())) return;
                      setCalendarTaskForm(prev => ({ ...prev, date: newDate }));
                    }}
                    className={cn(
                      "w-full px-4 py-2 rounded-lg border focus:outline-none focus:ring-2 focus:ring-[var(--pill-active)]",
                      darkMode
                        ? "bg-[var(--field)] border-[var(--field-bd)] text-[var(--ink)]"
                        : "bg-[var(--field)] border-[var(--field-bd)] text-[var(--ink)]"
                    )}
                  />
                </div>
                <div>
                  <label className={cn("block text-sm font-medium mb-2", "text-[var(--ink2)]")}>
                    Time
                  </label>
                  <input
                    type="time"
                    value={calendarTaskForm.time}
                    onChange={(e) => setCalendarTaskForm(prev => ({ ...prev, time: e.target.value }))}
                    className={cn(
                      "w-full px-4 py-2 rounded-lg border focus:outline-none focus:ring-2 focus:ring-[var(--pill-active)]",
                      darkMode
                        ? "bg-[var(--field)] border-[var(--field-bd)] text-[var(--ink)]"
                        : "bg-[var(--field)] border-[var(--field-bd)] text-[var(--ink)]"
                    )}
                  />
                </div>
              </div>

              {/* Duration */}
              <div>
                <label className={cn("block text-sm font-medium mb-2", "text-[var(--ink2)]")}>
                  Duration (minutes)
                </label>
                <select
                  value={calendarTaskForm.duration}
                  onChange={(e) => setCalendarTaskForm(prev => ({ ...prev, duration: Number(e.target.value) }))}
                  className={cn(
                    "w-full px-4 py-2 rounded-lg border focus:outline-none focus:ring-2 focus:ring-[var(--pill-active)]",
                    "bg-[var(--field)] border-[var(--field-bd)] text-[var(--ink)]"
                  )}
                >
                  <option value={15}>15 minutes</option>
                  <option value={30}>30 minutes</option>
                  <option value={45}>45 minutes</option>
                  <option value={60}>1 hour</option>
                  <option value={90}>1.5 hours</option>
                  <option value={120}>2 hours</option>
                  <option value={180}>3 hours</option>
                </select>
              </div>

              {/* Quadrant */}
              <div>
                <label className={cn("block text-sm font-medium mb-2", "text-[var(--ink2)]")}>
                  Quadrant
                </label>
                <select
                  value={calendarTaskForm.quadrant}
                  onChange={(e) => setCalendarTaskForm(prev => ({ ...prev, quadrant: e.target.value as TaskQuadrant }))}
                  className={cn(
                    "w-full px-4 py-2 rounded-lg border focus:outline-none focus:ring-2 focus:ring-[var(--pill-active)]",
                    "bg-[var(--field)] border-[var(--field-bd)] text-[var(--ink)]"
                  )}
                >
                  <option value="urgent-important">Urgent & Important (Do First)</option>
                  <option value="important-not-urgent">Important & Not Urgent (Schedule)</option>
                  <option value="urgent-not-important">Urgent & Not Important (Delegate)</option>
                  <option value="not-urgent-not-important">Not Urgent & Not Important (Eliminate)</option>
                </select>
              </div>

              {/* Priority */}
              <div>
                <label className={cn("block text-sm font-medium mb-2", "text-[var(--ink2)]")}>
                  Priority
                </label>
                <select
                  value={calendarTaskForm.priority}
                  onChange={(e) => setCalendarTaskForm(prev => ({ ...prev, priority: e.target.value as TaskPriority }))}
                  className={cn(
                    "w-full px-4 py-2 rounded-lg border focus:outline-none focus:ring-2 focus:ring-[var(--pill-active)]",
                    "bg-[var(--field)] border-[var(--field-bd)] text-[var(--ink)]"
                  )}
                >
                  <option value="high">High Priority</option>
                  <option value="medium">Medium Priority</option>
                  <option value="low">Low Priority</option>
                </select>
              </div>

              {/* Goal */}
              {(goals.length > 0 || calendarTaskForm.goalId) && (
                <div>
                  <label className={cn("block text-sm font-medium mb-2", "text-[var(--ink2)]")}>
                    Goal (optional)
                  </label>
                  <select
                    value={calendarTaskForm.goalId}
                    onChange={(e) => setCalendarTaskForm(prev => ({ ...prev, goalId: e.target.value }))}
                    className={cn(
                      "w-full px-4 py-2 rounded-lg border focus:outline-none focus:ring-2 focus:ring-[var(--pill-active)]",
                      darkMode
                        ? "bg-[var(--field)] border-[var(--field-bd)] text-[var(--ink)]"
                        : "bg-[var(--field)] border-[var(--field-bd)] text-[var(--ink)]"
                    )}
                  >
                    {renderGoalSelectOptions(calendarTaskForm.goalId)}
                  </select>
                </div>
              )}
            </div>

            {/* Action Buttons */}
            <div className="flex gap-3 mt-6">
              {editingCalendarTask && (
                <button
                  onClick={handleDeleteCalendarTask}
                  className={cn(
                    "px-4 py-2 rounded-lg font-medium transition-colors",
                    "bg-red-500/20 text-red-400 hover:bg-red-500/30"
                  )}
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              )}
              <Dialog.Close asChild>
                <button
                  className={cn(
                    "flex-1 px-4 py-2 rounded-lg font-medium transition-colors",
                    "bg-[var(--chip)] hover:brightness-95 text-[var(--ink)]"
                  )}
                >
                  Cancel
                </button>
              </Dialog.Close>
              <button
                onClick={handleSaveCalendarTask}
                disabled={!calendarTaskForm.title.trim()}
                className="flex-1 px-4 py-2 bg-[var(--btn-primary)] text-[var(--btn-fg)] rounded-lg font-medium hover:brightness-95 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {editingCalendarTask ? "Update" : "Create"}
              </button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

      {/* Modular layout only: PanelRow and Panel render just their children on /dashboard. */}
      <PanelRow modular={modular} order={panels.order} onMove={panels.move}>
      {!modular && todaySections}
      <Panel id="matrix" modular={modular} open={panels.open.matrix} title="Priority Matrix" onHide={() => void togglePanel("matrix")} className="lg:flex-1"
        drawer={{ open: taskOpen, slotRef: setTaskSlot }}
        actions={<QuadrantFilter items={MATRIX_ORDER.map((q) => ({ id: q, label: MATRIX_META[q].name, color: MATRIX_META[q].color }))}
          hidden={quadrantFilter.hidden} onToggle={quadrantFilter.toggle} />}>
      {modular && !taskOpen && greetingBlock}
      {/* ===== Priority Matrix (hero) ===== */}
      <div className={modular ? "" : "mx-auto max-w-[1320px] px-5 md:px-10 pb-16"}>
        <div className={modular ? cn("flex flex-wrap items-baseline gap-3", searchQuery.trim() ? "mb-3" : "hidden") : "flex flex-wrap items-baseline gap-3 mt-2 mb-[18px]"}>
          {!modular && <span style={{ fontFamily: "var(--font-serif)" }} className="text-[23px] md:text-[26px]">Priority Matrix</span>}
          {!modular && <span className="text-[13px]" style={{ color: "var(--muted)" }}>four quadrants, one clear next move each</span>}
          {searchQuery.trim() && (
            <span className="text-[13px] inline-flex items-center gap-2 rounded-[8px]" style={{ padding: "3px 10px", background: "var(--chip)", color: "var(--ink2)" }}>
              Filtered by “{searchQuery.trim()}”
              <button onClick={() => setSearchQuery("")} className="font-semibold hover:underline" style={{ color: "var(--accent)" }}>Show all</button>
            </span>
          )}
        </div>
        {isLoading ? (
          <div className={matrixGridCls}>
            {Array.from({ length: 4 }).map((_, i) => (
              <div key={i} className="rounded-2xl min-h-[300px]"
                style={{ background: "var(--surface)", border: "1px solid var(--surface-bd)", boxShadow: "0 14px 34px -20px rgba(70,55,30,0.45)", padding: "18px 22px" }}>
                <div className="skel" style={{ width: 110, height: 20, marginBottom: 22 }} />
                <div className="skel" style={{ width: "100%", height: 46, marginBottom: 18 }} />
                <div className="skel" style={{ width: "80%", height: 14, marginBottom: 11 }} />
                <div className="skel" style={{ width: "70%", height: 14, marginBottom: 11 }} />
                <div className="skel" style={{ width: "60%", height: 14 }} />
              </div>
            ))}
          </div>
        ) : (
          <div className={matrixGridCls}>
            {visibleQuadrants.map((quadrant) => {
              // While a search filters the matrix, an empty quadrant means "no
              // match", not "nothing to do"; say so rather than the calm default.
              const meta = searchQuery.trim()
                ? { ...MATRIX_META[quadrant], emptyTitle: `No matches for “${searchQuery.trim()}”.`, emptySub: "Choose Show all to see every task." }
                : MATRIX_META[quadrant];
              const { nextAction, upNext, cleared } = getQuadrantView(quadrant);
              const quickVal = quickTaskInputs[quadrant];
              if (DELEGATE_PROTOTYPE && quadrant === "urgent-not-important") {
                const findTask = (id: string) => tasks.find(t => t._id === id);
                return (
                  <DelegateQuadrant
                    key={quadrant}
                    tasks={getOrderedQuadrantTasks(quadrant).filter(t => t.status !== "completed")}
                    meta={meta}
                    quickValue={quickVal}
                    onQuickChange={(value) => setQuickTaskInputs(prev => ({ ...prev, [quadrant]: value }))}
                    onQuickAdd={() => void handleQuickAddTask(quadrant, quickVal)}
                    onOpenTask={(id) => { const t = findTask(id); if (t) void openTaskForEdit(t); }}
                    onToggleStep={(taskId, checklistId, stepId) => {
                      const checklist = findTask(taskId)?.checklists?.find(c => c.id === checklistId);
                      if (checklist) handleToggleChecklistStep(taskId, checklist, stepId);
                    }}
                    onCompleteTask={(id) => { const t = findTask(id); if (t) void handleToggleComplete(t); }}
                    onTaskPatch={(id, patch) => setTasks((prev) => prev.map((t) => (t._id === id ? { ...t, ...(patch as Partial<Task>) } : t)))}
                  />
                );
              }
              return (
                <div key={quadrant} className="rounded-2xl overflow-hidden flex flex-col min-h-[300px]"
                  style={{ background: "var(--surface)", border: "1px solid var(--surface-bd)", boxShadow: "0 14px 34px -20px rgba(70,55,30,0.45)" }}>
                  {/* quadrant header */}
                  <div className="flex items-start justify-between px-[22px] py-[15px]" style={{ borderBottom: "1px solid var(--line2)" }}>
                    <div>
                      <div className="flex items-center gap-[9px]">
                        <span className="w-[9px] h-[9px] rounded-full shrink-0" style={{ background: meta.color }} />
                        <span style={{ fontFamily: "var(--font-serif)", color: "var(--ink)" }} className="text-[24px] leading-tight">{meta.name}</span>
                      </div>
                      <div className="text-[11px] tracking-[0.12em] uppercase mt-[3px] ml-[18px]" style={{ color: "var(--muted3)" }}>{meta.subtitle}</div>
                    </div>
                    <span style={{ fontFamily: "var(--font-serif)", color: "var(--num)" }} className="text-[15px]">{meta.index}</span>
                  </div>
                  {/* quadrant body */}
                  <div className="px-[22px] pt-5 pb-[22px] flex-1 flex flex-col">
                    {(nextAction ?? cleared) ? (
                      <>
                        {!nextAction ? (
                          <div style={{ borderLeft: "2px solid var(--line)", paddingLeft: 14 }}>
                            <span className="text-[11px] tracking-[0.1em] uppercase" style={{ color: "var(--muted3)" }}>{meta.nextLabel}</span>
                            <div className="text-[14px] mt-[3px]" style={{ color: "var(--muted3)" }}>
                              None chosen — promote one from Up next.
                            </div>
                          </div>
                        ) : (
                        <div style={{ borderLeft: `2px solid ${meta.color}`, paddingLeft: 14,
                          ...(taskOpen && editingTask?._id === nextAction._id ? { background: "var(--chip)", boxShadow: "6px 0 0 6px var(--chip)", borderRadius: "0 6px 6px 0" } : {}) }}>
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-[11px] tracking-[0.1em] uppercase" style={{ color: "var(--muted3)" }}>{meta.nextLabel}</span>
                            <button onClick={() => handleDemoteNextAction(quadrant)} title="Demote — leave no next action"
                              className="shrink-0 p-0.5 rounded outline-none opacity-40 hover:opacity-100 transition-opacity" style={{ color: "var(--muted4)" }}>
                              <ChevronDown className="w-[14px] h-[14px]" />
                            </button>
                          </div>
                          <div className="flex items-start gap-[11px] mt-[3px]">
                            <span className={cn("qcheck", nextAction.status === "completed" && "checked")}
                              style={{ marginTop: 5, opacity: nextAction.status !== "completed" && checklistGate(nextAction) ? 0.5 : undefined }}
                              title={checklistGate(nextAction) ? `${checklistGate(nextAction)!.remaining} required step${checklistGate(nextAction)!.remaining === 1 ? "" : "s"} left on ${checklistGate(nextAction)!.name}` : undefined}
                              onClick={() => void handleToggleComplete(nextAction)} />
                            <div className="text-[17px] font-semibold cursor-pointer" onClick={() => void openTaskForEdit(nextAction)} style={{ color: "var(--ink)", textDecoration: nextAction.status === "completed" ? "line-through" : undefined }}>
                              {nextAction.title}
                              {goalIconOf(nextAction.goalId ? goalsById.get(nextAction.goalId) : undefined) && (
                                <span className="inline-block align-middle ml-1.5 text-[14px] leading-none"
                                  title={`Goal: ${goalsById.get(nextAction.goalId!)?.title ?? ""}`}>
                                  {goalIconOf(goalsById.get(nextAction.goalId!))}
                                </span>
                              )}
                              {nextAction.linkedParentId && (
                                <span className="inline-flex items-center align-middle ml-1.5" title={`Part of: ${linkedParentTitle(nextAction) ?? "another task"}`} style={{ color: "var(--muted3)" }}>
                                  <Link2 className="w-[14px] h-[14px]" />
                                </span>
                              )}
                              {sourceIcon(nextAction, 14, "inline-flex items-center align-middle ml-1.5")}
                              {staleAge(nextAction, 12) && <span className="ml-1.5 align-middle">{staleAge(nextAction, 12)}</span>}
                              {nextAction.dueDate && nextAction.status !== "completed" && (
                                isTaskOverdue(nextAction) ? (
                                  <span className="text-[12px] font-normal" style={{ color: "var(--tag-fg)" }}> · overdue {format(new Date(nextAction.dueDate), "MMM d")}</span>
                                ) : (
                                  <span className="text-[12px] font-normal" style={{ color: "var(--muted3)" }}> · {format(new Date(nextAction.dueDate), "MMM d")}</span>
                                )
                              )}
                              {formatShortDuration(nextAction.duration) && nextAction.status !== "completed" && (
                                <span className="text-[12px] font-normal" style={{ color: "var(--muted4)" }}> · {formatShortDuration(nextAction.duration)}</span>
                              )}
                              {gateHintTaskId === nextAction._id && checklistGate(nextAction) && (
                                <span className="text-[12px] font-normal" style={{ color: "var(--tag-fg)" }}>
                                  {" "}· {checklistGate(nextAction)!.remaining} required step{checklistGate(nextAction)!.remaining === 1 ? "" : "s"} left on {checklistGate(nextAction)!.name}
                                </span>
                              )}
                            </div>
                            {quadrant === SCHEDULE_QUADRANT && !nextAction.dueDate && nextAction.status !== "completed" && (
                              <span className="mt-[5px]">{renderScheduleButton(nextAction, "md")}</span>
                            )}
                          </div>
                          {/* Presence only - no fraction, no bar. The hero names the next move;
                              a count here invites auditing instead of doing. */}
                          {(nextAction.checklists ?? []).length > 0 && (
                            <div className="flex items-center gap-1.5 mt-2 text-[11px] cursor-pointer"
                              style={{ color: "var(--muted3)" }}
                              onClick={() => void openTaskForEdit(nextAction)}>
                              <ListChecks className="w-[11px] h-[11px] shrink-0" />
                              <span className="truncate">
                                {[...(nextAction.checklists ?? [])].sort((a, b) => a.order - b.order)[0]!.name}
                                {(nextAction.checklists ?? []).length > 1 && ` +${(nextAction.checklists ?? []).length - 1}`}
                              </span>
                            </div>
                          )}
                        </div>
                        )}
                        {upNext.length > 0 && (
                          <div className="mt-4 pt-[15px]" style={{ borderTop: "1px solid var(--line2)" }}>
                            <div className="text-[10px] tracking-[0.12em] uppercase mb-3" style={{ color: "var(--muted4)" }}>Up next</div>
                            <DndContext id={`tasks-${quadrant}`} sensors={taskSensors} collisionDetection={closestCenter}
                              modifiers={[lockToVerticalAxis]} onDragEnd={handleTaskDragEnd}>
                            <SortableContext items={upNext.map(t => t._id)} strategy={verticalListSortingStrategy}>
                            <div className="flex flex-col gap-[11px]">
                              {upNext.map((t, i) => {
                                // Rows are grouped scheduled → unscheduled → completed.
                                // Mark each boundary once, the first time it's crossed.
                                const prev = i === 0 ? nextAction : upNext[i - 1];
                                const done = t.status === "completed";
                                const prevDone = prev?.status === "completed";
                                const showCompletedDivider = done && !prevDone;
                                const showUnscheduledDivider = !done && !t.dueDate && !!prev?.dueDate;
                                // Dated tasks follow their due date and done ones sink, so
                                // only unscheduled open tasks can be dragged.
                                const draggable = !done && !t.dueDate;
                                return (
                                <Fragment key={t._id}>
                                {showUnscheduledDivider && (
                                  <div className="flex items-center gap-2 pt-[7px] pb-[1px]">
                                    <span className="text-[10px] tracking-[0.12em] uppercase shrink-0" style={{ color: "var(--muted4)" }}>Unscheduled</span>
                                    <span className="flex-1 h-px" style={{ background: "var(--line2)" }} />
                                  </div>
                                )}
                                {showCompletedDivider && (
                                  <div className="flex items-center gap-2 pt-[7px] pb-[1px]">
                                    <span className="text-[10px] tracking-[0.12em] uppercase shrink-0" style={{ color: "var(--muted4)" }}>Completed</span>
                                    <span className="flex-1 h-px" style={{ background: "var(--line2)" }} />
                                  </div>
                                )}
                                <SortableTaskRow id={t._id} disabled={!draggable} selected={taskOpen && editingTask?._id === t._id}>
                                {(handle) => (<>
                                  <span className={cn("qcheck", t.status === "completed" && "checked")}
                                    style={{ opacity: t.status !== "completed" && checklistGate(t) ? 0.5 : undefined }}
                                    title={checklistGate(t) ? `${checklistGate(t)!.remaining} required step${checklistGate(t)!.remaining === 1 ? "" : "s"} left on ${checklistGate(t)!.name}` : undefined}
                                    onClick={() => void handleToggleComplete(t)} />
                                  <span className="text-[14px] cursor-pointer flex-1 min-w-0 truncate" onClick={() => void openTaskForEdit(t)}
                                    style={{ color: t.status === "completed" ? "var(--strike)" : "var(--ink3)", textDecoration: t.status === "completed" ? "line-through" : undefined }}>
                                    {t.title}
                                  </span>
                                  {gateHintTaskId === t._id && checklistGate(t) && (
                                    <span onClick={() => { setExpandedTaskChecklistIds(new Set([checklistGate(t)!.checklistId])); void openTaskForEdit(t); }}
                                      className="shrink-0 text-[10px] px-[7px] py-px rounded-[5px] cursor-pointer"
                                      style={{ color: "var(--tag-fg)", background: "var(--tag-bg)" }}>
                                      {checklistGate(t)!.remaining} required left on {checklistGate(t)!.name}
                                    </span>
                                  )}
                                  {goalIconOf(t.goalId ? goalsById.get(t.goalId) : undefined) && (
                                    <span className="shrink-0 text-[13px] leading-none"
                                      title={`Goal: ${goalsById.get(t.goalId!)?.title ?? ""}`}>
                                      {goalIconOf(goalsById.get(t.goalId!))}
                                    </span>
                                  )}
                                  {t.linkedParentId && (
                                    <span className="shrink-0 inline-flex items-center" title={`Part of: ${linkedParentTitle(t) ?? "another task"}`} style={{ color: "var(--muted3)" }}>
                                      <Link2 className="w-[13px] h-[13px]" />
                                    </span>
                                  )}
                                  {sourceIcon(t, 13, "shrink-0 inline-flex items-center")}
                                  {t.dueDate && t.status !== "completed" && (
                                    <span className="text-[12px] font-normal shrink-0 tabular-nums"
                                      style={{ color: isTaskOverdue(t) ? "var(--tag-fg)" : "var(--muted3)" }}>
                                      {format(new Date(t.dueDate), "MMM d")}
                                    </span>
                                  )}
                                  {staleAge(t, 12)}
                                  {t.status === "completed" && t.completedAt && (
                                    <span className="text-[12px] font-normal shrink-0 tabular-nums"
                                      title={`Completed ${format(new Date(t.completedAt), "PPpp")}`}
                                      style={{ color: "var(--muted4)" }}>
                                      Done {format(new Date(t.completedAt), "MMM d")}
                                    </span>
                                  )}
                                  {quadrant === SCHEDULE_QUADRANT && !t.dueDate && t.status !== "completed" && renderScheduleButton(t)}
                                  {formatShortDuration(t.duration) && t.status !== "completed" && (
                                    <span className="text-[12px] font-normal shrink-0 inline-flex items-center gap-[3px] tabular-nums" style={{ color: "var(--muted4)" }}>
                                      <Clock className="w-[11px] h-[11px]" />{formatShortDuration(t.duration)}
                                    </span>
                                  )}
                                  <DropdownMenu.Root open={rowMenuTaskId === t._id} onOpenChange={(open) => setRowMenuTaskId(open ? t._id : null)}>
                                    {/* The grip drags the row on press-and-move and opens the menu
                                        on click: the default-prevented pointerdown keeps Radix from
                                        opening it on press (dnd-kit's listener runs first), and
                                        dnd-kit swallows the click that ends a drag. */}
                                    <DropdownMenu.Trigger asChild onPointerDown={(e) => e.preventDefault()} onClick={() => setRowMenuTaskId(t._id)}>
                                      <button ref={handle.setActivatorNodeRef} {...handle.listeners}
                                        className={cn("shrink-0 p-0.5 rounded outline-none opacity-40 hover:opacity-100 transition-opacity",
                                          draggable && "cursor-grab active:cursor-grabbing touch-none",
                                          handle.isDragging && "opacity-100")}
                                        title={draggable ? "Drag to reorder · click for options" : "Options"} style={{ color: "var(--muted4)" }}>
                                        <GripVertical className="w-[14px] h-[14px]" />
                                      </button>
                                    </DropdownMenu.Trigger>
                                    <DropdownMenu.Portal>
                                      <DropdownMenu.Content align="end" sideOffset={5}
                                        className="min-w-[168px] rounded-lg p-1.5 shadow-lg z-[200] bg-[var(--drawer)] border border-[var(--drawer-bd)]">
                                        <DropdownMenu.Item onSelect={() => handleMakeNextAction(t)}
                                          className="flex items-center gap-2 px-3 py-2 rounded-md text-[13px] cursor-pointer outline-none hover:bg-[var(--hover)] text-[var(--ink2)]">
                                          <ChevronsUp className="w-4 h-4" style={{ color: "var(--accent)" }} /> Make next action
                                        </DropdownMenu.Item>
                                        {/* Dated tasks follow their due date, so manual nudging applies to unscheduled ones only. */}
                                        {!t.dueDate ? (
                                          <>
                                            <DropdownMenu.Item onSelect={() => void handleReorderTask(t, "up")}
                                              className="flex items-center gap-2 px-3 py-2 rounded-md text-[13px] cursor-pointer outline-none hover:bg-[var(--hover)] text-[var(--ink2)]">
                                              <ChevronUp className="w-4 h-4" style={{ color: "var(--muted2)" }} /> Move up
                                            </DropdownMenu.Item>
                                            <DropdownMenu.Item disabled={i === upNext.length - 1} onSelect={() => void handleReorderTask(t, "down")}
                                              className={cn("flex items-center gap-2 px-3 py-2 rounded-md text-[13px] outline-none", i === upNext.length - 1 ? "opacity-40" : "cursor-pointer hover:bg-[var(--hover)]")}
                                              style={{ color: "var(--ink2)" }}>
                                              <ChevronDown className="w-4 h-4" style={{ color: "var(--muted2)" }} /> Move down
                                            </DropdownMenu.Item>
                                          </>
                                        ) : (
                                          <div className="px-3 py-2 text-[12px]" style={{ color: "var(--muted3)" }}>Ordered by due date</div>
                                        )}
                                        <DropdownMenu.Separator className="h-px my-1 bg-[var(--line3)]" />
                                        <DropdownMenu.Item onSelect={() => void handleArchiveTask(t)}
                                          className="flex items-center gap-2 px-3 py-2 rounded-md text-[13px] cursor-pointer outline-none hover:bg-[var(--hover)] text-[var(--ink2)]">
                                          <Archive className="w-4 h-4" style={{ color: "var(--muted2)" }} /> Archive
                                        </DropdownMenu.Item>
                                      </DropdownMenu.Content>
                                    </DropdownMenu.Portal>
                                  </DropdownMenu.Root>
                                </>)}
                                </SortableTaskRow>
                                </Fragment>
                                );
                              })}
                            </div>
                            </SortableContext>
                            </DndContext>
                          </div>
                        )}
                      </>
                    ) : (
                      <div className="pt-[18px] pb-2">
                        <div className="text-[15px]" style={{ color: "var(--ink3)" }}>{meta.emptyTitle}</div>
                        <div className="text-[12.5px] mt-1" style={{ color: "var(--muted)" }}>{meta.emptySub}</div>
                      </div>
                    )}
                    {/* quick add */}
                    <div className="mt-auto pt-[18px]">
                      <div className="hovrow flex items-center gap-[9px] px-3 py-[9px] rounded-[10px]"
                        style={{ border: "1px dashed var(--dash)" }}>
                        <span className="text-[15px] leading-none" style={{ color: "var(--muted3)" }}>+</span>
                        <input
                          type="text"
                          value={quickVal}
                          placeholder={meta.addLabel}
                          onChange={(e) => setQuickTaskInputs(prev => ({ ...prev, [quadrant]: e.target.value }))}
                          onKeyDown={(e) => {
                            if (e.key === "Enter" && quickVal.trim()) void handleQuickAddTask(quadrant, quickVal);
                          }}
                          className="bg-transparent outline-none text-[13px] w-full placeholder:text-[color:var(--muted3)]"
                          style={{ color: "var(--ink)" }}
                        />
                      </div>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
      </Panel>
      {modular && (
        // With a task open the matrix needs the room: the planner gives way on small laptops, Today on more.
        <Panel id="planner" modular open={panels.open.planner && (!taskOpen || fitsPlannerToo)} title="Planner" onHide={() => void togglePanel("planner")}
          className={panels.open.matrix ? sidePanelCls : "lg:flex-1"} bodyClassName="lg:flex lg:flex-col">
          {/* Task Planning's day grid, on the page: the same data and handlers as the drawer.
              It fills the panel, so the hours are the only thing here that scrolls. */}
          <div className="flex items-center justify-between gap-2 mb-3 shrink-0">
            <button onClick={() => setSelectedDate(subDays(selectedDate, 1))} aria-label="Previous day" title="Previous day"
              className="w-10 h-10 flex items-center justify-center rounded-[10px] hover:bg-[var(--hover)]" style={{ color: "var(--ink3)" }}>
              <ChevronLeft className="w-5 h-5" />
            </button>
            <div className="text-center min-w-0">
              <div className="text-[14.5px] font-semibold flex items-center justify-center gap-2" style={{ color: "var(--ink)" }}>
                {format(selectedDate, "EEEE, MMM d")}
                {(planningLoading || socleBusy.loading) && <Loader2 className="w-3.5 h-3.5 animate-spin" style={{ color: "var(--muted)" }} />}
              </div>
              {isToday(selectedDate)
                ? <span className="text-[12px] font-medium" style={{ color: "var(--accent)" }}>Today</span>
                : <button onClick={() => setSelectedDate(new Date())} className="text-[12px] font-semibold" style={{ color: "var(--accent)" }}>Back to today</button>}
            </div>
            <button onClick={() => setSelectedDate(addDays(selectedDate, 1))} aria-label="Next day" title="Next day"
              className="w-10 h-10 flex items-center justify-center rounded-[10px] hover:bg-[var(--hover)]" style={{ color: "var(--ink3)" }}>
              <ChevronRight className="w-5 h-5" />
            </button>
          </div>
          <div className="rounded-lg lg:flex lg:flex-col lg:flex-1 lg:min-h-0" style={{ background: "var(--card)" }}>
            <PlanningGrid
              fill
              days={[startOfDay(selectedDate)]}
              events={plannerEvents}
              tasks={tasks}
              goals={goals}
              loading={(planningLoading && icalFeeds.length > 0) || socleBusy.loading}
              cantTell={socleOffer.connected ? plannerCantTell : undefined}
              onSchedule={scheduleTaskAt}
              onOpenTask={openCalendarTaskForEdit}
              onCreateAt={openCalendarTaskForCreateAt}
            />
          </div>
          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 mt-[10px] px-1 text-[12px] shrink-0" style={{ color: "var(--muted5)" }}>
            <span>Click a free slot to plan it · drag a task to move it</span>
            <button onClick={() => setIsCalendarDrawerOpen(true)} className="font-semibold" style={{ color: "var(--accent)" }}>Week &amp; month ›</button>
          </div>
        </Panel>
      )}
      {modular && (
        <Panel id="today" modular open={panels.open.today && (!taskOpen || fitsTodayToo)} title="Today" onHide={() => void togglePanel("today")}
          className={panels.open.matrix || panels.open.planner ? sidePanelCls : "lg:flex-1"}>
          {!panels.open.matrix && greetingBlock}
          {todaySections}
        </Panel>
      )}
      </PanelRow>
      {modular && <PanelDock open={panels.open} order={panels.order} onToggle={(id) => void togglePanel(id)} />}

      {/* ===== Calm Editorial drawers ===== */}
      {(routineDrawerOpen || isGoalsExpanded || paymentsDrawerOpen || myndlistDrawerOpen) && (
        <div
          onClick={() => { setRoutineDrawerOpen(false); setIsGoalsExpanded(false); setPaymentsDrawerOpen(false); resetGoalForm(); closeChecklistLibrary(); }}
          className="fixed inset-0 z-[60]"
          style={{ background: "var(--overlay)", animation: "fadeIn .2s ease" }}
        />
      )}

      {/* Routine drawer */}
      {routineDrawerOpen && (
        <div className="fixed top-0 right-0 bottom-0 z-[61] w-[460px] max-w-[94vw] overflow-y-auto"
          style={{ background: "var(--drawer)", borderLeft: "1px solid var(--drawer-bd)", boxShadow: "-24px 0 60px -30px rgba(70,55,30,0.4)", animation: "drawerIn .28s cubic-bezier(.16,1,.3,1)" }}>
          <div className="flex items-start justify-between" style={{ padding: "24px 26px 0" }}>
            <div>
              <div style={{ fontFamily: "var(--font-serif)", color: "var(--ink)" }} className="text-[24px]">Routines &amp; maintenance</div>
              <div className="text-[13px] mt-0.5" style={{ color: "var(--muted)" }}>What repeats, and when.</div>
            </div>
            <button onClick={() => { setRoutineDrawerOpen(false); resetChecklistForm(); resetMaintenanceForm(); }} className="p-1 text-[20px]" style={{ color: "var(--muted)" }}>✕</button>
          </div>
          {(() => {
            // Settings for everything that repeats. A list per tab (rows: name +
            // one-line schedule); tapping a row opens its editor full-width in
            // the drawer. Ticking things off lives on the dashboard's card.
            const routineEditing = showChecklistForm;
            const maintEditing = showMaintenanceForm;
            const card = { background: "var(--field)", border: "1px solid var(--line2)" } as const;
            const input = { minHeight: 48, padding: "0 14px", background: "var(--field)", border: "1px solid var(--field-bd)", color: "var(--ink)" } as const;
            const rowBtn = "w-full flex items-center gap-3 text-left hovrow";
            const chevron = <ChevronRight className="w-[16px] h-[16px] shrink-0" style={{ color: "var(--muted4)" }} />;
            const back = (label: string, onBack: () => void) => (
              <button onClick={onBack} className="self-start flex items-center gap-1 text-[14px]" style={{ minHeight: 44, color: "var(--accent)" }}>
                <ChevronLeft className="w-[16px] h-[16px]" /> {label}
              </button>
            );
            const primary = (label: string, onClick: () => void, disabled = false) => (
              <button onClick={onClick} disabled={disabled} className="cta w-full rounded-[12px] text-[15px] font-semibold disabled:opacity-50"
                style={{ minHeight: 50, background: "var(--btn-primary)", color: "var(--btn-fg)" }}>{label}</button>
            );
            const danger = (label: string, onClick: () => void) => (
              <button onClick={onClick} className="w-full text-[14px]" style={{ minHeight: 44, color: "var(--tag-fg)" }}>{label}</button>
            );
            const pill = (on: boolean) => ({ minHeight: 40, padding: "0 14px", fontWeight: on ? 600 : 400, color: on ? "var(--btn-fg)" : "var(--ink3)", background: on ? "var(--pill-active)" : "transparent", border: on ? "0" : "1px solid var(--field-bd)" }) as const;
            const dayGrid = (selected: number[], toggle: (d: number) => void) => (
              <div role="group" aria-label="Days" className="grid gap-1.5" style={{ gridTemplateColumns: "repeat(7, minmax(0, 1fr))" }}>
                {[1, 2, 3, 4, 5, 6, 0].map((d) => {
                  const on = selected.includes(d);
                  return (
                    <button key={d} type="button" aria-pressed={on} aria-label={DAY_FULL[d] ?? ""} onClick={() => toggle(d)}
                      className="rounded-[10px] text-[14px] font-semibold"
                      style={{ minHeight: 44, color: on ? "var(--btn-fg)" : "var(--muted)", background: on ? "var(--pill-active)" : "transparent", border: on ? "0" : "1px solid var(--field-bd)" }}>
                      {DAY_LABELS[d]?.charAt(0)}
                    </button>
                  );
                })}
              </div>
            );
            const timeCard = (v: { startTime: string; dueTime: string }, set: (n: { startTime: string; dueTime: string }) => void) => (
              <ToggleCard title="Time of day" hint="Shows on your schedule at this time"
                on={!!(v.startTime || v.dueTime)}
                onToggle={() => set(v.startTime || v.dueTime ? { startTime: "", dueTime: "" } : { startTime: "", dueTime: "09:00" })}>
                <TimeWindow startTime={v.startTime} dueTime={v.dueTime} onChange={set} />
              </ToggleCard>
            );
            const seasonCard = (season: MaintenanceSeason | null, set: (s: MaintenanceSeason | null) => void, hint: string) => (
              <ToggleCard title="Only part of the year" hint={hint} on={!!season}
                onToggle={() => set(season ? null : { start: "04-01", end: "12-01" })}>
                {season && <SeasonPicker value={season} onChange={set} />}
              </ToggleCard>
            );
            const noteField = (value: string, set: (v: string) => void, placeholder: string) => (
              <label className="flex flex-col gap-1.5">
                <FieldLabel>Note · optional</FieldLabel>
                <textarea rows={2} value={value} placeholder={placeholder} onChange={(e) => set(e.target.value)}
                  className="rounded-[12px] text-[14px] outline-none resize-y" style={{ padding: "12px 14px", background: "var(--field)", border: "1px solid var(--field-bd)", color: "var(--ink)" }} />
              </label>
            );

            // ---------- Routine editor ----------
            if (checklistTab !== "maintenance" && routineEditing) {
              const f = checklistFormData;
              const weekly = f.frequency === "weekly";
              const weeksFrom = f.weeksFrom || todayStr;
              const nextDay = nextScheduledDay({ frequency: f.frequency, daysOfWeek: f.daysOfWeek, everyWeeks: f.everyWeeks, weeksFrom, season: f.season ?? undefined },
                editingChecklistItem && isChecklistItemCompletedToday(editingChecklistItem) ? format(addDays(new Date(), 1), "yyyy-MM-dd") : todayStr);
              const by = f.dueTime ? ` ${hoursLabel({ startTime: f.startTime || undefined, dueTime: f.dueTime })}` : "";
              const save = () => void (editingChecklistItem ? handleUpdateChecklistItem() : handleAddChecklistItem());
              return (
                <div className="flex flex-col gap-4" style={{ padding: "8px 22px 28px" }}>
                  {back("Routines", resetChecklistForm)}
                  <label className="flex flex-col gap-1.5">
                    <FieldLabel>Name</FieldLabel>
                    <input autoFocus={!editingChecklistItem} value={f.title} placeholder="e.g. Move the car"
                      onChange={(e) => setChecklistFormData((p) => ({ ...p, title: e.target.value }))}
                      onKeyDown={(e) => { if (e.key === "Enter" && f.title.trim()) save(); }}
                      className="rounded-[12px] text-[16px] font-medium outline-none" style={input} />
                  </label>
                  <section className="flex flex-col gap-2.5">
                    <FieldLabel>Repeats</FieldLabel>
                    <Segmented label="Repeats" value={f.frequency}
                      options={[{ id: "daily", label: "Every day" }, { id: "weekly", label: "On certain days" }]}
                      onChange={(v) => setChecklistFormData((p) => ({ ...p, frequency: v, daysOfWeek: v === "daily" ? [] : p.daysOfWeek.length ? p.daysOfWeek : [new Date().getDay()] }))} />
                    {weekly && dayGrid(f.daysOfWeek, (d) => setChecklistFormData((p) => {
                      const next = p.daysOfWeek.includes(d) ? p.daysOfWeek.filter((x) => x !== d) : [...p.daysOfWeek, d];
                      return next.length ? { ...p, daysOfWeek: next } : p;
                    }))}
                    {weekly && (
                      <Segmented label="How often" value={String(f.everyWeeks)}
                        options={[{ id: "1", label: "Weekly" }, { id: "2", label: "2 weeks" }, { id: "3", label: "3 weeks" }, { id: "4", label: "4 weeks" }]}
                        onChange={(v) => setChecklistFormData((p) => ({ ...p, everyWeeks: Number(v), weeksFrom: p.weeksFrom || todayStr }))} />
                    )}
                    {weekly && f.everyWeeks > 1 && (
                      <Segmented label="Starting" value={isOnWeek({ everyWeeks: f.everyWeeks, weeksFrom }, todayStr) ? "this" : "next"}
                        options={[{ id: "this", label: "Starting this week" }, { id: "next", label: "Starting next week" }]}
                        onChange={(v) => setChecklistFormData((p) => ({ ...p, weeksFrom: v === "this" ? todayStr : format(addDays(new Date(), 7), "yyyy-MM-dd") }))} />
                    )}
                  </section>
                  {timeCard(f, (v) => setChecklistFormData((p) => ({ ...p, ...v })))}
                  {seasonCard(f.season, (s) => setChecklistFormData((p) => ({ ...p, season: s })), "Hidden off-season, never counted as missed")}
                  <section className="rounded-[14px] overflow-hidden" style={card}>
                    <div className="flex items-center justify-between gap-3" style={{ padding: "12px 14px", minHeight: 52, borderBottom: "1px solid var(--line2)" }}>
                      <span className="flex flex-col gap-0.5">
                        <span className="text-[14.5px]" style={{ color: "var(--ink)" }}>Carry over if missed</span>
                        <span className="text-[12px]" style={{ color: "var(--muted)" }}>Stays on your routine until done or let go</span>
                      </span>
                      <Switch label="Carry over if missed" on={carriesOver({ frequency: f.frequency, carryOver: f.carryOver ?? undefined })}
                        onToggle={() => setChecklistFormData((p) => ({ ...p, carryOver: !carriesOver({ frequency: p.frequency, carryOver: p.carryOver ?? undefined }) }))} />
                    </div>
                    <div style={{ padding: "12px 14px" }}>
                      {renderRoutineChecklistPicker(f.checklists, (next) => setChecklistFormData((p) => ({ ...p, checklists: next })))}
                    </div>
                  </section>
                  {noteField(f.description, (v) => setChecklistFormData((p) => ({ ...p, description: v })), "Shown from the routine card")}
                  {nextDay && f.title.trim() && (
                    <p className="m-0 text-[13px] rounded-[12px]" style={{ padding: "12px 14px", background: "var(--chip)", color: "var(--ink3)" }}>
                      Next: <b className="font-semibold">{nextDay === todayStr ? "today" : format(parseYmd(nextDay), "EEEE, MMM d")}{by}</b>.
                      {f.season && ` Quiet between ${seasonLabel({ start: f.season.end, end: f.season.start }).replace(" → ", " and ")}.`}
                    </p>
                  )}
                  <div className="flex flex-col gap-2 mt-1">
                    {primary(checklistLoading ? "Saving…" : editingChecklistItem ? "Save" : "Add routine", save, !f.title.trim() || checklistLoading || hoursInvalid(f) || (weekly && f.daysOfWeek.length === 0))}
                    {editingChecklistItem && danger("Delete routine", () => void (async () => {
                      const item = editingChecklistItem;
                      if (await confirm({ title: "Delete this routine?", message: `"${item.title}" and its history will be deleted.`, confirmLabel: "Delete", destructive: true })) {
                        resetChecklistForm();
                        void handleDeleteChecklistItem(item._id);
                      }
                    })())}
                  </div>
                </div>
              );
            }

            // ---------- Maintenance editor ----------
            if (checklistTab === "maintenance" && maintEditing) {
              const f = maintenanceFormData;
              const editing = editingMaintenanceItem;
              const weekly = f.daysOfWeek.length > 0;
              const isPreset = INTERVAL_PRESETS.some((p) => p.days === f.intervalDays);
              const due = editing ? editing.nextDueDate : (f.nextDueDate || null);
              const doneToday = editing ? isMaintenanceDoneToday(editing) : false;
              const late = editing ? maintenanceDaysLate(editing) : 0;
              const save = () => void (editing ? handleUpdateMaintenanceItem() : handleAddMaintenanceItem());
              return (
                <div className="flex flex-col gap-4" style={{ padding: "8px 22px 28px" }}>
                  <div className="flex items-center justify-between gap-2">
                    {back("Maintenance", resetMaintenanceForm)}
                    {editing?.lastCompletedDate && <span className="text-[12px]" style={{ color: "var(--muted)" }}>Last done {format(parseYmd(editing.lastCompletedDate), "MMM d")}</span>}
                  </div>
                  <label className="flex flex-col gap-1.5">
                    <FieldLabel>Name</FieldLabel>
                    <input autoFocus={!editing} value={f.title} placeholder="e.g. Annual doctor visit"
                      onChange={(e) => setMaintenanceFormData((p) => ({ ...p, title: e.target.value }))}
                      onKeyDown={(e) => { if (e.key === "Enter" && f.title.trim()) save(); }}
                      className="rounded-[12px] text-[16px] font-medium outline-none" style={input} />
                  </label>
                  {editing && due && (
                    <section className="flex items-center gap-3 rounded-[14px]" style={{ padding: 14, background: "var(--chip)" }}>
                      <span className="flex-1 flex flex-col gap-0.5 min-w-0">
                        <FieldLabel>{doneToday ? "Done today · next due" : late > 0 ? "Late" : "Next due"}</FieldLabel>
                        <span className="text-[21px]" style={{ fontFamily: "var(--font-serif)", color: late > 0 && !doneToday ? "var(--tag-fg)" : "var(--ink)" }}>{format(parseYmd(due), "EEEE, MMM d")}</span>
                        <span className="text-[12px]" style={{ color: "var(--muted)" }}>
                          {late > 0 && !doneToday ? `${late} day${late === 1 ? "" : "s"} late` : late === 0 ? "today" : `in ${-late} day${late === -1 ? "" : "s"}`}{editing.dueTime ? ` · ${hoursLabel(editing)}` : ""}
                        </span>
                      </span>
                      {!doneToday && (
                        <button onClick={() => void handleMarkMaintenanceDone(editing._id)} className="shrink-0 rounded-[10px] text-[13.5px] font-semibold"
                          style={{ minHeight: 44, padding: "0 14px", background: "var(--btn-primary)", color: "var(--btn-fg)" }}>Mark done</button>
                      )}
                    </section>
                  )}
                  <section className="flex flex-col gap-2.5">
                    <FieldLabel>Repeats</FieldLabel>
                    <div className="flex flex-wrap gap-1.5">
                      {INTERVAL_PRESETS.map((p) => {
                        const on = !weekly && f.intervalDays === p.days;
                        return <button key={p.label} onClick={() => setMaintenanceFormData((x) => ({ ...x, intervalDays: p.days, daysOfWeek: [] }))} className="rounded-[10px] text-[13.5px]" style={pill(on)}>{p.days === 30 ? "Monthly" : p.days === 365 ? "Yearly" : `Every ${p.label}`}</button>;
                      })}
                      {!weekly && !isPreset && <span className="rounded-[10px] text-[13.5px] inline-flex items-center" style={pill(true)}>{intervalLabel(f.intervalDays)}</span>}
                      <button onClick={() => setMaintenanceFormData((x) => ({ ...x, daysOfWeek: x.daysOfWeek.length ? x.daysOfWeek : [new Date().getDay()] }))} className="rounded-[10px] text-[13.5px]" style={pill(weekly)}>On weekdays</button>
                    </div>
                    {weekly && dayGrid(f.daysOfWeek, (d) => setMaintenanceFormData((p) => {
                      const next = p.daysOfWeek.includes(d) ? p.daysOfWeek.filter((x) => x !== d) : [...p.daysOfWeek, d];
                      return next.length ? { ...p, daysOfWeek: next } : p;
                    }))}
                    <span className="text-[12px]" style={{ color: "var(--muted)" }}>Marking it done moves the next date forward from that day.</span>
                  </section>
                  <label className="flex flex-col gap-1.5">
                    <FieldLabel>{editing ? "Next due date" : "First due · optional"}</FieldLabel>
                    <input type="date" value={f.nextDueDate} onChange={(e) => setMaintenanceFormData((p) => ({ ...p, nextDueDate: e.target.value }))}
                      className="rounded-[12px] text-[14.5px] outline-none" style={input} />
                    {!editing && <span className="text-[12px]" style={{ color: "var(--muted)" }}>{weekly ? "Empty: the next chosen weekday." : "Empty: one interval from today."}</span>}
                  </label>
                  {timeCard(f, (v) => setMaintenanceFormData((p) => ({ ...p, ...v })))}
                  {seasonCard(f.season, (s) => setMaintenanceFormData((p) => ({ ...p, season: s })), "Quiet off-season: no due dates, reminders or late flags")}
                  <section className="rounded-[14px]" style={{ ...card, padding: "12px 14px" }}>
                    {renderRoutineChecklistPicker(f.checklists, (next) => setMaintenanceFormData((p) => ({ ...p, checklists: next })))}
                  </section>
                  {notifApi && (
                    <section className="flex flex-col gap-2">
                      <FieldLabel>Remind me</FieldLabel>
                      {editing ? (
                        <ReminderPicker api={notifApi} kind="maintenance" itemId={editing._id} defaultLabel={REMINDER_LEAD_LABELS[notifPrefs?.defaultLead ?? "2_days"]} />
                      ) : (
                        <span className="text-[12.5px]" style={{ color: "var(--muted)" }}>Uses your default heads-up. You can change it after adding.</span>
                      )}
                    </section>
                  )}
                  {noteField(f.description, (v) => setMaintenanceFormData((p) => ({ ...p, description: v })), "Shown from the routine card")}
                  <div className="flex flex-col gap-2 mt-1">
                    {primary(editing ? "Save" : "Add item", save, !f.title.trim() || hoursInvalid(f))}
                    {editing && danger("Delete item", () => void (async () => {
                      if (await confirm({ title: "Delete this item?", message: `"${editing.title}" will be deleted.`, confirmLabel: "Delete", destructive: true })) {
                        resetMaintenanceForm();
                        void handleDeleteMaintenanceItem(editing._id);
                      }
                    })())}
                  </div>
                </div>
              );
            }

            // ---------- Lists ----------
            const daily = checklistItems.filter((i) => i.frequency === "daily");
            const weeklyItems = checklistItems.filter((i) => i.frequency === "weekly");
            const routineSub = (i: ChecklistItem) => [
              i.frequency === "weekly" ? [weekdaysLabel(i.daysOfWeek ?? []) || "No days set", everyWeeksLabel(i.everyWeeks)].filter(Boolean).join(", ") : "",
              hoursLabel(i),
              i.season ? seasonLabel(i.season).replace(" → ", " – ") : "",
              i.checklists?.length ? `Checklist: ${i.checklists.map((c) => c.name).join(", ")}` : "",
              i.frequency === "weekly" && i.carryOver === false ? "lets misses go" : i.frequency === "daily" && i.carryOver ? "carries over if missed" : "",
            ].filter(Boolean).join(" · ");
            const group = (label: string, list: ChecklistItem[], withReorder: boolean) => list.length > 0 && (
              <section className="flex flex-col gap-1.5">
                <div className="flex items-center justify-between" style={{ padding: "0 4px" }}>
                  <h3 className="m-0 text-[11px] font-medium uppercase tracking-[0.14em]" style={{ color: "var(--muted)" }}>{label} · {list.length}</h3>
                  {withReorder && (
                    <button onClick={() => setRoutineReorder((r) => !r)} className="text-[12.5px]" style={{ minHeight: 32, color: routineReorder ? "var(--accent)" : "var(--muted5)", fontWeight: routineReorder ? 600 : 400 }}>
                      {routineReorder ? "Done" : "Reorder"}
                    </button>
                  )}
                </div>
                <div className="rounded-[14px] overflow-hidden" style={card}>
                  {list.map((item, idx) => {
                    const sub = routineSub(item);
                    const body = (
                      <span className="flex-1 flex flex-col gap-0.5 min-w-0">
                        <span className="text-[15px] break-words" style={{ color: "var(--ink)" }}>{item.title}</span>
                        {sub && <span className="text-[12px] break-words" style={{ color: "var(--muted)" }}>{sub}</span>}
                      </span>
                    );
                    return (
                      <div key={item._id} style={{ borderTop: idx ? "1px solid var(--line2)" : undefined }}>
                        {routineReorder ? (
                          <div className="flex items-center gap-3" style={{ padding: "10px 14px", minHeight: 56 }}>
                            {body}
                            <button onClick={() => void handleReorderChecklistItem(item, "up", list)} disabled={idx === 0} aria-label={`Move ${item.title} up`}
                              className="grid place-items-center rounded-[9px] disabled:opacity-25" style={{ width: 40, height: 40, background: "var(--chip)", color: "var(--ink3)" }}><ChevronUp className="w-[16px] h-[16px]" /></button>
                            <button onClick={() => void handleReorderChecklistItem(item, "down", list)} disabled={idx === list.length - 1} aria-label={`Move ${item.title} down`}
                              className="grid place-items-center rounded-[9px] disabled:opacity-25" style={{ width: 40, height: 40, background: "var(--chip)", color: "var(--ink3)" }}><ChevronDown className="w-[16px] h-[16px]" /></button>
                          </div>
                        ) : (
                          <button onClick={() => openChecklistItemForEdit(item)} className={rowBtn} style={{ padding: "10px 14px", minHeight: 56 }}>
                            {body}{chevron}
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              </section>
            );
            const maintSorted = [...maintenanceItems].sort((a, b) => a.nextDueDate.localeCompare(b.nextDueDate));
            // Green: active (or done today). Red: needs you now. Hollow grey: off-season, paused until it comes back.
            const stateDot = (state: MaintenanceState) => (
              <span aria-hidden className="inline-block shrink-0 rounded-full" style={{
                width: 8, height: 8,
                background: state === "due" ? "var(--tag-fg)" : state === "quiet" ? "transparent" : "var(--q-eliminate)",
                border: state === "quiet" ? "1.5px solid var(--muted)" : undefined,
              }} />
            );

            return (
              <div className="flex flex-col gap-5" style={{ padding: "16px 22px 28px" }}>
                <Segmented label="Show" value={checklistTab === "maintenance" ? "maintenance" : "all"}
                  options={[{ id: "all", label: `Routines · ${checklistItems.length}` }, { id: "maintenance", label: `Maintenance · ${maintenanceItems.length}` }]}
                  onChange={(v) => { setChecklistTab(v); setRoutineReorder(false); }} />

                {checklistTab !== "maintenance" ? (
                  <>
                    {checklistItems.length === 0 && (
                      <p className="m-0 text-[13.5px]" style={{ color: "var(--muted)" }}>Nothing yet. Add the small things you do every day, or on certain days.</p>
                    )}
                    {group("Every day", daily, true)}
                    {group("On certain days", weeklyItems, daily.length === 0)}
                    {!routineReorder && primary("+ New routine", () => { resetChecklistForm(); setShowChecklistForm(true); })}
                  </>
                ) : (
                  <>
                    {maintSorted.length === 0 ? (
                      <p className="m-0 text-[13.5px]" style={{ color: "var(--muted)" }}>Things that come back every few months: filters, renewals, check-ups.</p>
                    ) : (
                      <div className="rounded-[14px] overflow-hidden" style={card}>
                        {maintSorted.map((m, idx) => {
                          const late = maintenanceDaysLate(m);
                          const doneToday = isMaintenanceDoneToday(m);
                          const missedTime = late === 0 && pastDueTime(m, todayStr, format(new Date(), "HH:mm"));
                          const { state, next } = maintenanceState(m, todayStr, format(new Date(), "HH:mm"));
                          // The day it next shows on Today's routine, with the year when it isn't this one.
                          const nextDate = format(parseYmd(next), next.slice(0, 4) === todayStr.slice(0, 4) ? "EEE, MMM d" : "EEE, MMM d, yyyy");
                          const dueText = doneToday ? `Done today · next ${nextDate}`
                            : late > 0 ? `${late} day${late === 1 ? "" : "s"} late`
                            : missedTime ? `Missed ${hoursLabel({ dueTime: m.dueTime }).replace("by ", "")}`
                            : late === 0 ? "Due today"
                            : state === "quiet" ? `Off-season · back ${nextDate}`
                            : `Next ${nextDate} · ${untilLabel(next, todayStr)}`;
                          return (
                            <button key={m._id} onClick={() => { setEditingMaintenanceItem(m); setMaintenanceFormData(maintenanceFormFrom(m)); setShowMaintenanceForm(true); }}
                              className={rowBtn} style={{ padding: "10px 14px", minHeight: 56, borderTop: idx ? "1px solid var(--line2)" : undefined }}>
                              {stateDot(state)}
                              <span className="flex-1 flex flex-col gap-0.5 min-w-0">
                                <span className="text-[15px] break-words" style={{ color: "var(--ink)" }}>{m.title}</span>
                                <span className="text-[12px] break-words" style={{ color: "var(--muted)" }}>
                                  {maintenanceScheduleParts(m).join(" · ")} · <span style={{ color: (late > 0 || missedTime) && !doneToday ? "var(--tag-fg)" : undefined }}>{dueText}</span>
                                </span>
                              </span>
                              {chevron}
                            </button>
                          );
                        })}
                      </div>
                    )}
                    {maintSorted.length > 0 && (
                      <p className="m-0 flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px]" style={{ color: "var(--muted)" }}>
                        <span className="flex items-center gap-1.5">{stateDot("active")}Active</span>
                        <span className="flex items-center gap-1.5">{stateDot("due")}Needs you now</span>
                        <span className="flex items-center gap-1.5">{stateDot("quiet")}Off-season</span>
                        <span>· Each one shows on Today&apos;s routine on its next date.</span>
                      </p>
                    )}
                    {primary("+ New maintenance item", () => { resetMaintenanceForm(); setShowMaintenanceForm(true); })}
                  </>
                )}
              </div>
            );
          })()}
        </div>
      )}

      {/* Goals drawer */}
      {isGoalsExpanded && (
        <div className="fixed top-0 right-0 bottom-0 z-[61] w-[460px] max-w-[94vw] overflow-y-auto"
          style={{ background: "var(--drawer)", borderLeft: "1px solid var(--drawer-bd)", boxShadow: "-24px 0 60px -30px rgba(70,55,30,0.4)", animation: "drawerIn .28s cubic-bezier(.16,1,.3,1)" }}>
          <div className="flex items-start justify-between" style={{ padding: "24px 26px 0" }}>
            <div>
              <div style={{ fontFamily: "var(--font-serif)", color: "var(--ink)" }} className="text-[24px]">Goals</div>
              <div className="text-[13px] mt-0.5" style={{ color: "var(--muted)" }}>What you want to focus on and achieve.</div>
            </div>
            <button onClick={() => { setIsGoalsExpanded(false); resetGoalForm(); }} className="p-1 text-[20px]" style={{ color: "var(--muted)" }}>✕</button>
          </div>
          <div className="flex items-center justify-between flex-wrap gap-y-2 gap-x-3" style={{ padding: "18px 26px 0" }}>
            <div className="inline-flex rounded-[9px] p-0.5" style={{ background: "var(--chip)" }}>
              {([["week", "Week"], ["month", "Month"], ["year", "Year"], ["custom", "Custom"]] as const).map(([pt, label]) => {
                const on = !showUnfinishedGoals && goalsPanelPeriodType === pt;
                return (
                <button key={pt} onClick={() => { setShowUnfinishedGoals(false); setGoalsPanelPeriodType(pt); resetGoalForm(); }}
                  className="text-[12.5px] rounded-[7px]" style={{ padding: "6px 12px", fontWeight: on ? 600 : 400, color: on ? "var(--btn-fg)" : "var(--accent)", background: on ? "var(--pill-active)" : "transparent" }}>{label}</button>
                );
              })}
              {pastUnfinishedGoals.length > 0 && (
                <button onClick={() => { setShowUnfinishedGoals(true); resetGoalForm(); }}
                  className="text-[12.5px] rounded-[7px] inline-flex items-center gap-1.5" style={{ padding: "6px 12px", fontWeight: showUnfinishedGoals ? 600 : 400, color: showUnfinishedGoals ? "var(--btn-fg)" : "var(--accent)", background: showUnfinishedGoals ? "var(--pill-active)" : "transparent" }}>
                  Unfinished
                  <span className="text-[10px] rounded-full px-[6px] py-px" style={{ background: showUnfinishedGoals ? "rgba(255,255,255,0.22)" : "var(--drawer-bd)", color: showUnfinishedGoals ? "var(--btn-fg)" : "var(--muted5)" }}>
                    {pastUnfinishedGoals.length}
                  </span>
                </button>
              )}
            </div>
            {!isCustomPeriod && !showUnfinishedGoals && (
              <div className="flex items-center gap-1">
                <button onClick={() => navigateGoalsPeriod("prev")} className="navbtn" style={{ width: 30, height: 30 }}><ChevronLeft className="w-4 h-4" /></button>
                <span className="text-[12px] text-center min-w-[120px]" style={{ color: "var(--ink2)" }}>
                  {goalsPanelPeriodType === "week"
                    ? `${format(startOfWeek(goalsPanelDate, { weekStartsOn: 0 }), "MMM d")} – ${format(endOfWeek(goalsPanelDate, { weekStartsOn: 0 }), "MMM d")}`
                    : goalsPanelPeriodType === "month"
                      ? format(goalsPanelDate, "MMMM yyyy")
                      : format(goalsPanelDate, "yyyy")}
                </span>
                <button onClick={() => navigateGoalsPeriod("next")} className="navbtn" style={{ width: 30, height: 30 }}><ChevronRight className="w-4 h-4" /></button>
              </div>
            )}
          </div>
          {showUnfinishedGoals ? (
            <div style={{ padding: "14px 22px 4px" }} className="flex flex-col gap-1.5">
              <p className="text-[12.5px] px-1 pb-1" style={{ color: "var(--muted)" }}>
                Goals whose period has ended that you never marked achieved. Bring one forward to pick it up again.
              </p>
              {pastUnfinishedGoals.map((goal) => {
                const counts = goalTaskCounts.get(goal._id);
                const when = goal.periodType === "custom" && goal.endDate
                  ? `ended ${format(new Date(goal.endDate), "MMM d, yyyy")}`
                  : goal.periodType === "week" ? `week of ${format(new Date(goal.periodKey), "MMM d, yyyy")}`
                  : goal.periodType === "month" ? format(new Date(`${goal.periodKey}-01`), "MMMM yyyy")
                  : goal.periodKey;
                return (
                  <div key={goal._id} className="rounded-[12px]" style={{ padding: "12px 14px", background: "var(--field)", border: "1px solid var(--field-bd)" }}>
                    <div className="flex items-start gap-2.5">
                      <div className="flex-1 min-w-0">
                        <div className="text-[14px]" style={{ color: "var(--ink)" }}>
                          {goalIconOf(goal) && <span className="mr-1.5">{goalIconOf(goal)}</span>}
                          {goal.title}
                        </div>
                        <div className="text-[11.5px] mt-1" style={{ color: "var(--muted)" }}>
                          {when}
                          {counts && counts.total > 0 && ` · ${counts.done} / ${counts.total} tasks`}
                        </div>
                      </div>
                      <div className="flex items-center gap-1 shrink-0">
                        <button onClick={() => void handleCopyGoalToCurrentPeriod(goal)} title="Bring forward"
                          className="text-[12px] font-semibold rounded-[8px]" style={{ padding: "6px 11px", color: "var(--btn-fg)", background: "var(--btn-primary)" }}>
                          Bring forward
                        </button>
                        <button onClick={() => void handleSetGoalStatus(goal, "achieved")} title="Mark achieved"
                          className="p-1" style={{ color: "var(--accent)" }}><CheckCircle2 className="w-[15px] h-[15px]" /></button>
                        <button onClick={() => void handleSetGoalStatus(goal, "dropped")} title="Drop"
                          className="p-1" style={{ color: "var(--muted2)" }}><X className="w-[15px] h-[15px]" /></button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
          <>
          <div style={{ padding: "14px 22px 4px" }} className="flex flex-col gap-1.5">
            {goalsPanelGoals.length === 0 && !showGoalForm && (
              <div className="text-center rounded-[12px] text-[13px]" style={{ padding: "20px", border: "1px dashed var(--dash2)", color: "var(--muted)" }}>{isCustomPeriod ? "No custom goals yet." : `No goals this ${goalsPanelPeriodType}.`}</div>
            )}
            {goalsPanelGoals.map((goal) => {
              const counts = goalTaskCounts.get(goal._id);
              const parent = goal.parentGoalId ? goalsById.get(goal.parentGoalId) : undefined;
              const durationDays = goalDurationDays(goal);
              const rangeLabel = goal.periodType === "custom" && goal.startDate && goal.endDate
                ? `${durationDays} days · ${format(new Date(goal.startDate), "MMM d")} – ${format(new Date(goal.endDate), "MMM d, yyyy")}`
                : null;
              return (
                <div key={goal._id} className="flex items-start gap-2.5 rounded-[11px]" style={{ padding: "12px 14px", background: "var(--field)", border: "1px solid var(--field-bd)", opacity: goal.status === "dropped" ? 0.55 : 1 }}>
                  <span className={cn("qcheck", goal.status === "achieved" && "checked")} style={{ marginTop: 3 }} onClick={() => handleToggleGoalAchieved(goal)} />
                  <div className="flex-1 min-w-0">
                    <div className="text-[14px]" style={{ color: "var(--ink)", textDecoration: goal.status !== "active" ? "line-through" : undefined }}>{goal.title}</div>
                    {rangeLabel && <div className="text-[11.5px] mt-0.5" style={{ color: "var(--accent)" }}>{rangeLabel}</div>}
                    {goal.note && <div className="text-[12px] mt-0.5" style={{ color: "var(--muted)" }}>{goal.note}</div>}
                    <div className="flex items-center gap-2 mt-1">
                      {counts && <span className="text-[11.5px]" style={{ color: "var(--muted)" }}>{counts.done} / {counts.total} tasks</span>}
                      {parent && <span className="text-[11px]" style={{ color: "var(--accent)" }}>↳ {parent.title}</span>}
                    </div>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    <button onClick={() => void handleToggleGoalPinned(goal)} title={goal.pinned ? "Remove from focus" : "Show in focus"} className="p-0.5"
                      style={{ color: goal.pinned ? "var(--accent)" : "var(--muted2)" }}>
                      <Star className="w-[14px] h-[14px]" style={{ fill: goal.pinned ? "var(--accent)" : "none" }} />
                    </button>
                    <DropdownMenu.Root>
                      <DropdownMenu.Trigger asChild>
                        <button title="Move to…" className="p-0.5 outline-none" style={{ color: "var(--muted2)" }}>
                          <ArrowLeftRight className="w-[14px] h-[14px]" />
                        </button>
                      </DropdownMenu.Trigger>
                      <DropdownMenu.Portal>
                        <DropdownMenu.Content align="end" sideOffset={5}
                          className="min-w-[170px] rounded-lg p-1.5 shadow-lg z-[200]"
                          style={{ background: "var(--drawer)", border: "1px solid var(--drawer-bd)" }}>
                          <div className="text-[10px] tracking-[0.1em] uppercase px-3 pt-1 pb-1.5" style={{ color: "var(--muted3)" }}>Move to</div>
                          {([["week", "This week"], ["month", "This month"], ["year", "This year"], ["custom", "Custom (90 days)"]] as const).map(([target, itemLabel]) => {
                            const isCurrent = goal.periodType === target;
                            return (
                              <DropdownMenu.Item key={target} disabled={isCurrent}
                                onSelect={() => { if (!isCurrent) void handleMoveGoal(goal, target); }}
                                className={cn("flex items-center justify-between gap-2 px-3 py-2 rounded-md text-[13px] outline-none", !isCurrent && "cursor-pointer hover:bg-[var(--hover)]")}
                                style={{ color: isCurrent ? "var(--muted3)" : "var(--ink2)" }}>
                                {itemLabel}
                                {isCurrent && <span className="text-[10px]" style={{ color: "var(--muted3)" }}>current</span>}
                              </DropdownMenu.Item>
                            );
                          })}
                        </DropdownMenu.Content>
                      </DropdownMenu.Portal>
                    </DropdownMenu.Root>
                    {isViewingPastPeriod && goal.status === "active" && (
                      <button onClick={() => void handleCopyGoalToCurrentPeriod(goal)} title="Copy to current" style={{ color: "var(--accent)" }} className="p-0.5"><Copy className="w-[14px] h-[14px]" /></button>
                    )}
                    <button onClick={() => openGoalForEdit(goal)} style={{ color: "var(--muted2)" }} className="p-0.5"><Edit3 className="w-[14px] h-[14px]" /></button>
                    <button onClick={() => void handleSetGoalStatus(goal, goal.status === "dropped" ? "active" : "dropped")} style={{ color: "var(--muted2)" }} className="p-0.5">{goal.status === "dropped" ? <Repeat className="w-[14px] h-[14px]" /> : <X className="w-[14px] h-[14px]" />}</button>
                    <button onClick={() => void handleDeleteGoal(goal._id)} style={{ color: "var(--tag-fg)" }} className="p-0.5"><Trash2 className="w-[14px] h-[14px]" /></button>
                  </div>
                </div>
              );
            })}
          </div>
          <div style={{ padding: "6px 22px 26px" }}>
            {showGoalForm ? (
              <div className="rounded-[14px]" style={{ padding: "18px", background: "var(--form-bg)", border: "1px solid var(--form-bd)" }}>
                <div style={{ fontFamily: "var(--font-serif)", color: "var(--ink)" }} className="text-[16px] mb-3">{editingGoal ? "Edit goal" : "New goal"}</div>
                <input type="text" autoFocus placeholder={goalsPanelPeriodType === "week" ? "What to achieve this week?" : goalsPanelPeriodType === "month" ? "What to achieve this month?" : goalsPanelPeriodType === "year" ? "What to achieve this year?" : "What to achieve in this window?"} value={goalFormData.title}
                  onChange={(e) => setGoalFormData((p) => ({ ...p, title: e.target.value }))}
                  onKeyDown={(e) => { if (e.key === "Enter" && goalFormData.title.trim() && customRangeValid) void (editingGoal ? handleUpdateGoal() : handleAddGoal()); }}
                  className="w-full text-[13.5px] rounded-[10px] outline-none mb-2.5" style={{ padding: "11px 14px", background: "var(--field)", border: "1px solid var(--field-bd)", color: "var(--ink)" }} />
                <input type="text" placeholder="Why it matters · optional" value={goalFormData.note}
                  onChange={(e) => setGoalFormData((p) => ({ ...p, note: e.target.value }))}
                  className="w-full text-[13.5px] rounded-[10px] outline-none mb-2.5" style={{ padding: "11px 14px", background: "var(--field)", border: "1px solid var(--field-bd)", color: "var(--ink)" }} />
                {/* marker — shown beside every task linked to this goal */}
                <div className="mb-3">
                  <div className="flex items-center justify-between mb-1.5">
                    <span className="text-[11px] tracking-[0.06em] uppercase" style={{ color: "var(--muted5)" }}>Marker</span>
                    {goalFormData.icon && (
                      <button type="button" onClick={() => setGoalFormData((p) => ({ ...p, icon: "" }))}
                        className="text-[11px]" style={{ color: "var(--accent)" }}>Clear</button>
                    )}
                  </div>
                  <div className="flex flex-wrap gap-1">
                    {GOAL_ICONS.map((emo) => (
                      <button key={emo} type="button" onClick={() => setGoalFormData((p) => ({ ...p, icon: p.icon === emo ? "" : emo }))}
                        className="w-[30px] h-[30px] rounded-[8px] text-[15px] leading-none flex items-center justify-center transition-colors"
                        style={{ border: goalFormData.icon === emo ? "1px solid var(--accent)" : "1px solid var(--field-bd)", background: goalFormData.icon === emo ? "var(--chip)" : "var(--field)" }}>
                        {emo}
                      </button>
                    ))}
                  </div>
                </div>
                {isCustomPeriod && (
                  <div className="mb-3">
                    <div className="flex gap-2 mb-2">
                      <label className="flex-1">
                        <span className="text-[11px] tracking-[0.06em] uppercase block mb-1" style={{ color: "var(--muted5)" }}>Start</span>
                        <input type="date" value={goalFormData.startDate}
                          onChange={(e) => setGoalFormData((p) => ({ ...p, startDate: e.target.value }))}
                          className="w-full text-[13px] rounded-[10px] outline-none" style={{ padding: "9px 12px", background: "var(--field)", border: "1px solid var(--field-bd)", color: "var(--ink)" }} />
                      </label>
                      <label className="flex-1">
                        <span className="text-[11px] tracking-[0.06em] uppercase block mb-1" style={{ color: "var(--muted5)" }}>End</span>
                        <input type="date" value={goalFormData.endDate} min={goalFormData.startDate || undefined}
                          onChange={(e) => setGoalFormData((p) => ({ ...p, endDate: e.target.value }))}
                          className="w-full text-[13px] rounded-[10px] outline-none" style={{ padding: "9px 12px", background: "var(--field)", border: "1px solid var(--field-bd)", color: "var(--ink)" }} />
                      </label>
                    </div>
                    <div className="flex items-center gap-1.5">
                      {[30, 60, 90].map((d) => (
                        <button key={d} type="button" onClick={() => applyCustomPreset(d)}
                          className="text-[11.5px] rounded-[8px]" style={{ padding: "5px 11px", color: "var(--accent)", background: "var(--chip)" }}>{d} days</button>
                      ))}
                    </div>
                    {!customRangeValid && (goalFormData.startDate || goalFormData.endDate) && (
                      <div className="text-[11.5px] mt-1.5" style={{ color: "var(--tag-fg)" }}>Pick a start and end date; end can&apos;t be before start.</div>
                    )}
                  </div>
                )}
                {canLinkParent && parentGoalOptions.length > 0 && (
                  <select value={goalFormData.parentGoalId} onChange={(e) => setGoalFormData((p) => ({ ...p, parentGoalId: e.target.value }))}
                    className="w-full text-[13.5px] rounded-[10px] outline-none mb-3" style={{ padding: "10px 14px", background: "var(--field)", border: "1px solid var(--field-bd)", color: "var(--ink)" }}>
                    <option value="">{parentLinkPlaceholder}</option>
                    {parentGoalOptions.map((g) => <option key={g._id} value={g._id}>{g.title}</option>)}
                  </select>
                )}
                <div className="flex gap-2.5">
                  <button onClick={editingGoal ? handleUpdateGoal : handleAddGoal} disabled={!goalFormData.title.trim() || !customRangeValid || goalsLoading}
                    className="cta text-[13px] font-semibold rounded-[10px] disabled:opacity-50" style={{ padding: "9px 20px", color: "var(--btn-fg)", background: "var(--btn-primary)" }}>{goalsLoading ? "Saving…" : editingGoal ? "Update" : "Add goal"}</button>
                  <button onClick={resetGoalForm} className="text-[13px]" style={{ padding: "9px 16px", color: "var(--accent)" }}>Cancel</button>
                </div>
              </div>
            ) : (
              <button onClick={() => { resetGoalForm(); setShowGoalForm(true); }} className="hovrow w-full text-[13px] text-center rounded-[11px]" style={{ padding: "11px", border: "1px dashed var(--check-bd)", color: "var(--muted5)" }}>+ Add a goal</button>
            )}
          </div>
          </>
          )}
        </div>
      )}

      {/* Payments drawer */}
      {paymentsDrawerOpen && paymentsData?.configured && (
        <div className="fixed top-0 right-0 bottom-0 z-[61] w-[460px] max-w-[94vw] overflow-y-auto"
          style={{ background: "var(--drawer)", borderLeft: "1px solid var(--drawer-bd)", boxShadow: "-24px 0 60px -30px rgba(70,55,30,0.4)", animation: "drawerIn .28s cubic-bezier(.16,1,.3,1)" }}>
          <div className="flex items-start justify-between" style={{ padding: "24px 26px 0" }}>
            <div>
              <div style={{ fontFamily: "var(--font-serif)", color: "var(--ink)" }} className="text-[24px]">Payments due</div>
              <div className="text-[13px] mt-0.5" style={{ color: "var(--muted)" }}>{format(parseYmd(paymentsDate), "EEEE, MMMM d")}</div>
            </div>
            <button onClick={() => setPaymentsDrawerOpen(false)} className="p-1 text-[20px]" style={{ color: "var(--muted)" }}>✕</button>
          </div>
          <div style={{ padding: "18px 22px 26px" }} className="flex flex-col gap-2">
            {[...(paymentsData.accounts ?? []).map((a) => ({ id: a.id, name: a.shortName, total: a.total, items: a.items })),
              ...((paymentsData.budgets ?? []).length > 0 ? [{ id: "budgets", name: "Other payments", total: (paymentsData.budgets ?? []).reduce((s, b) => s + b.amount, 0), items: paymentsData.budgets ?? [] }] : [])
            ].map((row) => {
              const isPaid = paidPaymentAccounts.has(row.id);
              const isExpanded = expandedPaymentAccounts.has(row.id);
              return (
                <div key={row.id} className="rounded-[11px]" style={{ background: "var(--field)", border: "1px solid var(--field-bd)" }}>
                  <div className="flex items-center gap-3" style={{ padding: "12px 14px" }}>
                    <span className={cn("qcheck", isPaid && "checked")} onClick={() => togglePaymentAccountPaid(row.id)} />
                    <button className="flex-1 text-left" onClick={() => togglePaymentAccountExpanded(row.id)}>
                      <div className="text-[14px]" style={{ color: "var(--ink)", textDecoration: isPaid ? "line-through" : undefined }}>{row.name}</div>
                      <div className="text-[11.5px]" style={{ color: "var(--muted)" }}>{row.items.length} item{row.items.length === 1 ? "" : "s"}</div>
                    </button>
                    <span className="text-[14px] font-semibold" style={{ color: "var(--ink)" }}>{fmtMoney(row.total)}</span>
                  </div>
                  {isExpanded && (
                    <div style={{ padding: "0 14px 12px 40px" }} className="flex flex-col gap-1.5">
                      {row.items.map((it, idx) => (
                        <div key={idx} className="flex items-center justify-between text-[12.5px]">
                          <span style={{ color: "var(--ink3)" }}>{it.label}</span>
                          <span style={{ color: "var(--muted)" }}>{fmtMoney(it.amount)}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
            <div className="flex items-center justify-between mt-2 pt-3 text-[13px]" style={{ borderTop: "1px solid var(--line2)" }}>
              <span style={{ color: "var(--muted)" }}>Income</span>
              <span style={{ color: "var(--ink3)" }}>{fmtMoney(paymentsData.totalIncome ?? 0)}</span>
            </div>
            <div className="flex items-center justify-between text-[13px]">
              <span style={{ color: "var(--muted)" }}>Day ends</span>
              <span className="font-semibold" style={{ color: (paymentsData.finalBalance ?? 0) >= 0 ? "#16a34a" : "var(--tag-fg)" }}>{(paymentsData.finalBalance ?? 0) >= 0 ? "+" : "−"}{fmtMoney(paymentsData.finalBalance ?? 0)}</span>
            </div>
          </div>
        </div>
      )}
      {/* Checklist library drawer — reusable procedures, authored in Myndlist */}
      {myndlistDrawerOpen && (
        <div className="fixed top-0 right-0 bottom-0 z-[61] w-[470px] max-w-[94vw] overflow-y-auto"
          style={{ background: "var(--drawer)", borderLeft: "1px solid var(--drawer-bd)", boxShadow: "-24px 0 60px -30px rgba(70,55,30,0.4)", animation: "drawerIn .28s cubic-bezier(.16,1,.3,1)" }}>
          <div className="flex items-start justify-between" style={{ padding: "24px 26px 0" }}>
            <div>
              <div style={{ fontFamily: "var(--font-serif)", color: "var(--ink)" }} className="text-[24px]">Checklists</div>
              <div className="text-[13px] mt-0.5 leading-[1.5]" style={{ color: "var(--muted)" }}>
                Procedures you run more than once. Attach one to a task and it copies in fresh.
              </div>
            </div>
            <button onClick={closeChecklistLibrary} className="p-1 text-[20px]" style={{ color: "var(--muted)" }}>✕</button>
          </div>

          <div style={{ padding: "20px 22px 0" }} className="flex flex-col gap-2">
            {!myndlistConfigured ? (
              <div className="rounded-[13px] text-[13px] leading-[1.55]" style={{ padding: "16px", background: "var(--form-bg)", border: "1px solid var(--form-bd)", color: "var(--muted)" }}>
                Connect Myndlist in <button onClick={() => { closeChecklistLibrary(); setSettingsSection("integrations"); setIntegrationView("myndlist"); setDraftMyndlistUrl(myndlistApiUrl); setDraftMyndlistKey(""); setMyndlistTestResult(null); setIsSettingsOpen(true); }} className="font-semibold" style={{ color: "var(--accent)" }}>Settings → Integrations</button> to reuse its checklists here.
              </div>
            ) : myndlistLoading && myndlistTemplates.length === 0 ? (
              <>
                {[0, 1, 2].map((i) => <div key={i} className="skel h-[62px] rounded-[13px]" />)}
              </>
            ) : myndlistError ? (
              <div className="rounded-[13px] text-[13px]" style={{ padding: "14px 16px", background: "var(--form-bg)", border: "1px solid var(--tag-fg)", color: "var(--tag-fg)" }}>
                {myndlistError}
                <button onClick={() => void fetchMyndlistTemplates(true)} className="ml-2 font-semibold underline">Retry</button>
              </div>
            ) : myndlistTemplates.length === 0 ? (
              <div className="rounded-[13px] text-[13px] leading-[1.55]" style={{ padding: "16px", background: "var(--form-bg)", border: "1px solid var(--form-bd)", color: "var(--muted)" }}>
                No checklists yet. Create one below — a packing list, a client handoff, anything you do the same way twice.
              </div>
            ) : (
              myndlistTemplates.map((template) => {
                const isEditing = expandedTemplateId === template.id && templateDraft !== null;
                if (!isEditing) {
                  return (
                    <div key={template.id} onClick={() => startEditTemplate(template)}
                      className="hovrow flex items-center gap-3 rounded-[13px] cursor-pointer"
                      style={{ padding: "14px 16px", background: "var(--field)", border: "1px solid var(--field-bd)" }}>
                      <div className="flex-1 min-w-0">
                        <div className="text-[14px] truncate" style={{ color: "var(--ink)" }}>{template.name}</div>
                        <div className="text-[11.5px] mt-0.5" style={{ color: "var(--muted)" }}>
                          {templateStepSummary(template)} · used {template.usageCount}×
                        </div>
                      </div>
                      <span className="text-[13px]" style={{ color: "var(--muted2)" }}>✎</span>
                    </div>
                  );
                }
                return (
                  <div key={template.id} className="rounded-[13px] overflow-hidden"
                    style={{ background: "var(--field)", border: "1px solid var(--accent)" }}>
                    <div className="flex items-center gap-3" style={{ padding: "14px 16px" }}>
                      <input
                        value={templateDraft.name}
                        onChange={(e) => setTemplateDraft({ ...templateDraft, name: e.target.value })}
                        className="flex-1 bg-transparent outline-none text-[18px]"
                        style={{ fontFamily: "var(--font-serif)", color: "var(--ink)" }}
                      />
                      <span className="text-[11.5px] shrink-0" style={{ color: "var(--muted)" }}>used {template.usageCount}×</span>
                    </div>

                    <div style={{ padding: "0 16px" }} className="flex flex-col">
                      {templateDraft.steps.map((step, i) => (
                        <div key={step.id} className="hovrow flex items-start gap-2.5 rounded-[8px]" style={{ padding: "8px", margin: "0 -8px" }}>
                          <span className="text-[11px] w-[15px] text-right shrink-0" style={{ color: "var(--num)", marginTop: 3 }}>{i + 1}</span>
                          <div className="flex-1 min-w-0">
                            <input
                              value={step.text}
                              onChange={(e) => setTemplateDraft({
                                ...templateDraft,
                                steps: templateDraft.steps.map((x) => (x.id === step.id ? { ...x, text: e.target.value } : x)),
                              })}
                              aria-label={`Step ${i + 1}`}
                              className="w-full bg-transparent outline-none text-[13.5px]"
                              style={{ color: "var(--ink2)" }}
                            />
                            {step.note?.trim() && (
                              <div className="text-[11.5px] mt-0.5 whitespace-pre-wrap break-words" style={{ color: "var(--muted)" }}
                                title="Notes are edited in Myndlist and kept when you save here">
                                <LinkifiedText text={step.note} linkStyle={{ color: "var(--accent)" }} />
                              </div>
                            )}
                          </div>
                          {/* Always visible while editing: whether a step is optional decides what blocks the task. */}
                          <button
                            onClick={() => setTemplateDraft({
                              ...templateDraft,
                              steps: templateDraft.steps.map((x) => (x.id === step.id ? { ...x, optional: !x.optional } : x)),
                            })}
                            role="switch" aria-checked={Boolean(step.optional)}
                            aria-label={`Step ${i + 1} optional`}
                            title={step.optional ? "Optional: never blocks the task. Click to make required." : "Required. Click to make optional."}
                            className="shrink-0 text-[10px] font-semibold uppercase tracking-[0.08em] rounded-full whitespace-nowrap"
                            style={step.optional
                              ? { padding: "2px 8px", border: "1px dashed var(--accent)", color: "var(--accent)" }
                              : { padding: "2px 8px", border: "1px solid var(--line)", color: "var(--muted3)" }}>
                            {step.optional ? "Optional" : "Required"}
                          </button>
                          <button
                            onClick={() => setTemplateDraft({ ...templateDraft, steps: templateDraft.steps.filter((x) => x.id !== step.id) })}
                            className="shrink-0 p-0.5 rounded" style={{ color: "var(--muted2)" }} title="Remove step">
                            <Trash2 className="w-[13px] h-[13px]" />
                          </button>
                        </div>
                      ))}
                    </div>

                    <div style={{ padding: "12px 16px 0" }}>
                      <input
                        value={newTemplateStep}
                        onChange={(e) => setNewTemplateStep(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" && newTemplateStep.trim()) {
                            e.preventDefault();
                            setTemplateDraft({
                              ...templateDraft,
                              steps: [...templateDraft.steps, { id: `new-${Date.now()}`, text: newTemplateStep.trim() }],
                            });
                            setNewTemplateStep("");
                          }
                        }}
                        placeholder="Add a step…"
                        className="w-full text-[13px] rounded-[10px] outline-none placeholder:text-[color:var(--muted3)]"
                        style={{ padding: "10px 13px", background: "var(--form-bg)", border: "1px solid var(--form-bd)", color: "var(--ink)" }}
                      />
                    </div>

                    <div className="flex items-start gap-2.5 rounded-[11px]" style={{ margin: "14px 16px 0", padding: "12px 14px", background: "var(--tint)" }}>
                      <button
                        onClick={() => setTemplateDraft({ ...templateDraft, blockCompletion: !templateDraft.blockCompletion })}
                        className="relative shrink-0 rounded-full"
                        style={{ width: 32, height: 18, background: templateDraft.blockCompletion ? "var(--pill-active)" : "var(--line)" }}
                        role="switch" aria-checked={templateDraft.blockCompletion}>
                        <span className="absolute rounded-full" style={{ top: 2, left: templateDraft.blockCompletion ? 16 : 2, width: 14, height: 14, background: "var(--drawer)", transition: "left .15s ease" }} />
                      </button>
                      <div>
                        <div className="text-[12.5px]" style={{ color: "var(--ink2)" }}>Block the task until every required step is ticked</div>
                        <div className="text-[11.5px] mt-0.5" style={{ color: "var(--muted)" }}>Off by default — steps are a memory aid, not a gate. Optional steps never block.</div>
                      </div>
                    </div>

                    <p className="text-[11.5px]" style={{ padding: "12px 16px 0", color: "var(--muted)" }}>
                      Changes apply to checklists you attach from now on. Copies already on a task stay as they were.
                    </p>

                    <div className="flex items-center justify-between" style={{ padding: "16px" }}>
                      <button onClick={() => void handleDeleteTemplate(template.id)}
                        className="text-[12.5px] font-semibold" style={{ color: "#dc2626" }}>
                        Delete checklist
                      </button>
                      <div className="flex items-center gap-2">
                        <button onClick={() => { setExpandedTemplateId(null); setTemplateDraft(null); }}
                          className="text-[12.5px] font-medium rounded-[10px]" style={{ padding: "9px 16px", background: "var(--chip)", color: "var(--ink2)" }}>
                          Cancel
                        </button>
                        <button onClick={() => void handleSaveTemplate(template.id)} disabled={templateSaving}
                          className="cta text-[12.5px] font-semibold rounded-[10px] disabled:opacity-50"
                          style={{ padding: "9px 20px", background: "var(--btn-primary)", color: "var(--btn-fg)" }}>
                          {templateSaving ? "Saving…" : "Done"}
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })
            )}
          </div>

          {myndlistConfigured && (
            <div style={{ padding: "16px 22px 26px" }}>
              <button
                onClick={async () => {
                  const created = await handleCreateTemplate("Untitled checklist");
                  if (created) startEditTemplate(created);
                }}
                disabled={templateSaving}
                className="hovrow w-full text-[13px] rounded-[11px] disabled:opacity-50"
                style={{ padding: "11px", textAlign: "center", border: "1px dashed var(--check-bd)", color: "var(--muted5)" }}>
                + New checklist
              </button>
            </div>
          )}
        </div>
      )}

      {/* Search command palette */}
      {searchOpen && (
        <>
          <div onClick={() => setSearchOpen(false)} className="fixed inset-0 z-[70]" style={{ background: "var(--overlay)", animation: "fadeIn .15s ease" }} />
          <div className="fixed left-1/2 -translate-x-1/2 top-[12vh] z-[71] w-[580px] max-w-[92vw] rounded-[16px] overflow-hidden"
            style={{ background: "var(--drawer)", border: "1px solid var(--drawer-bd)", boxShadow: "0 30px 70px -30px rgba(70,55,30,0.5)" }}>
            <div className="flex items-center gap-3 px-4 py-3" style={{ borderBottom: "1px solid var(--line2)" }}>
              <Search className="w-4 h-4" style={{ color: "var(--muted)" }} />
              <input
                autoFocus
                type="text"
                placeholder="Search tasks and routines…"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Escape") setSearchOpen(false); }}
                className="flex-1 bg-transparent outline-none text-[15px]"
                style={{ color: "var(--ink)" }}
              />
              <span className="text-[11px] px-1.5 py-0.5 rounded" style={{ background: "var(--chip)", color: "var(--muted)" }}>esc</span>
            </div>
            <div className="max-h-[52vh] overflow-y-auto py-2">
              {(() => {
                const q = searchQuery.trim().toLowerCase();
                const matchTasks = q
                  ? tasks.filter(t => t.title.toLowerCase().includes(q) || t.description?.toLowerCase().includes(q))
                  : [];
                const matchRoutine = q ? checklistItems.filter(i => i.title.toLowerCase().includes(q)) : [];
                const matchTemplates = q ? myndlistTemplates.filter(t => t.name.toLowerCase().includes(q)) : [];
                if (!q) {
                  return <div className="px-4 py-6 text-[13px] text-center" style={{ color: "var(--muted)" }}>Start typing to find a task, routine item or checklist.</div>;
                }
                if (matchTasks.length === 0 && matchRoutine.length === 0 && matchTemplates.length === 0) {
                  return <div className="px-4 py-6 text-[13px] text-center" style={{ color: "var(--muted)" }}>No matches for &ldquo;{searchQuery}&rdquo;.</div>;
                }
                return (
                  <>
                    {MATRIX_ORDER.map((quadrant) => {
                      const rows = matchTasks.filter(t => t.quadrant === quadrant);
                      if (rows.length === 0) return null;
                      const meta = MATRIX_META[quadrant];
                      return (
                        <div key={quadrant} className="mb-1">
                          <div className="px-4 pt-2 pb-1 text-[10px] uppercase tracking-[0.12em]" style={{ color: "var(--muted2)" }}>{meta.name} · {rows.length}</div>
                          {rows.map((t) => (
                            <button key={t._id}
                              onClick={() => { setSearchOpen(false); setSearchQuery(""); void openTaskForEdit(t); }}
                              className="hovrow w-full flex items-center gap-3 px-4 py-2 text-left">
                              <span className="w-[7px] h-[7px] rounded-full shrink-0" style={{ background: meta.color }} />
                              <span className="flex-1 text-[14px] truncate" style={{ color: t.status === "completed" ? "var(--strike)" : "var(--ink2)", textDecoration: t.status === "completed" ? "line-through" : undefined }}>{t.title}</span>
                              {isTaskOverdue(t) && <span className="text-[10px] px-[7px] py-px rounded-[5px]" style={{ color: "var(--tag-fg)", background: "var(--tag-bg)" }}>Overdue</span>}
                              {t.dueDate && !isTaskOverdue(t) && <span className="text-[11px]" style={{ color: "var(--muted)" }}>{format(new Date(t.dueDate), "MMM d")}</span>}
                            </button>
                          ))}
                        </div>
                      );
                    })}
                    {matchRoutine.length > 0 && (
                      <div className="mb-1">
                        <div className="px-4 pt-2 pb-1 text-[10px] uppercase tracking-[0.12em]" style={{ color: "var(--muted2)" }}>Routine · {matchRoutine.length}</div>
                        {matchRoutine.map((i) => (
                          <button key={i._id}
                            onClick={() => { setSearchOpen(false); setRoutineDrawerOpen(true); }}
                            className="hovrow w-full flex items-center gap-3 px-4 py-2 text-left">
                            <Repeat className="w-3.5 h-3.5 shrink-0" style={{ color: "var(--muted)" }} />
                            <span className="flex-1 text-[14px] truncate" style={{ color: "var(--ink2)" }}>{i.title}</span>
                            <span className="text-[11px]" style={{ color: "var(--muted)" }}>{i.frequency}</span>
                          </button>
                        ))}
                      </div>
                    )}
                    {matchTemplates.length > 0 && (
                      <div className="mb-1">
                        <div className="px-4 pt-2 pb-1 text-[10px] uppercase tracking-[0.12em]" style={{ color: "var(--muted2)" }}>Checklists · {matchTemplates.length}</div>
                        {matchTemplates.map((t) => (
                          <button key={t.id}
                            onClick={() => { setSearchOpen(false); openChecklistLibrary(t.id); }}
                            className="hovrow w-full flex items-center gap-3 px-4 py-2 text-left">
                            <ListChecks className="w-3.5 h-3.5 shrink-0" style={{ color: "var(--muted)" }} />
                            <span className="flex-1 text-[14px] truncate" style={{ color: "var(--ink2)" }}>{t.name}</span>
                            <span className="text-[11px]" style={{ color: "var(--muted)" }}>{templateStepSummary(t)}</span>
                          </button>
                        ))}
                      </div>
                    )}
                  </>
                );
              })()}
            </div>
            <div className="flex items-center gap-4 px-4 py-2 text-[11px]" style={{ borderTop: "1px solid var(--line2)", color: "var(--muted)" }}>
              <span>↵ open</span><span>esc close</span>
            </div>
          </div>
        </>
      )}

      {/* Floating Action Button. The pop-up editor covers it; the docked one would sit under it, so it steps aside. */}
      {!taskOpen && (
      <button
        onClick={() => openModalForQuadrant("urgent-important")}
        className="cta fixed bottom-20 right-4 md:bottom-24 md:right-6 p-3 md:p-4 rounded-full shadow-lg transition-colors z-40"
        style={{ background: "var(--btn-primary)", color: "var(--btn-fg)" }}
        title="Add a task"
      >
        <Plus className="w-5 h-5 md:w-6 md:h-6" />
      </button>
      )}

      {/* Task editor: a pop-up, or (modular layout, large screens) a drawer inside the matrix panel. */}
      {isModalOpen && dockTask(
        <div className={taskDocked ? "task-drawer flex flex-1 min-w-0 min-h-0" : "fixed inset-0 flex items-center justify-center p-4 z-50"}
          role={taskDocked ? "complementary" : undefined} aria-label={taskDocked ? "Task details" : undefined}
          style={taskDocked ? undefined : { background: "var(--overlay)" }}>
          <div className={taskDocked ? "w-full flex flex-col [&_*]:[scrollbar-width:thin]" : "w-full max-w-[520px] max-h-[90vh] flex flex-col rounded-[18px] overflow-hidden"}
            style={taskDocked
              ? { color: "var(--ink)" }
              : { background: "var(--drawer)", border: "1px solid var(--drawer-bd)", color: "var(--ink)", boxShadow: "0 30px 70px -30px rgba(70,55,30,0.5)" }}>

            {/* header */}
            <div className="flex items-center justify-between shrink-0" style={{ padding: taskDocked ? "11px 16px 11px 24px" : "15px 22px", borderBottom: "1px solid var(--line2)", background: taskDocked ? undefined : "var(--form-bg)" }}>
              <span className="text-[11px] tracking-[0.14em] uppercase" style={{ color: "var(--muted5)" }}>
                {editingTask ? "Edit task" : "New task"}
                {editingTask && (() => {
                  const src = describeSource(editingTask.source);
                  // "Label tasks added by AI" still governs the AI label.
                  if (src.kind === "ai" && !mcpConfig.preferences.labelAiTasks) return null;
                  const text = src.kind === "app" ? src.label : `via ${src.label}`;
                  return (
                    <span className="normal-case tracking-normal" title={src.url ? "Open the original" : undefined}>
                      {" · "}
                      {src.url ? (
                        <a href={src.url} target="_blank" rel="noopener noreferrer" className="hover:underline" style={{ color: "var(--accent)" }}>{text}</a>
                      ) : text}
                    </span>
                  );
                })()}
              </span>
              <div className="flex items-center gap-1">
                {formData.dueDate && (
                  <DropdownMenu.Root>
                    <DropdownMenu.Trigger asChild>
                      <button className="p-1 rounded-lg hover:bg-[var(--hover)] outline-none" title="Add to calendar / export iCal">
                        <Share2 className="w-[17px] h-[17px]" style={{ color: "var(--muted5)" }} />
                      </button>
                    </DropdownMenu.Trigger>
                    <DropdownMenu.Portal>
                      <DropdownMenu.Content align="end" sideOffset={6} className={MENU_CLS}>
                        {([
                          { id: "google", label: "Google Calendar", color: "#ef4444" },
                          { id: "outlook", label: "Outlook.com", color: "var(--accent)" },
                          { id: "office365", label: "Office 365", color: "#2563eb" },
                          { id: "yahoo", label: "Yahoo Calendar", color: "#a855f7" },
                        ] as const).map((p) => (
                          <DropdownMenu.Item key={p.id} className={MENU_ITEM}
                            onSelect={() => { exportEditingTaskToCalendar(p.id); toast.success(`Opening ${p.label}`); }}>
                            <Calendar className="w-4 h-4" style={{ color: p.color }} />
                            {p.label}
                          </DropdownMenu.Item>
                        ))}
                        <DropdownMenu.Separator className="h-px my-1 bg-[var(--line3)]" />
                        <DropdownMenu.Item className={MENU_ITEM}
                          onSelect={() => { exportEditingTaskToCalendar("ics"); toast.success("Downloading .ics file"); }}>
                          <Download className="w-4 h-4 text-[var(--muted)]" />
                          Download .ics
                        </DropdownMenu.Item>
                      </DropdownMenu.Content>
                    </DropdownMenu.Portal>
                  </DropdownMenu.Root>
                )}
                <button onClick={closeModal} className="p-1 rounded-lg hover:bg-[var(--hover)]" style={{ color: "var(--muted5)" }}>
                  <X className="w-[18px] h-[18px]" />
                </button>
              </div>
            </div>

            {/* body */}
            <div className="flex-1 overflow-y-auto" style={{ padding: taskDocked ? "22px max(24px, calc(100% - 784px)) 22px 24px" : "22px" }}>
              <input
                type="text"
                autoFocus={!editingTask}
                value={formData.title}
                onChange={(e) => setFormData(prev => ({ ...prev, title: e.target.value }))}
                placeholder="Task name"
                className="w-full bg-transparent outline-none text-[24px] font-semibold leading-tight placeholder:text-[color:var(--muted3)]"
                style={{ color: "var(--ink)" }}
              />
              <textarea
                value={formData.description}
                onChange={(e) => setFormData(prev => ({ ...prev, description: e.target.value }))}
                placeholder="Add a description…"
                rows={2}
                className={cn("w-full bg-transparent outline-none text-[14.5px] mt-2 resize-none placeholder:text-[color:var(--muted3)]", taskDocked && "field-sizing-content min-h-11")}
                style={{ color: "var(--ink3)" }}
              />

              {/* attribute chips */}
              <div className="flex flex-wrap gap-2 mt-3">
                {/* priority — urgent & important is always high, so no choice to make */}
                {formData.quadrant !== "urgent-important" && (
                  <DropdownMenu.Root>
                    <DropdownMenu.Trigger asChild>
                      <button className={CHIP_BASE} style={CHIP_SET}>
                        <span className="w-[8px] h-[8px] rounded-full shrink-0" style={{ background: PRIORITY_META[formData.priority].color }} />
                        {PRIORITY_META[formData.priority].label}
                      </button>
                    </DropdownMenu.Trigger>
                    <DropdownMenu.Portal>
                      <DropdownMenu.Content align="start" sideOffset={6} className={MENU_CLS}>
                        {(["high", "medium", "low"] as const).map((p) => (
                          <DropdownMenu.Item key={p} className={MENU_ITEM}
                            onSelect={() => setFormData(prev => ({ ...prev, priority: p }))}>
                            <span className="w-[8px] h-[8px] rounded-full shrink-0" style={{ background: PRIORITY_META[p].color }} />
                            {PRIORITY_META[p].label} priority
                          </DropdownMenu.Item>
                        ))}
                      </DropdownMenu.Content>
                    </DropdownMenu.Portal>
                  </DropdownMenu.Root>
                )}

                {/* quadrant */}
                <DropdownMenu.Root>
                  <DropdownMenu.Trigger asChild>
                    <button className={CHIP_BASE} style={CHIP_SET}>
                      <span className="w-[8px] h-[8px] rounded-[2px] shrink-0" style={{ background: MATRIX_META[formData.quadrant].color }} />
                      {QUADRANT_SHORT[formData.quadrant]}
                    </button>
                  </DropdownMenu.Trigger>
                  <DropdownMenu.Portal>
                    <DropdownMenu.Content align="start" sideOffset={6} className={MENU_CLS}>
                      {MATRIX_ORDER.map((q) => (
                        <DropdownMenu.Item key={q} className={MENU_ITEM}
                          onSelect={() => setFormData(prev => ({ ...prev, quadrant: q, priority: q === "urgent-important" ? "high" : prev.priority }))}>
                          <span className="w-[8px] h-[8px] rounded-[2px] shrink-0" style={{ background: MATRIX_META[q].color }} />
                          {QUADRANT_SHORT[q]}
                        </DropdownMenu.Item>
                      ))}
                    </DropdownMenu.Content>
                  </DropdownMenu.Portal>
                </DropdownMenu.Root>

                {/* due date + time */}
                <DropdownMenu.Root>
                  <DropdownMenu.Trigger asChild>
                    <button className={CHIP_BASE} style={formData.dueDate ? CHIP_SET : CHIP_UNSET}>
                      {formData.dueDate ? (
                        <>
                          <CalendarDays className="w-[13px] h-[13px] shrink-0" />
                          {format(parseYmd(formData.dueDate), "MMM d")}
                        </>
                      ) : "+ Due date"}
                    </button>
                  </DropdownMenu.Trigger>
                  <DropdownMenu.Portal>
                    <DropdownMenu.Content align="start" sideOffset={6} className={MENU_CLS}>
                      {([["today", "Today"], ["tomorrow", "Tomorrow"], ["nextWeek", "Next week"]] as const).map(([when, label]) => (
                        <DropdownMenu.Item key={when} className={MENU_ITEM}
                          onSelect={() => {
                            const base = when === "today" ? new Date() : when === "tomorrow" ? addDays(new Date(), 1) : addDays(new Date(), 7);
                            setFormData(prev => ({ ...prev, dueDate: format(base, "yyyy-MM-dd") }));
                          }}>
                          <CalendarDays className="w-4 h-4" style={{ color: "var(--muted2)" }} />
                          {label}
                        </DropdownMenu.Item>
                      ))}
                      <DropdownMenu.Separator className="h-px my-1 bg-[var(--line3)]" />
                      <div className="p-1.5 flex flex-col gap-2" onKeyDown={(e) => e.stopPropagation()}>
                        <input type="date" min={format(new Date(), "yyyy-MM-dd")} value={formData.dueDate}
                          onChange={(e) => {
                            if (e.target.value && e.target.value < format(new Date(), "yyyy-MM-dd")) return;
                            setFormData(prev => ({ ...prev, dueDate: e.target.value }));
                          }}
                          className="w-full text-[13px] rounded-[9px] outline-none" style={{ padding: "8px 11px", background: "var(--field)", border: "1px solid var(--field-bd)", color: "var(--ink)" }} />
                        <input type="time" value={formData.dueTime} disabled={!formData.dueDate}
                          onChange={(e) => setFormData(prev => ({ ...prev, dueTime: e.target.value }))}
                          className="w-full text-[13px] rounded-[9px] outline-none disabled:opacity-50" style={{ padding: "8px 11px", background: "var(--field)", border: "1px solid var(--field-bd)", color: "var(--ink)" }} />
                      </div>
                      {formData.dueDate && (
                        <DropdownMenu.Item className={MENU_ITEM}
                          onSelect={() => setFormData(prev => ({ ...prev, dueDate: "", dueTime: "12:00" }))}>
                          <X className="w-4 h-4" style={{ color: "var(--muted2)" }} />
                          Clear date
                        </DropdownMenu.Item>
                      )}
                    </DropdownMenu.Content>
                  </DropdownMenu.Portal>
                </DropdownMenu.Root>

                {/* duration */}
                <DropdownMenu.Root>
                  <DropdownMenu.Trigger asChild>
                    <button className={CHIP_BASE} style={typeof formData.duration === "number" ? CHIP_SET : CHIP_UNSET}>
                      {typeof formData.duration === "number" ? (
                        <>
                          <Clock className="w-[13px] h-[13px] shrink-0" />
                          {formatShortDuration(formData.duration)}
                        </>
                      ) : "+ Duration"}
                    </button>
                  </DropdownMenu.Trigger>
                  <DropdownMenu.Portal>
                    <DropdownMenu.Content align="start" sideOffset={6} className={MENU_CLS}>
                      {DURATION_OPTIONS.map((min) => (
                        <DropdownMenu.Item key={min} className={MENU_ITEM}
                          onSelect={() => setFormData(prev => ({ ...prev, duration: min }))}>
                          <Clock className="w-4 h-4" style={{ color: "var(--muted2)" }} />
                          {formatShortDuration(min)}
                        </DropdownMenu.Item>
                      ))}
                      {typeof formData.duration === "number" && (
                        <>
                          <DropdownMenu.Separator className="h-px my-1 bg-[var(--line3)]" />
                          <DropdownMenu.Item className={MENU_ITEM}
                            onSelect={() => setFormData(prev => ({ ...prev, duration: "" }))}>
                            <X className="w-4 h-4" style={{ color: "var(--muted2)" }} />
                            No duration
                          </DropdownMenu.Item>
                        </>
                      )}
                    </DropdownMenu.Content>
                  </DropdownMenu.Portal>
                </DropdownMenu.Root>

                {/* goal */}
                {(() => {
                  const today = format(new Date(), "yyyy-MM-dd");
                  const options = [
                    ...currentWeekGoals.filter(g => g.status === "active"),
                    ...currentMonthGoals.filter(g => g.status === "active"),
                    ...currentYearGoals.filter(g => g.status === "active"),
                    ...goals.filter(g => g.periodType === "custom" && g.status === "active" && (g.startDate ?? "") <= today && (g.endDate ?? "") >= today),
                  ];
                  const selected = formData.goalId ? goalsById.get(formData.goalId) : undefined;
                  if (options.length === 0 && !selected) return null;
                  return (
                    <DropdownMenu.Root>
                      <DropdownMenu.Trigger asChild>
                        <button className={cn(CHIP_BASE, "max-w-[220px]")} style={selected ? CHIP_SET : CHIP_UNSET}>
                          {selected ? (
                            <>
                              <Star className="w-[13px] h-[13px] shrink-0" style={{ fill: "var(--accent)", color: "var(--accent)" }} />
                              <span className="truncate">{selected.title}</span>
                            </>
                          ) : "+ Goal"}
                        </button>
                      </DropdownMenu.Trigger>
                      <DropdownMenu.Portal>
                        <DropdownMenu.Content align="start" sideOffset={6} className={MENU_CLS}>
                          {selected && !options.some(g => g._id === selected._id) && (
                            <DropdownMenu.Item className={MENU_ITEM} onSelect={() => { /* keep */ }}>
                              <Star className="w-4 h-4" style={{ fill: "var(--accent)", color: "var(--accent)" }} />
                              <span className="truncate">{goalOptionLabel(selected)}</span>
                            </DropdownMenu.Item>
                          )}
                          {options.map((g) => (
                            <DropdownMenu.Item key={g._id} className={MENU_ITEM}
                              onSelect={() => setFormData(prev => ({ ...prev, goalId: g._id }))}>
                              <Star className="w-4 h-4 shrink-0" style={{ color: formData.goalId === g._id ? "var(--accent)" : "var(--muted2)", fill: formData.goalId === g._id ? "var(--accent)" : "none" }} />
                              <span className="truncate">{g.title}</span>
                            </DropdownMenu.Item>
                          ))}
                          {formData.goalId && (
                            <>
                              <DropdownMenu.Separator className="h-px my-1 bg-[var(--line3)]" />
                              <DropdownMenu.Item className={MENU_ITEM} onSelect={() => setFormData(prev => ({ ...prev, goalId: "" }))}>
                                <X className="w-4 h-4" style={{ color: "var(--muted2)" }} />
                                No goal
                              </DropdownMenu.Item>
                            </>
                          )}
                        </DropdownMenu.Content>
                      </DropdownMenu.Portal>
                    </DropdownMenu.Root>
                  );
                })()}

                {/* nest under another task — only for tasks that aren't parents themselves */}
                {editingTask && (editingTask.subtaskCount ?? 0) === 0 && (() => {
                  const selectedParent = formData.linkedParentId ? tasks.find(t => t._id === formData.linkedParentId) : undefined;
                  const nestCandidates = tasks
                    .filter(t => t._id !== editingTask._id && t.linkedParentId !== editingTask._id)
                    .filter(t => nestQuadrantFilter === "all" || t.quadrant === nestQuadrantFilter)
                    .filter(t => t.title.toLowerCase().includes(nestSearch.trim().toLowerCase()));
                  return (
                    <DropdownMenu.Root onOpenChange={(o) => { if (!o) setNestSearch(""); }}>
                      <DropdownMenu.Trigger asChild>
                        <button className={cn(CHIP_BASE, "max-w-[220px]")} style={selectedParent ? CHIP_SET : CHIP_UNSET}>
                          {selectedParent ? (
                            <>
                              <Link2 className="w-[13px] h-[13px] shrink-0" />
                              <span className="truncate">{selectedParent.title}</span>
                            </>
                          ) : "+ Nest under"}
                        </button>
                      </DropdownMenu.Trigger>
                      <DropdownMenu.Portal>
                        <DropdownMenu.Content align="start" sideOffset={6} className="w-[300px] rounded-[12px] p-0 shadow-lg z-[200] bg-[var(--drawer)] border border-[var(--drawer-bd)] overflow-hidden">
                          <div className="p-2" style={{ borderBottom: "1px solid var(--line2)" }} onKeyDown={(e) => e.stopPropagation()}>
                            <div className="flex items-center gap-2 px-2 py-1.5 rounded-md" style={{ background: "var(--tint)" }}>
                              <Search className="w-3.5 h-3.5 shrink-0" style={{ color: "var(--muted)" }} />
                              <input type="text" value={nestSearch} onChange={(e) => setNestSearch(e.target.value)}
                                placeholder="Search tasks…" className="flex-1 bg-transparent text-sm outline-none" style={{ color: "var(--ink)" }} />
                            </div>
                            <div className="flex flex-wrap gap-1 mt-2">
                              <button type="button" onClick={() => setNestQuadrantFilter("all")}
                                className="text-[11px] px-2.5 py-1 rounded-full" style={{ background: nestQuadrantFilter === "all" ? "var(--pill-active)" : "var(--chip)", color: nestQuadrantFilter === "all" ? "var(--btn-fg)" : "var(--ink3)" }}>All</button>
                              {MATRIX_ORDER.map((q) => (
                                <button key={q} type="button" onClick={() => setNestQuadrantFilter(q)}
                                  className="text-[11px] px-2.5 py-1 rounded-full flex items-center gap-1.5" style={{ background: nestQuadrantFilter === q ? "var(--pill-active)" : "var(--chip)", color: nestQuadrantFilter === q ? "var(--btn-fg)" : "var(--ink3)" }}>
                                  <span className="w-[6px] h-[6px] rounded-full" style={{ background: MATRIX_META[q].color }} />
                                  {MATRIX_META[q].name}
                                </button>
                              ))}
                            </div>
                          </div>
                          <div className="max-h-[220px] overflow-y-auto py-1">
                            <DropdownMenu.Item className={MENU_ITEM} onSelect={() => setFormData(prev => ({ ...prev, linkedParentId: "" }))}>
                              <span className="w-[7px] h-[7px] shrink-0" />
                              Not nested
                              {!formData.linkedParentId && <CheckCircle2 className="w-3.5 h-3.5 ml-auto" style={{ color: "var(--accent)" }} />}
                            </DropdownMenu.Item>
                            {nestCandidates.map((t) => (
                              <DropdownMenu.Item key={t._id} className={MENU_ITEM}
                                onSelect={() => setFormData(prev => ({ ...prev, linkedParentId: t._id }))}>
                                <span className="w-[7px] h-[7px] rounded-full shrink-0" style={{ background: MATRIX_META[t.quadrant].color }} />
                                <span className="truncate">{t.title}</span>
                                {formData.linkedParentId === t._id && <CheckCircle2 className="w-3.5 h-3.5 ml-auto shrink-0" style={{ color: "var(--accent)" }} />}
                              </DropdownMenu.Item>
                            ))}
                            {nestCandidates.length === 0 && (
                              <div className="px-3 py-3 text-sm text-center" style={{ color: "var(--muted)" }}>No matching tasks</div>
                            )}
                          </div>
                        </DropdownMenu.Content>
                      </DropdownMenu.Portal>
                    </DropdownMenu.Root>
                  );
                })()}
              </div>

              {/* subtasks */}
              {editingTask && !editingTask.parentTaskId && (
                <div className="mt-5 pt-5" style={{ borderTop: "1px solid var(--line2)" }}>
                  <div className="flex items-center justify-between mb-1">
                    <span className="text-[11px] tracking-[0.14em] uppercase" style={{ color: "var(--muted5)" }}>Subtasks</span>
                    {subtasks.length > 0 && (
                      <span className="text-[12px]" style={{ color: "var(--muted)" }}>
                        {subtasks.filter(s => s.status === "completed").length}/{subtasks.length} done
                      </span>
                    )}
                  </div>
                  <div className="text-[12px] mb-2.5" style={{ color: "var(--muted3)" }}>
                    Work that belongs only to this task. Must be finished before it closes.
                  </div>
                  {subtasks.length > 0 && (
                    <div className="h-[4px] rounded-full overflow-hidden mb-3" style={{ background: "var(--line3)" }}>
                      <div className="h-full rounded-full" style={{ width: `${(subtasks.filter(s => s.status === "completed").length / subtasks.length) * 100}%`, background: "var(--pill-active)" }} />
                    </div>
                  )}

                  {subtasksLoading ? (
                    <div className="flex flex-col gap-2">
                      {[1, 2, 3].map((i) => (
                        <div key={i} className="flex items-center gap-2.5 py-1.5">
                          <div className="w-[18px] h-[18px] rounded-full skel shrink-0" />
                          <div className="flex-1 h-4 skel" />
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="flex flex-col">
                      {subtasks.map((subtask) => (
                        <div key={subtask._id} className="group flex items-center gap-2.5 py-[7px]">
                          <button onClick={() => handleToggleSubtaskComplete(subtask)} className="shrink-0 rounded-full outline-none">
                            {subtask.status === "completed"
                              ? <CheckCircle2 className="w-[18px] h-[18px]" style={{ color: "var(--accent)" }} />
                              : <span className="block w-[17px] h-[17px] rounded-full" style={{ border: "1.5px solid var(--check-bd)" }} />}
                          </button>
                          {editingSubtaskId === subtask._id ? (
                            <input
                              type="text"
                              autoFocus
                              value={editingSubtaskTitle}
                              onChange={(e) => setEditingSubtaskTitle(e.target.value)}
                              onBlur={() => void handleUpdateSubtaskTitle(subtask._id)}
                              onKeyDown={(e) => {
                                if (e.key === "Enter") { e.preventDefault(); void handleUpdateSubtaskTitle(subtask._id); }
                                else if (e.key === "Escape") { e.preventDefault(); cancelEditSubtask(); }
                              }}
                              className="flex-1 text-[14px] px-2 py-1 rounded-[8px] outline-none"
                              style={{ background: "var(--field)", border: "1px solid var(--field-bd)", color: "var(--ink)" }}
                            />
                          ) : (
                            <span onClick={() => startEditSubtask(subtask)} className="flex-1 text-[14px] cursor-text"
                              style={{ color: subtask.status === "completed" ? "var(--strike)" : "var(--ink2)", textDecoration: subtask.status === "completed" ? "line-through" : undefined }}>
                              {subtask.title}
                              {subtask.linkedParentId && (
                                <span className="ml-2 text-[10px] px-[6px] py-px rounded-[5px] align-middle" style={{ color: "var(--accent)", background: "var(--chip)" }}>linked</span>
                              )}
                            </span>
                          )}
                          {editingSubtaskId !== subtask._id && !subtask.linkedParentId && (
                            <button onClick={() => startEditSubtask(subtask)} aria-label="Edit subtask"
                              className="p-1 rounded shrink-0 opacity-0 group-hover:opacity-100 transition-opacity hover:bg-[var(--hover)]" style={{ color: "var(--muted2)" }}>
                              <Edit3 className="w-3.5 h-3.5" />
                            </button>
                          )}
                          {subtask.linkedParentId ? (
                            <button onClick={() => void handleUnlinkSubtask(subtask)} title="Unlink (keeps the task in its quadrant)"
                              className="p-1 rounded shrink-0 opacity-0 group-hover:opacity-100 transition-opacity hover:bg-[var(--hover)]" style={{ color: "var(--muted2)" }}>
                              <Unlink className="w-3.5 h-3.5" />
                            </button>
                          ) : (
                            <button onClick={() => handleDeleteSubtask(subtask._id)}
                              className="p-1 rounded shrink-0 opacity-0 group-hover:opacity-100 transition-opacity hover:bg-[var(--tag-bg)]" style={{ color: "var(--tag-fg)" }}>
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      ))}
                    </div>
                  )}

                  {/* add subtask */}
                  <div className="hovrow flex items-center gap-2.5 mt-2 rounded-[10px]" style={{ padding: "9px 11px", border: "1px dashed var(--dash)" }}>
                    <span className="block w-[17px] h-[17px] rounded-full shrink-0" style={{ border: "1.5px dashed var(--check-bd)" }} />
                    <input
                      type="text"
                      placeholder="Add a subtask…"
                      value={newSubtaskTitle}
                      onChange={(e) => setNewSubtaskTitle(e.target.value)}
                      onKeyDown={(e) => { if (e.key === "Enter" && newSubtaskTitle.trim()) { e.preventDefault(); void handleAddSubtask(); } }}
                      className="flex-1 bg-transparent text-[14px] outline-none placeholder:text-[color:var(--muted3)]"
                      style={{ color: "var(--ink)" }}
                    />
                    <button onClick={() => void handleAddSubtask()} disabled={!newSubtaskTitle.trim()}
                      className="shrink-0 w-[26px] h-[26px] rounded-[8px] flex items-center justify-center disabled:opacity-40"
                      style={{ background: "var(--chip)", color: "var(--ink3)" }}>
                      <Plus className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              )}

              {/* checklists — reusable procedures copied in from the library */}
              {editingTask && !editingTask.parentTaskId && (
                <div className="mt-5 pt-5" style={{ borderTop: "1px solid var(--line2)" }}>
                  <div className="flex items-baseline justify-between mb-1">
                    <span className="text-[11px] tracking-[0.14em] uppercase" style={{ color: "var(--muted5)" }}>Checklists</span>
                    <button onClick={() => openChecklistLibrary()} className="text-[11.5px]" style={{ color: "var(--accent)" }}>Library ›</button>
                  </div>
                  <div className="text-[12px] mb-3.5" style={{ color: "var(--muted3)" }}>
                    Saved procedures you run again on every job. Ticking is for your own tracking.
                  </div>

                  {[...(editingTask.checklists ?? [])].sort((a, b) => a.order - b.order).map((checklist) => {
                    // Counts cover required steps; optional ones are shown separately and never block.
                    const progress = stepProgress(checklist.steps);
                    const onlyOptional = progress.total === 0 && progress.optionalTotal > 0;
                    const countLabel = onlyOptional
                      ? `${progress.optionalDone}/${progress.optionalTotal}`
                      : `${progress.done}/${progress.total}`;
                    const countTitle = onlyOptional
                      ? `${progress.optionalDone} of ${progress.optionalTotal} optional steps done`
                      : `${progress.done} of ${progress.total} required steps done` +
                        (progress.optionalTotal ? `, plus ${progress.optionalTotal} optional (${progress.optionalDone} done)` : "");
                    const open = expandedTaskChecklistIds.has(checklist.id);
                    // Blank rows count for nothing and only show as empty lines, so they're hidden.
                    const shown = open ? checklist.steps.filter(s => !isBlankStep(s) || s.id.startsWith("tmp-")) : [];
                    return (
                      <div key={checklist.id} className="group rounded-[13px] overflow-hidden mb-2.5"
                        style={{ background: "var(--surface)", border: "1px solid var(--surface-bd)" }}>
                        <div className="flex items-center gap-2.5 cursor-pointer" style={{ padding: "13px 15px" }}
                          onClick={() => setExpandedTaskChecklistIds(prev => {
                            const next = new Set(prev);
                            if (next.has(checklist.id)) next.delete(checklist.id); else next.add(checklist.id);
                            return next;
                          })}>
                          <span className="text-[10px] w-[10px] shrink-0" style={{ color: "var(--muted2)" }}>{open ? "▾" : "›"}</span>
                          <span className="flex-1 min-w-0 truncate text-[14px] font-medium" style={{ color: "var(--ink)" }}>{checklist.name}</span>
                          <span className="flex items-center gap-2 shrink-0">
                            <span className="w-[52px] h-[5px] rounded-full overflow-hidden" style={{ background: "var(--line3)" }}>
                              <span className="block h-full" style={{ width: `${progress.percent}%`, background: "var(--pill-active)" }} />
                            </span>
                            <span className="text-[11.5px] whitespace-nowrap" title={countTitle} aria-label={countTitle}
                              style={{ color: progress.complete ? "var(--accent)" : "var(--muted)" }}>
                              {countLabel}
                              {(progress.optionalTotal > 0) && (
                                <span style={{ color: "var(--muted3)" }}>
                                  {onlyOptional ? " optional" : ` +${progress.optionalTotal} optional`}
                                </span>
                              )}
                            </span>
                          </span>
                          <DropdownMenu.Root>
                            <DropdownMenu.Trigger asChild>
                              <button onClick={(e) => e.stopPropagation()}
                                className="shrink-0 px-1 rounded text-[14px] outline-none"
                                style={{ color: "var(--muted2)" }}>⋮</button>
                            </DropdownMenu.Trigger>
                            <DropdownMenu.Portal>
                              <DropdownMenu.Content align="end" sideOffset={6} className={MENU_CLS}>
                                <DropdownMenu.Item className={MENU_ITEM} onSelect={() => void handleResetChecklist(editingTask._id, checklist.id)}>
                                  Reset all steps
                                </DropdownMenu.Item>
                                {checklist.sourceId && (
                                  <DropdownMenu.Item className={MENU_ITEM} onSelect={() => void handlePushChecklistToTemplate(editingTask._id, checklist.id)}>
                                    Save changes to checklist
                                  </DropdownMenu.Item>
                                )}
                                <DropdownMenu.Separator className="h-px my-1" style={{ background: "var(--line3)" }} />
                                <DropdownMenu.Item className={MENU_ITEM} style={{ color: "var(--tag-fg)" }}
                                  onSelect={() => void handleDetachChecklist(editingTask._id, checklist.id)}>
                                  Detach
                                </DropdownMenu.Item>
                              </DropdownMenu.Content>
                            </DropdownMenu.Portal>
                          </DropdownMenu.Root>
                        </div>

                        {open && (
                          <div style={{ padding: "2px 15px 6px", borderTop: "1px solid var(--line2)" }}>
                            <div className="flex flex-col">
                              {shown.map((step) => (
                                <div key={step.id} className="hovrow group/step flex items-start gap-2.5 rounded-[8px]" style={{ padding: "8px", margin: "0 -8px" }}>
                                  <span className={cn("qcheck", step.done && "checked", step.optional && "optional")}
                                    style={{ marginTop: 3 }}
                                    role="checkbox" aria-checked={step.done}
                                    aria-label={`${step.text}${step.optional ? " (optional)" : ""}`}
                                    onClick={() => handleToggleChecklistStep(editingTask._id, checklist, step.id)} />
                                  <div className="flex-1 min-w-0">
                                    <span className="text-[13.5px]"
                                      style={{ color: step.done ? "var(--strike)" : "var(--ink2)", textDecoration: step.done ? "line-through" : undefined }}>
                                      {step.text}
                                    </span>
                                    {step.optional && (
                                      <span className="ml-2 align-middle text-[10px] font-semibold uppercase tracking-[0.08em] rounded-full whitespace-nowrap"
                                        style={{ padding: "1px 7px", border: "1px dashed var(--check-bd)", color: "var(--muted)" }}>
                                        Optional
                                      </span>
                                    )}
                                    {step.note?.trim() && (
                                      <div className="text-[12px] mt-0.5 whitespace-pre-wrap break-words" style={{ color: "var(--muted)" }}>
                                        <LinkifiedText text={step.note} linkStyle={{ color: "var(--accent)" }} />
                                      </div>
                                    )}
                                  </div>
                                  <button onClick={() => void handleToggleStepOptional(editingTask._id, checklist.id, step.id)}
                                    className="shrink-0 p-0.5 rounded opacity-0 group-hover/step:opacity-100 focus-visible:opacity-100 transition-opacity"
                                    style={{ color: "var(--muted2)" }}
                                    title={step.optional ? "Make required" : "Make optional (won't block the task)"}
                                    aria-label={step.optional ? `Make "${step.text}" required` : `Make "${step.text}" optional`}>
                                    {step.optional ? <CircleDot className="w-[13px] h-[13px]" /> : <CircleDashed className="w-[13px] h-[13px]" />}
                                  </button>
                                  <button onClick={() => void handleRemoveChecklistStep(editingTask._id, checklist.id, step.id)}
                                    className="shrink-0 p-0.5 rounded opacity-0 group-hover/step:opacity-100 focus-visible:opacity-100 transition-opacity"
                                    style={{ color: "var(--muted2)" }} title="Remove step" aria-label={`Remove "${step.text}"`}>
                                    <Trash2 className="w-[13px] h-[13px]" />
                                  </button>
                                </div>
                              ))}
                            </div>
                            <div className="flex items-center gap-2.5 mt-1.5 mb-1">
                              <input
                                type="text"
                                placeholder="Add step…"
                                value={newChecklistStep[checklist.id] ?? ""}
                                onChange={(e) => setNewChecklistStep(prev => ({ ...prev, [checklist.id]: e.target.value }))}
                                onKeyDown={(e) => {
                                  if (e.key === "Enter") {
                                    e.preventDefault();
                                    void handleAddChecklistStep(editingTask._id, checklist.id, newChecklistStep[checklist.id] ?? "");
                                  }
                                }}
                                className="flex-1 bg-transparent text-[13px] outline-none placeholder:text-[color:var(--muted3)]"
                                style={{ color: "var(--ink)" }}
                              />
                              <button onClick={() => void handleAddChecklistStep(editingTask._id, checklist.id, newChecklistStep[checklist.id] ?? "")}
                                disabled={!(newChecklistStep[checklist.id] ?? "").trim()}
                                className="shrink-0 text-[12.5px] font-semibold disabled:opacity-40"
                                style={{ color: "var(--accent)" }}>
                                + Add step
                              </button>
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })}

                  <button
                    onClick={() => { setAttachPickerOpen(true); setAttachSearch(""); void fetchMyndlistTemplates(); }}
                    className="hovrow w-full text-[13px] rounded-[11px]"
                    style={{ padding: "11px", textAlign: "center", border: "1px dashed var(--check-bd)", color: "var(--muted5)" }}>
                    + Attach a checklist
                  </button>
                </div>
              )}
            </div>

            {/* footer */}
            <div className="flex items-center justify-between gap-3 shrink-0" style={{ padding: taskDocked ? "12px 24px" : "13px 22px", borderTop: "1px solid var(--line2)", background: taskDocked ? undefined : "var(--form-bg)" }}>
              {editingTask ? (
                <div className={taskDocked ? "flex items-center gap-2" : "flex items-center gap-4"}>
                  <button onClick={() => void (async () => {
                      const subs = tasks.filter(t => t.parentTaskId === editingTask._id).length;
                      if (await confirm({
                        title: "Delete this task?",
                        message: subs > 0 ? `"${editingTask.title}" and its ${subs} subtask${subs === 1 ? "" : "s"} will be deleted.` : `"${editingTask.title}" will be deleted.`,
                        confirmLabel: "Delete",
                        destructive: true,
                      })) void handleDeleteTask(editingTask);
                    })()} className="text-[13px] font-medium px-1" style={{ color: "var(--tag-fg)" }}>
                    Delete
                  </button>
                  <button onClick={() => void handleCompleteFromEditor()}
                    disabled={!formData.title || (taskOperationLoading.updateTask ?? false)}
                    className={cn("inline-flex items-center gap-1.5 text-[13px] font-medium rounded-[10px] disabled:opacity-50", taskDocked && "whitespace-nowrap")}
                    style={{ padding: "8px 14px", border: "1px solid var(--field-bd)", color: "var(--ink2)" }}>
                    <CheckCircle2 className="w-[15px] h-[15px]" style={{ color: editingTask.status === "completed" ? "var(--muted3)" : "var(--accent)" }} />
                    {editingTask.status === "completed" ? "Reopen" : "Mark done"}
                  </button>
                </div>
              ) : <span />}
              <div className="flex items-center gap-2">
                <button onClick={closeModal} className="text-[13px] rounded-[10px]"
                  style={{ padding: "9px 18px", border: "1px solid var(--field-bd)", color: "var(--ink2)" }}>
                  Cancel
                </button>
                <button
                  onClick={() => void (editingTask ? handleUpdateTask() : handleAddTask())}
                  disabled={!formData.title || (taskOperationLoading.addTask ?? taskOperationLoading.updateTask)}
                  className="cta text-[13px] font-semibold rounded-[10px] disabled:opacity-50 disabled:cursor-not-allowed"
                  style={{ padding: "9px 22px", background: "var(--btn-primary)", color: "var(--btn-fg)" }}>
                  {(taskOperationLoading.addTask ?? taskOperationLoading.updateTask) ? "Saving…" : "Save"}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Attach a checklist — sits ABOVE the task modal, which stays mounted so
          dismissing returns to it rather than closing everything. Rendered as a
          sibling because the modal card is overflow-hidden and would clip it. */}
      {attachPickerOpen && editingTask && (
        <>
          <div onClick={() => setAttachPickerOpen(false)} className="fixed inset-0 z-[64]"
            style={{ background: "rgba(0,0,0,0.18)", animation: "fadeIn .15s ease" }} />
          <div className="fixed left-1/2 -translate-x-1/2 top-[14vh] z-[65] w-[520px] max-w-[92vw] rounded-[16px] overflow-hidden"
            style={{ background: "var(--drawer)", border: "1px solid var(--drawer-bd)", boxShadow: "0 30px 70px -30px rgba(70,55,30,0.5)" }}>
            <div className="flex items-center gap-3" style={{ padding: "15px 19px", borderBottom: "1px solid var(--line2)" }}>
              <Search className="w-[15px] h-[15px] shrink-0" style={{ color: "var(--muted)" }} />
              <input
                autoFocus
                value={attachSearch}
                onChange={(e) => setAttachSearch(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Escape") { e.preventDefault(); setAttachPickerOpen(false); } }}
                placeholder="Search your checklists…"
                className="flex-1 bg-transparent text-[15px] outline-none placeholder:text-[color:var(--muted3)]"
                style={{ color: "var(--ink)" }}
              />
              <button onClick={() => setAttachPickerOpen(false)} className="text-[11px] rounded-[6px] shrink-0"
                style={{ padding: "3px 8px", background: "var(--chip)", color: "var(--muted)" }}>esc</button>
            </div>

            <div style={{ padding: "10px 12px 12px" }} className="max-h-[46vh] overflow-y-auto">
              {!myndlistConfigured ? (
                <div className="px-3 py-5 text-[13px] text-center leading-[1.55]" style={{ color: "var(--muted)" }}>
                  Connect Myndlist in Settings → Integrations to reuse your checklists here.
                </div>
              ) : (
                (() => {
                  const q = attachSearch.trim().toLowerCase();
                  const matches = [...myndlistTemplates]
                    .filter(t => !q || t.name.toLowerCase().includes(q))
                    .sort((a, b) => b.usageCount - a.usageCount);
                  return (
                    <>
                      {myndlistLoading && matches.length === 0 && (
                        <div className="flex flex-col gap-1.5">{[0, 1].map(i => <div key={i} className="skel h-[40px] rounded-[10px]" />)}</div>
                      )}
                      {matches.length > 0 && (
                        <>
                          <div className="text-[10px] uppercase tracking-[0.12em]" style={{ padding: "6px 10px 8px", color: "var(--muted4)" }}>Your checklists</div>
                          {matches.map((template) => {
                            const at = q ? template.name.toLowerCase().indexOf(q) : -1;
                            return (
                              <button key={template.id} disabled={attachBusyId !== null}
                                onClick={() => void handleAttachChecklist(editingTask._id, template.id)}
                                className="hovrow w-full flex items-center gap-3 rounded-[10px] text-left disabled:opacity-50"
                                style={{ padding: "11px 12px" }}>
                                <span className="flex-1 min-w-0 truncate text-[14px]" style={{ color: "var(--ink)" }}>
                                  {at >= 0 ? (
                                    <>
                                      {template.name.slice(0, at)}
                                      <span style={{ background: "var(--chip)", borderRadius: 3, padding: "0 3px" }}>{template.name.slice(at, at + q.length)}</span>
                                      {template.name.slice(at + q.length)}
                                    </>
                                  ) : template.name}
                                </span>
                                <span className="text-[11.5px] shrink-0" style={{ color: "var(--muted)" }}>
                                  {templateStepSummary(template)} · used {template.usageCount}×
                                </span>
                              </button>
                            );
                          })}
                        </>
                      )}
                      {!myndlistLoading && matches.length === 0 && (
                        <div className="px-3 py-4 text-[13px] text-center" style={{ color: "var(--muted)" }}>
                          {myndlistTemplates.length === 0 ? "No checklists yet." : `Nothing matching “${attachSearch}”.`}
                        </div>
                      )}
                      {/* Works from an empty query too: the first thing every user
                          sees here is an empty library, and this is the way out. */}
                      <div className="h-px" style={{ background: "var(--line2)", margin: "9px 12px" }} />
                      <button
                        disabled={templateSaving || attachBusyId !== null}
                        onClick={async () => {
                          const name = attachSearch.trim() || "Untitled checklist";
                          const created = await handleCreateTemplate(name);
                          if (created) await handleAttachChecklist(editingTask._id, created.id);
                        }}
                        className="hovrow w-full flex items-center gap-2.5 rounded-[10px] text-left text-[13.5px] font-semibold disabled:opacity-50"
                        style={{ padding: "10px 12px", color: "var(--accent)" }}>
                        {attachSearch.trim() ? `+ Create “${attachSearch.trim()}” as a new checklist` : "+ Create a new checklist"}
                      </button>
                    </>
                  );
                })()
              )}
            </div>
          </div>
        </>
      )}

      {/* Settings Modal */}
      <Dialog.Root open={isSettingsOpen} onOpenChange={(open) => { setIsSettingsOpen(open); if (!open) setSocleReturn(null); }}>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-40" style={{ background: "var(--overlay)" }} />
          <Dialog.Content
            className="fixed top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 z-50 w-full max-w-[680px] max-h-[86vh] flex flex-col rounded-[18px] overflow-hidden"
            style={{ background: "var(--drawer)", border: "1px solid var(--drawer-bd)", boxShadow: "0 30px 70px -30px rgba(70,55,30,0.5)", color: "var(--ink)" }}
          >
            <div className="shrink-0 flex items-center justify-between" style={{ padding: "18px 24px", borderBottom: "1px solid var(--line2)" }}>
              <Dialog.Title style={{ fontFamily: "var(--font-serif)", color: "var(--ink)" }} className="text-[22px]">Settings</Dialog.Title>
              <div className="flex items-center gap-3">
              {settingsSection === "integrations" && integrationView && integrationView !== "socle" && (
                <a href={`/help/integrations#${INTEGRATION_HELP_ANCHOR[integrationView]}`} target="_blank" rel="noopener noreferrer"
                  className="text-[12.5px] hover:underline" style={{ color: "var(--accent)" }}>
                  Help
                </a>
              )}
              <Dialog.Close asChild>
                <button className="p-1 text-[20px]" style={{ color: "var(--muted)" }}>✕</button>
              </Dialog.Close>
              </div>
            </div>

            <Dialog.Description className="sr-only">Application settings</Dialog.Description>

            {/* nav + pane. Only the pane scrolls, so the footer never leaves. */}
            <div className="flex-1 min-h-0 flex flex-col sm:flex-row">
              <nav className="shrink-0 sm:w-[168px] flex sm:flex-col gap-1 overflow-x-auto p-2.5 border-b sm:border-b-0 sm:border-r border-[var(--line2)]">
                {SETTINGS_SECTIONS.filter((sec) => sec.id !== "notifications" || notifApi).map((sec) => {
                  const active = settingsSection === sec.id;
                  return (
                    <button key={sec.id} onClick={() => { setSettingsSection(sec.id); setIntegrationView(null); }}
                      className="shrink-0 text-left text-[13px] rounded-[9px] transition-colors whitespace-nowrap"
                      style={{ padding: "8px 12px", fontWeight: active ? 600 : 400, color: active ? "var(--ink)" : "var(--muted5)", background: active ? "var(--chip)" : "transparent" }}>
                      {sec.label}
                    </button>
                  );
                })}
              </nav>

              <div className="flex-1 min-h-0 overflow-y-auto" style={{ padding: "20px 24px" }}>
              {settingsSection === "integrations" && !integrationView && (() => {
                // Every connection in one list: what it does, and whether it's on.
                const rows: { id: IntegrationView | "extension"; cat: Exclude<IntegrationCategory, "all">; name: string; desc: string; status: string; on: boolean }[] = [
                  { id: "ai", cat: "ai", name: "AI connectors", desc: "Let Claude, ChatGPT and other AI apps work with your tasks.", status: mcpConfig.enabled ? "On" : "Off", on: mcpConfig.enabled },
                  { id: "assistant", cat: "ai", name: "Claude assistant", desc: "Prioritization suggestions inside EisenQ, on your Claude key.", status: anthropicKey.configured ? "Connected" : "Not set up", on: anthropicKey.configured },
                  { id: "gemini", cat: "ai", name: "Google Gemini", desc: "What-to-wear line and deadline suggestions for captures.", status: geminiKey.configured ? "Connected" : "Not set up", on: geminiKey.configured },
                  { id: "calendar", cat: "calendar", name: "Calendar feeds", desc: "Today's events from Google, Apple or Outlook calendars.", status: icalFeeds.length ? `${icalFeeds.length} feed${icalFeeds.length === 1 ? "" : "s"}` : "Not set up", on: icalFeeds.length > 0 },
                  // A beta, listed for the one account it's offered to.
                  ...(socleOffer.offered ? [{ id: "socle" as const, cat: "calendar" as const, name: "Availability (beta)", desc: "When you're free, from your Google calendars, through Socle.", status: socleOffer.connected ? "Connected" : "Not connected", on: socleOffer.connected }] : []),
                  { id: "cashfold", cat: "finance", name: "CashFold", desc: "Payments due today, above the Priority Matrix.", status: financeApiUrl ? "Connected" : "Not set up", on: !!financeApiUrl },
                  { id: "myndlist", cat: "tools", name: "Myndlist", desc: "Reusable checklists to attach to tasks.", status: myndlistApiUrl ? "Connected" : "Not set up", on: !!myndlistApiUrl },
                  { id: "extension", cat: "tools", name: "Chrome extension", desc: "Turn any page, selection or Gmail thread into a task.", status: "Set up ↗", on: false },
                ];
                const shown = integrationCategory === "all" ? rows : rows.filter((r) => r.cat === integrationCategory);
                return (
                  <div className="flex flex-col gap-2">
                    {/* Category tabs; scroll sideways on narrow screens rather than wrap. */}
                    <div className="flex gap-1.5 overflow-x-auto -mx-1 px-1 pb-1 mb-1" role="tablist" aria-label="Integration categories">
                      {INTEGRATION_CATEGORIES.map((c) => {
                        const active = integrationCategory === c.id;
                        const count = c.id === "all" ? rows.length : rows.filter((r) => r.cat === c.id).length;
                        return (
                          <button key={c.id} role="tab" aria-selected={active} onClick={() => setIntegrationCategory(c.id)}
                            className="shrink-0 whitespace-nowrap text-[12.5px] rounded-[9px]"
                            style={{ padding: "6px 12px", fontWeight: active ? 600 : 400, color: active ? "var(--btn-fg)" : "var(--ink3)", background: active ? "var(--pill-active)" : "var(--chip)" }}>
                            {c.label}{c.id !== "all" && <span className="ml-1 tabular-nums" style={{ opacity: 0.6 }}>{count}</span>}
                          </button>
                        );
                      })}
                    </div>
                    {shown.map((r) => {
                      const inner = (
                        <>
                          <div className="flex-1 min-w-0">
                            <div className="text-[14px]" style={{ color: "var(--ink)" }}>{r.name}</div>
                            <div className="text-[12px] mt-0.5" style={{ color: "var(--muted)" }}>{r.desc}</div>
                          </div>
                          <span className="shrink-0 inline-flex items-center gap-1.5 text-[12px]" style={{ color: r.on ? "var(--ink3)" : "var(--muted4)" }}>
                            {r.on && <span className="w-[6px] h-[6px] rounded-full" style={{ background: "var(--accent)" }} />}
                            {r.status}
                          </span>
                          {r.id !== "extension" && <ChevronRight className="w-[15px] h-[15px] shrink-0" style={{ color: "var(--muted3)" }} />}
                        </>
                      );
                      const cls = "hovrow w-full flex items-center gap-3 rounded-[11px] text-left";
                      const st = { padding: "12px 14px", background: "var(--field)", border: "1px solid var(--field-bd)" } as const;
                      return r.id === "extension" ? (
                        <a key={r.id} href="/connect-extension" target="_blank" rel="noopener noreferrer" className={cls} style={st}>{inner}</a>
                      ) : (
                        <button key={r.id} onClick={() => setIntegrationView(r.id as IntegrationView)} className={cls} style={st}>{inner}</button>
                      );
                    })}
                    <p className="text-[11.5px] mt-1" style={{ color: "var(--muted)" }}>Keys and addresses you enter are encrypted before they&apos;re stored.</p>
                  </div>
                );
              })()}

              {settingsSection === "integrations" && integrationView && (
                <div className="flex items-center gap-2 mb-4">
                  <button onClick={() => setIntegrationView(null)} className="inline-flex items-center gap-1 text-[12.5px]" style={{ color: "var(--accent)" }}>
                    <ChevronLeft className="w-[14px] h-[14px]" /> Integrations
                  </button>
                  <span className="text-[12.5px]" style={{ color: "var(--muted4)" }}>/</span>
                  <span className="text-[12.5px] font-semibold" style={{ color: "var(--ink2)" }}>{INTEGRATION_TITLES[integrationView]}</span>
                </div>
              )}

              {settingsSection === "notifications" && notifApi && (
                <NotificationsSettings api={notifApi} draft={draftNotifPrefs} onChange={setDraftNotifPrefs} />
              )}
              {settingsSection === "general" && (
              <div>
                <label className="block text-[13px] font-semibold mb-1.5" style={{ color: "var(--ink2)" }}>Completed tasks</label>
                <p className="text-[12px] mb-2.5" style={{ color: "var(--muted)" }}>
                  Completed tasks stay on the board, crossed off at the bottom of their quadrant, until you archive them.
                </p>

                <button onClick={() => setDraftAutoArchive(v => !v)}
                  className="w-full flex items-center justify-between gap-3 rounded-[10px] text-left"
                  style={{ padding: "10px 12px", background: "var(--field)", border: "1px solid var(--field-bd)" }}>
                  <span className="text-[13px]" style={{ color: "var(--ink2)" }}>Archive automatically when completed</span>
                  <span className="shrink-0 rounded-full transition-colors" style={{ width: 36, height: 20, padding: 2, background: draftAutoArchive ? "var(--pill-active)" : "var(--check-bd)" }}>
                    <span className="block rounded-full transition-transform" style={{ width: 16, height: 16, background: "var(--btn-fg)", transform: draftAutoArchive ? "translateX(16px)" : "translateX(0)" }} />
                  </span>
                </button>

                <div className="flex items-center justify-between gap-3 mt-2.5">
                  <span className="text-[12.5px]" style={{ color: "var(--muted5)" }}>
                    {archivedTasks.length === 0
                      ? "No archived tasks."
                      : `${archivedTasks.length} archived task${archivedTasks.length === 1 ? "" : "s"}.`}
                  </span>
                  {archivedTasks.length > 0 && (
                    <button
                      onClick={() => void (async () => { if (await confirm({ title: `Delete ${archivedTasks.length} archived task${archivedTasks.length === 1 ? "" : "s"}?`, message: "This can't be undone.", confirmLabel: "Delete all", destructive: true })) void handleDeleteArchivedTasks(); })()}
                      className="text-[12.5px] font-semibold" style={{ color: "var(--tag-fg)" }}>
                      Delete all
                    </button>
                  )}
                </div>

                {archivedTasks.length > 0 && (
                  <div className="mt-2 rounded-[10px] overflow-hidden" style={{ border: "1px solid var(--field-bd)" }}>
                    <div className="max-h-[168px] overflow-y-auto">
                      {archivedTasks.map((t) => (
                        <div key={t._id} className="flex items-center gap-2 px-3 py-2" style={{ borderBottom: "1px solid var(--line2)" }}>
                          <span className="w-[7px] h-[7px] rounded-full shrink-0" style={{ background: MATRIX_META[t.quadrant].color }} />
                          <span className="flex-1 text-[13px] truncate" style={{ color: "var(--ink3)", textDecoration: t.status === "completed" ? "line-through" : undefined }}>{t.title}</span>
                          <button onClick={() => void handleRestoreTask(t)} className="text-[12px] shrink-0" style={{ color: "var(--accent)" }}>Restore</button>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
              )}

              {(settingsSection === "general" || (settingsSection === "integrations" && (integrationView === "gemini" || integrationView === "assistant"))) && (
              <div>
              {/* Weather location */}
              {settingsSection === "general" && (
              <div className="pt-6 mt-6" style={{ borderTop: "1px solid var(--line2)" }}>
                <label className="block text-[13px] font-semibold mb-1.5" style={{ color: "var(--ink2)" }}>Weather location</label>
                <p className="text-[12px] mb-2" style={{ color: "var(--muted)" }}>Drives the weather and what-to-wear line in your greeting.</p>
                <input
                  type="text"
                  value={locationInput}
                  onChange={(e) => setLocationInput(e.target.value)}
                  placeholder="Montreal, Quebec"
                  className="w-full text-[13.5px] rounded-[10px] outline-none"
                  style={{ padding: "10px 14px", background: "var(--field)", border: "1px solid var(--field-bd)", color: "var(--ink)" }}
                />
              </div>

              )}

              {/* Gemini API Key */}
              {integrationView === "gemini" && settingsSection === "integrations" && (
              <div>
                <label className="block text-[13px] font-semibold mb-1.5" style={{ color: "var(--ink2)" }}>Google Gemini API key</label>
                <p className="text-[12px] mb-2" style={{ color: "var(--muted)" }}>
                  Used for AI what-to-wear suggestions. Get a free key at{" "}
                  <a href="https://aistudio.google.com/apikey" target="_blank" rel="noopener noreferrer" style={{ color: "var(--accent)" }} className="hover:underline">aistudio.google.com</a>
                </p>
                <input
                  type="password"
                  value={settingsKeyInput ?? ""}
                  onChange={(e) => setSettingsKeyInput(e.target.value)}
                  placeholder={(settingsKeyInput !== null && secretLabel(geminiKey)) || "AIza..."}
                  autoComplete="off"
                  className="w-full text-[13.5px] rounded-[10px] outline-none"
                  style={{ padding: "10px 14px", background: "var(--field)", border: "1px solid var(--field-bd)", color: "var(--ink)" }}
                />
                {settingsKeyInput !== null && (settingsKeyInput || geminiKey.configured) && (
                  <button
                    onClick={() => setSettingsKeyInput(geminiKey.configured ? null : "")}
                    className="text-[12px] font-medium mt-2"
                    style={{ color: "var(--tag-fg)" }}
                  >
                    Remove key
                  </button>
                )}
              </div>

              )}

              {/* Anthropic (Claude) API Key */}
              {integrationView === "assistant" && settingsSection === "integrations" && (
              <div>
                <label className="block text-[13px] font-semibold mb-1.5" style={{ color: "var(--ink2)" }}>Claude API key</label>
                <p className="text-[12px] mb-2" style={{ color: "var(--muted)" }}>
                  Used by the AI assistant to suggest how to prioritize your tasks (experimental). Create a key at{" "}
                  <a href="https://console.anthropic.com/settings/keys" target="_blank" rel="noopener noreferrer" style={{ color: "var(--accent)" }} className="hover:underline">console.anthropic.com</a>
                </p>
                <input
                  type="password"
                  value={draftAnthropicKey ?? ""}
                  onChange={(e) => setDraftAnthropicKey(e.target.value)}
                  placeholder={(draftAnthropicKey !== null && secretLabel(anthropicKey)) || "sk-ant-..."}
                  autoComplete="off"
                  className="w-full text-[13.5px] rounded-[10px] outline-none"
                  style={{ padding: "10px 14px", background: "var(--field)", border: "1px solid var(--field-bd)", color: "var(--ink)" }}
                />
                {draftAnthropicKey !== null && (draftAnthropicKey || anthropicKey.configured) && (
                  <button
                    onClick={() => setDraftAnthropicKey(anthropicKey.configured ? null : "")}
                    className="text-[12px] font-medium mt-2"
                    style={{ color: "var(--tag-fg)" }}
                  >
                    Remove key
                  </button>
                )}
              </div>
              )}

              </div>
              )}

              {settingsSection === "integrations" && integrationView === "calendar" && (
              <div>
                <label className="block text-[13px] font-semibold mb-1.5" style={{ color: "var(--ink2)" }}>Calendar feeds (iCal)</label>
                <p className="text-[12px] mb-3" style={{ color: "var(--muted)" }}>
                  Add .ics feed URLs from Google, Apple, or Outlook. Today&apos;s events appear next to your routine. For Google, use the <strong>Secret address in iCal format</strong> — not the public URL.
                </p>
                {draftIcalFeeds.length > 0 && (
                  <div className="flex flex-col gap-1.5 mb-3">
                    {draftIcalFeeds.map((feed, i) => (
                      <div key={i} className="flex items-center gap-2 text-[12px] rounded-[10px]" style={{ padding: "9px 12px", background: "var(--tint)" }}>
                        <Calendar className="w-3.5 h-3.5 shrink-0" style={{ color: "var(--muted)" }} />
                        <span className="flex-1 truncate font-mono" style={{ color: "var(--ink3)" }}>{"keep" in feed ? secretLabel(feed.status) : feed.add}</span>
                        <button
                          onClick={() => setDraftIcalFeeds(draftIcalFeeds.filter((_, j) => j !== i))}
                          className="shrink-0 p-1 rounded" style={{ color: "var(--tag-fg)" }}
                          aria-label="Remove calendar feed"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
                <div className="flex flex-col gap-1.5">
                  <div className="flex gap-2">
                    <input
                      type="text"
                      value={settingsIcalInput}
                      onChange={(e) => { setSettingsIcalInput(e.target.value); setSettingsIcalError(""); }}
                      onKeyDown={(e) => { if (e.key === "Enter") addDraftIcalUrl(); }}
                      placeholder="https://calendar.google.com/...ical/..."
                      className="flex-1 text-[13.5px] rounded-[10px] outline-none"
                      style={{ padding: "10px 14px", background: "var(--field)", border: `1px solid ${settingsIcalError ? "var(--tag-fg)" : "var(--field-bd)"}`, color: "var(--ink)" }}
                    />
                    <button
                      onClick={addDraftIcalUrl}
                      disabled={!settingsIcalInput.trim()}
                      className="cta text-[13px] font-semibold rounded-[10px] disabled:opacity-40" style={{ padding: "9px 20px", color: "var(--btn-fg)", background: "var(--btn-primary)" }}
                    >
                      Add
                    </button>
                  </div>
                  {settingsIcalError && <p className="text-[12px]" style={{ color: "var(--tag-fg)" }}>{settingsIcalError}</p>}
                </div>
              </div>
              )}

              {settingsSection === "integrations" && (integrationView === "cashfold" || integrationView === "myndlist") && (
              <div>
                {integrationView === "cashfold" && (<>
                <label className="block text-[13px] font-semibold mb-1.5" style={{ color: "var(--ink2)" }}>CashFold API integration</label>
                <p className="text-[12px] mb-3" style={{ color: "var(--muted)" }}>
                  Connect your CashFold account to show what&apos;s due today and where the day ends, above the Priority Matrix. Your endpoint and key are encrypted and used only for your own dashboard.
                </p>

                <label className="block text-[12px] mb-1.5" style={{ color: "var(--ink3)" }}>API endpoint</label>
                <input
                  type="text"
                  value={draftFinanceUrl}
                  onChange={(e) => { setDraftFinanceUrl(e.target.value); setFinanceTestResult(null); }}
                  placeholder="https://api.cashfold.com/v1/day/{date}"
                  className="w-full text-[13px] rounded-[10px] outline-none mb-1.5 font-mono"
                  style={{ padding: "10px 14px", background: "var(--field)", border: "1px solid var(--field-bd)", color: "var(--ink)" }}
                />
                <p className="text-[11.5px] mb-4" style={{ color: "var(--muted)" }}>
                  Use <strong>{"{date}"}</strong> where the day should go. Without it, <code>?date=YYYY-MM-DD</code> is appended.
                </p>

                <label className="block text-[12px] mb-1.5" style={{ color: "var(--ink3)" }}>CashFold user ID</label>
                <input
                  type="text"
                  value={draftFinanceUserId}
                  onChange={(e) => { setDraftFinanceUserId(e.target.value); setFinanceTestResult(null); }}
                  placeholder="df29c04e-9afb-4267-bc55-69822cb80229"
                  className="w-full text-[13px] rounded-[10px] outline-none mb-1.5 font-mono"
                  style={{ padding: "10px 14px", background: "var(--field)", border: "1px solid var(--field-bd)", color: "var(--ink)" }}
                />
                <p className="text-[11.5px] mb-4" style={{ color: "var(--muted)" }}>
                  Sent as <code>?userId=</code>. Overrides any userId already in the endpoint above.
                </p>

                <label className="block text-[12px] mb-1.5" style={{ color: "var(--ink3)" }}>API key</label>
                <input
                  type="password"
                  value={draftFinanceKey ?? ""}
                  onChange={(e) => { setDraftFinanceKey(e.target.value); setFinanceTestResult(null); }}
                  placeholder={(draftFinanceKey !== null && secretLabel(financeKey)) || "Sent as the X-API-Key header"}
                  autoComplete="off"
                  className="w-full text-[13px] rounded-[10px] outline-none"
                  style={{ padding: "10px 14px", background: "var(--field)", border: "1px solid var(--field-bd)", color: "var(--ink)" }}
                />

                <div className="flex items-center justify-between gap-3 mt-3">
                  <span className="text-[12px]" style={{ color: financeApiUrl ? "var(--accent)" : "var(--muted)" }}>
                    {financeApiUrl ? "Connected" : "Not connected"}
                  </span>
                  <div className="flex items-center gap-3">
                    <button
                      onClick={() => void handleTestFinanceConnection()}
                      disabled={financeTesting || !draftFinanceUrl.trim()}
                      className="text-[12.5px] font-medium rounded-[9px] disabled:opacity-40"
                      style={{ padding: "7px 14px", background: "var(--chip)", color: "var(--ink2)" }}
                    >
                      {financeTesting ? "Testing…" : "Test connection"}
                    </button>
                    {(draftFinanceUrl || draftFinanceUserId || (draftFinanceKey !== null && (draftFinanceKey || financeKey.configured))) && (
                      <button onClick={() => { setDraftFinanceUrl(""); setDraftFinanceKey(financeKey.configured ? null : ""); setDraftFinanceUserId(""); setFinanceTestResult(null); }}
                        className="text-[12.5px] font-semibold" style={{ color: "var(--tag-fg)" }}>
                        Disconnect
                      </button>
                    )}
                  </div>
                </div>

                {financeTestResult && (
                  <p
                    className="text-[12px] rounded-[10px] mt-3"
                    style={{
                      padding: "10px 12px",
                      background: "var(--form-bg)",
                      border: `1px solid ${financeTestResult.ok ? "var(--field-bd)" : "var(--tag-fg)"}`,
                      color: financeTestResult.ok ? "var(--accent)" : "var(--tag-fg)",
                    }}
                  >
                    {financeTestResult.message}
                  </p>
                )}

                <p className="text-[11.5px] mt-3" style={{ color: "var(--muted)" }}>
                  Test connection uses what&apos;s in the fields above, so you can check a key before saving it.
                </p>

                </>)}
                {integrationView === "myndlist" && (
                <div>
                  <label className="block text-[13px] font-semibold mb-1.5" style={{ color: "var(--ink2)" }}>Myndlist checklists</label>
                  <p className="text-[12px] mb-3" style={{ color: "var(--muted)" }}>
                    Connect Myndlist to reuse its checklists here. Attaching one to a task copies its steps in fresh, so ticking them never changes the original.
                  </p>

                  <label className="block text-[12px] mb-1.5" style={{ color: "var(--ink3)" }}>Myndlist URL</label>
                  <input
                    type="text"
                    value={draftMyndlistUrl}
                    onChange={(e) => { setDraftMyndlistUrl(e.target.value); setMyndlistTestResult(null); }}
                    placeholder="https://your-myndlist.vercel.app"
                    className="w-full text-[13px] rounded-[10px] outline-none mb-1.5 font-mono"
                    style={{ padding: "10px 14px", background: "var(--field)", border: "1px solid var(--field-bd)", color: "var(--ink)" }}
                  />
                  <p className="text-[11.5px] mb-4" style={{ color: "var(--muted)" }}>
                    The site address. <code>/api/v1</code> is added for you. A Myndlist on localhost can&apos;t be reached from here.
                  </p>

                  <label className="block text-[12px] mb-1.5" style={{ color: "var(--ink3)" }}>API key</label>
                  <input
                    type="password"
                    value={draftMyndlistKey ?? ""}
                    onChange={(e) => { setDraftMyndlistKey(e.target.value); setMyndlistTestResult(null); }}
                    placeholder={(draftMyndlistKey !== null && secretLabel(myndlistKey)) || "mynd_…"}
                    autoComplete="off"
                    className="w-full text-[13px] rounded-[10px] outline-none"
                    style={{ padding: "10px 14px", background: "var(--field)", border: "1px solid var(--field-bd)", color: "var(--ink)" }}
                  />
                  <p className="text-[11.5px] mt-1.5" style={{ color: "var(--muted)" }}>
                    Create one in Myndlist under <strong>API keys</strong>. It is shown only once.
                  </p>

                  <div className="flex items-center justify-between gap-3 mt-3">
                    <span className="text-[12px]" style={{ color: myndlistApiUrl ? "var(--accent)" : "var(--muted)" }}>
                      {myndlistApiUrl ? "Connected" : "Not connected"}
                    </span>
                    <div className="flex items-center gap-3">
                      <button
                        onClick={() => void handleTestMyndlistConnection()}
                        disabled={myndlistTesting || !draftMyndlistUrl.trim()}
                        className="text-[12.5px] font-medium rounded-[9px] disabled:opacity-40"
                        style={{ padding: "7px 14px", background: "var(--chip)", color: "var(--ink2)" }}
                      >
                        {myndlistTesting ? "Testing…" : "Test connection"}
                      </button>
                      {(draftMyndlistUrl || (draftMyndlistKey !== null && (draftMyndlistKey || myndlistKey.configured))) && (
                        <button onClick={() => { setDraftMyndlistUrl(""); setDraftMyndlistKey(myndlistKey.configured ? null : ""); setMyndlistTestResult(null); }}
                          className="text-[12.5px] font-semibold" style={{ color: "var(--tag-fg)" }}>
                          Disconnect
                        </button>
                      )}
                    </div>
                  </div>

                  {myndlistTestResult && (
                    <p
                      className="text-[12px] rounded-[10px] mt-3"
                      style={{
                        padding: "10px 12px",
                        background: "var(--form-bg)",
                        border: `1px solid ${myndlistTestResult.ok ? "var(--field-bd)" : "var(--tag-fg)"}`,
                        color: myndlistTestResult.ok ? "var(--accent)" : "var(--tag-fg)",
                      }}
                    >
                      {myndlistTestResult.message}
                    </p>
                  )}
                </div>
                )}
              </div>
              )}

              {settingsSection === "integrations" && integrationView === "ai" && (
                <AiConnectorsPanel draft={draftMcp} onChange={setDraftMcp} savedEnabled={mcpConfig.enabled} />
              )}
              {settingsSection === "integrations" && integrationView === "socle" && socleOffer.offered && (
                <SocleAvailabilityPanel returned={socleReturn} onConnectionChange={setSocleConnected} onNamesChange={socleBusy.forget} />
              )}
              </div>
            </div>

            {/* Footer sits outside the scroll area, so Save is always reachable */}
            <div className="shrink-0 flex items-center justify-between gap-3" style={{ padding: "14px 24px", borderTop: "1px solid var(--line2)", background: "var(--form-bg)" }}>
              <span className="text-[12px]" style={{ color: settingsDirty ? "var(--accent)" : "transparent" }}>
                Unsaved changes
              </span>
              <div className="flex items-center gap-2.5">
              <Dialog.Close asChild>
                <button className="text-[13px] font-medium rounded-[10px]" style={{ padding: "9px 18px", color: "var(--ink2)", background: "var(--chip)" }}>
                  Cancel
                </button>
              </Dialog.Close>
              <button
                onClick={handleSaveSettings}
                disabled={!settingsDirty}
                className="cta text-[13px] font-semibold rounded-[10px] disabled:opacity-40"
                style={{ padding: "9px 22px", color: "var(--btn-fg)", background: "var(--btn-primary)" }}
              >
                Save changes
              </button>
              </div>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

      {/* Eisenhower Matrix Info Modal */}
      {isInfoModalOpen && (
        <>
          <div onClick={() => setIsInfoModalOpen(false)} className="fixed inset-0 z-50" style={{ background: "var(--overlay)", animation: "fadeIn .2s ease" }} />
          <div className="fixed inset-0 z-[51] flex items-center justify-center p-4">
            <div className="w-full max-w-[600px] max-h-[90vh] overflow-y-auto rounded-[18px]"
              style={{ background: "var(--drawer)", border: "1px solid var(--drawer-bd)", boxShadow: "0 30px 70px -30px rgba(70,55,30,0.5)", padding: "26px 28px", animation: "fadeIn .2s ease" }}>
              <div className="flex items-center justify-between mb-4">
                <div style={{ fontFamily: "var(--font-serif)", color: "var(--ink)" }} className="text-[24px]">The Eisenhower Matrix</div>
                <button onClick={() => setIsInfoModalOpen(false)} className="p-1 text-[20px]" style={{ color: "var(--muted)" }}>✕</button>
              </div>
              <p className="text-[14px] mb-5" style={{ color: "var(--ink4)" }}>
                Prioritize by urgency and importance — decide what to do first, what to schedule, what to hand off, and what to let go.
              </p>
              <div className="flex flex-col gap-3">
                {[
                  { c: "var(--q-do-first)", t: "Urgent & Important — Do First", d: "Crises, deadlines, and problems that need action now. Handle these right away — they can't wait." },
                  { c: "var(--q-schedule)", t: "Important & Not Urgent — Schedule", d: "Crucial for long-term success but no pressing deadline. Give these dedicated time — often neglected, most valuable." },
                  { c: "var(--q-delegate)", t: "Urgent & Not Important — Delegate", d: "Demand attention but don't move your goals. Delegate when possible, or minimize the time you spend." },
                  { c: "var(--q-eliminate)", t: "Not Urgent & Not Important — Eliminate", d: "Time-wasters and busywork. Drop these or dramatically reduce them." },
                ].map((q) => (
                  <div key={q.t} className="rounded-[12px]" style={{ background: "var(--tint)", borderLeft: `3px solid ${q.c}`, padding: "14px 16px" }}>
                    <div className="flex items-center gap-2 mb-1.5">
                      <span className="w-[9px] h-[9px] rounded-full" style={{ background: q.c }} />
                      <span className="text-[14px] font-semibold" style={{ color: "var(--ink)" }}>{q.t}</span>
                    </div>
                    <p className="text-[13px]" style={{ color: "var(--ink4)" }}>{q.d}</p>
                  </div>
                ))}
              </div>
              <div className="rounded-[12px] mt-4" style={{ background: "var(--chip)", padding: "14px 16px" }}>
                <p className="text-[13px]" style={{ color: "var(--ink4)" }}>
                  <strong style={{ color: "var(--ink2)" }}>Pro tip:</strong> Spend most of your energy in <em>Schedule</em>. Those tasks drive long-term success and prevent crises before they start.
                </p>
              </div>
              <div className="mt-5 flex justify-end">
                <button onClick={() => setIsInfoModalOpen(false)} className="cta text-[13px] font-semibold rounded-[10px]" style={{ padding: "9px 22px", color: "var(--btn-fg)", background: "var(--btn-primary)" }}>Got it</button>
              </div>
            </div>
          </div>
        </>
      )}

      {/* Footer */}
      <footer className={cn(
        // Modular layout: room for the dock on a phone, no gap under the panels on a large screen.
        modular ? "border-t pt-6 pb-24 md:pb-6 mt-8 lg:mt-0 lg:shrink-0" : "border-t py-6 mt-8",
        isDarkMode ? "border-gray-800 bg-gray-900/50" : "border-gray-200 bg-white/50"
      )}>
        <div className="px-4 md:px-6">
          <div className="flex flex-col md:flex-row items-center justify-between gap-4">
            <p className={cn("text-sm", isDarkMode ? "text-gray-400" : "text-gray-500")}>
              {new Date().getFullYear()} All rights reserved.
            </p>
            <div className="flex items-center gap-2">
              <span className={cn("text-sm", isDarkMode ? "text-gray-400" : "text-gray-500")}>
                Created by
              </span>
              <a
                href="https://www.lumeve.ca/"
                target="_blank"
                rel="noopener noreferrer"
                className={cn(
                  "text-sm font-medium transition-colors",
                  darkMode
                    ? "text-[var(--accent)] hover:text-blue-300"
                    : "text-[var(--accent)] hover:brightness-95"
                )}
              >
                Lumeve
              </a>
            </div>
          </div>
        </div>
      </footer>

      {/* Toast Notifications */}
      <Toaster
        position="bottom-right"
        toastOptions={{
          duration: 4000,
          style: {
            background: isDarkMode ? '#1f2937' : '#fff',
            color: isDarkMode ? '#fff' : '#111827',
            border: isDarkMode ? '1px solid #374151' : '1px solid #e5e7eb',
          },
          success: {
            iconTheme: {
              primary: '#10b981',
              secondary: isDarkMode ? '#1f2937' : '#fff',
            },
          },
          error: {
            iconTheme: {
              primary: '#ef4444',
              secondary: isDarkMode ? '#1f2937' : '#fff',
            },
          },
        }}
      />
    </div>
  );
}