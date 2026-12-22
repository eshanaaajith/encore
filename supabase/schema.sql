-- Encore backend (Supabase). Paste into: Supabase dashboard -> SQL Editor -> New query -> Run.
-- Safe to run more than once.

-- One row per user: their library (song details, parts, mixes, likes, settings) as one JSON document.
-- Audio files never leave the device; Audius and YouTube songs are re-streamed from their source.
create table if not exists public.libraries (
  user_id    uuid primary key references auth.users (id) on delete cascade,
  data       jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

-- Share links: a frozen copy of one mix that anyone with the link can open.
create table if not exists public.shared_mixes (
  id         text primary key default substr(md5(random()::text || clock_timestamp()::text), 1, 10),
  owner      uuid not null references auth.users (id) on delete cascade default auth.uid(),
  name       text not null check (char_length(name) between 1 and 80),
  data       jsonb not null,           -- { parts: [...], songs: [...] } (streamable songs only)
  created_at timestamptz not null default now()
);

alter table public.libraries    enable row level security;
alter table public.shared_mixes enable row level security;

-- Libraries: each person can only see and change their own.
drop policy if exists "own library read"   on public.libraries;
drop policy if exists "own library insert" on public.libraries;
drop policy if exists "own library update" on public.libraries;
drop policy if exists "own library delete" on public.libraries;
create policy "own library read"   on public.libraries for select using (auth.uid() = user_id);
create policy "own library insert" on public.libraries for insert with check (auth.uid() = user_id);
create policy "own library update" on public.libraries for update using (auth.uid() = user_id) with check (auth.uid() = user_id);
create policy "own library delete" on public.libraries for delete using (auth.uid() = user_id);

-- Shared mixes: anyone may read one (by its link); only the owner may create or remove it.
drop policy if exists "anyone reads shared" on public.shared_mixes;
drop policy if exists "owner shares"        on public.shared_mixes;
drop policy if exists "owner unshares"      on public.shared_mixes;
create policy "anyone reads shared" on public.shared_mixes for select using (true);
create policy "owner shares"        on public.shared_mixes for insert with check (auth.uid() = owner);
create policy "owner unshares"      on public.shared_mixes for delete using (auth.uid() = owner);

-- Keep library documents a sensible size (about 2 MB).
alter table public.libraries drop constraint if exists library_size;
alter table public.libraries add constraint library_size check (pg_column_size(data) < 2000000);
