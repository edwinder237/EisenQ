import { type NextRequest, NextResponse } from "next/server";
import { finishConnectSocle, type TroubleCode } from "~/server/availability";
import { availabilityCaller } from "~/server/availability-http";
import { mcpOrigin } from "~/server/mcp-settings";
import { sessionUserId } from "~/server/session";
import { SIGN_IN_COOKIE, spentSignInCookie } from "~/server/socle-sign-in-cookie";

export const dynamic = "force-dynamic";

/** The word the dashboard gets for each way the sign-in can end. Never Socle's own words. */
const REASON: Partial<Record<TroubleCode, string>> = {
  "sign-in-not-ready": "not_set_up",
  "not-listed": "not_listed",
  "socle-unreachable": "unreachable",
};

/**
 * GET /api/socle/callback?code=…&state=…
 *
 * Where Socle's sign-in sends the person back. The address holds a one-time
 * code: it's checked against the sealed cookie, swapped for tokens on the
 * server, and never logged or passed on. The person then lands on the
 * dashboard with one word: connected, refused or failed.
 */
export async function GET(req: NextRequest) {
  const caller = availabilityCaller(await sessionUserId());
  if (caller instanceof NextResponse) return caller;

  const back = new URL("/dashboard?settings=availability", mcpOrigin());
  try {
    const result = await finishConnectSocle(caller.userId, req.nextUrl.searchParams, req.cookies.get(SIGN_IN_COOKIE)?.value);
    if (result.kind === "ok") {
      // Only that the replaced token's revoke wasn't confirmed: fixed words, no token.
      if (result.log) console.warn("[socle-availability] connect-socle", result.log);
      back.searchParams.set("socle_connect", "connected");
    } else {
      // The status, a fixed word for the step, nothing else.
      if (result.log) console.warn("[socle-availability] connect-socle", result.log);
      back.searchParams.set("socle_connect", result.code === "sign-in-refused" ? "refused" : "failed");
      const reason = REASON[result.code];
      if (reason) back.searchParams.set("socle_reason", reason);
    }
  } catch {
    back.searchParams.set("socle_connect", "failed");
  }
  const res = NextResponse.redirect(back, 303);
  res.headers.set("Cache-Control", "no-store");
  res.headers.set("Referrer-Policy", "no-referrer");
  res.cookies.set(spentSignInCookie());
  return res;
}
