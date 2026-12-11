import { ObjectId } from "mongodb";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { auth } from "@clerk/nextjs/server";
import { checklistItemsCollection, resetFakeDb } from "~/test/fake-db";
import { OWNER, json, jsonRequest } from "~/test/helpers";

// A routine "every 2 weeks": stored with the week it starts from, changed, and cleared.

vi.mock("~/server/db", () => import("~/test/fake-db"));
vi.mock("@clerk/nextjs/server", () => ({ auth: vi.fn(), clerkClient: vi.fn() }));

type Item = { _id: string; frequency: string; daysOfWeek?: number[]; everyWeeks?: number; weeksFrom?: string };
const route = () => import("~/app/api/checklist/route");
const garbage = { title: "Made-up bin day", frequency: "weekly", daysOfWeek: [3] };

async function create(body: unknown) {
  const { POST } = await route();
  return POST(jsonRequest("/api/checklist", "POST", body));
}
async function update(body: unknown) {
  const { PUT } = await route();
  return PUT(jsonRequest("/api/checklist", "PUT", body));
}
const stored = async (id: string) => (await checklistItemsCollection.findOne({ _id: new ObjectId(id) } as never)) as unknown as Item;

beforeEach(() => {
  resetFakeDb();
  vi.mocked(auth).mockResolvedValue({ userId: OWNER } as never);
});

describe("routine every N weeks", () => {
  it("stores every 2 weeks with the week it starts from", async () => {
    const res = await create({ ...garbage, everyWeeks: 2, weeksFrom: "2030-01-07" });
    expect(res.status).toBe(201);
    const item = await json<Item>(res);
    expect(item.everyWeeks).toBe(2);
    expect(item.weeksFrom).toBe("2030-01-07");
  });

  it("refuses every N weeks without a starting week, and more than 8", async () => {
    expect((await create({ ...garbage, everyWeeks: 2 })).status).toBe(400);
    expect((await create({ ...garbage, everyWeeks: 9, weeksFrom: "2030-01-07" })).status).toBe(400);
  });

  it("keeps nothing extra for every week or a daily routine", async () => {
    const weekly = await json<Item>(await create({ ...garbage, everyWeeks: 1 }));
    expect(weekly).not.toHaveProperty("everyWeeks");
    const daily = await json<Item>(await create({ title: "Made-up walk", frequency: "daily", everyWeeks: 2, weeksFrom: "2030-01-07" }));
    expect(daily).not.toHaveProperty("everyWeeks");
  });

  it("changes it, and clears it when set back to every week or to every day", async () => {
    const item = await json<Item>(await create(garbage));
    const id = String(item._id);
    expect((await update({ _id: id, everyWeeks: 3, weeksFrom: "2030-01-14" })).status).toBe(200);
    expect(await stored(id)).toMatchObject({ everyWeeks: 3, weeksFrom: "2030-01-14" });
    await update({ _id: id, everyWeeks: null });
    expect(await stored(id)).not.toHaveProperty("everyWeeks");
    expect(await stored(id)).not.toHaveProperty("weeksFrom");
    await update({ _id: id, everyWeeks: 2, weeksFrom: "2030-01-07" });
    await update({ _id: id, frequency: "daily", daysOfWeek: null });
    expect(await stored(id)).not.toHaveProperty("everyWeeks");
  });
});
