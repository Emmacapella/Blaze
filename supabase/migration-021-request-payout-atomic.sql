-- migration-021: atomic payout requests (Security & Correctness Review C3).
--
-- The old /api/payouts/request flow read the balance, inserted the
-- payout_requests row, then inserted the points_ledger debit — three
-- separate calls with no lock. Parallel requests each saw the full
-- balance and each created a request + debit, overdrawing the account
-- (pointsSummary floors at 0, so the overdraft hid). A payout racing a
-- bet had the same flaw: bets take the per-user advisory lock inside
-- place_bet & friends, payouts never did.
--
-- request_payout() does all three steps in ONE transaction under the
-- SAME advisory lock key the wager functions use
-- (hashtextextended('wager-user:' || user, 0)), so payouts serialise
-- against payouts AND against bets for the same user. The balance maths
-- is copied verbatim from place_bet / pointsSummary (src/lib/accounts.ts):
-- available + due-pending + negative-consumed, floored at 0.
--
-- The route keeps all its validation/rate computation and calls this
-- function as the final step; if this migration has not run yet, the rpc
-- errors and the route fails safe (no payout is created).
--
-- Run AFTER migration-020. Safe to re-run (create or replace).

create or replace function public.request_payout(
  p_user uuid,
  p_method text,
  p_points int,
  p_value numeric,
  p_dest jsonb
) returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_avail bigint;
  v_id uuid := gen_random_uuid();
  v_kind text;
begin
  -- Same per-user lock as the wager functions: payout-vs-payout and
  -- payout-vs-bet races both serialise here.
  perform pg_advisory_xact_lock(hashtextextended('wager-user:' || p_user::text, 0));

  -- Same maths as pointsSummary() in src/lib/accounts.ts / place_bet.
  select greatest(0, coalesce(sum(case
      when status = 'consumed' and amount < 0 then amount
      when status = 'available' then amount
      when status = 'pending' and available_at is not null and available_at <= now() then amount
      else 0 end), 0))
    into v_avail from public.points_ledger where user_id = p_user;

  if p_points is null or p_points <= 0 or p_points > v_avail then
    raise exception 'payout_insufficient';
  end if;

  v_kind := case p_method
    when 'usdt' then 'convert_usdt'
    when 'data' then 'convert_data'
    else 'payout_naira'
  end;

  insert into public.payout_requests (id, user_id, method, amount_points, amount_value, destination, status)
    values (v_id, p_user, p_method, p_points, p_value, coalesce(p_dest, '{}'::jsonb), 'pending');

  insert into public.points_ledger (user_id, kind, amount, status, source_ref)
    values (p_user, v_kind, -p_points, 'consumed', v_id::text);

  return v_id;
end $$;

-- Service-role only, like the wager RPCs: the API route calls this with
-- the service key after its own Bearer-token identity + validation.
revoke execute on function public.request_payout(uuid, text, int, numeric, jsonb) from public, anon, authenticated;
grant execute on function public.request_payout(uuid, text, int, numeric, jsonb) to service_role;
