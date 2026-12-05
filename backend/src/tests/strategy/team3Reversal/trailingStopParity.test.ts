/**
 * tests/strategy/team3Reversal/trailingStopParity.test.ts
 *
 * VERSION 10 parity: with useTrailingStopLoss off (the default, and off in L2), every
 * signal and fill must be exactly what VERSION 9 produced. The fixture was recorded
 * from the VERSION 9 code (commit 01d2407) on the same seeded synthetic sessions;
 * set WRITE_TEAM3_PARITY_FIXTURE=1 only to re-record it from a known-good version.
 */

jest.mock('../../../config/env', () => jest.requireActual('./envMock'));

import fs from 'node:fs';
import path from 'node:path';
import { team3ReversalManifest } from '../../../strategies/team3Reversal/manifest';
import type { Team3ReversalConfig } from '../../../strategies/team3Reversal/team3ReversalConfig';
import type { Bar } from '../../../types/market';
import { day, runTeam3, type Step } from './engine';

const FIXTURE = path.join(__dirname, 'fixtures', 'team3V9Parity.json');

/** Deterministic PRNG (mulberry32) so the sessions are identical on every run. */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A full 390-bar session: a choppy random walk with occasional jumps, so entries, stops and targets all happen. */
function session(seed: number, start: number): Step[] {
  const r = rng(seed);
  let px = start;
  return Array.from({ length: 390 }, () => {
    const jump = r() < 0.03 ? (r() - 0.5) * 0.02 : 0;
    px = Math.max(1, px * (1 + (r() - 0.5) * 0.002 + jump));
    return { close: Math.round(px * 100) / 100, volume: 50_000 + Math.floor(r() * 150_000) };
  });
}

function sessions(): Bar[] {
  const days = ['2026-10-06', '2026-10-07'];
  const symbols: [string, number][] = [['AAPL', 230], ['MSFT', 410], ['NVDA', 120], ['SPY', 570]];
  return days.flatMap((d, di) => symbols.flatMap(([s, px], si) => day(s, d, session(1_000 + di * 10 + si, px))));
}

const L2 = team3ReversalManifest.defaultConfig as Partial<Team3ReversalConfig>;
const CASES: Record<string, Partial<Team3ReversalConfig>> = {
  baseline: {},
  l2: { ...L2, symbols: undefined },
  scaleOut: { useScaleOut: true, maxHoldBars: 60 },
  partwayVolume: { usePartwayTarget: true, useVolume: true, useVwapRegime: true },
  tightStop: { entryZ: 1.5, stopZ: 2.2, minEdgeBps: 5 },
};

async function digest(overrides: Partial<Team3ReversalConfig>) {
  const { signals, fills } = await runTeam3(sessions(), overrides);
  return {
    signals: signals.map((s) => ({ symbol: s.symbol, direction: s.direction, qty: s.qty, meta: s.meta })),
    fills: fills.map((f) => ({ symbol: f.symbol, side: f.side, qty: f.qty, price: f.price, ts: f.ts })),
  };
}

describe('VERSION 10 parity with useTrailingStopLoss off', () => {
  jest.setTimeout(60_000);

  it('produces exactly the VERSION 9 signals and fills', async () => {
    const actual: Record<string, unknown> = {};
    for (const [name, overrides] of Object.entries(CASES)) {
      const clean = Object.fromEntries(Object.entries(overrides).filter(([, v]) => v !== undefined));
      actual[name] = await digest(clean);
    }
    if (process.env.WRITE_TEAM3_PARITY_FIXTURE === '1') {
      fs.mkdirSync(path.dirname(FIXTURE), { recursive: true });
      fs.writeFileSync(FIXTURE, `${JSON.stringify(actual, null, 1)}\n`);
    }
    const expected = JSON.parse(fs.readFileSync(FIXTURE, 'utf8'));
    // The fixture must exercise every exit path the trailing stop could disturb.
    const reasons = new Set(Object.values(expected as Record<string, { signals: { meta?: { reason?: string } }[] }>)
      .flatMap((c) => c.signals.map((s) => s.meta?.reason)).filter(Boolean));
    expect([...reasons].sort()).toEqual(expect.arrayContaining(['close', 'stop', 'target']));
    expect(JSON.parse(JSON.stringify(actual))).toEqual(expected);
  });
});
