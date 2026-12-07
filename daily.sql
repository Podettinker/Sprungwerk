begin;
create table if not exists public.sprungwerk_daily_times (
  day date not null,
  account_id uuid not null,
  display_name text not null,
  time_ms integer not null check (time_ms > 0),
  primary key (day, account_id)
);
alter table public.sprungwerk_daily_times enable row level security;
revoke all on public.sprungwerk_daily_times from anon, authenticated;
grant select, insert, update on public.sprungwerk_daily_times to service_role;

create or replace function public.sprungwerk_submit_daily(p_account uuid, p_name text, p_day date, p_time_ms integer)
returns integer language sql set search_path = '' as $$
  insert into public.sprungwerk_daily_times as board (day, account_id, display_name, time_ms)
  values (p_day, p_account, coalesce(nullif(left(trim(p_name), 24), ''), 'Spieler'), p_time_ms)
  on conflict (day, account_id) do update
    set time_ms = least(board.time_ms, excluded.time_ms), display_name = excluded.display_name
  returning time_ms;
$$;
revoke all on function public.sprungwerk_submit_daily(uuid, text, date, integer) from public, anon, authenticated;
grant execute on function public.sprungwerk_submit_daily(uuid, text, date, integer) to service_role;
commit;
