-- Optional: lightweight per-run log events for the Eval UI.
-- Apply this in the Supabase SQL editor if you want the Live Logs tab.

create table if not exists public.eval_run_logs (
  id uuid primary key default gen_random_uuid(),
  run_id text not null references public.eval_runs(run_id) on delete cascade,
  created_at timestamptz not null default now(),
  level text not null default 'info',
  message text not null,
  node_id text,
  node_type text
);

create index if not exists eval_run_logs_run_created_at_idx on public.eval_run_logs (run_id, created_at asc);

alter table public.eval_run_logs enable row level security;

drop policy if exists "eval_run_logs_read_anon" on public.eval_run_logs;
create policy "eval_run_logs_read_anon"
on public.eval_run_logs
for select
to anon
using (true);

drop policy if exists "eval_run_logs_read_authenticated" on public.eval_run_logs;
create policy "eval_run_logs_read_authenticated"
on public.eval_run_logs
for select
to authenticated
using (true);

