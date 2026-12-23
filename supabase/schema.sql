-- Run this once in the Supabase dashboard: SQL Editor > New query > Run.
-- Safe to run again: it never deletes data.

-- The current copy of each project.
create table if not exists public.projects (
  id uuid primary key,
  -- "github:<user id>", or "local" when the app runs without login.
  owner_id text not null default 'local',
  name text not null,
  brief jsonb,
  plan text not null default '',
  -- The generated app's name and logo.
  brand jsonb,
  messages jsonb not null default '[]',
  files jsonb not null default '[]',
  project_state jsonb not null default '{}',
  -- Goes up by one on every save, so an outdated browser cannot overwrite newer work.
  version integer not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- The files as they were at each deploy.
create table if not exists public.snapshots (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects (id) on delete cascade,
  files jsonb not null,
  created_at timestamptz not null default now()
);

create table if not exists public.deployments (
  id uuid primary key default gen_random_uuid(),
  snapshot_id uuid not null references public.snapshots (id) on delete cascade,
  vercel_url text,
  github_url text,
  deployed_at timestamptz not null default now()
);

-- Adds these columns if you ran an earlier version of this file.
alter table public.projects add column if not exists owner_id text not null default 'local';
alter table public.projects add column if not exists brand jsonb;

create index if not exists projects_owner_updated_idx on public.projects (owner_id, updated_at desc);
create index if not exists snapshots_project_id_idx on public.snapshots (project_id);
create index if not exists deployments_snapshot_id_idx on public.deployments (snapshot_id);

-- Only the Idea2App server (using the secret key) may touch these tables.
alter table public.projects enable row level security;
alter table public.snapshots enable row level security;
alter table public.deployments enable row level security;
revoke all on public.projects, public.snapshots, public.deployments from anon, authenticated;
grant select, insert, update, delete on public.projects, public.snapshots, public.deployments to service_role;

-- AI tokens used per person and day (UTC). The owner '*' counts everyone together.
create table if not exists public.ai_usage (
  owner_id text not null,
  day date not null,
  tokens bigint not null default 0,
  primary key (owner_id, day)
);

-- Sets tokens aside before a request, so that requests sent at the same time cannot pass the limit
-- together. Returns 'ok', 'user' (this person's limit is reached) or 'total' (everyone's is).
create or replace function public.reserve_ai_usage(
  p_owner text, p_day date, p_tokens bigint, p_limit bigint, p_total_limit bigint
) returns text language plpgsql set search_path = '' as $$
begin
  insert into public.ai_usage (owner_id, day) values ('*', p_day), (p_owner, p_day) on conflict do nothing;
  -- Always lock the shared row first, so two requests cannot wait for each other.
  perform 1 from public.ai_usage where owner_id = '*' and day = p_day for update;
  if exists (
    select 1 from public.ai_usage where owner_id = p_owner and day = p_day and tokens + p_tokens > p_limit
  ) then
    return 'user';
  end if;
  if exists (
    select 1 from public.ai_usage where owner_id = '*' and day = p_day and tokens + p_tokens > p_total_limit
  ) then
    return 'total';
  end if;
  update public.ai_usage set tokens = tokens + p_tokens where owner_id in ('*', p_owner) and day = p_day;
  return 'ok';
end $$;

-- Corrects a reservation once the real number of tokens is known.
create or replace function public.adjust_ai_usage(p_owner text, p_day date, p_tokens bigint)
returns void language plpgsql set search_path = '' as $$
begin
  perform 1 from public.ai_usage where owner_id = '*' and day = p_day for update;
  update public.ai_usage set tokens = greatest(0, tokens + p_tokens)
    where owner_id in ('*', p_owner) and day = p_day;
end $$;

alter table public.ai_usage enable row level security;
revoke all on public.ai_usage from anon, authenticated;
grant select, insert, update, delete on public.ai_usage to service_role;
revoke all on function public.reserve_ai_usage(text, date, bigint, bigint, bigint) from public, anon, authenticated;
revoke all on function public.adjust_ai_usage(text, date, bigint) from public, anon, authenticated;
grant execute on function public.reserve_ai_usage(text, date, bigint, bigint, bigint) to service_role;
grant execute on function public.adjust_ai_usage(text, date, bigint) to service_role;
