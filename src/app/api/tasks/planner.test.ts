import { ObjectId } from "mongodb";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { auth } from "@clerk/nextjs/server";
import { resetFakeDb, tasksCollection } from "~/test/fake-db";
import { OTHER, OWNER, json, jsonRequest } from "~/test/helpers";

// What the planner view saves on a task: when it is planned for, apart from
// its due date; whether the due date's time means something; and its own steps.

vi.mock("~/server/db", () => import("~/test/fake-db"));
vi.mock("@clerk/nextjs/server", () => ({ auth: vi.fn(), clerkClient: vi.fn() }));

interface Saved { _id: string; dueDate?: Date; dueHasTime?: boolean; plannedAt?: Date; checklists?: { id: string; sourceId: string | null; steps: { id: string; text: string; order: number; done: boolean }[] }[] }
const stored = async (id: string) => (await tasksCollection.findOne({ _id: new ObjectId(id) } as never)) as unknown as Saved;
const DUE = "2030-03-05T14:00:00.000Z";
const LATER = "2030-03-06T15:00:00.000Z";

async function make(extra: object = {}) {
  const { POST } = await import("~/app/api/tasks/route");
  const res = await POST(jsonRequest("/api/tasks", "POST", { title: "Made-up task", quadrant: "important-not-urgent", priority: "medium", ...extra }));
  expect(res.status).toBe(201);
  return (await json<Saved>(res))._id;
}
async function change(id: string, patch: object) {
  const { PUT } = await import("~/app/api/tasks/route");
  const res = await PUT(jsonRequest("/api/tasks", "PUT", { _id: id, ...patch }));
  expect(res.status).toBe(200);
  return stored(id);
}
async function addList(id: string, body: object) {
  const { POST } = await import("~/app/api/tasks/[taskId]/checklists/route");
  return POST(jsonRequest(`/api/tasks/${id}/checklists`, "POST", body), { params: Promise.resolve({ taskId: id }) });
}
async function patchList(id: string, checklistId: string, body: object) {
  const { PATCH } = await import("~/app/api/tasks/[taskId]/checklists/[checklistId]/route");
  return PATCH(jsonRequest(`/api/tasks/${id}/checklists/${checklistId}`, "PATCH", body), { params: Promise.resolve({ taskId: id, checklistId }) });
}

beforeEach(() => {
  resetFakeDb();
  vi.mocked(auth).mockResolvedValue({ userId: OWNER } as never);
});

describe("planning a task", () => {
  it("keeps the planned time apart from the due date, and clears it", async () => {
    const id = await make({ dueDate: DUE, dueHasTime: false });
    const planned = await change(id, { plannedAt: LATER });
    expect(planned.plannedAt).toEqual(new Date(LATER));
    expect(planned.dueDate).toEqual(new Date(DUE));
    expect(planned.dueHasTime).toBe(false);
    expect((await change(id, { plannedAt: null })).plannedAt).toBeUndefined();
  });

  it("forgets how to read the due date when the dashboard sets another, not when it saves the same one", async () => {
    const id = await make({ dueDate: DUE, dueHasTime: false });
    expect((await change(id, { title: "Renamed", dueDate: DUE })).dueHasTime).toBe(false);
    expect((await change(id, { dueDate: LATER })).dueHasTime).toBeUndefined();
    expect((await change(id, { dueDate: DUE, dueHasTime: true })).dueHasTime).toBe(true);
    const cleared = await change(id, { dueDate: null });
    expect(cleared.dueDate).toBeUndefined();
    expect(cleared.dueHasTime).toBeUndefined();
  });
});

describe("a task's own steps", () => {
  const list = crypto.randomUUID();
  const step = (text: string) => ({ id: crypto.randomUUID(), text });

  it("start without Myndlist, and more are added in order, once", async () => {
    const id = await make();
    const one = step("One"), two = step("Two"), three = step("Three");
    expect((await addList(id, { id: list, name: "Steps", steps: [one] })).status).toBe(201);
    expect((await patchList(id, list, { op: "addSteps", steps: [two, three] })).status).toBe(200);
    // The same save sent twice adds nothing.
    expect((await patchList(id, list, { op: "addSteps", steps: [two] })).status).toBe(200);
    const saved = (await stored(id)).checklists![0]!;
    expect(saved.sourceId).toBeNull();
    expect(saved.steps.map((s) => [s.text, s.order, s.done])).toEqual([["One", 0, false], ["Two", 1, false], ["Three", 2, false]]);
  });

  it("can't be added to someone else's task", async () => {
    const id = await make();
    vi.mocked(auth).mockResolvedValue({ userId: OTHER } as never);
    expect((await addList(id, { id: list, name: "Steps", steps: [step("One")] })).status).toBe(404);
    expect((await stored(id)).checklists).toBeUndefined();
  });
});
