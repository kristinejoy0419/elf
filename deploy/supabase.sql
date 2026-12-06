-- Run this once in Supabase: SQL Editor > New query > paste > Run.
-- One row per signed-in person. The id is a hash of their Google account id, not their email.
create table if not exists public.elf_state (
  id text primary key,
  state jsonb not null,
  updated_at timestamptz not null default now()
);

-- Lock the table. Only the app's server, using the secret key, can read or write it.
-- With no policies, the public (anon/publishable) key gets nothing.
alter table public.elf_state enable row level security;

-- Newer Supabase projects don't give the server's role access to new tables on their own.
-- Without this, saving says "permission denied for table elf_state".
grant select, insert, update, delete on table public.elf_state to service_role;
