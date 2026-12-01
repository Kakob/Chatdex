import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { installAppOverrideBridge, type RuntimeOverrideCapability } from './runtime';
import { APP_OVERRIDE_CHANNEL, type AppOverrideRequest, type AppOverrideResponse, type JsonValue } from './protocol';

const origin = 'https://chatdex.example';
const controller = { postMessage: vi.fn() };
let cleanup: (() => void) | undefined;
let value: JsonValue;
let apply: Mock<RuntimeOverrideCapability['apply']>;
let reset: Mock<RuntimeOverrideCapability['reset']>;

function request(type: AppOverrideRequest['type'], extras = {}, sessionId = 'session-000000000000001'): AppOverrideRequest {
  return { channel: APP_OVERRIDE_CHANNEL, sessionId, requestId: crypto.randomUUID(), type, ...extras } as AppOverrideRequest;
}

async function send(data: AppOverrideRequest, source: object = controller, senderOrigin = origin) {
  window.dispatchEvent(new MessageEvent('message', { data, source: source as Window, origin: senderOrigin }));
  await new Promise((resolve) => setTimeout(resolve, 0));
}

function latest(): AppOverrideResponse {
  return controller.postMessage.mock.calls.at(-1)![0] as AppOverrideResponse;
}

function install(extra: Partial<RuntimeOverrideCapability> = {}) {
  cleanup = installAppOverrideBridge({
    appId: 'example-app', appName: 'Example app', allowedControllerOrigins: [origin],
    capabilities: [{
      key: 'player.autoplay', label: 'Autoplay', kind: 'behavior', type: 'boolean',
      getValue: () => value, apply, reset, ...extra,
    }],
  });
}

beforeEach(() => {
  value = false;
  apply = vi.fn((next: JsonValue) => { value = next; });
  reset = vi.fn(() => { value = false; });
  controller.postMessage.mockReset();
  Object.defineProperty(window, 'opener', { configurable: true, value: controller });
});

afterEach(() => {
  cleanup?.();
  cleanup = undefined;
  Object.defineProperty(window, 'opener', { configurable: true, value: null });
});

describe('cooperative app runtime', () => {
  it('requires the exact opener and origin, and a handshake before mutations', async () => {
    install();
    await send(request('apply', { key: 'player.autoplay', value: true }));
    await send(request('hello'), controller, 'https://chatdex.example.evil.test');
    await send(request('hello'), { postMessage: vi.fn() });
    expect(controller.postMessage).not.toHaveBeenCalled();
    expect(apply).not.toHaveBeenCalled();
    await send(request('hello'));
    expect(latest()).toMatchObject({ type: 'ready', state: { appId: 'example-app', capabilities: [{ value: false, baseValue: false, overridden: false }] } });
    expect(controller.postMessage.mock.calls.at(-1)![1]).toBe(origin);
  });

  it('acknowledges actual applied values, resets to the app default and rejects stale sessions', async () => {
    install();
    await send(request('hello'));
    await send(request('apply', { key: 'player.autoplay', value: true }));
    expect(value).toBe(true);
    expect(latest()).toMatchObject({ type: 'result', state: { capabilities: [{ value: true, baseValue: false, overridden: true }] } });
    await send(request('reset', { key: 'player.autoplay' }));
    expect(value).toBe(false);
    expect(latest()).toMatchObject({ type: 'result', state: { capabilities: [{ value: false, overridden: false }] } });
    await send(request('hello', {}, 'session-000000000000002'));
    const count = controller.postMessage.mock.calls.length;
    await send(request('apply', { key: 'player.autoplay', value: true }));
    await send(request('hello'));
    expect(controller.postMessage).toHaveBeenCalledTimes(count);
    expect(value).toBe(false);
  });

  it('validates allowlisted keys, declared types and app-specific constraints', async () => {
    install({ validate: (next) => next === false });
    await send(request('hello'));
    await send(request('apply', { key: 'unknown', value: true }));
    expect(latest()).toMatchObject({ type: 'error', uncertain: false });
    await send(request('apply', { key: 'player.autoplay', value: 'yes' }));
    expect(latest()).toMatchObject({ type: 'error', error: expect.stringMatching(/boolean/) });
    await send(request('apply', { key: 'player.autoplay', value: true }));
    expect(latest()).toMatchObject({ type: 'error', error: expect.stringMatching(/rejected/) });
    expect(apply).not.toHaveBeenCalled();
  });

  it('prevents replayed operations and serializes asynchronous handlers', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    apply = vi.fn(async (next: JsonValue) => { await gate; value = next; });
    install();
    await send(request('hello'));
    const change = request('apply', { key: 'player.autoplay', value: true });
    await send(change);
    await send(change);
    await send(request('reset', { key: 'player.autoplay' }));
    expect(reset).not.toHaveBeenCalled();
    expect(latest().type).toBe('ready');
    release();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(apply).toHaveBeenCalledTimes(1);
    expect(reset).toHaveBeenCalledTimes(1);
    expect(value).toBe(false);
  });

  it('marks an error after a handler starts as uncertain, preserving truthful state', async () => {
    apply = vi.fn((next: JsonValue) => { value = next; throw new Error('Handler interrupted'); });
    install();
    await send(request('hello'));
    await send(request('apply', { key: 'player.autoplay', value: true }));
    expect(value).toBe(true);
    expect(latest()).toMatchObject({ type: 'error', uncertain: true, error: 'Handler interrupted' });
  });

  it('disconnects without resetting app state and rejects further use of that session', async () => {
    install();
    await send(request('hello'));
    await send(request('apply', { key: 'player.autoplay', value: true }));
    await send(request('disconnect'));
    await send(request('reset', { key: 'player.autoplay' }));
    await send(request('hello'));
    expect(value).toBe(true);
    expect(reset).not.toHaveBeenCalled();
    await send(request('hello', {}, 'session-000000000000003'));
    expect(latest()).toMatchObject({ type: 'ready', sessionId: 'session-000000000000003', state: { capabilities: [{ value: true, overridden: true }] } });
  });

  it('rejects unsafe origin lists, duplicate controls and invalid host values', () => {
    expect(() => installAppOverrideBridge({ appId: 'app', appName: 'App', allowedControllerOrigins: ['*'], capabilities: [] })).toThrow();
    expect(() => installAppOverrideBridge({ appId: 'app', appName: 'App', allowedControllerOrigins: [`${origin}/path`], capabilities: [] })).toThrow(/exact/);
    expect(() => install({ getValue: () => Number.NaN })).toThrow(/JSON/);
  });
});
