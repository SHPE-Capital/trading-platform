/**
 * runtime/momentum/sessionCalendar.ts
 *
 * The trading calendar the momentum session guard asks (holidays and early
 * closes): Alpaca's /v2/calendar, one request per session date, cached. Without
 * a fetcher (no data keys) it falls back to the regular weekday session, which
 * knows no holidays; the guard's data-freshness check then catches a holiday.
 *
 * Inputs:  session date "YYYY-MM-DD"; an injected calendar fetch.
 * Outputs: SessionInfo (core/live/sessionGuard.ts) or null when the date has no entry.
 */

import type { SessionInfo } from "../../core/live/sessionGuard";

export interface AlpacaCalendarDay {
  date: string;
  /** "HH:MM", New York time. */
  open: string;
  close: string;
}

export type CalendarFetch = (start: string, end: string) => Promise<AlpacaCalendarDay[]>;

const REGULAR_CLOSE = "16:00";

/** The instant of a New York wall-clock time ("HH:MM") on a date. */
export function newYorkTimeMs(date: string, hhmm: string): number {
  const [h, m] = hhmm.split(":").map(Number);
  const guess = Date.parse(`${date}T${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:00Z`);
  const offsetAt = (utcMs: number): number => {
    const name = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", timeZoneName: "shortOffset" })
      .formatToParts(utcMs).find((p) => p.type === "timeZoneName")?.value ?? "GMT-5";
    const match = /GMT([+-]\d+)(?::(\d+))?/.exec(name);
    const hours = match ? Number(match[1]) : -5;
    const minutes = match?.[2] ? Number(match[2]) * Math.sign(hours) : 0;
    return (hours * 60 + minutes) * 60_000;
  };
  const first = guess - offsetAt(guess);
  return guess - offsetAt(first);
}

function weekday(date: string): number {
  return new Date(`${date}T12:00:00Z`).getUTCDay();
}

export class SessionCalendar {
  private readonly cache = new Map<string, SessionInfo>();

  constructor(private readonly fetchDays: CalendarFetch | null) {}

  /** The session on `date`; a non-trading day is isTradingDay false. Throws when the calendar cannot be read. */
  async getSession(date: string): Promise<SessionInfo> {
    const hit = this.cache.get(date);
    if (hit) return hit;
    let info: SessionInfo;
    if (this.fetchDays === null) {
      const day = weekday(date);
      info = day === 0 || day === 6
        ? { isTradingDay: false, openMs: 0, closeMs: 0, earlyClose: false }
        : { isTradingDay: true, openMs: newYorkTimeMs(date, "09:30"), closeMs: newYorkTimeMs(date, REGULAR_CLOSE), earlyClose: false };
    } else {
      const days = await this.fetchDays(date, date);
      const d = days.find((x) => x.date === date);
      info = d
        ? { isTradingDay: true, openMs: newYorkTimeMs(date, d.open), closeMs: newYorkTimeMs(date, d.close), earlyClose: d.close < REGULAR_CLOSE }
        : { isTradingDay: false, openMs: 0, closeMs: 0, earlyClose: false };
    }
    this.cache.set(date, info);
    if (this.cache.size > 14) this.cache.delete(this.cache.keys().next().value as string);
    return info;
  }
}
