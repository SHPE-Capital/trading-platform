/**
 * strategies/correlationContinuation/economicCalendar.ts
 *
 * Scheduled US releases the news filter blocks entries around: BLS Employment
 * Situation and CPI (08:30 ET) and FOMC statements (14:00 ET). Shared by the
 * CLI experiment runner and CorrelationContinuationStrategy, so research runs,
 * engine backtests and live trading read one calendar.
 *
 * Sources (read on the official pages; never guess a date):
 *   https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm
 *   https://www.bls.gov/schedule/news_release/empsit.htm
 *   https://www.bls.gov/schedule/news_release/cpi.htm
 *   https://www.bls.gov/schedule/2027/home.htm
 * FOMC dates are tentative until the Fed confirms them. There is no December
 * 2027 FOMC meeting; the Oct 27 2027 meeting is labelled a "Monetary Policy
 * Strategy Meeting" and still ends with a 14:00 statement. November 2026 had no
 * FOMC meeting (Oct 28, then Dec 9).
 */

import { easternTradingTime } from "./analysis";

/** Release times (ET, HH:MM) by session date. */
export const ECONOMIC_EVENTS: Readonly<Record<string, readonly string[]>> = {
  "2026-06-05": ["08:30"], "2026-06-10": ["08:30"], "2026-06-17": ["14:00"],
  "2026-07-02": ["08:30"], "2026-07-14": ["08:30"], "2026-07-29": ["14:00"],
  "2026-08-07": ["08:30"], "2026-08-12": ["08:30"],
  "2026-09-04": ["08:30"], "2026-09-11": ["08:30"], "2026-09-16": ["14:00"],
  "2026-10-02": ["08:30"], "2026-10-14": ["08:30"], "2026-10-28": ["14:00"],
  "2026-11-06": ["08:30"], "2026-11-10": ["08:30"],
  "2026-12-04": ["08:30"], "2026-12-09": ["14:00"], "2026-12-10": ["08:30"],
  "2027-01-08": ["08:30"], "2027-01-13": ["08:30"], "2027-01-27": ["14:00"],
  "2027-02-05": ["08:30"], "2027-02-11": ["08:30"],
  "2027-03-05": ["08:30"], "2027-03-10": ["08:30"], "2027-03-17": ["14:00"],
  "2027-04-02": ["08:30"], "2027-04-13": ["08:30"], "2027-04-28": ["14:00"],
  "2027-05-07": ["08:30"], "2027-05-12": ["08:30"],
  "2027-06-04": ["08:30"], "2027-06-09": ["14:00"], "2027-06-10": ["08:30"],
  "2027-07-02": ["08:30"], "2027-07-14": ["08:30"], "2027-07-28": ["14:00"],
  "2027-08-06": ["08:30"], "2027-08-11": ["08:30"],
  "2027-09-03": ["08:30"], "2027-09-14": ["08:30"], "2027-09-15": ["14:00"],
  "2027-10-08": ["08:30"], "2027-10-14": ["08:30"], "2027-10-27": ["14:00"],
  "2027-11-05": ["08:30"], "2027-11-10": ["08:30"], "2027-11-17": ["14:00"],
  "2027-12-03": ["08:30"], "2027-12-10": ["08:30"],
};

/**
 * Dates ECONOMIC_EVENTS is known to be complete for. A session outside it has
 * newsComplete: false, which (with newsFilter on, the default) blocks every
 * entry that day as news_calendar_missing. Extend both from the official
 * calendars above.
 */
export const EVENTS_COVER = { start: "2026-05-25", end: "2027-12-31" } as const;

export function calendarCovers(date: string): boolean {
  return date >= EVENTS_COVER.start && date <= EVENTS_COVER.end;
}

/** Epoch ms of 00:00 America/New_York on `date`, DST-aware. */
export function easternMidnight(date: string): number {
  for (const offset of ["-04:00", "-05:00"]) {
    const ts = Date.parse(`${date}T00:00:00${offset}`);
    const et = easternTradingTime(ts);
    if (et.day === date && et.minute === 0) return ts;
  }
  throw new Error(`Cannot resolve Eastern midnight for ${date}`);
}

/** Epoch ms of each scheduled release on `date`. */
export function eventTimes(date: string): number[] {
  return (ECONOMIC_EVENTS[date] ?? []).map((hm) => {
    const [hour, minute] = hm.split(":").map(Number);
    return easternMidnight(date) + (hour * 60 + minute) * 60_000;
  });
}

/** Names the sessions the economic calendar does not cover, or null when all are covered. */
export function calendarGapWarning(dates: string[]): string | null {
  const uncovered = dates.filter((date) => !calendarCovers(date));
  if (!uncovered.length) return null;
  return `Economic calendar covers ${EVENTS_COVER.start}..${EVENTS_COVER.end} only; ${uncovered.length} session(s) ` +
    `outside it (${uncovered[0]}..${uncovered.at(-1)}) are marked newsComplete=false, so with newsFilter on every entry ` +
    `those days is blocked as news_calendar_missing. Add the real BLS/FOMC dates to ECONOMIC_EVENTS and extend EVENTS_COVER.`;
}
