import { readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { BellPreview, DEFAULT_LABELS, SocleBell, type BellItem, type BellReminders } from "~/vendor/socle-bell";
import { noticeItem } from "~/vendor/socle-bell/notices";
import { offersMarkDone } from "~/vendor/socle-bell/SocleBell";
import { BELL_APPEARANCE, BELL_LABELS, BELL_MARK_DONE_TYPES } from "./notifications-bell-theme";

// EisenQ's bell looks and behaves exactly as before Socle's bell went neutral
// (edwinder237/socle#99).
//
// notifications-bell-theme.pinned/ holds the bell's markup in seven states,
// recorded by Socle from its main branch before #99 changed anything, when
// EisenQ's look was the bell's default (edwinder237/socle at b4ea189,
// packages/bell/test/pinned/, the same files byte for byte). Here the copy in
// src/vendor/socle-bell draws the same rows with EisenQ's own look and words,
// and must give the same markup, character for character. A new copy that
// changes EisenQ's bell fails here.
//
// A change to EisenQ's look that's meant: run `pnpm vitest run -u` on this
// file, and say why in the pull request.

const PINNED = fileURLToPath(new URL("./notifications-bell-theme.pinned/", import.meta.url));
const at = "2026-11-27T09:00:00.000Z";
const read = "2026-11-27T10:00:00.000Z";

// Every kind, tone and target EisenQ's bell shows, read and unread, in both
// groups, a kind with no icon, and a notice (as Socle recorded them).
const ITEMS: BellItem[] = [
  { id: "task_overdue:t1", kind: "task_overdue", group: "needs", subject: "Pay rent", text: "{subject} is 2 days overdue", meta: "Do First · was due Mon", target: { type: "task", id: "t1" }, createdAt: at, readAt: null, snoozedUntil: null, tone: "do-first" },
  { id: "task_due_today:t2", kind: "task_due_today", group: "needs", subject: "File taxes", text: "{subject} is due today", meta: "Schedule · today 5:00 PM", target: { type: "task", id: "t2" }, createdAt: at, readAt: read, snoozedUntil: null, tone: "schedule" },
  { id: "maintenance_upcoming:m1", kind: "maintenance_upcoming", group: "needs", subject: "Furnace filter", text: "{subject} is coming up Thu", meta: "Maintenance · every 3 months", target: { type: "maintenance", id: "m1" }, createdAt: at, readAt: null, snoozedUntil: null, tone: "delegate" },
  { id: "maintenance_overdue:m2", kind: "maintenance_overdue", group: "needs", subject: "Gutters", text: "{subject} is 1 week late", meta: "Maintenance", target: { type: "maintenance", id: "m2" }, createdAt: at, readAt: null, snoozedUntil: null, tone: "eliminate" },
  { id: "routine_missed:r1", kind: "routine_missed", group: "fyi", subject: "Morning run", text: "You missed {subject} yesterday", meta: "Routine · daily", target: { type: "routine", id: "r1" }, createdAt: at, readAt: null, snoozedUntil: null, tone: "muted" },
  { id: "ai_activity:c1:2026-11-27", kind: "ai_activity", group: "fyi", subject: "Claude", text: "{subject} added 3 tasks", meta: "AI activity · 9:12 AM", target: { type: "none" }, createdAt: at, readAt: read, snoozedUntil: null, tone: "accent" },
  { id: "something_new:x1", kind: "something_new", group: "fyi", subject: "Something", text: "{subject} happened", meta: "Just now", target: { type: "none" }, createdAt: at, readAt: null, snoozedUntil: null },
  noticeItem(
    { id: "n_1", subject: "Your day / Votre journée", body: "Overdue or due today: 3 · Coming up: 1 · Missed routines: 0", createdAt: "2026-11-28T12:00:00.000Z", readAt: null },
    () => "7:00 AM",
  ),
];
const FOOTER = "Daily email at 7:00 AM";

const reminders: BellReminders = {
  list: async () => ({ items: ITEMS, unreadCount: 0 }),
  act: async () => undefined,
  markAllRead: async () => undefined,
  clearFyi: async () => undefined,
};

function preview(state: { open: boolean; phone: boolean; items: BellItem[] | null; unavailable?: boolean; settings?: boolean }): string {
  return renderToStaticMarkup(
    h(BellPreview, {
      appearance: BELL_APPEARANCE,
      labels: BELL_LABELS,
      items: state.items,
      open: state.open,
      phone: state.phone,
      unavailable: state.unavailable ?? false,
      footer: FOOTER,
      settings: state.settings ?? true,
    }),
  );
}

const STATES: Record<string, () => string> = {
  // The whole component, as the dashboard first draws it: closed, nothing
  // loaded, with the dashboard's own props.
  "button-closed": () =>
    renderToStaticMarkup(
      h(SocleBell, {
        sessionUrl: null,
        reminders,
        refreshKey: 0,
        onOpen: () => undefined,
        onMarkDone: () => undefined,
        markDoneTypes: BELL_MARK_DONE_TYPES,
        onOpenSettings: () => undefined,
        onOpenChange: () => undefined,
        footer: FOOTER,
        appearance: BELL_APPEARANCE,
        labels: BELL_LABELS,
      }),
    ),
  "button-unread": () => preview({ open: false, phone: false, items: ITEMS }),
  "panel-desktop": () => preview({ open: true, phone: false, items: ITEMS }),
  "panel-phone": () => preview({ open: true, phone: true, items: ITEMS }),
  "panel-empty": () => preview({ open: true, phone: false, items: [] }),
  "panel-loading": () => preview({ open: true, phone: false, items: null, settings: false }),
  "panel-unavailable": () => preview({ open: true, phone: true, items: [], unavailable: true }),
};

describe("EisenQ's bell, in EisenQ's look", () => {
  it("has one recorded file per state, and no other", () => {
    const recorded = readdirSync(PINNED).filter((name) => name.endsWith(".html")).sort();
    expect(recorded).toEqual(Object.keys(STATES).map((state) => `${state}.html`).sort());
  });

  for (const [state, render] of Object.entries(STATES)) {
    it(`${state}: the same markup as before, character for character`, async () => {
      await expect(`${render()}\n`).toMatchFileSnapshot(`./notifications-bell-theme.pinned/${state}.html`);
    });
  }
});

describe("EisenQ's bell, in its menus and toasts", () => {
  it("offers Mark done on a task only, as before", () => {
    const targets = [{ type: "task", id: "t1" }, { type: "maintenance", id: "m1" }, { type: "routine", id: "r1" }, { type: "none" }] as const;
    expect(targets.map((target) => offersMarkDone(target, BELL_MARK_DONE_TYPES))).toEqual([true, false, false, false]);
  });

  it("keeps the words its menus and toasts showed before, which a static render doesn't draw", () => {
    const labels = { ...DEFAULT_LABELS, ...BELL_LABELS };
    expect({
      markDone: labels.markDone,
      stopReminding: labels.stopReminding,
      snoozeOptions: labels.snoozeOptions,
      undo: labels.undo,
      dismissed: labels.dismissed,
      hiddenUntilTomorrow: labels.hiddenUntilTomorrow,
      snoozedUntil: labels.snoozedUntil("Tue 9:00 AM"),
      wontRemind: labels.wontRemind,
      updateFailed: labels.updateFailed,
      undoFailed: labels.undoFailed,
      markReadFailed: labels.markReadFailed,
      clearFailed: labels.clearFailed,
    }).toEqual({
      markDone: "Mark task done",
      stopReminding: "Stop reminding me",
      snoozeOptions: { later_today: "Later today", tomorrow: "Tomorrow", next_week: "Next week" },
      undo: "Undo",
      dismissed: "Dismissed",
      hiddenUntilTomorrow: "Hidden until tomorrow",
      snoozedUntil: "Snoozed until Tue 9:00 AM",
      wontRemind: "Won't remind you again",
      updateFailed: "Couldn't update that notification",
      undoFailed: "Couldn't undo",
      markReadFailed: "Couldn't mark them read",
      clearFailed: "Couldn't clear them",
    });
  });
});
