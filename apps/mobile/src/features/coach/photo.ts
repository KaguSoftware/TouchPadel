/**
 * The coach's own photo (0460): into a fresh folder of `menu-media/coaches/`
 * (R43), the one place the storage policy lets a coach upload, then
 * `coach_save_my_profile` names it. Picking is features/staff/photo.ts's
 * `pickAvatarPhoto` (the only file that may load the picker), so the photo is
 * already a re-encoded JPEG with no location in it.
 *
 * Nothing native loads with this module: it runs under vitest with the client
 * injected. A photo the save then refuses stays in its folder unclaimed; a
 * coach has no delete right on the bucket.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@touch/db';
import type * as AppClient from '../../lib/supabase';
import { COACH_PHOTO_RE } from '../coaching/logic';

type Client = SupabaseClient<Database>;

export const COACH_PHOTO_BUCKET = 'menu-media';
/** Longest side: the coach's page draws it the phone's full width. */
export const COACH_PHOTO_EDGE = 1200;

export interface CoachPhotoDeps {
  client: Client;
  fetch: (uri: string) => Promise<{ arrayBuffer: () => Promise<ArrayBuffer> }>;
  /** A fresh lower-case v4 uuid. */
  uuid: () => string;
}

function appDeps(): CoachPhotoDeps {
  /* eslint-disable @typescript-eslint/no-require-imports -- lazy on purpose, see the header */
  const { supabase } = require('../../lib/supabase') as typeof AppClient;
  const Crypto = require('expo-crypto') as { randomUUID: () => string };
  /* eslint-enable @typescript-eslint/no-require-imports */
  return {
    client: supabase,
    fetch: (uri) => fetch(uri),
    uuid: () => Crypto.randomUUID().toLowerCase(),
  };
}

/** Upload one picked photo; answers the path `coach_save_my_profile` takes as photo_path. */
export async function uploadCoachPhoto(
  photoUri: string,
  deps: CoachPhotoDeps = appDeps(),
): Promise<string> {
  const path = `coaches/${deps.uuid()}/photo.jpg`;
  if (!COACH_PHOTO_RE.test(path)) throw new Error('COACH_PHOTO_PATH_INVALID');
  const body = await (await deps.fetch(photoUri)).arrayBuffer();
  const { error } = await deps.client.storage
    .from(COACH_PHOTO_BUCKET)
    .upload(path, body, { contentType: 'image/jpeg', upsert: false });
  if (error) throw error;
  return path;
}
