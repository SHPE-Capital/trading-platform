import { TradingStatusFeed, liveMarketContext } from "../../core/live/tradingStatusFeed";
import { AlpacaClockHours } from "../../core/market/marketHours";

const asset = { tradable: true, status: "active", shortable: true, easy_to_borrow: true };

describe("TradingStatusFeed", () => {
  it("polls the symbols strategies ask about and maps asset flags and buying power", async () => {
    const fetchAsset = jest.fn(async (symbol: string) => (symbol === "XYZ" ? { ...asset, easy_to_borrow: false } : asset));
    const feed = new TradingStatusFeed({ fetchAsset, fetchBuyingPower: async () => 50_000, now: () => 123 });
    expect(feed.tradingStatus("QQQ")).toBeNull(); // first ask starts polling
    expect(feed.tradingStatus("XYZ")).toBeNull();
    await feed.refresh();
    expect(feed.tradingStatus("QQQ")).toEqual({ ts: 123, halted: false, shortable: true, shortRestricted: false, buyingPower: 50_000 });
    expect(feed.tradingStatus("XYZ")).toMatchObject({ shortable: false });
    fetchAsset.mockResolvedValueOnce({ ...asset, tradable: false }).mockResolvedValueOnce({ ...asset, status: "inactive" });
    await feed.refresh();
    expect([feed.tradingStatus("QQQ")!.halted, feed.tradingStatus("XYZ")!.halted]).toEqual([true, true]);
  });

  it("keeps the last answer, with its original time, when a poll fails", async () => {
    let now = 1;
    let fail = false;
    const feed = new TradingStatusFeed({
      fetchAsset: async () => { if (fail) throw new Error("down"); return asset; },
      fetchBuyingPower: async () => 10, now: () => now,
    });
    feed.tradingStatus("QQQ");
    await feed.refresh();
    fail = true;
    now = 99;
    await feed.refresh();
    expect(feed.tradingStatus("QQQ")!.ts).toBe(1);
  });

  it("builds the live market context from the Alpaca clock's next close", async () => {
    const close = Date.parse("2026-11-27T13:00:00-05:00"); // day-after-Thanksgiving early close
    const clock = new AlpacaClockHours(async () => ({ is_open: true, next_open: "2026-11-30T09:30:00-05:00", next_close: new Date(close).toISOString() }));
    expect(clock.sessionCloseAt(close - 1)).toBeNull(); // unknown until the first refresh
    await clock.refresh();
    const context = liveMarketContext(clock, null);
    expect(context.sessionCloseAt!(close - 60_000)).toBe(close);
    expect(context.sessionCloseAt!(close + 1)).toBeNull();
    expect(context.tradingStatus).toBeUndefined();
  });
});
