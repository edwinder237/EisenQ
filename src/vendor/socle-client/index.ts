// Socle client. Source: edwinder237/socle, packages/socle-client. Don't edit a
// copy: change it in Socle, then copy it again (npm run vendor).
//
// A small client for Socle's sign-in, refresh and retry (#300; the beta's
// decision record of 2026-12-08 in Socle's docs/decisions/, point 6). It
// follows the guides' "Signing in" and "Calling Socle":
//
// - Sign-in: OAuth 2.0's authorization code flow with PKCE (S256) on Socle's
//   Clerk, every time. The endpoints come from Clerk's metadata. A
//   confidential client (its own server, with a secret) authenticates as the
//   metadata allows; a public client (a native app) sends no secret.
// - Tokens: the app keeps them, through its own load() and save(). This
//   client keeps none: it loads them for each call and forgets them after.
//   It never logs, and nothing it answers or throws holds a token, a secret,
//   a code, a verifier or a body sent: answers hold the status, the problem's
//   type, the request ID and, on a 400, the fields' JSON Pointers.
// - No timers: a token is refreshed when a call needs it (it expires within a
//   minute, or Socle answered 401 invalid_token), never on a schedule.
// - Refresh tokens work once: Socle's Clerk rotates them with no grace period,
//   and using one twice revokes the whole grant. So a token set is refreshed
//   one at a time in this process (callers share the one refresh), and across
//   servers too when the app's store offers exclusive(); the stored tokens are
//   read again first, so tokens another server has refreshed are used as they
//   are; the new tokens are saved before they're used; and a refresh token
//   that Clerk may have received without this client reading its answer is
//   never sent again: it's dropped, and the person signs in again once the
//   access token expires.
// - Retries: a 401 invalid_token is refreshed once and tried once more. A 503
//   is tried again twice at most, after 2 s then 5 s. A streamed answer that
//   doesn't close is asked again once, after 2 s, for a call that can be
//   repeated. A 429 is never tried again: it's answered with Retry-After, and
//   the same forPerson() session sends nothing more to Socle until it has
//   passed.
//   Nothing else is retried.
//
// No dependencies: only what Node 20 and later, and browsers, have (fetch,
// URL, Web Crypto).

export const SOCLE_CLIENT_VERSION = "0.1.0";

/** Socle's Clerk, Production instance: the authorization server. */
export const SOCLE_ISSUER = "https://clerk.socle-services.app";
/** Socle's back end. */
export const SOCLE_API = "https://socle-services.app";

const TIMEOUT_MS = 10_000;
const UNAVAILABLE_PAUSES_MS = [2_000, 5_000] as const;
const UNCLOSED_PAUSE_MS = 2_000;
// A token that expires within this is refreshed before the call.
const REFRESH_EARLY_MS = 60_000;
// A sign-in finished later than this after it started is refused.
const SIGN_IN_MAX_AGE_MS = 10 * 60_000;
// A refresh that failed with one of these never reached Clerk: its refresh
// token is still good. Any other failure may have reached it.
const NOT_SENT = new Set(["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "ENETUNREACH", "EHOSTUNREACH"]);
// A 429 without Retry-After holds this long.
const DEFAULT_RETRY_AFTER_SECONDS = 60;
// 503s that waiting won't fix: answered at once.
const NOT_RETRIED_503 = new Set(["calendars-not-set-up"]);

const JWT = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;
const SCOPE_TOKEN = /^[\x21\x23-\x5B\x5D-\x7E]+$/;
const SLUG = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const REQUEST_ID = /^[A-Za-z0-9-]{1,64}$/;
const POINTER = /^(\/[A-Za-z0-9_.~-]{0,200}){1,16}$/;
const AUTH_ERROR = /\berror="(invalid_token|insufficient_scope)"/;
const PRIVATE_SCHEME = /^[a-z][a-z0-9+.-]*\.[a-z0-9+.-]+:$/;
const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);
const MAX_TOKEN_LENGTH = 16_384;

// ---- What the app passes and keeps ----------------------------------------------

/** One person's tokens, as the app keeps them: JSON, encrypted, in its server's secret store or the device's keychain. Never a file, a log, an error report, an issue or a chat. */
export type SocleTokens = {
  readonly accessToken: string;
  readonly refreshToken?: string;
  /** When the access token expires, in milliseconds since 1970 (UTC). Missing when Clerk didn't say. */
  readonly expiresAt?: number;
  /** The scopes Clerk granted. */
  readonly scopes: readonly string[];
};

/** Where the app keeps one person's tokens. Errors any of these throws reach the app's own call unchanged. */
export type SocleTokenStore = {
  load(): Promise<SocleTokens | null>;
  /** null: erase them (signed out, or the refresh token was refused). Called with new tokens before they're used. */
  save(tokens: SocleTokens | null): Promise<void>;
  /**
   * Optional: runs `work`, a refresh, while no other server refreshes this
   * person's tokens, such as under a short lease in the app's database, and
   * answers what it answers. Without it, refreshes are one at a time in this
   * process only, and two servers that refresh the same tokens at the same
   * moment make Clerk revoke them: the person signs in again.
   */
  exclusive?<T>(work: () => Promise<T>): Promise<T>;
};

/**
 * What the app keeps between startSignIn() and finishSignIn(), for one browser
 * or device: on its server, or in an encrypted, httpOnly, Secure cookie. Used
 * once, within 10 minutes, then deleted. Never logged.
 */
export type PendingSignIn = {
  readonly state: string;
  readonly codeVerifier: string;
  readonly startedAt: number;
};

export type SocleClientConfig = {
  /** The app's client ID on Socle's Clerk. Public. */
  readonly clientId: string;
  /** A confidential client's secret: on its server only. Leave it out for a public client. */
  readonly clientSecret?: string;
  /** Exactly as registered with the client. */
  readonly redirectUri: string;
  /** What the app asks for, such as availability:read and offline_access (for a refresh token). */
  readonly scopes: readonly string[];
  /** The authorization server's origin. By default, Socle's Clerk. */
  readonly issuer?: string;
  /** Socle's origin. By default, https://socle-services.app. */
  readonly api?: string;
  /** Each request's timeout. By default, 10 seconds. */
  readonly timeoutMs?: number;
  /** For tests: the fetch, the clock and the pause before a retry. */
  readonly fetch?: typeof fetch;
  readonly now?: () => number;
  readonly pause?: (ms: number) => Promise<void>;
};

// ---- What it answers ------------------------------------------------------------

export type SocleOk<T = unknown> = { kind: "ok"; status: number; body: T; requestId?: string };

/**
 * Socle's problem, without its words: decide with the status and the type.
 * `type` is Socle's own problem's name (such as "person-not-found"),
 * "about:blank" for the gateway's, "unreadable-answer" for an answer this
 * client couldn't read, or "unknown". `auth` is WWW-Authenticate's error.
 * `held`: this client didn't send the call, since an earlier 429's
 * Retry-After hasn't passed.
 */
export type SocleProblem = {
  kind: "problem";
  status: number;
  type: string;
  requestId?: string;
  retryAfterSeconds?: number;
  auth?: "invalid_token" | "insufficient_scope";
  pointers?: string[];
  held?: true;
};

/** No answer: from Socle, or from the sign-in's server. */
export type SocleUnreachable = { kind: "unreachable"; at: "socle" | "sign-in"; reason: "timeout" | "network" | "aborted" };

/** The person must sign in again: no tokens, an expired token with no refresh token, or a refresh token refused (then erased). */
export type SocleSignInNeeded = { kind: "sign-in-needed"; reason: "no-tokens" | "expired" | "refresh-refused" };

/** The sign-in's server answered, but not as it should. The tokens stay as they were, except a refresh token Clerk may have spent: that one is dropped (step "refresh"). */
export type SocleAuthFailed = {
  kind: "auth-failed";
  step: "metadata" | "callback" | "exchange" | "refresh";
  reason:
    | "bad-metadata"
    | "wrong-issuer"
    | "no-pkce"
    | "no-client-auth"
    | "expired"
    | "state-mismatch"
    | "invalid-callback"
    | "refused"
    | "rate-limited"
    | "server-error"
    | "bad-answer"
    | "not-a-jwt";
  status?: number;
  /** The OAuth error code, such as invalid_grant or access_denied. */
  error?: string;
  retryAfterSeconds?: number;
};

export type SocleResult<T = unknown> = SocleOk<T> | SocleProblem | SocleUnreachable | SocleSignInNeeded | SocleAuthFailed;

export type SocleStartSignIn = { kind: "ready"; url: string; pending: PendingSignIn } | SocleUnreachable | SocleAuthFailed;
export type SocleFinishSignIn = { kind: "signed-in"; scopes: string[] } | SocleUnreachable | SocleAuthFailed;

/** Who Socle says is calling. The person's ID is left out. */
export type SocleCaller = { kind: string; client: string | null; scopes: string[] };

export type SocleRequest = {
  readonly method: "GET" | "PUT" | "POST" | "PATCH" | "DELETE";
  /** Under /v1/, such as /v1/availability/people/{id}. Query string allowed. */
  readonly path: string;
  /** Sent as JSON. */
  readonly body?: unknown;
  /** Whether the call can be repeated as it is. By default, GET, PUT and DELETE can; POST and PATCH can't. A query sent by POST can. */
  readonly idempotent?: boolean;
  readonly signal?: AbortSignal;
};

export type SocleSession = {
  request(request: SocleRequest): Promise<SocleResult>;
  whoami(): Promise<SocleResult<SocleCaller>>;
  /** Revokes the refresh token where Clerk offers it, then erases the tokens either way. */
  signOut(): Promise<{ kind: "signed-out"; revoked: boolean }>;
};

export type SocleClient = {
  /** The address to send the person to, and what to keep until they come back. */
  startSignIn(): Promise<SocleStartSignIn>;
  /** Checks the callback, swaps the code for tokens and saves them. `callback` is the redirect's URL or its query. */
  finishSignIn(callback: URL | URLSearchParams | string, pending: PendingSignIn, store: SocleTokenStore): Promise<SocleFinishSignIn>;
  /** Calls for one person, with the tokens the app keeps for them. */
  forPerson(store: SocleTokenStore): SocleSession;
};

// ---- The client -----------------------------------------------------------------

type Metadata = {
  authorizationEndpoint: string;
  tokenEndpoint: string;
  revocationEndpoint: string | undefined;
  clientAuth: "basic" | "post" | "none";
};

// What the token endpoint answered. `reached`: Clerk may have received the
// call, so a refresh token sent with it may be spent.
type TokenAnswer = { kind: "tokens"; tokens: SocleTokens } | { kind: "invalid-grant" } | { kind: "failed"; failure: SocleUnreachable | SocleAuthFailed; reached: boolean };
type Refreshed = SocleTokens | SocleSignInNeeded | SocleUnreachable | SocleAuthFailed;

export function createSocleClient(config: SocleClientConfig): SocleClient {
  const issuer = originOf(config.issuer ?? SOCLE_ISSUER, "issuer");
  const api = originOf(config.api ?? SOCLE_API, "api");
  const clientId = config.clientId;
  const clientSecret = config.clientSecret;
  if (typeof clientId !== "string" || !/^[\x21-\x7E]{1,200}$/.test(clientId)) throw new TypeError("socle-client: clientId must be the client's ID.");
  if (clientSecret !== undefined && (typeof clientSecret !== "string" || clientSecret === "")) throw new TypeError("socle-client: clientSecret, when given, can't be empty.");
  const redirectUri = checkedRedirectUri(config.redirectUri);
  if (!Array.isArray(config.scopes) || config.scopes.length === 0 || !config.scopes.every((scope) => typeof scope === "string" && SCOPE_TOKEN.test(scope))) {
    throw new TypeError("socle-client: scopes must be one or more OAuth scopes.");
  }
  const scopes = [...config.scopes];
  const timeoutMs = config.timeoutMs ?? TIMEOUT_MS;
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new TypeError("socle-client: timeoutMs must be over 0.");
  const fetchImpl = config.fetch ?? ((input: RequestInfo | URL, init?: RequestInit) => fetch(input, init));
  const now = config.now ?? Date.now;
  const pause = config.pause ?? ((ms: number) => new Promise<void>((done) => setTimeout(done, ms)));

  const signal = (outer?: AbortSignal) => (outer ? AbortSignal.any([outer, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs));
  const unreachable = (at: SocleUnreachable["at"], err: unknown, outer?: AbortSignal): SocleUnreachable => {
    const name = typeof err === "object" && err !== null && "name" in err ? String(err.name) : "";
    return { kind: "unreachable", at, reason: outer?.aborted ? "aborted" : name === "TimeoutError" || name === "AbortError" ? "timeout" : "network" };
  };
  const failed = (step: SocleAuthFailed["step"], reason: SocleAuthFailed["reason"], more: Omit<SocleAuthFailed, "kind" | "step" | "reason"> = {}): SocleAuthFailed => ({ kind: "auth-failed", step, reason, ...more });

  // Clerk's metadata (RFC 8414), read once per client, when first needed. A
  // failure isn't kept: the next call reads it again.
  let metadata: Metadata | undefined;
  async function readMetadata(): Promise<Metadata | SocleUnreachable | SocleAuthFailed> {
    if (metadata) return metadata;
    let res: Response;
    try {
      res = await fetchImpl(`${issuer}/.well-known/oauth-authorization-server`, {
        headers: { Accept: "application/json" },
        cache: "no-store",
        redirect: "error",
        signal: signal(),
      });
    } catch (err) {
      return unreachable("sign-in", err);
    }
    if (res.status !== 200) return failed("metadata", res.status >= 500 ? "server-error" : "bad-metadata", { status: res.status });
    const json = await jsonOf(res);
    if (!isRecord(json)) return failed("metadata", "bad-metadata");
    if (json.issuer !== issuer && json.issuer !== `${issuer}/`) return failed("metadata", "wrong-issuer");
    const endpoint = (value: unknown) => {
      if (typeof value !== "string") return undefined;
      try {
        const url = new URL(value);
        return url.origin === issuer && !url.username && !url.password && !url.hash ? url.href : undefined;
      } catch {
        return undefined;
      }
    };
    const authorizationEndpoint = endpoint(json.authorization_endpoint);
    const tokenEndpoint = endpoint(json.token_endpoint);
    const revocationEndpoint = endpoint(json.revocation_endpoint);
    if (!authorizationEndpoint || !tokenEndpoint) return failed("metadata", "bad-metadata");
    const challenges = json.code_challenge_methods_supported;
    if (Array.isArray(challenges) && !challenges.includes("S256")) return failed("metadata", "no-pkce");
    // RFC 8414: without the list, client_secret_basic. A public client sends
    // its ID only ("none"), unless the list leaves it out.
    const listed = Array.isArray(json.token_endpoint_auth_methods_supported) ? (json.token_endpoint_auth_methods_supported as unknown[]) : undefined;
    let clientAuth: Metadata["clientAuth"];
    if (clientSecret === undefined) {
      if (listed && !listed.includes("none")) return failed("metadata", "no-client-auth");
      clientAuth = "none";
    } else if (!listed || listed.includes("client_secret_basic")) clientAuth = "basic";
    else if (listed.includes("client_secret_post")) clientAuth = "post";
    else return failed("metadata", "no-client-auth");
    metadata = { authorizationEndpoint, tokenEndpoint, revocationEndpoint, clientAuth };
    return metadata;
  }

  // A form to the token or revocation endpoint, with the client's own
  // authentication. The secret goes there and nowhere else.
  function clientForm(meta: Metadata, params: Record<string, string>): { headers: Record<string, string>; body: string } {
    const body = new URLSearchParams(params);
    const headers: Record<string, string> = { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" };
    if (meta.clientAuth === "basic" && clientSecret !== undefined) {
      // RFC 6749, 2.3.1: each part form-encoded, then Basic.
      headers.Authorization = `Basic ${btoa(`${formEncoded(clientId)}:${formEncoded(clientSecret)}`)}`;
    } else {
      body.set("client_id", clientId);
      if (meta.clientAuth === "post" && clientSecret !== undefined) body.set("client_secret", clientSecret);
    }
    return { headers, body: body.toString() };
  }

  async function tokenCall(step: "exchange" | "refresh", params: Record<string, string>, previous: SocleTokens | undefined): Promise<TokenAnswer> {
    const meta = await readMetadata();
    if (!("tokenEndpoint" in meta)) return { kind: "failed", failure: meta, reached: false };
    const failure = (reached: boolean, answer: SocleUnreachable | SocleAuthFailed): TokenAnswer => ({ kind: "failed", failure: answer, reached });
    let res: Response;
    try {
      res = await fetchImpl(meta.tokenEndpoint, { method: "POST", ...clientForm(meta, params), cache: "no-store", redirect: "error", signal: signal() });
    } catch (err) {
      return failure(!neverSent(err), unreachable("sign-in", err));
    }
    const json = await jsonOf(res);
    if (res.status !== 200) {
      const error = isRecord(json) && typeof json.error === "string" && SLUG.test(json.error) ? json.error : undefined;
      if (step === "refresh" && res.status === 400 && error === "invalid_grant") return { kind: "invalid-grant" };
      if (res.status === 429) {
        const retryAfterSeconds = retryAfterOf(res.headers, now);
        return failure(false, failed(step, "rate-limited", { status: 429, ...(retryAfterSeconds === undefined ? {} : { retryAfterSeconds }) }));
      }
      // A 4xx refused the call; after a 5xx, Clerk may have done it all the same.
      return failure(res.status >= 500, failed(step, res.status >= 500 ? "server-error" : "refused", { status: res.status, ...(error ? { error } : {}) }));
    }
    // A 200 spent the refresh token, even when its answer can't be used.
    if (!isRecord(json) || typeof json.access_token !== "string" || json.access_token.length > MAX_TOKEN_LENGTH) return failure(true, failed(step, "bad-answer"));
    if (typeof json.token_type !== "string" || json.token_type.toLowerCase() !== "bearer") return failure(true, failed(step, "bad-answer"));
    // Socle accepts Clerk's access token as a JWT only: an opaque one gets 401.
    if (!JWT.test(json.access_token)) return failure(true, failed(step, "not-a-jwt"));
    const refreshToken = typeof json.refresh_token === "string" && json.refresh_token !== "" && json.refresh_token.length <= MAX_TOKEN_LENGTH ? json.refresh_token : previous?.refreshToken;
    const expiresIn = typeof json.expires_in === "number" && Number.isFinite(json.expires_in) && json.expires_in > 0 ? json.expires_in : undefined;
    const granted = typeof json.scope === "string" ? json.scope.split(" ").filter((scope) => SCOPE_TOKEN.test(scope)) : undefined;
    const tokens: SocleTokens = {
      accessToken: json.access_token,
      ...(refreshToken === undefined ? {} : { refreshToken }),
      ...(expiresIn === undefined ? {} : { expiresAt: now() + expiresIn * 1000 }),
      scopes: granted ?? [...(previous?.scopes ?? scopes)],
    };
    return { kind: "tokens", tokens };
  }

  const expiring = (tokens: SocleTokens) => tokens.expiresAt !== undefined && now() >= tokens.expiresAt - REFRESH_EARLY_MS;
  const loadedFrom = async (store: SocleTokenStore): Promise<SocleTokens | null> => {
    const tokens = await store.load();
    return isRecord(tokens) && typeof tokens.accessToken === "string" && tokens.accessToken !== "" ? tokens : null;
  };

  // Refreshes running in this process, by a fingerprint of the token set they
  // replace: a caller that needs the same one waits for it and shares its
  // answer. Gone once it's done.
  const refreshes = new Map<string, Promise<Refreshed>>();
  const keyOf = (tokens: SocleTokens) => fingerprint(tokens.refreshToken ?? tokens.accessToken);

  // A fresh access token in place of `used`'s.
  async function refresh(store: SocleTokenStore, used: SocleTokens): Promise<Refreshed> {
    const key = await keyOf(used);
    let running = refreshes.get(key);
    if (running === undefined) {
      const work = () => refreshNow(store, used);
      running = (store.exclusive ? store.exclusive(work) : work()).finally(() => refreshes.delete(key));
      refreshes.set(key, running);
    }
    return running;
  }

  async function refreshNow(store: SocleTokenStore, used: SocleTokens): Promise<Refreshed> {
    // Read again first: another call, or another server, may have refreshed
    // them already. Those are used as they are, with no second refresh.
    const stored = await loadedFrom(store);
    if (stored === null) return signInNeeded("no-tokens");
    if (stored.accessToken !== used.accessToken && !expiring(stored)) return stored;
    const refreshToken = stored.refreshToken;
    if (typeof refreshToken !== "string" || refreshToken === "") return signInNeeded("expired");
    const answer = await tokenCall("refresh", { grant_type: "refresh_token", refresh_token: refreshToken }, stored);
    if (answer.kind === "tokens") {
      // Saved before they're used: the refresh token just sent is spent.
      await store.save(answer.tokens);
      return answer.tokens;
    }
    if (answer.kind === "invalid-grant") {
      // Refused. Unless a sign-in or another server saved other tokens in the
      // meantime, which are tried instead, the person signs in again.
      const again = await loadedFrom(store);
      if (again !== null && again.refreshToken !== refreshToken && !expiring(again)) return again;
      await store.save(null);
      return signInNeeded("refresh-refused");
    }
    // Clerk may have received it: never sent again. The access token is kept
    // for the time it has left.
    if (answer.reached) {
      await store.save({ accessToken: stored.accessToken, scopes: stored.scopes, ...(stored.expiresAt === undefined ? {} : { expiresAt: stored.expiresAt }) });
    }
    return answer.failure;
  }

  async function startSignIn(): Promise<SocleStartSignIn> {
    const meta = await readMetadata();
    if (!("authorizationEndpoint" in meta)) return meta;
    const codeVerifier = randomText(32);
    const state = randomText(32);
    const url = new URL(meta.authorizationEndpoint);
    url.searchParams.set("response_type", "code");
    url.searchParams.set("client_id", clientId);
    url.searchParams.set("redirect_uri", redirectUri);
    url.searchParams.set("scope", scopes.join(" "));
    url.searchParams.set("code_challenge", await challengeOf(codeVerifier));
    url.searchParams.set("code_challenge_method", "S256");
    url.searchParams.set("state", state);
    return { kind: "ready", url: url.href, pending: { state, codeVerifier, startedAt: now() } };
  }

  async function finishSignIn(callback: URL | URLSearchParams | string, pending: PendingSignIn, store: SocleTokenStore): Promise<SocleFinishSignIn> {
    const params = paramsOf(callback);
    // Each parameter once: a second one is refused, never chosen between.
    const one = (name: string): string | undefined | null => {
      const all = params.getAll(name);
      return all.length === 0 ? undefined : all.length === 1 ? all[0] : null;
    };
    if (!isRecord(pending) || typeof pending.state !== "string" || typeof pending.codeVerifier !== "string" || typeof pending.startedAt !== "number") {
      return failed("callback", "invalid-callback");
    }
    const age = now() - pending.startedAt;
    if (!(age >= 0 && age <= SIGN_IN_MAX_AGE_MS)) return failed("callback", "expired");
    const state = one("state");
    if (typeof state !== "string" || !sameText(state, pending.state)) return failed("callback", "state-mismatch");
    const iss = one("iss");
    if (iss === null || (iss !== undefined && iss !== issuer && iss !== `${issuer}/`)) return failed("callback", "wrong-issuer");
    const error = one("error");
    if (error !== undefined) return failed("callback", "refused", typeof error === "string" && SLUG.test(error) ? { error } : {});
    const code = one("code");
    if (typeof code !== "string" || code === "" || code.length > 4096) return failed("callback", "invalid-callback");
    const answer = await tokenCall("exchange", { grant_type: "authorization_code", code, redirect_uri: redirectUri, code_verifier: pending.codeVerifier }, undefined);
    if (answer.kind === "invalid-grant") return failed("exchange", "refused", { status: 400, error: "invalid_grant" });
    if (answer.kind === "failed") return answer.failure;
    await store.save(answer.tokens);
    return { kind: "signed-in", scopes: [...answer.tokens.scopes] };
  }

  function forPerson(store: SocleTokenStore): SocleSession {
    // After a 429: nothing is sent before this, and the answer is this.
    let heldUntil = 0;
    let heldType = "about:blank";
    const loaded = () => loadedFrom(store);

    async function request(call: SocleRequest): Promise<SocleResult> {
      const url = apiUrl(api, call.path);
      const method = call.method;
      if (!["GET", "PUT", "POST", "PATCH", "DELETE"].includes(method)) throw new TypeError("socle-client: method must be GET, PUT, POST, PATCH or DELETE.");
      const repeatable = call.idempotent ?? (method === "GET" || method === "PUT" || method === "DELETE");
      const body = call.body === undefined ? undefined : JSON.stringify(call.body);

      if (now() < heldUntil) return { kind: "problem", status: 429, type: heldType, retryAfterSeconds: Math.ceil((heldUntil - now()) / 1000), held: true };

      let tokens = await loaded();
      if (tokens === null) return signInNeeded("no-tokens");
      let refreshed = false;
      if (expiring(tokens)) {
        const fresh = await refresh(store, tokens);
        if (!("accessToken" in fresh)) return fresh;
        tokens = fresh;
        refreshed = true;
      }

      let unavailable = 0;
      let unclosed = false;
      for (;;) {
        let res: Response;
        try {
          res = await fetchImpl(url, {
            method,
            headers: {
              Authorization: `Bearer ${tokens.accessToken}`,
              Accept: "application/json",
              ...(body === undefined ? {} : { "Content-Type": "application/json" }),
            },
            ...(body === undefined ? {} : { body }),
            cache: "no-store",
            // Never follow a redirect with the token.
            redirect: "error",
            signal: signal(call.signal),
          });
        } catch (err) {
          return unreachable("socle", err, call.signal);
        }
        const requestId = requestIdOf(res.headers);

        if (res.status >= 200 && res.status < 300) {
          const text = await res.text().catch(() => null);
          if (text === "") return { kind: "ok", status: res.status, body: null, ...requestId };
          const parsed = text === null ? undefined : parseJson(text);
          if (parsed !== undefined) return { kind: "ok", status: res.status, body: parsed.value, ...requestId };
          // A streamed answer that didn't close has failed: asked again once.
          if (repeatable && !unclosed) {
            unclosed = true;
            await pause(UNCLOSED_PAUSE_MS);
            continue;
          }
          return { kind: "problem", status: res.status, type: "unreadable-answer", ...requestId };
        }

        const problem = await problemOf(res, now);
        if (res.status === 401 && problem.auth === "invalid_token" && !refreshed) {
          refreshed = true;
          const fresh = await refresh(store, tokens);
          if (!("accessToken" in fresh)) return fresh;
          tokens = fresh;
          continue;
        }
        if (res.status === 503 && !NOT_RETRIED_503.has(problem.type) && unavailable < UNAVAILABLE_PAUSES_MS.length) {
          await pause(UNAVAILABLE_PAUSES_MS[unavailable++] ?? 0);
          continue;
        }
        if (res.status === 429) {
          heldUntil = now() + (problem.retryAfterSeconds ?? DEFAULT_RETRY_AFTER_SECONDS) * 1000;
          heldType = problem.type;
        }
        return problem;
      }
    }

    async function whoami(): Promise<SocleResult<SocleCaller>> {
      const answer = await request({ method: "GET", path: "/v1/system/whoami" });
      if (answer.kind !== "ok") return answer;
      const caller = isRecord(answer.body) ? answer.body.caller : undefined;
      const requestId = answer.requestId === undefined ? {} : { requestId: answer.requestId };
      if (!isRecord(caller) || typeof caller.kind !== "string") return { kind: "problem", status: answer.status, type: "unreadable-answer", ...requestId };
      return {
        kind: "ok",
        status: answer.status,
        body: {
          kind: caller.kind,
          client: typeof caller.client === "string" ? caller.client : null,
          scopes: Array.isArray(caller.scopes) ? caller.scopes.filter((scope): scope is string => typeof scope === "string") : [],
        },
        ...requestId,
      };
    }

    async function signOut(): Promise<{ kind: "signed-out"; revoked: boolean }> {
      // A refresh of these tokens that's running ends first, so it can't save
      // new tokens after they're erased; then the newest are revoked.
      const first = await loaded();
      if (first !== null) await refreshes.get(await keyOf(first))?.catch(() => undefined);
      const tokens = await loaded();
      let revoked = false;
      const refreshToken = tokens?.refreshToken;
      if (typeof refreshToken === "string" && refreshToken !== "") {
        const meta = await readMetadata();
        if ("revocationEndpoint" in meta && meta.revocationEndpoint !== undefined) {
          try {
            const res = await fetchImpl(meta.revocationEndpoint, {
              method: "POST",
              ...clientForm(meta, { token: refreshToken, token_type_hint: "refresh_token" }),
              cache: "no-store",
              redirect: "error",
              signal: signal(),
            });
            revoked = res.status === 200;
          } catch {
            // Erased below all the same.
          }
        }
      }
      await store.save(null);
      return { kind: "signed-out", revoked };
    }

    return { request, whoami, signOut };
  }

  return { startSignIn, finishSignIn, forPerson };
}

// ---- Helpers ----------------------------------------------------------------------

const signInNeeded = (reason: SocleSignInNeeded["reason"]): SocleSignInNeeded => ({ kind: "sign-in-needed", reason });

// Whether a failed fetch certainly never reached the server: the address
// wasn't found, or the connection was refused or had no route.
function neverSent(err: unknown): boolean {
  const cause = typeof err === "object" && err !== null && "cause" in err ? err.cause : undefined;
  const code = typeof cause === "object" && cause !== null && "code" in cause ? cause.code : undefined;
  return typeof code === "string" && NOT_SENT.has(code);
}

// A token set's name in memory: its token's SHA-256, never the token.
async function fingerprint(token: string): Promise<string> {
  return base64url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token))));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// An https origin, or http on this machine only, with no path.
function originOf(value: string, what: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new TypeError(`socle-client: ${what} must be an address.`);
  }
  const secure = url.protocol === "https:" || (url.protocol === "http:" && LOOPBACK.has(url.hostname));
  if (!secure || url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
    throw new TypeError(`socle-client: ${what} must be an https origin (http only for localhost), with no path.`);
  }
  return url.origin;
}

// https, http on this machine only, or a native app's own scheme
// (com.example.app:/callback, RFC 8252). No fragment.
function checkedRedirectUri(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new TypeError("socle-client: redirectUri must be an address.");
  }
  const allowed = url.protocol === "https:" || (url.protocol === "http:" && LOOPBACK.has(url.hostname)) || PRIVATE_SCHEME.test(url.protocol);
  if (!allowed || url.hash || value.includes("#")) throw new TypeError("socle-client: redirectUri must be https, http on localhost, or the app's own scheme, with no fragment.");
  return value;
}

// The path's address on Socle, or a TypeError, which never quotes the path.
function apiUrl(api: string, path: string): string {
  if (typeof path !== "string" || !path.startsWith("/v1/") || path.includes("#") || path.includes("\\")) {
    throw new TypeError("socle-client: path must start with /v1/.");
  }
  const url = new URL(path, api);
  if (url.origin !== api || !url.pathname.startsWith("/v1/")) throw new TypeError("socle-client: path must stay on Socle's address, under /v1/.");
  return url.href;
}

function paramsOf(callback: URL | URLSearchParams | string): URLSearchParams {
  if (callback instanceof URLSearchParams) return callback;
  if (callback instanceof URL) return callback.searchParams;
  if (typeof callback === "string") {
    try {
      return new URL(callback).searchParams;
    } catch {
      return new URLSearchParams(callback);
    }
  }
  return new URLSearchParams();
}

function parseJson(text: string): { value: unknown } | undefined {
  try {
    return { value: JSON.parse(text) as unknown };
  } catch {
    return undefined;
  }
}

async function jsonOf(res: Response): Promise<unknown> {
  const text = await res.text().catch(() => "");
  return parseJson(text)?.value;
}

function requestIdOf(headers: Headers): { requestId?: string } {
  const id = headers.get("x-request-id") ?? "";
  return REQUEST_ID.test(id) ? { requestId: id } : {};
}

// Retry-After, in seconds: a number, or an HTTP date.
function retryAfterOf(headers: Headers, now: () => number): number | undefined {
  const raw = headers.get("retry-after")?.trim();
  if (!raw) return undefined;
  if (/^\d{1,9}$/.test(raw)) return Number(raw);
  const at = Date.parse(raw);
  return Number.isNaN(at) ? undefined : Math.max(0, Math.ceil((at - now()) / 1000));
}

// Socle's own problems are https://socle-services.app/problems/<name>.
function problemTypeOf(value: unknown): string {
  if (value === "about:blank") return "about:blank";
  if (typeof value !== "string" || value.length > 512) return "unknown";
  const name = value.split(/[/#]/).filter(Boolean).pop() ?? "";
  return SLUG.test(name) ? name : "unknown";
}

async function problemOf(res: Response, now: () => number): Promise<SocleProblem> {
  const json = await jsonOf(res);
  const body = isRecord(json) ? json : {};
  const pointers = Array.isArray(body.errors)
    ? body.errors.map((entry) => (isRecord(entry) ? entry.pointer : undefined)).filter((pointer): pointer is string => typeof pointer === "string" && POINTER.test(pointer))
    : [];
  const retryAfterSeconds = retryAfterOf(res.headers, now);
  const auth = AUTH_ERROR.exec(res.headers.get("www-authenticate") ?? "")?.[1] as SocleProblem["auth"] | undefined;
  return {
    kind: "problem",
    status: res.status,
    type: problemTypeOf(body.type),
    ...requestIdOf(res.headers),
    ...(retryAfterSeconds === undefined ? {} : { retryAfterSeconds }),
    ...(auth ? { auth } : {}),
    ...(pointers.length > 0 ? { pointers } : {}),
  };
}

function base64url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

const randomText = (bytes: number) => base64url(crypto.getRandomValues(new Uint8Array(bytes)));

async function challengeOf(verifier: string): Promise<string> {
  return base64url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))));
}

// application/x-www-form-urlencoded, for one value.
const formEncoded = (value: string) => new URLSearchParams({ v: value }).toString().slice(2);

// Compares without stopping at the first difference.
function sameText(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let difference = 0;
  for (let i = 0; i < a.length; i++) difference |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return difference === 0;
}
