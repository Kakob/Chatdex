/** Cooperative, origin-bound browser protocol. No code or credentials cross this bridge. */
export const APP_OVERRIDE_CHANNEL = 'chatdex:app-overrides:v1';

export type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };
export type AppOverrideValueType = 'boolean' | 'number' | 'string' | 'json';

export interface AppOverrideCapability {
  key: string;
  label: string;
  description?: string;
  kind: 'setting' | 'behavior';
  type: AppOverrideValueType;
  value: JsonValue;
  baseValue: JsonValue;
  overridden: boolean;
}

export interface AppOverrideState {
  appId: string;
  appName: string;
  capabilities: AppOverrideCapability[];
}

interface Envelope {
  channel: typeof APP_OVERRIDE_CHANNEL;
  sessionId: string;
  requestId: string;
}

export type AppOverrideRequest = Envelope & (
  | { type: 'hello' | 'get-state' | 'disconnect' }
  | { type: 'apply'; key: string; value: JsonValue }
  | { type: 'reset'; key: string }
);

export type AppOverrideResponse = Envelope & (
  | { type: 'ready' | 'result'; state: AppOverrideState }
  | { type: 'error'; error: string; uncertain?: boolean }
);

const FORBIDDEN_KEYS = new Set(['__proto__', 'prototype', 'constructor']);
const MAX_JSON_LENGTH = 65_536;

function hasSafeJsonShape(value: unknown, ancestors: Set<object>, depth: number): boolean {
  if (depth > 20) return false;
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return true;
  if (typeof value === 'number') return Number.isFinite(value);
  if (typeof value !== 'object' || ancestors.has(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  if (Array.isArray(value)) {
    if (prototype !== Array.prototype || Object.keys(value).some((key) => !/^(0|[1-9]\d*)$/.test(key))) return false;
  } else if (prototype !== Object.prototype && prototype !== null) return false;
  if (Object.getOwnPropertySymbols(value).length) return false;
  ancestors.add(value);
  const valid = Array.isArray(value)
    ? value.every((item) => hasSafeJsonShape(item, ancestors, depth + 1))
    : Object.entries(value).every(([key, item]) =>
        !FORBIDDEN_KEYS.has(key) && hasSafeJsonShape(item, ancestors, depth + 1));
  ancestors.delete(value);
  return valid;
}

/** Finite, bounded plain JSON; rejects cycles, prototype keys, instances and functions. */
export function isJsonValue(value: unknown): value is JsonValue {
  try {
    if (!hasSafeJsonShape(value, new Set(), 0)) return false;
    const json = JSON.stringify(value);
    return json.length <= MAX_JSON_LENGTH && new TextEncoder().encode(json).length <= MAX_JSON_LENGTH;
  } catch {
    return false;
  }
}

export function validateJsonValue(value: unknown): asserts value is JsonValue {
  if (!isJsonValue(value)) throw new Error('Use plain JSON under 64 KB, without unsafe keys or non-finite numbers.');
}

export function cloneJsonValue<T extends JsonValue>(value: T): T {
  validateJsonValue(value);
  return JSON.parse(JSON.stringify(value)) as T;
}

export function isCapabilityKey(value: unknown): value is string {
  return typeof value === 'string'
    && /^[a-zA-Z][a-zA-Z0-9_.-]{0,127}$/.test(value)
    && !value.split('.').some((part) => FORBIDDEN_KEYS.has(part));
}

export function matchesValueType(value: unknown, type: AppOverrideValueType): value is JsonValue {
  return isJsonValue(value) && (type === 'json' || typeof value === type);
}

/** HTTPS, or HTTP on loopback for development; credentials are never accepted. */
export function parseAppOverrideUrl(value: string): URL {
  let url: URL;
  try { url = new URL(value); } catch { throw new Error('Enter a complete http:// or https:// app URL.'); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new Error('Use an HTTP(S) app URL without embedded credentials.');
  }
  const loopback = url.hostname === 'localhost' || url.hostname.endsWith('.localhost')
    || url.hostname === '[::1]' || /^127\.(?:\d{1,3}\.){2}\d{1,3}$/.test(url.hostname);
  if (url.protocol === 'http:' && !loopback) throw new Error('Use HTTPS, or HTTP on localhost for development.');
  return url;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasEnvelope(value: unknown): value is Record<string, unknown> & Envelope {
  return isRecord(value) && value.channel === APP_OVERRIDE_CHANNEL
    && typeof value.sessionId === 'string' && /^[a-zA-Z0-9_-]{16,100}$/.test(value.sessionId)
    && typeof value.requestId === 'string' && /^[a-zA-Z0-9_-]{16,100}$/.test(value.requestId);
}

export function isAppOverrideRequest(value: unknown): value is AppOverrideRequest {
  if (!hasEnvelope(value)) return false;
  if (value.type === 'hello' || value.type === 'get-state' || value.type === 'disconnect') return true;
  if (value.type === 'reset') return isCapabilityKey(value.key);
  return value.type === 'apply' && isCapabilityKey(value.key) && isJsonValue(value.value);
}

function isCapability(value: unknown): value is AppOverrideCapability {
  return isRecord(value) && isCapabilityKey(value.key)
    && typeof value.label === 'string' && value.label.length > 0 && value.label.length <= 200
    && (value.description === undefined || (typeof value.description === 'string' && value.description.length <= 2_000))
    && (value.kind === 'setting' || value.kind === 'behavior')
    && (value.type === 'boolean' || value.type === 'number' || value.type === 'string' || value.type === 'json')
    && matchesValueType(value.value, value.type) && matchesValueType(value.baseValue, value.type)
    && typeof value.overridden === 'boolean';
}

export function isAppOverrideState(value: unknown): value is AppOverrideState {
  if (!isRecord(value) || typeof value.appId !== 'string' || !isCapabilityKey(value.appId)
    || typeof value.appName !== 'string' || !value.appName.trim() || value.appName.length > 200
    || !Array.isArray(value.capabilities) || value.capabilities.length > 100
    || !value.capabilities.every(isCapability)) return false;
  return new Set(value.capabilities.map((capability) => capability.key)).size === value.capabilities.length;
}

export function isAppOverrideResponse(value: unknown): value is AppOverrideResponse {
  if (!hasEnvelope(value)) return false;
  if (value.type === 'error') return typeof value.error === 'string' && value.error.length <= 2_000
    && (value.uncertain === undefined || typeof value.uncertain === 'boolean');
  return (value.type === 'ready' || value.type === 'result') && isAppOverrideState(value.state);
}
