import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { Download, ExternalLink, Link2, RefreshCw, RotateCcw, SlidersHorizontal, Unplug } from 'lucide-react';
import { getObjectsForProject } from '../lib/db/understanding';
import { downloadFile } from '../lib/exporters';
import { connectAppOverrides, type AppOverrideConnection } from '../lib/appOverrides/bridge';
import { validateJsonValue, type AppOverrideCapability, type JsonValue } from '../lib/appOverrides/protocol';
import {
  exportAppOverridePresets,
  loadAppOverrideWorkspace,
  recordAppOverrideResult,
  saveAppConnection,
  saveAppOverridePreset,
  type AppOverridePreset,
  type AppOverrideWorkspace,
} from '../lib/appOverrides/storage';
import type { UnderstandingObject } from '../types/understanding';

const panel = 'rounded-xl border border-gray-200 dark:border-gray-800 bg-white dark:bg-gray-900 p-5';
const field = 'mt-1 w-full rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-950 px-3 py-2 text-sm text-gray-900 dark:text-gray-100 disabled:opacity-50';
const button = 'inline-flex items-center justify-center gap-2 rounded-lg border border-gray-300 dark:border-gray-700 px-3 py-2 text-sm font-medium text-gray-700 dark:text-gray-200 hover:bg-gray-50 dark:hover:bg-gray-800 disabled:cursor-not-allowed disabled:opacity-50';
const primary = 'inline-flex items-center justify-center gap-2 rounded-lg bg-violet-600 px-3 py-2 text-sm font-medium text-white hover:bg-violet-700 disabled:cursor-not-allowed disabled:opacity-50';

function valueText(value: JsonValue): string {
  return typeof value === 'string' ? value : JSON.stringify(value, null, 2);
}

function parseValue(raw: string, type: AppOverrideCapability['type']): JsonValue {
  if (type === 'string') return raw;
  if (type === 'boolean') {
    if (raw !== 'true' && raw !== 'false') throw new Error('Choose On or Off for this setting.');
    return raw === 'true';
  }
  if (type === 'number') {
    if (!raw.trim() || !Number.isFinite(Number(raw))) throw new Error('Enter a finite number.');
    return Number(raw);
  }
  let value: unknown;
  try { value = JSON.parse(raw); }
  catch { throw new Error('Enter valid JSON for this setting.'); }
  validateJsonValue(value);
  return value;
}

function CapabilityControl({ capability, preset, busy, onApply, onReset, onSave }: {
  capability: AppOverrideCapability;
  preset?: AppOverridePreset;
  busy: boolean;
  onApply: (value: JsonValue, reason: string) => Promise<void>;
  onReset: (reason: string) => Promise<void>;
  onSave: (value: JsonValue, reason: string) => Promise<void>;
}) {
  const [raw, setRaw] = useState(() => {
    const value = preset ? preset.value : capability.value;
    return capability.type === 'json' ? JSON.stringify(value, null, 2) : valueText(value);
  });
  const [reason, setReason] = useState(preset?.reason ?? '');
  const [error, setError] = useState('');
  const run = async (action: 'apply' | 'reset' | 'save') => {
    setError('');
    try {
      if (!reason.trim()) throw new Error('Add a reason so this override has a clear history.');
      if (action === 'reset') await onReset(reason.trim());
      else if (action === 'save') await onSave(parseValue(raw, capability.type), reason.trim());
      else await onApply(parseValue(raw, capability.type), reason.trim());
    } catch (err) { setError(err instanceof Error ? err.message : String(err)); }
  };
  return (
    <section className={panel} aria-label={capability.label}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-semibold text-gray-900 dark:text-white">{capability.label}</h3>
        <span className={`rounded-full px-2 py-1 text-xs ${capability.overridden ? 'bg-amber-50 text-amber-800 dark:bg-amber-900/30 dark:text-amber-200' : 'bg-gray-100 text-gray-600 dark:bg-gray-800 dark:text-gray-300'}`}>
          {capability.overridden ? 'App confirmed override' : 'App default'}
        </span>
      </div>
      <p className="mt-1 break-all text-xs text-gray-400">{capability.kind} · {capability.key}</p>
      {capability.description && <p className="mt-2 text-sm text-gray-600 dark:text-gray-400">{capability.description}</p>}
      <dl className="my-4 grid grid-cols-2 gap-3 text-sm">
        <div><dt className="text-xs text-gray-500">Last confirmed value</dt><dd className="mt-1 max-h-32 overflow-auto whitespace-pre-wrap break-words font-mono text-gray-900 dark:text-white">{valueText(capability.value)}</dd></div>
        <div><dt className="text-xs text-gray-500">Before override</dt><dd className="mt-1 max-h-32 overflow-auto whitespace-pre-wrap break-words font-mono text-gray-600 dark:text-gray-300">{valueText(capability.baseValue)}</dd></div>
      </dl>
      <label className="block text-sm text-gray-700 dark:text-gray-300">
        Replacement for {capability.label}
        {capability.type === 'boolean' ? (
          <select className={field} value={raw} onChange={e => setRaw(e.target.value)} disabled={busy}>
            <option value="true">On (true)</option><option value="false">Off (false)</option>
          </select>
        ) : capability.type === 'json' ? (
          <textarea className={`${field} font-mono`} rows={4} value={raw} onChange={e => setRaw(e.target.value)} disabled={busy} />
        ) : (
          <input className={field} type={capability.type === 'number' ? 'number' : 'text'} step="any" value={raw} onChange={e => setRaw(e.target.value)} disabled={busy} />
        )}
      </label>
      <label className="mt-3 block text-sm text-gray-700 dark:text-gray-300">
        Reason for {capability.label}
        <input className={field} value={reason} onChange={e => setReason(e.target.value)} disabled={busy} placeholder="What should this change accomplish?" maxLength={2000} />
      </label>
      {error && <p role="alert" className="mt-3 text-sm text-red-700 dark:text-red-300">{error}</p>}
      <div className="mt-4 flex flex-wrap gap-2">
        <button className={primary} disabled={busy} onClick={() => void run('apply')}>Apply override</button>
        <button className={button} disabled={busy || !capability.overridden} onClick={() => void run('reset')}><RotateCcw size={14} />Reset in app</button>
        <button className={button} disabled={busy} onClick={() => void run('save')}>Save preset</button>
      </div>
    </section>
  );
}

export function AppOverridesPage() {
  const { id: projectId } = useParams<{ id: string }>();
  const [workspace, setWorkspace] = useState<AppOverrideWorkspace>();
  const [objects, setObjects] = useState<UnderstandingObject[]>([]);
  const [url, setUrl] = useState('');
  const [expectedAppId, setExpectedAppId] = useState('');
  const [connection, setConnection] = useState<AppOverrideConnection>();
  const [capabilities, setCapabilities] = useState<AppOverrideCapability[]>([]);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const connectionRef = useRef<AppOverrideConnection | undefined>(undefined);
  const generation = useRef(0);
  const disconnectCurrent = useCallback(() => {
    generation.current++;
    connectionRef.current?.disconnect();
    connectionRef.current = undefined;
  }, []);

  useEffect(() => {
    const current = ++generation.current;
    setWorkspace(undefined);
    setObjects([]);
    setConnection(undefined);
    setCapabilities([]);
    setUrl('');
    setExpectedAppId('');
    setNotice('');
    setError('');
    setBusy(false);
    if (projectId) void Promise.all([loadAppOverrideWorkspace(projectId), getObjectsForProject(projectId)])
      .then(([loaded, all]) => {
        if (generation.current !== current) return;
        setWorkspace(loaded);
        setObjects(all);
        setUrl(loaded.connection?.url ?? '');
        setExpectedAppId(loaded.connection?.appId ?? '');
      }).catch(err => { if (generation.current === current) setError(err instanceof Error ? err.message : String(err)); });
    return disconnectCurrent;
  }, [projectId, disconnectCurrent]);

  const connect = (targetUrl = url, targetAppId = expectedAppId) => {
    if (!projectId || busy) return;
    const current = ++generation.current;
    connectionRef.current?.disconnect();
    connectionRef.current = undefined;
    setConnection(undefined);
    setCapabilities([]);
    setBusy(true);
    setError('');
    setNotice('Connecting to the app…');
    // Do not await storage before this call: the popup needs the click gesture.
    let pending: Promise<AppOverrideConnection>;
    try { pending = connectAppOverrides(targetUrl, {
      expectedAppId: targetAppId.trim() || undefined,
      onDisconnect: reason => {
        if (generation.current !== current) return;
        connectionRef.current = undefined;
        setConnection(undefined);
        setCapabilities([]);
        setNotice(reason + ' Reconnect to check the app. Disconnecting does not reset its settings.');
      },
    }); } catch (err) {
      setBusy(false);
      setNotice('');
      setError(err instanceof Error ? err.message : String(err));
      return;
    }
    void pending.then(async next => {
      if (generation.current !== current) { next.disconnect(); return; }
      connectionRef.current = next;
      setUrl(targetUrl);
      setExpectedAppId(next.appId);
      setNotice(`Connected to ${next.appName}. Choose a setting and apply it explicitly.`);
      try {
        const saved = await saveAppConnection(projectId, { url: targetUrl, appId: next.appId, appName: next.appName });
        if (generation.current === current) setWorkspace(saved);
      } catch (err) {
        if (generation.current === current) setError(`Connected, but the connection profile could not be saved: ${err instanceof Error ? err.message : String(err)}`);
      }
      if (generation.current === current && connectionRef.current === next && next.connected) {
        setConnection(next);
        setCapabilities([...next.capabilities]);
      }
    }).catch(err => {
      if (generation.current !== current) return;
      setNotice('');
      setError(err instanceof Error ? err.message : String(err));
    }).finally(() => { if (generation.current === current) setBusy(false); });
  };

  const savePreset = async (capability: AppOverrideCapability, value: JsonValue, reason: string) => {
    if (!projectId || !connection) return;
    const current = generation.current;
    setBusy(true);
    try {
      const saved = await saveAppOverridePreset(projectId, {
        appId: connection.appId, key: capability.key, label: capability.label,
        kind: capability.kind, type: capability.type, value, reason,
      });
      if (generation.current === current) {
        setWorkspace(saved);
        setNotice('Preset saved. Saving a preset does not change the app.');
      }
    } finally { if (generation.current === current) setBusy(false); }
  };

  const change = async (capability: AppOverrideCapability, action: 'applied' | 'reset', reason: string, value?: JsonValue) => {
    const live = connectionRef.current;
    if (!live || !projectId) throw new Error('Reconnect to the app before changing a setting.');
    const current = generation.current;
    setBusy(true);
    setError('');
    setNotice('Waiting for the app to confirm…');
    try {
      const observed = live.capabilities.find(c => c.key === capability.key);
      const before = observed ? observed.value : capability.value;
      const next = action === 'applied' ? await live.apply(capability.key, value!) : await live.reset(capability.key);
      if (generation.current !== current) return;
      setCapabilities([...next]);
      const confirmed = next.find(c => c.key === capability.key);
      if (!confirmed) throw new Error('The app did not return the changed setting. Reconnect to check its state.');
      setNotice(`${capability.label}: the app confirmed ${action === 'applied' ? 'the override' : 'the reset'}.`);
      try {
        const saved = await recordAppOverrideResult(projectId, {
          appId: live.appId, appName: live.appName, key: capability.key, label: capability.label,
          action, before, after: confirmed.value, reason,
        });
        if (generation.current === current) setWorkspace(saved);
      } catch (err) {
        if (generation.current === current) setError(`The app confirmed this change, but its history could not be saved: ${err instanceof Error ? err.message : String(err)}`);
      }
    } catch (err) {
      if (generation.current === current) {
        setNotice('');
        setError(err instanceof Error ? err.message : String(err));
      }
    } finally { if (generation.current === current) setBusy(false); }
  };

  const refresh = async () => {
    const live = connectionRef.current;
    if (!live) return;
    const current = generation.current;
    setBusy(true);
    setError('');
    try {
      const next = await live.refresh();
      if (generation.current === current) { setCapabilities([...next]); setNotice('Values refreshed from the app.'); }
    } catch (err) { if (generation.current === current) setError(err instanceof Error ? err.message : String(err)); }
    finally { if (generation.current === current) setBusy(false); }
  };

  if (!projectId) return <p role="alert">Choose a project first.</p>;
  const manual = objects.filter(o => o.manualOverride && o.reviewState !== 'rejected');
  const exportAppId = connection?.appId ?? workspace?.connection?.appId;
  const presets = workspace?.presets.filter(p => p.appId === exportAppId) ?? [];
  const snippet = `import { installAppOverrideBridge } from './chatdex-overrides/runtime';\n\nconst stop = installAppOverrideBridge({\n  appId: 'my-app',\n  appName: 'My app',\n  allowedControllerOrigins: [${JSON.stringify(window.location.origin)}],\n  capabilities: [{\n    key: 'focusMode', label: 'Focus mode',\n    kind: 'behavior', type: 'boolean',\n    getValue: () => settings.focusMode,\n    apply: value => setFocusMode(value as boolean),\n    reset: () => setFocusMode(false),\n  }],\n});\n// Call stop() when the app unmounts.`;

  return (
    <div className="space-y-6">
      <header>
        <h1 className="flex items-center gap-2 text-2xl font-semibold text-gray-900 dark:text-white"><SlidersHorizontal className="text-violet-500" />Overrides</h1>
        <p className="mt-2 max-w-3xl text-gray-600 dark:text-gray-400">Choose what takes precedence in your project’s understanding and in the apps you connect.</p>
      </header>

      <section className={panel}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-lg font-semibold text-gray-900 dark:text-white">Understanding & decisions</h2>
          <Link className={button} to={`/projects/${projectId}/understanding`}>Open Current Understanding</Link>
        </div>
        <p className="mt-2 text-sm text-gray-600 dark:text-gray-400">Set a manual override on a statement’s wording or status. Your choice remains in effect until you clear it, with the original statement and reason kept in history.</p>
        {manual.length > 0 ? (
          <ul className="mt-4 divide-y divide-gray-100 dark:divide-gray-800">
            {manual.map(object => <li key={object.id} className="flex items-center justify-between gap-3 py-3">
              <span className="min-w-0 text-sm text-gray-800 dark:text-gray-200">{object.title}<span className="ml-2 text-xs text-amber-700 dark:text-amber-300">Manual override</span></span>
              <Link className="shrink-0 text-sm font-medium text-violet-600 dark:text-violet-400 hover:underline" to={`/projects/${projectId}/understanding?override=${encodeURIComponent(object.id)}`}>Review / clear</Link>
            </li>)}
          </ul>
        ) : <p className="mt-3 text-sm text-gray-500">No active manual overrides in this project.</p>}
      </section>

      <section className={panel}>
        <h2 className="text-lg font-semibold text-gray-900 dark:text-white">Connected app</h2>
        <p className="mt-2 text-sm text-gray-600 dark:text-gray-400">Connect an app that exposes settings through the Chatdex override bridge. Changes apply to that open app session after it confirms them.</p>
        <div className="mt-4 grid gap-3 md:grid-cols-[2fr_1fr]">
          <label className="text-sm text-gray-700 dark:text-gray-300">App URL<input className={field} type="url" value={url} disabled={busy} placeholder="https://your-app.example" onChange={e => setUrl(e.target.value)} /></label>
          <label className="text-sm text-gray-700 dark:text-gray-300">Expected app ID (optional)<input className={field} value={expectedAppId} disabled={busy} placeholder="my-app" onChange={e => setExpectedAppId(e.target.value)} /></label>
        </div>
        <div className="mt-4 flex flex-wrap gap-2">
          <button className={primary} disabled={busy || !url.trim() || !workspace} onClick={() => connect()}><Link2 size={15} />{busy && !connection ? 'Connecting…' : 'Connect app'}</button>
          <button className={button} disabled={busy || !workspace} onClick={() => connect(new URL('/override-demo', window.location.origin).href, 'chatdex-override-demo')}><ExternalLink size={15} />Try demo app</button>
          {connection && <>
            <button className={button} disabled={busy} onClick={() => void refresh()}><RefreshCw size={15} />Refresh values</button>
            <button className={button} disabled={busy} onClick={() => {
              disconnectCurrent();
              setConnection(undefined); setCapabilities([]);
              setNotice('Disconnected. Applied settings remain in the app until its reset handler restores them.');
            }}><Unplug size={15} />Disconnect</button>
          </>}
        </div>
        {connection && <p className="mt-3 text-sm font-medium text-emerald-700 dark:text-emerald-300">Connected: {connection.appName} · {capabilities.length} available controls</p>}
        {notice && <p role="status" className="mt-3 text-sm text-gray-700 dark:text-gray-200">{notice}</p>}
        {error && <p role="alert" className="mt-3 text-sm text-red-700 dark:text-red-300">{error}</p>}
        <details className="mt-4 text-sm text-gray-600 dark:text-gray-400">
          <summary className="cursor-pointer font-medium">Connect your own app</summary>
          <p className="mt-3">Add the standalone bridge files from <code>src/lib/appOverrides/runtime.ts</code> and <code>protocol.ts</code> to your app. Expose only the controls you want to edit, and allow this Chatdex origin. Reset uses the app’s own reset handler.</p>
          <pre className="mt-3 overflow-x-auto rounded-lg bg-gray-50 p-3 text-xs dark:bg-gray-950">{snippet}</pre>
          <p className="mt-3">Allow popups when connecting. An app’s browser isolation policy can prevent the connection. Saved presets are reusable drafts; they are never applied automatically.</p>
        </details>
      </section>

      {connection && <div className="grid items-start gap-4 lg:grid-cols-2">
        {capabilities.map(capability => <CapabilityControl key={`${connection.appId}:${capability.key}:${capability.type}`} capability={capability} preset={presets.find(p => p.key === capability.key && p.type === capability.type && p.kind === capability.kind)} busy={busy}
          onApply={(value, reason) => change(capability, 'applied', reason, value)}
          onReset={reason => change(capability, 'reset', reason)}
          onSave={(value, reason) => savePreset(capability, value, reason)} />)}
        {capabilities.length === 0 && <p className="text-sm text-gray-500">This app has not exposed any editable settings.</p>}
      </div>}

      <section className={panel}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-lg font-semibold text-gray-900 dark:text-white">Saved presets</h2>
          <button className={button} disabled={!workspace || !exportAppId || presets.length === 0} onClick={() => {
            if (workspace && exportAppId) downloadFile(exportAppOverridePresets(workspace, exportAppId), 'chatdex-app-overrides.json', 'application/json');
          }}><Download size={15} />Export JSON</button>
        </div>
        <p className="mt-2 text-sm text-gray-500">Reconnect to the same app to reuse a preset. Only the live connection can confirm what is currently applied.</p>
        {presets.length === 0 ? <p className="mt-3 text-sm text-gray-500">No presets saved for this app.</p> : <ul className="mt-3 space-y-3">{presets.map(preset => <li key={preset.key} className="text-sm">
          <p className="font-medium text-gray-800 dark:text-gray-200">{preset.label} <span className="font-normal text-gray-500">· Saved preset</span></p>
          <pre className="mt-1 max-h-32 overflow-auto whitespace-pre-wrap break-words text-xs text-gray-600 dark:text-gray-300">{valueText(preset.value)}</pre>
          <p className="mt-1 text-gray-500">{preset.reason}</p>
        </li>)}</ul>}
      </section>

      <section className={panel}>
        <h2 className="text-lg font-semibold text-gray-900 dark:text-white">Confirmed app changes</h2>
        <p className="mt-2 text-sm text-gray-500">History records app acknowledgements at the time of each change.</p>
        {!workspace?.history.length ? <p className="mt-3 text-sm text-gray-500">No confirmed app changes yet.</p> : <ol className="mt-4 space-y-4">{workspace.history.slice().reverse().slice(0, 20).map(entry => <li key={entry.id} className="border-l-2 border-violet-200 pl-3 dark:border-violet-900">
          <p className="text-sm text-gray-800 dark:text-gray-200"><span className="font-medium">{entry.label}</span> · {entry.action === 'applied' ? 'Override applied' : 'Reset confirmed'} · {entry.appName}</p>
          <p className="mt-1 text-sm text-gray-600 dark:text-gray-400">{entry.reason}</p>
          <p className="mt-1 break-words text-xs text-gray-500">Last observed: {valueText(entry.before)} → Confirmed: {valueText(entry.after)}</p>
          <time className="mt-1 block text-xs text-gray-400" dateTime={entry.at}>{new Date(entry.at).toLocaleString()}</time>
        </li>)}</ol>}
      </section>
    </div>
  );
}
