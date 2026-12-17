-- ===========================================================================
-- 0453 — the movement type for the water a padel booking includes (Majed,
-- 2026-12-07: "every padel reservation includes 4 water bottles"). An enum
-- value is its own migration, strictly before the file that uses it (0143,
-- 0155): 0454 writes it.
-- ===========================================================================
set lock_timeout = '3s';
set statement_timeout = '60s';

alter type movement_type add value if not exists 'checkin_water';
