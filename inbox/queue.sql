begin;
create table if not exists public.guesty_inbox_jobs (
  delivery text primary key,
  event_key text unique,
  message_key text unique,
  received timestamptz not null default now(),
  last_received timestamptz not null default now(),
  duplicates integer not null default 0,
  details jsonb not null,
  state text not null default 'pending',
  attempts integer not null default 0,
  due timestamptz default now(),
  mail jsonb,
  first_send timestamptz,
  sent_at timestamptz,
  error text
);
alter table public.guesty_inbox_jobs enable row level security;
revoke all on public.guesty_inbox_jobs from public, anon, authenticated;
grant select, insert, update on public.guesty_inbox_jobs to service_role;
create index if not exists guesty_inbox_due on public.guesty_inbox_jobs(due) where due is not null;

create or replace function public.guesty_inbox_accept(d text, e text, info jsonb)
returns void language plpgsql security invoker set search_path = public as $$
begin
  insert into guesty_inbox_jobs(delivery,event_key,details) values(d,e,info)
  on conflict do nothing;
  if not found then
    update guesty_inbox_jobs set duplicates=duplicates+1,last_received=now()
      where delivery=d or event_key=e;
  end if;
end $$;

-- Lease one job. A crash or a lost response leaves it eligible for recovery.
create or replace function public.guesty_inbox_claim()
returns setof public.guesty_inbox_jobs language sql security invoker set search_path = public as $$
  update guesty_inbox_jobs set attempts=attempts+1,due=now()+interval '3 minutes'
    where delivery=(select delivery from guesty_inbox_jobs where due<=now()
      order by due limit 1 for update skip locked) returning *;
$$;
revoke all on function public.guesty_inbox_accept(text,text,jsonb), public.guesty_inbox_claim() from public,anon,authenticated;
grant execute on function public.guesty_inbox_accept(text,text,jsonb), public.guesty_inbox_claim() to service_role;
commit;
