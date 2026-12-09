import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { setEventNames } from "~/server/availability";
import { answer, availabilityCaller, slotFrom, troubleResponse } from "~/server/availability-http";
import { sessionUserId } from "~/server/session";

export const dynamic = "force-dynamic";

const Body = z.strictObject({ show: z.boolean() });

/**
 * PUT /api/socle/availability/calendars/{1 or 2}/names   { show } → { show }
 *
 * "Show event names" and "Hide event names" on a calendar. The setting lives
 * in Socle, off until the person turns it on. The screen shows legal's words
 * before every turn-on: only the person's own press sends `show: true`.
 */
export async function PUT(req: NextRequest, ctx: { params: Promise<{ slot: string }> }) {
  const caller = availabilityCaller(await sessionUserId());
  if (caller instanceof NextResponse) return caller;
  const slot = slotFrom((await ctx.params).slot);
  if (!slot) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const body = Body.safeParse(await req.json().catch(() => null));
  if (!body.success) return NextResponse.json({ error: "Say whether to show event names." }, { status: 400 });
  try {
    const result = await setEventNames(caller.userId, caller.personId, slot, body.data.show);
    return result.kind === "ok" ? answer({ show: result.show }) : troubleResponse("event-names", result);
  } catch {
    return NextResponse.json({ error: "Couldn't change event names" }, { status: 500 });
  }
}
