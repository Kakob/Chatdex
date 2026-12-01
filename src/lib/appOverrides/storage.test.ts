import { beforeEach, describe, expect, it } from 'vitest';
import { clearAllData } from '../db/index';
import { db } from '../db/schema';
import { createHumanProject } from '../db/understanding';
import { envelopeMetadata, rehydrateMetadata } from '../sync/serializer';
import {
  APP_OVERRIDE_HISTORY_LIMIT,
  exportAppOverridePresets,
  loadAppOverrideWorkspace,
  recordAppOverrideResult,
  saveAppConnection,
  saveAppOverridePreset,
  type AppConnectionProfile,
  type AppOverrideAuditEntry,
  type AppOverridePreset,
  type AppOverrideWorkspace,
} from './storage';
import type { JsonValue } from './protocol';

beforeEach(async () => { await clearAllData(); });

const profile: AppConnectionProfile = { url: 'https://example.test/app', appId: 'example', appName: 'Example app' };
const preset: Omit<AppOverridePreset, 'updatedAt'> = {
  appId: 'example', key: 'autoplay', label: 'Autoplay', kind: 'behavior',
  type: 'boolean', value: false, reason: 'Start each session myself',
};
const applied: Omit<AppOverrideAuditEntry, 'id' | 'at'> = {
  appId: 'example', appName: 'Example app', key: 'autoplay', label: 'Autoplay',
  action: 'applied', before: true, after: false, reason: 'Start each session myself',
};

async function project() { return createHumanProject({ name: 'Synthetic override project' }); }

describe('project app override persistence', () => {
  it('isolates projects and separates a saved preset from acknowledged runtime history', async () => {
    const a = await project();
    const b = await project();
    expect(await loadAppOverrideWorkspace(a.id)).toEqual({ version: 1, presets: [], history: [] });
    await saveAppConnection(a.id, profile);
    const saved = await saveAppOverridePreset(a.id, preset);
    expect(saved.connection).toEqual(profile);
    expect(saved.presets).toHaveLength(1);
    expect(saved.history).toEqual([]);
    expect(saved.presets[0]).not.toHaveProperty('applied');
    expect(saved.presets[0]).not.toHaveProperty('active');

    const confirmed = await recordAppOverrideResult(a.id, applied);
    expect(confirmed.history).toEqual([expect.objectContaining(applied)]);
    expect(confirmed.history[0].id).toBeTruthy();
    expect(Date.parse(confirmed.history[0].at)).not.toBeNaN();
    expect(await loadAppOverrideWorkspace(b.id)).toEqual({ version: 1, presets: [], history: [] });

    // Re-reading historical data never turns it into a live connection state.
    const reloaded = await loadAppOverrideWorkspace(a.id);
    expect(reloaded).toEqual(confirmed);
    expect(reloaded).not.toHaveProperty('connected');
    expect(reloaded).not.toHaveProperty('capabilities');
  });

  it('keeps independent app/key presets, replaces only the selected preset, and retains them after reset', async () => {
    const p = await project();
    await saveAppOverridePreset(p.id, preset);
    await saveAppOverridePreset(p.id, { ...preset, appId: 'another' });
    await saveAppOverridePreset(p.id, { ...preset, key: 'animations' });
    const changed = await saveAppOverridePreset(p.id, { ...preset, value: true, reason: 'Enable autoplay for this session' });
    expect(changed.presets).toHaveLength(3);
    expect(changed.presets.find((item) => item.appId === 'example' && item.key === 'autoplay')).toMatchObject({ value: true });
    expect(changed.presets.find((item) => item.appId === 'another')).toMatchObject({ value: false });
    const reset = await recordAppOverrideResult(p.id, { ...applied, action: 'reset', before: false, after: true, reason: 'Return to app defaults' });
    expect(reset.presets).toEqual(changed.presets);
    expect(reset.history[0]).toMatchObject({ action: 'reset', before: false, after: true });
  });

  it('serializes concurrent saves without dropping presets, the connection, or acknowledged actions', async () => {
    const p = await project();
    await Promise.all([
      saveAppConnection(p.id, profile),
      ...Array.from({ length: 12 }, (_, i) => saveAppOverridePreset(p.id, { ...preset, key: `feature${i}` })),
      ...Array.from({ length: 12 }, (_, i) => recordAppOverrideResult(p.id, { ...applied, key: `feature${i}` })),
    ]);
    const result = await loadAppOverrideWorkspace(p.id);
    expect(result.connection).toEqual(profile);
    expect(result.presets).toHaveLength(12);
    expect(new Set(result.presets.map((item) => item.key)).size).toBe(12);
    expect(result.history).toHaveLength(12);
    expect(new Set(result.history.map((item) => item.key)).size).toBe(12);
  });

  it('copies JSON at the boundary and round-trips through the existing metadata payload', async () => {
    const p = await project();
    const value = { layout: ['compact'], nested: { enabled: true } };
    const pending = saveAppOverridePreset(p.id, { ...preset, key: 'layout', type: 'json', value });
    value.layout.push('mutated');
    value.nested.enabled = false;
    const saved = await pending;
    expect(saved.presets[0].value).toEqual({ layout: ['compact'], nested: { enabled: true } });
    (saved.presets[0].value as { layout: string[] }).layout.push('local mutation');
    expect((await loadAppOverrideWorkspace(p.id)).presets[0].value).toEqual({ layout: ['compact'], nested: { enabled: true } });

    const row = (await db.metadata.get(`appOverrides.${p.id}`))!;
    const envelope = envelopeMetadata(row);
    expect(envelope.kind).toBe('metadata');
    expect(envelope.parentId).toBeNull();
    expect(rehydrateMetadata(JSON.parse(JSON.stringify(envelope.payload)))).toEqual(row);
  });

  it('retains only the latest 200 acknowledged actions without rewriting retained entries', async () => {
    const p = await project();
    const history: AppOverrideAuditEntry[] = Array.from({ length: APP_OVERRIDE_HISTORY_LIMIT }, (_, i) => ({
      ...applied, id: `audit-${i}`, at: '2026-12-01T12:00:00.000Z',
    }));
    await db.metadata.put({ key: `appOverrides.${p.id}`, value: { version: 1, presets: [], history } });
    const next = await recordAppOverrideResult(p.id, { ...applied, action: 'reset', reason: 'Restore defaults' });
    expect(next.history).toHaveLength(APP_OVERRIDE_HISTORY_LIMIT);
    expect(next.history.slice(0, -1)).toEqual(history.slice(1));
    expect(next.history.at(-1)).toMatchObject({ action: 'reset', reason: 'Restore defaults' });
  });

  it('refuses removed or rejected projects and leaves saved data untouched', async () => {
    const p = await project();
    await saveAppOverridePreset(p.id, preset);
    const before = await db.metadata.get(`appOverrides.${p.id}`);
    await db.understandingProjects.update(p.id, { reviewState: 'rejected' });
    await expect(loadAppOverrideWorkspace(p.id)).rejects.toThrow(/Rejected projects/);
    await expect(saveAppConnection(p.id, profile)).rejects.toThrow(/Rejected projects/);
    await expect(saveAppOverridePreset(p.id, preset)).rejects.toThrow(/Rejected projects/);
    await expect(recordAppOverrideResult(p.id, applied)).rejects.toThrow(/Rejected projects/);
    expect(await db.metadata.get(`appOverrides.${p.id}`)).toEqual(before);
    await db.understandingProjects.delete(p.id);
    await expect(saveAppOverridePreset(p.id, preset)).rejects.toThrow(/Project not found/);
    await expect(loadAppOverrideWorkspace('')).rejects.toThrow(/Choose a project/);
  });
});

describe('app override validation', () => {
  it.each([
    'javascript:alert(1)', 'file:///tmp/app', 'https://user:secret@example.test/',
    'http://example.test/', 'http://localhost.example.test/', 'not a URL',
  ])('rejects unsafe connection URL %s', async (url) => {
    const p = await project();
    await expect(saveAppConnection(p.id, { ...profile, url })).rejects.toThrow();
    expect((await loadAppOverrideWorkspace(p.id)).connection).toBeUndefined();
  });

  it.each(['https://example.test/', 'http://localhost:4000/', 'http://127.0.0.1:4001/', 'http://[::1]:4000/'])('allows app/development URL %s', async (url) => {
    const p = await project();
    expect((await saveAppConnection(p.id, { ...profile, url })).connection?.url).toBe(url);
  });

  it('requires reasons, safe identifiers, correct value types, and valid actions', async () => {
    const p = await project();
    await expect(saveAppOverridePreset(p.id, { ...preset, reason: '  ' })).rejects.toThrow(/reason/);
    await expect(recordAppOverrideResult(p.id, { ...applied, reason: '' })).rejects.toThrow(/reason/);
    await expect(saveAppOverridePreset(p.id, { ...preset, key: '__proto__' })).rejects.toThrow(/identifier/);
    await expect(saveAppConnection(p.id, { ...profile, appId: 'constructor' })).rejects.toThrow(/identifier/);
    await expect(saveAppOverridePreset(p.id, { ...preset, value: 'false' })).rejects.toThrow(/boolean/);
    await expect(recordAppOverrideResult(p.id, { ...applied, action: 'pending' as 'applied' })).rejects.toThrow(/acknowledged/);
    expect(await loadAppOverrideWorkspace(p.id)).toEqual({ version: 1, presets: [], history: [] });
  });

  it('rejects malicious keys, undefined, non-finite numbers, instances and cyclic JSON', async () => {
    const p = await project();
    const cycle: Record<string, unknown> = {};
    cycle.self = cycle;
    const values: unknown[] = [
      JSON.parse('{"nested":{"__proto__":{"polluted":true}}}'),
      { nested: { constructor: {} } }, { prototype: true },
      undefined, NaN, Infinity, { omitted: undefined }, new Date(), cycle,
    ];
    for (const value of values) {
      await expect(saveAppOverridePreset(p.id, { ...preset, type: 'json', value: value as JsonValue })).rejects.toThrow(/valid json/);
      await expect(recordAppOverrideResult(p.id, { ...applied, after: value as JsonValue })).rejects.toThrow(/valid JSON/);
    }
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect((await loadAppOverrideWorkspace(p.id)).presets).toEqual([]);
  });

  it('does not silently replace malformed or future saved workspaces', async () => {
    const p = await project();
    for (const value of [
      { version: 2, presets: [], history: [] },
      { version: 1, presets: 'corrupt', history: [] },
      { version: 1, presets: [{ ...preset, updatedAt: 'invalid date' }], history: [] },
    ]) {
      await db.metadata.put({ key: `appOverrides.${p.id}`, value });
      await expect(loadAppOverrideWorkspace(p.id)).rejects.toThrow();
      await expect(saveAppOverridePreset(p.id, preset)).rejects.toThrow();
      expect((await db.metadata.get(`appOverrides.${p.id}`))!.value).toEqual(value);
    }
  });
});

it('exports only the selected app presets and reasons, without historical or live-status claims', async () => {
  const p = await project();
  await saveAppConnection(p.id, profile);
  await saveAppOverridePreset(p.id, preset);
  await saveAppOverridePreset(p.id, { ...preset, appId: 'private-other', value: true });
  await recordAppOverrideResult(p.id, { ...applied, reason: 'Private audit context' });
  const saved = await loadAppOverrideWorkspace(p.id);
  const exported = exportAppOverridePresets(saved, 'example');
  expect(JSON.parse(exported)).toEqual({
    format: 'chatdex-app-override-presets', version: 1,
    appId: 'example', appName: 'Example app',
    presets: [{ key: 'autoplay', label: 'Autoplay', kind: 'behavior', type: 'boolean', value: false, reason: preset.reason }],
  });
  for (const excluded of ['https://', 'Private audit context', 'private-other', 'history', 'before', 'after', 'applied', 'connected', 'updatedAt']) {
    expect(exported).not.toContain(excluded);
  }
  expect(JSON.parse(exportAppOverridePresets({ ...saved, connection: undefined } as AppOverrideWorkspace, 'example')).appName).toBe('Example app');
});
