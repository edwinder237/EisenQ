import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { vi } from "vitest";
import { encrypt } from "~/server/crypto";
import { userSettingsCollection } from "~/test/fake-db";

// Socle and its sign-in server, faked, for the tests of "Connect Socle" and
// Availability. No network: the test setup's fetch is replaced by one that
// answers from the recordings (src/test/recordings/socle-availability) and
// from a made-up sign-in server. Every value here is made up.

export const SOCLE = "https://socle.test";
/** The shared client's default sign-in server. Its name only: nothing is sent to it. */
export const SIGN_IN = "https://clerk.socle-services.app";
export const TOKEN_ENDPOINT = `${SIGN_IN}/oauth/token`;
export const REVOKE_ENDPOINT = `${SIGN_IN}/oauth/token/revoke`;

// The guide's own example ID, and tokens in the right shapes.
export const PERSON = "3f2a1b0c-9d8e-4f7a-8b6c-5d4e3f2a1b0c";
export const PEOPLE = `/v1/availability/people/${PERSON}`;
export const REQUEST_ID = "7900067e-3fbe-4bd7-8b2b-f7ac13e48b72";
export const ACCESS = "made-up-header.made-up-payload.made-up-signature";
export const REFRESH = "made-up-refresh-token-0000000000000000";
export const NEW_ACCESS = "newer-header.newer-payload.newer-signature";
export const NEW_REFRESH = "made-up-refresh-token-1111111111111111";
export const CLIENT_ID = "made-up-client-id";
export const CLIENT_SECRET = "made-up-client-secret";
const SCOPES = ["availability:read", "availability:write", "availability:calendars", "offline_access"];
/** The scopes of tokens from a sign-in after EisenQ asked for event names too. */
export const SCOPES_WITH_NAMES = [...SCOPES, "availability:event-titles"];

/** The settings a test's ~/env needs for the sign-in and for Socle. */
export const socleEnv = () => ({
  SETTINGS_ENCRYPTION_KEY: "0".repeat(64),
  SOCLE_API_URL: SOCLE as string | undefined,
  SOCLE_CALENDAR_ADAPTER: "adapter-from-the-setting" as string | undefined,
  SOCLE_OAUTH_CLIENT_ID: CLIENT_ID as string | undefined,
  SOCLE_OAUTH_CLIENT_SECRET: CLIENT_SECRET as string | undefined,
  SOCLE_AVAILABILITY_ACCOUNT: undefined as string | undefined,
  SOCLE_OWNER_PERSON_ID: undefined as string | undefined,
  MCP_ORIGIN: undefined as string | undefined,
  NODE_ENV: "test" as string | undefined,
});

const RECORDINGS = join(dirname(fileURLToPath(import.meta.url)), "recordings/socle-availability");

export function recorded(name: string): Response {
  const { status, headers, body, raw } = JSON.parse(readFileSync(join(RECORDINGS, `${name}.json`), "utf8")) as {
    status: number;
    headers: Record<string, string>;
    body?: unknown;
    raw?: string;
  };
  return new Response(raw ?? (body === undefined ? null : JSON.stringify(body)), { status, headers });
}

export const noContent = () => new Response(null, { status: 204 });
export const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/** What the sign-in server answers a code or a refresh token with. */
export const newTokens = (access = NEW_ACCESS, refresh = NEW_REFRESH) =>
  json({ access_token: access, refresh_token: refresh, token_type: "Bearer", expires_in: 86_400, scope: SCOPES.join(" ") });

type Answer = string | (() => Response | Promise<Response>);

export interface FakeSocle {
  /** Calls to Socle, in order: "METHOD /path", the token sent, the JSON body. */
  calls: { key: string; authorization: string | null; body: unknown }[];
  keys(): string[];
  /** Forms sent to the sign-in server's token endpoint. */
  tokenCalls: { form: URLSearchParams; authorization: string | null }[];
  /** Tokens sent to its revocation endpoint. */
  revoked: string[];
}

/**
 * Replaces fetch for a test. `answers`: what Socle answers each "METHOD
 * /path", as a recording's name or a function; any other call to Socle fails
 * the test. `token`: what the sign-in server's token endpoint answers (by
 * default, new tokens). `revoke`: what its revocation endpoint answers (by
 * default, 200).
 */
export function fakeSocle(
  answers: Record<string, Answer> = {},
  options: { token?: (form: URLSearchParams) => Response | Promise<Response>; revoke?: () => Response | Promise<Response> } = {},
): FakeSocle {
  const fake: FakeSocle = { calls: [], keys: () => fake.calls.map((call) => call.key), tokenCalls: [], revoked: [] };
  vi.mocked(fetch).mockImplementation(async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input.toString());
    const headers = new Headers(init?.headers);
    const authorization = headers.get("authorization");
    if (url.origin === SIGN_IN) {
      if (url.pathname === "/.well-known/oauth-authorization-server")
        return json({
          issuer: SIGN_IN,
          authorization_endpoint: `${SIGN_IN}/oauth/authorize`,
          token_endpoint: TOKEN_ENDPOINT,
          revocation_endpoint: REVOKE_ENDPOINT,
          code_challenge_methods_supported: ["S256"],
          token_endpoint_auth_methods_supported: ["client_secret_basic", "client_secret_post"],
        });
      const form = new URLSearchParams(init?.body as string);
      if (url.href === TOKEN_ENDPOINT) {
        fake.tokenCalls.push({ form, authorization });
        return options.token ? options.token(form) : newTokens();
      }
      if (url.href === REVOKE_ENDPOINT) {
        fake.revoked.push(form.get("token") ?? "");
        return options.revoke ? options.revoke() : new Response(null, { status: 200 });
      }
      throw new Error(`The test's sign-in server has no ${url.pathname}`);
    }
    if (url.origin !== SOCLE) throw new Error(`Unexpected network call in a test: ${url.origin}`);
    const key = `${init?.method} ${url.pathname}`;
    fake.calls.push({ key, authorization, body: init?.body ? (JSON.parse(init.body as string) as unknown) : undefined });
    const next = answers[key];
    if (next === undefined) throw new Error(`A call to Socle the test didn't expect: ${key}`);
    return typeof next === "string" ? recorded(next) : next();
  });
  return fake;
}

/** Saves tokens for a person as a finished "Connect Socle" leaves them: one encrypted value. By default, good for a day. */
export async function seedSocleTokens(
  userId: string,
  tokens: { accessToken?: string; refreshToken?: string | null; expiresAt?: number | null; scopes?: string[] } = {},
) {
  const value = {
    accessToken: tokens.accessToken ?? ACCESS,
    ...(tokens.refreshToken === null ? {} : { refreshToken: tokens.refreshToken ?? REFRESH }),
    ...(tokens.expiresAt === null ? {} : { expiresAt: tokens.expiresAt ?? Date.now() + 86_400_000 }),
    scopes: tokens.scopes ?? SCOPES,
  };
  await userSettingsCollection.updateOne(
    { userId },
    { $set: { socleTokensEnc: encrypt(JSON.stringify(value)) }, $setOnInsert: { userId } },
    { upsert: true },
  );
}
