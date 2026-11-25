-- Conversion correction (Emmanuel, 25 Nov 2026): the MB side of the anchor
-- was 100x too generous. 1,000 points = 0.5 USDT = 30.72 MB (not 3,072 MB).
-- Check: 880 points = 27.03 MB.
update public.admin_settings
set value = '{"points": 1000, "usdt": 0.5, "mb": 30.72}'::jsonb, updated_at = now()
where key = 'conversion';
