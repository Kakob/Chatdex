import { beforeEach, describe, expect, it } from 'vitest';
import { db } from './schema';
import { clearAllData } from './index';
import {
  clearUnderstandingOverride, createUnderstandingObject, getEventsForObject,
  recordUnderstandingEvent, reviseUnderstandingObject, setEventReviewState,
  setObjectReviewState, setUnderstandingOverride,
} from './understanding';
import { envelopeUnderstandingEvent, envelopeUnderstandingObject, rehydrateUnderstandingEvent, rehydrateUnderstandingObject } from '../sync/serializer';
import { assembleObjectHistory } from '../understanding/history';
import { loadProjectUnderstanding } from '../understanding/currentUnderstanding';
import { renderLivingDocument } from '../understanding/livingDocument';

beforeEach(async () => { await clearAllData(); });

async function source() {
  return createUnderstandingObject({ projectId: null, type: 'decision', title: 'Generated statement', body: 'Original detail', origin: 'ai', evidence: [{ conversationId: 'original-source' }], occurredAt: new Date('2026-11-01') });
}

const replacement = { title: 'My decision', body: 'My detail', status: 'current' as const, reason: 'The generated account missed my intent' };

describe('manual understanding overrides', () => {
  it('holds effective values with human provenance, preserves the first baseline, and restores it after edits', async () => {
    const original = await source();
    const first = await setUnderstandingOverride(original.id, replacement);
    expect(first).toMatchObject({ title: 'My decision', body: 'My detail', status: 'current', reviewState: 'edited', origin: 'ai' });
    expect(first.manualOverride?.baseline).toEqual({ title: original.title, body: original.body, status: original.status, reviewState: 'pending' });
    const updated = await setUnderstandingOverride(original.id, { ...replacement, title: 'Revised by me', body: '', status: 'resolved', reason: 'Completed it' });
    expect(updated.body).toBeUndefined();
    expect(updated.manualOverride?.baseline).toEqual(first.manualOverride?.baseline);
    expect(updated.manualOverride?.id).toBe(first.manualOverride?.id);
    const restored = await clearUnderstandingOverride(original.id);
    expect(restored).toMatchObject({ title: original.title, body: original.body, status: 'current', reviewState: 'pending', origin: 'ai' });
    expect(restored.manualOverride).toBeUndefined();
    const events = await getEventsForObject(original.id);
    expect(events.map((event) => event.manualOverrideChange?.action).filter(Boolean)).toEqual(['set', 'updated', 'cleared']);
    expect(events[0].evidence).toEqual([{ conversationId: 'original-source' }]);
    expect(events.slice(1).every((event) => event.origin === 'user' && event.reviewState === 'accepted' && event.evidence.length === 0)).toBe(true);
    expect(events[2].manualOverrideChange).toMatchObject({ before: { title: 'My decision' }, after: { title: 'Revised by me', status: 'resolved' } });
    const history = assembleObjectHistory(original.id, [restored], events, new Map())!;
    expect(history.events.slice(1).map((row) => row.statusAfter)).toEqual(['current', 'resolved', 'current']);
    await clearUnderstandingOverride(original.id);
    expect(await getEventsForObject(original.id)).toHaveLength(4);
  });

  it('keeps AI proposals pending until the override is cleared, and still permits rejection and supporting evidence', async () => {
    const original = await source();
    await setObjectReviewState(original.id, 'accepted');
    const revision = await recordUnderstandingEvent({ objectId: original.id, op: 'refined', origin: 'ai', evidence: [{ conversationId: 'new-source' }], occurredAt: new Date(), revision: { title: 'AI update', previousTitle: original.title, previousBody: original.body } });
    await setUnderstandingOverride(original.id, replacement);
    const resolution = await recordUnderstandingEvent({ objectId: original.id, op: 'resolved', origin: 'ai', evidence: [{ conversationId: 'new-source' }], occurredAt: new Date() });
    await expect(setEventReviewState(revision.id, 'accepted')).rejects.toThrow(/manual override/);
    await expect(setEventReviewState(revision.id, 'edited', { title: 'Edited proposal' })).rejects.toThrow(/manual override/);
    await expect(setEventReviewState(resolution.id, 'accepted')).rejects.toThrow(/manual override/);
    expect((await db.understandingEvents.get(revision.id))?.reviewState).toBe('pending');
    expect((await db.understandingObjects.get(original.id))?.title).toBe('My decision');
    await setEventReviewState(resolution.id, 'rejected');
    const support = await recordUnderstandingEvent({ objectId: original.id, op: 'supported', origin: 'ai', evidence: [{ conversationId: 'more-source' }], occurredAt: new Date() });
    await setEventReviewState(support.id, 'accepted');
    expect((await db.understandingObjects.get(original.id))?.manualOverride).toBeDefined();
    await clearUnderstandingOverride(original.id);
    await setEventReviewState(revision.id, 'accepted');
    expect((await db.understandingObjects.get(original.id))?.title).toBe('AI update');
  });

  it('guards alternate writes and explicit-ID recreation without altering audit history', async () => {
    const original = await source();
    await setUnderstandingOverride(original.id, replacement);
    const count = await db.understandingEvents.count();
    await expect(reviseUnderstandingObject(original.id, { title: 'Ordinary edit' })).rejects.toThrow(/manual override/);
    await expect(recordUnderstandingEvent({ objectId: original.id, op: 'superseded', origin: 'user', evidence: [], occurredAt: new Date() })).rejects.toThrow(/manual override/);
    await expect(setObjectReviewState(original.id, 'rejected')).rejects.toThrow(/manual override/);
    await expect(createUnderstandingObject({ id: original.id, projectId: null, type: 'decision', title: 'Replacement object', origin: 'ai', evidence: [{ conversationId: 'elsewhere' }], occurredAt: new Date() })).rejects.toThrow(/manual override/);
    expect(await db.understandingEvents.count()).toBe(count);
    expect((await db.understandingObjects.get(original.id))?.title).toBe('My decision');
  });

  it('rejects empty reasons, invalid states, rejected records, and stale editors without losing data', async () => {
    const original = await source();
    await expect(setUnderstandingOverride(original.id, { ...replacement, reason: '  ' })).rejects.toThrow(/why/);
    await expect(setUnderstandingOverride(original.id, { ...replacement, title: '  ' })).rejects.toThrow(/empty/);
    await expect(setUnderstandingOverride(original.id, { ...replacement, status: 'invented' as never })).rejects.toThrow(/Invalid/);
    const first = await setUnderstandingOverride(original.id, { ...replacement, expectedUpdatedAt: original.updatedAt.getTime() });
    await expect(setUnderstandingOverride(original.id, { ...replacement, title: 'Stale edit', expectedUpdatedAt: original.updatedAt.getTime() })).rejects.toThrow(/changed while/);
    await expect(clearUnderstandingOverride(original.id, original.updatedAt.getTime())).rejects.toThrow(/changed while/);
    expect(await db.understandingObjects.get(original.id)).toEqual(first);
    await clearUnderstandingOverride(original.id);
    await setObjectReviewState(original.id, 'rejected');
    await expect(setUnderstandingOverride(original.id, replacement)).rejects.toThrow(/Rejected/);
  });

  it('keeps proposals based on overridden wording stale after reset', async () => {
    const original = await source();
    await setUnderstandingOverride(original.id, replacement);
    const proposal = await recordUnderstandingEvent({ objectId: original.id, op: 'refined', origin: 'ai', evidence: [{ conversationId: 'new-source' }], occurredAt: new Date(), revision: { title: 'Reworked manual statement', previousTitle: replacement.title, previousBody: replacement.body } });
    await clearUnderstandingOverride(original.id);
    await expect(setEventReviewState(proposal.id, 'accepted')).rejects.toThrow(/changed after the proposal/);
  });

  it('round-trips optional override metadata and history through the existing sync serializer', async () => {
    const original = await source();
    const object = await setUnderstandingOverride(original.id, replacement);
    const event = (await getEventsForObject(original.id)).at(-1)!;
    expect(rehydrateUnderstandingObject(JSON.parse(JSON.stringify(envelopeUnderstandingObject(object).payload)))).toEqual(object);
    expect(rehydrateUnderstandingEvent(JSON.parse(JSON.stringify(envelopeUnderstandingEvent(event).payload)))).toEqual(event);
  });

  it('exports the effective decision and labels the old evidence as source history', async () => {
    const original = await source();
    await setUnderstandingOverride(original.id, replacement);
    const loaded = (await loadProjectUnderstanding(null))!;
    const markdown = renderLivingDocument(null, loaded.understanding, { includePending: false });
    expect(markdown).toContain('**My decision** *(manual override — user-authored)*');
    expect(markdown).toContain('Saved baseline: Generated statement (current; pending)');
    expect(markdown).toContain('Override reason: The generated account missed my intent');
    expect(markdown).toContain('Source history (not verification of the override): [^1]');
    expect(markdown).not.toContain('user-authored)*[^1]');
  });
});
