import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// "No leftovers" (edwinder237/socle#103): no module nobody imports, no
// exported function nobody calls, no environment variable read outside the
// src/env.js schema, and none of the files the review found unused.
// src/vendor is Socle's copy, checked by its own tests, and left out.

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SRC = join(ROOT, "src");

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? walk(path) : [path];
  });
}

const isCode = (f: string) => /\.(ts|tsx|js|mjs)$/.test(f);
const isTest = (f: string) => f.endsWith(".test.ts") || f.startsWith(join(SRC, "test") + "/");
const code = walk(SRC).filter((f) => isCode(f) && !f.startsWith(join(SRC, "vendor") + "/"));
const production = [...code.filter((f) => !isTest(f)), join(ROOT, "next.config.js")];
const rel = (f: string) => relative(ROOT, f);

function resolveImport(from: string, spec: string): string | null {
  const base = spec.startsWith("~/") ? join(SRC, spec.slice(2)) : spec.startsWith(".") ? resolve(dirname(from), spec) : null;
  if (!base) return null;
  for (const candidate of [base, `${base}.ts`, `${base}.tsx`, `${base}.js`, join(base, "index.ts")]) {
    if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
  }
  return null;
}

const imported = new Set(
  production.flatMap((file) =>
    [...readFileSync(file, "utf8").matchAll(/(?:from\s+|import\s*\(\s*|import\s+)["']([^"']+)["']/g)]
      .map((m) => resolveImport(file, m[1]!))
      .filter((f): f is string => f !== null),
  ),
);

// Prepared, not switched on: a module written and tested ahead of the routes
// and screens that will use it, each with the plan it waits for. It's left
// out of the two checks below, and comes off this list in the change that
// first imports it: the last test here fails if it's still listed then.
const PREPARED = new Set([
  // Socle's Availability client (docs/integrations/socle-availability.md).
  join(SRC, "server/socle-availability.ts"),
]);

// Modules that are reached some other way than an import.
const entryPoint = (f: string) =>
  /\/(page|layout|route|manifest|middleware)\.tsx?$/.test(f) || f === join(SRC, "env.js") || f === join(SRC, "middleware.ts");

describe("no leftovers", () => {
  it("every module is imported by the app", () => {
    const unused = production.filter((f) => f.startsWith(SRC) && !entryPoint(f) && !imported.has(f) && !PREPARED.has(f)).map(rel);
    expect(unused).toEqual([]);
  });

  it("every exported function and component is used somewhere", () => {
    const sources = production.map((f) => readFileSync(f, "utf8"));
    const unused: string[] = [];
    for (const file of production.filter((f) => /\/src\/(components|hooks|lib|server)\//.test(f) && !PREPARED.has(f))) {
      const text = readFileSync(file, "utf8");
      for (const m of text.matchAll(/^export\s+(?:async\s+)?(?:function\*?|const)\s+([A-Za-z_$][\w$]*)/gm)) {
        const word = new RegExp(`\\b${m[1]!.replace(/\$/g, "\\$")}\\b`, "g");
        const uses = sources.reduce((n, s) => n + (s.match(word)?.length ?? 0), 0);
        if (uses < 2) unused.push(`${rel(file)}: ${m[1]}`);
      }
    }
    expect(unused).toEqual([]);
  });

  it("lists a module as prepared only while it exists and nothing imports it", () => {
    for (const file of PREPARED) {
      expect(existsSync(file), `${rel(file)} is listed as prepared but doesn't exist`).toBe(true);
      expect(imported.has(file), `${rel(file)} is imported now: take it off PREPARED`).toBe(false);
    }
  });

  it("every environment variable the app reads is in the src/env.js schema", () => {
    const schema = readFileSync(join(SRC, "env.js"), "utf8");
    const listed = new Set([...schema.matchAll(/^\s+([A-Z][A-Z0-9_]+): process\.env\./gm)].map((m) => m[1]!));
    const missing = production
      .filter((f) => f !== join(SRC, "env.js"))
      .flatMap((f) => [...readFileSync(f, "utf8").matchAll(/process\.env\.([A-Z][A-Z0-9_]+)/g)].map((m) => `${rel(f)}: ${m[1]}`))
      .filter((entry) => !listed.has(entry.split(": ")[1]!));
    expect(missing).toEqual([]);
  });

  it("has no template stubs left in src/env.js", () => {
    expect(readFileSync(join(SRC, "env.js"), "utf8")).not.toMatch(/CLIENTVAR|Specify your|useful for Docker/);
  });

  it("has none of the files the review found unused", () => {
    for (const path of ["scripts/triage-test.mjs", "screenshots", "src/components/NotificationBell.tsx"]) {
      expect(existsSync(join(ROOT, path)), path).toBe(false);
    }
  });
});
