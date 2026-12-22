import { describe, expect, it } from "vitest";
import {
  effectiveDueDate,
  hoursLabel,
  inSeason,
  maintenanceState,
  nextDueAfterDone,
  nextOccurrence,
  pastDueTime,
  seasonLabel,
  untilLabel,
  weekdaysLabel,
  type ScheduleLike,
} from "./maintenance-schedule";

// "Move the car": Mondays and Wednesdays by 12:30, April 1 → December 1.
const car: ScheduleLike = {
  intervalDays: 7,
  nextDueDate: "2026-11-30", // a Monday
  daysOfWeek: [1, 3],
  dueTime: "12:30",
  season: { start: "04-01", end: "12-01" },
};

describe("season", () => {
  it("includes both ends", () => {
    expect(inSeason("2026-04-01", car.season)).toBe(true);
    expect(inSeason("2026-12-01", car.season)).toBe(true);
    expect(inSeason("2026-12-02", car.season)).toBe(false);
    expect(inSeason("2027-03-31", car.season)).toBe(false);
  });
  it("handles a season across New Year", () => {
    const winter = { start: "11-15", end: "03-15" };
    expect(inSeason("2026-12-25", winter)).toBe(true);
    expect(inSeason("2027-02-01", winter)).toBe(true);
    expect(inSeason("2027-06-01", winter)).toBe(false);
  });
});

describe("next occurrence", () => {
  it("lands on the next Monday or Wednesday", () => {
    expect(nextOccurrence("2026-11-24", car)).toBe("2026-11-25"); // Tue → Wed
    expect(nextOccurrence("2026-11-26", car)).toBe("2026-11-30"); // Thu → Mon
  });
  it("skips the off-season to the first occurrence from April 1", () => {
    // Dec 1 2026 is a Tuesday: not a car day, and Dec 2 is out of season.
    expect(nextOccurrence("2026-12-01", car)).toBe("2027-04-05"); // Apr 5 2027 is a Monday
  });
  it("leaves a plain interval item alone", () => {
    expect(nextOccurrence("2026-11-24", { intervalDays: 90, nextDueDate: "2026-11-24" })).toBe("2026-11-24");
  });
});

describe("marking done", () => {
  it("weekday item: the next weekday after today", () => {
    expect(nextDueAfterDone("2026-11-30", car)).toBe("2027-04-05"); // Mon Nov 30 → Wed Dec 2 is off-season
    expect(nextDueAfterDone("2026-11-23", car)).toBe("2026-11-25");
  });
  it("interval item with a season: snaps into the season", () => {
    const tires = { intervalDays: 30, nextDueDate: "2026-11-15", season: { start: "04-01", end: "11-30" } };
    expect(nextDueAfterDone("2026-11-15", tires)).toBe("2027-04-01");
  });
  it("plain interval item: today + interval, as before", () => {
    expect(nextDueAfterDone("2026-11-15", { intervalDays: 90, nextDueDate: "2026-11-15" })).toBe("2027-02-13");
  });
});

describe("effective due date", () => {
  it("is quiet off-season: shows the next season, never late", () => {
    expect(effectiveDueDate({ ...car, nextDueDate: "2026-11-30" }, "2026-12-10")).toBe("2027-04-05");
  });
  it("a missed Monday rolls to Wednesday once Wednesday comes", () => {
    const missed = { ...car, nextDueDate: "2026-11-23" }; // Monday
    expect(effectiveDueDate(missed, "2026-11-24")).toBe("2026-11-23"); // Tuesday: still 1 day late
    expect(effectiveDueDate(missed, "2026-11-25")).toBe("2026-11-25"); // Wednesday: due today
  });
  it("leaves a future due date alone", () => {
    expect(effectiveDueDate({ ...car, nextDueDate: "2026-11-25" }, "2026-11-24")).toBe("2026-11-25");
  });
});

describe("hours", () => {
  it("is past due after the time on the day", () => {
    const today = { ...car, nextDueDate: "2026-11-25" };
    expect(pastDueTime(today, "2026-11-25", "12:29")).toBe(false);
    expect(pastDueTime(today, "2026-11-25", "12:31")).toBe(true);
    expect(pastDueTime({ ...today, lastCompletedDate: "2026-11-25" }, "2026-11-25", "13:00")).toBe(false);
  });
});

describe("labels", () => {
  it("reads naturally", () => {
    expect(weekdaysLabel([3, 1])).toBe("Mon & Wed");
    expect(weekdaysLabel([0, 1, 5])).toBe("Mon, Fri & Sun");
    expect(seasonLabel({ start: "04-01", end: "12-01" })).toBe("Apr 1 → Dec 1");
    expect(hoursLabel({ dueTime: "12:30" })).toBe("by 12:30 PM");
    expect(hoursLabel({ startTime: "09:00", dueTime: "12:30" })).toBe("9:00 AM – 12:30 PM");
  });
});

describe("routine items with a season", () => {
  it("are scheduled only on their weekdays inside the season", async () => {
    const { isScheduledOn, missedDates } = await import("./routine");
    const car = { frequency: "weekly" as const, daysOfWeek: [1, 3], season: { start: "04-01", end: "12-01" } };
    expect(isScheduledOn(car, "2026-11-30")).toBe(true); // Monday, in season
    expect(isScheduledOn(car, "2026-12-07")).toBe(false); // Monday, off-season
    expect(isScheduledOn(car, "2026-11-24")).toBe(false); // Tuesday
    // Off-season Mondays and Wednesdays are never counted as missed.
    const missed = missedDates({ ...car, completedDates: [], createdAt: "2026-11-01T12:00:00" }, "2026-12-10");
    expect(missed.every((d) => d <= "2026-12-01")).toBe(true);
    expect(missed).toContain("2026-11-30");
  });
});

describe("weekday label", () => {
  it("never repeats a day", () => {
    expect(weekdaysLabel([1, 3, 1])).toBe("Mon & Wed");
  });
});

describe("next routine day", () => {
  it("skips to the next weekday, and over the off-season", async () => {
    const { nextScheduledDay } = await import("./routine");
    const car = { frequency: "weekly" as const, daysOfWeek: [1, 3], season: { start: "04-01", end: "12-01" } };
    expect(nextScheduledDay(car, "2026-11-24")).toBe("2026-11-25");
    expect(nextScheduledDay(car, "2026-12-02")).toBe("2027-04-05");
    expect(nextScheduledDay({ frequency: "daily" as const }, "2026-12-02")).toBe("2026-12-02");
  });
});

describe("the maintenance list's dot and next date", () => {
  const dentist: ScheduleLike = { intervalDays: 182, nextDueDate: "2027-06-20" };

  it("is active, with its next date, when it's on its way", () => {
    expect(maintenanceState(dentist, "2026-12-22", "10:00")).toEqual({ state: "active", next: "2027-06-20" });
  });

  it("needs you when it's due today, late, or today's deadline has passed", () => {
    expect(maintenanceState({ ...dentist, nextDueDate: "2026-12-22" }, "2026-12-22", "10:00").state).toBe("due");
    expect(maintenanceState({ ...dentist, nextDueDate: "2026-12-20" }, "2026-12-22", "10:00").state).toBe("due");
    expect(maintenanceState({ ...dentist, nextDueDate: "2026-12-22", dueTime: "09:00" }, "2026-12-22", "10:00").state).toBe("due");
  });

  it("is done when done today, with the date it comes back", () => {
    expect(maintenanceState({ ...dentist, lastCompletedDate: "2026-12-22" }, "2026-12-22", "10:00")).toEqual({ state: "done", next: "2027-06-20" });
  });

  it("is quiet off-season, until the season's first day", () => {
    // "Move the car", in winter: back on the first Monday or Wednesday from April 1.
    expect(maintenanceState({ ...car, nextDueDate: "2026-12-02" }, "2026-12-22", "10:00")).toEqual({ state: "quiet", next: "2027-04-05" });
  });

  it("says how far off a day is", () => {
    expect(untilLabel("2026-12-22", "2026-12-22")).toBe("today");
    expect(untilLabel("2026-12-23", "2026-12-22")).toBe("tomorrow");
    expect(untilLabel("2026-12-30", "2026-12-22")).toBe("in 8 days");
    expect(untilLabel("2027-01-12", "2026-12-22")).toBe("in 3 wks");
    expect(untilLabel("2027-06-20", "2026-12-22")).toBe("in 6 mo");
    expect(untilLabel("2028-12-22", "2026-12-22")).toBe("in 2 yrs");
  });
});
