begin;
create table if not exists public.sprungwerk_solo_times (
  map_id text not null,
  account_id uuid not null,
  display_name text not null,
  time_ms integer not null check (time_ms > 0),
  primary key (map_id, account_id)
);
create index if not exists sprungwerk_solo_top_times on public.sprungwerk_solo_times (map_id, time_ms, account_id);
alter table public.sprungwerk_solo_times enable row level security;
revoke all on public.sprungwerk_solo_times from anon, authenticated;
grant select, insert, update on public.sprungwerk_solo_times to service_role;

create or replace function public.sprungwerk_submit_solo(p_account uuid, p_name text, p_map_id text, p_time_ms integer)
returns integer language sql set search_path = '' as $$
  insert into public.sprungwerk_solo_times as board (map_id, account_id, display_name, time_ms)
  values (p_map_id, p_account, coalesce(nullif(left(trim(p_name), 24), ''), 'Player'), p_time_ms)
  on conflict (map_id, account_id) do update
    set time_ms = least(board.time_ms, excluded.time_ms), display_name = excluded.display_name
  returning time_ms;
$$;
revoke all on function public.sprungwerk_submit_solo(uuid, text, text, integer) from public, anon, authenticated;
grant execute on function public.sprungwerk_submit_solo(uuid, text, text, integer) to service_role;
create index if not exists sprungwerk_solo_account on public.sprungwerk_solo_times (account_id);
create or replace function public.sprungwerk_solo_first_places(p_account uuid)
returns integer language sql stable set search_path = '' as $$
  select count(*)::integer
  from public.sprungwerk_solo_times as own
  where own.account_id = p_account
    and not exists (
      select 1 from public.sprungwerk_solo_times as other
      where other.map_id = own.map_id
        and (other.time_ms, other.account_id) < (own.time_ms, own.account_id)
    );
$$;
revoke all on function public.sprungwerk_solo_first_places(uuid) from public, anon, authenticated;
grant execute on function public.sprungwerk_solo_first_places(uuid) to service_role;
commit;
