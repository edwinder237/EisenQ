import { ObjectId } from "mongodb";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { auth } from "@clerk/nextjs/server";
import { goalsCollection, resetFakeDb } from "~/test/fake-db";
import { OTHER, OWNER, json, jsonRequest } from "~/test/helpers";

// A yearly goal can have a quarter: its stop on the goals page.

vi.mock("~/server/db", () => import("~/test/fake-db"));
vi.mock("@clerk/nextjs/server", () => ({ auth: vi.fn(), clerkClient: vi.fn() }));

interface Saved { _id: string; title: string; quarter?: number; periodType: string }
const stored = async (id: string) => (await goalsCollection.findOne({ _id: new ObjectId(id) } as never)) as unknown as Saved;
async function make(body: object) {
  const { POST } = await import("~/app/api/goals/route");
  return POST(jsonRequest("/api/goals", "POST", { title: "Made-up goal", periodType: "year", periodKey: "2030", ...body }));
}
async function change(id: string, patch: object) {
  const { PUT } = await import("~/app/api/goals/route");
  return PUT(jsonRequest("/api/goals", "PUT", { _id: id, ...patch }));
}

beforeEach(() => {
  resetFakeDb();
  vi.mocked(auth).mockResolvedValue({ userId: OWNER } as never);
});

describe("a goal's quarter", () => {
  it("is saved, changed and cleared on a yearly goal", async () => {
    const res = await make({ quarter: 2 });
    expect(res.status).toBe(201);
    const { _id } = await json<Saved>(res);
    expect((await stored(_id)).quarter).toBe(2);
    expect((await change(_id, { quarter: 4 })).status).toBe(200);
    expect((await stored(_id)).quarter).toBe(4);
    await change(_id, { title: "Renamed" });
    expect((await stored(_id)).quarter).toBe(4);
    await change(_id, { quarter: null });
    expect((await stored(_id)).quarter).toBeUndefined();
  });

  it("is refused outside 1 to 4, and on any other kind of goal", async () => {
    expect((await make({ quarter: 5 })).status).toBe(400);
    expect((await make({ quarter: 1, periodType: "month", periodKey: "2030-01" })).status).toBe(400);
    const { _id } = await json<Saved>(await make({ periodType: "month", periodKey: "2030-01" }));
    expect((await change(_id, { quarter: 1 })).status).toBe(400);
    expect((await stored(_id)).quarter).toBeUndefined();
  });

  it("goes when the goal moves to another period, unless the move gives a new one", async () => {
    const { _id } = await json<Saved>(await make({ quarter: 3 }));
    await change(_id, { periodType: "year", periodKey: "2031", quarter: 1 });
    expect((await stored(_id)).quarter).toBe(1);
    expect((await change(_id, { periodType: "month", periodKey: "2030-01", quarter: 1 })).status).toBe(400);
    await change(_id, { periodType: "month", periodKey: "2030-01" });
    expect((await stored(_id)).quarter).toBeUndefined();
  });

  it("can't be changed on someone else's goal", async () => {
    const { _id } = await json<Saved>(await make({ quarter: 3 }));
    vi.mocked(auth).mockResolvedValue({ userId: OTHER } as never);
    expect((await change(_id, { quarter: 1 })).status).toBe(404);
    expect((await stored(_id)).quarter).toBe(3);
  });
});
