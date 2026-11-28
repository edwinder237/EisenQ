// Socle bell. Source: edwinder237/socle, packages/bell. Apps copy it with
// scripts/vendor.ts (such as into an app's src/vendor/socle-bell/) and never
// edit their copy: changes go through Socle, and the copy's VERSION and
// SHA256SUMS say which Socle version and commit it is.
//
// What an app imports. No provider name appears in it, and no app's: each app
// passes its own look and words (#99).

export const SOCLE_BELL_VERSION = "1.1.0";

export { BellPreview, DEFAULT_LABELS, SocleBell } from "./SocleBell";
export type {
  BellAction,
  BellAppearance,
  BellColor,
  BellColors,
  BellGroup,
  BellItem,
  BellLabels,
  BellPreviewProps,
  BellReminders,
  BellSwipeColors,
  BellTarget,
  SnoozeOption,
  SocleBellProps,
} from "./types";
