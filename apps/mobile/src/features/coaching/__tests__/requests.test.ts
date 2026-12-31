import { describe, expect, it } from 'vitest';
import { COACHING_SHAPES, missingKeys } from '@touch/core';
import { makeT } from '@touch/i18n';
import {
  REQUEST_STATUSES,
  myRequestStatusKey,
  parseMyLessonRequests,
  parseRequestWrite,
  requestIntent,
  requestStatusNow,
  requestTitle,
  requestWhen,
} from '../requests';
import {
  lessonRequestFixture,
  myLessonRequestsFixture,
  requestWriteFixture,
} from '../../../test/coachingFixtures';

describe('lesson requests, the player’s side (0463)', () => {
  it('the fixtures carry every key of the shapes', () => {
    expect(missingKeys(myLessonRequestsFixture(), COACHING_SHAPES.my_lesson_requests)).toEqual([]);
    expect(missingKeys(requestWriteFixture(), COACHING_SHAPES.lesson_request_create)).toEqual([]);
  });

  it('reads the coach, the lesson and what came of it', () => {
    const [r] = parseMyLessonRequests(
      myLessonRequestsFixture([lessonRequestFixture({ status: 'accepted', enrolment_id: 'e1' })]),
    );
    expect(r).toMatchObject({ status: 'accepted', enrolmentId: 'e1', partySize: 1 });
    expect(requestTitle(r!, 'en')).toBe('Sara Coach · Private lesson');
    expect(parseMyLessonRequests(null)).toEqual([]);
    expect(parseMyLessonRequests({ requests: [{ status: 'pending' }] })).toEqual([]);
  });

  it('refuses a write that answers no request', () => {
    expect(() => parseRequestWrite(null)).toThrow('MALFORMED_LESSON_REQUEST');
    expect(parseRequestWrite(requestWriteFixture({ duplicate: true })).duplicate).toBe(true);
  });

  it('reads a waiting request past its time as expired, and leaves an answer alone', () => {
    const now = new Date('2026-12-01T12:00:00Z');
    const expiresAt = '2026-12-01T12:00:00Z';
    expect(requestStatusNow({ status: 'pending', expiresAt }, now)).toBe('expired');
    expect(requestStatusNow({ status: 'accepted', expiresAt }, now)).toBe('accepted');
    expect(requestStatusNow({ status: 'pending', expiresAt: null }, now)).toBe('pending');
  });

  it('writes the day and time at the branch, not the phone’s', () => {
    const r = { startAt: '2026-10-08T21:30:00Z', timezone: 'Asia/Baghdad' };
    expect(requestWhen(r, 'en')).toMatch(/^Fri, .*9.*12:30/);
  });

  it('has a word for every status', () => {
    for (const locale of ['en', 'ar'] as const)
      for (const s of REQUEST_STATUSES)
        expect(makeT(locale)(myRequestStatusKey(s))).not.toContain('coaching.');
  });

  it('another time, party or friend is another request', () => {
    const a = {
      coachId: 'c',
      lessonTypeId: 't',
      startAt: 's',
      partySize: 2,
      friendNames: ['Ali'],
    };
    expect(requestIntent({ ...a })).toBe(requestIntent(a));
    for (const over of [{ startAt: 'x' }, { partySize: 3 }, { friendNames: ['Omar'] }])
      expect(requestIntent({ ...a, ...over })).not.toBe(requestIntent(a));
  });
});
