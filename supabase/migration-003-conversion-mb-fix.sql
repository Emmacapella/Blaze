-- SUPERSEDED by migration-004-tokens.sql (25 Nov 2026): the anchor was
-- reverted to 1,000 pts = 0.5 USDT = 3,072 MB with the token model.
-- Run migration-004 instead.

-- Conversion correction (Emmanuel, 25 Nov 2026): BOTH sides of the old anchor
-- were 100x too generous. Correct anchor: 1,000 points = 0.005 USDT = 30.72 MB
-- (1 USDT = 200,000 points = 6,144 MB). Check: 880 points = 0.0044 USDT = 27.03 MB.
-- Safe to run more than once (plain UPDATE).
update public.admin_settings
set value = '{"points": 1000, "usdt": 0.005, "mb": 30.72}'::jsonb, updated_at = now()
where key = 'conversion';
