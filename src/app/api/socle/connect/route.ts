import { NextResponse } from "next/server";
import { startConnectSocle } from "~/server/availability";
import { answer, availabilityCaller, troubleResponse } from "~/server/availability-http";
import { sessionUserId } from "~/server/session";
import { signInCookie } from "~/server/socle-sign-in-cookie";

export const dynamic = "force-dynamic";

/**
 * POST /api/socle/connect → { url }
 *
 * "Connect Socle". `url` is Socle's own sign-in, with PKCE: the page opens it
 * at once, as a full page. The sign-in's one-time values go in a sealed cookie
 * that only the callback gets back. EisenQ's own login isn't touched. A POST,
 * so nothing starts a sign-in by accident.
 */
export async function POST() {
  const caller = availabilityCaller(await sessionUserId());
  if (caller instanceof NextResponse) return caller;
  try {
    const started = await startConnectSocle(caller.userId);
    if (started.kind !== "ok") return troubleResponse("connect-socle", started);
    const res = answer({ url: started.url });
    res.cookies.set(signInCookie(started.sealed));
    return res;
  } catch {
    return NextResponse.json({ error: "Couldn't start the sign-in to Socle" }, { status: 500 });
  }
}
