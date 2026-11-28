import { createEnv } from "@t3-oss/env-nextjs";
import { z } from "zod";

export const env = createEnv({
  /**
   * Specify your server-side environment variables schema here. This way you can ensure the app
   * isn't built with invalid env vars.
   */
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
    CRON_SECRET: z.string().optional(),
    // The signing secret of EisenQ's Clerk webhook for "user.deleted"
    // (POST /api/webhooks/clerk). Optional: without it the route answers 404.
    CLERK_WEBHOOK_SIGNING_SECRET: z.string().optional(),
    // AI connectors (src/server/mcp-auth.ts). Both optional and unset by
    // default. MCP_NO_AUDIENCE_CLIENT_IDS: the OAuth client IDs, comma
    // separated, whose tokens may come without an audience (Muse's, for one).
    // Unset, such tokens are accepted and logged. MCP_REQUIRED_SCOPE: a scope
    // every connector token must carry, once one is set up in Clerk.
    // "true" enforces the Content Security Policy; otherwise it is only
    // reported (src/security-headers.js). Read at build time: redeploy after
    // changing it.
    CSP_ENFORCE: z.enum(["true", "false"]).optional(),
    // The site address AI connectors use, without a path. Optional: unset
    // means https://www.eisenq.app (src/server/mcp-settings.ts).
    MCP_ORIGIN: z.string().url().startsWith("https://").optional(),
    MCP_NO_AUDIENCE_CLIENT_IDS: z.string().optional(),
    MCP_REQUIRED_SCOPE: z
      .string()
      .regex(/^[\x21\x23-\x5B\x5D-\x7E]+$/, "MCP_REQUIRED_SCOPE must be one OAuth scope, with no spaces or quotes")
      .optional(),
  },

  /**
   * Specify your client-side environment variables schema here. This way you can ensure the app
   * isn't built with invalid env vars. To expose them to the client, prefix them with
   * `NEXT_PUBLIC_`.
   */
  client: {
    // Clerk's publishable key. Clerk reads it itself; the CSP reads its
    // Frontend API host from it (src/security-headers.js).
    NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: z.string().regex(/^pk_(test|live)_/).optional(),
  },

  /**
   * You can't destruct `process.env` as a regular object in the Next.js edge runtimes (e.g.
   * middlewares) or client-side so we need to destruct manually.
   */
  runtimeEnv: {
    DATABASE_URL: process.env.DATABASE_URL,
    SETTINGS_ENCRYPTION_KEY: process.env.SETTINGS_ENCRYPTION_KEY,
    NODE_ENV: process.env.NODE_ENV,
    SOCLE_API_URL: process.env.SOCLE_API_URL,
    SOCLE_API_KEY: process.env.SOCLE_API_KEY,
    CRON_SECRET: process.env.CRON_SECRET,
    CLERK_WEBHOOK_SIGNING_SECRET: process.env.CLERK_WEBHOOK_SIGNING_SECRET,
    CSP_ENFORCE: process.env.CSP_ENFORCE,
    MCP_ORIGIN: process.env.MCP_ORIGIN,
    MCP_NO_AUDIENCE_CLIENT_IDS: process.env.MCP_NO_AUDIENCE_CLIENT_IDS,
    MCP_REQUIRED_SCOPE: process.env.MCP_REQUIRED_SCOPE,
    NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY,
  },
  /**
   * Run `build` or `dev` with `SKIP_ENV_VALIDATION` to skip env validation. This is especially
   * useful for Docker builds.
   */
  skipValidation: !!process.env.SKIP_ENV_VALIDATION,
  /**
   * Makes it so that empty strings are treated as undefined. `SOME_VAR: z.string()` and
   * `SOME_VAR=''` will throw an error.
   */
  emptyStringAsUndefined: true,
});
