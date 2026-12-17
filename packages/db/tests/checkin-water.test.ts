/**
 * 0454 checkin_water — every padel booking includes water bottles (Majed,
 * 2026-12-07: "do NOT deduct stock when the reservation is merely created or
 * when the start time simply arrives; only deduct 4 water bottles
 * automatically once the reservation time arrives AND the padel court
 * confirms the players have actually arrived").
 *
 *   1. A booking that started but nobody marked arrived: nothing taken.
 *   2. Marked arrived after its start: the sweep takes 4 from the café store
 *      (movement checkin_water, reason reservation:<id>), once.
 *   3. Marked arrived BEFORE its start: nothing until the start has passed.
 *   4. A branch with no water item set: nothing taken.
 *   5. set_checkin_water: manager or owner, an item of the branch, 1..24.
 *
 * ONE rolled-back psql transaction: nothing it plants outlives it.
 */
import { describe, it, expect } from 'vitest';
import { docker, psql } from './psql-scenario';
import { SEED_STAFF_IDS, VENUE_A_ID } from './helpers';

const AS = (who: string) =>
  `select set_config('request.jwt.claims', json_build_object('sub', '${who}', 'role', 'authenticated')::text, true);`;
const AS_NOBODY = `select set_config('request.jwt.claims', '', true);`;
const booking = (k: string, startsIn: string) => `
with x as (insert into courts (name_en, name_ar, venue_id, is_active) values ('C0454 ${k}', 'C0454 ${k}', '${VENUE_A_ID}', false)
  returning id) insert into v select 'court_${k}', id from x;
with x as (insert into reservations (court_id, kind, status, start_at, end_at, source, price_iqd, guest_name, venue_id)
  values ((select val from v where k='court_${k}'), 'booking', 'confirmed', now() + interval '${startsIn}', now() + interval '${startsIn}' + interval '1 hour',
          'desk', 40000, 'Guest 0454 ${k}', '${VENUE_A_ID}')
  returning id) insert into v select '${k}', id from x;`;
const taken = (k: string) =>
  `coalesce((select -sum(qty_delta) from stock_movements where movement_type = 'checkin_water'
               and reason_code = 'reservation:' || (select val from v where k='${k}')::text), 0)`;

const SCENARIO = `begin;
set client_min_messages = warning;
create temp table v (k text primary key, val uuid);
${AS_NOBODY}
with x as (insert into ingredients (name_en, name_ar, unit, venue_id) values ('Water 0454', 'ماء 0454', 'pc', '${VENUE_A_ID}') returning id)
  insert into v select 'water', id from x;
insert into stock_batches (ingredient_id, qty_received, qty_remaining, unit_cost_iqd, venue_id, location)
values ((select val from v where k='water'), 100, 100, 250, '${VENUE_A_ID}', 'cafe');
${booking('started_no_checkin', "-20 minutes")}
${booking('started_checked', "-10 minutes")}
${booking('early_checkin', "2 hours")}
-- 5. the setter
${AS(SEED_STAFF_IDS.cashier)}
create temp table res (k text, val text);
do $blk$ begin
  begin perform app.set_checkin_water('${VENUE_A_ID}', (select val from v where k='water'), 4); insert into res values ('cashier', 'passed');
  exception when others then insert into res values ('cashier', sqlerrm); end;
end $blk$;
${AS(SEED_STAFF_IDS.manager)}
do $blk$ begin
  begin perform app.set_checkin_water('${VENUE_A_ID}', (select val from v where k='water'), 0); insert into res values ('qty0', 'passed');
  exception when others then insert into res values ('qty0', sqlerrm); end;
  begin perform app.set_checkin_water('${VENUE_A_ID}', gen_random_uuid(), 4); insert into res values ('foreign', 'passed');
  exception when others then insert into res values ('foreign', sqlerrm); end;
end $blk$;
select 'set_refusals', (select val from res where k='cashier') = 'FORBIDDEN'
   and (select val from res where k='qty0') = 'INVALID_QTY'
   and (select val from res where k='foreign') = 'INGREDIENT_NOT_FOUND';
-- 4. no item set yet: an arrival takes nothing
update venue_settings set checkin_water_ingredient_id = null where venue_id = '${VENUE_A_ID}';
${AS(SEED_STAFF_IDS.owner)}
select app.mark_reservation((select val from v where k='started_checked'), 'arrived');
select app.mark_reservation((select val from v where k='early_checkin'), 'arrived');
${AS_NOBODY}
select 'arrived_stamped', (select arrived_at is not null from reservations where id = (select val from v where k='started_checked'));
select app.checkin_water_sweep();
select 'no_item_nothing', ${taken('started_checked')} = 0;
${AS(SEED_STAFF_IDS.manager)}
select app.set_checkin_water('${VENUE_A_ID}', (select val from v where k='water'), 4);
${AS_NOBODY}
-- 2. + 1. + 3.
select app.checkin_water_sweep();
select 'checked_takes_4', ${taken('started_checked')} = 4;
select 'from_cafe', (select bool_and(location = 'cafe') from stock_movements where movement_type = 'checkin_water'
                       and reason_code = 'reservation:' || (select val from v where k='started_checked')::text);
select 'stamped', (select water_deducted_at is not null from reservations where id = (select val from v where k='started_checked'));
select 'not_checked_in_nothing', ${taken('started_no_checkin')} = 0;
select 'early_waits', ${taken('early_checkin')} = 0;
select app.checkin_water_sweep();
select 'once', ${taken('started_checked')} = 4;
select 'batch_left', (select qty_remaining = 96 from stock_batches where ingredient_id = (select val from v where k='water'));
-- 3. the early booking's start passes: now it is taken
update reservations set start_at = now() - interval '1 minute', end_at = now() + interval '59 minutes'
 where id = (select val from v where k='early_checkin');
select app.checkin_water_sweep();
select 'early_after_start', ${taken('early_checkin')} = 4;
rollback;`;

describe.skipIf(!docker)('0454 water on check-in', () => {
  it('takes the water only after the start AND the check-in, once, from the café store', () => {
    const rows = Object.fromEntries(
      psql(SCENARIO)
        .split('\n')
        .filter((l) => l.includes('|'))
        .map((l) => l.split('|') as [string, string]),
    );
    expect(rows).toEqual({
      set_refusals: 't',
      arrived_stamped: 't',
      no_item_nothing: 't',
      checked_takes_4: 't',
      from_cafe: 't',
      stamped: 't',
      not_checked_in_nothing: 't',
      early_waits: 't',
      once: 't',
      batch_left: 't',
      early_after_start: 't',
    });
  });
});
