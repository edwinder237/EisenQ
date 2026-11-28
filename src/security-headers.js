// @ts-check

// The security headers on every response (next.config.js), including the
// Content Security Policy.
//
// The full CSP is sent as Content-Security-Policy-Report-Only until
// CSP_ENFORCE=true: browsers then only report what it would block, to
// /api/csp-report, which logs it. A few directives that can't break anything
// are enforced from the start. See docs/security-headers.md.
//
// Third-party hosts the browser reaches, and why:
// - Clerk's Frontend API (from the publishable key, e.g. clerk.eisenq.app):
//   sign-in script, its API, and the MCP sign-in. img.clerk.com: avatars.
//   clerk-telemetry.com: development instances only.
// - challenges.cloudflare.com: Turnstile, on the contact form and in Clerk's
//   bot protection (script and frame).
// - api.novu.co (eu.api.novu.co for Novu's EU region): the Socle bell's
//   notices, once Socle hands the bell a session. No WebSocket is opened.
// - va.vercel-scripts.com: Vercel Analytics' script in development; in
//   production it loads from this site's own /_vercel/insights.
// Fonts are self-hosted by next/font. The capture extension calls the API
// from its own pages, which this policy doesn't cover.

export const CSP_REPORT_PATH = "/api/csp-report";

const TURNSTILE = "https://challenges.cloudflare.com";
const CLERK_IMAGES = "https://img.clerk.com";
const CLERK_TELEMETRY = "https://clerk-telemetry.com";
const NOVU_API = ["https://api.novu.co", "https://eu.api.novu.co"];
const VERCEL_SCRIPTS = "https://va.vercel-scripts.com";

/**
 * Clerk's Frontend API origin, decoded from the publishable key
 * (pk_live_ + base64 of "clerk.example.com$"), or null.
 * @param {string | undefined} publishableKey
 * @returns {string | null}
 */
export function clerkFrontendApi(publishableKey) {
  const encoded = /^pk_(?:test|live)_(.+)$/.exec(publishableKey?.trim() ?? "")?.[1];
  if (!encoded) return null;
  try {
    const host = Buffer.from(encoded.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8").replace(/\$$/, "");
    return /^[a-z0-9.-]+\.[a-z]{2,}$/i.test(host) ? `https://${host}` : null;
  } catch {
    return null;
  }
}

/**
 * @typedef {{ clerkPublishableKey?: string; dev?: boolean }} CspOptions
 */

/**
 * The full Content Security Policy.
 * @param {CspOptions} opts
 * @returns {string}
 */
export function contentSecurityPolicy(opts) {
  const clerk = clerkFrontendApi(opts.clerkPublishableKey);
  const dev = opts.dev === true;
  /** @type {Record<string, (string | null | false)[]>} */
  const directives = {
    "default-src": ["'self'"],
    // 'unsafe-inline': Next's App Router writes inline scripts, and a nonce
    // would make every page dynamic. 'unsafe-eval' only for Next's dev server.
    "script-src": ["'self'", "'unsafe-inline'", dev && "'unsafe-eval'", clerk, TURNSTILE, VERCEL_SCRIPTS],
    "connect-src": ["'self'", clerk, CLERK_TELEMETRY, ...NOVU_API, dev && "ws:"],
    "img-src": ["'self'", "data:", "blob:", CLERK_IMAGES],
    "style-src": ["'self'", "'unsafe-inline'"],
    "font-src": ["'self'", "data:"],
    "frame-src": ["'self'", TURNSTILE, clerk],
    "worker-src": ["'self'", "blob:"],
    "manifest-src": ["'self'"],
    "form-action": ["'self'", clerk],
    "object-src": ["'none'"],
    "base-uri": ["'self'"],
    "frame-ancestors": ["'none'"],
    "report-uri": [CSP_REPORT_PATH],
  };
  return Object.entries(directives)
    .map(([name, values]) => [name, ...values.filter(Boolean)].join(" "))
    .join("; ");
}

// Enforced from day one, whatever CSP_ENFORCE says: nothing in EisenQ uses
// plugins, a <base> tag, or is meant to be framed (X-Frame-Options agrees).
const ALWAYS_ENFORCED = "object-src 'none'; base-uri 'self'; frame-ancestors 'none'";

/**
 * @param {CspOptions & { enforce?: boolean }} opts
 * @returns {{ key: string; value: string }[]}
 */
export function securityHeaders(opts) {
  const csp = contentSecurityPolicy(opts);
  return [
    opts.enforce === true
      ? { key: "Content-Security-Policy", value: csp }
      : { key: "Content-Security-Policy", value: ALWAYS_ENFORCED },
    ...(opts.enforce === true ? [] : [{ key: "Content-Security-Policy-Report-Only", value: csp }]),
    { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains; preload" },
    { key: "X-Content-Type-Options", value: "nosniff" },
    { key: "X-Frame-Options", value: "DENY" },
    // "0": the old XSS auditor is gone from browsers, and where it survives it
    // can be abused to leak data. The CSP does this job now.
    { key: "X-XSS-Protection", value: "0" },
    { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
    { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
    { key: "X-DNS-Prefetch-Control", value: "on" },
  ];
}
