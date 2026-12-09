import { SessionCalendar, newYorkTimeMs } from "../../runtime/momentum/sessionCalendar";

describe("SessionCalendar", () => {
  it("converts New York wall time across DST", () => {
    expect(new Date(newYorkTimeMs("2026-11-27", "13:00")).toISOString()).toBe("2026-11-27T18:00:00.000Z"); // EST
    expect(new Date(newYorkTimeMs("2026-07-02", "09:30")).toISOString()).toBe("2026-07-02T13:30:00.000Z"); // EDT
  });

  it("reads Alpaca's calendar: early close, holiday, cached per date", async () => {
    const fetch = jest.fn(async (start: string) =>
      start === "2026-11-27" ? [{ date: "2026-11-27", open: "09:30", close: "13:00" }] : []);
    const cal = new SessionCalendar(fetch);
    expect(await cal.getSession("2026-11-27")).toMatchObject({ isTradingDay: true, earlyClose: true, closeMs: Date.parse("2026-11-27T18:00:00Z") });
    expect(await cal.getSession("2026-11-26")).toMatchObject({ isTradingDay: false }); // Thanksgiving
    await cal.getSession("2026-11-27");
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("falls back to the regular weekday session without a calendar", async () => {
    const cal = new SessionCalendar(null);
    expect(await cal.getSession("2026-11-28")).toMatchObject({ isTradingDay: false }); // Saturday
    expect(await cal.getSession("2026-11-24")).toMatchObject({ isTradingDay: true, earlyClose: false, openMs: Date.parse("2026-11-24T14:30:00Z") });
  });

  it("propagates a calendar failure (the guard turns it into calendar_unavailable)", async () => {
    await expect(new SessionCalendar(async () => { throw new Error("503"); }).getSession("2026-11-24")).rejects.toThrow("503");
  });
});
