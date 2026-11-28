// Socle bell. Source: edwinder237/socle, packages/bell. Don't edit a copy.
//
// The bell's look, from the app's `appearance` (#99). The colours are CSS
// variables set on the bell's root, its row menu and its toast (those two are
// drawn outside the root). The defaults are plain and name no app: an app
// passes its own look, such as its own CSS variables.

import type { CSSProperties, ReactNode } from "react";
import type { BellAppearance, BellColor, BellSwipeColors } from "./types";

// Plain greys and a blue accent, on white.
export const DEFAULT_COLORS: Readonly<Record<BellColor, string>> = {
  ink: "#1f2328",
  ink2: "#3b4148",
  ink3: "#59636e",
  muted: "#6e7781",
  muted3: "#8c959f",
  accent: "#2563eb",
  accentText: "#ffffff",
  background: "#ffffff",
  drawer: "#ffffff",
  drawerBorder: "#d0d7de",
  line: "#e5e7eb",
  chip: "#f3f4f6",
  hover: "#f6f8fa",
  overlay: "rgba(0, 0, 0, 0.4)",
};

export const DEFAULT_SWIPE_COLORS: Readonly<Required<BellSwipeColors>> = {
  snooze: "#57606a",
  notNow: "#424a53",
  dismiss: "#b42318",
  text: "#ffffff",
};

// A tone, then the colour it gives a row's icon.
export const DEFAULT_TONES: Readonly<Record<string, string>> = { accent: "accent", muted: "muted3" };

export const DEFAULT_RADIUS = "16px";
export const DEFAULT_TITLE_FONT = "inherit";

// An app's own colour name: letters, digits and "-". The bell's other
// variables can't be taken.
const OWN_COLOR = /^[A-Za-z][A-Za-z0-9-]*$/;
const RESERVED = new Set(["title-font", "radius"]);

// "--sb-<name>" for each colour.
export const v = (name: string): string => `var(--sb-${name})`;

const isBellColor = (name: string): name is BellColor => Object.hasOwn(DEFAULT_COLORS, name);

// The app's own colours, in the order it gave them.
function ownColors(appearance: BellAppearance | undefined): Map<string, string> {
  const own = new Map<string, string>();
  for (const [name, value] of Object.entries(appearance?.colors ?? {})) {
    if (value !== undefined && !isBellColor(name) && OWN_COLOR.test(name) && !RESERVED.has(name)) own.set(name, value);
  }
  return own;
}

// The style the bell sets on its root, its row menu and its toast: the bell's
// colours, then the app's own, then the title font and the radius.
export function themeStyle(appearance: BellAppearance | undefined): CSSProperties {
  const style: Record<string, string> = {};
  for (const [name, fallback] of Object.entries(DEFAULT_COLORS)) {
    style[`--sb-${name}`] = appearance?.colors?.[name] ?? fallback;
  }
  for (const [name, value] of ownColors(appearance)) style[`--sb-${name}`] = value;
  style["--sb-title-font"] = appearance?.titleFontFamily ?? DEFAULT_TITLE_FONT;
  style["--sb-radius"] = appearance?.radius ?? DEFAULT_RADIUS;
  if (appearance?.fontFamily) style.fontFamily = appearance.fontFamily;
  return style as CSSProperties;
}

// Everything the component draws with, from the app's appearance.
export type BellLook = {
  readonly style: CSSProperties;
  // The colour a tone gives a row's icon, as a CSS value.
  readonly tone: (tone: string | undefined) => string;
  readonly icons: { readonly [kind: string]: ReactNode };
  readonly swipe: Readonly<Required<BellSwipeColors>>;
  readonly buttonClassName: string | undefined;
};

export function resolveLook(appearance: BellAppearance | undefined): BellLook {
  const tones: Record<string, string> = { ...DEFAULT_TONES, ...appearance?.tones };
  const own = ownColors(appearance);
  // A tone's colour, if it names one the bell has: its own, or the app's.
  const colorOf = (tone: string): string | undefined => {
    const name = Object.hasOwn(tones, tone) ? tones[tone] : undefined;
    return name !== undefined && (isBellColor(name) || own.has(name)) ? name : undefined;
  };
  const swipe = appearance?.swipeColors;
  return {
    style: themeStyle(appearance),
    // No tone, or one without a colour: the "muted" tone's.
    tone: (tone) => v(colorOf(tone ?? "muted") ?? colorOf("muted") ?? "muted3"),
    icons: appearance?.icons ?? {},
    swipe: {
      snooze: swipe?.snooze ?? DEFAULT_SWIPE_COLORS.snooze,
      notNow: swipe?.notNow ?? DEFAULT_SWIPE_COLORS.notNow,
      dismiss: swipe?.dismiss ?? DEFAULT_SWIPE_COLORS.dismiss,
      text: swipe?.text ?? DEFAULT_SWIPE_COLORS.text,
    },
    buttonClassName: appearance?.buttonClassName || undefined,
  };
}
