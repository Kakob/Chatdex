import { describe, expect, it } from 'vitest';
import { cloneJsonValue, isCapabilityKey, isJsonValue, matchesValueType, parseAppOverrideUrl } from './protocol';

describe('override values and URLs', () => {
  it('accepts bounded plain JSON, preserving false, zero, null and nested data', () => {
    const value = { enabled: false, count: 0, empty: null, layout: ['left', { width: 12 }] };
    expect(isJsonValue(value)).toBe(true);
    expect(cloneJsonValue(value)).toEqual(value);
    expect(cloneJsonValue(value)).not.toBe(value);
    expect(matchesValueType(false, 'boolean')).toBe(true);
    expect(matchesValueType(0, 'number')).toBe(true);
    expect(matchesValueType('false', 'boolean')).toBe(false);
  });

  it.each([
    undefined, Number.NaN, Number.POSITIVE_INFINITY, () => 1, new Date(),
    JSON.parse('{"nested":{"__proto__":{"polluted":true}}}'),
    { nested: { constructor: 'bad' } }, { nested: { prototype: 'bad' } },
    'x'.repeat(65_537),
  ])('rejects non-JSON or unsafe payload %#', (value) => {
    expect(isJsonValue(value)).toBe(false);
  });

  it('rejects cycles and excessive depth', () => {
    const cycle: Record<string, unknown> = {};
    cycle.self = cycle;
    expect(isJsonValue(cycle)).toBe(false);
    let nested: unknown = 1;
    for (let i = 0; i < 23; i++) nested = { nested };
    expect(isJsonValue(nested)).toBe(false);
  });

  it('bounds UTF-8 bytes and rejects arrays carrying named properties', () => {
    expect(isJsonValue('🙂'.repeat(20_000))).toBe(false);
    const array = Object.assign([1], { constructor: 'unsafe' });
    expect(isJsonValue(array)).toBe(false);
  });

  it('only accepts safe capability names', () => {
    expect(isCapabilityKey('player.autoplay')).toBe(true);
    expect(isCapabilityKey('__proto__')).toBe(false);
    expect(isCapabilityKey('app.constructor.enabled')).toBe(false);
    expect(isCapabilityKey('theme;alert(1)')).toBe(false);
  });

  it('uses exact secure URLs with loopback development exceptions', () => {
    expect(parseAppOverrideUrl('https://app.example/preview').origin).toBe('https://app.example');
    expect(parseAppOverrideUrl('http://localhost:4000/override-demo').origin).toBe('http://localhost:4000');
    expect(parseAppOverrideUrl('http://127.0.0.1:4000').origin).toBe('http://127.0.0.1:4000');
    expect(parseAppOverrideUrl('http://[::1]:4000').origin).toBe('http://[::1]:4000');
    expect(() => parseAppOverrideUrl('javascript:alert(1)')).toThrow();
    expect(() => parseAppOverrideUrl('https://name:secret@app.example')).toThrow();
    expect(() => parseAppOverrideUrl('http://app.example')).toThrow(/HTTPS/);
  });
});
