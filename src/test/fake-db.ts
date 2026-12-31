// An in-memory stand-in for ~/server/db, for tests only. It implements the
// MongoDB operations EisenQ's notification code and task service use, with
// MongoDB's meaning: { field: null } matches null or missing, dot paths,
// $ne / $in / $nin / $exists / $gt(e) / $lt(e) / $or / $and (ObjectIds compare
// in creation order, as MongoDB's do), sort and limit, distinct, and the
// updates $set / $unset / $setOnInsert / $inc / $push (one value) with upsert. Projections are
// ignored. A unique index made by createIndex refuses a duplicate with
// MongoDB's error code, 11000.
//
// Use it with: vi.mock("~/server/db", () => import("~/test/fake-db"));

import { ObjectId } from "mongodb";
import type {
  AccountCheck,
  AccountDeletion,
  BackstopErasure,
  ChecklistItem,
  CollectionName,
  Goal,
  MaintenanceItem,
  NotificationDeletion,
  NotificationState,
  Task,
  UserSettings,
} from "~/server/db/schema";

type Doc = Record<string, unknown> & { _id?: ObjectId | string };
type Filter = Record<string, unknown>;
type Update = Record<string, Record<string, unknown> | undefined>;

function isOperatorObject(v: unknown): v is Record<string, unknown> {
  if (
    typeof v !== "object" ||
    v === null ||
    Array.isArray(v) ||
    v instanceof Date ||
    v instanceof ObjectId
  )
    return false;
  const keys = Object.keys(v);
  return keys.length > 0 && keys.every((k) => k.startsWith("$"));
}

function clone<T>(v: T): T {
  if (v instanceof Date) return new Date(v.getTime()) as T;
  if (v instanceof ObjectId || v === null || typeof v !== "object") return v;
  if (Array.isArray(v)) return v.map(clone) as T;
  return Object.fromEntries(
    Object.entries(v as Record<string, unknown>).map(([k, x]) => [k, clone(x)]),
  ) as T;
}

function getPath(doc: unknown, path: string): unknown {
  let cur: unknown = doc;
  for (const part of path.split(".")) {
    if (cur === null || typeof cur !== "object") return undefined;
    cur = (cur as Record<string, unknown>)[part];
  }
  return cur;
}

function setPath(doc: Record<string, unknown>, path: string, value: unknown) {
  const parts = path.split(".");
  let cur = doc;
  for (const part of parts.slice(0, -1)) {
    if (typeof cur[part] !== "object" || cur[part] === null) cur[part] = {};
    cur = cur[part] as Record<string, unknown>;
  }
  cur[parts.at(-1)!] = clone(value);
}

function unsetPath(doc: Record<string, unknown>, path: string) {
  const parts = path.split(".");
  let cur: unknown = doc;
  for (const part of parts.slice(0, -1)) {
    if (cur === null || typeof cur !== "object") return;
    cur = (cur as Record<string, unknown>)[part];
  }
  if (cur && typeof cur === "object")
    delete (cur as Record<string, unknown>)[parts.at(-1)!];
}

function same(a: unknown, b: unknown): boolean {
  if (a instanceof ObjectId || b instanceof ObjectId)
    return a instanceof ObjectId && b instanceof ObjectId && a.equals(b);
  if (a instanceof Date || b instanceof Date)
    return (
      a instanceof Date && b instanceof Date && a.getTime() === b.getTime()
    );
  if (a === null || a === undefined || b === null || b === undefined)
    return (a ?? null) === (b ?? null);
  if (typeof a === "object" && typeof b === "object")
    return JSON.stringify(a) === JSON.stringify(b);
  return a === b;
}

function comparable(v: unknown): unknown {
  if (v instanceof Date) return v.getTime();
  // Same length, timestamp first: hex order is creation order.
  if (v instanceof ObjectId) return v.toHexString();
  return v;
}

function compare(a: unknown, b: unknown): number | null {
  if (a === undefined || a === null || b === undefined || b === null)
    return null;
  const x = comparable(a);
  const y = comparable(b);
  if (typeof x === "number" && typeof y === "number") return x - y;
  if (typeof x === "string" && typeof y === "string")
    return x < y ? -1 : x > y ? 1 : 0;
  return null;
}

function matchValue(value: unknown, cond: unknown): boolean {
  if (!isOperatorObject(cond)) return same(value, cond);
  return Object.entries(cond).every(([op, arg]) => {
    switch (op) {
      case "$eq":
        return same(value, arg);
      case "$ne":
        return !same(value, arg);
      case "$in":
        return (arg as unknown[]).some((x) => same(value, x));
      case "$nin":
        return !(arg as unknown[]).some((x) => same(value, x));
      case "$exists":
        return (value !== undefined) === Boolean(arg);
      case "$gt":
        return (compare(value, arg) ?? -1) > 0;
      case "$gte":
        return (compare(value, arg) ?? -1) >= 0;
      case "$lt":
        return (compare(value, arg) ?? 1) < 0;
      case "$lte":
        return (compare(value, arg) ?? 1) <= 0;
      default:
        throw new Error(`fake-db: operator ${op} isn't supported`);
    }
  });
}

export function matches(doc: Doc, filter: Filter): boolean {
  return Object.entries(filter).every(([key, cond]) => {
    if (key === "$or") return (cond as Filter[]).some((f) => matches(doc, f));
    if (key === "$and") return (cond as Filter[]).every((f) => matches(doc, f));
    return matchValue(getPath(doc, key), cond);
  });
}

function applyUpdate(doc: Doc, update: Update, inserting: boolean) {
  for (const [op, fields] of Object.entries(update)) {
    if (!fields) continue;
    for (const [path, value] of Object.entries(fields)) {
      if (op === "$set") setPath(doc, path, value);
      else if (op === "$unset") unsetPath(doc, path);
      else if (op === "$setOnInsert") {
        if (inserting) setPath(doc, path, value);
      } else if (op === "$inc")
        setPath(
          doc,
          path,
          ((getPath(doc, path) as number | undefined) ?? 0) + (value as number),
        );
      else if (op === "$push") setPath(doc, path, [...((getPath(doc, path) as unknown[] | undefined) ?? []), value]);
      else throw new Error(`fake-db: update ${op} isn't supported`);
    }
  }
}

class Cursor<T extends Doc> {
  private sortSpec: [string, number][] = [];
  private max = Infinity;
  constructor(private readonly docs: T[]) {}
  sort(spec: Record<string, number>) {
    this.sortSpec = Object.entries(spec);
    return this;
  }
  limit(n: number) {
    this.max = n;
    return this;
  }
  async toArray(): Promise<T[]> {
    const out = [...this.docs];
    if (this.sortSpec.length) {
      out.sort((a, b) => {
        for (const [path, dir] of this.sortSpec) {
          const c = compare(getPath(a, path), getPath(b, path)) ?? 0;
          if (c !== 0) return c * dir;
        }
        return 0;
      });
    }
    return out.slice(0, this.max).map(clone);
  }
}

const duplicateKey = () =>
  Object.assign(new Error("E11000 duplicate key error"), {
    name: "MongoServerError",
    code: 11000,
  });

export class FakeCollection<T extends Doc = Doc> {
  docs: T[] = [];
  /** Each unique index's paths. resetFakeDb keeps them, as MongoDB keeps indexes when the documents go. */
  uniqueIndexes: string[][] = [];
  /**
   * As MongoDB's upsert without a unique index: its look-up and its insert
   * aren't one step, so two at once can both insert. Off unless a test turns
   * it on; resetFakeDb turns it off.
   */
  racyUpserts = false;

  private refuseDuplicate(doc: Doc) {
    for (const paths of this.uniqueIndexes)
      if (
        this.docs.some(
          (d) => d !== doc && paths.every((p) => same(getPath(d, p), getPath(doc, p))),
        )
      )
        throw duplicateKey();
  }

  async insertOne(doc: T) {
    const stored = clone(doc);
    stored._id ??= new ObjectId();
    this.refuseDuplicate(stored);
    this.docs.push(stored);
    return { acknowledged: true, insertedId: stored._id };
  }

  async findOne(filter: Filter = {}, _options?: unknown): Promise<T | null> {
    const found = this.docs.find((d) => matches(d, filter));
    return found ? clone(found) : null;
  }

  find(filter: Filter = {}, _options?: unknown) {
    return new Cursor(this.docs.filter((d) => matches(d, filter)));
  }

  async distinct(field: string, filter: Filter = {}) {
    const values: unknown[] = [];
    for (const d of this.docs.filter((x) => matches(x, filter))) {
      const v = getPath(d, field);
      if (v !== undefined && !values.some((x) => same(x, v))) values.push(v);
    }
    return values;
  }

  async countDocuments(filter: Filter = {}) {
    return this.docs.filter((d) => matches(d, filter)).length;
  }

  async updateOne(
    filter: Filter,
    update: Update,
    options: { upsert?: boolean } = {},
  ) {
    const doc = this.docs.find((d) => matches(d, filter));
    // Found nothing: another upsert may run before this one inserts.
    if (!doc && options.upsert && this.racyUpserts)
      await new Promise((resolve) => setTimeout(resolve, 0));
    if (doc) {
      const before = JSON.stringify(doc);
      applyUpdate(doc, update, false);
      return {
        acknowledged: true,
        matchedCount: 1,
        modifiedCount: JSON.stringify(doc) === before ? 0 : 1,
        upsertedCount: 0,
      };
    }
    if (!options.upsert)
      return {
        acknowledged: true,
        matchedCount: 0,
        modifiedCount: 0,
        upsertedCount: 0,
      };
    const inserted = {} as T;
    for (const [key, cond] of Object.entries(filter)) {
      if (!key.startsWith("$") && !isOperatorObject(cond))
        setPath(inserted, key, cond);
    }
    applyUpdate(inserted, update, true);
    inserted._id ??= new ObjectId();
    this.refuseDuplicate(inserted);
    this.docs.push(inserted);
    return {
      acknowledged: true,
      matchedCount: 0,
      modifiedCount: 0,
      upsertedCount: 1,
      upsertedId: inserted._id,
    };
  }

  /** No upsert; returns the document before or (returnDocument: "after") after the update. */
  async findOneAndUpdate(
    filter: Filter,
    update: Update,
    options: { returnDocument?: "before" | "after" } = {},
  ): Promise<T | null> {
    const doc = this.docs.find((d) => matches(d, filter));
    if (!doc) return null;
    const before = clone(doc);
    applyUpdate(doc, update, false);
    return options.returnDocument === "after" ? clone(doc) : before;
  }

  async updateMany(filter: Filter, update: Update) {
    const hits = this.docs.filter((d) => matches(d, filter));
    for (const d of hits) applyUpdate(d, update, false);
    return {
      acknowledged: true,
      matchedCount: hits.length,
      modifiedCount: hits.length,
    };
  }

  async bulkWrite(
    ops: { updateOne: { filter: Filter; update: Update; upsert?: boolean } }[],
  ) {
    for (const op of ops)
      await this.updateOne(op.updateOne.filter, op.updateOne.update, {
        upsert: op.updateOne.upsert,
      });
    return { acknowledged: true };
  }

  async deleteOne(filter: Filter) {
    const i = this.docs.findIndex((d) => matches(d, filter));
    if (i >= 0) this.docs.splice(i, 1);
    return { acknowledged: true, deletedCount: i >= 0 ? 1 : 0 };
  }

  async deleteMany(filter: Filter) {
    const before = this.docs.length;
    this.docs = this.docs.filter((d) => !matches(d, filter));
    return { acknowledged: true, deletedCount: before - this.docs.length };
  }

  async createIndex(
    keys: Record<string, unknown> = {},
    options: { unique?: boolean; name?: string } = {},
  ) {
    const paths = Object.keys(keys);
    if (options.unique && !this.uniqueIndexes.some((p) => same(p, paths))) {
      // As MongoDB: a unique index can't be built over duplicates.
      const seen = new Set<string>();
      for (const d of this.docs) {
        const key = JSON.stringify(paths.map((p) => getPath(d, p) ?? null));
        if (seen.has(key)) throw duplicateKey();
        seen.add(key);
      }
      this.uniqueIndexes.push(paths);
    }
    return options.name ?? "fake-index";
  }

  aggregate() {
    throw new Error("fake-db: aggregate isn't supported");
  }
}

// Partial: tests seed only the fields a rule reads.
type Loose<T> = Doc & Partial<T>;
export const tasksCollection = new FakeCollection<Loose<Task>>();
export const goalsCollection = new FakeCollection<Loose<Goal>>();
export const checklistItemsCollection = new FakeCollection<
  Loose<ChecklistItem>
>();
export const maintenanceItemsCollection = new FakeCollection<
  Loose<MaintenanceItem>
>();
export const userSettingsCollection = new FakeCollection<Loose<UserSettings>>();
export const notificationStatesCollection = new FakeCollection<
  Loose<NotificationState>
>();
export const notificationDeletionsCollection = new FakeCollection<
  Loose<NotificationDeletion>
>();
export const accountDeletionsCollection = new FakeCollection<
  Loose<AccountDeletion>
>();
export const accountChecksCollection = new FakeCollection<Loose<AccountCheck>>();
export const backstopErasuresCollection = new FakeCollection<
  Loose<BackstopErasure>
>();
export const db = {};
export const client = {};

/** As ~/server/db's: every collection by its name in `collections`. */
export const collectionsByName = {
  tasks: tasksCollection,
  goals: goalsCollection,
  checklistItems: checklistItemsCollection,
  maintenanceItems: maintenanceItemsCollection,
  userSettings: userSettingsCollection,
  notificationStates: notificationStatesCollection,
  notificationDeletions: notificationDeletionsCollection,
  accountDeletions: accountDeletionsCollection,
  accountChecks: accountChecksCollection,
  backstopErasures: backstopErasuresCollection,
} satisfies Record<CollectionName, unknown>;

export function resetFakeDb() {
  for (const c of Object.values(collectionsByName)) {
    c.docs = [];
    c.racyUpserts = false;
  }
}
