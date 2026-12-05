/**
 * core/market/marketContext.ts
 *
 * Market facts a strategy may need that the quote/trade/bar feed does not
 * carry: the current session's close (early closes included) and a symbol's
 * trading status (halt, shortability, account buying power). Strategies must
 * not call brokers themselves, so the runtime that owns those connections
 * installs a provider here and strategies read it synchronously.
 *
 * Process-wide, like the simulated clock: a live runtime installs the broker-
 * fed provider at boot (runtime/bootstrap.ts); a backtest worker runs one job
 * per process. Absent facts are null, and each strategy decides how to treat
 * them (CorrelationContinuationStrategy fails closed in live).
 */

/** Broker/venue state of one symbol. */
export interface SymbolTradingStatus {
  /** When this was observed (epoch ms). */
  ts: number;
  halted: boolean;
  shortable: boolean;
  shortRestricted: boolean;
  /** Account buying power (USD) at `ts`. */
  buyingPower: number;
}

export interface MarketContext {
  /** Epoch ms of the close of the session in progress at `ts`, or null when unknown or closed. */
  sessionCloseAt?(ts: number): number | null;
  /** Latest known status of `symbol`, or null when none has been observed yet. */
  tradingStatus?(symbol: string): SymbolTradingStatus | null;
}

let current: MarketContext = {};

/** Installs the process's provider; null removes it. */
export function setMarketContext(context: MarketContext | null): void {
  current = context ?? {};
}

export function getMarketContext(): MarketContext {
  return current;
}
