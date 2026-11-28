import { type NextRequest, NextResponse } from "next/server";
import { tasksCollection } from "~/server/db";
import { ObjectId } from "mongodb";
import { sessionUserId } from "~/server/session";

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ taskId: string }> }
) {
  try {
    const userId = await sessionUserId();

    if (!userId) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const { taskId } = await params;

    if (!ObjectId.isValid(taskId)) {
      return NextResponse.json({ error: "Invalid task ID" }, { status: 400 });
    }

    // Verify parent task exists and belongs to user
    // Use { field: null } to match docs where field is null OR doesn't exist
    const parentTask = await tasksCollection.findOne({
      _id: new ObjectId(taskId),
      userId,
      parentTaskId: null as unknown as undefined  // Must be a parent task (not a subtask)
    });

    if (!parentTask) {
      return NextResponse.json({ error: "Parent task not found" }, { status: 404 });
    }

    // Fetch real subtasks (parentTaskId) plus soft-linked tasks (linkedParentId),
    // which also remain top-level in the matrix.
    const oid = new ObjectId(taskId);
    const subtasks = await tasksCollection
      .find({
        userId,
        $or: [{ parentTaskId: oid }, { linkedParentId: oid }],
      })
      .sort({ createdAt: 1 })  // Oldest first for subtasks
      .toArray();

    return NextResponse.json(subtasks);
  } catch {
    return NextResponse.json({ error: "Failed to fetch subtasks" }, { status: 500 });
  }
}
