import { metadataCorsOptionsRequestHandler } from "@clerk/mcp-tools/next";
import { protectedResourceMetadata } from "~/server/mcp-settings";

// RFC 9728 protected-resource metadata for the AI connectors endpoint. Claude
// and ChatGPT read this after a 401 from /api/mcp to learn that Clerk is the
// sign-in server, then send the person through the normal EisenQ sign-in.
const corsHandler = metadataCorsOptionsRequestHandler();

export { protectedResourceMetadata as GET, corsHandler as OPTIONS };
