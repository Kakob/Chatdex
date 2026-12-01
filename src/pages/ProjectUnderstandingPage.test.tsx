import { afterEach, beforeEach, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { clearAllData } from '../lib/db';
import { ProjectUnderstandingPage } from './ProjectUnderstandingPage';
import { createHumanProject, createUnderstandingObject, recordUnderstandingEvent, setUnderstandingOverride } from '../lib/db/understanding';
import { db } from '../lib/db/schema';

beforeEach(async () => { await clearAllData(); });
afterEach(cleanup);

it('loads the unassigned bucket, whose route has no :id param, instead of spinning forever', async () => {
  const { container } = render(<MemoryRouter initialEntries={['/projects/unassigned']}><Routes><Route path="/projects/unassigned" element={<ProjectUnderstandingPage />} /></Routes></MemoryRouter>);
  await waitFor(() => expect(container.querySelector('.animate-spin')).toBeNull());
  expect(container.textContent).not.toBe('');
});

it('applies a reasoned override, keeps resolved records reachable, and restores the original pending baseline', async () => {
  const project = await createHumanProject({ name: 'Override project' });
  const original = await createUnderstandingObject({ projectId: project.id, type: 'decision', title: 'Generated choice', body: 'Generated detail', origin: 'ai', evidence: [{ conversationId: 'source' }], occurredAt: new Date() });
  render(<MemoryRouter initialEntries={[`/projects/${project.id}/understanding?override=${original.id}`]}><Routes><Route path="/projects/:id/understanding" element={<ProjectUnderstandingPage workspaceMode />} /></Routes></MemoryRouter>);
  const dialog = await screen.findByRole('dialog', { name: 'Understanding history and overrides' });
  fireEvent.click(await within(dialog).findByRole('button', { name: 'Set manual override' }));
  expect(within(dialog).getByRole('button', { name: 'Apply override' })).toBeDisabled();
  fireEvent.change(within(dialog).getByLabelText('Your statement'), { target: { value: 'My resolved decision' } });
  fireEvent.change(within(dialog).getByLabelText('Details'), { target: { value: 'A deliberate replacement' } });
  fireEvent.change(within(dialog).getByLabelText('Status'), { target: { value: 'resolved' } });
  fireEvent.change(within(dialog).getByLabelText('Reason for override'), { target: { value: 'I completed the work' } });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Apply override' }));
  await within(dialog).findByText('Manual override active');
  expect(await db.understandingObjects.get(original.id)).toMatchObject({ title: 'My resolved decision', status: 'resolved', manualOverride: { reason: 'I completed the work' } });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  fireEvent.click(screen.getByText(/All records & manual overrides/));
  fireEvent.click(await screen.findByRole('button', { name: /My resolved decision resolved · manual override/ }));
  const reopened = await screen.findByRole('dialog');
  await within(reopened).findByText('Manual override active');
  fireEvent.click(within(reopened).getByRole('button', { name: 'Clear override' }));
  await within(reopened).findByRole('button', { name: 'Set manual override' });
  expect(await db.understandingObjects.get(original.id)).toMatchObject({ title: 'Generated choice', body: 'Generated detail', status: 'current', reviewState: 'pending' });
  expect((await db.understandingObjects.get(original.id))?.manualOverride).toBeUndefined();
});

it('refuses an override deep link belonging to another project', async () => {
  const project = await createHumanProject({ name: 'This project' });
  const other = await createHumanProject({ name: 'Other project' });
  const object = await createUnderstandingObject({ projectId: other.id, type: 'decision', title: 'Foreign private statement', origin: 'user', evidence: [], occurredAt: new Date() });
  const { container } = render(<MemoryRouter initialEntries={[`/projects/${project.id}/understanding?override=${object.id}`]}><Routes><Route path="/projects/:id/understanding" element={<ProjectUnderstandingPage workspaceMode />} /></Routes></MemoryRouter>);
  await waitFor(() => expect(container.querySelector('.animate-spin')).toBeNull());
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(screen.queryByText('Foreign private statement')).toBeNull();
});

it('keeps a cross-project supersession chain read-only until its own workspace is opened', async () => {
  const project = await createHumanProject({ name: 'Initial project' });
  const other = await createHumanProject({ name: 'Other project' });
  const first = await createUnderstandingObject({ projectId: project.id, type: 'decision', title: 'Initial decision', origin: 'user', evidence: [], occurredAt: new Date() });
  const foreign = await createUnderstandingObject({ projectId: other.id, type: 'decision', title: 'Foreign baseline', origin: 'user', evidence: [], occurredAt: new Date() });
  await setUnderstandingOverride(foreign.id, { title: 'Foreign override', status: 'current', reason: 'A choice in another project' });
  await recordUnderstandingEvent({ objectId: first.id, op: 'superseded', supersededByObjectId: foreign.id, origin: 'user', evidence: [], occurredAt: new Date() });
  const before = await db.understandingObjects.get(foreign.id);
  render(<MemoryRouter initialEntries={[`/projects/${project.id}/understanding?override=${first.id}`]}><Routes><Route path="/projects/:id/understanding" element={<ProjectUnderstandingPage workspaceMode />} /></Routes></MemoryRouter>);
  const dialog = await screen.findByRole('dialog');
  await within(dialog).findByRole('button', { name: 'Set manual override' });
  fireEvent.click(within(dialog).getByTitle('View history of "Foreign override"'));
  await within(dialog).findByText('This record belongs to another project. Its history is read-only here.');
  expect(within(dialog).queryByRole('button', { name: 'Edit override' })).toBeNull();
  expect(within(dialog).queryByRole('button', { name: 'Clear override' })).toBeNull();
  expect(within(dialog).queryByRole('button', { name: 'Set manual override' })).toBeNull();
  expect(within(dialog).getByRole('link', { name: 'Open this record in its project' })).toHaveAttribute('href', `/projects/${other.id}/understanding?override=${foreign.id}`);
  expect(await db.understandingObjects.get(foreign.id)).toEqual(before);
  fireEvent.click(within(dialog).getByTitle('View history of "Initial decision"'));
  await within(dialog).findByRole('button', { name: 'Set manual override' });
});
