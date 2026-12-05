// One handler registry per socket (see alpacaTradeStreamResilience.test.ts).
jest.mock('ws', () => jest.fn().mockImplementation(() => {
  const handlers: Record<string, Array<(...args: unknown[]) => void>> = {};
  return {
    handlers,
    on: jest.fn((event: string, handler: (...args: unknown[]) => void) => { (handlers[event] ??= []).push(handler); }),
    send: jest.fn(),
    close: jest.fn(),
    ping: jest.fn(),
    terminate: jest.fn(),
  };
}));
jest.mock('../../config/env', () => ({
  env: {
    alpacaApiKey: 'test-key',
    alpacaApiSecret: 'test-secret',
    alpacaDataStreamUrl: 'wss://stream.data.alpaca.markets/v2/iex',
    logLevel: 'error',
  },
}));

import WebSocket from 'ws';
import { AlpacaMarketDataAdapter, reconnectDelayMs } from '../../adapters/alpaca/marketData';
import { EventBus } from '../../core/engine/eventBus';

const MockWebSocket = WebSocket as unknown as jest.Mock;
type FakeSocket = Record<'on' | 'send' | 'close' | 'ping' | 'terminate', jest.Mock> & {
  handlers: Record<string, Array<(...args: unknown[]) => void>>;
};

const socketsOpened = () => MockWebSocket.mock.results.length;

function latestSocket() {
  const results = MockWebSocket.mock.results;
  const ws = results[results.length - 1].value as FakeSocket;
  const emit = (event: string, ...args: unknown[]) => {
    for (const handler of ws.handlers[event] ?? []) handler(...args);
  };
  return { ws, emit };
}

async function connected(adapter: AlpacaMarketDataAdapter) {
  const pending = adapter.connect();
  const socket = latestSocket();
  socket.emit('open');
  socket.emit('message', Buffer.from(JSON.stringify([{ T: 'success', msg: 'authenticated' }])));
  await pending;
  return socket;
}

beforeEach(() => {
  jest.useFakeTimers();
  MockWebSocket.mockClear();
});

afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

describe('AlpacaMarketDataAdapter resilience', () => {
  it('reconnects and restores subscriptions after an unexpected close', async () => {
    const adapter = new AlpacaMarketDataAdapter(new EventBus(), 'paper');
    const first = await connected(adapter);
    adapter.subscribe(['NVDA', 'SPCX']);

    first.emit('close');
    jest.advanceTimersByTime(5_000);
    expect(socketsOpened()).toBe(2);

    const second = latestSocket();
    second.emit('message', Buffer.from(JSON.stringify([{ T: 'success', msg: 'authenticated' }])));
    expect(second.ws.send).toHaveBeenCalledWith(
      JSON.stringify({ action: 'subscribe', quotes: ['NVDA', 'SPCX'], trades: ['NVDA', 'SPCX'], bars: ['NVDA', 'SPCX'], updatedBars: ['NVDA', 'SPCX'] }),
    );
  });

  it('stays closed after a deliberate disconnect()', async () => {
    const adapter = new AlpacaMarketDataAdapter(new EventBus(), 'paper');
    const socket = await connected(adapter);

    adapter.disconnect();
    socket.emit('close');
    jest.advanceTimersByTime(60_000);
    expect(socketsOpened()).toBe(1);
  });

  it('terminates a half-open socket that stops answering pings', async () => {
    const adapter = new AlpacaMarketDataAdapter(new EventBus(), 'paper');
    const socket = await connected(adapter);

    jest.advanceTimersByTime(30_000);
    expect(socket.ws.ping).toHaveBeenCalledTimes(1);
    socket.emit('pong');
    jest.advanceTimersByTime(30_000);
    expect(socket.ws.terminate).not.toHaveBeenCalled();

    jest.advanceTimersByTime(30_000); // the second ping went unanswered
    expect(socket.ws.terminate).toHaveBeenCalledTimes(1);
    socket.emit('close');
    jest.advanceTimersByTime(5_000);
    expect(socketsOpened()).toBe(2);
  });

  it('backs off exponentially while reconnects fail and resets after authenticating', async () => {
    jest.spyOn(Math, 'random').mockReturnValue(0); // no jitter
    const adapter = new AlpacaMarketDataAdapter(new EventBus(), 'paper');
    const first = await connected(adapter);

    first.emit('close');
    jest.advanceTimersByTime(999);
    expect(socketsOpened()).toBe(1);
    jest.advanceTimersByTime(1);
    expect(socketsOpened()).toBe(2); // attempt 1 after 1 s

    latestSocket().emit('close'); // the reconnect failed before authenticating
    jest.advanceTimersByTime(1_999);
    expect(socketsOpened()).toBe(2);
    jest.advanceTimersByTime(1);
    expect(socketsOpened()).toBe(3); // attempt 2 after 2 s

    const third = latestSocket();
    third.emit('message', Buffer.from(JSON.stringify([{ T: 'success', msg: 'authenticated' }])));
    third.emit('close');
    jest.advanceTimersByTime(1_000);
    expect(socketsOpened()).toBe(4); // back to 1 s
  });

  it('reports how long the stream has been down', async () => {
    jest.setSystemTime(1_000_000);
    const adapter = new AlpacaMarketDataAdapter(new EventBus(), 'paper');
    expect(adapter.disconnectedSince).toBe(1_000_000);

    jest.setSystemTime(1_005_000);
    const socket = await connected(adapter);
    expect(adapter.disconnectedSince).toBeNull();

    jest.setSystemTime(1_010_000);
    socket.emit('close');
    expect(adapter.disconnectedSince).toBe(1_010_000);
    // A failed reconnect does not move the start of the outage.
    jest.advanceTimersByTime(1_000);
    latestSocket().emit('close');
    expect(adapter.disconnectedSince).toBe(1_010_000);
  });

  it('stops the heartbeat when the socket closes', async () => {
    const adapter = new AlpacaMarketDataAdapter(new EventBus(), 'paper');
    const socket = await connected(adapter);
    socket.emit('close');
    expect(jest.getTimerCount()).toBe(1); // only the reconnect timer
    adapter.disconnect();
    expect(jest.getTimerCount()).toBe(0);
    expect(socket.ws.ping).not.toHaveBeenCalled();
  });

  it('stops a heartbeat whose socket has no ping() instead of throwing', () => {
    const adapter = new AlpacaMarketDataAdapter(new EventBus(), 'paper');
    (adapter as unknown as { ws: unknown }).ws = { send: jest.fn() };
    (adapter as unknown as { _handleMessage: (d: Buffer) => void })
      ._handleMessage(Buffer.from(JSON.stringify([{ T: 'success', msg: 'authenticated' }])));
    expect(jest.getTimerCount()).toBe(1);
    expect(() => jest.advanceTimersByTime(30_000)).not.toThrow();
    expect(jest.getTimerCount()).toBe(0);
  });
});

describe('reconnectDelayMs', () => {
  it('doubles from 1 s, caps at 60 s and jitters down by at most 25%', () => {
    expect([0, 1, 2, 5, 6, 20].map((n) => reconnectDelayMs(n, () => 0))).toEqual([1_000, 2_000, 4_000, 32_000, 60_000, 60_000]);
    expect(reconnectDelayMs(10, () => 0.999_999)).toBe(45_000);
  });
});
