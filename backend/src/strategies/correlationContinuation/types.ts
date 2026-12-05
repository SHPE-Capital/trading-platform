import type { Quote, Trade } from "../../types/market";

/** Broker/venue state an entry needs that the quote and trade feed does not carry. */
export interface TradingStatus {
  ts: number;
  halted: boolean;
  shortable: boolean;
  shortRestricted: boolean;
  buyingPower: number;
}

export type TapeRecord =
  | { kind: "trade"; ts: number; data: Trade }
  | { kind: "quote"; ts: number; data: Quote }
  | { kind: "status"; ts: number; halted: boolean; shortable: boolean; shortRestricted: boolean; buyingPower: number }
  | { kind: "clock"; ts: number }
  | { kind: "shutdown"; ts: number };

export interface SessionCalendar {
  date: string;
  /** Regular-session close, minutes after 00:00 ET (960 normally, earlier on early-close days). */
  closeMinute: number;
  /** Epoch ms of scheduled releases the news filter blocks entries around. */
  news: number[];
  /** False when the economic calendar does not cover this date. */
  newsComplete: boolean;
}

export interface RoundTrip {
  entryTs: number;
  exitTs: number;
  direction: "long" | "short";
  qty: number;
  entryPrice: number;
  exitPrice: number;
  pnl: number;
  reason: string;
  /** Stop (and 1:1 target) distance in dollars per share, fixed at entry. */
  stopDistance: number;
}
