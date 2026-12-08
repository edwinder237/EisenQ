import { NextResponse } from "next/server";
import { whenFree } from "~/server/availability";
import { answer, availabilityCaller, troubleResponse } from "~/server/availability-http";
import { sessionUserId } from "~/server/session";

export const dynamic = "force-dynamic";

/**
 * POST /api/socle/availability/free → FreeAnswer
 *
 * "When am I free?", for the next 7 days. Asked only when the person presses
 * the button. The answer goes to the page and is kept nowhere. A POST, as
 * Socle's own query is: it never sits in an address.
 */
export async function POST() {
  const caller = availabilityCaller(await sessionUserId());
  if (caller instanceof NextResponse) return caller;
  try {
    const result = await whenFree(caller.userId, caller.personId);
    return result.kind === "ok" ? answer(result.answer) : troubleResponse("free", result);
  } catch {
    return NextResponse.json({ error: "Couldn't ask Socle" }, { status: 500 });
  }
}
