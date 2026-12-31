/**
 * The coach's own profile form (app/(coach-mode)/coach-mode-profile.tsx, 0460):
 * what changed, as `coach_save_my_profile` and `set_my_coach_lesson_types` take
 * it. PURE (vitest).
 *
 * One language is enough for the name and the bio: the server copies a name
 * into the empty language, and a public reader falls back to the bio's other
 * language.
 */
import type { CoachLevel } from '../coaching/logic';
import { cleanName, type CoachMe, type CoachTypeOption } from './logic';

export const COACH_NAME_MAX = 60;
export const COACH_BIO_MAX = 1000;

export interface ProfileForm {
  nameEn: string;
  nameAr: string;
  bioEn: string;
  bioAr: string;
  levels: CoachLevel[];
  /** The type ids picked, at every branch. */
  typeIds: string[];
}

export function formOf(coach: CoachMe): ProfileForm {
  return {
    nameEn: coach.displayNameEn,
    nameAr: coach.displayNameAr,
    bioEn: coach.bioEn,
    bioAr: coach.bioAr,
    levels: [...coach.levels],
    typeIds: coach.typeOptions.filter((o) => o.linked).map((o) => o.id),
  };
}

/** `coach_save_my_profile`'s p_patch: only what changed. */
export interface ProfilePatch {
  display_name_en?: string;
  display_name_ar?: string;
  bio_en?: string;
  bio_ar?: string;
  photo_path?: string | null;
  levels?: CoachLevel[];
}

export interface ProfileChanges {
  /** Null when nothing `coach_save_my_profile` keeps has changed. */
  patch: ProfilePatch | null;
  /** One entry per branch whose lessons changed, with its whole new set. */
  types: { venueId: string; ids: string[] }[];
}

const sameSet = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && a.every((x) => b.includes(x));

export function profileChanges(coach: CoachMe, form: ProfileForm): ProfileChanges {
  const patch: ProfilePatch = {};
  const nameEn = cleanName(form.nameEn);
  const nameAr = cleanName(form.nameAr);
  // Both names travel together: the server fills the empty one from the other.
  if (nameEn !== coach.displayNameEn || nameAr !== coach.displayNameAr) {
    patch.display_name_en = nameEn;
    patch.display_name_ar = nameAr;
  }
  const bioEn = form.bioEn.trim();
  const bioAr = form.bioAr.trim();
  if (bioEn !== coach.bioEn) patch.bio_en = bioEn;
  if (bioAr !== coach.bioAr) patch.bio_ar = bioAr;
  if (!sameSet(form.levels, coach.levels)) patch.levels = [...form.levels];

  const types: ProfileChanges['types'] = [];
  for (const b of coach.branches) {
    const options = coach.typeOptions.filter((o) => o.venueId === b.venueId);
    const ids = options.filter((o) => form.typeIds.includes(o.id)).map((o) => o.id);
    const linked = options.filter((o) => o.linked).map((o) => o.id);
    if (!sameSet(ids, linked)) types.push({ venueId: b.venueId, ids });
  }
  return { patch: Object.keys(patch).length > 0 ? patch : null, types };
}

export function hasChanges(c: ProfileChanges): boolean {
  return c.patch !== null || c.types.length > 0;
}

/** The name must be there in one language at least. */
export function nameMissing(form: Pick<ProfileForm, 'nameEn' | 'nameAr'>): boolean {
  return !cleanName(form.nameEn) && !cleanName(form.nameAr);
}

/** A tap on a lesson: picked or dropped; a locked one the coach teaches stays (LESSON_TYPE_LOCKED). */
export function toggleType(typeIds: readonly string[], option: CoachTypeOption): string[] {
  if (!typeIds.includes(option.id)) return [...typeIds, option.id];
  return option.locked ? [...typeIds] : typeIds.filter((id) => id !== option.id);
}
