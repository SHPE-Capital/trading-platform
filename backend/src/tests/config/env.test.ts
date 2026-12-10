import { assertProdSafety, parseBool, type ProdSafetyInput } from "../../config/env";

describe("parseBool", () => {
  it.each(["true", "TRUE", "1", "yes", "On", " true "])("reads %p as true", (raw) => {
    expect(parseBool("X", raw, false)).toBe(true);
  });

  it.each(["false", "False", "0", "no", "OFF"])("reads %p as false", (raw) => {
    expect(parseBool("X", raw, true)).toBe(false);
  });

  it("uses the default when unset or blank", () => {
    expect(parseBool("X", undefined, true)).toBe(true);
    expect(parseBool("X", "", false)).toBe(false);
    expect(parseBool("X", "  ", true)).toBe(true);
  });

  it("throws on anything else instead of reading it as false", () => {
    expect(() => parseBool("ENABLE_X", "ture", false)).toThrow(/ENABLE_X must be true\/false/);
  });
});

describe("assertProdSafety", () => {
  const prod: ProdSafetyInput = {
    runtimeOrigin: "aws-prod",
    alpacaTradingMode: "paper",
    enableLiveTrading: false,
    executionTarget: "alpaca-paper",
    corsOrigin: "https://app.vercel.app,https://*.vercel.app",
  };

  it("accepts the documented production settings", () => {
    expect(() => assertProdSafety(prod)).not.toThrow();
    expect(() => assertProdSafety({ ...prod, executionTarget: "sim" })).not.toThrow();
  });

  it.each<[string, Partial<ProdSafetyInput>, RegExp]>([
    ["live trading mode", { alpacaTradingMode: "live" }, /ALPACA_TRADING_MODE must be paper/],
    ["the live-trading flag", { enableLiveTrading: true }, /ENABLE_LIVE_TRADING must be false/],
    ["the live execution target", { executionTarget: "alpaca-live" }, /EXECUTION_TARGET must not be alpaca-live/],
    ["unset CORS_ORIGIN", { corsOrigin: undefined }, /CORS_ORIGIN must be set/],
    ["blank CORS_ORIGIN", { corsOrigin: " , " }, /CORS_ORIGIN must be set/],
    ["a localhost CORS origin", { corsOrigin: "https://app.vercel.app, http://localhost:3000" }, /localhost/],
    ["a loopback CORS origin", { corsOrigin: "http://127.0.0.1:3000" }, /localhost/],
  ])("refuses %s on aws-prod", (_label, override, message) => {
    expect(() => assertProdSafety({ ...prod, ...override })).toThrow(message);
  });

  it("reports every problem at once", () => {
    expect(() => assertProdSafety({ ...prod, enableLiveTrading: true, corsOrigin: undefined }))
      .toThrow(/ENABLE_LIVE_TRADING.*; CORS_ORIGIN/);
  });

  it("leaves other origins alone", () => {
    expect(() => assertProdSafety({
      runtimeOrigin: "local", alpacaTradingMode: "live", enableLiveTrading: true,
      executionTarget: "alpaca-live", corsOrigin: undefined,
    })).not.toThrow();
  });
});

describe("env at startup", () => {
  const saved = { ...process.env };
  afterEach(() => {
    process.env = { ...saved };
  });

  function load(overrides: Record<string, string>): unknown {
    process.env = { ...saved, ...overrides };
    let loaded: unknown;
    jest.isolateModules(() => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      loaded = require("../../config/env").env;
    });
    return loaded;
  }

  it("refuses an aws-prod process with a localhost CORS origin", () => {
    expect(() => load({ APP_RUNTIME_ORIGIN: "aws-prod", CORS_ORIGIN: "http://localhost:3000" }))
      .toThrow(/aws-prod refuses to start/);
  });

  it("starts an aws-prod process with production settings", () => {
    expect(load({
      APP_RUNTIME_ORIGIN: "aws-prod", CORS_ORIGIN: "https://app.vercel.app", STRATEGY_POLICY_PROFILE: "shared",
      ALPACA_TRADING_MODE: "paper", ENABLE_LIVE_TRADING: "false", EXECUTION_TARGET: "sim",
    })).toMatchObject({ runtimeOrigin: "aws-prod", alpacaTradingMode: "paper" });
  });

  it("rejects an unknown ALPACA_TRADING_MODE", () => {
    expect(() => load({ ALPACA_TRADING_MODE: "Paper" })).toThrow(/ALPACA_TRADING_MODE must be paper or live/);
  });

  it("rejects a malformed boolean", () => {
    expect(() => load({ BACKTESTS_ENABLED: "maybe" })).toThrow(/BACKTESTS_ENABLED must be true\/false/);
  });

  it("reads LATENCY_PROBE=1 as on, as the docs describe", () => {
    expect(load({ LATENCY_PROBE: "1" })).toMatchObject({ latencyProbe: true });
  });

  // These feed setInterval directly. Node runs a delay that is not a positive
  // 32-bit millisecond count (0, negative, Infinity, past ~24.8 days) after
  // 1 ms, so a typo would poll the broker or Supabase continuously.
  it.each<[string, string]>([
    ["BROKER_SYNC_INTERVAL_MS", "0"],
    ["BROKER_SYNC_INTERVAL_MS", "-60000"],
    ["BROKER_SYNC_INTERVAL_MS", "Infinity"],
    ["BROKER_SYNC_INTERVAL_MS", "3000000000"],
    ["MOMENTUM_ARTIFACT_POLL_SECONDS", "Infinity"],
    ["MOMENTUM_ARTIFACT_POLL_SECONDS", "3000000"],
    ["LATENCY_PROBE_EXPORT_SECONDS", "Infinity"],
  ])("refuses %s=%s, which a timer would run every millisecond", (key, raw) => {
    expect(() => load({ [key]: raw })).toThrow(new RegExp(`${key} must be a positive`));
  });

  it("accepts the documented timer intervals", () => {
    expect(load({
      BROKER_SYNC_INTERVAL_MS: "60000", MOMENTUM_ARTIFACT_POLL_SECONDS: "60", LATENCY_PROBE_EXPORT_SECONDS: "60",
    })).toMatchObject({ brokerSyncIntervalMs: 60_000, momentumArtifactPollSeconds: 60, latencyProbeExportSeconds: 60 });
  });
});
