import { type NextRequest, NextResponse } from "next/server";
import { sessionUserId } from "~/server/session";
import { z } from "zod";
import { userSettingsCollection } from "~/server/db";
import { refuseErased } from "~/server/account-erasure";
import { encrypt, decrypt } from "~/server/crypto";
import { NOT_CONFIGURED, icalFeedStatus, secretStatus, type SecretStatus } from "~/lib/secret-status";
import { mcpResourceUrl, mcpSettingsUpdateSchema, mcpUpdateToSet, normalizeMcpSettings } from "~/server/mcp-settings";
import { soclePersonFor } from "~/server/socle-connection";

const MAX_FEEDS = 10;

const updateSettingsSchema = z.object({
  geminiApiKey: z.string().max(200).optional(),
  // The browser never holds the saved feeds' addresses, so it names the ones
  // to keep by position in the saved list, and sends only new ones.
  icalFeeds: z
    .object({
      keep: z.array(z.number().int().min(0).max(MAX_FEEDS - 1)).max(MAX_FEEDS),
      add: z.array(z.string().url()).max(MAX_FEEDS),
    })
    .refine((f) => new Set(f.keep).size + f.add.length <= MAX_FEEDS, `At most ${MAX_FEEDS} calendar feeds`)
    .optional(),
  autoArchiveCompleted: z.boolean().optional(),
  yearFocus: z.string().max(120).optional(),
  financeApiUrl: z.string().max(500).optional(),
  financeApiKey: z.string().max(200).optional(),
  financeUserId: z.string().max(200).optional(),
  myndlistApiUrl: z.string().max(500).optional(),
  myndlistApiKey: z.string().max(200).optional(),
  anthropicApiKey: z.string().max(300).optional(),
  mcp: mcpSettingsUpdateSchema.optional(),
});

/** Whether a key is saved, and its last four characters. Never the key. */
function keyStatus(enc: string | undefined): SecretStatus {
  if (!enc) return NOT_CONFIGURED;
  try { return secretStatus(decrypt(enc)); } catch { return NOT_CONFIGURED; /* corrupt/rotated key */ }
}

function savedFeeds(enc: string | undefined): string[] {
  if (!enc) return [];
  try { return JSON.parse(decrypt(enc)) as string[]; } catch { return []; /* corrupt/rotated key */ }
}

function plain(enc: string | undefined): string {
  if (!enc) return "";
  try { return decrypt(enc); } catch { return ""; /* corrupt/rotated key */ }
}

// Keys and calendar feeds stay on the server: the browser gets whether each
// is saved and its last four characters ({ configured, last4 }), so Settings
// can show "configured · …last4". The routes that use them read them here.
export async function GET() {
  try {
    const userId = await sessionUserId();
    if (!userId) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const doc = await userSettingsCollection.findOne({ userId });

    return NextResponse.json(
      {
        geminiApiKey: keyStatus(doc?.geminiApiKeyEnc),
        anthropicApiKey: keyStatus(doc?.anthropicApiKeyEnc),
        financeApiKey: keyStatus(doc?.financeApiKeyEnc),
        myndlistApiKey: keyStatus(doc?.myndlistApiKeyEnc),
        icalFeeds: savedFeeds(doc?.icalUrlsEnc).map(icalFeedStatus),
        // Addresses and an account ID, not keys: shown so they can be edited.
        financeApiUrl: plain(doc?.financeApiUrlEnc),
        financeUserId: plain(doc?.financeUserIdEnc),
        myndlistApiUrl: plain(doc?.myndlistApiUrlEnc),
        autoArchiveCompleted: doc?.autoArchiveCompleted ?? false,
        yearFocus: doc?.yearFocus ?? "",
        // The AI connectors tab shows the address to paste into an AI app.
        mcpConnectorUrl: mcpResourceUrl(),
        // Availability's beta: whether this account is offered it (one is),
        // and whether a Socle token is saved. Never the token.
        socle: { offered: soclePersonFor(userId) !== null, connected: !!doc?.socleTokensEnc },
        // The daily counter is internal; everything else feeds the AI connectors tab.
        mcp: (({ writes: _writes, ...rest }) => rest)(normalizeMcpSettings(doc?.mcp)),
      },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch {
    return NextResponse.json({ error: "Failed to load settings" }, { status: 500 });
  }
}

export async function PUT(request: NextRequest) {
  try {
    const userId = await sessionUserId();
    if (!userId) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const rawBody: unknown = await request.json();
    const parsed = updateSettingsSchema.safeParse(rawBody);
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Invalid request data", details: parsed.error.flatten() },
        { status: 400 }
      );
    }

    const { geminiApiKey, icalFeeds, autoArchiveCompleted, yearFocus, financeApiUrl, financeApiKey, financeUserId, myndlistApiUrl, myndlistApiKey, anthropicApiKey, mcp } = parsed.data;

    const set: Record<string, unknown> = { updatedAt: new Date() };
    const unset: Record<string, ""> = {};

    if (geminiApiKey !== undefined) {
      if (geminiApiKey.trim()) set.geminiApiKeyEnc = encrypt(geminiApiKey.trim());
      else unset.geminiApiKeyEnc = "";
    }
    if (icalFeeds !== undefined) {
      const current = icalFeeds.keep.length ? savedFeeds((await userSettingsCollection.findOne({ userId }))?.icalUrlsEnc) : [];
      const kept = [...new Set(icalFeeds.keep)].sort((a, b) => a - b).map((i) => current[i]).filter((u): u is string => !!u);
      const next = [...new Set([...kept, ...icalFeeds.add.map((u) => u.trim())])].slice(0, MAX_FEEDS);
      if (next.length) set.icalUrlsEnc = encrypt(JSON.stringify(next));
      else unset.icalUrlsEnc = "";
    }
    if (autoArchiveCompleted !== undefined) {
      set.autoArchiveCompleted = autoArchiveCompleted;
    }
    if (yearFocus !== undefined) {
      if (yearFocus.trim()) set.yearFocus = yearFocus.trim();
      else unset.yearFocus = "";
    }
    if (financeApiUrl !== undefined) {
      if (financeApiUrl.trim()) set.financeApiUrlEnc = encrypt(financeApiUrl.trim());
      else unset.financeApiUrlEnc = "";
    }
    if (financeApiKey !== undefined) {
      if (financeApiKey.trim()) set.financeApiKeyEnc = encrypt(financeApiKey.trim());
      else unset.financeApiKeyEnc = "";
    }
    if (financeUserId !== undefined) {
      if (financeUserId.trim()) set.financeUserIdEnc = encrypt(financeUserId.trim());
      else unset.financeUserIdEnc = "";
    }
    if (myndlistApiUrl !== undefined) {
      if (myndlistApiUrl.trim()) set.myndlistApiUrlEnc = encrypt(myndlistApiUrl.trim());
      else unset.myndlistApiUrlEnc = "";
    }
    if (myndlistApiKey !== undefined) {
      if (myndlistApiKey.trim()) set.myndlistApiKeyEnc = encrypt(myndlistApiKey.trim());
      else unset.myndlistApiKeyEnc = "";
    }
    if (anthropicApiKey !== undefined) {
      if (anthropicApiKey.trim()) set.anthropicApiKeyEnc = encrypt(anthropicApiKey.trim());
      else unset.anthropicApiKeyEnc = "";
    }

    // Dot paths, so saving the tab never touches connected apps or the log.
    if (mcp) Object.assign(set, mcpUpdateToSet(mcp));

    const update: Record<string, unknown> = {
      $set: set,
      $setOnInsert: { userId, createdAt: new Date() },
    };
    if (Object.keys(unset).length) update.$unset = unset;

    await refuseErased(userId);
    await userSettingsCollection.updateOne({ userId }, update, { upsert: true });

    return NextResponse.json({ success: true }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return NextResponse.json({ error: "Failed to save settings" }, { status: 500 });
  }
}
