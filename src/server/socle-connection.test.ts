import { beforeEach, describe, expect, it, vi } from "vitest";
import { eraseAccount } from "~/server/account-erasure";
import { decrypt } from "~/server/crypto";
import { SOCLE_SIGN_IN_READY, socleAccess, socleConnection, socleOwnerFrom, soclePersonFor } from "~/server/socle-connection";
import { resetFakeDb, userSettingsCollection } from "~/test/fake-db";
import { OTHER, OWNER, seedSettings } from "~/test/helpers";
import { appSources } from "~/test/source-scan";

// The person's connection to Socle: who is offered the beta, and their
// refresh token, encrypted at rest. Every value here is made up.

const testEnv = vi.hoisted(() => ({
  SETTINGS_ENCRYPTION_KEY: "0".repeat(64),
  SOCLE_AVAILABILITY_ACCOUNT: undefined as string | undefined,
  SOCLE_OWNER_PERSON_ID: undefined as string | undefined,
}));

vi.mock("~/server/db", () => import("~/test/fake-db"));
vi.mock("~/env", () => ({ env: testEnv }));

// The guide's own example ID, and a made-up token.
const PERSON = "3f2a1b0c-9d8e-4f7a-8b6c-5d4e3f2a1b0c";
const REFRESH = "made-up-refresh-token-0000000000000000";

const saved = async (userId = OWNER) => (await userSettingsCollection.findOne({ userId })) as Record<string, unknown> | null;

beforeEach(() => {
  resetFakeDb();
  Object.assign(testEnv, { SOCLE_AVAILABILITY_ACCOUNT: undefined, SOCLE_OWNER_PERSON_ID: undefined });
});

describe("who is offered the beta", () => {
  it("is nobody unless both settings are set and well formed", () => {
    expect(socleOwnerFrom({})).toBeNull();
    expect(socleOwnerFrom({ SOCLE_AVAILABILITY_ACCOUNT: OWNER })).toBeNull();
    expect(socleOwnerFrom({ SOCLE_OWNER_PERSON_ID: PERSON })).toBeNull();
    expect(socleOwnerFrom({ SOCLE_AVAILABILITY_ACCOUNT: "someone@example.com", SOCLE_OWNER_PERSON_ID: PERSON })).toBeNull();
    expect(socleOwnerFrom({ SOCLE_AVAILABILITY_ACCOUNT: OWNER, SOCLE_OWNER_PERSON_ID: "not-a-uuid" })).toBeNull();
    expect(socleOwnerFrom({ SOCLE_AVAILABILITY_ACCOUNT: OWNER, SOCLE_OWNER_PERSON_ID: PERSON.toUpperCase() })).toEqual({
      accountId: OWNER,
      personId: PERSON,
    });
  });

  it("is one account: everyone else gets no person ID", () => {
    Object.assign(testEnv, { SOCLE_AVAILABILITY_ACCOUNT: OWNER, SOCLE_OWNER_PERSON_ID: PERSON });
    expect(soclePersonFor(OWNER)).toBe(PERSON);
    expect(soclePersonFor(OTHER)).toBeNull();
    testEnv.SOCLE_OWNER_PERSON_ID = undefined;
    expect(soclePersonFor(OWNER)).toBeNull();
  });
});

describe("the refresh token", () => {
  it("is stored encrypted, never as it is", async () => {
    await seedSettings(OWNER);
    await socleConnection.save(OWNER, REFRESH);
    const doc = (await saved())!;
    expect(JSON.stringify(doc)).not.toContain(REFRESH);
    expect(decrypt(doc.socleRefreshTokenEnc as string)).toBe(REFRESH);
    expect(await socleConnection.refreshToken(OWNER)).toBe(REFRESH);
    expect(await socleConnection.connected(OWNER)).toBe(true);
  });

  it("replaces the one before it, and is each person's own", async () => {
    await socleConnection.save(OWNER, REFRESH);
    await socleConnection.save(OWNER, "made-up-newer-refresh-token-1111");
    expect(await socleConnection.refreshToken(OWNER)).toBe("made-up-newer-refresh-token-1111");
    expect(await socleConnection.refreshToken(OTHER)).toBeNull();
    expect(await socleConnection.connected(OTHER)).toBe(false);
  });

  it("refuses what isn't a token", async () => {
    await expect(socleConnection.save(OWNER, "")).rejects.toThrow();
    await expect(socleConnection.save(OWNER, "two words")).rejects.toThrow();
    await expect(socleConnection.save(OWNER, "x".repeat(5000))).rejects.toThrow();
    expect(await saved()).toBeNull();
  });

  it("reads as not connected when it no longer decrypts", async () => {
    await seedSettings(OWNER, { socleRefreshTokenEnc: "not:a:ciphertext" });
    expect(await socleConnection.refreshToken(OWNER)).toBeNull();
    expect(await socleConnection.connected(OWNER)).toBe(false);
  });

  it("is deleted by Disconnect Socle, and nothing else is", async () => {
    await seedSettings(OWNER, { geminiApiKeyEnc: "kept" });
    await socleConnection.save(OWNER, REFRESH);
    await socleConnection.remove(OWNER);
    const doc = (await saved())!;
    expect(doc).not.toHaveProperty("socleRefreshTokenEnc");
    expect(doc.geminiApiKeyEnc).toBe("kept");
    expect(await socleConnection.connected(OWNER)).toBe(false);
    // Again changes nothing, and makes no document for someone who has none.
    await socleConnection.remove(OTHER);
    expect(await saved(OTHER)).toBeNull();
  });

  it("goes with the account when it's deleted, and can't be saved for a deleted account", async () => {
    await socleConnection.save(OWNER, REFRESH);
    await eraseAccount(OWNER, null);
    expect(await saved()).toBeNull();
    await expect(socleConnection.save(OWNER, REFRESH)).rejects.toThrow("This account was deleted.");
    expect(await saved()).toBeNull();
  });
});

describe("the access token", () => {
  it("is refused without a saved token", async () => {
    expect(await socleAccess(OWNER)).toEqual({ kind: "not-connected" });
  });

  it("can't be made until Socle's shared client brings the refresh", async () => {
    expect(SOCLE_SIGN_IN_READY).toBe(false);
    await socleConnection.save(OWNER, REFRESH);
    expect(await socleAccess(OWNER)).toEqual({ kind: "sign-in-not-ready" });
  });
});

describe("the rules, in the code", () => {
  it("never logs, and only this module reads or writes the token", () => {
    const sources = appSources();
    const connection = sources.find((s) => s.file === "server/socle-connection.ts")!;
    expect(connection.text).not.toMatch(/console\./);
    // The settings route only tells whether one is saved.
    const touching = sources.filter((s) => s.text.includes("socleRefreshTokenEnc")).map((s) => s.file).sort();
    expect(touching).toEqual(["app/api/settings/route.ts", "server/db/schema.ts", "server/socle-connection.ts"]);
    const settings = sources.find((s) => s.file === "app/api/settings/route.ts")!;
    expect(settings.text.match(/socleRefreshTokenEnc/g)).toHaveLength(1);
    expect(settings.text).toContain("connected: !!doc?.socleRefreshTokenEnc");
  });

  it("keeps the token and the person's ID out of the browser's code", () => {
    const client = appSources().filter((s) => /^["']use client["']/.test(s.text.trimStart()));
    for (const { file, text } of client) {
      expect(text, file).not.toMatch(/socleRefreshToken|SOCLE_OWNER_PERSON_ID|socle-connection/);
    }
  });
});
