/**
 * core/live/tradingStatusFeed.ts
 *
 * The live runtime's market context (core/market/marketContext.ts): broker
 * facts strategies read synchronously but must not fetch themselves.
 *
 *   - Session close: the Alpaca clock's next_close while the market is open,
 *     so early closes are honoured.
 *   - Trading status per symbol, polled every 30 s for the symbols strategies
 *     have asked about: Alpaca asset flags (tradable/active -> not halted,
 *     shortable and easy-to-borrow -> shortable) and the account's buying power.
 *
 * Limits: the assets endpoint reports tradability, not intraday LULD halts or
 * the short-sale restriction (SSR); halts show up instead as missing prints,
 * which strategies' stale-data gates catch, and shortRestricted is reported
 * false. A failed poll keeps the last answer with its original timestamp, so
 * a consumer's maximum status age turns a lasting outage into "no status".
 */

import { logger } from "../../utils/logger";
import type { MarketContext, SymbolTradingStatus } from "../market/marketContext";

/** The fields of Alpaca's GET /v2/assets/{symbol} this feed reads. */
export interface AssetFlags {
  tradable: boolean;
  status: string;
  shortable: boolean;
  easy_to_borrow: boolean;
}

export interface TradingStatusFeedDeps {
  fetchAsset(symbol: string): Promise<AssetFlags>;
  fetchBuyingPower(): Promise<number>;
  now?: () => number;
  intervalMs?: number;
}

const DEFAULT_INTERVAL_MS = 30_000;

export class TradingStatusFeed {
  private readonly statuses = new Map<string, SymbolTradingStatus>();
  private readonly wanted = new Set<string>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private refreshing: Promise<void> | null = null;
  private readonly now: () => number;

  constructor(private readonly deps: TradingStatusFeedDeps) {
    this.now = deps.now ?? Date.now;
  }

  /** Latest status of `symbol`; the first ask starts polling it (null until the first answer). */
  tradingStatus(symbol: string): SymbolTradingStatus | null {
    if (!this.wanted.has(symbol)) {
      this.wanted.add(symbol);
      void this.refresh();
    }
    return this.statuses.get(symbol) ?? null;
  }

  /** Polls every wanted symbol once (concurrent calls share one poll). */
  refresh(): Promise<void> {
    this.refreshing ??= this._refresh().finally(() => { this.refreshing = null; });
    return this.refreshing;
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => { void this.refresh(); }, this.deps.intervalMs ?? DEFAULT_INTERVAL_MS);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  private async _refresh(): Promise<void> {
    if (this.wanted.size === 0) return;
    let buyingPower: number;
    try {
      buyingPower = await this.deps.fetchBuyingPower();
    } catch (err) {
      logger.warn("TradingStatusFeed: account buying power unavailable — keeping the last status", { err: String(err) });
      return;
    }
    await Promise.all([...this.wanted].map(async (symbol) => {
      try {
        const asset = await this.deps.fetchAsset(symbol);
        this.statuses.set(symbol, {
          ts: this.now(),
          halted: !asset.tradable || asset.status !== "active",
          shortable: asset.shortable && asset.easy_to_borrow,
          shortRestricted: false,
          buyingPower,
        });
      } catch (err) {
        logger.warn("TradingStatusFeed: asset status unavailable — keeping the last status", { symbol, err: String(err) });
      }
    }));
  }
}

/** The market context a live runtime installs: clock close plus polled trading status. */
export function liveMarketContext(
  clock: { sessionCloseAt(ts: number): number | null } | null,
  status: TradingStatusFeed | null,
): MarketContext {
  return {
    ...(clock ? { sessionCloseAt: (ts: number) => clock.sessionCloseAt(ts) } : {}),
    ...(status ? { tradingStatus: (symbol: string) => status.tradingStatus(symbol) } : {}),
  };
}
