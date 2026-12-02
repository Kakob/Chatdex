import { beforeEach, describe, expect, it, vi } from 'vitest';
import { addCandidate, checkReleases, decisions, qualify, watchDb, type Evidence } from './watch';
const candidate = { projectId: 'p1', title: 'Release', url: 'https://example.org/release', date: '2026-12-02', summary: 'Announcement' };
const evidence: Evidence = { decision: decisions[0], previous: 'Full reparse', demonstrated: 'Incremental extraction fixture', evidenceUrl: 'https://example.org/test', limitations: 'One fixture only', implication: 'Compare output with a full parse after a move' };
beforeEach(async () => { await watchDb.candidates.clear(); await watchDb.settings.clear(); });
describe('engineering watch evidence and persistence', () => {
  it('keeps announcements out of alerts and deduplicates without resetting review', async () => {
    await addCandidate(candidate);
    const row = (await watchDb.candidates.toArray())[0];
    expect(row.status).toBe('inbox');
    await qualify(row.id, evidence);
    await addCandidate({ ...candidate, url: `${candidate.url}?utm_source=email#notes` });
    expect(await watchDb.candidates.count()).toBe(1);
    expect((await watchDb.candidates.get(row.id))?.status).toBe('alert');
  });
  it('isolates the same source by project and retains dismissed status', async () => {
    await addCandidate(candidate);
    const row = (await watchDb.candidates.toArray())[0];
    await watchDb.candidates.update(row.id, { status: 'dismissed' });
    await addCandidate(candidate);
    await addCandidate({ ...candidate, projectId: 'p2' });
    expect(await watchDb.candidates.count()).toBe(2);
    expect((await watchDb.candidates.get(row.id))?.status).toBe('dismissed');
  });
  it('rejects missing evidence and unsafe source links', async () => {
    await addCandidate(candidate);
    const row = (await watchDb.candidates.toArray())[0];
    await expect(qualify(row.id, { ...evidence, previous: ' ' })).rejects.toThrow();
    await expect(qualify(row.id, { ...evidence, evidenceUrl: 'javascript:alert(1)' })).rejects.toThrow();
    await expect(addCandidate({ ...candidate, url: 'javascript:alert(1)' })).rejects.toThrow();
    expect((await watchDb.candidates.get(row.id))?.status).toBe('inbox');
  });
  it('imports releases only to the inbox, skips drafts, and records a complete check', async () => {
    const fetcher = vi.fn().mockResolvedValue(new Response(JSON.stringify([{ name: 'v1', html_url: candidate.url, published_at: '2026-12-02T00:00:00Z' }, { draft: true }])));
    expect(await checkReleases('p1', 'owner/repo', fetcher)).toEqual([]);
    expect((await watchDb.candidates.toArray())[0].status).toBe('inbox');
    expect((await watchDb.settings.get('p1'))?.lastChecked).toBeTruthy();
  });
  it('does not report a partial or rate-limited check as complete', async () => {
    await watchDb.settings.put({ projectId: 'p1', repos: 'owner/repo', lastChecked: 'previous' });
    const fetcher = vi.fn().mockResolvedValue(new Response('', { status: 403 }));
    expect(await checkReleases('p1', 'owner/repo', fetcher)).toEqual(['owner/repo: GitHub returned 403']);
    expect((await watchDb.settings.get('p1'))?.lastChecked).toBe('previous');
  });
});
