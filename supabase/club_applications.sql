create table public.club_applications (
  id uuid primary key,
  company text not null check(length(company) between 2 and 100),
  email text not null unique,
  phone text not null default '',
  model text not null check(model in ('commission','discount')),
  state text not null default 'verify' check(state in ('verify','pending','approved','declined')),
  submitted timestamptz not null default now(),
  verified timestamptz,
  digest text,
  attempts int not null default 0,
  code text unique references public.club_partners(code),
  notified timestamptz
);
create table public.club_application_limits (
  source text primary key, bucket timestamptz not null, requests int not null
);
alter table public.club_applications enable row level security;
alter table public.club_application_limits enable row level security;
revoke all on public.club_applications,public.club_application_limits from public,anon,authenticated;
grant select,insert,update,delete on public.club_applications,public.club_application_limits to service_role;

create function public.club_apply(p_id uuid,p_company text,p_email text,p_phone text,p_model text,p_digest text,p_source text)
returns boolean language plpgsql set search_path='' as $$
declare hits int;
begin
  delete from public.club_application_limits where bucket < now()-interval '2 hours';
  delete from public.club_applications where (state='verify' and submitted < now()-interval '1 day')
    or (state='declined' and submitted < now()-interval '30 days');
  insert into public.club_application_limits as l values(p_source,date_trunc('hour',now()),1)
    on conflict(source) do update set bucket=excluded.bucket,
      requests=case when l.bucket=excluded.bucket then l.requests+1 else 1 end
    returning requests into hits;
  if hits>10 then return false; end if;
  if exists(select from public.club_partners where lower(email)=p_email) then return false; end if;
  insert into public.club_applications as a(id,company,email,phone,model,digest)
    values(p_id,p_company,p_email,p_phone,p_model,p_digest)
    on conflict(email) do update set id=p_id,company=p_company,phone=p_phone,model=p_model,
      submitted=now(),digest=p_digest,attempts=0
    where a.state='verify' and a.submitted<now()-interval '90 seconds';
  return found;
end $$;

create function public.club_verify(p_id uuid,p_digest text) returns boolean
language plpgsql set search_path='' as $$
declare matched boolean;
begin
  update public.club_applications set attempts=attempts+1,
    state=case when digest=p_digest then 'pending' else state end,
    verified=case when digest=p_digest then now() else null end,
    digest=case when digest=p_digest then null else digest end
    where id=p_id and state='verify' and attempts<5 and submitted>now()-interval '15 minutes'
    returning state='pending' into matched;
  return coalesce(matched,false);
end $$;

create function public.club_approve(p_id uuid,p_code text) returns text
language plpgsql set search_path='' as $$
declare a public.club_applications;
begin
  select * into a from public.club_applications where id=p_id for update;
  if not found or a.state<>'pending' or a.verified is null then return 'closed'; end if;
  if exists(select from public.club_partners where lower(email)=a.email) then return 'duplicate'; end if;
  insert into public.club_partners(code,name,email,model) values(p_code,a.company,a.email,a.model)
    on conflict(code) do nothing;
  if not found then return 'taken'; end if;
  update public.club_applications set state='approved',code=p_code where id=p_id;
  return 'approved';
end $$;

revoke all on function public.club_apply(uuid,text,text,text,text,text,text),public.club_verify(uuid,text),public.club_approve(uuid,text) from public,anon,authenticated;
grant execute on function public.club_apply(uuid,text,text,text,text,text,text),public.club_verify(uuid,text),public.club_approve(uuid,text) to service_role;