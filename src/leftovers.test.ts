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

// The one exception, for one file: Socle's Availability client
// (src/server/socle-availability.ts) may export what only Socle's sign-in will
// use, which waits for Socle's shared client
// (docs/integrations/socle-availability.md). The module itself must be
// imported like any other. The last test here fails once nothing in it waits
// any more, so the exception goes then.
const WAITS_FOR_SIGN_IN = join(SRC, "server/socle-availability.ts");

// Modules that are reached some other way than an import.
const entryPoint = (f: string) =>
  /\/(page|layout|route|manifest|middleware)\.tsx?$/.test(f) || f === join(SRC, "env.js") || f === join(SRC, "middleware.ts");

/** The functions and constants a file exports that no production code uses. */
function unusedExports(file: string, sources: string[]): string[] {
  const unused: string[] = [];
  for (const m of readFileSync(file, "utf8").matchAll(/^export\s+(?:async\s+)?(?:function\*?|const)\s+([A-Za-z_$][\w$]*)/gm)) {
    const word = new RegExp(`\\b${m[1]!.replace(/\$/g, "\\$")}\\b`, "g");
    const uses = sources.reduce((n, s) => n + (s.match(word)?.length ?? 0), 0);
    if (uses < 2) unused.push(`${rel(file)}: ${m[1]}`);
  }
  return unused;
}

describe("no leftovers", () => {
  it("every module is imported by the app", () => {
    const unused = production.filter((f) => f.startsWith(SRC) && !entryPoint(f) && !imported.has(f)).map(rel);
    expect(unused).toEqual([]);
  });

  it("every exported function and component is used somewhere", () => {
    const sources = production.map((f) => readFileSync(f, "utf8"));
    const unused: string[] = [];
    for (const file of production.filter((f) => /\/src\/(components|hooks|lib|server)\//.test(f))) {
      unused.push(...unusedExports(file, sources));
    }
    expect(unused.filter((entry) => !entry.startsWith(`${rel(WAITS_FOR_SIGN_IN)}: `))).toEqual([]);
  });

  it("keeps the sign-in exception only while something in that one file waits", () => {
    const sources = production.map((f) => readFileSync(f, "utf8"));
    expect(imported.has(WAITS_FOR_SIGN_IN), "the client must be imported by the app").toBe(true);
    // Only what the sign-in will check may wait: the scopes it asks for.
    expect(unusedExports(WAITS_FOR_SIGN_IN, sources)).toEqual([`${rel(WAITS_FOR_SIGN_IN)}: AVAILABILITY_SCOPES`]);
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
