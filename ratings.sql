begin;

create table if not exists public.sprungwerk_ratings (
  account_id uuid primary key,
  display_name text not null,
  rating integer not null default 1000,
  games integer not null default 0
);

create table if not exists public.sprungwerk_rated_matches (
  match_id uuid primary key,
  winner_id uuid not null,
  loser_id uuid not null,
  points integer not null,
  winner_rating integer not null,
  loser_rating integer not null,
  played_at timestamptz not null default now()
);

alter table public.sprungwerk_ratings enable row level security;
alter table public.sprungwerk_rated_matches enable row level security;
revoke all on public.sprungwerk_ratings, public.sprungwerk_rated_matches from anon, authenticated;
grant select, insert, update on public.sprungwerk_ratings, public.sprungwerk_rated_matches to service_role;

create or replace function public.sprungwerk_rate_match(
  p_match uuid, p_winner uuid, p_loser uuid, p_winner_name text, p_loser_name text
) returns jsonb language plpgsql set search_path = '' as $$
declare
  winner_before integer;
  loser_before integer;
  change_points integer;
  saved public.sprungwerk_rated_matches%rowtype;
begin
  if p_winner is null or p_loser is null or p_winner = p_loser then
    raise exception 'A match requires two different players';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_match::text, 0));
  select * into saved from public.sprungwerk_rated_matches where match_id = p_match;
  if not found then
    insert into public.sprungwerk_ratings (account_id, display_name)
    select id, coalesce(nullif(left(trim(name), 24), ''), 'Spieler')
    from (values (p_winner, p_winner_name), (p_loser, p_loser_name)) as players(id, name)
    order by id on conflict (account_id) do nothing;

    perform account_id from public.sprungwerk_ratings
      where account_id in (p_winner, p_loser) order by account_id for update;
    select rating into winner_before from public.sprungwerk_ratings where account_id = p_winner;
    select rating into loser_before from public.sprungwerk_ratings where account_id = p_loser;
    change_points := greatest(1, round(32 / (1 + power(10::numeric, (winner_before - loser_before) / 400.0)))::integer);

    update public.sprungwerk_ratings set games = games + 1,
      rating = rating + case when account_id = p_winner then change_points else -change_points end,
      display_name = coalesce(nullif(left(trim(case when account_id = p_winner then p_winner_name else p_loser_name end), 24), ''), 'Spieler')
    where account_id in (p_winner, p_loser);

    insert into public.sprungwerk_rated_matches values
      (p_match, p_winner, p_loser, change_points, winner_before + change_points, loser_before - change_points, now())
    returning * into saved;
  end if;
  return jsonb_build_object('points', saved.points, 'winnerRating', saved.winner_rating, 'loserRating', saved.loser_rating);
end;
$$;

revoke all on function public.sprungwerk_rate_match(uuid, uuid, uuid, text, text) from public, anon, authenticated;
grant execute on function public.sprungwerk_rate_match(uuid, uuid, uuid, text, text) to service_role;
commit;
