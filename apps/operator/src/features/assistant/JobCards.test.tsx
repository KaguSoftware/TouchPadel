/**
 * The estimate card and a job's card in the owner's words (2026-11-12): no
 * tokens, rows-in-chunks or per-token prices on the face of the estimate, the
 * server's English never inside the Arabic UI, and a job that ended while the
 * owner was away says so.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { LocaleProvider } from '../../lib/i18n';
import { ToastProvider } from '../../components/toast';
import { ConfirmProvider } from '../../components/ConfirmDialog';
import type { JobEstimate, JobRow } from './api';

vi.mock('./api', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  fetchJob: async () => {
    throw new Error('not in this test');
  },
}));

import { JobEstimateCard } from './JobEstimateCard';
import { JobProgress } from './JobProgress';

const t = (input: number, cache_read: number, output: number) => ({ input, cache_read, output, total: input + cache_read + output });
const estimate: JobEstimate = {
  job_id: 'j1',
  rows: 12_400,
  chunks: 31,
  per_tool: [{ tool: 'tabs_list', rows: 12_400, chunk_rows: 400, tokens_per_row: 30, measured: true }],
  tokens: t(400_000, 0, 20_000),
  tokens_high: t(460_000, 0, 23_000),
  modes: { aggregate: { calls: [{ tool: 'report_cafe', args: {} }], tokens_est: 3_000 }, live: { allowed: false, reason: 'live jobs run at most 40 chunks; choose batch' }, batch: { allowed: true } },
  assumptions: [],
  first_chunk_exact: 11_000,
};

function wrap(ui: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, refetchInterval: false } } });
  return render(
    <QueryClientProvider client={client}>
      <LocaleProvider>
        <ToastProvider>
          <ConfirmProvider>{ui}</ConfirmProvider>
        </ToastProvider>
      </LocaleProvider>
    </QueryClientProvider>,
  );
}

const job = (patch: Partial<JobRow>): JobRow =>
  ({
    id: 'j1',
    conversation_id: 'c1',
    message_id: 'a1',
    status: 'failed',
    plan: {},
    estimate,
    mode: 'live',
    chunks_total: 31,
    chunks_done: 12,
    tokens: {},
    result: null,
    error: null,
    batch_id: null,
    created_at: '2026-11-12T10:00:00Z',
    started_at: '2026-11-12T10:00:01Z',
    finished_at: '2026-11-12T10:01:00Z',
    ...patch,
  }) as JobRow;

afterEach(() => {
  cleanup();
  localStorage.clear();
});

describe('the estimate card, for a club owner', () => {
  function card() {
    wrap(<JobEstimateCard estimate={estimate} model="claude-opus-5-5" pricing={null} fallbackMicrosPerMtok={10_000_000} onAccept={() => {}} onAggregate={() => {}} onDismiss={() => {}} />);
    const face = document.querySelector('[data-job-estimate]')!;
    // What the owner reads without opening "How this was estimated".
    const details = face.querySelector('details');
    return (face.textContent ?? '').replace(details?.textContent ?? '', '');
  }

  it('says what each choice does, how long it takes and where the answer lands; no engineering words', () => {
    const text = card();
    expect(text).toMatch(/Answer from the totals/);
    expect(text).toMatch(/Read everything now/);
    expect(text).toMatch(/Run in the background/);
    expect(text).toMatch(/You can close the app: the answer appears in this chat/);
    expect(text).not.toMatch(/token|chunk|aggregate|per-token|batch/i);
    // Each way keeps its price on its button.
    expect(screen.getAllByRole('button').filter((b) => /\$/.test(b.textContent ?? ''))).toHaveLength(3);
  });

  it('a job too big to read now gets the catalog’s sentence, not the server’s English reason', () => {
    card();
    expect(document.body.textContent).not.toContain('live jobs run at most');
  });

  it('reads in Arabic with no English left on its face', () => {
    localStorage.setItem('touch-operator-locale', 'ar');
    const text = card();
    expect(text).toMatch(/شغّله في الخلفية/);
    expect(text).not.toMatch(/[A-Za-z]{3,}/);
  });
});

describe('a job’s card', () => {
  it('words a failure from its code: no server English, in either language', () => {
    wrap(<JobProgress jobId="j1" initial={job({ error: 'TIMEOUT: 12 of 31 chunks done inside the wall clock; re-run as batch' })} model="claude-opus-5-5" pricing={null} fallbackMicrosPerMtok={0} />);
    expect(screen.getByRole('alert').textContent).toMatch(/ran out of time with part of the work done/);
    expect(document.body.textContent).not.toContain('wall clock');
    cleanup();
    localStorage.setItem('touch-operator-locale', 'ar');
    wrap(<JobProgress jobId="j1" initial={job({ error: 'LLM_MONTHLY_CAP: the monthly assistant budget is used up' })} model="claude-opus-5-5" pricing={null} fallbackMicrosPerMtok={0} />);
    expect(screen.getByRole('alert').textContent).toMatch(/سقفه الشهري/);
    expect(document.body.textContent).not.toContain('budget');
  });

  it('a job that finished while the owner was away says so', () => {
    wrap(<JobProgress jobId="j1" initial={job({ status: 'done', error: null })} endedAway model="claude-opus-5-5" pricing={null} fallbackMicrosPerMtok={0} />);
    expect(document.querySelector('[data-job-ended="away"]')!.textContent).toBe('Finished since you last looked. Its answer is in this chat.');
  });

  it('a job paused over its estimate says what is true now: part done, nothing more spent, how to finish', () => {
    wrap(<JobProgress jobId="j1" initial={job({ status: 'over_estimate', finished_at: null })} model="claude-opus-5-5" pricing={null} fallbackMicrosPerMtok={0} />);
    expect(document.body.textContent).toMatch(/paused with part of the work done/);
    expect(document.body.textContent).not.toMatch(/later version/);
  });
});
