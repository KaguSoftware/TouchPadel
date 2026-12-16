import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { supabase } from '../../lib/supabase';
import type { AgeBand } from '../playProfile/logic';
import type { ProfileRow } from './api';
import type { OffersPush } from './offersPush';
import {
  checkUsername,
  fetchMyBirthDate,
  fetchMyFrames,
  fetchOffersPush,
  fetchOwnProfile,
  setMyAgeBand,
  setMyBirthDate,
  setMyFrame,
  setMyUsername,
  setOffersPush,
  suggestUsername,
  updateOwnProfile,
} from './api';
import { avatarUrl, AVATAR_URL_TTL_S, removeAvatar, replaceAvatar } from './avatar';
import { acceptTerms, fetchOwnConsent } from './consent';

export const profileKeys = {
  own: ['own-profile'] as const,
  /** 0153: the caller's accepted Terms/Privacy version, per account. */
  consent: (uid: string) => ['own-consent', uid] as const,
  /** 0302: the caller's date of birth. Never persisted (src/lib/queryClient.ts). */
  birthDate: ['own-birth-date'] as const,
  /** 0302: a signed avatar URL, per path. Never persisted: it expires. */
  avatarUrl: (path: string) => ['avatar-url', path] as const,
  /** 0314: the live availability answer for one typed name. Never persisted. */
  usernameCheck: (name: string) => ['username-check', name] as const,
  /** 0314: a suggested username. Never persisted: it goes stale as names are taken. */
  usernameSuggestion: ['username-check', 'suggest'] as const,
  /** 0314: the frame picker (closed list + what is unlocked). */
  frames: ['own-frames'] as const,
  /**
   * 0427: deal notifications, on or off and whether the guest was ever asked. Kept on disk like
   * the frames: a yes or no carries nothing personal, and a cold start then does not flash the
   * one-time question at someone who already answered it.
   */
  offersPush: ['own-offers-push'] as const,
};

export function useOwnProfile(enabled: boolean) {
  return useQuery({
    queryKey: profileKeys.own,
    queryFn: () => fetchOwnProfile(supabase),
    enabled,
    staleTime: 60_000,
  });
}

export function useUpdateProfile() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: ['update-profile'],
    mutationFn: async (fields: Parameters<typeof updateOwnProfile>[2]) => {
      const { data } = await supabase.auth.getUser();
      const uid = data.user?.id;
      if (!uid) throw new Error('NO_SESSION');
      await updateOwnProfile(supabase, uid, fields);
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: profileKeys.own });
    },
  });
}

/** The caller's consent record (0153); `uid` null = no account session, nothing to read. */
export function useOwnConsent(uid: string | null) {
  return useQuery({
    queryKey: profileKeys.consent(uid ?? ''),
    queryFn: () => fetchOwnConsent(supabase, uid!),
    enabled: uid !== null,
    staleTime: 5 * 60_000,
  });
}

/** Records acceptance of CURRENT_TERMS_VERSION through app.accept_terms. */
export function useAcceptTerms() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: ['accept-terms'],
    mutationFn: () => acceptTerms(supabase),
    onSuccess: (row) => {
      // Into the cache now, before the screen closes. Only invalidating left the
      // old row in place until the refetch landed, and the route change from
      // closing the screen made the gate present it again.
      queryClient.setQueriesData({ queryKey: ['own-consent'] }, row);
      void queryClient.invalidateQueries({ queryKey: ['own-consent'] });
    },
  });
}

/** The caller's date of birth (0302), `YYYY-MM-DD` or null. */
export function useMyBirthDate(enabled: boolean) {
  return useQuery({
    queryKey: profileKeys.birthDate,
    queryFn: () => fetchMyBirthDate(supabase),
    enabled,
    staleTime: 5 * 60_000,
  });
}

/** Sets (`YYYY-MM-DD`) or clears (null) the date of birth. */
export function useSetBirthDate() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: ['set-birth-date'],
    mutationFn: (birthDate: string | null) => setMyBirthDate(supabase, birthDate),
    onSuccess: (_void, birthDate) => {
      queryClient.setQueryData(profileKeys.birthDate, birthDate);
    },
  });
}

/**
 * Writes the guest's age band (0368) and patches the cached own profile, so
 * the survey's step and Edit profile's row agree at once.
 */
export function useSetAgeBand() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: ['set-age-band'],
    mutationFn: (band: AgeBand) => setMyAgeBand(supabase, band),
    onSuccess: (_void, band) => {
      queryClient.setQueryData(profileKeys.own, (row: ProfileRow | null | undefined) =>
        row ? { ...row, age_band: band, age_band_set_at: new Date().toISOString() } : row,
      );
    },
  });
}

/** A signed URL for an avatar path; refetched well before the URL expires. */
export function useAvatarUrl(path: string | null | undefined) {
  return useQuery({
    queryKey: profileKeys.avatarUrl(path ?? ''),
    queryFn: () => avatarUrl(path!),
    enabled: !!path,
    staleTime: (AVATAR_URL_TTL_S / 2) * 1000,
    gcTime: (AVATAR_URL_TTL_S / 2) * 1000,
  });
}

/** Upload a picked photo and make it the profile's (`uri`), or go back to initials (null). */
export function useSetAvatar() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: ['set-avatar'],
    mutationFn: async (photoUri: string | null) => {
      if (photoUri === null) return removeAvatar();
      const { data } = await supabase.auth.getUser();
      const uid = data.user?.id;
      if (!uid) throw new Error('NO_SESSION');
      await replaceAvatar(uid, photoUri);
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: profileKeys.own });
    },
  });
}

/** app.username_check for a typed name (already normalised and shaped). */
export function useUsernameCheck(name: string, enabled: boolean) {
  return useQuery({
    queryKey: profileKeys.usernameCheck(name),
    queryFn: () => checkUsername(supabase, name),
    enabled: enabled && name.length > 0,
    staleTime: 10_000,
    gcTime: 60_000,
  });
}

/** A free username built from the guest's name (hassan.s). */
export function useUsernameSuggestion(enabled: boolean) {
  return useQuery({
    queryKey: profileKeys.usernameSuggestion,
    queryFn: () => suggestUsername(supabase),
    enabled,
    staleTime: 30_000,
  });
}

export function useSetUsername() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: ['set-username'],
    mutationFn: (username: string) => setMyUsername(supabase, username),
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: profileKeys.own });
      void queryClient.invalidateQueries({ queryKey: ['username-check'] });
    },
  });
}

/** The caller's frame picker. */
export function useMyFrames(enabled: boolean) {
  return useQuery({
    queryKey: profileKeys.frames,
    queryFn: () => fetchMyFrames(supabase),
    enabled,
    staleTime: 60_000,
  });
}

export function useSetFrame() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: ['set-frame'],
    mutationFn: ({ frame, style }: { frame: string; style: string }) => setMyFrame(supabase, frame, style),
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: profileKeys.own });
      void queryClient.invalidateQueries({ queryKey: profileKeys.frames });
    },
  });
}

/** Deal notifications (0427). `enabled` false for a signed-out or anonymous session. */
export function useOffersPush(enabled: boolean) {
  return useQuery({
    queryKey: profileKeys.offersPush,
    queryFn: () => fetchOffersPush(supabase),
    enabled,
    staleTime: 60_000,
  });
}

/**
 * Turns deal notifications on or off. Optimistic, as the staff alerts switch is: the switch moves
 * at once, goes back if the write fails, and takes the server's answer (which stamps the first
 * answer's time) when it lands. The screen says why on a failure.
 */
export function useSetOffersPush() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: ['set-offers-push'],
    mutationFn: (on: boolean) => setOffersPush(supabase, on),
    onMutate: async (on: boolean) => {
      await queryClient.cancelQueries({ queryKey: profileKeys.offersPush });
      const before = queryClient.getQueryData<OffersPush | null>(profileKeys.offersPush);
      if (before) queryClient.setQueryData<OffersPush>(profileKeys.offersPush, { ...before, on });
      return { before };
    },
    onSuccess: (prefs) => {
      queryClient.setQueryData(profileKeys.offersPush, prefs);
    },
    onError: (_err, _on, ctx) => {
      if (ctx?.before !== undefined) queryClient.setQueryData(profileKeys.offersPush, ctx.before);
    },
  });
}
