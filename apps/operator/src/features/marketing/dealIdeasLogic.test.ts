import { describe, expect, it } from 'vitest';
import {
  defaultSendMinutes,
  draftFromRule,
  hhmm,
  nextDay,
  readOverview,
  readPreview,
  readRule,
  ruleFromDraft,
  sendPhase,
  textProblems,
  wholeIn,
} from './dealIdeasLogic';

describe('deal ideas logic (0427)', () => {
  it('reads only rules the server knows', () => {
    expect(readRule({ segment: 'big_spenders', days: 30, minSpendIqd: 150000, lang: 'ar' })).toEqual({
      segment: 'big_spenders', days: 30, minSpendIqd: 150000,
    });
    expect(readRule({ segment: 'everyone' })).toBeNull();
    expect(readRule({ minBookings: 3 })).toBeNull();
    expect(readRule(null)).toBeNull();
  });

  it('reads the overview defensively and drops rows it cannot use', () => {
    const o = readOverview({
      ideas: [
        { id: 'i1', rule: { segment: 'slipping', quietDays: 21, minVisits: 3, lookbackDays: 90 }, percent: 20, validDays: 7,
          sendHour: 17, titleEn: 'We miss you', titleAr: 'اشتقنا لك', bodyEn: 'b', bodyAr: 'ب', whyEn: '', whyAr: '',
          source: 'model', createdAt: '2026-11-15T09:00:00Z', guests: 30, reachable: 9, notOptedIn: 20, noDevice: 1 },
        { id: 'i2', rule: { segment: 'nope' } },
        { rule: { segment: 'new_guests', days: 30 } },
      ],
      sends: [{ campaignId: 'c1', status: 'live', sendAt: '2026-11-16T11:00:00Z', queued: 12, pending: 2, sent: 9, skipped: 1 }],
      optedIn: 40,
      lastSuggestedAt: null,
    });
    expect(o.ideas.map((i) => i.id)).toEqual(['i1']);
    expect(o.ideas[0]).toMatchObject({ guests: 30, reachable: 9, percent: 20 });
    expect(o.sends[0]).toMatchObject({ campaignId: 'c1', status: 'live', pending: 2, perMinute: 100, dealOn: true });
    expect(o.optedIn).toBe(40);
    // the marketing overview's shape (another RPC) reads as an empty page, not a crash
    expect(readOverview({ campaigns: [] })).toEqual({ ideas: [], sends: [], optedIn: 0, lastSuggestedAt: null });
    expect(readPreview({ rule: { segment: 'bad' } })).toBeNull();
  });

  it('edits a group only inside the server bounds, and never its segment', () => {
    const rule = { segment: 'big_spenders' as const, days: 30, minSpendIqd: 150000 };
    const draft = draftFromRule(rule);
    expect(draft).toEqual({ minSpendIqd: '150000', days: '30' });
    expect(ruleFromDraft('big_spenders', { ...draft, minSpendIqd: '200,000' })).toEqual({
      ok: true, rule: { segment: 'big_spenders', minSpendIqd: 200000, days: 30 },
    });
    expect(ruleFromDraft('big_spenders', { ...draft, days: '400' })).toEqual({ ok: false, bad: ['days'] });
    expect(ruleFromDraft('big_spenders', { minSpendIqd: '5', days: 'x' })).toEqual({ ok: false, bad: ['minSpendIqd', 'days'] });
    expect(ruleFromDraft('new_guests', { days: '30' })).toEqual({ ok: true, rule: { segment: 'new_guests', days: 30 } });
  });

  it('checks the deal and the words', () => {
    expect(wholeIn('15', 1, 50)).toBe(15);
    expect(wholeIn('80', 1, 50)).toBeNull();
    expect(wholeIn('1.5', 1, 50)).toBeNull();
    const t = { titleEn: 'A', titleAr: 'ب', bodyEn: 'text', bodyAr: 'نص' };
    expect(textProblems(t)).toBeNull();
    expect(textProblems({ ...t, titleAr: ' ' })).toBe('missing');
    expect(textProblems({ ...t, bodyEn: 'x'.repeat(161) })).toBe('long');
  });

  it('times', () => {
    expect(nextDay('2026-11-30')).toBe('2026-12-01');
    expect(defaultSendMinutes(14)).toBe(14 * 60);
    expect(defaultSendMinutes(3)).toBe(8 * 60);
    expect(hhmm(14 * 60)).toBe('14:00');
  });

  it('says where a send stands', () => {
    const now = Date.parse('2026-11-16T12:00:00Z');
    const later = now + 3_600_000;
    expect(sendPhase({ status: 'scheduled', pending: 12, sent: 0, cancelled: 0 }, now, later)).toBe('scheduled');
    expect(sendPhase({ status: 'scheduled', pending: 12, sent: 0, cancelled: 0 }, now, now - 1)).toBe('sending');
    expect(sendPhase({ status: 'live', pending: 2, sent: 10, cancelled: 0 }, now, now - 1)).toBe('sending');
    expect(sendPhase({ status: 'live', pending: 0, sent: 12, cancelled: 0 }, now, now - 1)).toBe('sent');
    expect(sendPhase({ status: 'live', pending: 0, sent: 5, cancelled: 7 }, now, now - 1)).toBe('stopped');
    expect(sendPhase({ status: 'cancelled', pending: 0, sent: 0, cancelled: 12 }, now, later)).toBe('stopped');
  });
});
