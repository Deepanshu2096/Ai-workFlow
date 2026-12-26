-- Eval events stream (2-table model)
--
-- Apply this in the Supabase SQL editor for your AI_DB project.
-- RLS: read allowed for anon + authenticated (same posture as current UI).

create table if not exists public.eval_events (
  id uuid primary key default gen_random_uuid(),
  run_id text not null references public.eval_runs(run_id) on delete cascade,
  created_at timestamptz not null default now(),

  event_type text not null,

  -- Common correlation / slicing fields
  node_id text,
  node_type text,

  ok boolean,
  error text,
  duration_ms integer,

  provider text,
  model text,
  prompt_tokens integer,
  completion_tokens integer,
  total_tokens integer,
  cached_tokens integer,
  cost_usd numeric(12, 6),

  message text,

  payload jsonb not null default '{}'::jsonb
);

create index if not exists eval_events_run_created_at_idx on public.eval_events (run_id, created_at asc);
create index if not exists eval_events_type_created_at_idx on public.eval_events (event_type, created_at desc);
create index if not exists eval_events_model_created_at_idx on public.eval_events (model, created_at desc);

alter table public.eval_events enable row level security;

drop policy if exists "eval_events_read_anon" on public.eval_events;
create policy "eval_events_read_anon"
on public.eval_events
for select
to anon
using (true);

drop policy if exists "eval_events_read_authenticated" on public.eval_events;
create policy "eval_events_read_authenticated"
on public.eval_events
for select
to authenticated
using (true);

