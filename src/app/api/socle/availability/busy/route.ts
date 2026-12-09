import { NextResponse } from "next/server";
import { busyAhead } from "~/server/availability";
import { answer, availabilityCaller, troubleResponse } from "~/server/availability-http";
import { sessionUserId } from "~/server/session";

export const dynamic = "force-dynamic";

/**
 * POST /api/socle/availability/busy → BusyAhead
 *
 * Task Planning's busy time, from Socle: what isn't free in the next 13 days,
 * and whether Socle could tell. With it, the names of the events behind that
 * busy time, from the calendars whose names the person turned on. Asked when
 * the person opens Task Planning, at most once an hour. The answer goes to
 * the page, never cached (`no-store`), and is kept nowhere: a name is never
 * stored or logged. A POST, as Socle's own query is: it never sits in an
 * address.
 */
export async function POST() {
  const caller = availabilityCaller(await sessionUserId());
  if (caller instanceof NextResponse) return caller;
  try {
    const result = await busyAhead(caller.userId, caller.personId);
    if (result.kind !== "ok") return troubleResponse("busy", result);
    // Names that couldn't be read: the status, the problem's type and the request ID. Never a name.
    if (result.log) console.warn("[socle-availability] busy-names", result.log);
    return answer(result.busy);
  } catch {
    return NextResponse.json({ error: "Couldn't ask Socle" }, { status: 500 });
  }
}
