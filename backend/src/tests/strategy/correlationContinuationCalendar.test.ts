import {
  ECONOMIC_EVENTS, EVENTS_COVER, calendarCovers, calendarGapWarning, easternMidnight, eventTimes,
} from "../../strategies/correlationContinuation/economicCalendar";
import { easternTradingTime } from "../../strategies/correlationContinuation/analysis";

describe("correlation continuation economic calendar", () => {
  it("lists only valid dates inside its coverage, at 08:30 or 14:00 ET", () => {
    for (const [date, times] of Object.entries(ECONOMIC_EVENTS)) {
      expect(date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(new Date(`${date}T12:00:00Z`).toISOString().slice(0, 10)).toBe(date); // a real calendar date
      expect(calendarCovers(date)).toBe(true);
      for (const hm of times) expect(["08:30", "14:00"]).toContain(hm);
      for (const ts of eventTimes(date)) {
        const et = easternTradingTime(ts);
        expect(et.day).toBe(date);
        expect([510, 840]).toContain(et.minute);
      }
    }
  });

  it("includes the verified December 2026 releases and covers through 2027", () => {
    expect(ECONOMIC_EVENTS["2026-12-10"]).toEqual(["08:30"]);
    expect(ECONOMIC_EVENTS["2026-12-09"]).toEqual(["14:00"]);
    expect(EVENTS_COVER.end).toBe("2027-12-31");
    expect(calendarCovers("2027-12-31")).toBe(true);
    expect(calendarCovers("2028-01-03")).toBe(false);
  });

  it("resolves Eastern midnight across DST and warns about uncovered sessions", () => {
    expect(easternMidnight("2026-07-01")).toBe(Date.parse("2026-07-01T00:00:00-04:00"));
    expect(easternMidnight("2026-12-01")).toBe(Date.parse("2026-12-01T00:00:00-05:00"));
    expect(calendarGapWarning(["2026-06-01", "2027-06-01"])).toBeNull();
    expect(calendarGapWarning(["2026-05-01", "2026-06-01"])).toContain("1 session(s)");
  });
});
