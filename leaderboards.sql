begin;
create index if not exists sprungwerk_daily_top_times
  on public.sprungwerk_daily_times (day, time_ms, account_id);

create or replace function public.sprungwerk_run_places(
  p_account uuid, p_time_ms integer, p_map_id text, p_day date
)
returns jsonb language sql stable set search_path = '' as $$
  with scores as (
    select account_id, time_ms from public.sprungwerk_solo_times where map_id = p_map_id
    union all
    select account_id, time_ms from public.sprungwerk_daily_times where p_map_id is null and day = p_day
  ), best as (
    select time_ms from scores where account_id = p_account
  )
  select jsonb_build_object(
    'place', 1 + count(*) filter (where (scores.time_ms, scores.account_id) < (p_time_ms, p_account)),
    'bestPlace', 1 + count(*) filter (where (scores.time_ms, scores.account_id) < (best.time_ms, p_account))
  )
  from scores cross join best
  where scores.account_id <> p_account;
$$;

create or replace function public.sprungwerk_first_place_leaderboard(p_mode text)
returns table (display_name text, first_places integer)
language sql stable set search_path = '' as $$
  with solo_winners as (
    select distinct on (map_id) account_id, display_name
    from public.sprungwerk_solo_times
    where p_mode = 'solo'
    order by map_id, time_ms, account_id
  ), daily_winners as (
    select distinct on (day) account_id, display_name
    from public.sprungwerk_daily_times
    where p_mode = 'daily'
    order by day, time_ms, account_id
  ), winners as (
    select * from solo_winners
    union all
    select * from daily_winners
  )
  select max(display_name), count(*)::integer
  from winners
  group by account_id
  order by count(*) desc, max(display_name) asc, account_id asc
  limit 100;
$$;

revoke all on function public.sprungwerk_run_places(uuid, integer, text, date),
  public.sprungwerk_first_place_leaderboard(text) from public, anon, authenticated;
grant execute on function public.sprungwerk_run_places(uuid, integer, text, date),
  public.sprungwerk_first_place_leaderboard(text) to service_role;
notify pgrst, 'reload schema';
commit;
