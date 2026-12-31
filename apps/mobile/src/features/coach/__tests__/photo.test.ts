import { describe, expect, it, vi } from 'vitest';
import { COACH_PHOTO_BUCKET, uploadCoachPhoto, type CoachPhotoDeps } from '../photo';

const UUID = '0f0f0f0f-0f0f-4f0f-8f0f-0f0f0f0f0f0f';

function deps(error: unknown = null, uuid = UUID) {
  const upload = vi.fn(async () => ({ error }));
  const from = vi.fn(() => ({ upload }));
  return {
    upload,
    from,
    deps: {
      client: { storage: { from } } as unknown as CoachPhotoDeps['client'],
      fetch: async () => ({ arrayBuffer: async () => new ArrayBuffer(4) }),
      uuid: () => uuid,
    },
  };
}

describe('uploadCoachPhoto (0460, R43)', () => {
  it('puts the photo in a fresh coaches/<uuid>/ folder and answers its path', async () => {
    const d = deps();
    await expect(uploadCoachPhoto('file:///p.jpg', d.deps)).resolves.toBe(
      `coaches/${UUID}/photo.jpg`,
    );
    expect(d.from).toHaveBeenCalledWith(COACH_PHOTO_BUCKET);
    expect(d.upload).toHaveBeenCalledWith(`coaches/${UUID}/photo.jpg`, expect.any(ArrayBuffer), {
      contentType: 'image/jpeg',
      upsert: false,
    });
  });

  it('throws a storage refusal as it came, and never uploads to a path the server would refuse', async () => {
    const refused = { message: 'new row violates row-level security policy' };
    await expect(uploadCoachPhoto('f', deps(refused).deps)).rejects.toBe(refused);
    const bad = deps(null, 'not-a-uuid');
    await expect(uploadCoachPhoto('f', bad.deps)).rejects.toThrow('COACH_PHOTO_PATH_INVALID');
    expect(bad.upload).not.toHaveBeenCalled();
  });
});
