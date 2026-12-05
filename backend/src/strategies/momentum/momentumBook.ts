/**
 * strategies/momentum/momentumBook.ts
 *
 * The momentum strategy's own book: positions and P&L built only from the
 * fills of this strategy's orders (team3Reversal/contract/book.ts pattern).
 *
 * Why: portfolioState is the whole account, netted per symbol, so another
 * strategy's long in a momentum symbol would look like a momentum position
 * (and be managed, exited or counted in the daily halt). This book never sees
 * another strategy's fills.
 *
 * Fed by sync(orderState) on every evaluation: each fill of an order whose
 * strategyId is ours is applied once (by fill id). After a restart, seed()
 * loads the run's restored positions (from its persisted fills) and marks the
 * fills already in orderState as applied, so nothing counts twice.
 */

import { PortfolioStateManager } from "../../core/state/portfolioState";
import type { OrderStateManager } from "../../core/state/orderState";
import type { Position } from "../../types/portfolio";

const OPEN = new Set(["pending", "submitted", "acknowledged", "partial_fill"]);

export interface SeedPosition {
  symbol: string;
  qty: number;
  avgEntryPrice: number;
}

export class MomentumBook {
  private readonly book = new PortfolioStateManager(0);
  private readonly applied = new Set<string>();
  private openSymbols = new Set<string>();

  constructor(private readonly strategyId: string) {}

  /** Applies this strategy's new fills and refreshes which symbols have working orders. */
  sync(orderState: OrderStateManager): void {
    const open = new Set<string>();
    for (const o of orderState.getAllOrders()) {
      if (o.strategyId !== this.strategyId) continue;
      if (OPEN.has(o.status)) open.add(o.symbol);
      for (const f of o.fills) {
        if (this.applied.has(f.id)) continue;
        this.applied.add(f.id);
        this.book.applyFill(f);
      }
    }
    this.openSymbols = open;
  }

  /**
   * Restart: the run's positions as restored from its own fills. Fills of this
   * strategy's orders already in orderState are part of that state, so they
   * are marked applied rather than counted again.
   */
  seed(positions: readonly SeedPosition[], orderState: OrderStateManager | null, ts: number): void {
    if (orderState) {
      for (const o of orderState.getAllOrders()) {
        if (o.strategyId === this.strategyId) for (const f of o.fills) this.applied.add(f.id);
      }
    }
    for (const p of positions) {
      if (!(p.qty > 0) || this.book.getPosition(p.symbol)) continue;
      const id = `seed:${p.symbol}`;
      this.applied.add(id);
      this.book.applyFill({
        id, orderId: id, symbol: p.symbol, side: "buy", qty: p.qty, price: p.avgEntryPrice,
        notional: p.qty * p.avgEntryPrice, commission: 0, ts, isoTs: new Date(ts).toISOString(),
      });
    }
  }

  updatePrice(symbol: string, price: number): void {
    if (this.book.getPosition(symbol)) this.book.updatePrice(symbol, price);
  }

  position(symbol: string): Position | null {
    return this.book.getPosition(symbol);
  }

  positions(): Position[] {
    return this.book.getAllPositions();
  }

  /** Symbols with an order of ours still working, as of the last sync. */
  openOrderSymbols(): string[] {
    return [...this.openSymbols];
  }

  hasOpenOrder(symbol: string): boolean {
    return this.openSymbols.has(symbol);
  }

  /** Realized plus unrealized P&L of everything this strategy traded. */
  pnl(): number {
    const s = this.book.getSnapshot();
    return s.totalRealizedPnl + s.totalUnrealizedPnl;
  }
}
