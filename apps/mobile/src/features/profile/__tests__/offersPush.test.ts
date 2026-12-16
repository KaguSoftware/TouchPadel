import { describe, expect, it, vi } from 'vitest';
import { offersOnNotice, parseOffersPush, shouldAskOffers, type OffersPush } from '../offersPush';
import { fetchOffersPush, setOffersPush } from '../api';

/**
 * Deal notifications (0427; App Store 4.5.4): off by default, asked once on Points & rewards,
 * switched in Settings. What these pin: the question shows only to an account whose answer is
 * read and was never given; a yes that the phone cannot deliver says so; and the two calls'
 * shapes, including a server without 0427 reading as "not known", never as an error.
 */
const NEVER: OffersPush = { on: false, at: null, askedAt: null };
const ANSWERED: OffersPush = { on: false, at: '2026-11-15T10:00:00Z', askedAt: '2026-11-15T10:00:00Z' };

describe('parseOffersPush', () => {
  it('reads the row or the RPC answer by the same names', () => {
    expect(
      parseOffersPush({
        offers_push: true,
        offers_push_at: '2026-11-15T10:00:00Z',
        offers_push_asked_at: '2026-11-14T09:00:00Z',
      }),
    ).toEqual({ on: true, at: '2026-11-15T10:00:00Z', askedAt: '2026-11-14T09:00:00Z' });
  });

  it('a default row is off and never asked; anything that is not an object is not known', () => {
    expect(parseOffersPush({ offers_push: false, offers_push_at: null, offers_push_asked_at: null })).toEqual(NEVER);
    expect(parseOffersPush({ offers_push: 'yes' })).toEqual(NEVER);
    expect(parseOffersPush(null)).toBeNull();
    expect(parseOffersPush('x')).toBeNull();
  });
});

describe('shouldAskOffers', () => {
  it('asks an account that never answered', () => {
    expect(shouldAskOffers({ member: true, prefs: NEVER })).toBe(true);
  });

  it('never asks again once answered, yes or no', () => {
    expect(shouldAskOffers({ member: true, prefs: ANSWERED })).toBe(false);
    expect(shouldAskOffers({ member: true, prefs: { ...ANSWERED, on: true } })).toBe(false);
  });

  it('asks nothing before the answer is read, on a server without it, or without an account', () => {
    expect(shouldAskOffers({ member: true, prefs: undefined })).toBe(false);
    expect(shouldAskOffers({ member: true, prefs: null })).toBe(false);
    expect(shouldAskOffers({ member: false, prefs: NEVER })).toBe(false);
  });
});

describe('offersOnNotice', () => {
  it('says nothing after a registered token, and says why a deal cannot arrive otherwise', () => {
    expect(offersOnNotice('registered')).toBeNull();
    expect(offersOnNotice('denied')).toBe('denied');
    expect(offersOnNotice('unavailable')).toBe('unavailable');
    expect(offersOnNotice('failed')).toBe('error');
  });
});

function client(opts: { user?: string | null; select?: { data: unknown; error: unknown }; rpc?: { data: unknown; error: unknown } }) {
  const query = {
    select: vi.fn(() => query),
    eq: vi.fn(() => query),
    maybeSingle: vi.fn(() => Promise.resolve(opts.select ?? { data: null, error: null })),
  };
  const rpc = vi.fn(() => Promise.resolve(opts.rpc ?? { data: null, error: null }));
  const app = { rpc };
  return {
    auth: { getUser: () => Promise.resolve({ data: { user: opts.user ? { id: opts.user } : null } }) },
    from: vi.fn(() => query),
    schema: vi.fn(() => app),
    query,
    app,
  };
}

describe('the calls', () => {
  it('reads the three columns of the own row', async () => {
    const c = client({
      user: 'u-1',
      select: { data: { offers_push: false, offers_push_at: null, offers_push_asked_at: null }, error: null },
    });
    expect(await fetchOffersPush(c as never)).toEqual(NEVER);
    expect(c.from).toHaveBeenCalledWith('profiles');
    expect(c.query.select).toHaveBeenCalledWith('offers_push, offers_push_at, offers_push_asked_at');
    expect(c.query.eq).toHaveBeenCalledWith('id', 'u-1');
  });

  it('a server without 0427 is not known; no session reads nothing; another fault is thrown', async () => {
    expect(await fetchOffersPush(client({ user: 'u-1', select: { data: null, error: { code: '42703' } } }) as never)).toBeNull();
    expect(await fetchOffersPush(client({ user: 'u-1', select: { data: null, error: { code: '42501' } } }) as never)).toBeNull();
    expect(await fetchOffersPush(client({ user: null }) as never)).toBeNull();
    await expect(
      fetchOffersPush(client({ user: 'u-1', select: { data: null, error: { code: 'XX000' } } }) as never),
    ).rejects.toEqual({ code: 'XX000' });
  });

  it('set_offers_push sends p_on on the app schema and answers the parsed row', async () => {
    const c = client({
      rpc: {
        data: { offers_push: true, offers_push_at: '2026-11-15T10:00:00Z', offers_push_asked_at: '2026-11-15T10:00:00Z' },
        error: null,
      },
    });
    expect(await setOffersPush(c as never, true)).toEqual({
      on: true,
      at: '2026-11-15T10:00:00Z',
      askedAt: '2026-11-15T10:00:00Z',
    });
    expect(c.schema).toHaveBeenCalledWith('app');
    expect(c.app.rpc).toHaveBeenCalledWith('set_offers_push', { p_on: true });
  });

  it('a refusal is thrown as it came', async () => {
    const refusal = { message: 'ACCOUNT_REQUIRED', code: 'P0001' };
    await expect(setOffersPush(client({ rpc: { data: null, error: refusal } }) as never, false)).rejects.toBe(refusal);
  });
});
