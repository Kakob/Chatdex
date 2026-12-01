// Saved app configuration and acknowledged history use the existing encrypted
// metadata sync path. This module never connects to an app or applies a preset.
import { db } from '../db/schema';
import { generateId } from '../utils/ids';
import {
  cloneJsonValue,
  isCapabilityKey,
  matchesValueType,
  parseAppOverrideUrl,
  type AppOverrideValueType,
  type JsonValue,
} from './protocol';

export interface AppConnectionProfile {
  url: string;
  appId: string;
  appName: string;
}

export interface AppOverridePreset {
  appId: string;
  key: string;
  label: string;
  kind: 'setting' | 'behavior';
  type: AppOverrideValueType;
  value: JsonValue;
  reason: string;
  updatedAt: string;
}

export interface AppOverrideAuditEntry {
  id: string;
  appId: string;
  appName: string;
  key: string;
  label: string;
  action: 'applied' | 'reset';
  before: JsonValue;
  after: JsonValue;
  reason: string;
  at: string;
}

export interface AppOverrideWorkspace {
  version: 1;
  connection?: AppConnectionProfile;
  presets: AppOverridePreset[];
  /** Append-only acknowledged actions, retaining the latest 200 per project. */
  history: AppOverrideAuditEntry[];
}

export const APP_OVERRIDE_HISTORY_LIMIT = 200;

const emptyWorkspace = (): AppOverrideWorkspace => ({ version: 1, presets: [], history: [] });
const metadataKey = (projectId: string) => `appOverrides.${projectId}`;

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Invalid saved app override data.');
  }
  return value as Record<string, unknown>;
}

function text(value: unknown, label: string, maxLength: number): string {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > maxLength) {
    throw new Error(`${label} must contain 1–${maxLength} characters.`);
  }
  return value.trim();
}

function identifier(value: unknown, label: string): string {
  if (!isCapabilityKey(value)) throw new Error(`${label} must be a valid app capability identifier.`);
  return value;
}

function timestamp(value: unknown): string {
  if (typeof value !== 'string' || !Number.isFinite(Date.parse(value))) {
    throw new Error('Invalid saved app override timestamp.');
  }
  return value;
}

function connectionProfile(input: unknown): AppConnectionProfile {
  const value = record(input);
  const url = parseAppOverrideUrl(text(value.url, 'App URL', 4_096));
  const loopback = url.hostname === 'localhost'
    || url.hostname.endsWith('.localhost')
    || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(url.hostname)
    || url.hostname === '[::1]';
  if (url.protocol !== 'https:' && !loopback) {
    throw new Error('Use HTTPS for connected apps, or HTTP on localhost for development.');
  }
  return {
    url: url.href,
    appId: identifier(value.appId, 'App ID'),
    appName: text(value.appName, 'App name', 200),
  };
}

function preset(input: unknown): AppOverridePreset {
  const value = record(input);
  if (value.kind !== 'setting' && value.kind !== 'behavior') {
    throw new Error('An app override must target a setting or behavior.');
  }
  if (value.type !== 'boolean' && value.type !== 'number' && value.type !== 'string' && value.type !== 'json') {
    throw new Error('Unsupported app override value type.');
  }
  if (!matchesValueType(value.value, value.type)) {
    throw new Error(`Override value must be valid ${value.type} data.`);
  }
  return {
    appId: identifier(value.appId, 'App ID'),
    key: identifier(value.key, 'Capability key'),
    label: text(value.label, 'Capability label', 200),
    kind: value.kind,
    type: value.type,
    value: cloneJsonValue(value.value),
    reason: text(value.reason, 'Override reason', 2_000),
    updatedAt: timestamp(value.updatedAt),
  };
}

function auditEntry(input: unknown): AppOverrideAuditEntry {
  const value = record(input);
  if (value.action !== 'applied' && value.action !== 'reset') {
    throw new Error('Only acknowledged apply or reset actions belong in history.');
  }
  if (!matchesValueType(value.before, 'json') || !matchesValueType(value.after, 'json')) {
    throw new Error('App history values must be valid JSON.');
  }
  return {
    id: text(value.id, 'History ID', 200),
    appId: identifier(value.appId, 'App ID'),
    appName: text(value.appName, 'App name', 200),
    key: identifier(value.key, 'Capability key'),
    label: text(value.label, 'Capability label', 200),
    action: value.action,
    before: cloneJsonValue(value.before),
    after: cloneJsonValue(value.after),
    reason: text(value.reason, 'Override reason', 2_000),
    at: timestamp(value.at),
  };
}

/** Read the versioned data defensively; corrupt/unknown versions are never reset silently. */
function workspace(input: unknown): AppOverrideWorkspace {
  const value = record(input);
  if (value.version !== 1 || !Array.isArray(value.presets) || !Array.isArray(value.history)) {
    throw new Error('Unsupported or invalid saved app override workspace.');
  }
  const presets = value.presets.map(preset);
  const keys = presets.map((item) => `${item.appId}:${item.key}`);
  if (new Set(keys).size !== keys.length) throw new Error('Duplicate saved app override presets.');
  return {
    version: 1,
    ...(value.connection === undefined ? {} : { connection: connectionProfile(value.connection) }),
    presets,
    history: value.history.map(auditEntry).slice(-APP_OVERRIDE_HISTORY_LIMIT),
  };
}

async function requireProject(projectId: string): Promise<void> {
  if (typeof projectId !== 'string' || !projectId.trim()) throw new Error('Choose a project first.');
  const project = await db.understandingProjects.get(projectId);
  if (!project) throw new Error('Project not found.');
  if (project.reviewState === 'rejected') throw new Error('Rejected projects cannot manage app overrides.');
}

async function readWorkspace(projectId: string): Promise<AppOverrideWorkspace> {
  const row = await db.metadata.get(metadataKey(projectId));
  return row ? workspace(row.value) : emptyWorkspace();
}

export async function loadAppOverrideWorkspace(projectId: string): Promise<AppOverrideWorkspace> {
  return db.transaction('r', [db.metadata, db.understandingProjects], async () => {
    await requireProject(projectId);
    return readWorkspace(projectId);
  });
}

async function changeWorkspace(
  projectId: string,
  change: (current: AppOverrideWorkspace) => AppOverrideWorkspace,
): Promise<AppOverrideWorkspace> {
  // Read-modify-write belongs in one transaction so simultaneous saves in this
  // browser cannot clobber each other. Existing cross-device metadata sync is LWW.
  return db.transaction('rw', [db.metadata, db.understandingProjects], async () => {
    await requireProject(projectId);
    const next = change(await readWorkspace(projectId));
    await db.metadata.put({ key: metadataKey(projectId), value: next });
    return next;
  });
}

export async function saveAppConnection(
  projectId: string,
  profile: AppConnectionProfile,
): Promise<AppOverrideWorkspace> {
  const next = connectionProfile(profile);
  return changeWorkspace(projectId, (current) => ({ ...current, connection: next }));
}

export async function saveAppOverridePreset(
  projectId: string,
  input: Omit<AppOverridePreset, 'updatedAt'>,
): Promise<AppOverrideWorkspace> {
  const next = preset({ ...input, updatedAt: new Date().toISOString() });
  return changeWorkspace(projectId, (current) => {
    const index = current.presets.findIndex((item) => item.appId === next.appId && item.key === next.key);
    const presets = [...current.presets];
    if (index < 0) presets.push(next);
    else presets[index] = next;
    return { ...current, presets };
  });
}

/** Call only after a matching runtime acknowledgement; a timeout is not an acknowledgement. */
export async function recordAppOverrideResult(
  projectId: string,
  input: Omit<AppOverrideAuditEntry, 'id' | 'at'>,
): Promise<AppOverrideWorkspace> {
  const next = auditEntry({ ...input, id: generateId(), at: new Date().toISOString() });
  return changeWorkspace(projectId, (current) => ({
    ...current,
    history: [...current.history, next].slice(-APP_OVERRIDE_HISTORY_LIMIT),
  }));
}

/** Portable intent only: no runtime status, connection URL, audit history, or source material. */
export function exportAppOverridePresets(current: AppOverrideWorkspace, appId: string): string {
  const id = identifier(appId, 'App ID');
  const saved = workspace(current);
  const appName = saved.connection?.appId === id
    ? saved.connection.appName
    : [...saved.history].reverse().find((entry) => entry.appId === id)?.appName ?? id;
  return `${JSON.stringify({
    format: 'chatdex-app-override-presets',
    version: 1,
    appId: id,
    appName,
    presets: saved.presets
      .filter((item) => item.appId === id)
      .map(({ key, label, kind, type, value, reason }) => ({ key, label, kind, type, value, reason })),
  }, null, 2)}\n`;
}
