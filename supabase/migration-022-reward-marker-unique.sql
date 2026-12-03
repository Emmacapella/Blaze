-- Migration 022 — Reward claim markers: unique index (Security review H5,
-- 3 Dec 2026, Part 20).
--
-- THE BUG: daily-streak and mission claims are tokens_ledger rows marked
-- by source_ref ("daily:<UTC date>", "mission:<id>:<UTC date>"). The claim
-- routes check for an existing marker and then insert — but tokens_ledger
-- has NO unique index on source_ref, so two parallel claims can both pass
-- the check and both credit. This migration makes the database itself the
-- guard: a UNIQUE partial index on (user_id, source_ref) covering only the
-- reward markers, so game/ad token rows (whose source_ref is a score id or
-- similar) are completely unaffected.
--
-- STEP 1 must run before the index: any existing duplicate marker rows
-- would make CREATE UNIQUE INDEX fail, so duplicates are removed first,
-- keeping the EARLIEST row per (user_id, source_ref).
--
-- IMPORTANT — NO CLAWBACK: deleting a duplicate token row does not touch
-- points_ledger. If a duplicate token already converted, the points it
-- credited (points_ledger source_ref "token:<id>") STAY credited. Whether
-- to reverse those is a separate owner decision, deliberately not made
-- here.
--
-- PRE-FLIGHT (optional, run separately to list what step 1 will remove):
--   select user_id, source_ref, count(*) as rows, sum(amount) as tokens
--   from public.tokens_ledger
--   where source_ref like 'daily:%' or source_ref like 'mission:%'
--   group by user_id, source_ref having count(*) > 1
--   order by user_id, source_ref;
--
-- Safe to run more than once.

-- ---------- Step 1: remove duplicate reward markers (keep earliest) ----
delete from public.tokens_ledger t
using (
  select id,
         row_number() over (
           partition by user_id, source_ref
           order by created_at asc, id asc
         ) as rn
  from public.tokens_ledger
  where source_ref like 'daily:%'
     or source_ref like 'mission:%'
) d
where t.id = d.id
  and d.rn > 1;

-- ---------- Step 2: the unique guard ------------------------------------
create unique index if not exists tokens_ledger_reward_marker_key
  on public.tokens_ledger (user_id, source_ref)
  where source_ref like 'daily:%'
     or source_ref like 'mission:%';

-- VERIFY (optional, after running — must return 0 rows):
--   select user_id, source_ref, count(*)
--   from public.tokens_ledger
--   where source_ref like 'daily:%' or source_ref like 'mission:%'
--   group by user_id, source_ref having count(*) > 1;
