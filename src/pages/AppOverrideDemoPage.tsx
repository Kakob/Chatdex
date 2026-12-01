import { useEffect, useRef, useState } from 'react';
import { installAppOverrideBridge } from '../lib/appOverrides/runtime';

const defaults = { headline: 'A little room to think', focusMode: false, theme: 'light' };

/** A self-contained cooperating app; it never reads or writes project data. */
export function AppOverrideDemoPage() {
  const [settings, setSettings] = useState(defaults);
  const live = useRef(defaults);
  useEffect(() => {
    const update = (key: keyof typeof defaults, value: string | boolean) => {
      live.current = { ...live.current, [key]: value };
      setSettings(live.current);
    };
    return installAppOverrideBridge({
      appId: 'chatdex-override-demo',
      appName: 'Focus room demo',
      allowedControllerOrigins: [window.location.origin],
      capabilities: [
        { key: 'headline', label: 'Headline', kind: 'setting', type: 'string', description: 'The heading shown at the top of this room.', getValue: () => live.current.headline, apply: value => update('headline', value as string), reset: () => update('headline', defaults.headline) },
        { key: 'focusMode', label: 'Focus mode', kind: 'behavior', type: 'boolean', description: 'Hide the suggestion cards so only the focus space remains.', getValue: () => live.current.focusMode, apply: value => update('focusMode', value as boolean), reset: () => update('focusMode', defaults.focusMode) },
        { key: 'theme', label: 'Theme', kind: 'setting', type: 'string', description: 'Choose light or night.', getValue: () => live.current.theme, apply: value => update('theme', value as string), reset: () => update('theme', defaults.theme), validate: value => value === 'light' || value === 'night' },
      ],
    });
  }, []);
  const night = settings.theme === 'night';
  return (
    <main className={`min-h-screen px-6 py-12 transition-colors ${night ? 'bg-slate-950 text-slate-100' : 'bg-stone-50 text-slate-900'}`}>
      <div className="mx-auto max-w-3xl">
        <p className={`text-sm font-medium uppercase tracking-widest ${night ? 'text-violet-300' : 'text-violet-700'}`}>Chatdex · connected app demo</p>
        <h1 className="mt-6 text-4xl font-semibold tracking-tight sm:text-5xl">{settings.headline}</h1>
        <p className={`mt-5 max-w-xl text-lg leading-relaxed ${night ? 'text-slate-300' : 'text-slate-600'}`}>Change this room’s headline, theme, or focus mode from Overrides in Chatdex. Each change appears here as soon as this app confirms it.</p>
        <div className={`my-10 rounded-3xl border p-8 ${night ? 'border-slate-700 bg-slate-900' : 'border-stone-200 bg-white'}`}>
          <p className="text-sm uppercase tracking-widest opacity-60">{settings.focusMode ? 'Focus mode is on' : 'Your space'}</p>
          <p className="mt-5 text-2xl font-medium">One thought. One small step.</p>
          <p className="mt-3 opacity-70">This demo changes only its own in-memory settings.</p>
        </div>
        {!settings.focusMode && <section aria-label="Suggestion cards" className="grid gap-4 sm:grid-cols-2">
          <div className={`rounded-2xl p-5 ${night ? 'bg-slate-900' : 'bg-violet-50'}`}><h2 className="font-semibold">Make room</h2><p className="mt-2 text-sm opacity-70">Try turning on Focus mode to hide these suggestions.</p></div>
          <div className={`rounded-2xl p-5 ${night ? 'bg-slate-900' : 'bg-emerald-50'}`}><h2 className="font-semibold">Make it yours</h2><p className="mt-2 text-sm opacity-70">Try a new headline or change the theme to night.</p></div>
        </section>}
        <p className="mt-8 text-sm opacity-60">Use Reset in app from Chatdex to restore a setting. Reloading this demo restores all defaults.</p>
      </div>
    </main>
  );
}
