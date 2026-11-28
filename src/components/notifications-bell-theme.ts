import { createElement as h } from "react";
import { AlertCircle, CalendarClock, RotateCcw, Sparkles, Wrench } from "lucide-react";
import type { BellAppearance, BellLabels } from "~/vendor/socle-bell";

// EisenQ's look and words for Socle's bell (edwinder237/socle#99). The bell
// itself (src/vendor/socle-bell) names no app and has plain defaults; EisenQ
// passes these where it renders SocleBell (src/app/dashboard/page.tsx).
// notifications-bell-theme.test.ts pins the markup they give, so a new copy
// of the bell can't change EisenQ's bell unnoticed.
//
// The colours are EisenQ's own CSS variables (src/styles/globals.css), so
// they follow light and dark mode.

export const BELL_APPEARANCE: BellAppearance = {
  colors: {
    ink: "var(--ink)",
    ink2: "var(--ink2)",
    ink3: "var(--ink3)",
    muted: "var(--muted)",
    muted3: "var(--muted3)",
    accent: "var(--accent)",
    accentText: "var(--btn-fg)",
    background: "var(--bg)",
    drawer: "var(--drawer)",
    drawerBorder: "var(--drawer-bd)",
    line: "var(--line2)",
    chip: "var(--chip)",
    hover: "var(--hover)",
    overlay: "var(--overlay)",
    // The quadrants' colours, for the tones below.
    doFirst: "var(--q-do-first)",
    schedule: "var(--q-schedule)",
    delegate: "var(--q-delegate)",
    eliminate: "var(--q-eliminate)",
  },
  // AppNotification's tones (src/lib/notifications/types.ts), each in its
  // quadrant's colour. "accent" and "muted" are the bell's own.
  tones: { "do-first": "doFirst", schedule: "schedule", delegate: "delegate", eliminate: "eliminate" },
  // An icon for each NotificationKind. Notices keep the bell's own icon.
  icons: {
    task_overdue: h(AlertCircle, { size: 15 }),
    task_due_today: h(CalendarClock, { size: 15 }),
    maintenance_upcoming: h(Wrench, { size: 15 }),
    maintenance_overdue: h(Wrench, { size: 15 }),
    routine_missed: h(RotateCcw, { size: 15 }),
    ai_activity: h(Sparkles, { size: 15 }),
  },
  // The phone's swipe buttons: Snooze, Not now, Dismiss.
  swipeColors: { snooze: "#6b5a3a", notNow: "#4a4336", dismiss: "#7a2e2e", text: "#fff" },
  titleFontFamily: "var(--font-serif)",
  // The header's icon buttons (src/styles/globals.css).
  buttonClassName: "navbtn",
};

// The bell's words that are EisenQ's; the rest are the bell's own.
export const BELL_LABELS: Partial<BellLabels> = {
  markDone: "Mark task done",
  caughtUpHint: "Due dates, upcoming maintenance and AI activity show up here.",
};

// Only a task can be marked done from the bell.
export const BELL_MARK_DONE_TYPES: readonly string[] = ["task"];
