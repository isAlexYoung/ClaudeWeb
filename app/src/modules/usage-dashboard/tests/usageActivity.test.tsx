import assert from 'node:assert/strict';

import { fireEvent, render } from '@testing-library/react';
import { test } from 'vitest';

import '@/modules/i18n';
import type { UsageDashboardData } from '@/shared/types';
import { UsageActivity } from '@/modules/usage-dashboard/UsageHistoryCharts';

function data(): UsageDashboardData {
  const day = (date: string, total: number) => ({ date, total, messages: total ? 3 : 0, models: [] });
  return {
    end: '2026-12-04',
    daily: [day('2026-12-01', 0), day('2026-12-02', 10), day('2026-12-03', 400), day('2026-12-04', 10_000)],
  } as unknown as UsageDashboardData;
}

test('days get darker with more use, and hovering one shows its usage in a themed label, not a browser tooltip', () => {
  const view = render(<UsageActivity data={data()} />);
  const days = [...view.container.querySelectorAll<HTMLButtonElement>('button.usage-day')];
  assert.equal(days.length, 4);
  assert.deepEqual(days.map((day) => Number(day.dataset.level)), [0, 1, 1, 4]);
  assert.ok(days.every((day) => !day.hasAttribute('title')), 'the native title tooltip is not themed');

  assert.equal(view.container.querySelector('.usage-day-tip'), null);
  fireEvent.mouseEnter(days[3]);
  const tip = view.container.querySelector('.usage-day-tip');
  assert.ok(tip, 'hovering a day shows the label');
  assert.equal(tip.textContent, days[3].getAttribute('aria-label'));

  fireEvent.mouseLeave(view.container.querySelector('.usage-activity-frame')!);
  assert.equal(view.container.querySelector('.usage-day-tip'), null);

  // Keyboard users get the same label.
  fireEvent.focus(days[1]);
  assert.equal(view.container.querySelector('.usage-day-tip')?.textContent, days[1].getAttribute('aria-label'));
  fireEvent.blur(days[1]);
  assert.equal(view.container.querySelector('.usage-day-tip'), null);
});
