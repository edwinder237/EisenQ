import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clerkClient } from "@clerk/nextjs/server";
import { handleVerifiedMcpRequest } from "~/server/mcp-handler";
import { OWNER } from "~/test/helpers";

// POST /api/mcp: only a Clerk OAuth token issued for EisenQ gets through.
// Clerk is stubbed: each made-up token below stands for one Clerk would
// recognise, with its audience, OAuth client and scopes.

const testEnv = vi.hoisted(() => ({
  MCP_ORIGIN: undefined as string | undefined,
  MCP_NO_AUDIENCE_CLIENT_IDS: undefined as string | undefined,
  MCP_REQUIRED_SCOPE: undefined as string | undefined,
}));

vi.mock("~/env", () => ({ env: testEnv }));
vi.mock("~/server/db", () => import("~/test/fake-db"));
vi.mock("@clerk/nextjs/server", () => ({ auth: vi.fn(), clerkClient: vi.fn() }));
vi.mock("~/server/mcp-handler", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  handleVerifiedMcpRequest: vi.fn(async () => new Response("served", { status: 200 })),
}));

const EISENQ = "https://www.eisenq.app/api/mcp";

type FakeToken = { aud?: string[]; clientId: string; scopes: string[]; userId: string };
const TOKENS: Record<string, FakeToken> = {
  // Claude and ChatGPT send RFC 8707's resource, so Clerk binds the token to EisenQ.
  oat_bound: { aud: [EISENQ], clientId: "client_bound", scopes: ["profile", "email"], userId: OWNER },
  oat_bare_host: { aud: ["https://eisenq.app/api/mcp/"], clientId: "client_bound", scopes: ["profile"], userId: OWNER },
  // Issued for some other API on the same Clerk instance.
  oat_elsewhere: { aud: ["https://api.example.com"], clientId: "client_elsewhere", scopes: ["profile"], userId: OWNER },
  // Apps that sign in without resource (Muse, for one) get no audience at all.
  oat_noaud_listed: { clientId: "client_listed", scopes: ["profile", "email"], userId: OWNER },
  oat_noaud_stranger: { clientId: "client_stranger", scopes: ["profile"], userId: OWNER },
  oat_scoped: { aud: [EISENQ], clientId: "client_bound", scopes: ["profile", "eisenq:tasks"], userId: OWNER },
  oat_other_host: { aud: ["https://eisenq.example.org/api/mcp"], clientId: "client_bound", scopes: ["profile"], userId: OWNER },
};

const bearerOf = (req: Request) => /^Bearer (.+)$/i.exec(req.headers.get("authorization") ?? "")?.[1] ?? "";

function fakeClerk() {
  return {
    authenticateRequest: vi.fn(async (req: Request, opts: { acceptsToken: string; audience?: string[] }) => {
      const t = TOKENS[bearerOf(req)];
      const audOk = !opts.audience || (t?.aud?.some((a) => opts.audience!.includes(a)) ?? false);
      const ok = !!t && audOk;
      return {
        isAuthenticated: ok,
        reason: ok ? null : "token-invalid",
        message: ok ? null : t ? "OAuth audience mismatch" : "OAuth token not found",
        toAuth: () =>
          ok
            ? { isAuthenticated: true, tokenType: "oauth_token", clientId: t.clientId, scopes: t.scopes, userId: t.userId }
            : { isAuthenticated: false, tokenType: "oauth_token" },
      };
    }),
    idPOAuthAccessToken: {
      verify: vi.fn(async (token: string) => {
        const t = TOKENS[token];
        if (!t) throw Object.assign(new Error("Not Found"), { status: 404 });
        return { aud: t.aud, clientId: t.clientId, scopes: t.scopes };
      }),
    },
  };
}

let clerk: ReturnType<typeof fakeClerk>;
let logs: string[];

async function call(token: string | null) {
  const { POST } = await import("~/app/api/mcp/route");
  return POST(
    new Request(EISENQ, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    }),
  );
}

beforeEach(() => {
  Object.assign(testEnv, { MCP_ORIGIN: undefined, MCP_NO_AUDIENCE_CLIENT_IDS: undefined, MCP_REQUIRED_SCOPE: undefined });
  clerk = fakeClerk();
  vi.mocked(clerkClient).mockResolvedValue(clerk as never);
  vi.mocked(handleVerifiedMcpRequest).mockClear();
  logs = [];
  for (const level of ["info", "warn", "error", "log"] as const) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => void logs.push(args.map(String).join(" ")));
  }
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("POST /api/mcp: the token check", () => {
  it("serves a token issued for EisenQ's connector address, as the person it was issued to", async () => {
    const res = await call("oat_bound");
    expect(res.status).toBe(200);
    expect(vi.mocked(handleVerifiedMcpRequest).mock.calls[0]?.[2]).toBe(OWNER);
    expect(vi.mocked(handleVerifiedMcpRequest).mock.calls[0]?.[1].clientId).toBe("client_bound");
  });

  it("accepts the address typed without www or with a trailing slash", async () => {
    expect((await call("oat_bare_host")).status).toBe(200);
  });

  it("refuses no token, an unknown token, and a token issued for another resource", async () => {
    for (const token of [null, "oat_unknown", "oat_elsewhere"]) {
      const res = await call(token);
      expect(res.status).toBe(401);
      expect(res.headers.get("www-authenticate")).toContain("resource_metadata=");
    }
    expect(handleVerifiedMcpRequest).not.toHaveBeenCalled();
  });

  it("keeps a token without an audience working while no allowlist is set, and logs its client", async () => {
    const res = await call("oat_noaud_stranger");
    expect(res.status).toBe(200);
    const line = logs.find((l) => l.includes("client_stranger") && l.includes("without an audience"));
    expect(line).toContain("MCP_NO_AUDIENCE_CLIENT_IDS");
  });

  it("with MCP_NO_AUDIENCE_CLIENT_IDS set, accepts a token without an audience only from a listed client", async () => {
    testEnv.MCP_NO_AUDIENCE_CLIENT_IDS = "client_other, client_listed";
    expect((await call("oat_noaud_listed")).status).toBe(200);

    const refused = await call("oat_noaud_stranger");
    expect(refused.status).toBe(401);
    expect(logs.some((l) => l.includes("refused") && l.includes("client_stranger"))).toBe(true);
    expect(handleVerifiedMcpRequest).toHaveBeenCalledTimes(1);
  });

  it("never lets the allowlist touch a token issued for EisenQ", async () => {
    testEnv.MCP_NO_AUDIENCE_CLIENT_IDS = "client_listed";
    expect((await call("oat_bound")).status).toBe(200);
  });

  it("with MCP_REQUIRED_SCOPE set, answers 403 insufficient_scope to a token without it", async () => {
    testEnv.MCP_REQUIRED_SCOPE = "eisenq:tasks";
    const res = await call("oat_bound");
    expect(res.status).toBe(403);
    const challenge = res.headers.get("www-authenticate") ?? "";
    expect(challenge).toContain('error="insufficient_scope"');
    expect(challenge).toContain('scope="eisenq:tasks"');
    expect(challenge).toContain("resource_metadata=");
    expect(logs.some((l) => l.includes("eisenq:tasks") && l.includes("client_bound"))).toBe(true);

    expect((await call("oat_scoped")).status).toBe(200);
  });

  it("checks no scope while MCP_REQUIRED_SCOPE is unset", async () => {
    expect((await call("oat_bound")).status).toBe(200);
  });

  it("never logs a token or the person's ID", async () => {
    testEnv.MCP_NO_AUDIENCE_CLIENT_IDS = "client_listed";
    testEnv.MCP_REQUIRED_SCOPE = "eisenq:tasks";
    for (const token of Object.keys(TOKENS)) await call(token);
    await call("oat_unknown");
    const all = logs.join("\n");
    for (const token of [...Object.keys(TOKENS), "oat_unknown"]) expect(all).not.toContain(token);
    expect(all).not.toContain(OWNER);
  });
});

describe("MCP_ORIGIN: the address AI connectors use", () => {
  it("is https://www.eisenq.app unless set", async () => {
    const res = await call(null);
    expect(res.headers.get("www-authenticate")).toBe(
      'Bearer resource_metadata="https://www.eisenq.app/.well-known/oauth-protected-resource/api/mcp"',
    );
    expect((await call("oat_other_host")).status).toBe(401);
  });

  it("moves the accepted audience and the metadata address with it", async () => {
    testEnv.MCP_ORIGIN = "https://eisenq.example.org/";
    expect((await call("oat_other_host")).status).toBe(200);
    expect((await call("oat_bound")).status).toBe(401);
    expect((await call(null)).headers.get("www-authenticate")).toBe(
      'Bearer resource_metadata="https://eisenq.example.org/.well-known/oauth-protected-resource/api/mcp"',
    );
  });
});

describe("GET /.well-known/oauth-protected-resource/api/mcp", () => {
  beforeEach(() => {
    vi.stubEnv("NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY", `pk_test_${Buffer.from("clerk.example.test$").toString("base64")}`);
  });
  afterEach(() => vi.unstubAllEnvs());

  async function metadata() {
    const { GET } = await import("~/app/.well-known/oauth-protected-resource/api/mcp/route");
    const res = GET(new Request("https://www.eisenq.app/.well-known/oauth-protected-resource/api/mcp"));
    return (await res.json()) as { resource: string; scopes_supported?: string[] };
  }

  it("names the address from MCP_ORIGIN", async () => {
    testEnv.MCP_ORIGIN = "https://eisenq.example.org";
    expect((await metadata()).resource).toBe("https://eisenq.example.org/api/mcp");
  });

  it("names EisenQ's connector address, and a scope only when one is required", async () => {
    expect(await metadata()).toMatchObject({ resource: EISENQ });
    expect((await metadata()).scopes_supported).toBeUndefined();
    testEnv.MCP_REQUIRED_SCOPE = "eisenq:tasks";
    expect((await metadata()).scopes_supported).toEqual(["eisenq:tasks"]);
  });
});
