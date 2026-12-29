import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';

/**
 * The till is shared: a role lookup still on its way when the person signs out must not put them
 * back on the screen, and must never land on the person who signed in after them.
 */
type Listener = (event: string, session: unknown) => void;
type Lookup = { uid: string; answer: (name: string) => void };

const auth = vi.hoisted(() => ({
  listener: null as Listener | null,
  session: null as unknown,
  lookups: [] as Lookup[],
}));

vi.mock('./supabase', () => ({
  supabaseUrl: 'https://example.supabase.co',
  supabaseAnonKey: 'anon',
  supabase: {
    auth: {
      getSession: () => Promise.resolve({ data: { session: auth.session } }),
      onAuthStateChange: (fn: Listener) => {
        auth.listener = fn;
        return { data: { subscription: { unsubscribe: () => {} } } };
      },
    },
    realtime: { setAuth: () => Promise.resolve() },
    removeAllChannels: () => Promise.resolve([]),
    from: () => ({
      select: () => ({
        eq: (_column: string, uid: string) => ({
          maybeSingle: () =>
            new Promise((resolve) => {
              auth.lookups.push({
                uid,
                answer: (display_name) =>
                  resolve({
                    data: { id: uid, display_name, role: 'cashier', is_active: true, extra_roles: [], blocked_areas: [] },
                    error: null,
                  }),
              });
            }),
        }),
      }),
    }),
  },
}));
vi.mock('./mutate', () => ({ setMutateStaffId: () => {} }));
vi.mock('./useActivityPing', () => ({ sendSignedOutPing: () => Promise.resolve() }));

const { AuthProvider, useAuth } = await import('./auth');

const session = (uid: string) => ({ access_token: `jwt-${uid}`, user: { id: uid } });
const emit = (event: string, next: unknown) => act(async () => auth.listener!(event, next));

async function signedOutTill() {
  const { result } = renderHook(() => useAuth(), { wrapper: AuthProvider });
  await waitFor(() => expect(result.current.loading).toBe(false));
  return result;
}

beforeEach(() => {
  auth.session = null;
  auth.lookups = [];
});

describe('AuthProvider on a shared till', () => {
  it('signs a person in once their role is known', async () => {
    const till = await signedOutTill();
    await emit('SIGNED_IN', session('sara'));
    expect(till.current.session).toBeNull();
    await act(async () => auth.lookups[0]!.answer('Sara'));
    expect(till.current.staff?.displayName).toBe('Sara');
    expect(till.current.session?.user.id).toBe('sara');
  });

  it('a lookup that answers after sign-out changes nothing', async () => {
    const till = await signedOutTill();
    await emit('SIGNED_IN', session('sara'));
    await emit('SIGNED_OUT', null);
    await act(async () => auth.lookups[0]!.answer('Sara'));
    expect(till.current.staff).toBeNull();
    expect(till.current.session).toBeNull();
  });

  it('a late answer about the last person does not replace the next one', async () => {
    const till = await signedOutTill();
    await emit('SIGNED_IN', session('sara'));
    await emit('SIGNED_OUT', null);
    await emit('SIGNED_IN', session('omar'));
    await act(async () => auth.lookups[1]!.answer('Omar'));
    await act(async () => auth.lookups[0]!.answer('Sara'));
    expect(till.current.staff?.displayName).toBe('Omar');
    expect(till.current.session?.user.id).toBe('omar');
  });
});
