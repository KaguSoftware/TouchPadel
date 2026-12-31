/**
 * The post-auth continuation (features/booking/usePostAuthContinue.ts) with
 * the booking gate in front of both intents: a pending slot first, then an
 * open-match intent that ends in a court booking (owner, 2026-09-29). A
 * missing phone stops either at complete-profile and a phone nobody has
 * verified at /phone-sign-in, both in continue mode with the intent kept;
 * once the gate passes the slot is held (Review, with 0252's hold warning)
 * and the match intent's screen opens. The list is browsing and opens as it is.
 *
 * Not a route case. A probe presses `continueAfterAuth` as sign-in,
 * complete-profile and verify-otp call it; the account the gate reads
 * (`auth.getUser` and the `profiles` row) and the hold's RPC are stubbed per
 * case on the global supabase mock (jest.setup.ts).
 */
import { Pressable } from 'react-native';
import { afterEach, describe, expect, it, jest } from '@jest/globals';
import { fireEvent, waitFor } from '@testing-library/react-native';
import { renderRoute } from '../test/smoke';
import { routerState } from '../test/routerState';
import { TEST_VENUE_ID, courtFixture, profileFixture, type ProfileFixture } from '../test/fixtures';
import { supabase } from '../lib/supabase';
import { usePostAuthContinue } from '../features/booking/usePostAuthContinue';
import { clearPendingSlot, getPendingSlot, setPendingSlot } from '../features/booking/pendingSlot';
import {
  clearPendingJoin,
  getPendingJoin,
  pendingJoinHref,
  setPendingJoin,
  type PendingJoin,
} from '../features/matches/pendingJoin';
import {
  clearPendingLesson,
  getPendingLesson,
  pendingLessonHref,
  type PendingLesson,
} from '../features/coaching/pendingLesson';
import {
  setOnlyPendingJoin,
  setOnlyPendingLesson,
  setOnlyPendingSlot,
} from '../features/booking/pendingIntent';
import { coachMeRaw, coachMeRetiredRaw } from '../test/coachFixtures';
import { onlinePaymentsOnForFile } from '../test/onlinePaymentsEnv';

onlinePaymentsOnForFile();

function Probe() {
  const { continueAfterAuth } = usePostAuthContinue();
  return <Pressable testID="probe.continue" onPress={continueAfterAuth} />;
}

const UID = '00000000-0000-4000-8000-00000000beef';
const VERIFIED = { id: UID, phone: '9647700000000', phone_confirmed_at: '2026-01-01T00:00:00.000Z' };
const UNVERIFIED = { id: UID, phone: '', phone_confirmed_at: null };
const PHONE = profileFixture().phone;

const START_AT = '2026-10-02T17:00:00.000Z';
const START: PendingJoin = {
  kind: 'start',
  venueId: TEST_VENUE_ID,
  courtId: courtFixture().id,
  startAt: START_AT,
  durationMin: 90,
  priceIqd: 40000,
};
const SLOT = {
  courtId: courtFixture().id,
  startAt: START_AT,
  durationMin: 90,
  priceIqd: 40000,
  courtNameEn: 'Court One',
  courtNameAr: 'الملعب الأول',
};

/** The account the gate reads: its auth user and its `profiles` row. */
function account(user: Record<string, unknown>, profile: ProfileFixture | null = profileFixture()) {
  const getUser = jest
    .spyOn(supabase.auth, 'getUser')
    .mockResolvedValue({ data: { user }, error: null } as never);
  const query: Record<string, unknown> = {};
  query.select = () => query;
  query.eq = () => query;
  query.maybeSingle = () => Promise.resolve({ data: profile, error: null });
  jest.spyOn(supabase, 'from').mockReturnValue(query as never);
  return getUser;
}

/** `app.hold_slot` answering with a hold (the global mock has no `schema`). */
function holdAnswers(result: Record<string, unknown>) {
  Object.assign(supabase, {
    schema: () => ({ rpc: () => Promise.resolve({ data: result, error: null }) }),
  });
}

function run() {
  const screen = renderRoute(Probe, { session: 'in' });
  fireEvent.press(screen.getByTestId('probe.continue'));
  return screen;
}

const replaces = () => routerState.calls.filter((c) => c.method === 'replace');

afterEach(() => {
  jest.restoreAllMocks();
  delete (supabase as { schema?: unknown }).schema;
  clearPendingJoin();
  clearPendingSlot();
  clearPendingLesson();
});

describe('the continuation after sign-in or a verified code', () => {
  it('holds a pending slot first and lands on Review, hold warning and all', async () => {
    account(VERIFIED);
    holdAnswers({
      reservation_id: 'r1',
      hold_expires_at: '2026-10-02T16:10:00.000Z',
      price_iqd: 40000,
      hold_warning: true,
    });
    setPendingSlot(SLOT);
    setPendingJoin(START);
    const screen = run();
    try {
      await waitFor(() => expect(replaces()).toHaveLength(1));
      expect(replaces()[0]).toEqual({
        method: 'replace',
        arg: {
          pathname: '/review',
          params: expect.objectContaining({ holdId: 'r1', startAt: START_AT, holdWarning: '1' }),
        },
      });
      await waitFor(() => expect(getPendingSlot()).toBeNull());
      // The slot outranks the match intent, which is not opened.
      expect(getPendingJoin()).toEqual(START);
    } finally {
      screen.unmount();
    }
  });

  it('sends a pending slot on an unverified phone to the code, the slot kept', async () => {
    account(UNVERIFIED);
    setPendingSlot(SLOT);
    const screen = run();
    try {
      await waitFor(() =>
        expect(replaces()).toEqual([
          {
            method: 'replace',
            arg: { pathname: '/phone-sign-in', params: { returnTo: 'continue', phone: PHONE } },
          },
        ]),
      );
      expect(getPendingSlot()).toEqual(SLOT);
    } finally {
      screen.unmount();
    }
  });

  it.each<PendingJoin>([
    START,
    { kind: 'slot', venueId: TEST_VENUE_ID, startAt: START_AT },
    { kind: 'link', token: 'tok' },
  ])('sends a pending $kind on an unverified phone to the code, the intent kept', async (intent) => {
    account(UNVERIFIED);
    setPendingJoin(intent);
    const screen = run();
    try {
      await waitFor(() =>
        expect(replaces()).toEqual([
          {
            method: 'replace',
            arg: { pathname: '/phone-sign-in', params: { returnTo: 'continue', phone: PHONE } },
          },
        ]),
      );
      expect(getPendingJoin()).toEqual(intent);
    } finally {
      screen.unmount();
    }
  });

  it('opens a pending start once the phone is verified, and forgets it', async () => {
    account(VERIFIED);
    setPendingJoin(START);
    const screen = run();
    try {
      await waitFor(() =>
        expect(replaces()).toEqual([{ method: 'replace', arg: pendingJoinHref(START) }]),
      );
      expect(getPendingJoin()).toBeNull();
    } finally {
      screen.unmount();
    }
  });

  it('sends a pending join with no phone to complete-profile, the join kept', async () => {
    account(UNVERIFIED, profileFixture({ phone: null }));
    const join: PendingJoin = { kind: 'slot', venueId: TEST_VENUE_ID, startAt: START_AT };
    setPendingJoin(join);
    const screen = run();
    try {
      await waitFor(() =>
        expect(replaces()).toEqual([
          { method: 'replace', arg: { pathname: '/complete-profile', params: { returnTo: 'continue' } } },
        ]),
      );
      expect(getPendingJoin()).toEqual(join);
    } finally {
      screen.unmount();
    }
  });

  it('opens the list as it is, without reading the gate', async () => {
    const getUser = account(UNVERIFIED);
    const list: PendingJoin = { kind: 'list', venueId: TEST_VENUE_ID, date: '2026-10-02' };
    setPendingJoin(list);
    const screen = run();
    try {
      await waitFor(() =>
        expect(replaces()).toEqual([{ method: 'replace', arg: pendingJoinHref(list) }]),
      );
      expect(getUser).not.toHaveBeenCalled();
      expect(getPendingJoin()).toBeNull();
    } finally {
      screen.unmount();
    }
  });

  const LESSON: PendingLesson = {
    kind: 'private',
    coachId: 'c0000000-0000-4000-8000-0000000000c1',
    lessonTypeId: 't-1',
    venueId: TEST_VENUE_ID,
    startAt: START_AT,
    priceIqd: 30000,
  };

  it.each([
    ['slot', () => setOnlyPendingSlot(SLOT)],
    ['join', () => setOnlyPendingJoin(START)],
  ])('opens a newer lesson tap after an old %s intent, holding nothing (MB-04)', async (_name, older) => {
    const getUser = account(VERIFIED);
    const rpc = jest.fn(() => Promise.resolve({ data: null, error: null }));
    Object.assign(supabase, { schema: () => ({ rpc }) });
    older();
    setOnlyPendingLesson(LESSON);
    const screen = run();
    try {
      await waitFor(() =>
        expect(replaces()).toEqual([{ method: 'replace', arg: pendingLessonHref(LESSON) }]),
      );
      expect(rpc).not.toHaveBeenCalled();
      expect(getUser).not.toHaveBeenCalled();
      expect(getPendingSlot()).toBeNull();
      expect(getPendingJoin()).toBeNull();
      expect(getPendingLesson()).toBeNull();
    } finally {
      screen.unmount();
    }
  });
});

/**
 * A coach's first sign-in (0460): the office makes the account with an email
 * and a password only. The `app_metadata.coach` stamp on the session is what
 * decides whether anything is read at all.
 */
describe('the continuation for an account that coaches', () => {
  const TABS = { method: 'dismissTo', arg: '/(tabs)' };

  function signedIn(appMetadata: Record<string, unknown>, me: unknown, error: unknown = null) {
    jest.spyOn(supabase.auth, 'getSession').mockResolvedValue({
      data: { session: { user: { id: UID, app_metadata: appMetadata } } },
      error: null,
    } as never);
    const rpc = jest.fn((_name: string) => Promise.resolve({ data: me, error }));
    Object.assign(supabase, { schema: () => ({ rpc }) });
    return rpc;
  }
  const moves = () => routerState.calls;

  it('opens the coach’s own profile over the tabs while something is missing', async () => {
    account(VERIFIED);
    const rpc = signedIn({ coach: true }, coachMeRaw({ missing: ['photo', 'consent'] }));
    const screen = run();
    try {
      await waitFor(() =>
        expect(moves()).toEqual([TABS, { method: 'push', arg: '/coach-mode-profile' }]),
      );
      expect(rpc.mock.calls.map((c) => c[0])).toEqual(['coach_me']);
    } finally {
      screen.unmount();
    }
  });

  it('asks for the phone, name and gender first when the account has none', async () => {
    account(UNVERIFIED, profileFixture({ phone: null }));
    signedIn({ coach: true }, coachMeRaw({ missing: ['phone', 'photo'] }));
    const screen = run();
    try {
      await waitFor(() =>
        expect(moves()).toEqual([
          TABS,
          { method: 'push', arg: { pathname: '/complete-profile', params: { returnTo: 'continue' } } },
        ]),
      );
    } finally {
      screen.unmount();
    }
  });

  it.each([
    ['nothing missing', coachMeRaw(), null],
    ['a retired coach', coachMeRetiredRaw(), null],
    ['a stamp left on an account that no longer coaches', { coach: null }, null],
    ['a read that fails', null, { code: 'P0001', message: 'BOOM', details: '' }],
  ])('goes to the tabs: %s', async (_name, me, error) => {
    account(VERIFIED);
    signedIn({ coach: true }, me, error);
    const screen = run();
    try {
      await waitFor(() => expect(moves()).toEqual([TABS]));
    } finally {
      screen.unmount();
    }
  });

  it('reads nothing more for an ordinary guest', async () => {
    const getUser = account(VERIFIED);
    const from = jest.spyOn(supabase, 'from');
    from.mockClear();
    const rpc = signedIn({}, coachMeRaw({ missing: ['photo'] }));
    const screen = run();
    try {
      await waitFor(() => expect(moves()).toEqual([TABS]));
      expect(rpc).not.toHaveBeenCalled();
      expect(getUser).not.toHaveBeenCalled();
      expect(from).not.toHaveBeenCalled();
    } finally {
      screen.unmount();
    }
  });

  it('a slot tapped before signing in still comes first', async () => {
    account(VERIFIED);
    const rpc = signedIn({ coach: true }, { reservation_id: 'r1', price_iqd: 40000 });
    setPendingSlot(SLOT);
    const screen = run();
    try {
      await waitFor(() => expect(replaces()).toHaveLength(1));
      expect(rpc.mock.calls.map((c) => c[0])).not.toContain('coach_me');
    } finally {
      screen.unmount();
    }
  });
});
