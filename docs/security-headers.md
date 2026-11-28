# Security headers and the Content Security Policy

Every response carries the headers built by `src/security-headers.js` (wired in
`next.config.js`): HSTS, `nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy`,
`Permissions-Policy`, `X-XSS-Protection: 0`, and a Content Security Policy.

## The policy

| Directive | Allows | Why |
| --- | --- | --- |
| `default-src` | `'self'` | Everything else stays on EisenQ |
| `script-src` | `'self'`, `'unsafe-inline'`, Clerk's Frontend API, `challenges.cloudflare.com`, `va.vercel-scripts.com` | Next's inline scripts, Clerk's sign-in script, Turnstile, Vercel Analytics (development) |
| `connect-src` | `'self'`, Clerk's Frontend API, `clerk-telemetry.com`, `api.novu.co`, `eu.api.novu.co` | Clerk, and the Socle bell's notices |
| `img-src` | `'self'`, `data:`, `blob:`, `img.clerk.com` | Avatars |
| `style-src` | `'self'`, `'unsafe-inline'` | Style attributes |
| `frame-src` | `'self'`, `challenges.cloudflare.com`, Clerk's Frontend API | Turnstile |
| `worker-src` | `'self'`, `blob:` | Clerk |
| `form-action` | `'self'`, Clerk's Frontend API | Sign-in |
| `object-src`, `base-uri`, `frame-ancestors` | `'none'`, `'self'`, `'none'` | Always enforced |
| `report-uri` | `/api/csp-report` | Reports, logged |

Clerk's Frontend API host comes from `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` at build time
(`clerk.eisenq.app` for the production key). The MCP sign-in runs on Clerk's own pages, and the
capture extension's pages are the extension's, so neither is covered by this policy; `/capture`
and `/connect-extension` are, and need nothing beyond `'self'`.

`'unsafe-eval'` and `ws:` are added on `pnpm dev` only.

## Report-only until it's switched on

Until `CSP_ENFORCE=true`, the full policy is sent as `Content-Security-Policy-Report-Only`:
browsers block nothing and report what they would have blocked to `/api/csp-report`, which logs
one line per kind, with no personal data:

```
[csp] would block script-src-elem https://cdn.example.net on /dashboard
```

Only `object-src 'none'; base-uri 'self'; frame-ancestors 'none'` is enforced meanwhile.

### Switching it on (ops)

1. After this is deployed, use EisenQ normally for a day: sign in and out, the dashboard,
   Settings, the bell, the contact form, `/capture` from the extension, and connecting an AI app.
2. Search the Production logs for `[csp] would block`. Each line names a directive and a host.
   Anything EisenQ needs is a code change to `src/security-headers.js`, not a setting.
3. When the logs are clean, set `CSP_ENFORCE` to `true` in Vercel (Production), then redeploy:
   the headers are fixed at build time.
4. Afterwards, `[csp] blocked` lines show what the policy stopped. To go back, remove the
   variable and redeploy.
