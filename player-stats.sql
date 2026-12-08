begin;

create table if not exists public.sprungwerk_size_ratings (
  account_id uuid not null,
  size text not null check (size in ('small', 'medium', 'large', 'extra')),
  display_name text not null,
  rating integer not null default 1000,
  games integer not null default 0,
  primary key (size, account_id)
);

create table if not exists public.sprungwerk_size_matches (
  match_id uuid primary key,
  size text not null check (size in ('small', 'medium', 'large', 'extra')),
  winner_id uuid not null,
  loser_id uuid not null,
  points integer not null,
  winner_rating integer not null,
  loser_rating integer not null,
  played_at timestamptz not null default now()
);

alter table public.sprungwerk_size_ratings enable row level security;
alter table public.sprungwerk_size_matches enable row level security;
revoke all on public.sprungwerk_size_ratings, public.sprungwerk_size_matches from anon, authenticated;
grant select, insert, update on public.sprungwerk_size_ratings, public.sprungwerk_size_matches to service_role;

create or replace function public.sprungwerk_rate_size_match(
  p_match uuid, p_winner uuid, p_loser uuid, p_winner_name text, p_loser_name text, p_size text
) returns jsonb language plpgsql set search_path = '' as $$
declare
  winner_before integer;
  loser_before integer;
  change_points integer;
  saved public.sprungwerk_size_matches%rowtype;
begin
  if p_winner is null or p_loser is null or p_winner = p_loser then
    raise exception 'A match requires two different players';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_match::text, 0));
  select * into saved from public.sprungwerk_size_matches where match_id = p_match;
  if found and (saved.size, saved.winner_id, saved.loser_id) <> (p_size, p_winner, p_loser) then
    raise exception 'Conflicting match result';
  end if;
  if not found then
    insert into public.sprungwerk_size_ratings (size, account_id, display_name)
    select p_size, id, coalesce(nullif(left(trim(name), 24), ''), 'Player')
    from (values (p_winner, p_winner_name), (p_loser, p_loser_name)) as players(id, name)
    order by id on conflict (size, account_id) do nothing;

    perform account_id from public.sprungwerk_size_ratings
      where size = p_size and account_id in (p_winner, p_loser) order by account_id for update;
    select rating into winner_before from public.sprungwerk_size_ratings where size = p_size and account_id = p_winner;
    select rating into loser_before from public.sprungwerk_size_ratings where size = p_size and account_id = p_loser;
    change_points := greatest(1, round(32 / (1 + power(10::numeric, (winner_before - loser_before) / 400.0)))::integer);

    update public.sprungwerk_size_ratings set games = games + 1,
      rating = rating + case when account_id = p_winner then change_points else -change_points end,
      display_name = coalesce(nullif(left(trim(case when account_id = p_winner then p_winner_name else p_loser_name end), 24), ''), 'Player')
    where size = p_size and account_id in (p_winner, p_loser);

    insert into public.sprungwerk_size_matches (match_id,size,winner_id,loser_id,points,winner_rating,loser_rating,played_at) values
      (p_match, p_size, p_winner, p_loser, change_points, winner_before + change_points, loser_before - change_points, now())
    returning * into saved;
  end if;
  return jsonb_build_object('points', saved.points, 'winnerRating', saved.winner_rating, 'loserRating', saved.loser_rating);
end;
$$;

revoke all on function public.sprungwerk_rate_size_match(uuid, uuid, uuid, text, text, text) from public, anon, authenticated;
grant execute on function public.sprungwerk_rate_size_match(uuid, uuid, uuid, text, text, text) to service_role;

create index if not exists sprungwerk_size_top on public.sprungwerk_size_ratings (size, rating desc, account_id);
create index if not exists sprungwerk_size_winner on public.sprungwerk_size_matches (winner_id, size, played_at desc);
create index if not exists sprungwerk_size_loser on public.sprungwerk_size_matches (loser_id, size, played_at desc);

create or replace view public.sprungwerk_online_medals as
with thresholds(size, gold, silver, bronze) as (
  values ('small',3000,5000,8000), ('medium',4000,7000,10000),
         ('large',5000,8000,12000), ('extra',7000,11000,16000)
), times as (
  select account_id, display_name, split_part(map_id, '-', 2) as size, time_ms
  from public.sprungwerk_solo_times
  union all
  select account_id, display_name, 'large', time_ms from public.sprungwerk_daily_times
)
select account_id, max(display_name) as display_name,
  count(*) filter (where time_ms <= gold)::integer as gold,
  count(*) filter (where time_ms > gold and time_ms <= silver)::integer as silver,
  count(*) filter (where time_ms > silver and time_ms <= bronze)::integer as bronze
from times join thresholds using (size)
where time_ms <= bronze
group by account_id;

revoke all on public.sprungwerk_online_medals from public, anon, authenticated;
grant select on public.sprungwerk_online_medals to service_role;

create or replace function public.sprungwerk_medal_leaderboard()
returns setof public.sprungwerk_online_medals language sql stable set search_path = '' as $$
  select * from public.sprungwerk_online_medals
  order by gold desc, silver desc, bronze desc, display_name, account_id
  limit 100;
$$;

create or replace function public.sprungwerk_public_first_places(p_mode text)
returns table (account_id uuid, display_name text, first_places integer)
language sql stable set search_path = '' as $$
  with solo_winners as (
    select distinct on (map_id) account_id, display_name from public.sprungwerk_solo_times
    where p_mode = 'solo' order by map_id, time_ms, account_id
  ), daily_winners as (
    select distinct on (day) account_id, display_name from public.sprungwerk_daily_times
    where p_mode = 'daily' order by day, time_ms, account_id
  ), winners as (
    select * from solo_winners union all select * from daily_winners
  )
  select account_id, max(display_name), count(*)::integer
  from winners group by account_id order by count(*) desc, max(display_name), account_id limit 100;
$$;

create or replace function public.sprungwerk_player_elos(p_account uuid)
returns jsonb language sql stable set search_path = '' as $$
  select coalesce(jsonb_object_agg(size, jsonb_build_object('elo',rating,'games',games)), '{}'::jsonb)
  from public.sprungwerk_size_ratings where account_id = p_account;
$$;

create or replace function public.sprungwerk_public_player(p_account uuid)
returns jsonb language sql stable set search_path = '' as $$
with player as (
  select coalesce(
    (select max(display_name) from public.sprungwerk_size_ratings where account_id = p_account),
    (select max(display_name) from public.sprungwerk_solo_times where account_id = p_account),
    (select max(display_name) from public.sprungwerk_daily_times where account_id = p_account)
  ) as name
), maps as (
  select own.map_id from public.sprungwerk_solo_times own
  where own.account_id = p_account and not exists (
    select 1 from public.sprungwerk_solo_times other
    where other.map_id = own.map_id and (other.time_ms, other.account_id) < (own.time_ms, own.account_id)
  )
), daily as (
  select count(*) as wins from public.sprungwerk_daily_times own
  where own.account_id = p_account and not exists (
    select 1 from public.sprungwerk_daily_times other
    where other.day = own.day and (other.time_ms, other.account_id) < (own.time_ms, own.account_id)
  )
)
select jsonb_build_object(
  'display_name', player.name,
  'gold', coalesce(medals.gold,0), 'silver', coalesce(medals.silver,0), 'bronze',coalesce(medals.bronze,0),
  'daily_first_places', daily.wins,
  'elos', public.sprungwerk_player_elos(p_account),
  'maps', coalesce((select jsonb_agg(map_id order by map_id) from maps),'[]'::jsonb)
)
from player cross join daily left join public.sprungwerk_online_medals medals on medals.account_id = p_account
where player.name is not null;
$$;

create or replace function public.sprungwerk_player_history(p_account uuid, p_size text)
returns table (played_at timestamptz, elo integer, won boolean)
language sql stable set search_path = '' as $$
  select played_at, elo, won from (
    select played_at, winner_rating as elo, true as won, match_id
    from public.sprungwerk_size_matches where winner_id = p_account and size = p_size
    union all
    select played_at, loser_rating, false, match_id
    from public.sprungwerk_size_matches where loser_id = p_account and size = p_size
  ) results
  order by played_at desc, match_id desc limit 30;
$$;

revoke all on function public.sprungwerk_medal_leaderboard(), public.sprungwerk_public_first_places(text),
  public.sprungwerk_player_elos(uuid), public.sprungwerk_public_player(uuid),
  public.sprungwerk_player_history(uuid,text) from public, anon, authenticated;
grant execute on function public.sprungwerk_medal_leaderboard(), public.sprungwerk_public_first_places(text),
  public.sprungwerk_player_elos(uuid), public.sprungwerk_public_player(uuid),
  public.sprungwerk_player_history(uuid,text) to service_role;
notify pgrst, 'reload schema';
commit;
