import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, expect, it } from 'vitest';
import { EngineeringWatchPage } from './EngineeringWatchPage';
import { addCandidate, watchDb } from './watch';
beforeEach(async () => { await watchDb.candidates.clear(); await watchDb.settings.clear(); });
it('shows only qualified alerts by default and promotes a reviewed candidate', async () => {
  await addCandidate({ projectId: 'p1', title: 'New extractor', url: 'https://example.org/release', date: '2026-12-02', summary: '' });
  render(<MemoryRouter initialEntries={['/projects/p1/watch']}><Routes><Route path="/projects/:id/watch" element={<EngineeringWatchPage />} /></Routes></MemoryRouter>);
  await screen.findByRole('button', { name: 'Review inbox (1)' });
  expect(screen.queryByText('New extractor ↗')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Review inbox (1)' }));
  fireEvent.click(screen.getByRole('button', { name: 'Review evidence' }));
  for (const label of ['Previous capability', 'What changed and what was demonstrated', 'Important limitations', 'Concrete implementation implication or bounded test']) {
    fireEvent.change(screen.getByLabelText(label), { target: { value: 'Inspected fixture result' } });
  }
  fireEvent.change(screen.getByLabelText('Worked example, implementation, or evaluation URL'), { target: { value: 'https://example.org/fixture' } });
  fireEvent.click(screen.getByRole('checkbox'));
  fireEvent.click(screen.getByRole('button', { name: 'Save qualified alert' }));
  await waitFor(() => expect(screen.getByRole('button', { name: 'Qualified alerts (1)' })).toHaveAttribute('aria-pressed', 'true'));
  expect(await screen.findByRole('link', { name: 'Inspect primary evidence ↗' })).toHaveAttribute('href', 'https://example.org/fixture');
});
