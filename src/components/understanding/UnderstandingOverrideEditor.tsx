import { useId, useState } from 'react';
import { RotateCcw, SlidersHorizontal } from 'lucide-react';
import { clearUnderstandingOverride, setUnderstandingOverride } from '../../lib/db/understanding';
import type { UnderstandingObject, UnderstandingStatus } from '../../types/understanding';

/** The user's assertion has its own reason and history; source evidence stays distinct. */
export function UnderstandingOverrideEditor({ object, onChanged }: {
  object: UnderstandingObject;
  onChanged: () => Promise<void>;
}) {
  const fieldId = useId();
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState(object.title);
  const [body, setBody] = useState(object.body ?? '');
  const [status, setStatus] = useState<UnderstandingStatus>(object.status);
  const [reason, setReason] = useState(object.manualOverride?.reason ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const active = object.manualOverride;
  const fieldClass = 'mt-1 w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm text-gray-900 dark:border-gray-700 dark:bg-gray-950 dark:text-gray-100';
  const buttonClass = 'inline-flex items-center gap-1.5 rounded-lg border border-violet-200 px-3 py-2 text-sm text-violet-700 hover:bg-violet-50 disabled:opacity-50 dark:border-violet-800 dark:text-violet-300 dark:hover:bg-violet-900/30';

  if (object.reviewState === 'rejected' || object.type === 'intent') return null;

  const run = async (clear = false) => {
    setBusy(true);
    setError(null);
    try {
      if (clear) await clearUnderstandingOverride(object.id, object.updatedAt.getTime());
      else await setUnderstandingOverride(object.id, { title, body, status, reason, expectedUpdatedAt: object.updatedAt.getTime() });
      await onChanged();
      setEditing(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save the override');
    } finally {
      setBusy(false);
    }
  };

  return (
    <section aria-label="Manual override" className="mt-5 rounded-xl border border-violet-200 bg-violet-50/40 p-4 dark:border-violet-900 dark:bg-violet-950/20">
      <h3 className="flex items-center gap-2 text-sm font-semibold text-violet-800 dark:text-violet-200">
        <SlidersHorizontal size={15} /> {active ? 'Manual override active' : 'Manual override'}
      </h3>
      <p className="mt-2 text-sm text-gray-600 dark:text-gray-400">
        {active
          ? 'Your wording and status take precedence until you clear this override. They are user-authored assertions; source history is preserved separately.'
          : 'Set your own wording and status, with a reason. Applying an override marks this version as edited and holds it until you clear it.'}
      </p>
      {active && (
        <>
          <p className="mt-2 whitespace-pre-wrap text-sm text-gray-800 dark:text-gray-200"><strong>Reason:</strong> {active.reason}</p>
          <details className="mt-3 text-sm text-gray-600 dark:text-gray-400">
            <summary className="cursor-pointer font-medium">Saved baseline</summary>
            <p className="mt-2 font-medium">{active.baseline.title}</p>
            {active.baseline.body && <p className="mt-1 whitespace-pre-wrap">{active.baseline.body}</p>}
            <p className="mt-1">Status: {active.baseline.status} · Review: {active.baseline.reviewState}</p>
            <p className="mt-1">Clearing restores this baseline. Later proposals remain available for review.</p>
          </details>
        </>
      )}
      {!editing ? (
        <div className="mt-3 flex flex-wrap gap-2">
          <button type="button" className={buttonClass} onClick={() => setEditing(true)} disabled={busy}>
            {active ? 'Edit override' : 'Set manual override'}
          </button>
          {active && <button type="button" className={buttonClass} onClick={() => void run(true)} disabled={busy}>
            <RotateCcw size={14} /> {busy ? 'Restoring…' : 'Clear override'}
          </button>}
        </div>
      ) : (
        <form className="mt-4 space-y-3" onSubmit={(event) => { event.preventDefault(); void run(); }}>
          <label htmlFor={`${fieldId}-title`} className="block text-sm text-gray-700 dark:text-gray-300">Your statement
            <input id={`${fieldId}-title`} value={title} onChange={(event) => setTitle(event.target.value)} className={fieldClass} required disabled={busy} />
          </label>
          <label htmlFor={`${fieldId}-body`} className="block text-sm text-gray-700 dark:text-gray-300">Details
            <textarea id={`${fieldId}-body`} value={body} onChange={(event) => setBody(event.target.value)} className={fieldClass} rows={3} disabled={busy} />
          </label>
          <label htmlFor={`${fieldId}-status`} className="block text-sm text-gray-700 dark:text-gray-300">Status
            <select id={`${fieldId}-status`} value={status} onChange={(event) => setStatus(event.target.value as UnderstandingStatus)} className={fieldClass} disabled={busy}>
              <option value="current">Current</option><option value="resolved">Resolved</option><option value="superseded">Superseded</option>
            </select>
          </label>
          <label htmlFor={`${fieldId}-reason`} className="block text-sm text-gray-700 dark:text-gray-300">Reason for override
            <textarea id={`${fieldId}-reason`} value={reason} onChange={(event) => setReason(event.target.value)} className={fieldClass} rows={2} required disabled={busy} />
          </label>
          <div className="flex flex-wrap gap-2">
            <button type="submit" disabled={busy || !title.trim() || !reason.trim()} className="rounded-lg bg-violet-600 px-3 py-2 text-sm text-white hover:bg-violet-700 disabled:opacity-50">{busy ? 'Saving…' : 'Apply override'}</button>
            <button type="button" disabled={busy} onClick={() => setEditing(false)} className={buttonClass}>Cancel</button>
          </div>
        </form>
      )}
      {error && <div className="mt-3 text-sm text-red-700 dark:text-red-300" role="alert">{error}
        <button type="button" onClick={() => void onChanged()} className="ml-2 underline">Reload record</button>
      </div>}
    </section>
  );
}
