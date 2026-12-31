import { describe, expect, it } from 'vitest';
import { canGoPublic, gapsToFill, parseCoachMe, type CoachMe } from '../logic';
import { formOf, hasChanges, nameMissing, profileChanges, toggleType } from '../profile';
import {
  COACH_VENUE_ID,
  GROUP_TYPE_ID,
  PRIVATE_TYPE_ID,
  SPARE_TYPE_ID,
  coachMeRaw,
} from '../../../test/coachFixtures';

const coach = (over: Record<string, unknown> = {}) =>
  parseCoachMe(coachMeRaw(over)).coach as CoachMe;

describe('the coach’s profile form (0460)', () => {
  it('sends nothing for an untouched form, spaces at the ends included', () => {
    const c = coach();
    const form = formOf(c);
    expect(hasChanges(profileChanges(c, form))).toBe(false);
    expect(hasChanges(profileChanges(c, { ...form, nameEn: '  Sara   Coach ' }))).toBe(false);
  });

  it('sends both names when one changed, and only the fields that did', () => {
    const c = coach();
    expect(profileChanges(c, { ...formOf(c), nameEn: 'Sara K', nameAr: '' })).toEqual({
      patch: { display_name_en: 'Sara K', display_name_ar: '' },
      types: [],
    });
    expect(profileChanges(c, { ...formOf(c), bioAr: '' }).patch).toEqual({ bio_ar: '' });
  });

  it('sends a branch’s whole new set of lessons', () => {
    const c = coach();
    expect(
      profileChanges(c, { ...formOf(c), typeIds: [PRIVATE_TYPE_ID, GROUP_TYPE_ID, SPARE_TYPE_ID] }),
    ).toEqual({
      patch: null,
      types: [{ venueId: COACH_VENUE_ID, ids: [PRIVATE_TYPE_ID, GROUP_TYPE_ID, SPARE_TYPE_ID] }],
    });
  });

  it('keeps a lesson the venue priced', () => {
    const c = coach();
    const [locked, free] = c.typeOptions;
    const ids = formOf(c).typeIds;
    expect(toggleType(ids, locked!)).toEqual(ids);
    expect(toggleType(ids, free!)).toEqual([PRIVATE_TYPE_ID]);
  });

  it('asks for a name in one language', () => {
    expect(nameMissing({ nameEn: ' ', nameAr: '' })).toBe(true);
    expect(nameMissing({ nameEn: '', nameAr: 'سارة' })).toBe(false);
  });

  it('reads the gaps, dropping one this build does not know', () => {
    const c = coach({ missing: ['photo', 'consent', 'shoe_size'], lesson_types: [] });
    expect(c.missing).toEqual(['photo', 'consent']);
    expect(gapsToFill(c)).toEqual(['photo']);
    expect(canGoPublic(c)).toBe(false);
    expect(canGoPublic(coach())).toBe(true);
  });
});
