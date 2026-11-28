import "server-only";
import { auth } from "@clerk/nextjs/server";
import { isErased } from "~/server/account-erasure";

/**
 * The signed-in person's ID, from their Clerk session. null when nobody is
 * signed in, and when the account was deleted (its tombstone), so a session
 * still alive while the account is erased can't read or write anything
 * (legal's rule, edwinder237/socle, docs/privacy/eisenq-account-deletion.md,
 * point 5.3). Every Clerk-session route takes its user ID from here.
 */
export async function sessionUserId(): Promise<string | null> {
  const { userId } = await auth();
  if (!userId) return null;
  return (await isErased(userId)) ? null : userId;
}
