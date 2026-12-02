import { beforeEach, describe, expect, it, vi } from "vitest";
import { auth } from "@clerk/nextjs/server";
import { maintenanceItemsCollection, resetFakeDb } from "~/test/fake-db";
import { OWNER, json, jsonRequest } from "~/test/helpers";

// Maintenance items with weekdays, hours and a season ("move the car":
// Mondays and Wednesdays by 12:30, April 1 → December 1).

vi.mock("~/server/db", () => import("~/test/fake-db"));
vi.mock("@clerk/nextjs/server", () => ({ auth: vi.fn(), clerkClient: vi.fn() }));

type Item = { _id: string; nextDueDate: string; lastCompletedDate?: string; daysOfWeek?: number[]; dueTime?: string; season?: unknown; startTime?: string };

const route = () => import("~/app/api/maintenance/route");
const car = {
  title: "Move the car",
  intervalDays: 7,
  daysOfWeek: [1, 3],
  dueTime: "12:30",
  season: { start: "04-01", end: "12-01" },
};

async function create(body: unknown) {
  const { POST } = await route();
  return POST(jsonRequest("/api/maintenance", "POST", body));
}

beforeEach(() => {
  resetFakeDb();
  vi.mocked(auth).mockResolvedValue({ userId: OWNER } as never);
});

describe("maintenance schedule", () => {
  it("stores the schedule and moves the first due date to a day that fits", async () => {
    const res = await create({ ...car, nextDueDate: "2026-11-24" }); // a Tuesday
    expect(res.status).toBe(201);
    const item = await json<Item>(res);
    expect(item.nextDueDate).toBe("2026-11-25"); // Wednesday
    expect(item.daysOfWeek).toEqual([1, 3]);
    expect(item.dueTime).toBe("12:30");
    expect(item.season).toEqual({ start: "04-01", end: "12-01" });
  });

  it("starts off-season items on the first occurrence of the next season", async () => {
    const item = await json<Item>(await create({ ...car, nextDueDate: "2026-12-15" }));
    expect(item.nextDueDate).toBe("2027-04-05");
  });

  it("rejects a bad time or season", async () => {
    expect((await create({ ...car, nextDueDate: "2026-11-24", dueTime: "25:00" })).status).toBe(400);
    expect((await create({ ...car, nextDueDate: "2026-11-24", season: { start: "13-01", end: "12-01" } })).status).toBe(400);
  });

  it("marking done jumps to the next Monday or Wednesday", async () => {
    const item = await json<Item>(await create({ ...car, nextDueDate: "2026-11-23" }));
    const { PATCH } = await route();

    const done = await json<Item>(await PATCH(jsonRequest("/api/maintenance", "PATCH", { _id: item._id, today: "2026-11-23" })));
    expect(done.lastCompletedDate).toBe("2026-11-23");
    expect(done.nextDueDate).toBe("2026-11-25");
  });

  it("GET ?today rolls a missed Monday on to Wednesday and stores it", async () => {
    const item = await json<Item>(await create({ ...car, nextDueDate: "2026-11-23" }));
    const { GET } = await route();
    const [listed] = await json<Item[]>(await GET(jsonRequest("/api/maintenance?today=2026-11-25", "GET")));
    expect(listed?.nextDueDate).toBe("2026-11-25");
    const stored = await maintenanceItemsCollection.findOne({ title: "Move the car" });
    expect(stored?.nextDueDate).toBe("2026-11-25");
    expect(String(stored?._id)).toBe(String(item._id));
  });

  it("null clears a schedule field on update; absent leaves it", async () => {
    const item = await json<Item>(await create({ ...car, nextDueDate: "2026-11-23" }));
    const { PUT } = await route();
    const updated = await json<Item>(await PUT(jsonRequest("/api/maintenance", "PUT", { _id: item._id, season: null })));
    expect(updated.season).toBeUndefined();
    expect(updated.dueTime).toBe("12:30");
    expect(updated.daysOfWeek).toEqual([1, 3]);
  });

  it("leaves plain interval items exactly as before", async () => {
    const item = await json<Item>(await create({ title: "Furnace filter", intervalDays: 90, nextDueDate: "2026-11-24" }));
    expect(item.nextDueDate).toBe("2026-11-24");
    expect(item.daysOfWeek).toBeUndefined();
    const { PATCH } = await route();
    const done = await json<Item>(await PATCH(jsonRequest("/api/maintenance", "PATCH", { _id: item._id, today: "2026-11-24" })));
    expect(done.nextDueDate).toBe("2027-02-22");
  });
});
