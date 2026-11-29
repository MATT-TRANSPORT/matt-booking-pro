drop policy if exists admin_b2b_edit_history_staff_only on public.booking_history;
create policy admin_b2b_edit_history_staff_only on public.booking_history
as restrictive for select to authenticated
using (event not like 'ADMINISTRATOR ZMIENIŁ REZERWACJĘ B2B%' or (select private.is_matt_staff()));

create table if not exists public.admin_b2b_calendar_queue (
  booking_id uuid primary key references public.bookings(id) on delete cascade,
  revision timestamptz not null,
  retry_after timestamptz not null default now()
);
alter table public.admin_b2b_calendar_queue enable row level security;
revoke all on public.admin_b2b_calendar_queue from public, anon, authenticated;
grant select, insert, update, delete on public.admin_b2b_calendar_queue to service_role;

create or replace function public.admin_b2b_has_financial_hold(p_id uuid)
returns boolean language sql stable security invoker set search_path = '' as $$
  select exists (
    select 1 from public.admin_stripe_payments
    where booking_id = p_id and status not in ('failed', 'canceled')
  ) or exists (
    select 1 from public.driver_card_payments
    where booking_id = p_id and status not in ('failed', 'canceled')
  ) or exists (
    select 1 from public.company_booking_documents
    where booking_id = p_id and document_type in ('invoice', 'correction', 'payment_confirmation', 'receipt')
  );
$$;
revoke all on function public.admin_b2b_has_financial_hold(uuid) from public, anon, authenticated;
grant execute on function public.admin_b2b_has_financial_hold(uuid) to service_role;

create or replace function public.admin_edit_b2b_booking(
  p_id uuid, p_actor uuid, p_expected_updated_at timestamptz,
  p_expected_checkout text, p_clear_checkout boolean, p_patch jsonb, p_event text
) returns timestamptz language plpgsql security invoker set search_path = '' as $$
declare
  current_booking public.bookings%rowtype;
  proposed public.bookings%rowtype;
  revision timestamptz := clock_timestamp();
  primary_flight_changed boolean;
  return_flight_changed boolean;
begin
  if not exists (select 1 from public.profiles where id = p_actor and role = 'admin') then
    raise exception 'Administrator required' using errcode = '42501';
  end if;
  if p_clear_checkout is null or jsonb_typeof(p_patch) is distinct from 'object' or p_patch = '{}'::jsonb or
     p_patch - array['service_type','pickup_address','airport_key','airport_label','travel_date','travel_time','return_date','return_time','passengers','vehicle_type','customer_name','phone','email','company_employee_id','flight_number','return_flight_number','notes','return_driver_id','return_vehicle_id','company_pricing_terms_id','pricing_source','pricing_origin_address','pricing_distance_km','pricing_free_km','pricing_billable_km','pricing_extra_km_rate_net','price_net','vat_rate','price_gross','pricing_snapshot','base_price','extra_price','additional_stop_address','additional_stop_primary','additional_stop_return','additional_stop_primary_extra_km','additional_stop_return_extra_km','additional_stop_fee','additional_stop_extra_price','vat_price','total_price','distance_km'] <> '{}'::jsonb or coalesce(length(p_event), 0) = 0 then
    raise exception 'Invalid booking patch' using errcode = '22023';
  end if;

  -- Serialize with booking updates and with inserts of linked payment records.
  select * into current_booking from public.bookings where id = p_id for update;
  if not found or current_booking.company_id is null or current_booking.archived_at is not null
     or current_booking.service_type not in ('to_airport','from_airport','roundtrip')
     or current_booking.status not in ('pending','confirmed','assigned','completed')
     or current_booking.updated_at is distinct from p_expected_updated_at
     or current_booking.payment_checkout_session_id is distinct from p_expected_checkout then
    return null;
  end if;

  if current_booking.status = 'completed' and p_patch - array['price_net','price_gross','pricing_snapshot','vat_price','total_price'] <> '{}'::jsonb then
    return null;
  end if;
  if current_booking.status <> 'completed' and exists (
    select 1 from public.booking_history
    where booking_id = p_id and event like 'MATT DRIVER · %'
      and event not like 'MATT DRIVER · % · PRZYPISANY · %'
  ) then
    return null;
  end if;

  if coalesce(current_booking.payment_status, 'pending') not in ('pending','unpaid','failed')
     or current_booking.payment_paid_at is not null or current_booking.payment_refunded_at is not null
     or current_booking.payment_intent_id is not null or current_booking.invoice_number is not null
     or coalesce(current_booking.invoice_status, 'not_invoiced') <> 'not_invoiced'
     or (current_booking.payment_link is not null and current_booking.payment_checkout_session_id is null)
     or public.admin_b2b_has_financial_hold(p_id) then
    if p_clear_checkout or p_patch - array['travel_date','travel_time','return_date','return_time','flight_number','return_flight_number'] <> '{}'::jsonb then
      return null;
    end if;
  elsif current_booking.payment_checkout_session_id is not null and not p_clear_checkout then
    return null;
  end if;

  proposed := jsonb_populate_record(current_booking, p_patch);
  primary_flight_changed := (current_booking.travel_date, current_booking.travel_time, current_booking.flight_number,
      current_booking.airport_key, current_booking.service_type) is distinct from
      (proposed.travel_date, proposed.travel_time, proposed.flight_number, proposed.airport_key, proposed.service_type);
  return_flight_changed := (current_booking.return_date, current_booking.return_time, current_booking.return_flight_number,
      current_booking.airport_key) is distinct from
      (proposed.return_date, proposed.return_time, proposed.return_flight_number, proposed.airport_key);

  update public.bookings set
    service_type = proposed.service_type,
    pickup_address = proposed.pickup_address,
    airport_key = proposed.airport_key,
    airport_label = proposed.airport_label,
    travel_date = proposed.travel_date,
    travel_time = proposed.travel_time,
    return_date = proposed.return_date,
    return_time = proposed.return_time,
    passengers = proposed.passengers,
    vehicle_type = proposed.vehicle_type,
    customer_name = proposed.customer_name,
    phone = proposed.phone,
    email = proposed.email,
    company_employee_id = proposed.company_employee_id,
    flight_number = proposed.flight_number,
    return_flight_number = proposed.return_flight_number,
    notes = proposed.notes,
    return_driver_id = proposed.return_driver_id,
    return_vehicle_id = proposed.return_vehicle_id,
    company_pricing_terms_id = proposed.company_pricing_terms_id,
    pricing_source = proposed.pricing_source,
    pricing_origin_address = proposed.pricing_origin_address,
    pricing_distance_km = proposed.pricing_distance_km,
    pricing_free_km = proposed.pricing_free_km,
    pricing_billable_km = proposed.pricing_billable_km,
    pricing_extra_km_rate_net = proposed.pricing_extra_km_rate_net,
    price_net = proposed.price_net,
    vat_rate = proposed.vat_rate,
    price_gross = proposed.price_gross,
    pricing_snapshot = proposed.pricing_snapshot,
    base_price = proposed.base_price,
    extra_price = proposed.extra_price,
    additional_stop_address = proposed.additional_stop_address,
    additional_stop_primary = proposed.additional_stop_primary,
    additional_stop_return = proposed.additional_stop_return,
    additional_stop_primary_extra_km = proposed.additional_stop_primary_extra_km,
    additional_stop_return_extra_km = proposed.additional_stop_return_extra_km,
    additional_stop_fee = proposed.additional_stop_fee,
    additional_stop_extra_price = proposed.additional_stop_extra_price,
    vat_price = proposed.vat_price,
    total_price = proposed.total_price,
    distance_km = proposed.distance_km,
    payment_checkout_session_id = case when p_clear_checkout then null else current_booking.payment_checkout_session_id end,
    payment_link = case when p_clear_checkout then null else current_booking.payment_link end,
    payment_amount_cents = case when p_clear_checkout or p_patch ? 'total_price' then null else current_booking.payment_amount_cents end,
    payment_provider = case when p_clear_checkout then null else current_booking.payment_provider end,
    payment_last_error = case when p_clear_checkout then null else current_booking.payment_last_error end,
    updated_at = revision
  where id = p_id;

  if primary_flight_changed or return_flight_changed then
    update public.booking_flight_history set booking_flight_id = null
    where booking_id = p_id and ((leg = 'primary' and primary_flight_changed) or (leg = 'return' and return_flight_changed));
    update public.booking_flight_alerts set booking_flight_id = null, active = false,
      resolved_at = coalesce(resolved_at, revision), updated_at = revision
    where booking_id = p_id and ((leg = 'primary' and primary_flight_changed) or (leg = 'return' and return_flight_changed));
    delete from public.booking_flights
    where booking_id = p_id and ((leg = 'primary' and primary_flight_changed) or (leg = 'return' and return_flight_changed));
  end if;

  insert into public.booking_history (booking_id, created_by, event) values (p_id, p_actor, p_event);
  insert into public.admin_b2b_calendar_queue (booking_id, revision, retry_after)
  values (p_id, revision, revision)
  on conflict (booking_id) do update set revision = excluded.revision, retry_after = greatest(admin_b2b_calendar_queue.retry_after, excluded.retry_after);
  return revision;
end;
$$;
revoke all on function public.admin_edit_b2b_booking(uuid,uuid,timestamptz,text,boolean,jsonb,text) from public, anon, authenticated;
grant execute on function public.admin_edit_b2b_booking(uuid,uuid,timestamptz,text,boolean,jsonb,text) to service_role;
