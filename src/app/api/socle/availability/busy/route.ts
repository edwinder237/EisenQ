import { NextResponse } from "next/server";
import { busyAhead } from "~/server/availability";
import { answer, availabilityCaller, troubleResponse } from "~/server/availability-http";
import { sessionUserId } from "~/server/session";

export const dynamic = "force-dynamic";

/**
 * POST /api/socle/availability/busy → BusyAhead
 *
 * Task Planning's busy time, from Socle: what isn't free in the next 13 days,
 * and whether Socle could tell. Asked when the person opens Task Planning, at
 * most once an hour. The answer goes to the page and is kept nowhere. A POST,
 * as Socle's own query is: it never sits in an address.
 */
export async function POST() {
  const caller = availabilityCaller(await sessionUserId());
  if (caller instanceof NextResponse) return caller;
  try {
    const result = await busyAhead(caller.userId, caller.personId);
    return result.kind === "ok" ? answer(result.busy) : troubleResponse("busy", result);
  } catch {
    return NextResponse.json({ error: "Couldn't ask Socle" }, { status: 500 });
  }
}
