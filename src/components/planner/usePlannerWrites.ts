"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from "react";
import toast from "react-hot-toast";
import { OWN_STEPS, isDone, isOwnSteps, type PlannerChecklist, type PlannerTask, type TaskPatch } from "~/lib/planner-view";

// Every change the planner view makes to a task. The screen changes at once;
// the saves for one task go out one after the other, so a quick second change
// (or a run of ticked steps, which the server saves as a whole list) can never
// overtake the first. A save that fails puts the task back and says so.

const send = async (method: string, url: string, body?: unknown) => {
  const res = await fetch(url, {
    method,
    ...(body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
  });
  const data = (await res.json().catch(() => null)) as unknown;
  if (!res.ok) throw new Error((data as { error?: string } | null)?.error ?? "");
  return data;
};

/** null clears a field, as it does on the server. */
const applied = <T extends PlannerTask>(task: T, patch: TaskPatch): T => {
  const next = { ...task } as Record<string, unknown>;
  for (const [key, value] of Object.entries(patch)) next[key] = value ?? undefined;
  // A due date saved without saying how to read it (moving a task the
  // dashboard planned) keeps none, as on the server.
  if ("dueDate" in patch && patch.dueHasTime === undefined && patch.dueDate !== task.dueDate) next.dueHasTime = undefined;
  return next as T;
};

export function usePlannerWrites<T extends PlannerTask>(tasks: T[], setTasks: Dispatch<SetStateAction<T[]>>) {
  const latest = useRef(tasks);
  latest.current = tasks;
  const lines = useRef(new Map<string, Promise<unknown>>());

  const inLine = useCallback((id: string, job: () => Promise<unknown>) => {
    const next = (lines.current.get(id) ?? Promise.resolve()).then(job);
    // The line itself never breaks; the caller hears about a failure.
    lines.current.set(id, next.catch(() => undefined));
    return next;
  }, []);

  /** Resolves once everything asked of this task so far is saved. */
  const settled = useCallback((id: string) => lines.current.get(id) ?? Promise.resolve(), []);

  const edit = useCallback((id: string, fn: (t: T) => T) => {
    setTasks((prev) => prev.map((t) => (t._id === id ? fn(t) : t)));
  }, [setTasks]);

  const patchTask = useCallback(async (id: string, patch: TaskPatch, problem = "Couldn't save that change"): Promise<boolean> => {
    const before = latest.current.find((t) => t._id === id);
    if (!before) return false;
    edit(id, (t) => applied(t, patch));
    try {
      await inLine(id, () => send("PUT", "/api/tasks", { _id: id, ...patch }));
      return true;
    } catch (err) {
      const back = Object.fromEntries([...Object.keys(patch), "dueHasTime"].map((k) => [k, (before as unknown as Record<string, unknown>)[k]]));
      edit(id, (t) => ({ ...t, ...back }));
      toast.error((err as Error).message || problem);
      return false;
    }
  }, [edit, inLine]);

  // ---- Steps: a task's checklists ----

  const editLists = useCallback(async (id: string, fn: (lists: PlannerChecklist[]) => PlannerChecklist[], save: () => Promise<unknown>, problem: string) => {
    const before = latest.current.find((t) => t._id === id)?.checklists ?? [];
    edit(id, (t) => ({ ...t, checklists: fn(t.checklists ?? []) }));
    try {
      await inLine(id, save);
      return true;
    } catch (err) {
      edit(id, (t) => ({ ...t, checklists: before }));
      toast.error((err as Error).message || problem);
      return false;
    }
  }, [edit, inLine]);

  const onList = (listId: string, fn: (c: PlannerChecklist) => PlannerChecklist) => (lists: PlannerChecklist[]) =>
    lists.map((c) => (c.id === listId ? fn(c) : c));
  const urlOf = (id: string, listId?: string) => `/api/tasks/${id}/checklists${listId ? `/${listId}` : ""}`;

  /** Adds to the last list on the task, or starts its own steps. */
  const addSteps = useCallback((id: string, texts: string[]) => {
    const steps = texts.map((text) => ({ id: crypto.randomUUID(), text: text.trim().slice(0, 5000) })).filter((s) => s.text).slice(0, 200);
    if (!steps.length) return;
    const lists = latest.current.find((t) => t._id === id)?.checklists ?? [];
    const last = lists.at(-1);
    const rows = (from: number) => steps.map((s, i) => ({ ...s, order: from + i, done: false }));
    if (last) {
      void editLists(id, onList(last.id, (c) => ({ ...c, steps: [...c.steps, ...rows(c.steps.length)] })),
        () => send("PATCH", urlOf(id, last.id), { op: "addSteps", steps }), "Couldn't add that step");
      return;
    }
    const listId = crypto.randomUUID();
    const own: PlannerChecklist = { id: listId, sourceId: null, name: OWN_STEPS, blockCompletion: false, order: 0, steps: rows(0) };
    void editLists(id, (all) => [...all, own], () => send("POST", urlOf(id), { id: listId, name: OWN_STEPS, steps }), "Couldn't add that step");
  }, [editLists]);

  const tickStep = useCallback((id: string, listId: string, stepId: string, done: boolean) => {
    void editLists(id, onList(listId, (c) => ({ ...c, steps: c.steps.map((s) => (s.id === stepId ? { ...s, done } : s)) })),
      () => send("PATCH", urlOf(id, listId), { op: "setSteps", steps: [{ id: stepId, done }] }), "Couldn't save that step");
  }, [editLists]);

  const renameStep = useCallback((id: string, listId: string, stepId: string, text: string) => {
    void editLists(id, onList(listId, (c) => ({ ...c, steps: c.steps.map((s) => (s.id === stepId ? { ...s, text } : s)) })),
      () => send("PATCH", urlOf(id, listId), { op: "updateStep", stepId, text }), "Couldn't save that step");
  }, [editLists]);

  const dropList = useCallback((id: string, listId: string) => {
    void editLists(id, (all) => all.filter((c) => c.id !== listId), () => send("DELETE", urlOf(id, listId)), "Couldn't remove that checklist");
  }, [editLists]);

  const removeStep = useCallback((id: string, listId: string, stepId: string) => {
    const list = latest.current.find((t) => t._id === id)?.checklists?.find((c) => c.id === listId);
    // The task's own list goes with its last step, so nothing empty stays behind.
    if (list && isOwnSteps(list) && list.steps.every((s) => s.id === stepId)) { dropList(id, listId); return; }
    void editLists(id, onList(listId, (c) => ({ ...c, steps: c.steps.filter((s) => s.id !== stepId) })),
      () => send("PATCH", urlOf(id, listId), { op: "removeStep", stepId }), "Couldn't remove that step");
  }, [dropList, editLists]);

  /** Copies a saved checklist onto the task. Not shown before it lands: its steps come from the server. */
  const attachList = useCallback(async (id: string, sourceId: string) => {
    try {
      const data = (await inLine(id, () => send("POST", urlOf(id), { sourceId }))) as { checklist: PlannerChecklist };
      edit(id, (t) => ({ ...t, checklists: [...(t.checklists ?? []), data.checklist] }));
    } catch (err) {
      toast.error((err as Error).message || "Couldn't add that checklist");
    }
  }, [edit, inLine]);

  /** A step that turned out to be a task of its own: it joins the quadrant and stays listed under this one. */
  const growTask = useCallback(async (parent: PlannerTask, title: string, thenRemove: () => void) => {
    try {
      const made = (await send("POST", "/api/tasks", {
        title: title.trim().slice(0, 500), quadrant: parent.quadrant,
        priority: parent.quadrant === "urgent-important" ? "high" : "medium",
        ...(parent.goalId ? { goalId: parent.goalId } : {}),
      })) as T;
      await send("PUT", "/api/tasks", { _id: made._id, linkedParentId: parent._id });
      setTasks((prev) => [
        ...prev.map((t) => (t._id === parent._id ? { ...t, subtaskCount: (t.subtaskCount ?? 0) + 1 } : t)),
        { ...made, linkedParentId: parent._id },
      ]);
      thenRemove();
      toast.success("It's a task now");
    } catch {
      toast.error("Couldn't make it a task");
    }
  }, [setTasks]);

  return useMemo(
    () => ({ patchTask, settled, addSteps, tickStep, renameStep, removeStep, dropList, attachList, growTask }),
    [patchTask, settled, addSteps, tickStep, renameStep, removeStep, dropList, attachList, growTask],
  );
}

export type PlannerWrites = ReturnType<typeof usePlannerWrites<PlannerTask>>;

/**
 * The open task's subtasks (made on the dashboard): shown as steps, they are
 * tasks only the parent lists. `onCount` hears how many were added and ticked.
 */
export function useSubtasks(task: PlannerTask | undefined, onCount: (id: string, total: number, done: number) => void) {
  const id = task?._id;
  const has = (task?.subtaskCount ?? 0) > 0;
  const [held, setHeld] = useState<{ of: string; items: PlannerTask[] }>({ of: "", items: [] });

  useEffect(() => {
    if (!id || !has || held.of === id) return;
    let gone = false;
    send("GET", `/api/tasks/${id}/subtasks`).then(
      (data) => { if (!gone) setHeld({ of: id, items: (data as PlannerTask[]).filter((t) => t.parentTaskId === id) }); },
      () => { if (!gone) toast.error("Couldn't load the steps"); },
    );
    return () => { gone = true; };
  }, [id, has, held.of]);

  const items = held.of === id ? held.items : [];

  const change = async (next: PlannerTask[], save: () => Promise<unknown>) => {
    if (!id || !task) return;
    const more = next.length - items.length;
    const moreDone = next.filter(isDone).length - items.filter(isDone).length;
    setHeld({ of: id, items: next });
    onCount(id, more, moreDone);
    try { await save(); } catch {
      setHeld({ of: id, items });
      onCount(id, -more, -moreDone);
      toast.error("Couldn't save that step");
    }
  };

  return {
    items,
    tick: (sub: PlannerTask) => {
      const status = isDone(sub) ? "pending" as const : "completed" as const;
      void change(items.map((t) => (t._id === sub._id ? { ...t, status } : t)), () => send("PUT", "/api/tasks", { _id: sub._id, status }));
    },
    rename: (sub: PlannerTask, title: string) =>
      void change(items.map((t) => (t._id === sub._id ? { ...t, title } : t)), () => send("PUT", "/api/tasks", { _id: sub._id, title: title.slice(0, 500) })),
    remove: (sub: PlannerTask) => void change(items.filter((t) => t._id !== sub._id), () => send("DELETE", `/api/tasks?id=${sub._id}`)),
  };
}
