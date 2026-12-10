begin;

create table if not exists public.sprungwerk_accuracy_attempts (
  attempt_id uuid primary key,
  account_id uuid not null references auth.users(id) on delete cascade,
  mode text not null check (mode in ('solo', 'versus')),
  size text not null check (size in ('small', 'medium', 'large', 'extra')),
  map_id text not null,
  started_at timestamptz not null default clock_timestamp(),
  first_try boolean not null,
  finished_at timestamptz,
  extra_jumps integer check (extra_jumps >= 0)
);

alter table public.sprungwerk_accuracy_attempts enable row level security;
revoke all on public.sprungwerk_accuracy_attempts from public, anon, authenticated;
create index if not exists sprungwerk_accuracy_seen
  on public.sprungwerk_accuracy_attempts (account_id, mode, map_id, started_at desc);
create index if not exists sprungwerk_accuracy_completed
  on public.sprungwerk_accuracy_attempts (account_id, finished_at) where finished_at is not null;

create or replace function public.sprungwerk_accuracy_start(
  p_attempt uuid, p_account uuid, p_mode text, p_size text, p_map text
) returns boolean language plpgsql set search_path = '' as $$
declare
  v_now timestamptz;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_account::text || ':' || p_mode || ':' || p_map, 0));
  v_now := clock_timestamp();
  insert into public.sprungwerk_accuracy_attempts (attempt_id, account_id, mode, size, map_id, started_at, first_try)
  values (p_attempt, p_account, p_mode, p_size, p_map, v_now, not exists (
    select 1 from public.sprungwerk_accuracy_attempts
    where account_id = p_account and mode = p_mode and map_id = p_map
      and started_at > v_now - interval '720 hours'
  )) on conflict (attempt_id) do nothing;
  return true;
end;
$$;

create or replace function public.sprungwerk_accuracy_finish(p_attempt uuid, p_extra integer)
returns boolean language sql set search_path = '' as $$
  update public.sprungwerk_accuracy_attempts
  set finished_at = clock_timestamp(), extra_jumps = p_extra
  where attempt_id = p_attempt and finished_at is null
  returning true;
$$;

create or replace function public.sprungwerk_accuracy_history(p_account uuid)
returns jsonb language sql stable set search_path = '' as $$
  select coalesce(jsonb_agg(to_jsonb(daily) order by day, mode, size), '[]'::jsonb)
  from (
    select (finished_at at time zone 'Europe/Berlin')::date as day, mode, size,
      count(*) as runs, sum(extra_jumps) as total,
      count(*) filter (where first_try) as first_runs,
      coalesce(sum(extra_jumps) filter (where first_try), 0) as first_total
    from public.sprungwerk_accuracy_attempts
    where account_id = p_account and finished_at is not null
    group by 1, 2, 3
  ) daily;
$$;

revoke all on function public.sprungwerk_accuracy_start(uuid,uuid,text,text,text),
  public.sprungwerk_accuracy_finish(uuid,integer), public.sprungwerk_accuracy_history(uuid) from public, anon, authenticated;
grant execute on function public.sprungwerk_accuracy_start(uuid,uuid,text,text,text),
  public.sprungwerk_accuracy_finish(uuid,integer), public.sprungwerk_accuracy_history(uuid) to service_role;
notify pgrst, 'reload schema';
commit;
