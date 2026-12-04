import { type NextRequest, NextResponse } from "next/server";
import { maintenanceItemsCollection } from "~/server/db";
import { refuseErased } from "~/server/account-erasure";
import { ObjectId } from "mongodb";
import { sessionUserId } from "~/server/session";
import { z } from "zod";
import { markMaintenanceDone, routineGateMessage } from "~/server/routine-links";
import { effectiveDueDate, nextOccurrence } from "~/lib/maintenance-schedule";

const checklistRefsSchema = z.array(z.object({ sourceId: z.string().min(1).max(200), name: z.string().max(500) })).max(10);

const ymd = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Date must be YYYY-MM-DD");
const hm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Time must be HH:mm");
const md = z.string().regex(/^(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/, "Day must be MM-DD");
// Optional schedule detail; null on update clears it. See ~/lib/maintenance-schedule.ts.
const scheduleFields = {
  daysOfWeek: z.array(z.number().int().min(0).max(6)).min(1).max(7).nullable().optional(),
  startTime: hm.nullable().optional(),
  dueTime: hm.nullable().optional(),
  season: z.object({ start: md, end: md }).refine((s) => s.start !== s.end, "Season start and end must differ").nullable().optional(),
};
const SCHEDULE_KEYS = ["daysOfWeek", "startTime", "dueTime", "season"] as const;

const createSchema = z.object({
  title: z.string().min(1, "Title is required").max(200, "Title too long"),
  description: z.string().max(2000, "Description too long").optional(),
  intervalDays: z.number().int().min(1).max(3650),
  nextDueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Date must be YYYY-MM-DD"),
  checklists: checklistRefsSchema.optional(),
  ...scheduleFields,
});

const updateSchema = z.object({
  _id: z.string().min(1),
  title: z.string().min(1).max(200).optional(),
  description: z.string().max(2000).nullable().optional(),
  intervalDays: z.number().int().min(1).max(3650).optional(),
  nextDueDate: ymd.optional(),
  checklists: checklistRefsSchema.optional(),
  ...scheduleFields,
});

export async function GET(request: NextRequest) {
  try {
    const userId = await sessionUserId();
    if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    const items = await maintenanceItemsCollection
      .find({ userId })
      .sort({ nextDueDate: 1 })
      .toArray();

    // ?today=YYYY-MM-DD (the person's local day): move weekday and seasonal
    // items on to the occurrence that applies now — a missed Monday becomes
    // Wednesday, a finished season the next one — and store it, so linked
    // tasks and the server's notifications see the same date.
    const today = request.nextUrl.searchParams.get("today");
    if (today && /^\d{4}-\d{2}-\d{2}$/.test(today)) {
      for (const item of items) {
        const due = effectiveDueDate(item, today);
        if (due === item.nextDueDate) continue;
        item.nextDueDate = due;
        await maintenanceItemsCollection.updateOne({ _id: item._id, userId }, { $set: { nextDueDate: due, updatedAt: new Date() } });
      }
      items.sort((a, b) => a.nextDueDate.localeCompare(b.nextDueDate));
    }

    return NextResponse.json(items);
  } catch {
    return NextResponse.json({ error: "Failed to fetch maintenance items" }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  try {
    const userId = await sessionUserId();
    if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    const parsed = createSchema.safeParse(await request.json());
    if (!parsed.success) {
      return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Invalid input" }, { status: 400 });
    }

    const now = new Date();
    await refuseErased(userId);
    const { daysOfWeek, startTime, dueTime, season, ...rest } = parsed.data;
    const schedule = {
      ...(daysOfWeek ? { daysOfWeek } : {}),
      ...(startTime ? { startTime } : {}),
      ...(dueTime ? { dueTime } : {}),
      ...(season ? { season } : {}),
    };
    const result = await maintenanceItemsCollection.insertOne({
      ...rest,
      ...schedule,
      // The first due date must be a day the schedule allows.
      nextDueDate: nextOccurrence(rest.nextDueDate, { ...rest, ...schedule }),
      userId,
      createdAt: now,
      updatedAt: now,
    });

    const newItem = await maintenanceItemsCollection.findOne({ _id: result.insertedId });
    return NextResponse.json(newItem, { status: 201 });
  } catch {
    return NextResponse.json({ error: "Failed to create maintenance item" }, { status: 500 });
  }
}

export async function PUT(request: NextRequest) {
  try {
    const userId = await sessionUserId();
    if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    const parsed = updateSchema.safeParse(await request.json());
    if (!parsed.success) {
      return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Invalid input" }, { status: 400 });
    }

    const { _id, description, daysOfWeek, startTime, dueTime, season, ...updateData } = parsed.data;
    if (!ObjectId.isValid(_id)) return NextResponse.json({ error: "Invalid input" }, { status: 400 });
    // An empty or null description clears it
    const clearDescription = description === null || (description !== undefined && !description.trim());
    const update: { $set: Record<string, unknown>; $unset?: Record<string, "" > } = {
      $set: { ...updateData, updatedAt: new Date() },
    };
    const unset: Record<string, ""> = {};
    if (clearDescription) unset.description = "";
    else if (description !== undefined) update.$set.description = description;
    // Schedule fields: a value sets, null clears, absent leaves alone.
    const given = { daysOfWeek, startTime, dueTime, season };
    for (const key of SCHEDULE_KEYS) {
      const v = given[key];
      if (v === null) unset[key] = "";
      else if (v !== undefined) update.$set[key] = v;
    }
    if (Object.keys(unset).length) update.$unset = unset;

    // Keep the due date on a day the (possibly new) schedule allows.
    const current = await maintenanceItemsCollection.findOne({ _id: new ObjectId(_id), userId });
    if (!current) return NextResponse.json({ error: "Not found" }, { status: 404 });
    const merged = { ...current, ...update.$set };
    for (const key of Object.keys(unset)) delete (merged as Record<string, unknown>)[key];
    update.$set.nextDueDate = nextOccurrence(merged.nextDueDate, merged);

    const result = await maintenanceItemsCollection.findOneAndUpdate(
      { _id: new ObjectId(_id), userId },
      update,
      { returnDocument: "after" }
    );

    if (!result) return NextResponse.json({ error: "Not found" }, { status: 404 });
    return NextResponse.json(result);
  } catch {
    return NextResponse.json({ error: "Failed to update maintenance item" }, { status: 500 });
  }
}

export async function DELETE(request: NextRequest) {
  try {
    const userId = await sessionUserId();
    if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    const { searchParams } = new URL(request.url);
    const id = searchParams.get("id");
    if (!id) return NextResponse.json({ error: "ID required" }, { status: 400 });

    await maintenanceItemsCollection.deleteOne({ _id: new ObjectId(id), userId });
    return NextResponse.json({ success: true });
  } catch {
    return NextResponse.json({ error: "Failed to delete maintenance item" }, { status: 500 });
  }
}

// PATCH — mark as done (resets the timer)
export async function PATCH(request: NextRequest) {
  try {
    const userId = await sessionUserId();
    if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    const body = z.object({
      _id: z.string().min(1),
      today: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), // the person's local day
    }).safeParse(await request.json());
    if (!body.success) return NextResponse.json({ error: "Invalid input" }, { status: 400 });

    if (!ObjectId.isValid(body.data._id)) return NextResponse.json({ error: "Invalid input" }, { status: 400 });
    const blocked = await routineGateMessage(userId, "maintenance", new ObjectId(body.data._id), null);
    if (blocked) return NextResponse.json({ error: blocked, checklistBlocked: true }, { status: 400 });
    // Also completes any task scheduled for this item.
    const result = await markMaintenanceDone(userId, new ObjectId(body.data._id), body.data.today);
    if (!result) return NextResponse.json({ error: "Not found" }, { status: 404 });

    return NextResponse.json(result);
  } catch {
    return NextResponse.json({ error: "Failed to mark item as done" }, { status: 500 });
  }
}
