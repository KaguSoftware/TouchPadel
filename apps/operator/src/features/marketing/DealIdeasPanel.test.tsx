import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { LocaleProvider } from '../../lib/i18n';

// The panel never computes a figure: every count and time comes from the
// server (deal_ideas_overview, deal_idea_preview). These tests hold it to that
// and walk an approval to the call it makes.

vi.mock('../../lib/supabase', () => ({ supabase: {}, supabaseUrl: '', supabaseAnonKey: '' }));
const toast = { ok: vi.fn(), info: vi.fn(), err: vi.fn() };
vi.mock('../../components/toast', () => ({ useToast: () => toast }));
vi.mock('../../lib/appRpc', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  appRpc: vi.fn(),
}));
vi.mock('../../lib/edge', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  callEdge: vi.fn(),
}));

import { appRpc } from '../../lib/appRpc';
import { callEdge } from '../../lib/edge';
import { DealIdeasPanel } from './DealIdeasPanel';

const rpc = vi.mocked(appRpc);
/** Text without the bidi isolation marks numbers carry. */
const plain = (el: Element) => (el.textContent ?? '').replace(/[\u2066-\u2069]/g, '');
const edge = vi.mocked(callEdge);

const IDEA = {
  id: 'i1',
  rule: { segment: 'big_spenders', days: 30, minSpendIqd: 150000 },
  percent: 10,
  validDays: 7,
  sendHour: 14,
  titleEn: 'A thank-you from Touch',
  titleAr: 'شكرًا من تاتش',
  bodyEn: '10% off your café bill for 7 days.',
  bodyAr: 'خصم 10% على فاتورة المقهى لمدة 7 أيام.',
  whyEn: 'Your best guests come anyway.',
  whyAr: 'أفضل ضيوفك يأتون أصلًا.',
  source: 'model',
  createdAt: '2026-11-15T09:00:00Z',
  guests: 42,
  reachable: 31,
  notOptedIn: 11,
  noDevice: 0,
};

const PREVIEW = {
  rule: IDEA.rule,
  guests: 42,
  reachable: 31,
  notOptedIn: 11,
  noDevice: 0,
  sendAt: '2099-11-16T11:00:00Z',
  perMinute: 100,
  minutes: 1,
  lastAt: '2099-11-16T11:00:00Z',
};

function serve(over: { ideas?: unknown[]; sends?: unknown[] } = {}) {
  rpc.mockImplementation(async (fn: string) => {
    if (fn === 'deal_ideas_overview') return { ideas: over.ideas ?? [IDEA], sends: over.sends ?? [], optedIn: 57, lastSuggestedAt: null };
    if (fn === 'deal_idea_preview') return PREVIEW;
    if (fn === 'approve_deal_idea') return { ...PREVIEW, campaignId: 'c1', promotionId: 'p1', endsAt: '2099-11-23T11:00:00Z' };
    if (fn === 'stop_deal_send') return { stopped: 12, sent: 0, dealOff: true };
    return null;
  });
}

function renderPanel() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <LocaleProvider>
        <DealIdeasPanel />
      </LocaleProvider>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  rpc.mockReset();
  edge.mockReset();
  toast.ok.mockReset();
  toast.err.mockReset();
});

describe('DealIdeasPanel', () => {
  it('shows each idea with the group in words and the server\'s counts', async () => {
    serve();
    renderPanel();
    const idea = await screen.findByTestId('deals.idea');
    expect(plain(idea)).toMatch(/10% off the café bill/);
    expect(plain(idea)).toMatch(/spent 150,000 IQD or more in the last 30 days/i);
    expect(plain(within(idea).getByTestId('deals.idea.reach'))).toMatch(/42 guests now, 31 of them/);
    expect(plain(screen.getByTestId('deals.optedIn'))).toMatch(/57 guests/);
  });

  it('asks the suggester with the branch in the body, and says when there is nothing to suggest for', async () => {
    serve({ ideas: [] });
    edge.mockResolvedValue({ count: 0, reason: 'no_groups' });
    renderPanel();
    await userEvent.click(await screen.findByTestId('deals.suggest.empty'));
    await waitFor(() => expect(edge).toHaveBeenCalledWith('deal-ideas', expect.objectContaining({ action: 'suggest' }), { ttlMs: 0 }));
    expect((await screen.findByTestId('deals.note')).textContent).toMatch(/three or more guests/);
  });

  it('walks a review to an approval with the edited group, deal, words and pace', async () => {
    serve();
    renderPanel();
    await userEvent.click(await screen.findByTestId('deals.idea.review'));
    const amount = await screen.findByTestId('deal-review.minSpendIqd');
    await userEvent.clear(amount);
    await userEvent.type(amount, '200000');
    await waitFor(() =>
      expect(rpc).toHaveBeenCalledWith('deal_idea_preview', expect.objectContaining({
        p_rule: { segment: 'big_spenders', minSpendIqd: 200000, days: 30 },
        p_per_minute: 100,
      })),
    );
    // straight to the Review page from the menu
    await userEvent.click(screen.getByTestId('deal-review.step.review'));
    const summary = plain(await screen.findByTestId('deal-review.summary'));
    expect(summary).toMatch(/A 10% deal on the café bill is made for these 42 guests only/);
    expect(summary).toMatch(/31 guests get the notification on/);
    expect(summary).toMatch(/100 a minute/);
    expect(summary).toMatch(/11 guests will not get one/);
    await userEvent.click(screen.getByRole('button', { name: /approve and schedule/i }));
    await waitFor(() =>
      expect(rpc).toHaveBeenCalledWith('approve_deal_idea', expect.objectContaining({
        p_id: 'i1',
        p_rule: { segment: 'big_spenders', minSpendIqd: 200000, days: 30 },
        p_percent: 10,
        p_valid_days: 7,
        p_title_en: 'A thank-you from Touch',
        p_per_minute: 100,
      })),
    );
    expect(toast.ok).toHaveBeenCalled();
  });

  it('shows a running send with its progress and stops it after asking', async () => {
    serve({
      ideas: [],
      sends: [{
        campaignId: 'c1', promotionId: 'p1', titleEn: 'A thank-you', titleAr: 'شكرًا', status: 'live',
        sendAt: '2020-01-01T11:00:00Z', endsAt: '2099-01-08T11:00:00Z', percent: 10, perMinute: 100,
        rule: IDEA.rule, queued: 300, pending: 120, sent: 170, skipped: 10, cancelled: 0, redemptions: 4, dealOn: true,
      }],
    });
    renderPanel();
    const row = await screen.findByTestId('deals.send');
    expect(plain(row)).toMatch(/180 of 300 handled/);
    expect(plain(row)).toMatch(/used 4 times/);
    await userEvent.click(within(row).getByTestId('deals.send.stop'));
    await waitFor(() => expect(plain(document.body)).toMatch(/170 guests already have it/));
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: /^stop sending$/i }));
    await waitFor(() => expect(rpc).toHaveBeenCalledWith('stop_deal_send', { p_campaign_id: 'c1' }));
  });
});
