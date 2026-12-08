import { NextResponse } from "next/server";
import { addToAvailability, availabilityStatus, removeAvailability } from "~/server/availability";
import { TROUBLE_TEXT, answer, availabilityCaller, troubleResponse } from "~/server/availability-http";
import { sessionUserId } from "~/server/session";

export const dynamic = "force-dynamic";

/**
 * GET /api/socle/availability → AvailabilityStatus
 *
 * For Settings → Integrations → Availability, when it opens: whether Socle is
 * connected and each calendar's state. Asks Socle only when connected, from
 * this server, with the person's own token.
 */
export async function GET() {
  const caller = availabilityCaller(await sessionUserId());
  if (caller instanceof NextResponse) return caller;
  try {
    const status = await availabilityStatus(caller.userId, caller.personId);
    return answer({ ...status, ...(status.trouble ? { error: TROUBLE_TEXT[status.trouble] } : {}) });
  } catch {
    return NextResponse.json({ error: "Couldn't load Availability" }, { status: 500 });
  }
}

/**
 * POST /api/socle/availability → { added }
 *
 * "Add me to Availability": registers the person in Socle's Availability with
 * their time zone only, and only when Socle has no such person. `added` is
 * false when Socle already had them: nothing was written. Only the signed-in
 * owner's own press reaches this.
 */
export async function POST() {
  const caller = availabilityCaller(await sessionUserId());
  if (caller instanceof NextResponse) return caller;
  try {
    const result = await addToAvailability(caller.userId, caller.personId);
    return result.kind === "ok" ? answer({ added: result.added }) : troubleResponse("add-to-availability", result);
  } catch {
    return NextResponse.json({ error: "Couldn't add you to Availability" }, { status: 500 });
  }
}

/**
 * DELETE /api/socle/availability → 204
 *
 * "Remove my availability from Socle": Socle deletes the person in
 * Availability, with their calendars' busy time and its access to them. It
 * can't be undone. The contact isn't touched: EisenQ never calls Contacts.
 * Only the signed-in owner's own press reaches this, after a confirmation.
 */
export async function DELETE() {
  const caller = availabilityCaller(await sessionUserId());
  if (caller instanceof NextResponse) return caller;
  try {
    const result = await removeAvailability(caller.userId, caller.personId);
    return result.kind === "ok" ? new NextResponse(null, { status: 204 }) : troubleResponse("remove-availability", result);
  } catch {
    return NextResponse.json({ error: "Couldn't remove your availability" }, { status: 500 });
  }
}
