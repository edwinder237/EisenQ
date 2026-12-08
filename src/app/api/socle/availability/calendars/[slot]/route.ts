import { NextResponse } from "next/server";
import { disconnectCalendar } from "~/server/availability";
import { availabilityCaller, slotFrom, troubleResponse } from "~/server/availability-http";
import { sessionUserId } from "~/server/session";

export const dynamic = "force-dynamic";

/**
 * DELETE /api/socle/availability/calendars/1|2 → 204
 *
 * "Disconnect" on a calendar: Socle deletes its busy time at once, and its
 * access to the Google calendar just after.
 */
export async function DELETE(_req: Request, { params }: { params: Promise<{ slot: string }> }) {
  const caller = availabilityCaller(await sessionUserId());
  if (caller instanceof NextResponse) return caller;
  const slot = slotFrom((await params).slot);
  if (!slot) return NextResponse.json({ error: "Not found" }, { status: 404 });
  try {
    const result = await disconnectCalendar(caller.userId, caller.personId, slot);
    return result.kind === "ok" ? new NextResponse(null, { status: 204 }) : troubleResponse("disconnect-calendar", result);
  } catch {
    return NextResponse.json({ error: "Couldn't disconnect the calendar" }, { status: 500 });
  }
}
