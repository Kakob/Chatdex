import { beforeEach, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { clearAllData, createHumanProject } from '../lib/db';
import { connectAppOverrides, type AppOverrideConnection } from '../lib/appOverrides/bridge';
import { loadAppOverrideWorkspace, saveAppOverridePreset } from '../lib/appOverrides/storage';
import type { AppOverrideCapability } from '../lib/appOverrides/protocol';
import { AppOverridesPage } from './AppOverridesPage';

vi.mock('../lib/appOverrides/bridge', () => ({ connectAppOverrides: vi.fn() }));

const focus: AppOverrideCapability = { key: 'focusMode', label: 'Focus mode', kind: 'behavior', type: 'boolean', value: false, baseValue: false, overridden: false };

function mockConnection(capabilities = [focus]): AppOverrideConnection {
  return {
    appId: 'test-app', appName: 'Synthetic app', connected: true, capabilities,
    apply: vi.fn(async () => [{ ...focus, value: true, overridden: true }]),
    reset: vi.fn(async () => [focus]), refresh: vi.fn(async () => capabilities), disconnect: vi.fn(),
  };
}

async function mount() {
  const project = await createHumanProject({ name: 'Override test project' });
  render(<MemoryRouter initialEntries={[`/projects/${project.id}/overrides`]}><Routes><Route path="/projects/:id/overrides" element={<AppOverridesPage />} /></Routes></MemoryRouter>);
  await waitFor(() => expect(screen.getByRole('button', { name: 'Try demo app' })).toBeEnabled());
  return project;
}

beforeEach(async () => {
  await clearAllData();
  vi.mocked(connectAppOverrides).mockReset();
});

it('waits for app acknowledgement before recording an override and confirms reset separately', async () => {
  const user = userEvent.setup();
  const connection = mockConnection();
  let acknowledge!: (values: AppOverrideCapability[]) => void;
  vi.mocked(connection.apply).mockImplementation(() => new Promise(resolve => { acknowledge = resolve; }));
  vi.mocked(connectAppOverrides).mockResolvedValue(connection);
  const project = await mount();
  await user.click(screen.getByRole('button', { name: 'Try demo app' }));
  const control = await screen.findByRole('region', { name: 'Focus mode' });
  await user.selectOptions(within(control).getByLabelText('Replacement for Focus mode'), 'true');
  await user.type(within(control).getByLabelText('Reason for Focus mode'), 'Keep the current task visible');
  await user.click(within(control).getByRole('button', { name: 'Apply override' }));
  expect(screen.getByRole('status')).toHaveTextContent('Waiting for the app to confirm');
  expect((await loadAppOverrideWorkspace(project.id)).history).toHaveLength(0);
  await act(async () => { acknowledge([{ ...focus, value: true, overridden: true }]); });
  await waitFor(() => expect(within(control).getByRole('button', { name: 'Reset in app' })).toBeEnabled());
  expect(screen.getByRole('status')).toHaveTextContent('the app confirmed the override');
  expect((await loadAppOverrideWorkspace(project.id)).history[0]).toMatchObject({ action: 'applied', after: true, reason: 'Keep the current task visible' });
  await user.click(within(control).getByRole('button', { name: 'Reset in app' }));
  await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('the app confirmed the reset'));
  await waitFor(async () => expect((await loadAppOverrideWorkspace(project.id)).history).toHaveLength(2));
});

it('saves a preset without changing the app and requires a reason', async () => {
  const user = userEvent.setup();
  const connection = mockConnection();
  vi.mocked(connectAppOverrides).mockResolvedValue(connection);
  const project = await mount();
  await user.click(screen.getByRole('button', { name: 'Try demo app' }));
  const control = await screen.findByRole('region', { name: 'Focus mode' });
  await user.click(within(control).getByRole('button', { name: 'Apply override' }));
  expect(within(control).getByRole('alert')).toHaveTextContent('Add a reason');
  expect(connection.apply).not.toHaveBeenCalled();
  await user.type(within(control).getByLabelText('Reason for Focus mode'), 'Use on focused mornings');
  await user.selectOptions(within(control).getByLabelText('Replacement for Focus mode'), 'true');
  await user.click(within(control).getByRole('button', { name: 'Save preset' }));
  await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('does not change the app'));
  const saved = await loadAppOverrideWorkspace(project.id);
  expect(saved.presets[0]).toMatchObject({ value: true, reason: 'Use on focused mornings' });
  expect(saved.history).toHaveLength(0);
  expect(connection.apply).not.toHaveBeenCalled();
});

it('recovers from synchronous URL errors and records no unconfirmed mutation', async () => {
  const user = userEvent.setup();
  vi.mocked(connectAppOverrides).mockImplementationOnce(() => { throw new Error('Use HTTPS for the app URL.'); });
  const project = await mount();
  await user.click(screen.getByRole('button', { name: 'Try demo app' }));
  expect(screen.getByRole('alert')).toHaveTextContent('Use HTTPS');
  expect(screen.getByRole('button', { name: 'Try demo app' })).toBeEnabled();
  const connection = mockConnection();
  vi.mocked(connection.apply).mockRejectedValue(new Error('The result is unconfirmed; the app may have changed.'));
  vi.mocked(connectAppOverrides).mockResolvedValue(connection);
  await user.click(screen.getByRole('button', { name: 'Try demo app' }));
  const control = await screen.findByRole('region', { name: 'Focus mode' });
  await user.type(within(control).getByLabelText('Reason for Focus mode'), 'Focus');
  await user.click(within(control).getByRole('button', { name: 'Apply override' }));
  await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('unconfirmed'));
  expect((await loadAppOverrideWorkspace(project.id)).history).toHaveLength(0);
  expect(screen.queryByText('App confirmed override')).not.toBeInTheDocument();
});

it('keeps JSON string values quoted and preserves a saved null preset', async () => {
  const user = userEvent.setup();
  const json: AppOverrideCapability = { key: 'payload', label: 'Payload', type: 'json', kind: 'setting', value: 'hello', baseValue: 'hello', overridden: false };
  const connection = mockConnection([json]);
  vi.mocked(connectAppOverrides).mockResolvedValue(connection);
  const project = await mount();
  await user.click(screen.getByRole('button', { name: 'Try demo app' }));
  expect(await screen.findByLabelText('Replacement for Payload')).toHaveValue('"hello"');
  await user.click(screen.getByRole('button', { name: 'Disconnect' }));
  await saveAppOverridePreset(project.id, { appId: 'test-app', key: 'payload', label: 'Payload', type: 'json', kind: 'setting', value: null, reason: 'Empty payload' });
  // Connecting refreshes the persisted profile together with current presets.
  await user.click(screen.getByRole('button', { name: 'Try demo app' }));
  expect(await screen.findByLabelText('Replacement for Payload')).toHaveValue('null');
  fireEvent.change(screen.getByLabelText('Replacement for Payload'), { target: { value: '{bad' } });
  await user.click(screen.getByRole('button', { name: 'Save preset' }));
  expect(screen.getByRole('alert')).toHaveTextContent('valid JSON');
});
