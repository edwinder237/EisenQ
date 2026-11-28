// Reads the app's own code under src/, for the tests that check its shape:
// where collections are opened (src/server/account-erasure.test.ts), and that
// every write that can create a person's document is guarded against a
// deleted account (src/server/account-erasure-writes.test.ts). Each check
// parses the code with TypeScript and looks at each call, not at each file.

import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** A file of code, by its path under src/. */
export interface Source {
  file: string;
  text: string;
}

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? walk(path) : [path];
  });
}

/** Every file of the app's code under src/: no test, and nothing in src/test. */
export function appSources(): Source[] {
  return walk(SRC)
    .filter((f) => /\.(ts|tsx|js|mjs)$/.test(f) && !f.endsWith(".test.ts") && !f.startsWith(join(SRC, "test") + "/"))
    .map((f) => ({ file: relative(SRC, f), text: readFileSync(f, "utf8") }));
}

function parse({ file, text }: Source): ts.SourceFile {
  const kind = file.endsWith(".tsx") ? ts.ScriptKind.TSX : /\.m?js$/.test(file) ? ts.ScriptKind.JS : ts.ScriptKind.TS;
  return ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, kind);
}

/** Every call in `node`; inside nested functions too, unless `ownOnly`. */
function callsIn(node: ts.Node, ownOnly = false): ts.CallExpression[] {
  const found: ts.CallExpression[] = [];
  const visit = (n: ts.Node) => {
    if (ownOnly && n !== node && ts.isFunctionLike(n)) return;
    if (ts.isCallExpression(n)) found.push(n);
    ts.forEachChild(n, visit);
  };
  visit(node);
  return found;
}

/** `x.name(…)`: the method's name, or null for any other call. */
const methodOf = (call: ts.CallExpression) =>
  ts.isPropertyAccessExpression(call.expression) ? call.expression.name.text : null;

/** `x.name(…)` or `name(…)`: the function's name. */
const calleeName = (call: ts.CallExpression) =>
  ts.isIdentifier(call.expression) ? call.expression.text : methodOf(call);

const where = (source: ts.SourceFile, node: ts.Node) =>
  `${source.fileName}:${source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1}`;

/** Each collection opened with `.collection(…)` or `.createCollection(…)`: where, and its name as written. */
export function openedCollections(sources: readonly Source[]): { at: string; name: string }[] {
  return sources.flatMap((s) => {
    const source = parse(s);
    return callsIn(source)
      .filter((call) => ["collection", "createCollection"].includes(methodOf(call) ?? ""))
      .map((call) => ({ at: where(source, call), name: call.arguments[0]?.getText(source) ?? "" }));
  });
}

const INSERTS = new Set(["insertOne", "insertMany"]);
const MAY_UPSERT = new Set(["updateOne", "updateMany", "replaceOne", "findOneAndUpdate", "findOneAndReplace", "bulkWrite"]);
const GUARDS = new Set(["refuseErased", "isErased"]);

/** Whether a write's arguments can create a document: `upsert` not set to false, or a bulk `insertOne`. */
function creates(args: readonly ts.Node[]): boolean {
  const visit = (n: ts.Node): boolean => {
    if (ts.isShorthandPropertyAssignment(n) && n.name.text === "upsert") return true;
    if (ts.isPropertyAssignment(n) && ts.isIdentifier(n.name)) {
      if (n.name.text === "upsert" && n.initializer.kind !== ts.SyntaxKind.FalseKeyword) return true;
      if (INSERTS.has(n.name.text)) return true;
    }
    return ts.forEachChild(n, visit) ?? false;
  };
  return args.some(visit);
}

/** The function the node runs in, or the file at its top level. */
function enclosing(node: ts.Node): ts.Node {
  for (let n = node.parent; n; n = n.parent) if (ts.isFunctionLike(n) || ts.isSourceFile(n)) return n;
  return node.getSourceFile();
}

/** Each insert, and each write that can upsert, in the file. */
function creatingWrites(source: ts.SourceFile): ts.CallExpression[] {
  return callsIn(source).filter((call) => {
    const method = methodOf(call);
    return !!method && (INSERTS.has(method) || (MAY_UPSERT.has(method) && creates(call.arguments)));
  });
}

/**
 * Each insert, and each write that can upsert, with no refuseErased() or
 * isErased() call before it in its own function (one in a nested function, or
 * after the write, doesn't count). Writes to the collections in `exempt`,
 * by the name they're called on, aren't checked. Answers "file:line x.method".
 */
export function unguardedWrites(sources: readonly Source[], exempt: ReadonlySet<string>): string[] {
  return sources.flatMap((s) => {
    const source = parse(s);
    return creatingWrites(source)
      .filter((call) => {
        const target = (call.expression as ts.PropertyAccessExpression).expression.getText(source);
        if (exempt.has(target)) return false;
        const start = call.getStart(source);
        return !callsIn(enclosing(call), true).some(
          (guard) => GUARDS.has(calleeName(guard) ?? "") && guard.getEnd() <= start,
        );
      })
      .map((call) => `${where(source, call)} ${call.expression.getText(source)}`);
  });
}

/** How many inserts and writes that can upsert there are, guarded or not. */
export function countCreatingWrites(sources: readonly Source[]): number {
  return sources.reduce((n, s) => n + creatingWrites(parse(s)).length, 0);
}
