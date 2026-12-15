create table if not exists public.app_state (
  id integer primary key check (id = 1),
  payload jsonb not null,
  updated_at timestamptz not null default now()
);

create or replace function public.set_app_state_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists app_state_updated_at on public.app_state;
create trigger app_state_updated_at
before update on public.app_state
for each row execute function public.set_app_state_updated_at();

alter table public.app_state enable row level security;

create table if not exists public.app_sessions (
  token text primary key,
  user_id text not null,
  expires_at bigint not null
);

create index if not exists app_sessions_expires_at_idx
  on public.app_sessions (expires_at);

alter table public.app_sessions enable row level security;

revoke all on public.app_state, public.app_sessions from anon, authenticated;
grant all on public.app_state, public.app_sessions to service_role;

insert into storage.buckets (id, name, public, file_size_limit)
values ('pms-files', 'pms-files', false, 52428800)
on conflict (id) do update
set public = excluded.public,
    file_size_limit = excluded.file_size_limit;
