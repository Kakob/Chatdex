import Dexie, { type Table } from 'dexie';

export const decisions = ['TypeScript AST extraction', 'Entity identity across edits and moves', 'Source anchors for authored concepts', 'Stale-model detection', 'Model edits verified by reanalysis'] as const;
export interface Evidence {
  decision: string;
  previous: string;
  demonstrated: string;
  evidenceUrl: string;
  limitations: string;
  implication: string;
}
export interface Candidate {
  id: string;
  projectId: string;
  title: string;
  url: string;
  date: string;
  summary: string;
  status: 'inbox' | 'alert' | 'dismissed';
  evidence?: Evidence;
}
export interface WatchSettings { projectId: string; repos: string; lastChecked?: string }
class WatchDB extends Dexie {
  candidates!: Table<Candidate, string>;
  settings!: Table<WatchSettings, string>;
  constructor() {
    super('chatdex-engineering-watch');
    this.version(1).stores({ candidates: '&id, projectId, status', settings: '&projectId' });
  }
}
export const watchDb = new WatchDB();
export function sourceUrl(value: string): string {
  const url = new URL(value.trim());
  if (!['https:', 'http:'].includes(url.protocol)) throw new Error('Use an HTTP or HTTPS primary-source URL.');
  url.hash = '';
  for (const key of [...url.searchParams.keys()]) {
    if (key.startsWith('utm_')) url.searchParams.delete(key);
  }
  return url.href;
}
export async function addCandidate(input: Omit<Candidate, 'id' | 'status'>): Promise<void> {
  const url = sourceUrl(input.url);
  if (!input.title.trim() || !/^\d{4}-\d{2}-\d{2}$/.test(input.date) || Number.isNaN(Date.parse(input.date))) throw new Error('A title and publication date are required.');
  const id = JSON.stringify([input.projectId, url]);
  await watchDb.transaction('rw', watchDb.candidates, async () => {
    if (!await watchDb.candidates.get(id)) await watchDb.candidates.add({ ...input, url, id, status: 'inbox' });
  });
}
export function validateEvidence(e: Evidence): void {
  if (!decisions.some(d => d === e.decision) || Object.values(e).some(v => !v.trim())) throw new Error('Complete every evidence field before creating an alert.');
  sourceUrl(e.evidenceUrl);
}
export async function qualify(id: string, evidence: Evidence): Promise<void> {
  validateEvidence(evidence);
  await watchDb.candidates.update(id, { evidence, status: 'alert' });
}
export function parseRepos(text: string): string[] {
  const repos = [...new Set(text.split(/[\s,]+/).filter(Boolean))];
  if (!repos.length || repos.length > 10 || repos.some(r => !/^[\w.-]+\/[\w.-]+$/.test(r))) throw new Error('Enter 1–10 GitHub repositories as owner/repository.');
  return repos;
}
// Release discovery creates candidates only. A release announcement is never evidence of impact.
export async function checkReleases(projectId: string, reposText: string, fetcher: typeof fetch = fetch): Promise<string[]> {
  const repos = parseRepos(reposText);
  const errors: string[] = [];
  for (const repo of repos) {
    try {
      const response = await fetcher(`https://api.github.com/repos/${repo}/releases?per_page=30`, { signal: AbortSignal.timeout(20000) });
      if (!response.ok) throw new Error(`GitHub returned ${response.status}`);
      const releases: unknown = await response.json();
      if (!Array.isArray(releases)) throw new Error('Unexpected release response');
      for (const release of releases) {
        if (release.draft || !release.published_at || !release.html_url) continue;
        await addCandidate({ projectId, title: `${repo}: ${release.name || release.tag_name}`, url: release.html_url, date: release.published_at.slice(0, 10), summary: String(release.body || '').slice(0, 12000) });
      }
    } catch (error) { errors.push(`${repo}: ${error instanceof Error ? error.message : 'Check failed'}`); }
  }
  // Failed and partial checks never advance the complete-check timestamp.
  const previous = await watchDb.settings.get(projectId);
  await watchDb.settings.put({ projectId, repos: reposText, lastChecked: errors.length ? previous?.lastChecked : new Date().toISOString() });
  return errors;
}
