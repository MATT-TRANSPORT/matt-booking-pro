create table public.club_partners (
 code text primary key check(code ~ '^[A-Z0-9][A-Z0-9_-]{5,39}$'),
 name text not null check(length(trim(name)) between 1 and 100),
 email text not null,
 model text not null check(model in ('discount','commission')),
 started date not null default (now() at time zone 'Europe/Warsaw')::date,
 active boolean not null default true,
 access_key uuid not null unique default gen_random_uuid()
);
create table public.club_reports (
 code text references public.club_partners(code),
 month date not null,
 sent_at timestamptz,
 claim_at timestamptz,
 primary key(code,month)
);
alter table public.club_partners enable row level security;
alter table public.club_reports enable row level security;
revoke all on public.club_partners, public.club_reports from anon, authenticated;
grant select,insert,update on public.club_partners,public.club_reports to service_role;

-- Capture eligibility once per booking. Historical growth tags do not qualify.
create table public.club_orders (
 booking_id uuid primary key references public.bookings(id) on delete cascade,
 code text not null references public.club_partners(code),
 qualified_at timestamptz
);
alter table public.club_orders enable row level security;
revoke all on public.club_orders from anon,authenticated;
grant select on public.club_orders to service_role;
create index club_orders_partner_date on public.club_orders(code,qualified_at);
create function public.club_order_event() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
 if current_setting('role',true) in ('anon','authenticated') then
   if tg_op='INSERT' and new.pricing_snapshot->>'clubModel' is not null then
     raise exception 'Restricted partner booking';
   end if;
 end if;
 if tg_op='INSERT' then
   if new.booking_source='public' and new.company_id is null and new.pricing_snapshot->>'clubModel' is not null then
     insert into public.club_orders(booking_id,code)
     select new.id,p.code from public.club_partners p
     where p.active and p.code=new.referral_code and p.model=new.pricing_snapshot->>'clubModel'
       and p.started <= (now() at time zone 'Europe/Warsaw')::date;
     if not found then raise exception 'Partner unavailable'; end if;
   end if;
 elsif new.status='completed' and new.payment_status='paid' then
   update public.club_orders set qualified_at=now() where booking_id=new.id and qualified_at is null;
 elsif old.status='completed' and old.payment_status='paid' then
   update public.club_orders set qualified_at=null where booking_id=new.id;
 end if;
 return new;
end $$;
revoke all on function public.club_order_event() from public,anon,authenticated;
create trigger club_capture after insert or update of status,payment_status on public.bookings
for each row execute function public.club_order_event();

create view public.club_totals with (security_invoker=true) as
with rides as (
 select o.code,p.model,p.started,(o.qualified_at at time zone 'Europe/Warsaw')::date as day,
   round((b.total_price-coalesce(b.vat_price,0))::numeric,2) as net
 from public.club_orders o join public.bookings b on b.id=o.booking_id
 join public.club_partners p on p.code=o.code
 where o.qualified_at is not null and b.status='completed' and b.payment_status='paid'
 and b.total_price>0
), monthly as (
 select code,model,date_trunc('month',day)::date as month,count(*) as rides,sum(net) as net,
 coalesce(sum(net) filter(where day<started+60),0) as welcome,
 case when count(*)>=31 then 5 when count(*)>=16 then 4 when count(*)>=6 then 3 else 2 end as tier
 from rides group by code,model,date_trunc('month',day)::date
)
select *,case when model='commission' then round((welcome*4+(net-welcome)*tier)/100,2)
 else 0 end as commission from monthly;
revoke all on public.club_totals from public,anon,authenticated;
grant select on public.club_totals to service_role;