create table public.club_milestones(code text references public.club_partners(code),month date,tier int check(tier between 3 and 5),primary key(code,month,tier));
alter table public.club_milestones enable row level security;
revoke all on public.club_milestones from public,anon,authenticated;
grant select,insert,delete on public.club_milestones to service_role;