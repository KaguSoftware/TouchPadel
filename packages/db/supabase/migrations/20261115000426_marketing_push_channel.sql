-- ===========================================================================
-- 0426 marketing_push_channel — a campaign can go out as an app notification.
--
-- Enum widening is its own file, landing strictly before the file that uses
-- the value (packages/db/CLAUDE.md; precedents 0143, 0155). 0427 (deal_ideas)
-- is the first to write a 'push' campaign.
-- ===========================================================================

set lock_timeout = '3s';
set statement_timeout = '60s';

alter type marketing_channel add value if not exists 'push';
