import { clerkClient } from "@clerk/nextjs/server";
import { authenticateMcpRequest, insufficientScope, type McpClerk } from "~/server/mcp-auth";
import { handleVerifiedMcpRequest, unauthorized } from "~/server/mcp-handler";

// AI connectors endpoint: add https://www.eisenq.app/api/mcp as a custom
// connector in Claude or ChatGPT. Stateless — every request is authenticated
// here, then checked against the person's AI connector settings and served by
// ~/server/mcp-handler.
//
// Public in middleware.ts on purpose: the token is checked here
// (~/server/mcp-auth: audience, OAuth client and scope), so a Clerk token
// issued for some other resource is refused.

export const dynamic = "force-dynamic";

async function handler(req: Request): Promise<Response> {
  const token = /^Bearer (.+)$/i.exec(req.headers.get("authorization") ?? "")?.[1];
  if (!token) return unauthorized();

  const result = await authenticateMcpRequest(req, token, (await clerkClient()) as unknown as McpClerk);
  if (!result.ok) return result.status === 403 ? insufficientScope(result.scope) : unauthorized();

  return handleVerifiedMcpRequest(req, result.authInfo, result.userId);
}

export { handler as GET, handler as POST, handler as DELETE };
