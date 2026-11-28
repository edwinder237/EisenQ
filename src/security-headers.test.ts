import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clerkFrontendApi, contentSecurityPolicy, securityHeaders } from "~/security-headers.js";

// The CSP and the other security headers on every response. Report-only until
// CSP_ENFORCE=true, so it can't lock anyone out before its reports are clean;
// a few directives that can't break anything are enforced from the start.

// A made-up key for a made-up Clerk instance at clerk.example.test.
const KEY = `pk_live_${Buffer.from("clerk.example.test$").toString("base64")}`;

const header = (headers: { key: string; value: string }[], name: string) =>
  headers.find((h) => h.key.toLowerCase() === name.toLowerCase())?.value;

const directive = (csp: string, name: string) =>
  csp.split("; ").find((d) => d.startsWith(`${name} `))?.split(" ").slice(1) ?? [];

describe("contentSecurityPolicy", () => {
  const csp = contentSecurityPolicy({ clerkPublishableKey: KEY });

  it("reads Clerk's Frontend API host from the publishable key", () => {
    expect(clerkFrontendApi(KEY)).toBe("https://clerk.example.test");
    expect(clerkFrontendApi(undefined)).toBeNull();
    expect(clerkFrontendApi("pk_live_bm90IGEgaG9zdA")).toBeNull();
  });

  it("lets sign-in (Clerk and its Turnstile check) load and talk to Clerk", () => {
    expect(directive(csp, "script-src")).toEqual(expect.arrayContaining(["'self'", "https://clerk.example.test", "https://challenges.cloudflare.com"]));
    expect(directive(csp, "connect-src")).toEqual(expect.arrayContaining(["'self'", "https://clerk.example.test"]));
    expect(directive(csp, "frame-src")).toContain("https://challenges.cloudflare.com");
    expect(directive(csp, "img-src")).toContain("https://img.clerk.com");
    expect(directive(csp, "worker-src")).toEqual(["'self'", "blob:"]);
  });

  it("lets the Socle bell reach its notices provider, and Vercel Analytics load", () => {
    expect(directive(csp, "connect-src")).toContain("https://api.novu.co");
    expect(directive(csp, "script-src")).toContain("https://va.vercel-scripts.com");
  });

  it("allows eval only on the dev server, and nothing from other hosts", () => {
    expect(directive(csp, "script-src")).not.toContain("'unsafe-eval'");
    expect(directive(contentSecurityPolicy({ clerkPublishableKey: KEY, dev: true }), "script-src")).toContain("'unsafe-eval'");
    expect(directive(csp, "default-src")).toEqual(["'self'"]);
    expect(csp).not.toMatch(/(^|\s)\*(\s|;|$)|https:\s|http:\s/);
  });

  it("refuses plugins, a foreign <base>, being framed, and reports to EisenQ", () => {
    expect(directive(csp, "object-src")).toEqual(["'none'"]);
    expect(directive(csp, "base-uri")).toEqual(["'self'"]);
    expect(directive(csp, "frame-ancestors")).toEqual(["'none'"]);
    expect(directive(csp, "report-uri")).toEqual(["/api/csp-report"]);
  });
});

describe("securityHeaders", () => {
  it("only reports the full policy by default, and enforces the parts that can't break anything", () => {
    const headers = securityHeaders({ clerkPublishableKey: KEY });
    expect(header(headers, "Content-Security-Policy-Report-Only")).toBe(contentSecurityPolicy({ clerkPublishableKey: KEY }));
    expect(header(headers, "Content-Security-Policy")).toBe("object-src 'none'; base-uri 'self'; frame-ancestors 'none'");
  });

  it("enforces the full policy with CSP_ENFORCE", () => {
    const headers = securityHeaders({ clerkPublishableKey: KEY, enforce: true });
    expect(header(headers, "Content-Security-Policy")).toBe(contentSecurityPolicy({ clerkPublishableKey: KEY }));
    expect(header(headers, "Content-Security-Policy-Report-Only")).toBeUndefined();
  });

  it("keeps the other security headers", () => {
    const headers = securityHeaders({});
    expect(header(headers, "Strict-Transport-Security")).toContain("max-age=63072000");
    expect(header(headers, "X-Content-Type-Options")).toBe("nosniff");
    expect(header(headers, "X-Frame-Options")).toBe("DENY");
    expect(header(headers, "Referrer-Policy")).toBe("strict-origin-when-cross-origin");
    expect(header(headers, "X-XSS-Protection")).toBe("0");
  });
});

describe("next.config.js", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.stubEnv("NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY", KEY);
  });
  afterEach(() => vi.unstubAllEnvs());

  async function sent() {
    const { default: config } = (await import("../next.config.js")) as {
      default: { headers: () => Promise<{ source: string; headers: { key: string; value: string }[] }[]> };
    };
    const rules = await config.headers();
    return rules.find((r) => r.source === "/:path*")!.headers;
  }

  it("sends the CSP, report-only, on every path", async () => {
    const headers = await sent();
    expect(header(headers, "Content-Security-Policy-Report-Only")).toContain("https://clerk.example.test");
    expect(header(headers, "Content-Security-Policy")).toContain("frame-ancestors 'none'");
  });

  it("enforces it once CSP_ENFORCE is true", async () => {
    vi.stubEnv("CSP_ENFORCE", "true");
    const headers = await sent();
    expect(header(headers, "Content-Security-Policy")).toContain("https://clerk.example.test");
    expect(header(headers, "Content-Security-Policy-Report-Only")).toBeUndefined();
  });
});
