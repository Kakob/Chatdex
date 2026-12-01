import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { connectAppOverrides, type AppOverrideConnection } from './bridge';
import { type AppOverrideRequest, type AppOverrideResponse, type AppOverrideState } from './protocol';

const appOrigin = 'https://app.example';
const popup = { postMessage: vi.fn(), closed: false, close: vi.fn() };
const connections: AppOverrideConnection[] = [];

function state(value = false, appId = 'example-app'): AppOverrideState {
  return {
    appId, appName: 'Example app',
    capabilities: [{ key: 'player.autoplay', label: 'Autoplay', kind: 'behavior', type: 'boolean', value, baseValue: false, overridden: value }],
  };
}

function lastRequest(): AppOverrideRequest {
  return popup.postMessage.mock.calls.at(-1)![0] as AppOverrideRequest;
}

function reply(request: AppOverrideRequest, patch: Partial<AppOverrideResponse> = {}, source: object = popup, origin = appOrigin) {
  const data = { ...request, type: request.type === 'hello' ? 'ready' : 'result', state: state(), ...patch };
  window.dispatchEvent(new MessageEvent('message', { data, source: source as Window, origin }));
}

async function connect() {
  const promise = connectAppOverrides(`${appOrigin}/app`, { timeoutMs: 100 });
  reply(lastRequest());
  const connection = await promise;
  connections.push(connection);
  return connection;
}

async function flush() { await Promise.resolve(); await Promise.resolve(); }

beforeEach(() => {
  vi.useFakeTimers();
  popup.postMessage.mockReset();
  popup.close.mockReset();
  popup.closed = false;
  vi.spyOn(window, 'open').mockReturnValue(popup as unknown as Window);
});

afterEach(() => {
  connections.splice(0).forEach((connection) => connection.disconnect());
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('Chatdex app controller', () => {
  it('opens synchronously, authenticates origin/source/session, and checks app identity', async () => {
    const promise = connectAppOverrides(`${appOrigin}/app`, { expectedAppId: 'example-app', timeoutMs: 100 });
    expect(window.open).toHaveBeenCalledWith(`${appOrigin}/app`, '_blank');
    const hello = lastRequest();
    expect(popup.postMessage.mock.calls[0][1]).toBe(appOrigin);
    let resolved = false;
    void promise.then(() => { resolved = true; });
    reply(hello, {}, {}, appOrigin);
    reply(hello, {}, popup, 'https://app.example.evil.test');
    reply(hello, { sessionId: 'session-wrong-00000001' });
    await flush();
    expect(resolved).toBe(false);
    reply(hello);
    const connection = await promise;
    connections.push(connection);
    expect(connection.appId).toBe('example-app');
    expect(connection.connected).toBe(true);
  });

  it('only updates state after the matching app acknowledgement, preserving values from mutation by callers', async () => {
    const connection = await connect();
    const applied = connection.apply('player.autoplay', true);
    await flush();
    const change = lastRequest();
    expect(change).toMatchObject({ type: 'apply', key: 'player.autoplay', value: true });
    expect(connection.capabilities[0].value).toBe(false);
    reply(change, { requestId: crypto.randomUUID(), state: state(true) });
    expect(connection.capabilities[0].value).toBe(false);
    reply(change, { state: state(true) });
    expect((await applied)[0].value).toBe(true);
    const copy = connection.capabilities;
    copy[0].value = false;
    expect(connection.capabilities[0].value).toBe(true);
    const reset = connection.reset('player.autoplay');
    await flush();
    reply(lastRequest(), { state: state(false) });
    expect((await reset)[0].overridden).toBe(false);
  });

  it('serializes mutating operations and rejects unknown keys and invalid types locally', async () => {
    const connection = await connect();
    await expect(connection.apply('unknown', true)).rejects.toThrow(/expose/);
    await expect(connection.apply('player.autoplay', 'yes')).rejects.toThrow(/boolean/);
    const applied = connection.apply('player.autoplay', true);
    const reset = connection.reset('player.autoplay');
    await flush();
    const change = lastRequest();
    expect(change.type).toBe('apply');
    expect(popup.postMessage.mock.calls.filter(([r]) => r.type === 'reset')).toHaveLength(0);
    reply(change, { state: state(true) });
    await applied;
    await flush();
    expect(lastRequest().type).toBe('reset');
    reply(lastRequest());
    await reset;
  });

  it('treats a mutation timeout as uncertain, disconnects, and ignores late acknowledgements', async () => {
    const onDisconnect = vi.fn();
    const opening = connectAppOverrides(`${appOrigin}/app`, { timeoutMs: 100, onDisconnect });
    reply(lastRequest());
    const connection = await opening;
    connections.push(connection);
    const applied = connection.apply('player.autoplay', true);
    const rejection = expect(applied).rejects.toThrow(/may have changed/);
    await flush();
    const change = lastRequest();
    await vi.advanceTimersByTimeAsync(101);
    await rejection;
    expect(connection.connected).toBe(false);
    expect(onDisconnect).toHaveBeenCalledWith(expect.stringMatching(/inspect the app/));
    reply(change, { state: state(true) });
    expect(connection.capabilities[0].value).toBe(false);
    await expect(connection.apply('player.autoplay', true)).rejects.toThrow(/Connect/);
    expect(popup.close).not.toHaveBeenCalled();
  });

  it('reports host validation errors without pretending success, and uncertainty disconnects', async () => {
    const connection = await connect();
    const invalid = connection.apply('player.autoplay', true);
    const rejected = expect(invalid).rejects.toThrow('App refused');
    await flush();
    reply(lastRequest(), { type: 'error', error: 'App refused', uncertain: false });
    await rejected;
    expect(connection.connected).toBe(true);
    const uncertain = connection.apply('player.autoplay', true);
    const failed = expect(uncertain).rejects.toThrow(/may have changed/);
    await flush();
    reply(lastRequest(), { type: 'error', error: 'Write interrupted', uncertain: true });
    await failed;
    expect(connection.connected).toBe(false);
  });

  it('disconnects pending operations without closing the app or silently resetting it', async () => {
    const connection = await connect();
    const pending = connection.apply('player.autoplay', true);
    const rejection = expect(pending).rejects.toThrow(/Disconnected/);
    await flush();
    connection.disconnect();
    await rejection;
    expect(lastRequest().type).toBe('disconnect');
    expect(popup.close).not.toHaveBeenCalled();
    expect(popup.postMessage.mock.calls.some(([request]) => request.type === 'reset')).toBe(false);
  });

  it('reports blocked windows, mismatched app identity and missing bridge', async () => {
    vi.mocked(window.open).mockReturnValueOnce(null);
    await expect(connectAppOverrides(`${appOrigin}/app`)).rejects.toThrow(/blocked/);
    const wrong = connectAppOverrides(`${appOrigin}/app`, { expectedAppId: 'another-app', timeoutMs: 100 });
    const mismatch = expect(wrong).rejects.toThrow(/different app ID/);
    reply(lastRequest());
    await mismatch;
    const missing = connectAppOverrides(`${appOrigin}/app`, { timeoutMs: 100 });
    const timeout = expect(missing).rejects.toThrow(/install the Chatdex override bridge/);
    await vi.advanceTimersByTimeAsync(101);
    await timeout;
  });

  it('detects closed app tabs and stops all control', async () => {
    const onDisconnect = vi.fn();
    const opening = connectAppOverrides(`${appOrigin}/app`, { onDisconnect });
    reply(lastRequest());
    const connection = await opening;
    connections.push(connection);
    popup.closed = true;
    await vi.advanceTimersByTimeAsync(5_000);
    expect(connection.connected).toBe(false);
    expect(onDisconnect).toHaveBeenCalledWith(expect.stringMatching(/closed/));
  });

  it('reports uncertainty when the app closes during an unacknowledged mutation', async () => {
    const opening = connectAppOverrides(`${appOrigin}/app`);
    reply(lastRequest());
    const connection = await opening;
    connections.push(connection);
    const mutation = connection.apply('player.autoplay', true);
    const rejection = expect(mutation).rejects.toThrow(/may have changed/);
    await flush();
    popup.closed = true;
    await vi.advanceTimersByTimeAsync(5_000);
    await rejection;
    expect(connection.connected).toBe(false);
  });
});
