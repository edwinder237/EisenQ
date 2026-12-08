import { NextResponse } from "next/server";
import { disconnectSocle } from "~/server/availability";
import { availabilityCaller } from "~/server/availability-http";
import { sessionUserId } from "~/server/session";

export const dynamic = "force-dynamic";

/**
 * DELETE /api/socle/connection → 204
 *
 * "Disconnect Socle": deletes the person's Socle token from EisenQ. Nothing
 * in Socle changes: a calendar connected there stays until it's disconnected.
 */
export async function DELETE() {
  const caller = availabilityCaller(await sessionUserId());
  if (caller instanceof NextResponse) return caller;
  try {
    await disconnectSocle(caller.userId);
    return new NextResponse(null, { status: 204 });
  } catch {
    return NextResponse.json({ error: "Couldn't disconnect Socle" }, { status: 500 });
  }
}
