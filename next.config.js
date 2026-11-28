/**
 * Run `build` or `dev` with `SKIP_ENV_VALIDATION` to skip env validation. This is especially useful
 * for Docker builds.
 */
import { env } from "./src/env.js";
import { securityHeaders } from "./src/security-headers.js";

/** @type {import("next").NextConfig} */
const config = {
  // Prevent Turbopack/webpack from bundling node-ical (uses Node.js native APIs)
  serverExternalPackages: ["node-ical"],

  // Disable source maps in production to avoid exposing code
  productionBrowserSourceMaps: false,

  // Security headers, with the Content Security Policy (src/security-headers.js).
  async headers() {
    return [
      {
        source: "/:path*",
        headers: securityHeaders({
          clerkPublishableKey: env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY,
          enforce: env.CSP_ENFORCE === "true",
          dev: env.NODE_ENV === "development",
        }),
      },
    ];
  },
};

export default config;
