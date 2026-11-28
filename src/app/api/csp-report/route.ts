import { type NextRequest } from "next/server";

// Browsers post here what the Content Security Policy blocked, or would block
// while it is report-only (src/security-headers.js). One log line per kind of
// report and server instance, with no personal data: the page's path without
// its query, the directive, and only the origin of what was blocked.
//
// Public in middleware.ts: browsers send reports without the session cookie,
// and from signed-out pages too.

const MAX_BODY = 16_000;
const MAX_KINDS = 200;
const seen = new Set<string>();

type LegacyReport = {
  "csp-report"?: {
    "document-uri"?: unknown;
    "effective-directive"?: unknown;
    "violated-directive"?: unknown;
    "blocked-uri"?: unknown;
    disposition?: unknown;
  };
};

/** Only the origin of a blocked address, or the keyword the browser sent (inline, eval…). */
function blockedOrigin(raw: unknown): string {
  if (typeof raw !== "string" || !raw) return "unknown";
  try {
    const url = new URL(raw);
    return url.protocol === "http:" || url.protocol === "https:" || url.protocol === "wss:" || url.protocol === "ws:"
      ? url.origin
      : url.protocol.replace(/:$/, "");
  } catch {
    return raw.slice(0, 20).replace(/[^a-z-]/gi, "");
  }
}

/** The page's path, without query or fragment (?url= on /capture holds a page address). */
function pagePath(raw: unknown): string {
  if (typeof raw !== "string") return "unknown";
  try {
    return new URL(raw).pathname.slice(0, 100);
  } catch {
    return "unknown";
  }
}

export async function POST(req: NextRequest) {
  const text = await req.text().catch(() => "");
  if (text.length > MAX_BODY) return new Response(null, { status: 413 });

  let report: LegacyReport["csp-report"];
  try {
    report = (JSON.parse(text) as LegacyReport)["csp-report"];
  } catch {
    report = undefined;
  }
  if (!report) return new Response(null, { status: 204 });

  const rawDirective = report["effective-directive"] ?? report["violated-directive"];
  const directive = (typeof rawDirective === "string" && rawDirective ? rawDirective : "unknown").split(" ")[0]!.slice(0, 40);
  const blocked = blockedOrigin(report["blocked-uri"]);
  const page = pagePath(report["document-uri"]);
  const verb = report.disposition === "enforce" ? "blocked" : "would block";
  const key = `${verb}|${directive}|${blocked}|${page}`;
  if (!seen.has(key) && seen.size < MAX_KINDS) {
    seen.add(key);
    console.warn(`[csp] ${verb} ${directive} ${blocked} on ${page}`);
  }
  return new Response(null, { status: 204 });
}
