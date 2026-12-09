jest.mock("../../utils/logger", () => ({ logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() } }));

import { LedgerMaintainer } from "../../core/ledger/ledgerMaintainer";
import { EventBus } from "../../core/engine/eventBus";
import type { DriftStore } from "../../core/ledger/driftCheck";
import type { IBroker } from "../../core/broker/IBroker";

function setup(open: { value: boolean }, now: { value: number }) {
  const broker = { accountId: "sim:test", getPositions: jest.fn(async () => []) } as unknown as IBroker;
  const driftStore: DriftStore = {
    runPositions: async () => [],
    runningRunIds: async () => new Set<string>(),
    replaceDrift: async () => {},
  };
  const afterPass = jest.fn(async () => {});
  const maintainer = new LedgerMaintainer({
    broker,
    sync: null,
    driftStore,
    eventBus: new EventBus(),
    mode: "paper",
    intervalMs: 60_000,
    offHoursIntervalMs: 15 * 60_000,
    isOpen: () => open.value,
    now: () => now.value,
    afterPass,
  });
  return { maintainer, afterPass };
}

describe("LedgerMaintainer schedule", () => {
  it("passes on every tick while the market is open", async () => {
    const { maintainer, afterPass } = setup({ value: true }, { value: 0 });
    await maintainer.runOnce();
    maintainer.tick();
    maintainer.tick();
    await maintainer.runOnce(); // joins the queued pass
    await maintainer.runOnce();
    expect(afterPass.mock.calls.length).toBeGreaterThanOrEqual(3);
  });

  it("skips ticks while closed until the off-hours gap has passed", async () => {
    const now = { value: 0 };
    const { maintainer, afterPass } = setup({ value: false }, now);
    await maintainer.runOnce();
    expect(afterPass).toHaveBeenCalledTimes(1);

    now.value = 14 * 60_000;
    maintainer.tick();
    await maintainer.runOnce();
    expect(afterPass).toHaveBeenCalledTimes(2); // only the explicit runOnce

    now.value = 30 * 60_000;
    maintainer.tick(); // 16 min after the last pass
    await new Promise((resolve) => setImmediate(resolve));
    expect(afterPass).toHaveBeenCalledTimes(3);
  });

  it("passes on the first tick after the open, whatever the off-hours gap", async () => {
    const open = { value: false };
    const now = { value: 0 };
    const { maintainer, afterPass } = setup(open, now);
    await maintainer.runOnce();
    open.value = true;
    now.value = 60_000;
    maintainer.tick();
    await new Promise((resolve) => setImmediate(resolve));
    expect(afterPass).toHaveBeenCalledTimes(2);
  });
});
