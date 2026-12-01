import {
  APP_OVERRIDE_CHANNEL,
  cloneJsonValue,
  isAppOverrideResponse,
  isCapabilityKey,
  matchesValueType,
  parseAppOverrideUrl,
  type AppOverrideCapability,
  type AppOverrideRequest,
  type AppOverrideState,
  type JsonValue,
} from './protocol';

export interface AppOverrideConnection {
  readonly appId: string;
  readonly appName: string;
  /** The last acknowledged state. Stale after connected becomes false. */
  readonly capabilities: AppOverrideCapability[];
  readonly connected: boolean;
  apply: (key: string, value: JsonValue) => Promise<AppOverrideCapability[]>;
  reset: (key: string) => Promise<AppOverrideCapability[]>;
  refresh: () => Promise<AppOverrideCapability[]>;
  /** End control without closing the app or changing its current values. */
  disconnect: () => void;
}

export interface AppOverrideConnectOptions {
  expectedAppId?: string;
  timeoutMs?: number;
  onDisconnect?: (reason: string) => void;
}

type Command = { type: 'get-state' } | { type: 'apply'; key: string; value: JsonValue } | { type: 'reset'; key: string };
interface Pending {
  resolve: (state: AppOverrideState) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
  mutation: boolean;
}

/**
 * Call directly in a user click handler: the popup is opened synchronously.
 * A cooperative app bridge and an intact opener relationship are required.
 */
export function connectAppOverrides(url: string, options: AppOverrideConnectOptions = {}): Promise<AppOverrideConnection> {
  const appUrl = parseAppOverrideUrl(url);
  if (options.expectedAppId !== undefined && !isCapabilityKey(options.expectedAppId)) {
    throw new Error('The expected app ID is invalid.');
  }
  const timeoutMs = options.timeoutMs ?? 8_000;
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new Error('The connection timeout must be positive.');
  const popup = window.open(appUrl.href, '_blank');
  if (!popup) return Promise.reject(new Error('The app window was blocked. Allow popups for Chatdex, then connect again.'));

  const sessionId = crypto.randomUUID();
  const helloId = crypto.randomUUID();
  const pending = new Map<string, Pending>();
  let state: AppOverrideState | undefined;
  let disposed = false;
  let connected = false;
  let settled = false;
  let operationQueue = Promise.resolve();
  let heartbeatPending = false;
  let resolveConnection: (connection: AppOverrideConnection) => void;
  let rejectConnection: (error: Error) => void;

  const result = new Promise<AppOverrideConnection>((resolve, reject) => {
    resolveConnection = resolve;
    rejectConnection = reject;
  });

  function post(request: AppOverrideRequest) {
    popup!.postMessage(request, appUrl.origin);
  }

  function dispose(reason: string, notify: boolean) {
    if (disposed) return;
    disposed = true;
    connected = false;
    clearTimeout(helloTimer);
    clearInterval(retryTimer);
    clearInterval(monitorTimer);
    window.removeEventListener('message', onMessage);
    try {
      post({ channel: APP_OVERRIDE_CHANNEL, type: 'disconnect', sessionId, requestId: crypto.randomUUID() });
    } catch { /* The app may have navigated or closed. */ }
    for (const request of pending.values()) {
      clearTimeout(request.timer);
      request.reject(new Error(reason));
    }
    pending.clear();
    if (!settled) {
      settled = true;
      rejectConnection(new Error(reason));
    } else if (notify) options.onDisconnect?.(reason);
  }

  function send(command: Command): Promise<AppOverrideState> {
    if (disposed || !connected) return Promise.reject(new Error('Connect to the app before changing its values.'));
    if (popup!.closed) {
      dispose('The app window closed. Its last displayed state is no longer live.', true);
      return Promise.reject(new Error('The app window closed.'));
    }
    const requestId = crypto.randomUUID();
    const mutation = command.type !== 'get-state';
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        dispose(mutation
          ? 'The app did not confirm the result in time. It may have changed; inspect the app before reconnecting or retrying.'
          : 'The app stopped responding. The last displayed values are unconfirmed; inspect the app and reconnect.', true);
      }, timeoutMs);
      pending.set(requestId, { resolve, reject, timer, mutation });
      try { post({ channel: APP_OVERRIDE_CHANNEL, sessionId, requestId, ...command }); }
      catch {
        dispose('The app connection was lost. The result is unconfirmed; inspect the app before retrying.', true);
      }
    });
  }

  function enqueue(command: Command): Promise<AppOverrideCapability[]> {
    // Each operation is acknowledged before another mutation is sent.
    const next = operationQueue.then(async () => {
      const updated = await send(command);
      return copyCapabilities(updated.capabilities);
    });
    operationQueue = next.then(() => undefined, () => undefined);
    return next;
  }

  const connection: AppOverrideConnection = {
    get appId() { return state!.appId; },
    get appName() { return state!.appName; },
    get capabilities() { return copyCapabilities(state!.capabilities); },
    get connected() { return connected; },
    apply(key, value) {
      const capability = state?.capabilities.find((item) => item.key === key);
      if (!capability) return Promise.reject(new Error('This app does not expose that override key.'));
      if (!matchesValueType(value, capability.type)) return Promise.reject(new Error(`Use a valid ${capability.type} value for this capability.`));
      return enqueue({ type: 'apply', key, value: cloneJsonValue(value) });
    },
    reset(key) {
      if (!state?.capabilities.some((item) => item.key === key)) return Promise.reject(new Error('This app does not expose that override key.'));
      return enqueue({ type: 'reset', key });
    },
    refresh() { return enqueue({ type: 'get-state' }); },
    disconnect() { dispose('Disconnected. Pending results are unconfirmed; app changes remain until explicitly reset.', false); },
  };

  function onMessage(event: MessageEvent<unknown>) {
    if (disposed || event.source !== popup || event.origin !== appUrl.origin
      || !isAppOverrideResponse(event.data) || event.data.sessionId !== sessionId) return;
    const response = event.data;
    if (!connected) {
      if (response.requestId !== helloId) return;
      if (response.type === 'error') { dispose(response.error, false); return; }
      if (response.type !== 'ready') return;
      if (options.expectedAppId && response.state.appId !== options.expectedAppId) {
        dispose('This URL connected to a different app ID. Check the app URL and expected ID.', false);
        return;
      }
      state = response.state;
      connected = true;
      settled = true;
      clearTimeout(helloTimer);
      clearInterval(retryTimer);
      resolveConnection(connection);
      return;
    }
    const request = pending.get(response.requestId);
    if (!request || response.type === 'ready') return;
    clearTimeout(request.timer);
    if (response.type === 'error') {
      if (response.uncertain && request.mutation) {
        dispose(`The app could not confirm the change: ${response.error} It may have changed; inspect the app before retrying.`, true);
      } else {
        pending.delete(response.requestId);
        request.reject(new Error(response.error));
      }
      return;
    }
    if (response.state.appId !== state!.appId) {
      dispose('The connected app identity changed. The last operation is unconfirmed; inspect the app before reconnecting.', true);
      return;
    }
    pending.delete(response.requestId);
    state = response.state;
    request.resolve(response.state);
  }

  function hello() {
    if (disposed) return;
    if (popup!.closed) { dispose('The app window closed before the connection was ready.', false); return; }
    try { post({ channel: APP_OVERRIDE_CHANNEL, sessionId, requestId: helloId, type: 'hello' }); }
    catch { dispose('The app window is unavailable. Open an app that supports the Chatdex override bridge.', false); }
  }

  window.addEventListener('message', onMessage);
  const helloTimer = setTimeout(() => {
    dispose('The app did not connect. It must install the Chatdex override bridge, allow this Chatdex origin, and retain its opener connection.', false);
  }, timeoutMs);
  const retryTimer = setInterval(hello, 300);
  const monitorTimer = setInterval(() => {
    if (popup!.closed) {
      dispose([...pending.values()].some((request) => request.mutation)
        ? 'The app window closed before confirming the result. It may have changed; inspect the app before retrying.'
        : 'The app window closed. Its last displayed state is no longer live.', true);
      return;
    }
    if (!connected || heartbeatPending || pending.size) return;
    heartbeatPending = true;
    void connection.refresh().catch(() => undefined).finally(() => { heartbeatPending = false; });
  }, 5_000);
  hello();
  return result;
}

function copyCapabilities(capabilities: AppOverrideCapability[]): AppOverrideCapability[] {
  return capabilities.map((capability) => ({ ...capability, value: cloneJsonValue(capability.value), baseValue: cloneJsonValue(capability.baseValue) }));
}
