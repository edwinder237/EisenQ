import { type NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { connectCalendar } from "~/server/availability";
import { answer, availabilityCaller, slotFrom, troubleResponse } from "~/server/availability-http";
import { sessionUserId } from "~/server/session";

export const dynamic = "force-dynamic";

const bodySchema = z.object({ expectedEmail: z.string().max(320) });

/**
 * POST /api/socle/availability/calendars/1|2/connect  { expectedEmail } → { url }
 *
 * "Connect calendar". `expectedEmail` is the Google account the person will
 * sign in with: passed to Socle, never stored or logged. `url` is Google's
 * sign-in, good once for 15 minutes: the page opens it at once, as a full
 * page, and keeps it nowhere. A POST, so nothing fetches it by accident.
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ slot: string }> }) {
  const caller = availabilityCaller(await sessionUserId());
  if (caller instanceof NextResponse) return caller;
  const slot = slotFrom((await params).slot);
  if (!slot) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const body = bodySchema.safeParse(await req.json().catch(() => null));
  if (!body.success) return troubleResponse("connect", { kind: "trouble", code: "invalid-address" });
  try {
    const result = await connectCalendar(caller.userId, caller.personId, slot, body.data.expectedEmail);
    return result.kind === "ok" ? answer({ url: result.url }) : troubleResponse("connect", result);
  } catch {
    return NextResponse.json({ error: "Couldn't start connecting the calendar" }, { status: 500 });
  }
}
