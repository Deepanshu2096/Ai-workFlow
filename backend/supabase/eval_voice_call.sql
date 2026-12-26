-- Allow voice_call runs in eval_runs (Voice Studio test calls).
-- Apply in Supabase SQL editor after eval_tables.sql.

alter table public.eval_runs drop constraint if exists eval_runs_kind_check;
alter table public.eval_runs add constraint eval_runs_kind_check
  check (kind in ('workflow', 'agent', 'batch_record', 'voice_call'));
