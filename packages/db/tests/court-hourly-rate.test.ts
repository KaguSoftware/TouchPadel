/**
 * 0452 court_hourly_rate — a court's price is set in one place (Majed,
 * 2026-12-07: a 3-hour desk booking was refused "no price" while Settings
 * said the price was set).
 *
 *   1. upsert_rate_rule sets the rule's one hourly price from {"60": x}.
 *   2. price_slot prices ANY length from it: 180 minutes = 3 × the hourly
 *      price, a length no row was ever written for (105) too.
 *   3. rate_rule_prices is derived: the rule's rows follow the hourly price,
 *      and a length a court starts selling gets its row.
 *   4. A map without "60" sets the hourly price from its cheapest hour.
 *   5. extend_reservation from 2 h to 3 h prices instead of NO_RATE.
 *
 * ONE rolled-back psql transaction: nothing it plants outlives it.
 */
import { describe, it, expect } from 'vitest';
import { docker, psql } from './psql-scenario';
import { SEED_STAFF_IDS } from './helpers';

const COURT = 'f1f70000-0000-4000-8000-00000000c001';

const SCENARIO = `begin;
set client_min_messages = warning;
create temp table v (k text primary key, val text);
select set_config('request.jwt.claims', json_build_object('sub', '${SEED_STAFF_IDS.owner}', 'role', 'authenticated')::text, true);
insert into v select 'rule', app.upsert_rate_rule('T0452', array[0,1,2,3,4,5,6], '00:00', '23:59', '{"60": 20000}'::jsonb,
  null, '${COURT}'::uuid, 9999)::text;
select 'hourly', hourly_price_iqd = 20000 from rate_rules where id = (select val::uuid from v where k='rule');
select 'p180', price_iqd = 60000 and rule_id = (select val::uuid from v where k='rule')
  from app.price_slot('${COURT}', date_trunc('day', now()) + interval '2 days 12 hours', 180);
select 'p105', price_iqd = 35000 from app.price_slot('${COURT}', date_trunc('day', now()) + interval '2 days 12 hours', 105);
select 'derived', (select price_iqd from rate_rule_prices where rule_id = (select val::uuid from v where k='rule') and duration_min = 180) = 60000;
update courts set duration_options = '{60,75,120}' where id = '${COURT}';
select 'court_length', (select price_iqd from rate_rule_prices where rule_id = (select val::uuid from v where k='rule') and duration_min = 75) = 25000;
select app.upsert_rate_rule('T0452', array[0,1,2,3,4,5,6], '00:00', '23:59', '{"90": 36000, "120": 50000}'::jsonb,
  (select val::uuid from v where k='rule'), '${COURT}'::uuid, 9999);
select 'cheapest_hour', hourly_price_iqd = 24000 from rate_rules where id = (select val::uuid from v where k='rule');
select 'rows_follow', (select price_iqd from rate_rule_prices where rule_id = (select val::uuid from v where k='rule') and duration_min = 60) = 24000;
select set_config('request.jwt.claims', '', true);
with x as (insert into reservations (court_id, kind, status, start_at, end_at, source, price_iqd, rate_rule_id, guest_name)
  values ('${COURT}', 'booking', 'confirmed', date_trunc('day', now()) + interval '3 days 10 hours',
          date_trunc('day', now()) + interval '3 days 12 hours', 'desk', 48000, (select val::uuid from v where k='rule'), 'Guest 0452')
  returning id) insert into v select 'res', id::text from x;
select set_config('request.jwt.claims', json_build_object('sub', '${SEED_STAFF_IDS.owner}', 'role', 'authenticated')::text, true);
select app.extend_reservation((select val::uuid from v where k='res'), date_trunc('day', now()) + interval '3 days 13 hours', 'guest asked for a third hour');
select 'extend_3h', price_iqd = 72000 from reservations where id = (select val::uuid from v where k='res');
rollback;`;

describe.skipIf(!docker)('0452 court hourly rate', () => {
  it('one hourly price prices every length, the rows follow it, and a 3-hour extend prices', () => {
    const rows = Object.fromEntries(
      psql(SCENARIO)
        .split('\n')
        .filter((l) => l.includes('|'))
        .map((l) => l.split('|') as [string, string]),
    );
    expect(rows).toEqual({
      hourly: 't',
      p180: 't',
      p105: 't',
      derived: 't',
      court_length: 't',
      cheapest_hour: 't',
      rows_follow: 't',
      extend_3h: 't',
    });
  });
});
