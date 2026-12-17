-- ===========================================================================
-- 0455 — a third way an order reaches the guest: takeaway, packed to go
-- (Majed, 2026-12-07: "Currently there are 2 options (self-service pickup and
-- deliver to table). Add a 3rd option for Takeaway / Packaged Delivery").
-- An enum value is its own migration, strictly before the file that uses it
-- (0143, 0155): 0456 accepts it in till_add_items and order_set_delivery.
-- ===========================================================================
set lock_timeout = '3s';
set statement_timeout = '60s';

alter type order_service add value if not exists 'takeaway';
