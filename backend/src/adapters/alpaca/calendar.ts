/**
 * adapters/alpaca/calendar.ts
 *
 * Alpaca's trading calendar: regular sessions with holidays removed and early
 * closes included. Used by tick-driven backtests and the correlation-
 * continuation data pull.
 */

import { env } from "../../config/env";
import { alpacaGet } from "./rest";

export interface MarketDay {
  date: string;
  /** Regular-session close, minutes after 00:00 ET. */
  closeMinute: number;
}

/** Sessions in [start, end] (YYYY-MM-DD). Uses the paper trading keys; throws when Alpaca does not answer. */
export async function fetchMarketCalendar(start: string, end: string): Promise<MarketDay[]> {
  const base = env.alpacaPaperBaseUrl.replace(/\/v2\/?$/, "");
  const days = await alpacaGet<{ date: string; open: string; close: string }[]>(
    base, `/v2/calendar?start=${start}&end=${end}`, { key: env.alpacaApiKey, secret: env.alpacaApiSecret },
  );
  return days.map(({ date, close }) => {
    const [hour, minute] = close.split(":").map(Number);
    return { date, closeMinute: hour * 60 + minute };
  });
}
