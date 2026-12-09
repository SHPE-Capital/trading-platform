/**
 * config/index.ts
 *
 * Frontend application configuration. Reads public environment variables
 * (NEXT_PUBLIC_*) and exports them as a typed config object.
 *
 * All process.env access in the frontend goes through this module.
 */

export const config = {
  /** Backend API base URL */
  apiBaseUrl: process.env.NEXT_PUBLIC_API_BASE_URL ?? "http://localhost:8080/api",

  /**
   * Base URL for backtest endpoints. Backtests execute in worker processes;
   * this only carries queue requests and progress streams, so it points at the
   * API-only process to keep that traffic off the trading runtime.
   */
  backtestApiBaseUrl:
    process.env.NEXT_PUBLIC_BACKTEST_API_BASE_URL ?? "http://localhost:8082/api",

  /** Real-money control plane. Only approval/start-live requests use this URL. */
  liveApiBaseUrl:
    process.env.NEXT_PUBLIC_LIVE_API_BASE_URL ?? "http://localhost:8081/api",

  /**
   * Whether the backtest server accepts quote-fill backtests. Production turns
   * them off (BACKTEST_ALLOW_QUOTE_FILLS=false on the server); the UI then
   * hides the option instead of offering a request that will be refused.
   */
  backtestQuoteFills: process.env.NEXT_PUBLIC_BACKTEST_QUOTE_FILLS !== "false",

  /**
   * Whether the server runs backtests. A lean deploy (DEPLOY_MODE=lean, no
   * backtest worker) refuses them; set NEXT_PUBLIC_BACKTESTS_ENABLED=false
   * there and the UI hides running, saving and comparison backtests. Saved
   * backtests (including members' local runs) still open from their links.
   */
  backtestsEnabled: process.env.NEXT_PUBLIC_BACKTESTS_ENABLED !== "false",

  /** Whether live WebSocket push updates are enabled */
  enableWebSocket: process.env.NEXT_PUBLIC_ENABLE_WEBSOCKET === "true",

  /** WebSocket endpoint for live engine updates */
  wsBaseUrl: process.env.NEXT_PUBLIC_WS_BASE_URL ?? "ws://localhost:8080",

  /** Momentum pages show mock data instead of calling the API (UI work without a backend). */
  momentumMock: process.env.NEXT_PUBLIC_MOMENTUM_MOCK === "true",

  /** App name for display */
  appName: process.env.NEXT_PUBLIC_APP_NAME ?? "SHPE Capital Trading Platform",
} as const;
