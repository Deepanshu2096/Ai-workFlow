-- Voice agents table for BergAuto Voice Studio
--
-- Apply in the Supabase SQL editor. Frontend uses the anon key for CRUD
-- (same pattern as workflows / eval reads).

create table if not exists public.voice_agents (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  definition jsonb not null,
  view_state jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists voice_agents_updated_at_idx on public.voice_agents (updated_at desc);

alter table public.voice_agents enable row level security;

create policy "voice_agents_select_anon"
  on public.voice_agents for select
  to anon, authenticated
  using (true);

create policy "voice_agents_insert_anon"
  on public.voice_agents for insert
  to anon, authenticated
  with check (true);

create policy "voice_agents_update_anon"
  on public.voice_agents for update
  to anon, authenticated 3333
  using (true)
  with check (true);

create policy "voice_agents_delete_anon"
  on public.voice_agents for delete
  to anon, authenticated
  using (true);
