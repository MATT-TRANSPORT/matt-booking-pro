alter table public.club_partners add column welcome_id text, add column welcome_at timestamptz, add column welcome_status text;
create table public.club_owner_reports(month date primary key,claim_at timestamptz not null,sent_at timestamptz);
alter table public.club_owner_reports enable row level security;
revoke all on public.club_owner_reports from anon, authenticated, public;
grant select,insert,update on public.club_owner_reports to service_role;
create function public.club_activity(d1 date,d2 date) returns table(code text,visits bigint,qr bigint,quotes bigint,lost bigint,converted bigint,last_seen timestamptz,daily bigint[],rides bigint,amount numeric,paid numeric)
language sql stable security invoker set search_path=public as $$
with sessions as (
 select upper(trim(referral_code)) k,session_id,
 min(occurred_at) filter(where event_name='landing') seen,
 bool_or(event_name='landing' and utm_medium='qr') scan,
 bool_or(event_name='quote_viewed') quoted,
 bool_or(event_name='booking_created' and booking_id is not null) booked
 from public.growth_funnel_events where referral_code is not null
 and occurred_at>=d1::timestamp at time zone 'Europe/Warsaw' and occurred_at<d2::timestamp at time zone 'Europe/Warsaw'
 group by 1,2
), counts as (
 select k,count(seen) v,count(*) filter(where scan) q,count(*) filter(where quoted) estimates,
 count(*) filter(where quoted and not booked) lost,count(*) filter(where seen is not null and booked) conv,max(seen) latest
 from sessions group by k
), days as (
 select k,(seen at time zone 'Europe/Warsaw')::date dt,count(*) n from sessions where seen is not null group by 1,2
), orders as (
 select upper(trim(referral_code)) k,count(*) n,sum(total_price) value_total,
 sum(total_price) filter(where payment_status='paid' and status='completed') settled
 from public.bookings where referral_code is not null and status<>'cancelled'
 and created_at>=d1::timestamp at time zone 'Europe/Warsaw' and created_at<d2::timestamp at time zone 'Europe/Warsaw' group by 1
)
select p.code::text,coalesce(c.v,0),coalesce(c.q,0),coalesce(c.estimates,0),coalesce(c.lost,0),coalesce(c.conv,0),c.latest,
 array(select coalesce(d.n,0) from generate_series(0,least(365,d2-d1)-1) i left join days d on d.k=p.code and d.dt=d1+i order by i),
 coalesce(o.n,0),coalesce(o.value_total,0)::numeric,coalesce(o.settled,0)::numeric
 from public.club_partners p left join counts c on c.k=p.code left join orders o on o.k=p.code
 order by 10 desc,9 desc,2 desc,1
$$;
revoke all on function public.club_activity(date,date) from public,anon,authenticated;
grant execute on function public.club_activity(date,date) to service_role;