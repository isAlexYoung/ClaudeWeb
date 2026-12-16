import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import '@/modules/i18n';
import WorkspaceCronList from '@/modules/project-workspace/WorkspaceCronList';
import { cronDisplayName } from '@/modules/project-workspace/cronText';
import { api } from '@/shared/api';
import { publishSessionCrons, registerSessionPromptSender } from '@/shared/sessionCrons';
import type { SessionCronSummary } from '@/shared/types';

const NOW = new Date(2026, 11, 3, 19, 45).getTime();

const cron = (overrides: Partial<SessionCronSummary> = {}): SessionCronSummary => ({
  id: '0e598f1d',
  schedule: '3-59/10 * * * *',
  recurring: true,
  prompt: '【CI check】Look at the latest run and report.',
  kind: 'cron',
  createdAt: NOW - 60_000,
  nextFireAt: new Date(2026, 11, 3, 19, 53).getTime(),
  ...overrides,
});

const respond = (crons: SessionCronSummary[]) =>
  Promise.resolve(new Response(JSON.stringify({ success: true, data: { crons } }), { status: 200 }));

beforeEach(() => {
  vi.spyOn(Date, 'now').mockReturnValue(NOW);
});

afterEach(() => {
  act(() => {
    publishSessionCrons('session-1', []);
    registerSessionPromptSender('session-1', null);
  });
  vi.restoreAllMocks();
});

describe('the scheduled jobs under Memory', () => {
  it('shows nothing while the session has nothing scheduled', async () => {
    vi.spyOn(api.providers, 'sessionCrons').mockImplementation(() => respond([]));
    const { container } = render(<WorkspaceCronList sessionId="session-1" />);
    await waitFor(() => expect(api.providers.sessionCrons).toHaveBeenCalledWith('session-1'));
    expect(container.innerHTML).toBe('');
  });

  it('lists a job the server reports with its name, schedule and next run', async () => {
    vi.spyOn(api.providers, 'sessionCrons').mockImplementation(() => respond([cron()]));
    render(<WorkspaceCronList sessionId="session-1" />);
    expect(await screen.findByText('CI check')).toBeTruthy();
    // English writes the time as 07:53 PM, other languages as 19:53.
    expect(screen.getByText(/^Every 10 min · next .*:53.*\(in 8 min\.?\)$/)).toBeTruthy();
  });

  it('asks the session to cancel a job and waits for it to leave the list', async () => {
    vi.spyOn(api.providers, 'sessionCrons').mockImplementation(() => respond([cron()]));
    const send = vi.fn(() => Promise.resolve(true));
    act(() => registerSessionPromptSender('session-1', send));
    render(<WorkspaceCronList sessionId="session-1" />);

    fireEvent.click(await screen.findByRole('button', { name: 'Cancel CI check' }));
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    expect(send.mock.calls[0]).toEqual([expect.stringContaining('CronDelete')]);
    expect(send.mock.calls[0]).toEqual([expect.stringContaining('0e598f1d')]);
    expect(await screen.findByText(/Cancelling/)).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Cancel CI check' }) as HTMLButtonElement).disabled).toBe(true);

    act(() => publishSessionCrons('session-1', []));
    expect(screen.queryByText('CI check')).toBeNull();
  });

  it('says so when the chat cannot send right now', async () => {
    vi.spyOn(api.providers, 'sessionCrons').mockImplementation(() => respond([cron()]));
    act(() => registerSessionPromptSender('session-1', () => Promise.resolve(false)));
    render(<WorkspaceCronList sessionId="session-1" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel CI check' }));
    expect(await screen.findByRole('status')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Cancel CI check' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('marks jobs whose process has ended as paused', async () => {
    vi.spyOn(api.providers, 'sessionCrons').mockImplementation(() => respond([cron({ dormant: true })]));
    render(<WorkspaceCronList sessionId="session-1" />);
    expect(await screen.findByText(/Paused/)).toBeTruthy();
  });

  it('names a wake-up by its reason and a job without a label by its first line', () => {
    expect(cronDisplayName({ id: 'a', prompt: 'x', reason: 'watch CI' })).toBe('watch CI');
    expect(cronDisplayName({ id: 'a', prompt: 'Run the tests\nthen report' })).toBe('Run the tests');
    expect(cronDisplayName({ id: 'a', prompt: '' })).toBe('a');
  });

  it('asks Claude to look up the real id via CronList when cancelling a provisional wake-up', async () => {
    const provisional = cron({ id: 'wakeup:toolu_123', kind: 'wakeup', recurring: false, reason: 'Wait 65 min' });
    vi.spyOn(api.providers, 'sessionCrons').mockImplementation(() => respond([provisional]));
    const send = vi.fn((_text: string) => Promise.resolve(true));
    act(() => registerSessionPromptSender('session-1', send));
    render(<WorkspaceCronList sessionId="session-1" />);

    fireEvent.click(await screen.findByRole('button', { name: 'Cancel Wait 65 min' }));
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    expect(send.mock.calls[0][0]).toContain('CronList');
    expect(send.mock.calls[0][0]).toContain('CronDelete');
    expect(send.mock.calls[0][0]).not.toContain('wakeup:toolu_123');
  });

  it('unlocks the cancel button if the job is still present after the safety timeout', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      vi.spyOn(api.providers, 'sessionCrons').mockImplementation(() => respond([cron()]));
      const send = vi.fn(() => Promise.resolve(true));
      act(() => registerSessionPromptSender('session-1', send));
      render(<WorkspaceCronList sessionId="session-1" />);

      const button = (await screen.findByRole('button', { name: 'Cancel CI check' })) as HTMLButtonElement;
      fireEvent.click(button);
      await waitFor(() => expect(button.disabled).toBe(true));

      await act(async () => { vi.advanceTimersByTime(31_000); });
      expect(button.disabled).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});
