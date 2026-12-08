import { NextResponse } from "next/server";
import { availabilityStatus } from "~/server/availability";
import { TROUBLE_TEXT, answer, availabilityCaller } from "~/server/availability-http";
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
