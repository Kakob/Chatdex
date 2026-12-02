import { useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { addCandidate, checkReleases, decisions, qualify, watchDb, type Candidate, type Evidence } from './watch';

const fieldClass = 'w-full rounded-lg border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-900 p-2 text-sm';
const buttonClass = 'rounded-lg bg-violet-600 px-3 py-2 text-sm font-medium text-white disabled:opacity-50';
const emptyEvidence = (): Evidence => ({ decision: decisions[0], previous: '', demonstrated: '', evidenceUrl: '', limitations: '', implication: '' });
export function EngineeringWatchPage() {
  const { id = '' } = useParams();
  return <ProjectWatch key={id} projectId={id} />;
}
function ProjectWatch({ projectId }: { projectId: string }) {
  const [items, setItems] = useState<Candidate[]>([]);
  const [repos, setRepos] = useState('dsherret/ts-morph\nmicrosoft/TypeScript\ntsantalis/RefactoringMiner');
  const [lastChecked, setLastChecked] = useState<string>();
  const [tab, setTab] = useState<Candidate['status']>('alert');
  const [busy, setBusy] = useState(false);
  const [ready, setReady] = useState(false);
  const [message, setMessage] = useState('');
  const [selected, setSelected] = useState<string>();
  const [evidence, setEvidence] = useState<Evidence>(emptyEvidence);
  async function reload() { setItems(await watchDb.candidates.where('projectId').equals(projectId).sortBy('date')); }
  useEffect(() => {
    let active = true;
    void Promise.all([watchDb.settings.get(projectId), watchDb.candidates.where('projectId').equals(projectId).sortBy('date')]).then(([settings, rows]) => {
      if (!active) return;
      if (settings) { setRepos(settings.repos); setLastChecked(settings.lastChecked); }
      setItems(rows); setReady(true);
    }).catch(() => { if (active) setMessage('Could not open local watch storage. Reload to retry.'); });
    return () => { active = false; };
  }, [projectId]);
  async function run(action: () => Promise<void>) {
    setBusy(true); setMessage('');
    try { await action(); await reload(); } catch (error) { setMessage(error instanceof Error ? error.message : 'Action failed. Please retry.'); }
    finally { setBusy(false); }
  }
  return <div className="space-y-6 text-gray-900 dark:text-gray-100">
    <div><h1 className="text-2xl font-bold">Engineering Model Watch</h1><p className="mt-2 text-gray-500">Demonstrated advances that could change an implementation decision.</p>
      <p className="mt-1 text-sm text-gray-500">This device only · On-demand checks · No background monitoring or push notifications</p></div>
    <details className="rounded-xl border border-gray-200 dark:border-gray-800 p-4"><summary className="cursor-pointer font-medium">Watch scope & release sources</summary>
      <ul className="my-3 list-disc pl-5 text-sm">{decisions.map(d => <li key={d}>{d}</li>)}</ul>
      <label className="block text-sm">GitHub repositories (one per line, maximum 10)<textarea className={fieldClass} value={repos} onChange={e => setRepos(e.target.value)} rows={4} /></label>
      <p className="my-2 text-sm text-gray-500">Checks the latest 30 published releases per repository, including prereleases. GitHub receives these repository names; no project content is sent. Papers and repository commits can be added below.</p>
    </details>
    <div className="flex flex-wrap items-center gap-3"><button className={buttonClass} disabled={busy || !ready} onClick={() => void run(async () => {
      const errors = await checkReleases(projectId, repos); setLastChecked((await watchDb.settings.get(projectId))?.lastChecked);
      setMessage(errors.length ? `Incomplete check. ${errors.join('; ')}` : 'Check complete. New releases are in the review inbox; no alerts are created automatically.');
    })}>{busy ? 'Working…' : 'Check releases now'}</button><span className="text-sm text-gray-500">Last complete check: {lastChecked ? new Date(lastChecked).toLocaleString() : 'Never'}</span></div>
    <p role="status" className="text-sm">{message}</p>
    <details className="rounded-xl border border-gray-200 dark:border-gray-800 p-4"><summary className="cursor-pointer font-medium">Add a paper, release, or new evidence</summary>
      <form className="mt-4 grid gap-3" onSubmit={event => { event.preventDefault(); const form = event.currentTarget; const data = new FormData(form); void run(async () => {
        await addCandidate({ projectId, title: String(data.get('title')), url: String(data.get('url')), date: String(data.get('date')), summary: String(data.get('summary')) }); form.reset(); setTab('inbox'); setMessage('Source saved. Existing sources retain their review status.');
      }); }}>
        <label>Title<input name="title" required className={fieldClass} /></label>
        <label>Dated primary source URL<input name="url" type="url" required className={fieldClass} /></label>
        <label>Publication date<input name="date" type="date" required className={fieldClass} /></label>
        <label>Notes<textarea name="summary" className={fieldClass} /></label>
        <button className={buttonClass} disabled={busy || !ready}>Add to review inbox</button>
      </form></details>
    <div className="flex gap-2" role="group" aria-label="Filter findings">{(['alert', 'inbox', 'dismissed'] as const).map(status => <button key={status} aria-pressed={tab === status} onClick={() => setTab(status)} className={`rounded-lg border px-4 py-2 text-sm ${tab === status ? 'border-violet-500 text-violet-600' : 'border-gray-300'}`}>{status === 'alert' ? 'Qualified alerts' : status === 'inbox' ? 'Review inbox' : 'Dismissed'} ({items.filter(i => i.status === status).length})</button>)}</div>
    {!items.some(i => i.status === tab) && <p className="rounded-xl bg-gray-50 dark:bg-gray-900 p-8 text-center text-gray-500">{tab === 'alert' ? 'No qualifying advances recorded. Only findings with reviewed evidence appear here.' : 'No sources here yet.'}</p>}
    {[...items].reverse().filter(i => i.status === tab).map(item => <article key={item.id} className="space-y-3 rounded-xl border border-gray-200 dark:border-gray-800 p-5">
      <a className="font-semibold text-violet-600 hover:underline" href={item.url} target="_blank" rel="noreferrer">{item.title} ↗</a><p className="text-sm text-gray-500">Published {item.date}</p>
      {item.summary && <details><summary className="cursor-pointer text-sm">Source notes (unverified)</summary><p className="mt-2 whitespace-pre-wrap text-sm">{item.summary}</p></details>}
      {item.evidence && <dl className="space-y-2 text-sm">{Object.entries(item.evidence).map(([key, value]) => <div key={key}><dt className="font-semibold">{evidenceLabels[key as keyof Evidence]}</dt><dd className="whitespace-pre-wrap">{key === 'evidenceUrl' ? <a href={value} target="_blank" rel="noreferrer" className="text-violet-600 underline">Inspect primary evidence ↗</a> : value}</dd></div>)}</dl>}
      <div className="flex gap-3"><button className={buttonClass} disabled={busy} onClick={() => { setSelected(item.id); setEvidence(item.evidence ?? emptyEvidence()); }}>Review evidence</button>
      {item.status !== 'dismissed' && <button disabled={busy} className="text-sm" onClick={() => void run(async () => { await watchDb.candidates.update(item.id, { status: 'dismissed' }); })}>Dismiss</button>}</div>
      {selected === item.id && <form className="grid gap-3 border-t pt-4" onSubmit={event => { event.preventDefault(); void run(async () => { await qualify(item.id, evidence); setSelected(undefined); setTab('alert'); }); }}>
        <p className="text-sm">Inspect the primary evidence and compare with the previous capability. An announcement alone does not qualify. For an existing source, update this review only when materially new evidence appears.</p>
        <label>Implementation decision<select className={fieldClass} value={evidence.decision} onChange={e => setEvidence({ ...evidence, decision: e.target.value })}>{decisions.map(d => <option key={d}>{d}</option>)}</select></label>
        {(Object.keys(evidenceLabels) as (keyof Evidence)[]).filter(key => key !== 'decision').map(key => <label key={key}>{evidenceLabels[key]}<textarea required className={fieldClass} value={evidence[key]} onChange={e => setEvidence({ ...evidence, [key]: e.target.value })} /></label>)}
        <label className="text-sm"><input type="checkbox" required /> I inspected the primary evidence and this demonstrated advance materially affects the selected decision.</label>
        <button className={buttonClass} disabled={busy}>Save qualified alert</button><button type="button" onClick={() => setSelected(undefined)}>Cancel</button>
      </form>}
    </article>)}
  </div>;
}
const evidenceLabels: Record<keyof Evidence, string> = { decision: 'Implementation decision', previous: 'Previous capability', demonstrated: 'What changed and what was demonstrated', evidenceUrl: 'Worked example, implementation, or evaluation URL', limitations: 'Important limitations', implication: 'Concrete implementation implication or bounded test' };
