import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

// POST /api/csp-report: what the CSP blocked, or would block, logged once per
// kind with no personal data.

let logs: string[];

async function report(body: unknown, raw?: string) {
  const { POST } = await import("~/app/api/csp-report/route");
  return POST(
    new NextRequest("https://www.eisenq.app/api/csp-report", {
      method: "POST",
      headers: { "content-type": "application/csp-report" },
      body: raw ?? JSON.stringify(body),
    }),
  );
}

const violation = (over: Record<string, unknown> = {}) => ({
  "csp-report": {
    "document-uri": "https://www.eisenq.app/capture?url=https%3A%2F%2Fmail.example.com%2Fthread%2Fsecret&title=Private",
    "effective-directive": "script-src-elem",
    "blocked-uri": "https://cdn.example.net/lib.js?user=someone%40example.com",
    disposition: "report",
    ...over,
  },
});

beforeEach(() => {
  logs = [];
  vi.spyOn(console, "warn").mockImplementation((...args: unknown[]) => void logs.push(args.map(String).join(" ")));
});

afterEach(() => vi.restoreAllMocks());

describe("POST /api/csp-report", () => {
  it("logs the directive, the blocked origin and the page's path, and nothing else", async () => {
    expect((await report(violation())).status).toBe(204);
    expect(logs).toEqual(["[csp] would block script-src-elem https://cdn.example.net on /capture"]);
    const all = logs.join("\n");
    expect(all).not.toContain("someone");
    expect(all).not.toContain("mail.example.com");
    expect(all).not.toContain("Private");
  });

  it("says blocked once the policy is enforced, and names inline code by keyword", async () => {
    await report(violation({ "blocked-uri": "inline", "effective-directive": "style-src-attr", disposition: "enforce", "document-uri": "https://www.eisenq.app/dashboard" }));
    expect(logs).toEqual(["[csp] blocked style-src-attr inline on /dashboard"]);
  });

  it("logs each kind of report once per server instance", async () => {
    const one = violation({ "document-uri": "https://www.eisenq.app/sign-in", "blocked-uri": "https://other.example.org/x.js" });
    await report(one);
    await report(one);
    expect(logs).toHaveLength(1);
  });

  it("ignores what isn't a CSP report, and refuses an oversized one", async () => {
    expect((await report(null, "not json")).status).toBe(204);
    expect((await report({ hello: "world" })).status).toBe(204);
    expect((await report(null, "x".repeat(20_000))).status).toBe(413);
    expect(logs).toEqual([]);
  });
});
