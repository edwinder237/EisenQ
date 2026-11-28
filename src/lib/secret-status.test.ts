import { describe, expect, it } from "vitest";
import { icalFeedStatus, keyChange, secretLabel, secretStatus, statusAfter } from "~/lib/secret-status";

// The Settings screen's view of a saved key: "configured · …last4", and what
// Save sends for a key field.

const saved = { configured: true, last4: "wxyz" };
const none = { configured: false, last4: "" };

describe("secretStatus", () => {
  it("keeps only the last four characters of a long value", () => {
    expect(secretStatus("AIzaFAKEgeminiKEY0000000000wxyz")).toEqual(saved);
    expect(secretLabel(saved)).toBe("configured · …wxyz");
  });

  it("shows no characters of a short value, and nothing for no value", () => {
    expect(secretStatus("short-key")).toEqual({ configured: true, last4: "" });
    expect(secretLabel(secretStatus("short-key"))).toBe("configured");
    expect(secretStatus("")).toEqual(none);
    expect(secretStatus(undefined)).toEqual(none);
    expect(secretLabel(none)).toBe("");
  });

  it("tells calendar feeds apart by the part before a fixed file name", () => {
    expect(icalFeedStatus("https://calendar.example.com/ical/x/private-00001111/basic.ics").last4).toBe("1111");
    expect(icalFeedStatus("https://outlook.example.org/owa/calendar/x/FAKE2222/calendar.ics").last4).toBe("2222");
    expect(icalFeedStatus("https://p01.example.net/published/2/FAKEtoken3333").last4).toBe("3333");
  });
});

describe("keyChange", () => {
  it("leaves a saved key alone when the field is untouched", () => {
    expect(keyChange("", saved)).toBeUndefined();
    expect(keyChange("   ", saved)).toBeUndefined();
  });

  it("replaces it with what was typed", () => {
    expect(keyChange("  AIzaNEW  ", saved)).toBe("AIzaNEW");
    expect(statusAfter("AIzaNEWkey000000000abcd", saved)).toEqual({ configured: true, last4: "abcd" });
  });

  it("clears it once removed, and does nothing when there was none", () => {
    expect(keyChange(null, saved)).toBe("");
    expect(statusAfter("", saved)).toEqual(none);
    expect(keyChange(null, none)).toBeUndefined();
  });
});
