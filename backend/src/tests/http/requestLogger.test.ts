jest.mock("../../utils/logger", () => ({ logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() } }));

import express from "express";
import request from "supertest";
import { requestLogger } from "../../app/middleware/requestLogger";
import { logger } from "../../utils/logger";

function app() {
  const a = express();
  a.use(requestLogger);
  a.get("/health", (_req, res) => { res.json({ status: "ok" }); });
  a.get("/api/system/health", (_req, res) => { res.status(503).json({ status: "down" }); });
  a.get("/api/orders", (_req, res) => { res.json([]); });
  return a;
}

const httpLines = () => (logger.info as jest.Mock).mock.calls.filter((c) => c[0] === "HTTP").map((c) => c[1]);

describe("requestLogger", () => {
  beforeEach(() => (logger.info as jest.Mock).mockClear());

  it("does not log a successful health check", async () => {
    await request(app()).get("/health?probe=1").expect(200);
    expect(httpLines()).toEqual([]);
  });

  it("still logs a failing health check and every other request", async () => {
    await request(app()).get("/api/system/health").expect(503);
    await request(app()).get("/api/orders").expect(200);
    expect(httpLines().map((l) => [l.path, l.status])).toEqual([["/api/system/health", 503], ["/api/orders", 200]]);
  });
});
