import { type NextRequest, NextResponse } from "next/server";
import { verifyTurnstileToken } from "~/lib/turnstile";
import { z } from "zod";

// Validation schema
const contactSchema = z.object({
  email: z.string().email("Invalid email address"),
  message: z.string().min(10, "Message too short").max(5000, "Message too long"),
  "cf-turnstile-response": z.string().min(1, "Turnstile verification required"),
});

export async function POST(request: NextRequest) {
  try {
    const rawBody: unknown = await request.json();
    const parseResult = contactSchema.safeParse(rawBody);

    if (!parseResult.success) {
      return NextResponse.json(
        { error: "Invalid request data", details: parseResult.error.flatten() },
        { status: 400 }
      );
    }

    const { "cf-turnstile-response": turnstileToken } = parseResult.data;

    // Verify Turnstile token
    const ip = request.headers.get("cf-connecting-ip") ??
               request.headers.get("x-forwarded-for")?.split(",")[0] ??
               request.headers.get("x-real-ip");

    const verification = await verifyTurnstileToken(turnstileToken, ip ?? undefined);

    if (!verification.success) {
      return NextResponse.json(
        { error: verification.error ?? "Bot verification failed" },
        { status: 403 }
      );
    }

    // What happens to a message (sent, stored, or the form removed) is Marc's
    // call (edwinder237/socle#103). Until then it is checked and dropped: the
    // sender's address and words are never logged.

    return NextResponse.json(
      { success: true, message: "Message received successfully" },
      { status: 200 }
    );
  } catch (error) {
    // The error's name only: a JSON parse error quotes the start of the body.
    console.error("Contact form error:", error instanceof Error ? error.name : "unknown");
    return NextResponse.json(
      { error: "Failed to process message" },
      { status: 500 }
    );
  }
}
