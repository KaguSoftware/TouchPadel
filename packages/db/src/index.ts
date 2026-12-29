/**
 * @touch/db — schema-first database package.
 *
 * The source of truth is `supabase/migrations/`. This module re-exports the
 * generated Database types (see src/types.gen.ts — regenerate with `pnpm db:types`).
 */
export type { Database, Json } from './types.gen';
