-- Optional cleanup: drop legacy eval tables (use after verifying eval_events).
-- Run this in Supabase SQL editor only after you’ve confirmed the UI + backend
-- no longer depend on these.

drop table if exists public.eval_llm_usage;
drop table if exists public.eval_invocations;
drop table if exists public.eval_run_logs;

