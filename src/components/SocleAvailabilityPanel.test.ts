import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ConfirmProvider } from "~/components/ConfirmDialog";
import { SocleAvailabilityPanel, calendarReturnFrom } from "~/components/SocleAvailabilityPanel";
import { appSources } from "~/test/source-scan";

// Settings → Integrations → Availability, in the browser.

const from = (query: string) => calendarReturnFrom(new URLSearchParams(query));

describe("coming back from Google's sign-in", () => {
  it("reads Socle's outcome and its reason", () => {
    expect(from("settings=availability&availability_connect=connected")).toEqual({ outcome: "connected", reason: null });
    expect(from("availability_connect=refused")).toEqual({ outcome: "refused", reason: null });
    expect(from("availability_connect=failed&availability_reason=wrong_mailbox")).toEqual({ outcome: "failed", reason: "wrong_mailbox" });
  });

  it("ignores anything else an address could carry", () => {
    expect(from("")).toBeNull();
    expect(from("settings=availability")).toBeNull();
    expect(from("availability_connect=yes")).toBeNull();
    expect(from("availability_connect=failed&availability_reason=<script>alert(1)</script>")).toEqual({ outcome: "failed", reason: null });
    expect(from(`availability_connect=failed&availability_reason=${"a".repeat(41)}`)).toEqual({ outcome: "failed", reason: null });
  });

  it("says what happened, in words, before anything loads", () => {
    const render = (query: string) =>
      renderToStaticMarkup(
        createElement(ConfirmProvider, null, createElement(SocleAvailabilityPanel, { returned: from(query), onConnectionChange: () => undefined })),
      );
    expect(render("availability_connect=connected")).toContain("Calendar connected.");
    expect(render("availability_connect=refused")).toContain("Nothing was connected.");
    expect(render("availability_connect=failed&availability_reason=wrong_mailbox")).toContain("Another Google account signed in");
    expect(render("availability_connect=failed&availability_reason=something_new")).toContain("couldn&#x27;t be connected");
    expect(render("")).toContain("Loading…");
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

  it("leaves the page to connect: no popup, no timer, nothing kept in the browser", () => {
    expect(panel).toContain("window.location.assign(");
    expect(panel).not.toMatch(/window\.open|target="_blank"/);
    expect(panel).not.toMatch(/setInterval|setTimeout/);
    expect(panel).not.toMatch(/localStorage|sessionStorage|document\.cookie/);
  });
});
