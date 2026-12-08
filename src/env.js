import { createEnv } from "@t3-oss/env-nextjs";
import { z } from "zod";

// Every environment variable EisenQ reads, checked when the app builds and
// starts. Code reads them through `env`; a NEXT_PUBLIC_ value read straight
// from process.env (Next inlines it) is still listed here.
// src/leftovers.test.ts fails on a variable read anywhere but here.
export const env = createEnv({
  server: {
    DATABASE_URL: z.string().url(),
    SETTINGS_ENCRYPTION_KEY: z
      .string()
      .regex(/^[0-9a-fA-F]{64}$/, "SETTINGS_ENCRYPTION_KEY must be 64 hex chars (32 bytes)"),
    NODE_ENV: z
      .enum(["development", "test", "production"])
      .default("development"),
    // The daily notifications email, sent through Socle
    // (docs/notifications/README.md). All optional: Production sets them,
    // Preview and local builds don't, and without them nothing is emailed.
    // SOCLE_API_URL must be https (http://localhost only in development):
    // socleConfigFrom() in src/server/socle.ts turns notifications off otherwise.
    SOCLE_API_URL: z.string().url().optional(),
    SOCLE_API_KEY: z.string().optional(),
    // Socle's Availability (docs/integrations/socle-availability.md): the
    // adapter name EisenQ sends when it registers a calendar source. The one
    // place that name is written. If Socle changes how it reads calendars,
    // only this value changes: set the variable, or change the default here.
    SOCLE_CALENDAR_ADAPTER: z
      .string()
      .regex(/^[a-z][a-z0-9_-]{0,31}$/, "SOCLE_CALENDAR_ADAPTER must be a short lowercase word")
      .default("nylas"),
    // Availability's beta, for one person (the same document). Both must be
    // set, or nobody is offered it. SOCLE_AVAILABILITY_ACCOUNT: the one
    // EisenQ account that sees it, as its Clerk user ID. SOCLE_OWNER_PERSON_ID:
    // that person's ID in Socle's Availability, which is their Contacts person
    // ID, typed in by hand: EisenQ has no access to Contacts. Neither is a
    // secret, and neither is ever written in the repository, a test or a log.
    SOCLE_AVAILABILITY_ACCOUNT: z
      .string()
      .regex(/^user_[A-Za-z0-9]{1,64}$/, "SOCLE_AVAILABILITY_ACCOUNT must be a Clerk user ID")
      .optional(),
    SOCLE_OWNER_PERSON_ID: z
      .string()
      .regex(/^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/, "SOCLE_OWNER_PERSON_ID must be a UUID")
      .optional(),
    // EisenQ's own client on Socle's sign-in, for "Connect Socle". The ID is
    // public. The secret is a secret: Vercel (Production, Sensitive) and
    // 1Password only. It goes to Socle's sign-in and nowhere else. Either
    // unset: "Connect Socle" stays off.
    SOCLE_OAUTH_CLIENT_ID: z.string().regex(/^[\x21-\x7E]{1,200}$/, "SOCLE_OAUTH_CLIENT_ID must be the client's ID").optional(),
    SOCLE_OAUTH_CLIENT_SECRET: z.string().min(1).optional(),
    CRON_SECRET: z.string().optional(),
    // The signing secret of EisenQ's Clerk webhook for "user.deleted"
    // (POST /api/webhooks/clerk). Optional: without it the route answers 404.
    CLERK_WEBHOOK_SIGNING_SECRET: z.string().optional(),
    // "1" lets the missed-event backstop erase an account Clerk no longer has
    // (src/server/account-backstop.ts, docs/account-deletion.md). Unset or
    // "0", it only marks such accounts and logs counts: ops sets it once the
    // database's user IDs have been compared with Clerk's. Clerk's own
    // user.deleted event erases at once either way.
    ACCOUNT_BACKSTOP_ERASE: z.enum(["0", "1"]).optional(),
    // The contact form's Cloudflare Turnstile check (src/lib/turnstile.ts).
    // Without it the form is refused, except on `pnpm dev`.
    TURNSTILE_SECRET_KEY: z.string().optional(),
    // "true" enforces the Content Security Policy; otherwise it is only
    // reported (src/security-headers.js, docs/security-headers.md). Read at
    // build time: redeploy after changing it.
    CSP_ENFORCE: z.enum(["true", "false"]).optional(),
    // AI connectors (docs/integrations/mcp.md). All optional and unset by
    // default. MCP_ORIGIN: the site address they use, without a path; unset
    // means https://www.eisenq.app (src/server/mcp-settings.ts).
    // MCP_NO_AUDIENCE_CLIENT_IDS: the OAuth client IDs, comma separated,
    // whose tokens may come without an audience (Muse's, for one); unset,
    // such tokens are accepted and logged. MCP_REQUIRED_SCOPE: a scope every
    // connector token must carry, once one is set up in Clerk.
    MCP_ORIGIN: z.string().url().startsWith("https://").optional(),
    MCP_NO_AUDIENCE_CLIENT_IDS: z.string().optional(),
    MCP_REQUIRED_SCOPE: z
      .string()
      .regex(/^[\x21\x23-\x5B\x5D-\x7E]+$/, "MCP_REQUIRED_SCOPE must be one OAuth scope, with no spaces or quotes")
      .optional(),
  },

  // Public values, inlined into the browser bundle at build time.
  client: {
    // Clerk's publishable key. Clerk reads it itself; the CSP reads its
    // Frontend API host from it (src/security-headers.js).
    NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: z.string().regex(/^pk_(test|live)_/).optional(),
    // The contact form's Turnstile widget. Without it the form shows no check.
    NEXT_PUBLIC_TURNSTILE_SITE_KEY: z.string().optional(),
    // "off" turns notifications off for the whole build; "mock" works on
    // `pnpm dev` only (src/lib/notifications/client.ts). Unset: live.
    NEXT_PUBLIC_NOTIFICATIONS_MODE: z.enum(["live", "off", "mock"]).optional(),
    // /privacy (src/lib/privacy-notice.ts): published only with a contact
    // address; the person in charge's name is optional.
    NEXT_PUBLIC_PRIVACY_CONTACT: z.string().optional(),
    NEXT_PUBLIC_PRIVACY_OFFICER: z.string().optional(),
  },

  // Listed one by one: Next only inlines process.env.NAME written out in full.
  runtimeEnv: {
    DATABASE_URL: process.env.DATABASE_URL,
    SETTINGS_ENCRYPTION_KEY: process.env.SETTINGS_ENCRYPTION_KEY,
    NODE_ENV: process.env.NODE_ENV,
    SOCLE_API_URL: process.env.SOCLE_API_URL,
    SOCLE_API_KEY: process.env.SOCLE_API_KEY,
    SOCLE_CALENDAR_ADAPTER: process.env.SOCLE_CALENDAR_ADAPTER,
    SOCLE_AVAILABILITY_ACCOUNT: process.env.SOCLE_AVAILABILITY_ACCOUNT,
    SOCLE_OWNER_PERSON_ID: process.env.SOCLE_OWNER_PERSON_ID,
    SOCLE_OAUTH_CLIENT_ID: process.env.SOCLE_OAUTH_CLIENT_ID,
    SOCLE_OAUTH_CLIENT_SECRET: process.env.SOCLE_OAUTH_CLIENT_SECRET,
    CRON_SECRET: process.env.CRON_SECRET,
    CLERK_WEBHOOK_SIGNING_SECRET: process.env.CLERK_WEBHOOK_SIGNING_SECRET,
    ACCOUNT_BACKSTOP_ERASE: process.env.ACCOUNT_BACKSTOP_ERASE,
    TURNSTILE_SECRET_KEY: process.env.TURNSTILE_SECRET_KEY,
    CSP_ENFORCE: process.env.CSP_ENFORCE,
    MCP_ORIGIN: process.env.MCP_ORIGIN,
    MCP_NO_AUDIENCE_CLIENT_IDS: process.env.MCP_NO_AUDIENCE_CLIENT_IDS,
    MCP_REQUIRED_SCOPE: process.env.MCP_REQUIRED_SCOPE,
    NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY,
    NEXT_PUBLIC_TURNSTILE_SITE_KEY: process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY,
    NEXT_PUBLIC_NOTIFICATIONS_MODE: process.env.NEXT_PUBLIC_NOTIFICATIONS_MODE,
    NEXT_PUBLIC_PRIVACY_CONTACT: process.env.NEXT_PUBLIC_PRIVACY_CONTACT,
    NEXT_PUBLIC_PRIVACY_OFFICER: process.env.NEXT_PUBLIC_PRIVACY_OFFICER,
  },
  // Tests and placeholder builds skip the checks (SKIP_ENV_VALIDATION=1).
  skipValidation: !!process.env.SKIP_ENV_VALIDATION,
  // An empty value counts as unset.
  emptyStringAsUndefined: true,
});
