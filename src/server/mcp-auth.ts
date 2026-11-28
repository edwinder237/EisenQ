import type { AuthInfo } from "@modelcontextprotocol/server";
import { verifyClerkToken } from "@clerk/mcp-tools/next";
import { env } from "~/env";
import { MCP_METADATA_URL, MCP_RESOURCE_URL } from "~/server/mcp-settings";

// Who may use /api/mcp: a Clerk OAuth access token issued for EisenQ.
//
// 1. A token whose audience is EisenQ's connector address is accepted.
// 2. A token bound to any other audience is refused, and never retried.
// 3. A token with no audience at all: some apps (Muse, for one) sign in
//    without RFC 8707's `resource`, so Clerk issues the token with none. It is
//    accepted only from the OAuth clients listed in MCP_NO_AUDIENCE_CLIENT_IDS.
//    While that variable is unset, every such token is still accepted, as
//    before, and each one is logged with its client ID, so the clients that
//    need it can be listed before the check is switched on.
// 4. MCP_REQUIRED_SCOPE, when set, is a scope the token must carry (403
//    otherwise). Unset by default: EisenQ defines no scope of its own, so the
//    connectors' tokens carry only Clerk's built-in scopes (profile, email…).
//
// Logs name the OAuth client and the scopes, never the token or the person.

// The connector URL as people may type it. Clerk copies whatever the app sent
// as `resource` into the token's audience, so match the common spellings.
export function acceptedAudiences(resourceUrl: string = MCP_RESOURCE_URL): string[] {
  const bare = resourceUrl.replace("://www.", "://");
  return [...new Set([resourceUrl, `${resourceUrl}/`, bare, `${bare}/`])];
}

export type McpTokenPolicy = {
  /** OAuth clients whose tokens may omit the audience. null: not restricted yet. */
  noAudienceClients: string[] | null;
  /** A scope every token must carry. null: no scope check. */
  requiredScope: string | null;
};

export function mcpTokenPolicy(source: { MCP_NO_AUDIENCE_CLIENT_IDS?: string; MCP_REQUIRED_SCOPE?: string } = env): McpTokenPolicy {
  const ids = (source.MCP_NO_AUDIENCE_CLIENT_IDS ?? "")
    .split(/[\s,]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  const scope = source.MCP_REQUIRED_SCOPE?.trim();
  return {
    noAudienceClients: ids.length ? ids : null,
    requiredScope: scope === undefined || scope === "" ? null : scope,
  };
}

/** The parts of Clerk's backend client this check uses. */
export type McpClerk = {
  authenticateRequest(
    req: Request,
    options: { acceptsToken: "oauth_token"; audience?: string[] },
  ): Promise<{ isAuthenticated: boolean; reason?: string | null; message?: string | null; toAuth(): unknown }>;
  idPOAuthAccessToken: { verify(token: string): Promise<unknown> };
};

export type McpAuthResult =
  | { ok: true; authInfo: AuthInfo; userId: string }
  | { ok: false; status: 401 }
  | { ok: false; status: 403; scope: string };

/**
 * What kind of token was sent, for the rejection log. Never the token itself:
 * only Clerk's public prefix, or a JWT's typ header and the non-secret claims
 * that say what it is for.
 */
function tokenShape(token: string): string {
  if (token.startsWith("oat_")) return "Clerk OAuth access token (oat_)";
  const parts = token.split(".");
  if (parts.length === 3) {
    try {
      const header = JSON.parse(Buffer.from(parts[0]!, "base64url").toString()) as { typ?: string };
      const payload = JSON.parse(Buffer.from(parts[1]!, "base64url").toString()) as { aud?: unknown; nonce?: unknown; sid?: unknown };
      const kind = payload.nonce !== undefined || typeof payload.aud === "string" && !payload.aud.startsWith("http") ? "looks like an ID token" : payload.sid !== undefined ? "looks like a session token" : "JWT";
      return `JWT typ=${header.typ ?? "none"}, ${kind}`;
    } catch {
      return "three-part token that isn't a JWT";
    }
  }
  return `opaque, starts "${token.slice(0, 4)}", length ${token.length}`;
}

/** True when Clerk recognises the token and it carries no audience. False on any error. */
async function hasNoAudience(clerk: McpClerk, token: string): Promise<boolean> {
  try {
    const verified = await clerk.idPOAuthAccessToken.verify(token);
    const aud = (verified as { aud?: unknown }).aud;
    return aud === undefined || aud === null || aud === "" || (Array.isArray(aud) && aud.length === 0);
  } catch (err) {
    // Clerk's authenticateRequest collapses API failures into "Unexpected
    // error"; this is the only place its real reason (code, message) shows.
    const e = err as { status?: number; errors?: { code?: string; message?: string; longMessage?: string }[]; message?: string };
    const detail = e.errors?.map((x) => `${x.code ?? "?"}: ${x.longMessage ?? x.message ?? ""}`).join("; ") ?? e.message;
    console.warn(`[mcp] Clerk verify failed (status=${e.status ?? "?"}): ${detail}`);
    return false;
  }
}

// Each OAuth client's scopes, logged once per server instance, so ops can see
// what the connectors' tokens carry before requiring a scope.
const seenClients = new Set<string>();
function noteClient(clientId: string, audience: "EisenQ" | "none", scopes: string[]) {
  if (seenClients.has(clientId) || seenClients.size >= 100) return;
  seenClients.add(clientId);
  console.info(`[mcp] token seen: client ${clientId}, audience ${audience}, scopes [${scopes.join(" ")}]`);
}

/** Checks the bearer token of one /api/mcp request. */
export async function authenticateMcpRequest(
  req: Request,
  token: string,
  clerk: McpClerk,
  policy: McpTokenPolicy = mcpTokenPolicy(),
): Promise<McpAuthResult> {
  let state = await clerk.authenticateRequest(req, { acceptsToken: "oauth_token", audience: acceptedAudiences() });
  let audience: "EisenQ" | "none" = "EisenQ";
  if (!state.isAuthenticated && (await hasNoAudience(clerk, token))) {
    // A token bound to some OTHER audience failed above and is never retried
    // here: only one with no audience at all.
    state = await clerk.authenticateRequest(req, { acceptsToken: "oauth_token" });
    audience = "none";
  }
  const authInfo = verifyClerkToken(state.toAuth() as Parameters<typeof verifyClerkToken>[0], token);
  const userId = authInfo?.extra?.userId;
  if (!authInfo || typeof userId !== "string") {
    console.warn("[mcp] token rejected:", state.reason ?? "unknown", state.message ?? "", `(token shape: ${tokenShape(token)})`);
    return { ok: false, status: 401 };
  }
  const scopes = Array.isArray(authInfo.scopes) ? authInfo.scopes : [];
  noteClient(authInfo.clientId, audience, scopes);

  if (audience === "none") {
    if (policy.noAudienceClients === null) {
      console.warn(
        `[mcp] accepted a token without an audience from client ${authInfo.clientId}. ` +
          "Once MCP_NO_AUDIENCE_CLIENT_IDS is set, a token like this is refused unless that list names its client.",
      );
    } else if (!policy.noAudienceClients.includes(authInfo.clientId)) {
      console.warn(`[mcp] refused a token without an audience from client ${authInfo.clientId}: not in MCP_NO_AUDIENCE_CLIENT_IDS`);
      return { ok: false, status: 401 };
    }
  }

  if (policy.requiredScope && !scopes.includes(policy.requiredScope)) {
    console.warn(`[mcp] refused a token from client ${authInfo.clientId}: no ${policy.requiredScope} scope (it has [${scopes.join(" ")}])`);
    return { ok: false, status: 403, scope: policy.requiredScope };
  }

  return { ok: true, authInfo, userId };
}

/** RFC 6750's answer to a token without the required scope. */
export function insufficientScope(scope: string) {
  return new Response(JSON.stringify({ error: "This connection is missing EisenQ's permission. Reconnect EisenQ in your AI app." }), {
    status: 403,
    headers: {
      "Content-Type": "application/json",
      "WWW-Authenticate": `Bearer error="insufficient_scope", scope="${scope}", resource_metadata="${MCP_METADATA_URL}"`,
    },
  });
}
