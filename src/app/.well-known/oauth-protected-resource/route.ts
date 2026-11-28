import { metadataCorsOptionsRequestHandler } from "@clerk/mcp-tools/next";
import { protectedResourceMetadata } from "~/server/mcp-settings";

// Same RFC 9728 metadata as /.well-known/oauth-protected-resource/api/mcp,
// at the site root. Clients given only the host (Muse / Meta AI) look here
// instead of at the path-suffixed URL.
const corsHandler = metadataCorsOptionsRequestHandler();

export { protectedResourceMetadata as GET, corsHandler as OPTIONS };
