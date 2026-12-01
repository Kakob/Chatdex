import {
  APP_OVERRIDE_CHANNEL,
  cloneJsonValue,
  isAppOverrideRequest,
  isAppOverrideState,
  isCapabilityKey,
  matchesValueType,
  parseAppOverrideUrl,
  type AppOverrideCapability,
  type AppOverrideRequest,
  type AppOverrideResponse,
  type AppOverrideState,
  type AppOverrideValueType,
  type JsonValue,
} from './protocol';

export interface RuntimeOverrideCapability {
  key: string;
  label: string;
  description?: string;
  kind: 'setting' | 'behavior';
  type: AppOverrideValueType;
  getValue: () => JsonValue;
  /** Apply/reset should be atomic: throw before changing state if an operation is invalid. */
  apply: (value: JsonValue) => void | Promise<void>;
  /** Restore the app's own current default. Persistence is the app's choice. */
  reset: () => void | Promise<void>;
  /** Return false or throw to reject an otherwise type-valid value. */
  validate?: (value: JsonValue) => boolean | void;
}

export interface AppOverrideRuntimeOptions {
  appId: string;
  appName: string;
  allowedControllerOrigins: string[];
  capabilities: RuntimeOverrideCapability[];
}

interface Session {
  id: string;
  origin: string;
  source: Window;
  replies: Map<string, { signature: string; response: AppOverrideResponse }>;
}

/**
 * Install in an app that deliberately exposes runtime controls to Chatdex.
 * Only the opener, from an exact allowlisted origin, can establish a session.
 * Disconnect/cleanup stops control; it does not undo acknowledged app changes.
 */
export function installAppOverrideBridge(options: AppOverrideRuntimeOptions): () => void {
  if (!isCapabilityKey(options.appId) || !options.appName.trim() || options.appName.length > 200) {
    throw new Error('Provide a valid app ID and name.');
  }
  const origins = new Set(options.allowedControllerOrigins.map((origin) => {
    const url = parseAppOverrideUrl(origin);
    if (url.origin !== origin) throw new Error('Controller origins must be exact origins without paths or wildcards.');
    return origin;
  }));
  if (origins.size === 0) throw new Error('Allow at least one exact controller origin.');
  if (options.capabilities.length > 100) throw new Error('Expose no more than 100 override capabilities.');

  const capabilities = new Map<string, RuntimeOverrideCapability>();
  const bases = new Map<string, JsonValue>();
  const overridden = new Set<string>();
  for (const capability of options.capabilities) {
    if (!isCapabilityKey(capability.key) || capabilities.has(capability.key)) {
      throw new Error(`Invalid or duplicate capability key: ${capability.key}`);
    }
    capabilities.set(capability.key, { ...capability });
    bases.set(capability.key, cloneJsonValue(capability.getValue()));
  }

  function snapshot(): AppOverrideState {
    const state: AppOverrideState = {
      appId: options.appId,
      appName: options.appName,
      capabilities: [...capabilities.values()].map((capability): AppOverrideCapability => ({
        key: capability.key,
        label: capability.label,
        ...(capability.description ? { description: capability.description } : {}),
        kind: capability.kind,
        type: capability.type,
        value: cloneJsonValue(capability.getValue()),
        baseValue: cloneJsonValue(bases.get(capability.key)!),
        overridden: overridden.has(capability.key),
      })),
    };
    if (!isAppOverrideState(state)) throw new Error('The app returned an invalid override capability or value.');
    return state;
  }
  snapshot(); // Reject an invalid host configuration before accepting a controller.

  let alive = true;
  let session: Session | undefined;
  const retiredSessions = new Set<string>();
  let queue = Promise.resolve();

  const reply = (source: Window, origin: string, response: AppOverrideResponse) => {
    try { source.postMessage(response, origin); } catch { /* The controller may have closed. */ }
  };

  async function handle(request: AppOverrideRequest, source: Window, origin: string) {
    if (!alive) return;
    if (request.type === 'hello') {
      if (retiredSessions.has(request.sessionId)) return;
      // A reconnect from this same opener replaces its abandoned channel. The
      // queue ensures an in-flight old operation finishes before the new state.
      if (session && (session.source !== source || session.origin !== origin)) return;
      if (!session || session.id !== request.sessionId) {
        if (session) retiredSessions.add(session.id);
        session = { id: request.sessionId, source, origin, replies: new Map() };
      }
      try {
        reply(source, origin, { channel: APP_OVERRIDE_CHANNEL, sessionId: request.sessionId, requestId: request.requestId, type: 'ready', state: snapshot() });
      } catch (error) {
        reply(source, origin, { channel: APP_OVERRIDE_CHANNEL, sessionId: request.sessionId, requestId: request.requestId, type: 'error', error: errorText(error) });
      }
      return;
    }
    const active = session;
    if (!active || active.id !== request.sessionId || active.source !== source || active.origin !== origin) return;
    if (request.type === 'disconnect') {
      retiredSessions.add(active.id);
      session = undefined;
      return;
    }

    const signature = JSON.stringify(request);
    const cached = active.replies.get(request.requestId);
    if (cached) {
      reply(source, origin, cached.signature === signature ? cached.response : {
        channel: APP_OVERRIDE_CHANNEL, sessionId: request.sessionId, requestId: request.requestId,
        type: 'error', error: 'A request ID cannot be reused for a different operation.',
      });
      return;
    }

    let startedMutation = false;
    let response: AppOverrideResponse;
    try {
      if (request.type === 'apply' || request.type === 'reset') {
        const capability = capabilities.get(request.key);
        if (!capability) throw new Error('This app does not expose that override key.');
        if (request.type === 'apply') {
          if (!matchesValueType(request.value, capability.type)) {
            throw new Error(`This capability expects a ${capability.type} value.`);
          }
          const value = cloneJsonValue(request.value);
          if (capability.validate?.(value) === false) throw new Error('The app rejected this value.');
          if (!overridden.has(request.key)) bases.set(request.key, cloneJsonValue(capability.getValue()));
          startedMutation = true;
          await capability.apply(value);
          overridden.add(request.key);
        } else {
          startedMutation = true;
          await capability.reset();
          overridden.delete(request.key);
          bases.set(request.key, cloneJsonValue(capability.getValue()));
        }
      }
      response = { channel: APP_OVERRIDE_CHANNEL, sessionId: request.sessionId, requestId: request.requestId, type: 'result', state: snapshot() };
    } catch (error) {
      response = {
        channel: APP_OVERRIDE_CHANNEL, sessionId: request.sessionId, requestId: request.requestId,
        type: 'error', error: errorText(error), uncertain: startedMutation,
      };
    }
    if (!alive) return;
    if (request.type !== 'get-state') active.replies.set(request.requestId, { signature, response });
    // Bound memory without allowing an old mutating request to execute twice.
    // Ending a full session is safer than evicting its replay protection.
    if (active.replies.size >= 1_000) {
      retiredSessions.add(active.id);
      session = undefined;
    }
    reply(source, origin, response);
  }

  function onMessage(event: MessageEvent<unknown>) {
    if (!origins.has(event.origin) || !window.opener || event.source !== window.opener
      || !isAppOverrideRequest(event.data)) return;
    const request = event.data;
    const source = event.source as Window;
    queue = queue.then(() => handle(request, source, event.origin)).catch(() => undefined);
  }
  window.addEventListener('message', onMessage);
  return () => {
    alive = false;
    session = undefined;
    window.removeEventListener('message', onMessage);
  };
}

function errorText(error: unknown): string {
  return (error instanceof Error ? error.message : 'The app could not complete this operation.').slice(0, 2_000);
}
