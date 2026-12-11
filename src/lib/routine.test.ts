import { describe, expect, it } from "vitest";
import { isScheduledOn, missedDates, nextScheduledDay, weeklyLabel } from "~/lib/routine";

// "Every N weeks" on a weekly routine. Made-up items only. 2030-01-07 is a
// Monday; weeks run Monday to Sunday, as the day picker.

const garbage = { frequency: "weekly" as const, daysOfWeek: [3], everyWeeks: 2, weeksFrom: "2030-01-07" }; // Wednesdays, every other week

describe("every N weeks", () => {
  it("comes up on its days in every Nth week, counted from the week it starts", () => {
    expect(isScheduledOn(garbage, "2030-01-09")).toBe(true); // Wed, week 0
    expect(isScheduledOn(garbage, "2030-01-16")).toBe(false); // Wed, week 1
    expect(isScheduledOn(garbage, "2030-01-23")).toBe(true); // Wed, week 2
    expect(isScheduledOn(garbage, "2030-01-22")).toBe(false); // Tue: not one of its days
    // Before the starting week, the same rhythm going back.
    expect(isScheduledOn(garbage, "2029-12-26")).toBe(true);
    expect(isScheduledOn(garbage, "2030-01-02")).toBe(false);
  });

  it("counts the week of the starting day, whatever day of that week it is", () => {
    // Starting on the Sunday of week 0 is the same as starting on its Monday.
    expect(isScheduledOn({ ...garbage, weeksFrom: "2030-01-13" }, "2030-01-09")).toBe(true);
    expect(isScheduledOn({ ...garbage, weeksFrom: "2030-01-14" }, "2030-01-09")).toBe(false);
  });

  it("works for every 3 and 4 weeks", () => {
    const every3 = { ...garbage, everyWeeks: 3 };
    expect(["2030-01-09", "2030-01-16", "2030-01-23", "2030-01-30"].map((d) => isScheduledOn(every3, d))).toEqual([true, false, false, true]);
    const every4 = { ...garbage, everyWeeks: 4 };
    expect(nextScheduledDay(every4, "2030-01-10")).toBe("2030-02-06");
  });

  it("is every week when unset or 1, as before", () => {
    const weekly = { frequency: "weekly" as const, daysOfWeek: [3] };
    expect(isScheduledOn(weekly, "2030-01-16")).toBe(true);
    expect(isScheduledOn({ ...weekly, everyWeeks: 1, weeksFrom: "2030-01-07" }, "2030-01-16")).toBe(true);
  });

  it("gives the next day in its own week, skipping the off weeks", () => {
    expect(nextScheduledDay(garbage, "2030-01-10")).toBe("2030-01-23");
    expect(nextScheduledDay(garbage, "2030-01-09")).toBe("2030-01-09");
  });

  it("counts only its own weeks as missed", () => {
    const item = { ...garbage, completedDates: [], carryOver: true, createdAt: new Date(2030, 0, 1).toISOString() };
    expect(missedDates(item, "2030-01-24")).toEqual(["2030-01-23", "2030-01-09"]);
  });

  it("says how often in the label", () => {
    expect(weeklyLabel([3], 2)).toBe("Wed · every 2 wks");
    expect(weeklyLabel([3])).toBe("Wed");
    expect(weeklyLabel([0, 1, 2, 3, 4, 5, 6], 2)).toBe("Every day · every 2 wks");
  });
});
