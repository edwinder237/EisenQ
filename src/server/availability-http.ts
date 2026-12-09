import "server-only";
import { NextResponse } from "next/server";
import type { Trouble, TroubleCode } from "~/server/availability";
import { soclePersonFor } from "~/server/socle-connection";

// Shared by the routes under /api/socle: who may call them, and how a
// failure is answered and logged.

const NO_STORE = { "Cache-Control": "no-store" };

/**
 * The caller and their person ID in Socle, or the answer to send instead.
 * Each route passes its own `sessionUserId()`: 401 signed out, 404 for every
 * account but the one the beta is offered to, as for a route that doesn't exist.
 */
export function availabilityCaller(userId: string | null): { userId: string; personId: string } | NextResponse {
  if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401, headers: NO_STORE });
  const personId = soclePersonFor(userId);
  if (!personId) return NextResponse.json({ error: "Not found" }, { status: 404, headers: NO_STORE });
  return { userId, personId };
}

/** What the screen shows for each failure. */
export const TROUBLE_TEXT: Record<TroubleCode, string> = {
  "not-connected": "Connect Socle first.",
  "sign-in-not-ready": "Socle's sign-in isn't set up in EisenQ yet.",
  "sign-in-again": "Your connection to Socle has ended. Disconnect Socle, then connect it again.",
  "not-allowed": "Socle doesn't allow EisenQ to do this yet.",
  "invalid-address": "Enter the Google account's email address.",
  "too-many-calendars": "Socle already holds 2 Google accounts for you. Disconnect one first.",
  "calendars-full": "Socle can't take another calendar right now.",
  "calendars-not-set-up": "Calendars aren't set up in Socle yet.",
  "not-registered": "Socle doesn't have you yet. Press \"Add me to Availability\", or connect a calendar, first.",
  "names-not-allowed": "EisenQ doesn't have Socle's permission for event names yet. Press \"Allow event names\" first.",
  "sign-in-refused": "The sign-in to Socle was cancelled. Nothing was connected.",
  "sign-in-failed": "The sign-in to Socle didn't finish. Start again.",
  "not-listed": "Socle doesn't list EisenQ for Availability yet. Nothing was connected.",
  "socle-unreachable": "Socle can't be reached right now. Try again in a minute.",
  failed: "That didn't work. Try again.",
};

const TROUBLE_STATUS: Record<TroubleCode, number> = {
  "not-connected": 409,
  "sign-in-not-ready": 503,
  "sign-in-again": 409,
  "not-allowed": 403,
  "invalid-address": 400,
  "too-many-calendars": 409,
  "calendars-full": 409,
  "calendars-not-set-up": 503,
  "not-registered": 409,
  "names-not-allowed": 409,
  "sign-in-refused": 409,
  "sign-in-failed": 502,
  "not-listed": 403,
  "socle-unreachable": 503,
  failed: 502,
};

/** Answers a failure as { error, code }, and logs the status, the problem's type and Socle's request ID: nothing else. */
export function troubleResponse(action: string, trouble: Trouble): NextResponse {
  if (trouble.log) console.warn(`[socle-availability] ${action}`, trouble.log);
  return NextResponse.json(
    { error: TROUBLE_TEXT[trouble.code], code: trouble.code },
    { status: TROUBLE_STATUS[trouble.code], headers: NO_STORE },
  );
}

/** 200 with a body, never cached. */
export function answer(body: unknown): NextResponse {
  return NextResponse.json(body, { headers: NO_STORE });
}

/** The calendar a path names: 1 or 2. */
export function slotFrom(value: string): 1 | 2 | null {
  return value === "1" ? 1 : value === "2" ? 2 : null;
}
