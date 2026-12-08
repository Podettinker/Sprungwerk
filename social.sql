begin;
alter table public.sprungwerk_size_matches
  add column if not exists winner_name text,
  add column if not exists loser_name text,
  add column if not exists winner_start_elo integer,
  add column if not exists loser_start_elo integer;

create or replace function public.sprungwerk_record_size_match(
  p_match uuid, p_winner uuid, p_loser uuid, p_winner_name text, p_loser_name text,
  p_size text, p_winner_start_elo integer, p_loser_start_elo integer
) returns jsonb language plpgsql set search_path = '' as $$
declare result jsonb;
begin
  result := public.sprungwerk_rate_size_match(p_match,p_winner,p_loser,p_winner_name,p_loser_name,p_size);
  update public.sprungwerk_size_matches
  set winner_name = p_winner_name, loser_name = p_loser_name,
      winner_start_elo = p_winner_start_elo, loser_start_elo = p_loser_start_elo
  where match_id = p_match and winner_name is null;
  return result;
end;
$$;

create or replace function public.sprungwerk_player_game_history(p_account uuid, p_size text)
returns table (played_at timestamptz, elo integer, won boolean, opponent_name text, start_elo integer, opponent_start_elo integer)
language sql stable set search_path = '' as $$
  select games.played_at, games.elo, games.won, coalesce(games.opponent_name,rating.display_name,'Player'),
    games.start_elo, games.opponent_start_elo
  from (
    select match_id, played_at, winner_rating as elo, true as won, loser_id as opponent,
      loser_name as opponent_name, coalesce(winner_start_elo,winner_rating-points) as start_elo,
      coalesce(loser_start_elo,loser_rating+points) as opponent_start_elo
    from public.sprungwerk_size_matches where winner_id = p_account and size = p_size
    union all
    select match_id, played_at, loser_rating, false, winner_id, winner_name,
      coalesce(loser_start_elo,loser_rating+points), coalesce(winner_start_elo,winner_rating-points)
    from public.sprungwerk_size_matches where loser_id = p_account and size = p_size
  ) games
  left join public.sprungwerk_size_ratings rating on rating.account_id = games.opponent and rating.size = p_size
  order by games.played_at desc, games.match_id desc limit 30;
$$;

create table if not exists public.sprungwerk_friends (
  first_id uuid not null,
  second_id uuid not null,
  requester uuid not null,
  requester_name text not null,
  recipient_name text,
  accepted boolean not null default false,
  primary key (first_id, second_id),
  check (first_id < second_id and requester in (first_id, second_id))
);
create index if not exists sprungwerk_friends_second on public.sprungwerk_friends (second_id);
alter table public.sprungwerk_friends enable row level security;
revoke all on public.sprungwerk_friends from public, anon, authenticated;
grant select, insert, update, delete on public.sprungwerk_friends to service_role;

create or replace function public.sprungwerk_friend_action(p_account uuid, p_other uuid, p_name text, p_action text)
returns boolean language plpgsql set search_path = '' as $$
declare a uuid := least(p_account,p_other); b uuid := greatest(p_account,p_other);
begin
  if p_account = p_other then return false; end if;
  if p_action = 'request' then
    if public.sprungwerk_public_player(p_other) is null then return false; end if;
    insert into public.sprungwerk_friends (first_id,second_id,requester,requester_name,recipient_name)
    values (a,b,p_account,p_name,public.sprungwerk_public_player(p_other)->>'display_name')
    on conflict do nothing;
  elsif p_action = 'accept' then
    update public.sprungwerk_friends set accepted = true, recipient_name = p_name
    where first_id = a and second_id = b and requester <> p_account;
  elsif p_action = 'remove' then
    delete from public.sprungwerk_friends where first_id = a and second_id = b;
  else return false;
  end if;
  return found;
end;
$$;

create or replace function public.sprungwerk_friend_list(p_account uuid)
returns table (player_id uuid, display_name text, state text)
language sql stable set search_path = '' as $$
  select case when first_id = p_account then second_id else first_id end,
    coalesce(case when requester = p_account then recipient_name else requester_name end,'Player'),
    case when accepted then 'friend' when requester = p_account then 'sent' else 'incoming' end
  from public.sprungwerk_friends where p_account in (first_id,second_id)
  order by accepted desc, requester_name, first_id, second_id;
$$;

revoke all on function public.sprungwerk_record_size_match(uuid,uuid,uuid,text,text,text,integer,integer),
  public.sprungwerk_player_game_history(uuid,text), public.sprungwerk_friend_action(uuid,uuid,text,text),
  public.sprungwerk_friend_list(uuid) from public, anon, authenticated;
grant execute on function public.sprungwerk_record_size_match(uuid,uuid,uuid,text,text,text,integer,integer),
  public.sprungwerk_player_game_history(uuid,text), public.sprungwerk_friend_action(uuid,uuid,text,text),
  public.sprungwerk_friend_list(uuid) to service_role;
notify pgrst, 'reload schema';
commit;
