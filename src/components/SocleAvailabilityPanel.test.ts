import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ConfirmProvider } from "~/components/ConfirmDialog";
import { SocleAvailabilityPanel, availabilityReturnFrom } from "~/components/SocleAvailabilityPanel";
import { appSources } from "~/test/source-scan";

// Settings → Integrations → Availability, in the browser.

const from = (query: string) => availabilityReturnFrom(new URLSearchParams(query));
const render = (query: string) =>
  renderToStaticMarkup(
    createElement(ConfirmProvider, null, createElement(SocleAvailabilityPanel, { returned: from(query), onConnectionChange: () => undefined })),
  );

describe("coming back from Google's sign-in", () => {
  it("reads Socle's outcome and its reason", () => {
    expect(from("settings=availability&availability_connect=connected")).toEqual({ from: "calendar", outcome: "connected", reason: null });
    expect(from("availability_connect=refused")).toEqual({ from: "calendar", outcome: "refused", reason: null });
    expect(from("availability_connect=failed&availability_reason=wrong_mailbox")).toEqual({
      from: "calendar",
      outcome: "failed",
      reason: "wrong_mailbox",
    });
  });

  it("ignores anything else an address could carry", () => {
    expect(from("")).toBeNull();
    expect(from("settings=availability")).toBeNull();
    expect(from("availability_connect=yes")).toBeNull();
    expect(from("availability_connect=failed&availability_reason=<script>alert(1)</script>")).toMatchObject({ outcome: "failed", reason: null });
    expect(from(`availability_connect=failed&availability_reason=${"a".repeat(41)}`)).toMatchObject({ outcome: "failed", reason: null });
  });

  it("says what happened, in words, before anything loads", () => {
    expect(render("availability_connect=connected")).toContain("Calendar connected.");
    expect(render("availability_connect=refused")).toContain("Nothing was connected.");
    expect(render("availability_connect=failed&availability_reason=wrong_mailbox")).toContain("Another Google account signed in");
    expect(render("availability_connect=failed&availability_reason=something_new")).toContain("couldn&#x27;t be connected");
    expect(render("")).toContain("Loading…");
  });
});

describe("coming back from Socle's sign-in", () => {
  it("reads EisenQ's own word for how it ended, and nothing of the sign-in itself", () => {
    expect(from("settings=availability&socle_connect=connected")).toEqual({ from: "socle", outcome: "connected", reason: null });
    expect(from("socle_connect=refused")).toEqual({ from: "socle", outcome: "refused", reason: null });
    expect(from("socle_connect=failed&socle_reason=not_listed")).toEqual({ from: "socle", outcome: "failed", reason: "not_listed" });
    expect(from("socle_connect=done")).toBeNull();
    expect(from("socle_connect=failed&socle_reason=<b>")).toEqual({ from: "socle", outcome: "failed", reason: null });
    // A code or a state in the address is never read.
    expect(from("code=made-up-code&state=made-up")).toBeNull();
  });

  it("says what happened, in words", () => {
    expect(render("socle_connect=connected")).toContain("Socle connected.");
    expect(render("socle_connect=refused")).toContain("The sign-in to Socle was cancelled. Nothing was connected.");
    expect(render("socle_connect=failed&socle_reason=not_listed")).toContain("list EisenQ for Availability yet");
    expect(render("socle_connect=failed&socle_reason=not_set_up")).toContain("set up in EisenQ yet");
    expect(render("socle_connect=failed&socle_reason=unreachable")).toContain("be reached");
    expect(render("socle_connect=failed&socle_reason=something_new")).toContain("finish. Start again.");
  });
});

describe("the rules, in the code", () => {
  const panel = appSources().find((s) => s.file === "components/SocleAvailabilityPanel.tsx")!.text;

  it("calls EisenQ's own routes only, never Socle", () => {
    const called = [...panel.matchAll(/fetch\(\s*[`"]([^`"]+)/g)].map((m) => m[1]);
    expect(called.length).toBeGreaterThan(0);
    for (const address of called) expect(address).toMatch(/^\/api\/socle\//);
    expect(panel).not.toMatch(/socle-services|clerk\.socle/);
  });

  it("asks before it removes the availability or disconnects Socle, and says what can't be undone", () => {
    const remove = panel.slice(panel.indexOf("const removeAvailability = async"), panel.indexOf("const ask = async"));
    expect(remove.indexOf("await confirm(")).toBeGreaterThan(-1);
    expect(remove.indexOf("await confirm(")).toBeLessThan(remove.indexOf('fetch("/api/socle/availability", { method: "DELETE" })'));
    expect(remove).toContain("if (!sure) return;");
    expect(remove).toContain("This can&apos;t be undone".replace("&apos;", "'"));
    expect(remove).toContain("Your contact isn't touched.");
    const disconnect = panel.slice(panel.indexOf("const disconnectSocle = async"), panel.indexOf("const removeAvailability = async"));
    expect(disconnect.indexOf("await confirm(")).toBeLessThan(disconnect.indexOf('fetch("/api/socle/connection"'));
    // Nothing presses either for the person: each has one caller, a button's onClick.
    expect(panel.match(/removeAvailability\(\)/g)).toHaveLength(1);
    expect(panel.match(/disconnectSocle\(\)/g)).toHaveLength(1);
  });

  it("starts the sign-in to Socle with a POST to EisenQ, then leaves for an https address only", () => {
    const connect = panel.slice(panel.indexOf("const connectSocle = async"), panel.indexOf("window.location.assign(url)"));
    expect(connect).toContain('fetch("/api/socle/connect", { method: "POST" })');
    expect(connect).toContain('!url.startsWith("https://")');
    // The secret, the code and the tokens never reach this file.
    expect(panel).not.toMatch(/client_secret|code_verifier|refresh_token|access_token/i);
  });

  it("says legal's words, as reviewed on edwinder237/socle#297 (E11)", () => {
    expect(panel).toContain(
      "Socle is disconnected, but EisenQ couldn't disconnect your calendars first: Socle no longer accepts its token. If a calendar was connected, Socle may still be reading it. To stop that today, remove the access in your Google Account (Security → Your connections to third-party apps & services). Then connect Socle again and disconnect it here, or, if that doesn't work, delete it in Socle by its runbook.",
    );
    expect(panel).toContain(
      "Before you delete your EisenQ account, press this, then Disconnect Socle. Press it the same day, too, if you ever delete your own contact in Socle.",
    );
    expect(panel).toContain(
      "Calendars you connected before stay in Socle until you disconnect them here or remove the access in your Google Account.",
    );
  });

  it("adds the person to Availability on their own press only, and only shows the button when Socle doesn't have them", () => {
    // One caller, a button's onClick: not the load, not a return from a sign-in, not "Ask Socle".
    expect(panel.match(/addMe\(\)/g)).toHaveLength(1);
    expect(panel).toContain("onClick={() => void addMe()}");
    expect(panel).toContain("status?.connected && status.registered === false");
    const posts = [...panel.matchAll(/fetch\("\/api\/socle\/availability", \{ method: "POST" \}\)/g)];
    expect(posts).toHaveLength(1);
    const add = panel.slice(panel.indexOf("const addMe = async"), panel.indexOf("const removeAvailability = async"));
    expect(add).toContain('fetch("/api/socle/availability", { method: "POST" })');
    expect(panel).toContain("time zone only: no calendar and no working hours");
  });

  it("leaves the page to connect: no popup, no timer, nothing kept in the browser", () => {
    expect(panel).toContain("window.location.assign(");
    expect(panel).not.toMatch(/window\.open|target="_blank"/);
    expect(panel).not.toMatch(/setInterval|setTimeout/);
    expect(panel).not.toMatch(/localStorage|sessionStorage|document\.cookie/);
  });
});
