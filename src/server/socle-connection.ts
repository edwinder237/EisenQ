import "server-only";
import { env } from "~/env";
import { refuseErased } from "~/server/account-erasure";
import { decrypt, encrypt } from "~/server/crypto";
import { userSettingsCollection } from "~/server/db";
import { mcpOrigin } from "~/server/mcp-settings";
import { socleApiUrlFrom } from "~/server/socle";
import { AVAILABILITY_SCOPES, EVENT_NAMES_SCOPE } from "~/server/socle-availability";
import {
  createSocleClient,
  type PendingSignIn,
  type SocleClient,
  type SocleFinishSignIn,
  type SocleSession,
  type SocleStartSignIn,
  type SocleTokenStore,
  type SocleTokens,
} from "~/vendor/socle-client";

// A person's connection to Socle, for Availability
// (docs/integrations/socle-availability.md). "Connect Socle" is a separate
// link to Socle's own sign-in, like connecting a Google account: EisenQ's
// login is its own Clerk and doesn't change.
//
// The sign-in (PKCE), the refresh and the retries are Socle's shared client
// (src/vendor/socle-client, a copy that is never edited here). This module
// gives it what an app must supply:
// - who is offered the beta: one EisenQ account, with their person ID in
//   Socle, both from server settings;
// - EisenQ's client on Socle's sign-in: its ID and secret, from server
//   settings. The secret goes to Socle's sign-in and nowhere else;
// - the person's tokens from Socle's sign-in, as one value encrypted at rest
//   with SETTINGS_ENCRYPTION_KEY (kept in Vercel and 1Password), read only
//   here, never sent to the browser and never logged. "Disconnect Socle"
//   deletes them, and so does deleting the account, with the rest of
//   userSettings;
// - a short lease, so two of EisenQ's servers never refresh the same tokens
//   at once: Socle's sign-in lets a refresh token work once, and using one
//   twice ends the connection.

const ACCOUNT_ID = /^user_[A-Za-z0-9]{1,64}$/;
const PERSON_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CLIENT_ID = /^[\x21-\x7E]{1,200}$/;
const TOKEN_MAX = 16_384;

export interface SocleOwner {
  accountId: string; // the one EisenQ account that is offered Availability
  personId: string; // their person ID in Socle's Availability
}

/** The beta's one person, or null when either setting is missing: nobody is offered it. */
export function socleOwnerFrom(source: {
  SOCLE_AVAILABILITY_ACCOUNT?: string;
  SOCLE_OWNER_PERSON_ID?: string;
}): SocleOwner | null {
  const accountId = source.SOCLE_AVAILABILITY_ACCOUNT?.trim() ?? "";
  const personId = source.SOCLE_OWNER_PERSON_ID?.trim() ?? "";
  if (!ACCOUNT_ID.test(accountId) || !PERSON_ID.test(personId)) return null;
  return { accountId, personId: personId.toLowerCase() };
}

/** The person's ID in Socle when this account is the one offered Availability; null for everyone else. */
export function soclePersonFor(
  userId: string,
  owner: SocleOwner | null = socleOwnerFrom(env),
): string | null {
  return owner && owner.accountId === userId ? owner.personId : null;
}

// ---- EisenQ's client on Socle's sign-in ----

export interface SocleSignInConfig {
  clientId: string;
  clientSecret: string;
  /** Exactly as registered with the client: Production's address only. */
  redirectUri: string;
  /** Socle's origin. */
  api: string;
}

/** The sign-in's settings, or null while the client's ID, its secret or Socle's address is missing: "Connect Socle" stays off. */
export function socleSignInFrom(source: {
  SOCLE_OAUTH_CLIENT_ID?: string;
  SOCLE_OAUTH_CLIENT_SECRET?: string;
  SOCLE_API_URL?: string;
  NODE_ENV?: string;
}): SocleSignInConfig | null {
  const clientId = source.SOCLE_OAUTH_CLIENT_ID?.trim() ?? "";
  const clientSecret = source.SOCLE_OAUTH_CLIENT_SECRET?.trim() ?? "";
  const apiUrl = socleApiUrlFrom(source);
  if (!CLIENT_ID.test(clientId) || !clientSecret || !apiUrl) return null;
  return {
    clientId,
    clientSecret,
    redirectUri: `${mcpOrigin()}/api/socle/callback`,
    api: new URL(apiUrl).origin,
  };
}

// One client per server and per set of settings: it reads the sign-in's
// endpoints once, and lets one refresh run at a time in this process.
let made: { config: SocleSignInConfig; client: SocleClient } | undefined;
function signIn(): SocleClient | null {
  const config = socleSignInFrom(env);
  if (!config) return null;
  const same =
    made &&
    made.config.clientId === config.clientId &&
    made.config.clientSecret === config.clientSecret &&
    made.config.redirectUri === config.redirectUri &&
    made.config.api === config.api;
  if (!same) {
    made = {
      config,
      client: createSocleClient({ ...config, scopes: [...AVAILABILITY_SCOPES, EVENT_NAMES_SCOPE, "offline_access"] }),
    };
  }
  return made!.client;
}

// ---- The tokens, encrypted at rest ----

function tokensFrom(value: unknown): SocleTokens | null {
  if (typeof value !== "object" || value === null) return null;
  const { accessToken, refreshToken, expiresAt, scopes } = value as Record<string, unknown>;
  const token = (text: unknown): text is string =>
    typeof text === "string" && text !== "" && text.length <= TOKEN_MAX && !/\s/.test(text);
  if (!token(accessToken)) return null;
  if (refreshToken !== undefined && !token(refreshToken)) return null;
  if (expiresAt !== undefined && (typeof expiresAt !== "number" || !Number.isFinite(expiresAt))) return null;
  if (!Array.isArray(scopes) || !scopes.every((scope) => typeof scope === "string" && scope.length <= 200)) return null;
  return {
    accessToken,
    ...(refreshToken === undefined ? {} : { refreshToken }),
    ...(expiresAt === undefined ? {} : { expiresAt }),
    scopes: scopes as string[],
  };
}

/** The tokens, or null: none saved, or a value that no longer decrypts (a rotated key). */
async function loadTokens(userId: string): Promise<SocleTokens | null> {
  const doc = await userSettingsCollection.findOne({ userId }, { projection: { socleTokensEnc: 1 } });
  if (!doc?.socleTokensEnc) return null;
  try {
    return tokensFrom(JSON.parse(decrypt(doc.socleTokensEnc)));
  } catch {
    return null;
  }
}

async function eraseTokens(userId: string): Promise<void> {
  await userSettingsCollection.updateOne(
    { userId },
    { $unset: { socleTokensEnc: "", socleRefreshingUntil: "" }, $set: { updatedAt: new Date() } },
  );
}

/**
 * Where the shared client keeps one person's tokens. `connecting`: the
 * sign-in's own save, which may be the account's first settings. A refresh's
 * save only replaces tokens that are still there, so it can't bring back a
 * connection that "Disconnect Socle" deleted in the meantime.
 */
function tokenStore(userId: string, connecting = false): SocleTokenStore {
  return {
    load: () => loadTokens(userId),
    async save(tokens) {
      if (tokens === null) return eraseTokens(userId);
      const checked = tokensFrom(tokens);
      if (!checked) throw new Error("Not Socle's tokens.");
      const $set = { socleTokensEnc: encrypt(JSON.stringify(checked)), updatedAt: new Date() };
      if (!connecting) {
        await userSettingsCollection.updateOne({ userId, socleTokensEnc: { $exists: true } }, { $set });
        return;
      }
      await refuseErased(userId);
      await userSettingsCollection.updateOne(
        { userId },
        { $set, $setOnInsert: { userId, createdAt: new Date() } },
        { upsert: true },
      );
    },
    exclusive: (work) => underLease(userId, work),
  };
}

// ---- One refresh at a time, across servers ----

const LEASE_MS = 30_000;
const LEASE_WAIT_MS = 250;
const LEASE_TRIES = 32; // 8 seconds

/** Thrown when another server held the refresh for too long: the call is tried again later. */
export class SocleRefreshBusy extends Error {
  override name = "SocleRefreshBusy";
  constructor() {
    super("Another refresh of these tokens is running.");
  }
}

/**
 * Runs a refresh while no other server refreshes this person's tokens. The
 * lease is a time on the person's settings, taken in one atomic update only
 * where none is running, and it ends by itself after 30 seconds if its
 * server died. A server that finds it taken waits a moment: the shared client
 * then reads the tokens again and uses the new ones without a refresh.
 */
async function underLease<T>(userId: string, work: () => Promise<T>): Promise<T> {
  let until = 0;
  for (let tries = 0; ; tries++) {
    const now = Date.now();
    until = now + LEASE_MS;
    const taken = await userSettingsCollection.updateOne(
      {
        userId,
        socleTokensEnc: { $exists: true },
        $or: [{ socleRefreshingUntil: { $exists: false } }, { socleRefreshingUntil: { $lt: now } }],
      },
      { $set: { socleRefreshingUntil: until } },
    );
    if (taken.modifiedCount === 1) break;
    // No tokens at all: nothing to guard, and the refresh will say so.
    if ((await loadTokens(userId)) === null) return work();
    if (tries >= LEASE_TRIES) throw new SocleRefreshBusy();
    await new Promise((done) => setTimeout(done, LEASE_WAIT_MS));
  }
  try {
    return await work();
  } finally {
    // Only this server's own lease.
    await userSettingsCollection.updateOne(
      { userId, socleRefreshingUntil: until },
      { $unset: { socleRefreshingUntil: "" } },
    );
  }
}

// ---- The sign-in's one-time values, between leaving and coming back ----

/**
 * The sign-in's state and verifier, sealed for a cookie only the server
 * reads: encrypted, and tied to the EisenQ account that started it. Used
 * once, within 10 minutes (the shared client checks the age).
 */
function sealPending(userId: string, pending: PendingSignIn): string {
  return encrypt(JSON.stringify({ userId, ...pending }));
}

function openPending(userId: string, sealed: string | undefined): PendingSignIn | null {
  if (!sealed || sealed.length > 2048) return null;
  try {
    const value = JSON.parse(decrypt(sealed)) as Record<string, unknown>;
    if (value.userId !== userId) return null;
    const { state, codeVerifier, startedAt } = value;
    if (typeof state !== "string" || typeof codeVerifier !== "string" || typeof startedAt !== "number") return null;
    return { state, codeVerifier, startedAt };
  } catch {
    return null;
  }
}

/**
 * Revokes a refresh token EisenQ no longer keeps, as the shared client's
 * sign-out does: over tokens held in memory only, so the saved ones aren't
 * touched. Whether Socle's sign-in confirmed it.
 */
async function revokeReplaced(client: SocleClient, tokens: SocleTokens): Promise<boolean> {
  let held: SocleTokens | null = tokens;
  try {
    const { revoked } = await client
      .forPerson({
        load: async () => held,
        save: async (next) => {
          held = next;
        },
      })
      .signOut();
    return revoked;
  } catch {
    return false;
  }
}

export type SocleSignInStart =
  | Exclude<SocleStartSignIn, { kind: "ready" }>
  | { kind: "ready"; url: string; sealed: string };

export const socleConnection = {
  /** Whether "Connect Socle" can work: EisenQ's client on Socle's sign-in is set up. */
  ready(): boolean {
    return signIn() !== null;
  },

  /** Whether the person's tokens are saved. */
  async connected(userId: string): Promise<boolean> {
    return (await loadTokens(userId)) !== null;
  },

  /**
   * Whether the person's saved tokens carry a scope, as Socle's sign-in
   * granted it. Tokens from before EisenQ asked for a scope don't: the person
   * signs in to Socle once more to get it.
   */
  async granted(userId: string, scope: string): Promise<boolean> {
    return (await loadTokens(userId))?.scopes.includes(scope) ?? false;
  },

  /** The person's calls to Socle, with their own tokens; null while the sign-in isn't set up. */
  session(userId: string): SocleSession | null {
    return signIn()?.forPerson(tokenStore(userId)) ?? null;
  },

  /** "Connect Socle": Socle's sign-in address, and the sealed values to keep until the person comes back. */
  async start(userId: string): Promise<SocleSignInStart | null> {
    const client = signIn();
    if (!client) return null;
    const started = await client.startSignIn();
    if (started.kind !== "ready") return started;
    return { kind: "ready", url: started.url, sealed: sealPending(userId, started.pending) };
  },

  /**
   * The return from Socle's sign-in: checks it against the sealed values,
   * swaps the code for tokens and saves them. `callback` is the return's
   * address or its query, which holds a one-time code: never logged.
   */
  async finish(
    userId: string,
    callback: URL | URLSearchParams,
    sealed: string | undefined,
  ): Promise<(SocleFinishSignIn & { replacedRevoked?: boolean }) | null> {
    const client = signIn();
    if (!client) return null;
    const pending = openPending(userId, sealed);
    if (!pending) return { kind: "auth-failed", step: "callback", reason: "invalid-callback" };
    const before = await loadTokens(userId);
    const finished = await client.finishSignIn(callback, pending, tokenStore(userId, true));
    if (finished.kind !== "signed-in") return finished;
    // A sign-in while connected ("Allow event names") replaces the tokens.
    // The refresh token it replaced would stay usable at Socle's sign-in, so
    // it's revoked there, once the new tokens are saved. If the revoke fails,
    // the new tokens stay, and the caller logs the outcome only.
    const replaced = before?.refreshToken;
    if (!replaced || (await loadTokens(userId))?.refreshToken === replaced) return finished;
    return { ...finished, replacedRevoked: await revokeReplaced(client, before) };
  },

  /** Deletes the tokens from EisenQ, when Socle's sign-in can't be told (it isn't set up). */
  async forget(userId: string): Promise<void> {
    await eraseTokens(userId);
  },
};
