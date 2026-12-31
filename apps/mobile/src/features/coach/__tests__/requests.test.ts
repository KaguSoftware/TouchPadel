import { describe, expect, it } from 'vitest';
import { COACHING_SHAPES, missingKeys } from '@touch/core';
import { makeT } from '@touch/i18n';
import { REQUEST_STATUSES } from '../../coaching/requests';
import { answeredStatusKey, outcomeKey, parseAnswer, parseCoachRequests } from '../requests';
import { coachAnswerRaw, coachRequestRaw, coachRequestsRaw } from '../../../test/coachFixtures';

describe('lesson requests, the coach’s side (0463)', () => {
  it('the fixtures carry every key of the shapes', () => {
    expect(missingKeys(coachRequestsRaw(), COACHING_SHAPES.coach_requests)).toEqual([]);
    expect(missingKeys(coachAnswerRaw(), COACHING_SHAPES.coach_answer_request)).toEqual([]);
  });

  it('reads who asks and never a number, whatever the row carries', () => {
    const { pending, answered } = parseCoachRequests({
      pending: [coachRequestRaw({ phone: '+9647700000000' })],
      answered: [coachRequestRaw({ status: 'declined' })],
    });
    expect(pending[0]).toMatchObject({ playerName: 'Hassan', friendNames: ['Ali'], partySize: 2 });
    expect(JSON.stringify(pending)).not.toContain('964770');
    expect(answered[0]!.status).toBe('declined');
  });

  it('leaves out a row it cannot show, and an answer that is no list', () => {
    expect(
      parseCoachRequests({ pending: [{ request_id: 'x' }, coachRequestRaw({ status: 'odd' })] }),
    ).toEqual({ pending: [], answered: [] });
    expect(parseCoachRequests(null)).toEqual({ pending: [], answered: [] });
  });

  it('refuses an answer with no request in it, rather than calling it a yes', () => {
    expect(() => parseAnswer({})).toThrow('MALFORMED_LESSON_REQUEST');
  });

  it('has words for every status, in both languages', () => {
    for (const locale of ['en', 'ar'] as const) {
      const t = makeT(locale);
      for (const status of REQUEST_STATUSES) {
        expect(t(answeredStatusKey(status))).not.toContain('coaching.');
        expect(t(outcomeKey({ status, courtNameEn: '', courtNameAr: '' }))).not.toContain(
          'coaching.',
        );
      }
    }
    expect(outcomeKey(parseAnswer(coachAnswerRaw()))).toBe(
      'coaching.coach.requests.outcome.acceptedCourt',
    );
  });
});
