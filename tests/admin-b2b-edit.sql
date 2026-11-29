-- Run only on the isolated B2B test database. All fixtures are rolled back.
begin;
do $$
declare
  actor uuid := (select id from public.profiles where role = 'admin' limit 1);
  company uuid := (select id from public.companies limit 1);
  booking uuid := gen_random_uuid();
  v0 timestamptz;
  v1 timestamptz;
  v2 timestamptz;
begin
  if actor is null or company is null then raise exception 'Missing isolated fixtures'; end if;

  insert into public.bookings
    (id, company_id, booking_number, service_type, pickup_address, airport_key, airport_label,
     travel_date, travel_time, passengers, vehicle_type, customer_name, email, phone,
     status, payment_method, payment_checkout_session_id, price_net, total_price, price_gross)
  values (booking, company, 'TEST-ADMIN-B2B-' || booking::text, 'to_airport', 'Adres testowy', 'pyrzowice', 'Lotnisko',
     '2031-01-01', '09:00', 2, 'car', 'Pasażer testowy', 'example@example.invalid', '',
     'assigned', 'employee_payment', 'cs_test_fixture', 200, 216, 216)
  returning updated_at into v0;

  if has_function_privilege('anon', 'public.admin_edit_b2b_booking(uuid,uuid,timestamptz,text,boolean,jsonb,text)', 'execute')
     or has_function_privilege('authenticated', 'public.admin_edit_b2b_booking(uuid,uuid,timestamptz,text,boolean,jsonb,text)', 'execute')
     or not has_function_privilege('service_role', 'public.admin_edit_b2b_booking(uuid,uuid,timestamptz,text,boolean,jsonb,text)', 'execute') then
    raise exception 'Invalid procedure permissions';
  end if;

  if public.admin_edit_b2b_booking(booking, actor, v0, 'cs_test_fixture', false, '{"total_price":226}', 'Protect checkout') is not null then
    raise exception 'Modified active checkout without expiry';
  end if;

  v1 := public.admin_edit_b2b_booking(booking, actor, v0, 'cs_test_fixture', true,
    '{"travel_time":"10:25","email":"","passengers":3,"price_net":225,"vat_price":18,"price_gross":243,"total_price":243}',
    'Admin audit fixture');

  if v1 is null or not exists (
     select 1 from public.bookings where id = booking and travel_time = '10:25'
       and passengers = 3 and nullif(email, '') is null and total_price = 243
       and payment_checkout_session_id is null
  ) or not exists (
    select 1 from public.booking_history where booking_id = booking and created_by = actor and event = 'Admin audit fixture'
  ) or not exists (
    select 1 from public.admin_b2b_calendar_queue where booking_id = booking and revision = v1
  ) then raise exception 'Edit, audit and calendar queue did not commit atomically'; end if;

  if public.admin_edit_b2b_booking(booking, actor, v0, null, false, '{"travel_time":"10:28"}', 'Stale') is not null then
    raise exception 'Stale revision overwritten';
  end if;

  update public.bookings set payment_status = 'paid', payment_paid_at = now(), payment_intent_id = 'pi_test_fixture'
  where id = booking returning updated_at into v1;

  if public.admin_edit_b2b_booking(booking, actor, v1, null, false, '{"total_price":26}', 'Paid change') is not null then
    raise exception 'Paid amount overwritten';
  end if;

  v2 := public.admin_edit_b2b_booking(booking, actor, v1, null, false, '{"travel_time":"12:00"}', 'Rescheduled');
  if v2 is null or not exists (
    select 1 from public.bookings where id = booking and payment_status = 'paid' and total_price = 243
      and payment_intent_id = 'pi_test_fixture' and travel_time = '12:00'
  ) then raise exception 'Safe rescheduling detached settled payment'; end if;

  update public.bookings set payment_status = 'pending', payment_paid_at = null, payment_intent_id = null, status = 'completed'
    where id = booking returning updated_at into v2;
  if public.admin_edit_b2b_booking(booking, actor, v2, null, false, '{"travel_time":"16:00"}', 'Completed reschedule') is not null then
    raise exception 'Completed trip rescheduled';
  end if;
  if public.admin_edit_b2b_booking(booking, actor, v2, null, false, '{"total_price":244}', 'Completed billing') is null then
    raise exception 'Completed unpaid billing edit blocked';
  end if;
end;
$$;
rollback;
select 'ok' as admin_b2b_transaction_tests;
