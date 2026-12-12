begin;

create table if not exists public.sprungwerk_correspondence (
  id uuid primary key default gen_random_uuid(),
  host uuid not null references auth.users(id) on delete cascade,
  guest uuid references auth.users(id) on delete cascade,
  host_name text not null,
  guest_name text,
  accepted boolean not null default false,
  size text not null check (size in ('small','medium','large','extra')),
  seeds bigint[] not null check (cardinality(seeds) between 1 and 50),
  created_at timestamptz not null default now(),
  host_times integer[] not null default '{}',
  guest_times integer[] not null default '{}',
  host_start bigint,
  guest_start bigint,
  check (host is distinct from guest)
);
alter table public.sprungwerk_correspondence
  add column if not exists rated boolean,
  add column if not exists elo_results jsonb;
-- Preserve the unranked status of challenges completed before this migration.
update public.sprungwerk_correspondence
set rated = least(cardinality(host_times), cardinality(guest_times)) < cardinality(seeds)
where rated is null;
alter table public.sprungwerk_correspondence alter column rated set default true;
alter table public.sprungwerk_correspondence alter column rated set not null;

alter table public.sprungwerk_correspondence enable row level security;
revoke all on public.sprungwerk_correspondence from public, anon, authenticated;
grant select, insert, update on public.sprungwerk_correspondence to service_role;
create index if not exists correspondence_host on public.sprungwerk_correspondence(host, created_at desc);
create index if not exists correspondence_guest on public.sprungwerk_correspondence(guest, created_at desc);

create or replace function public.sprungwerk_rate_correspondence(p_challenge public.sprungwerk_correspondence)
returns jsonb language plpgsql set search_path = '' as $$
declare
  c alias for p_challenge;
  v_index integer;
  v_host_won boolean;
  v_match jsonb;
  v_points integer;
  v_results jsonb := '[]'::jsonb;
begin
  for v_index in 1..cardinality(c.seeds) loop
    if c.host_times[v_index] = c.guest_times[v_index] then
      v_results := v_results || jsonb_build_array(jsonb_build_object('hostDelta',0,'guestDelta',0));
      continue;
    end if;
    v_host_won := c.host_times[v_index] < c.guest_times[v_index];
    v_match := public.sprungwerk_record_size_match(
      md5('correspondence:' || c.id::text || ':' || v_index)::uuid,
      case when v_host_won then c.host else c.guest end,
      case when v_host_won then c.guest else c.host end,
      case when v_host_won then c.host_name else c.guest_name end,
      case when v_host_won then c.guest_name else c.host_name end,
      c.size, null, null
    );
    v_points := (v_match->>'points')::integer * case when v_host_won then 1 else -1 end;
    v_results := v_results || jsonb_build_array(jsonb_build_object(
      'hostDelta',v_points,'guestDelta',-v_points,
      'hostRating',v_match->(case when v_host_won then 'winnerRating' else 'loserRating' end),
      'guestRating',v_match->(case when v_host_won then 'loserRating' else 'winnerRating' end)
    ));
  end loop;
  return v_results;
end;
$$;
revoke all on function public.sprungwerk_rate_correspondence(public.sprungwerk_correspondence) from public, anon, authenticated;
grant execute on function public.sprungwerk_rate_correspondence(public.sprungwerk_correspondence) to service_role;

create or replace function public.sprungwerk_correspondence_action(
  p_account uuid, p_action text, p_data jsonb
) returns jsonb language plpgsql set search_path = '' as $$
declare
  c public.sprungwerk_correspondence;
  v_host boolean;
  v_times integer[];
  v_index integer;
  v_start bigint;
  v_now bigint := floor(extract(epoch from clock_timestamp()) * 1000);
  v_received bigint;
  v_id uuid := (p_data->>'id')::uuid;
  v_guest uuid := (p_data->>'guest')::uuid;
begin
  if p_action = 'list' then
    return coalesce((select jsonb_agg(to_jsonb(challenge) order by created_at desc) from (
      select id, size, cardinality(seeds) as count, accepted, host_name, guest_name,
        cardinality(host_times) as host_done, cardinality(guest_times) as guest_done, created_at
      from public.sprungwerk_correspondence
      where host = p_account or guest = p_account
      order by created_at desc limit 100
    ) challenge), '[]'::jsonb);
  end if;
  if p_action = 'create' then
    perform pg_advisory_xact_lock(hashtextextended(p_account::text, 41));
    if (select count(*) from public.sprungwerk_correspondence where host = p_account and created_at > now() - interval '24 hours') >= 25 then
      return jsonb_build_object('error','Daily challenge creation limit reached.');
    end if;
    insert into public.sprungwerk_correspondence(host, guest, host_name, size, seeds)
    values (p_account, v_guest, p_data->>'name', p_data->>'size',
      array(select value::bigint from jsonb_array_elements_text(p_data->'seeds') with ordinality as entries(value, position) order by position))
    returning * into c;
  else
    select * into c from public.sprungwerk_correspondence where id = v_id for update;
    if not found or (p_account <> c.host and c.guest is not null and p_account <> c.guest)
      or (p_account <> c.host and not c.accepted and p_action not in ('view','join')) then
      return jsonb_build_object('error','Challenge unavailable.');
    end if;
  end if;
  v_host := c.host = p_account;
  if p_action = 'join' and not v_host and not c.accepted then
    update public.sprungwerk_correspondence set guest = p_account, guest_name = p_data->>'name', accepted = true
    where id = c.id returning * into c;
  end if;
  v_times := case when v_host then c.host_times else c.guest_times end;
  v_index := cardinality(v_times) + 1;
  v_start := case when v_host then c.host_start else c.guest_start end;
  if p_action = 'start' and v_index <= cardinality(c.seeds) then
    if v_start is null or v_start < v_now - 1800000 then
      v_start := v_now + 3000;
      update public.sprungwerk_correspondence
      set host_start = case when v_host then v_start else host_start end,
        guest_start = case when v_host then guest_start else v_start end where id = c.id;
    end if;
    return jsonb_build_object('index',v_index,'seed',c.seeds[v_index],'size',c.size,'start',v_start,'now',v_now,'count',cardinality(c.seeds));
  end if;
  if p_action = 'attempt' then
    if (p_data->>'index')::integer < v_index then
      return jsonb_build_object('timeMs',v_times[(p_data->>'index')::integer]);
    end if;
    if v_index <= cardinality(c.seeds) and v_start is not null then
      return jsonb_build_object('index',v_index,'seed',c.seeds[v_index],'size',c.size,'start',v_start);
    end if;
  end if;
  if p_action = 'finish' then
    if (p_data->>'index')::integer < v_index then
      return jsonb_build_object('timeMs',v_times[(p_data->>'index')::integer]);
    end if;
    v_received := (p_data->>'received')::bigint;
    if v_index > cardinality(c.seeds) or v_index <> (p_data->>'index')::integer
      or v_start is null or v_start <> (p_data->>'start')::bigint
      or v_received < v_start or v_received > v_start + 1800000 then
      return jsonb_build_object('error','This attempt has expired.');
    end if;
    update public.sprungwerk_correspondence
    set host_times = case when v_host then array_append(host_times,(v_received-v_start)::integer) else host_times end,
      guest_times = case when v_host then guest_times else array_append(guest_times,(v_received-v_start)::integer) end,
      host_start = case when v_host then null else host_start end,
      guest_start = case when v_host then guest_start else null end
    where id = c.id returning * into c;
    if c.rated and c.elo_results is null
      and least(cardinality(c.host_times), cardinality(c.guest_times)) = cardinality(c.seeds) then
      update public.sprungwerk_correspondence set elo_results = public.sprungwerk_rate_correspondence(c)
      where id = c.id;
    end if;
    return jsonb_build_object('timeMs',v_received-v_start);
  end if;
  return jsonb_build_object('id',c.id,'host',v_host,'accepted',c.accepted,
    'hostName',c.host_name,'guestName',c.guest_name,'size',c.size,'count',cardinality(c.seeds),
    'hostDone',cardinality(c.host_times),'guestDone',cardinality(c.guest_times),
    'rated',c.rated,'elo',c.elo_results,
    'results',coalesce((select jsonb_agg(jsonb_build_array(c.host_times[i],c.guest_times[i]) order by i)
      from generate_series(1,least(cardinality(c.host_times),cardinality(c.guest_times))) i),'[]'::jsonb));
end;
$$;
revoke all on function public.sprungwerk_correspondence_action(uuid,text,jsonb) from public, anon, authenticated;
grant execute on function public.sprungwerk_correspondence_action(uuid,text,jsonb) to service_role;
notify pgrst, 'reload schema';
commit;
