// Socle bell. Source: edwinder237/socle, packages/bell. Apps copy it with its
// scripts/vendor.ts and never edit their copy: changes go through Socle.
//
// What an app sees of the bell (amended design record,
// docs/decisions/2026-11-27-eisenq-notifications-amended-design.md, point 1).
// No provider name appears here: the notices' provider sits behind one
// adapter file (novu-adapter.ts), loaded only when a session arrives.
//
// The bell names no app. Its defaults are plain, and each app passes its own
// look (`appearance`) and words (`labels`) (#99).

import type { ReactNode } from "react";

// Which part of the panel an item sits in: "needs" comes back until handled,
// "fyi" is gone once dismissed.
export type BellGroup = "needs" | "fyi";

// What tapping an item opens: one of the app's own things, by the app's own
// type name (such as "order") and its ID, or nothing. The bell only checks
// for "none" and hands the rest back to the app's onOpen.
export type BellTarget = { type: "none" } | { type: string; id: string };

export type SnoozeOption = "later_today" | "tomorrow" | "next_week";

// One row. The app's reminders come in this shape; notices are turned into it.
export interface BellItem {
  // Stable for the same fact. Notices' IDs start with "notice:".
  id: string;
  // The app's own kinds, or "notice". Picks the row's icon (BellAppearance.icons).
  kind: string;
  group: BellGroup;
  // Plain text. The bold part is `subject`; `text` is the sentence around it,
  // with "{subject}" where it goes.
  subject: string;
  text: string;
  // The second line.
  meta: string;
  target: BellTarget;
  // ISO timestamps.
  createdAt: string;
  readAt: string | null;
  snoozedUntil: string | null;
  // Picks the icon's colour (BellAppearance.tones): "accent", "muted", or one
  // of the app's own. None, or one the app didn't define: "muted".
  tone?: string;
}

export type BellAction =
  | { action: "read" }
  // FYI: removed for good. Needs you: hidden until tomorrow 9 AM ("Not now").
  | { action: "dismiss" }
  | { action: "snooze"; option: SnoozeOption }
  // "Stop reminding me": hidden for good, for this occurrence.
  | { action: "mute" }
  // Undo of dismiss, snooze or mute.
  | { action: "restore" };

// The app's own live items, from its own server.
// Optional: an app without reminders shows notices only.
export interface BellReminders {
  list(): Promise<{ items: BellItem[]; unreadCount: number }>;
  act(id: string, action: BellAction): Promise<void>;
  markAllRead(): Promise<void>;
  clearFyi(): Promise<void>;
}

// The words the bell shows. Plain English by default (DEFAULT_LABELS); an app
// passes any of its own through `labels`.
export interface BellLabels {
  title: string;
  bellButton: string;
  bellButtonUnread: (count: number) => string;
  markAllRead: string;
  needsYou: (count: number) => string;
  fyi: string;
  clearAll: string;
  loading: string;
  unavailable: string;
  caughtUp: string;
  // Under "caughtUp", in an empty panel: what will show up here.
  caughtUpHint: string;
  open: string;
  more: string;
  notNow: string;
  dismiss: string;
  snooze: string;
  snoozeOptions: Record<SnoozeOption, string>;
  // In a row's menu, when the app handles onMarkDone.
  markDone: string;
  stopReminding: string;
  settings: string;
  undo: string;
  dismissed: string;
  hiddenUntilTomorrow: string;
  snoozedUntil: (when: string) => string;
  wontRemind: string;
  updateFailed: string;
  undoFailed: string;
  markReadFailed: string;
  clearFailed: string;
}

// The bell's own colours, by what they paint. Each is a CSS value, such as
// "#1f2328" or "var(--my-text)". Defaults: theme.ts, DEFAULT_COLORS.
export type BellColor =
  // The panel's text, and an unread row's.
  | "ink"
  // The empty panel's message, and the row menu's items.
  | "ink2"
  // A read row's text, the small buttons and their icons.
  | "ink3"
  // Second lines, group titles, the footer, the loading and error messages.
  | "muted"
  // Quiet icons, the phone's handle, and the "muted" tone.
  | "muted3"
  // Unread dots, the badge, "Open", the open button's border, Undo, and the "accent" tone.
  | "accent"
  // The badge's number.
  | "accentText"
  // The page behind the bell's button: the badge's ring.
  | "background"
  // The panel and the row menu.
  | "drawer"
  // Their border.
  | "drawerBorder"
  // The lines between rows and above the footer.
  | "line"
  // The circles behind icons, and the small buttons.
  | "chip"
  // A row, or a menu item, under the pointer.
  | "hover"
  // Behind the panel on a phone.
  | "overlay";

// The colours: the bell's own, and any of the app's, for its tones. An app's
// own colour is named with letters, digits and "-", such as "urgent".
export type BellColors = { readonly [name in BellColor]?: string } & { readonly [name: string]: string | undefined };

// The phone's swipe buttons, each on a solid colour.
export interface BellSwipeColors {
  // "Snooze", on a Needs-you row.
  snooze?: string;
  // "Not now", on a Needs-you row.
  notNow?: string;
  // "Dismiss", on an FYI row.
  dismiss?: string;
  // Their text and icons.
  text?: string;
}

// How the bell looks. Everything is optional: the defaults are plain and name
// no app (theme.ts).
export interface BellAppearance {
  colors?: BellColors;
  // Which colour each tone gives a row's icon: the tone, then the name of a
  // colour in `colors`, the bell's or the app's own. Merged over the defaults,
  // { accent: "accent", muted: "muted3" }.
  tones?: { readonly [tone: string]: string };
  // Each kind's icon, such as { overdue: <AlertCircle size={15} /> }. Any
  // other kind, notices included, gets a bell.
  icons?: { readonly [kind: string]: ReactNode };
  swipeColors?: BellSwipeColors;
  // The panel's corner radius on a large screen, such as "16px".
  radius?: string;
  fontFamily?: string;
  // The panel's title font. Default: the page's own.
  titleFontFamily?: string;
  // Added to the bell button's classes, such as the app's own header-button class.
  buttonClassName?: string;
}

export interface SocleBellProps {
  // The app's own signed-in route that returns Socle's bell session, as
  // { session: string | null }. Same origin: the browser never calls Socle.
  // Unset or null: no notices (the app's mock mode, or the bell is off).
  sessionUrl?: string | null;
  reminders?: BellReminders;
  // Anything that changes when the app's items change; refreshes the list.
  refreshKey?: unknown;
  // Never called for a target of type "none".
  onOpen(target: BellTarget): void;
  // "Mark done", in a reminder's menu. Unset: no "Mark done".
  onMarkDone?(target: BellTarget): void;
  // Which target types offer "Mark done", such as ["order"]. Unset: every
  // item that has a target.
  markDoneTypes?: readonly string[];
  // "Settings ›", in the panel's footer.
  onOpenSettings?(): void;
  // The panel's footer text, such as "Daily email at 7:00".
  footer?: ReactNode;
  // Told when the panel opens or closes, so the app can refresh its footer.
  onOpenChange?(open: boolean): void;
  appearance?: BellAppearance;
  labels?: Partial<BellLabels>;
  // How often the reminders refresh, in ms. Default 60 000.
  pollMs?: number;
}

// The bell drawn from given rows, with nothing fetched and nothing to click
// (BellPreview): for an app's own tests of its look, and for previews.
export interface BellPreviewProps {
  appearance?: BellAppearance;
  labels?: Partial<BellLabels>;
  // The rows as the bell would show them, reminders then notices. null: loading.
  items: readonly BellItem[] | null;
  // Default true.
  open?: boolean;
  // A small screen's bottom sheet and swipe rows. Default false.
  phone?: boolean;
  // The reminders couldn't be loaded.
  unavailable?: boolean;
  footer?: ReactNode;
  // Whether the footer shows "Settings ›". Default false.
  settings?: boolean;
}
