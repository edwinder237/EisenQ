import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { devManifest } from "../../scripts/extension-dev.mjs";
import { DEFAULT_APP_ORIGIN, getAppOrigin, isTrustedOrigin } from "./config.js";

// Which app may hand the capture extension a token, and where it sends
// captures. The extension Marc loads (this folder) trusts only eisenq.app; a
// dev build (`pnpm extension:dev`) also trusts http://localhost.

type Manifest = { externally_connectable?: { matches?: string[] }; name?: string };

const folder = fileURLToPath(new URL("..", import.meta.url));
const production = JSON.parse(readFileSync(`${folder}/manifest.json`, "utf8")) as Manifest;
const dev = devManifest(production) as Manifest;

function load(manifest: Manifest, appOrigin?: string) {
  vi.stubGlobal("chrome", {
    runtime: { getManifest: () => manifest },
    storage: { sync: { get: async () => (appOrigin === undefined ? {} : { appOrigin }) } },
  });
}

afterEach(() => vi.unstubAllGlobals());

describe("the extension as loaded from extension/", () => {
  it("trusts eisenq.app and nothing on localhost", () => {
    load(production);
    expect(isTrustedOrigin("https://www.eisenq.app")).toBe(true);
    expect(isTrustedOrigin("https://eisenq.app")).toBe(true);
    expect(isTrustedOrigin("http://localhost:3000")).toBe(false);
    expect(isTrustedOrigin("http://localhost")).toBe(false);
    expect(isTrustedOrigin("http://www.eisenq.app")).toBe(false);
    expect(isTrustedOrigin("https://www.eisenq.app.example.com")).toBe(false);
    expect(production.externally_connectable?.matches).not.toContain("http://localhost/*");
  });

  it("sends captures to eisenq.app even if localhost or an old address was saved", async () => {
    for (const saved of ["http://localhost:3000", "https://eisenq-old.vercel.app", "https://example.com"]) {
      load(production, saved);
      expect(await getAppOrigin()).toBe(DEFAULT_APP_ORIGIN);
    }
    load(production, "https://eisenq.app/");
    expect(await getAppOrigin()).toBe("https://eisenq.app");
  });

  it("names no vercel.app address anywhere", () => {
    for (const dir of [folder, `${folder}/lib`]) {
      for (const file of readdirSync(dir).filter((f) => /\.(js|json|html)$/.test(f))) {
        expect(readFileSync(`${dir}/${file}`, "utf8"), file).not.toMatch(/vercel\.app/);
      }
    }
  });
});

describe("a dev build", () => {
  it("lets localhost message it, trusts it, and says it's a dev build", async () => {
    expect(dev.externally_connectable?.matches).toContain("http://localhost/*");
    expect(dev.name).toMatch(/dev/i);
    load(dev, "http://localhost:3000");
    expect(isTrustedOrigin("http://localhost:3000")).toBe(true);
    expect(await getAppOrigin()).toBe("http://localhost:3000");
  });

  it("leaves the production manifest as it was", () => {
    expect(production.externally_connectable?.matches).not.toContain("http://localhost/*");
  });
});
