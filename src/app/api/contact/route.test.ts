import { inspect } from "node:util";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { verifyTurnstileToken } from "~/lib/turnstile";
import { jsonRequest } from "~/test/helpers";

// POST /api/contact: what the form does with a message is Marc's call
// (edwinder237/socle#103). Whatever it does, the sender's address and words
// never go to the logs.

vi.mock("~/lib/turnstile", () => ({ verifyTurnstileToken: vi.fn() }));

const EMAIL = "sender@example.com";
const MESSAGE = "Hello, this is a made-up message about my account.";

let logs: string[];

async function post(body: unknown) {
  const { POST } = await import("~/app/api/contact/route");
  return POST(jsonRequest("/api/contact", "POST", body));
}

beforeEach(() => {
  vi.mocked(verifyTurnstileToken).mockResolvedValue({ success: true });
  logs = [];
  for (const level of ["info", "warn", "error", "log", "debug"] as const) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => void logs.push(args.map((a) => inspect(a)).join(" ")));
  }
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("POST /api/contact", () => {
  it("answers as before, and logs neither the sender's address nor the message", async () => {
    const res = await post({ email: EMAIL, message: MESSAGE, "cf-turnstile-response": "token" });
    expect(res.status).toBe(200);
    const all = logs.join("\n");
    expect(all).not.toContain(EMAIL);
    expect(all).not.toContain(MESSAGE.slice(0, 20));
  });

  it("logs nothing the sender typed when the body isn't JSON", async () => {
    const { POST } = await import("~/app/api/contact/route");
    const res = await POST(
      new (await import("next/server")).NextRequest("https://www.eisenq.app/api/contact", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: `${EMAIL} ${MESSAGE}`,
      }),
    );
    expect(res.status).toBe(500);
    // A JSON parse error quotes the start of the body.
    expect(logs.join("\n")).not.toContain("sender@");
  });
});
