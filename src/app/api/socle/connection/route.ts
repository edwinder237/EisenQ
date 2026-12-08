import { NextResponse } from "next/server";
import { disconnectSocle } from "~/server/availability";
import { answer, availabilityCaller, troubleResponse } from "~/server/availability-http";
import { sessionUserId } from "~/server/session";

export const dynamic = "force-dynamic";

/**
 * DELETE /api/socle/connection → { calendarsDisconnected }
 *
 * "Disconnect Socle": first disconnects both calendars in Socle, then deletes
 * the person's Socle token from EisenQ. If Socle can't be reached, nothing is
 * deleted and the person tries again. `calendarsDisconnected` is false only
 * when Socle no longer takes the token: the token is deleted all the same.
 */
export async function DELETE() {
  const caller = availabilityCaller(await sessionUserId());
  if (caller instanceof NextResponse) return caller;
  try {
    const result = await disconnectSocle(caller.userId, caller.personId);
    return result.kind === "ok"
      ? answer({ calendarsDisconnected: result.calendarsDisconnected })
      : troubleResponse("disconnect-socle", result);
  } catch {
    return NextResponse.json({ error: "Couldn't disconnect Socle" }, { status: 500 });
  }
}
