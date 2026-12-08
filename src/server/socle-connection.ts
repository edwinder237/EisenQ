import "server-only";
import { env } from "~/env";
import { refuseErased } from "~/server/account-erasure";
import { decrypt, encrypt } from "~/server/crypto";
import { userSettingsCollection } from "~/server/db";

// A person's connection to Socle, for Availability
// (docs/integrations/socle-availability.md). "Connect Socle" is a separate
// link to Socle's own sign-in, like connecting a Google account: EisenQ's
// login is its own Clerk and doesn't change.
//
// What this module holds:
// - who is offered the beta: one EisenQ account, with their person ID in
//   Socle, both from server settings;
// - the person's refresh token from Socle's sign-in, encrypted at rest with
//   SETTINGS_ENCRYPTION_KEY (kept in Vercel and 1Password), read only here,
//   never sent to the browser and never logged. "Disconnect Socle" deletes
//   it, and so does deleting the account, with the rest of userSettings;
// - the access token for a call.
//
// WAITS FOR SOCLE'S SHARED CLIENT (edwinder237/socle, packages/socle-client):
// the sign-in (PKCE, the code for tokens) and the refresh aren't built here.
// Until that package is merged, nothing saves a token in the app, and
// socleAccess() can't make an access token. The two places that change are
// marked below.

/** Whether the sign-in and the refresh exist yet. Set to true by the change that brings in the shared client. */
export const SOCLE_SIGN_IN_READY = false as boolean;

const ACCOUNT_ID = /^user_[A-Za-z0-9]{1,64}$/;
const PERSON_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TOKEN_MAX = 4096;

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

/**
 * The refresh token, encrypted at rest. `save` is called by the sign-in's
 * return and by a refresh that Socle answers with a new token; nothing in the
 * app calls it until the shared client is in.
 */
export const socleConnection = {
  /** Stores the token, encrypted, in place of any before it. */
  async save(userId: string, refreshToken: string): Promise<void> {
    if (!refreshToken || refreshToken.length > TOKEN_MAX || /\s/.test(refreshToken))
      throw new Error("Not a refresh token.");
    await refuseErased(userId);
    await userSettingsCollection.updateOne(
      { userId },
      {
        $set: { socleRefreshTokenEnc: encrypt(refreshToken), updatedAt: new Date() },
        $setOnInsert: { userId, createdAt: new Date() },
      },
      { upsert: true },
    );
  },

  /** The token, or null: none saved, or one that no longer decrypts (a rotated key). */
  async refreshToken(userId: string): Promise<string | null> {
    const doc = await userSettingsCollection.findOne(
      { userId },
      { projection: { socleRefreshTokenEnc: 1 } },
    );
    if (!doc?.socleRefreshTokenEnc) return null;
    try {
      return decrypt(doc.socleRefreshTokenEnc);
    } catch {
      return null;
    }
  },

  /** Whether a usable token is saved. */
  async connected(userId: string): Promise<boolean> {
    return (await this.refreshToken(userId)) !== null;
  },

  /** "Disconnect Socle": deletes the token. Nothing in Socle changes. */
  async remove(userId: string): Promise<void> {
    await userSettingsCollection.updateOne(
      { userId },
      { $unset: { socleRefreshTokenEnc: "" }, $set: { updatedAt: new Date() } },
    );
  },
};

export type SocleAccess =
  | { kind: "ok"; accessToken: string }
  // No token saved: the person hasn't connected Socle, or disconnected it.
  | { kind: "not-connected" }
  // A token is saved, and the refresh isn't built yet.
  | { kind: "sign-in-not-ready" };

/**
 * An access token for one call to Socle, made from the saved refresh token.
 * Kept in memory for the call and nowhere else.
 */
export async function socleAccess(userId: string): Promise<SocleAccess> {
  const refreshToken = await socleConnection.refreshToken(userId);
  if (!refreshToken) return { kind: "not-connected" };
  // WAITS FOR SOCLE'S SHARED CLIENT: its refresh goes here. It swaps the
  // refresh token for an access token, and saves the new refresh token when
  // Socle sends one (socleConnection.save).
  return { kind: "sign-in-not-ready" };
}
