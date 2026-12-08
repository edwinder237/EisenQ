import { NextResponse } from "next/server";
import { disconnectSocle } from "~/server/availability";
import { answer, availabilityCaller, troubleResponse } from "~/server/availability-http";
import { sessionUserId } from "~/server/session";

export const dynamic = "force-dynamic";

/**
 * DELETE /api/socle/connection → { calendarsDisconnected, revoked }
 *
 * "Disconnect Socle": first disconnects both calendars in Socle, then revokes
 * the refresh token at Socle's sign-in and deletes the person's tokens from
 * EisenQ. If Socle can't be reached, nothing is deleted and the person tries
 * again. `calendarsDisconnected` is false only when Socle no longer takes the
 * tokens: they're revoked and deleted all the same. `revoked` says whether
 * Socle's sign-in confirmed the revocation.
 */
export async function DELETE() {
  const caller = availabilityCaller(await sessionUserId());
  if (caller instanceof NextResponse) return caller;
  try {
    const result = await disconnectSocle(caller.userId, caller.personId);
    if (result.kind !== "ok") return troubleResponse("disconnect-socle", result);
    // The status, the problem's type and Socle's request ID: nothing else.
    if (result.log) console.warn("[socle-availability] disconnect-socle-calendars-left", result.log);
    return answer({ calendarsDisconnected: result.calendarsDisconnected, revoked: result.revoked });
  } catch {
    return NextResponse.json({ error: "Couldn't disconnect Socle" }, { status: 500 });
  }
}
