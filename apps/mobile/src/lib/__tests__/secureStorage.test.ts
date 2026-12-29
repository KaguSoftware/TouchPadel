import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CHUNK_SIZE } from '../chunk';

/** A keychain where every call takes a turn of the event loop, as the real one does. */
const keychain = vi.hoisted(() => ({ data: new Map<string, string>(), failNext: false }));
vi.mock('expo-secure-store', () => {
  const later = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
  return {
    getItemAsync: async (k: string) => {
      await later();
      if (keychain.failNext) {
        keychain.failNext = false;
        throw new Error('keychain busy');
      }
      return keychain.data.get(k) ?? null;
    },
    setItemAsync: async (k: string, v: string) => {
      await later();
      keychain.data.set(k, v);
    },
    deleteItemAsync: async (k: string) => {
      await later();
      keychain.data.delete(k);
    },
  };
});

const { chunkedSecureStore } = await import('../secureStorage');

const KEY = 'sb-session';
const session = (letter: string, chunks: number) => letter.repeat(CHUNK_SIZE * chunks - 7);

beforeEach(() => {
  keychain.data.clear();
  keychain.failNext = false;
});

describe('chunkedSecureStore', () => {
  it('reads back what it wrote, and leaves nothing behind when it shrinks or goes', async () => {
    await chunkedSecureStore.setItem(KEY, session('a', 3));
    expect(await chunkedSecureStore.getItem(KEY)).toBe(session('a', 3));
    await chunkedSecureStore.setItem(KEY, 'short');
    expect([...keychain.data]).toEqual([[KEY, 'short']]);
    await chunkedSecureStore.removeItem(KEY);
    expect(keychain.data.size).toBe(0);
  });

  it('a read during a token refresh never loses the session', async () => {
    const before = session('a', 3);
    const after = session('b', 3);
    await chunkedSecureStore.setItem(KEY, before);

    // The requests of a screen coming back to the front, around one refresh's write.
    const reads = [chunkedSecureStore.getItem(KEY)];
    const write = chunkedSecureStore.setItem(KEY, after);
    for (let i = 0; i < 6; i += 1) {
      reads.push(chunkedSecureStore.getItem(KEY));
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    await write;

    expect(await Promise.all(reads)).toEqual([before, ...Array<string>(6).fill(after)]);
    expect(await chunkedSecureStore.getItem(KEY)).toBe(after);
  });

  it('a failed call does not hold up the next one', async () => {
    await chunkedSecureStore.setItem(KEY, 'v1');
    keychain.failNext = true;
    const failed = chunkedSecureStore.getItem(KEY);
    const next = chunkedSecureStore.getItem(KEY);
    await expect(failed).rejects.toThrow('keychain busy');
    expect(await next).toBe('v1');
  });

  it('a really torn value still reads as absent and is cleaned up', async () => {
    await chunkedSecureStore.setItem(KEY, session('a', 2));
    keychain.data.delete(`${KEY}.1`);
    expect(await chunkedSecureStore.getItem(KEY)).toBeNull();
    expect(keychain.data.size).toBe(0);
  });
});
