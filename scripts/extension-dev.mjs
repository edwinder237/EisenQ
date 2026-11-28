// Writes a dev build of the capture extension to .extension-dev/ (ignored by
// git): a copy of extension/ whose manifest also lets http://localhost message
// it, so the connect flow can be tried against `pnpm dev`. The extension trusts
// localhost only in such a build (extension/lib/config.js).
//
//   pnpm extension:dev     then Load unpacked → .extension-dev
//
// The production extension is extension/ itself, loaded as it is.

import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";

export const DEV_MATCH = "http://localhost/*";

/** The dev build's manifest: the production one, plus localhost, and named as a dev build. */
export function devManifest(manifest) {
  const matches = manifest.externally_connectable?.matches ?? [];
  return {
    ...manifest,
    name: `${manifest.name} (dev)`,
    externally_connectable: {
      ...manifest.externally_connectable,
      matches: matches.includes(DEV_MATCH) ? matches : [DEV_MATCH, ...matches],
    },
  };
}

function build() {
  const source = fileURLToPath(new URL("../extension/", import.meta.url));
  const target = fileURLToPath(new URL("../.extension-dev/", import.meta.url));
  rmSync(target, { recursive: true, force: true });
  mkdirSync(target, { recursive: true });
  cpSync(source, target, { recursive: true, filter: (path) => !path.endsWith(".test.ts") });
  const manifest = JSON.parse(readFileSync(`${source}manifest.json`, "utf8"));
  writeFileSync(`${target}manifest.json`, `${JSON.stringify(devManifest(manifest), null, 2)}\n`);
  console.log(`Dev build written to ${target}. Load it unpacked in chrome://extensions.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) build();
