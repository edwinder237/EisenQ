import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eraseAccount } from "~/server/account-erasure";
import { decrypt, encrypt } from "~/server/crypto";
import { SocleRefreshBusy, socleConnection, socleOwnerFrom, soclePersonFor, socleSignInFrom } from "~/server/socle-connection";
import { resetFakeDb, userSettingsCollection } from "~/test/fake-db";
import {
  ACCESS,
  CLIENT_ID,
  CLIENT_SECRET,
  NEW_ACCESS,
  NEW_REFRESH,
  PERSON,
  REFRESH,
  SIGN_IN,
  SOCLE,
  fakeSocle,
  json,
  newTokens,
  seedSocleTokens,
  socleEnv,
} from "~/test/fake-socle-availability";
import type * as FakeSocle from "~/test/fake-socle-availability";
import { OTHER, OWNER, seedSettings } from "~/test/helpers";
import { appSources } from "~/test/source-scan";

// The person's connection to Socle: who is offered the beta, EisenQ's client
// on Socle's sign-in, and their tokens, encrypted at rest. The sign-in and the
// refresh are Socle's shared client, run here against a made-up sign-in
// server. Every value is made up.

const testEnv = vi.hoisted(() => ({}) as ReturnType<typeof FakeSocle.socleEnv>);

vi.mock("~/server/db", () => import("~/test/fake-db"));
vi.mock("~/env", () => ({ env: testEnv }));

type Doc = Record<string, unknown>;
const saved = async (userId = OWNER) => (await userSettingsCollection.findOne({ userId })) as Doc | null;
const savedTokens = async (userId = OWNER) => {
  const doc = await saved(userId);
  return doc?.socleTokensEnc ? (JSON.parse(decrypt(doc.socleTokensEnc as string)) as Doc) : null;
};
const whoami = { method: "GET", path: "/v1/system/whoami" } as const;

/** Goes through "Connect Socle" as the browser does: leaves with the sealed values, comes back with the code. */
async function connect(userId = OWNER) {
  const started = await socleConnection.start(userId);
  if (started?.kind !== "ready") throw new Error("The sign-in didn't start.");
  const state = new URL(started.url).searchParams.get("state")!;
  const callback = new URL(`https://www.eisenq.app/api/socle/callback?code=made-up-code&state=${state}`);
  return { started, callback, finished: await socleConnection.finish(userId, callback, started.sealed) };
}

beforeEach(() => {
  resetFakeDb();
  Object.assign(testEnv, socleEnv());
});

afterEach(() => {
  vi.useRealTimers();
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

describe("EisenQ's client on Socle's sign-in", () => {
  const all = { SOCLE_OAUTH_CLIENT_ID: CLIENT_ID, SOCLE_OAUTH_CLIENT_SECRET: CLIENT_SECRET, SOCLE_API_URL: `${SOCLE}/` };

  it("is off until its ID, its secret and Socle's address are all set", () => {
    expect(socleSignInFrom({})).toBeNull();
    expect(socleSignInFrom({ ...all, SOCLE_OAUTH_CLIENT_ID: undefined })).toBeNull();
    expect(socleSignInFrom({ ...all, SOCLE_OAUTH_CLIENT_SECRET: " " })).toBeNull();
    expect(socleSignInFrom({ ...all, SOCLE_API_URL: undefined })).toBeNull();
    expect(socleSignInFrom({ ...all, SOCLE_API_URL: "http://socle.test" })).toBeNull();
    testEnv.SOCLE_OAUTH_CLIENT_SECRET = undefined;
    expect(socleConnection.ready()).toBe(false);
    expect(socleConnection.session(OWNER)).toBeNull();
  });

  it("comes back to Production's one address", () => {
    expect(socleSignInFrom(all)).toEqual({
      clientId: CLIENT_ID,
      clientSecret: CLIENT_SECRET,
      redirectUri: "https://www.eisenq.app/api/socle/callback",
      api: SOCLE,
    });
    expect(socleConnection.ready()).toBe(true);
  });
});

describe("Connect Socle", () => {
  it("leaves for Socle's own sign-in with PKCE, asking for Availability's scopes, event names' own and a refresh token", async () => {
    fakeSocle();
    const started = await socleConnection.start(OWNER);
    if (started?.kind !== "ready") throw new Error("not ready");
    const url = new URL(started.url);
    expect(url.origin + url.pathname).toBe(`${SIGN_IN}/oauth/authorize`);
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      response_type: "code",
      client_id: CLIENT_ID,
      redirect_uri: "https://www.eisenq.app/api/socle/callback",
      scope: "availability:read availability:write availability:calendars availability:event-titles offline_access",
      code_challenge_method: "S256",
    });
    expect(url.searchParams.get("code_challenge")).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(url.searchParams.get("state")).toMatch(/^[A-Za-z0-9_-]{43}$/);
    // The secret never goes in an address, and the sealed values can't be read.
    expect(started.url).not.toContain(CLIENT_SECRET);
    expect(started.sealed).not.toContain(url.searchParams.get("state")!);
    expect(JSON.parse(decrypt(started.sealed))).toMatchObject({ userId: OWNER, state: url.searchParams.get("state") });
  });

  it("comes back, swaps the code for tokens on the server, and saves them as one encrypted value", async () => {
    const socle = fakeSocle({}, { token: () => newTokens(ACCESS, REFRESH) });
    const { finished } = await connect();
    expect(finished).toMatchObject({ kind: "signed-in" });
    // The code and the verifier go to the sign-in's server, with the secret in a header.
    const [exchange] = socle.tokenCalls;
    expect(Object.fromEntries(exchange!.form)).toMatchObject({
      grant_type: "authorization_code",
      code: "made-up-code",
      redirect_uri: "https://www.eisenq.app/api/socle/callback",
    });
    expect(exchange!.form.get("code_verifier")).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(exchange!.authorization).toBe(`Basic ${btoa(`${CLIENT_ID}:${CLIENT_SECRET}`)}`);

    const doc = (await saved())!;
    const text = JSON.stringify(doc);
    expect(text).not.toContain(ACCESS);
    expect(text).not.toContain(REFRESH);
    expect(await savedTokens()).toMatchObject({ accessToken: ACCESS, refreshToken: REFRESH });
    expect(await socleConnection.connected(OWNER)).toBe(true);
    expect(await socleConnection.connected(OTHER)).toBe(false);
  });

  it("refuses a return that doesn't match what left: another state, another account, no cookie, a changed cookie, or too late", async () => {
    const socle = fakeSocle();
    const started = await socleConnection.start(OWNER);
    if (started?.kind !== "ready") throw new Error("not ready");
    const state = new URL(started.url).searchParams.get("state")!;
    const good = new URL(`https://www.eisenq.app/api/socle/callback?code=made-up-code&state=${state}`);
    const forged = new URL("https://www.eisenq.app/api/socle/callback?code=made-up-code&state=someone-elses");

    expect(await socleConnection.finish(OWNER, forged, started.sealed)).toMatchObject({ kind: "auth-failed", reason: "state-mismatch" });
    expect(await socleConnection.finish(OTHER, good, started.sealed)).toMatchObject({ kind: "auth-failed", reason: "invalid-callback" });
    expect(await socleConnection.finish(OWNER, good, undefined)).toMatchObject({ kind: "auth-failed", reason: "invalid-callback" });
    const [iv, tag, data] = started.sealed.split(":") as [string, string, string];
    const tampered = `${iv}:${tag}:${data.startsWith("A") ? "B" : "A"}${data.slice(1)}`;
    expect(await socleConnection.finish(OWNER, good, tampered)).toMatchObject({ kind: "auth-failed", reason: "invalid-callback" });
    expect(await socleConnection.finish(OWNER, good, encrypt("not json"))).toMatchObject({ kind: "auth-failed", reason: "invalid-callback" });
    // Nothing reached the sign-in's server, and nothing was saved.
    expect(socle.tokenCalls).toEqual([]);
    expect(await saved()).toBeNull();

    // Older than 10 minutes.
    const old = encrypt(JSON.stringify({ ...(JSON.parse(decrypt(started.sealed)) as Doc), startedAt: Date.now() - 11 * 60_000 }));
    expect(await socleConnection.finish(OWNER, good, old)).toMatchObject({ kind: "auth-failed", reason: "expired" });
    expect(socle.tokenCalls).toEqual([]);
  });

  it("says so when the person pressed Cancel, and saves nothing", async () => {
    fakeSocle();
    const started = await socleConnection.start(OWNER);
    if (started?.kind !== "ready") throw new Error("not ready");
    const state = new URL(started.url).searchParams.get("state")!;
    const cancelled = new URL(`https://www.eisenq.app/api/socle/callback?error=access_denied&state=${state}`);
    expect(await socleConnection.finish(OWNER, cancelled, started.sealed)).toEqual({
      kind: "auth-failed",
      step: "callback",
      reason: "refused",
      error: "access_denied",
    });
    expect(await saved()).toBeNull();
  });

  it("revokes the refresh token a sign-in while connected replaced, once the new tokens are saved", async () => {
    await seedSocleTokens(OWNER);
    let savedAtRevoke: Doc | null = null;
    const socle = fakeSocle(
      {},
      {
        revoke: async () => {
          savedAtRevoke = await savedTokens();
          return new Response(null, { status: 200 });
        },
      },
    );
    const { finished } = await connect();
    expect(finished).toMatchObject({ kind: "signed-in", replacedRevoked: true });
    expect(socle.revoked).toEqual([REFRESH]);
    expect(savedAtRevoke).toMatchObject({ accessToken: NEW_ACCESS, refreshToken: NEW_REFRESH });
    // The revoke ran over tokens held in memory: the new ones are still saved.
    expect(await savedTokens()).toMatchObject({ accessToken: NEW_ACCESS, refreshToken: NEW_REFRESH });
  });

  it("keeps the new tokens when the replaced token's revoke isn't confirmed, and says so", async () => {
    await seedSocleTokens(OWNER);
    const refused = fakeSocle({}, { revoke: () => new Response(null, { status: 500 }) });
    expect((await connect()).finished).toMatchObject({ kind: "signed-in", replacedRevoked: false });
    expect(refused.revoked).toEqual([REFRESH]);
    expect(await savedTokens()).toMatchObject({ accessToken: NEW_ACCESS, refreshToken: NEW_REFRESH });

    await seedSocleTokens(OWNER);
    fakeSocle({}, { revoke: () => Promise.reject(new TypeError("fetch failed")) });
    expect((await connect()).finished).toMatchObject({ kind: "signed-in", replacedRevoked: false });
    expect(await savedTokens()).toMatchObject({ accessToken: NEW_ACCESS, refreshToken: NEW_REFRESH });
  });

  it("revokes nothing on a first sign-in, on one that failed, or when the refresh token is the same one", async () => {
    const first = fakeSocle();
    const { finished } = await connect();
    expect(finished).toMatchObject({ kind: "signed-in" });
    expect(finished).not.toHaveProperty("replacedRevoked");
    expect(first.revoked).toEqual([]);

    await seedSocleTokens(OWNER);
    const failed = fakeSocle({}, { token: () => json({ error: "invalid_grant" }, 400) });
    expect((await connect()).finished).toMatchObject({ kind: "auth-failed" });
    expect(failed.revoked).toEqual([]);
    expect(await savedTokens()).toMatchObject({ refreshToken: REFRESH });

    const same = fakeSocle({}, { token: () => newTokens(NEW_ACCESS, REFRESH) });
    expect((await connect()).finished).not.toHaveProperty("replacedRevoked");
    expect(same.revoked).toEqual([]);
  });

  it("can't be finished for a deleted account", async () => {
    fakeSocle();
    await seedSettings(OWNER);
    const started = await socleConnection.start(OWNER);
    if (started?.kind !== "ready") throw new Error("not ready");
    await eraseAccount(OWNER, null);
    const state = new URL(started.url).searchParams.get("state")!;
    const callback = new URL(`https://www.eisenq.app/api/socle/callback?code=made-up-code&state=${state}`);
    await expect(socleConnection.finish(OWNER, callback, started.sealed)).rejects.toThrow("This account was deleted.");
    expect(await saved()).toBeNull();
  });
});

describe("the tokens", () => {
  it("go with the account when it's deleted", async () => {
    await seedSettings(OWNER);
    await seedSocleTokens(OWNER);
    await eraseAccount(OWNER, null);
    expect(await saved()).toBeNull();
  });

  it("read as not connected when they no longer decrypt, or aren't tokens", async () => {
    await seedSettings(OWNER, { socleTokensEnc: "not:a:ciphertext" });
    expect(await socleConnection.connected(OWNER)).toBe(false);
    await userSettingsCollection.updateOne({ userId: OWNER }, { $set: { socleTokensEnc: encrypt('{"accessToken":7}') } });
    expect(await socleConnection.connected(OWNER)).toBe(false);
  });

  it("are deleted by forget(), and nothing else is", async () => {
    await seedSettings(OWNER, { geminiApiKeyEnc: "kept" });
    await seedSocleTokens(OWNER);
    await socleConnection.forget(OWNER);
    const doc = (await saved())!;
    expect(doc).not.toHaveProperty("socleTokensEnc");
    expect(doc.geminiApiKeyEnc).toBe("kept");
    // Makes no document for someone who has none.
    await socleConnection.forget(OTHER);
    expect(await saved(OTHER)).toBeNull();
  });
});

describe("the refresh", () => {
  const expired = { expiresAt: Date.now() - 1000 };

  it("swaps the refresh token for new tokens before the call, and saves them encrypted before using them", async () => {
    await seedSocleTokens(OWNER, expired);
    let savedAtTheCall: Doc | null = null;
    const socle = fakeSocle({
      "GET /v1/system/whoami": async () => {
        savedAtTheCall = await savedTokens();
        return json({ caller: { kind: "user", client: "eisenq", scopes: [] } });
      },
    });
    expect(await socleConnection.session(OWNER)!.request(whoami)).toMatchObject({ kind: "ok" });
    expect(Object.fromEntries(socle.tokenCalls[0]!.form)).toEqual({ grant_type: "refresh_token", refresh_token: REFRESH });
    expect(socle.calls[0]!.authorization).toBe(`Bearer ${NEW_ACCESS}`);
    expect(savedAtTheCall).toMatchObject({ accessToken: NEW_ACCESS, refreshToken: NEW_REFRESH });
    expect(JSON.stringify(await saved())).not.toContain(NEW_REFRESH);
    // The lease is given back.
    expect(await saved()).not.toHaveProperty("socleRefreshingUntil");
  });

  it("runs once when several calls need it at the same moment", async () => {
    await seedSocleTokens(OWNER, expired);
    const socle = fakeSocle({ "GET /v1/system/whoami": () => json({ caller: { kind: "user" } }) });
    const session = () => socleConnection.session(OWNER)!;
    const answers = await Promise.all([session().request(whoami), session().request(whoami), session().request(whoami)]);
    expect(answers.map((answer) => answer.kind)).toEqual(["ok", "ok", "ok"]);
    expect(socle.tokenCalls).toHaveLength(1);
  });

  it("waits while another server refreshes, then uses that server's tokens without a refresh of its own", async () => {
    await seedSocleTokens(OWNER, expired);
    // Another server holds the lease.
    await userSettingsCollection.updateOne({ userId: OWNER }, { $set: { socleRefreshingUntil: Date.now() + 30_000 } });
    const socle = fakeSocle({ "GET /v1/system/whoami": () => json({ caller: { kind: "user" } }) });
    const waiting = socleConnection.session(OWNER)!.request(whoami);
    // It saves its new tokens and gives the lease back.
    await seedSocleTokens(OWNER, { accessToken: NEW_ACCESS, refreshToken: NEW_REFRESH });
    await userSettingsCollection.updateOne({ userId: OWNER }, { $unset: { socleRefreshingUntil: "" } });
    expect(await waiting).toMatchObject({ kind: "ok" });
    expect(socle.tokenCalls).toEqual([]);
    expect(socle.calls[0]!.authorization).toBe(`Bearer ${NEW_ACCESS}`);
  });

  it("takes over a lease whose server died, once its 30 seconds are over", async () => {
    await seedSocleTokens(OWNER, expired);
    await userSettingsCollection.updateOne({ userId: OWNER }, { $set: { socleRefreshingUntil: Date.now() - 1 } });
    const socle = fakeSocle({ "GET /v1/system/whoami": () => json({ caller: { kind: "user" } }) });
    expect(await socleConnection.session(OWNER)!.request(whoami)).toMatchObject({ kind: "ok" });
    expect(socle.tokenCalls).toHaveLength(1);
  });

  it("gives up, without sending the refresh token, when another server holds the lease too long", async () => {
    await seedSocleTokens(OWNER, expired);
    vi.useFakeTimers();
    await userSettingsCollection.updateOne({ userId: OWNER }, { $set: { socleRefreshingUntil: Date.now() + 86_400_000 } });
    const socle = fakeSocle();
    let done = false;
    const waiting = socleConnection
      .session(OWNER)!
      .request(whoami)
      .catch((err: unknown) => err)
      .finally(() => (done = true));
    // 8 seconds of waiting, a quarter of a second at a time.
    // The lease above outlasts every step, however slowly the machine runs.
    for (let steps = 0; !done && steps < 2000; steps++) await vi.advanceTimersByTimeAsync(250);
    expect(await waiting).toBeInstanceOf(SocleRefreshBusy);
    expect(socle.tokenCalls).toEqual([]);
    expect(await savedTokens()).toMatchObject({ refreshToken: REFRESH });
  });

  it("erases the tokens when Socle's sign-in refuses the refresh token: the person connects again", async () => {
    await seedSocleTokens(OWNER, expired);
    fakeSocle({}, { token: () => json({ error: "invalid_grant" }, 400) });
    expect(await socleConnection.session(OWNER)!.request(whoami)).toEqual({ kind: "sign-in-needed", reason: "refresh-refused" });
    expect(await socleConnection.connected(OWNER)).toBe(false);
  });

  it("can't bring back a connection that was deleted while it ran", async () => {
    await seedSettings(OWNER);
    await seedSocleTokens(OWNER, expired);
    fakeSocle(
      { "GET /v1/system/whoami": () => json({ caller: { kind: "user" } }) },
      {
        // "Disconnect Socle" on another server, while the sign-in's server answers.
        token: async () => {
          await socleConnection.forget(OWNER);
          return newTokens();
        },
      },
    );
    await socleConnection.session(OWNER)!.request(whoami);
    expect(await saved()).not.toHaveProperty("socleTokensEnc");
    expect(await socleConnection.connected(OWNER)).toBe(false);
  });
});

describe("the rules, in the code", () => {
  it("never logs, and only this module reads or writes the tokens", () => {
    const sources = appSources().filter((s) => !s.file.startsWith("test/"));
    const connection = sources.find((s) => s.file === "server/socle-connection.ts")!;
    expect(connection.text).not.toMatch(/console\./);
    // The settings route only tells whether they're saved.
    const touching = sources.filter((s) => s.text.includes("socleTokensEnc")).map((s) => s.file).sort();
    expect(touching).toEqual(["app/api/settings/route.ts", "server/db/schema.ts", "server/socle-connection.ts"]);
    const settings = sources.find((s) => s.file === "app/api/settings/route.ts")!;
    expect(settings.text.match(/socleTokensEnc/g)).toHaveLength(1);
    expect(settings.text).toContain("connected: !!doc?.socleTokensEnc");
  });

  it("reads the client's secret in one place, and sends it nowhere itself", () => {
    const reading = appSources()
      .filter((s) => !s.file.startsWith("test/") && s.text.includes("SOCLE_OAUTH_CLIENT_SECRET"))
      .map((s) => s.file)
      .sort();
    expect(reading).toEqual(["env.js", "server/socle-connection.ts"]);
    const connection = appSources().find((s) => s.file === "server/socle-connection.ts")!;
    expect(connection.text).not.toMatch(/\bfetch\(/);
  });

  it("keeps the tokens, the secret and the person's ID out of the browser's code", () => {
    const client = appSources().filter((s) => /^["']use client["']/.test(s.text.trimStart()));
    for (const { file, text } of client) {
      expect(text, file).not.toMatch(/socleTokens|SOCLE_OAUTH|SOCLE_OWNER_PERSON_ID|socle-connection|vendor\/socle-client/);
    }
  });
});
