import type { Quote, Trade } from "../../types/market";
import type { SessionCalendar, TapeRecord } from "./session";

export const fixtureDates = ["2026-10-13", "2026-10-14", "2026-10-15", "2026-10-16"];
const MINUTE = 60_000;

export function makeTrade(symbol: string, ts: number, price: number): TapeRecord {
  const data: Trade = { symbol, ts, price, size: 100, isoTs: new Date(ts).toISOString() };
  return { kind: "trade", ts, data };
}

export function makeQuote(symbol: string, ts: number, price: number, size = 100): TapeRecord {
  const data: Quote = {
    symbol, ts, isoTs: new Date(ts).toISOString(), bidPrice: price - 0.01, askPrice: price + 0.01,
    bidSize: size, askSize: size, midPrice: price, spread: 0.02, microPrice: price, imbalance: 0,
  };
  return { kind: "quote", ts, data };
}

/** Directed paths exercise trade and guard plumbing. They are intentionally not a market model. */
export function* syntheticTape(): Generator<TapeRecord> {
  for (const [index, date] of fixtureDates.entries()) {
    const start = Date.parse(`${date}T00:00:00-04:00`);
    const sign = index === 1 ? -1 : 1;
    const prices = (offset: number, spyOffset = offset) => [500 + offset * sign, 600 + spyOffset * sign * 1.2];
    for (let minute = index === 3 ? 240 : 0; minute < 565; minute += 5) {
      const ts = start + minute * MINUTE;
      const offset = minute === 0 || minute === 240 ? 0 : 0.04 + Math.sin(minute) * 0.02;
      const [qqq, spy] = prices(offset);
      for (let count = 0; count < 12; count++) {
        yield makeTrade("QQQ", ts + count * 2, qqq);
        yield makeTrade("SPY", ts + count * 2 + 1, spy);
      }
    }

    const active = start + 565 * MINUTE;
    for (let bar = 0; bar < 82; bar++) {
      const barStart = active + bar * 30_000;
      const trend = 0.08 + bar * 0.026 + 0.012 * Math.sin(bar / 3);
      const disconnection = 0.08 + bar * 0.026 + 0.10 * Math.cos(bar);
      let qqq = trend, spy = index === 2 ? disconnection : trend;
      if (bar === 70) { qqq = 0; spy = 0; }
      if (bar === 71) { qqq = 0.007; spy = 0.14; }
      if (bar === 72) { qqq = 0.01; spy = 0.36; }
      if (bar >= 73) { qqq = index === 1 ? 0.01 - (bar - 72) * 0.15 : 0.01 + (bar - 72) * 0.18; spy = 0.36 + (bar - 72) * 0.07; }
      yield { kind: "status", ts: barStart, halted: false, shortable: true, shortRestricted: false, buyingPower: 100_000 };
      for (let tick = 0; tick < 1000; tick++) {
        const ts = barStart + tick * 29;
        const prior = tick < 100 && bar !== 70 ? -0.007 : 0;
        const spot = prices(qqq + prior, spy + prior);
        if (tick % 40 === 0) {
          yield makeQuote("QQQ", ts, spot[0], index === 2 ? 45 : 2_000);
          yield makeQuote("SPY", ts, spot[1], 2_000);
        }
        yield makeTrade("QQQ", ts, spot[0]);
        yield makeTrade("SPY", ts + 1, spot[1]);
      }
    }
    yield { kind: "clock", ts: start + 720 * MINUTE };
    yield { kind: "clock", ts: start + 900 * MINUTE };
  }
}

export const fixtureCalendar: SessionCalendar[] = fixtureDates.map((date, index) => ({
  date, closeMinute: 960, newsComplete: true,
  news: index === 2 ? [Date.parse(`${date}T10:00:00-04:00`)] : [],
}));
