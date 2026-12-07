import { companyPaymentMethodLabel, isCompanyOnlinePayment, permitsClientOnlinePayment } from "@/lib/companyPaymentMethod";
import { bookingDateTime, bookingScheduleChanged, pastBookingDateMessage } from "@/lib/bookingDateTime";
import { companyBookingUpdateEmail } from "@/lib/companyBookingUpdateEmail";
import { customerJson, requestCustomerLocale, readCustomerBody } from "@/lib/customerErrors";
import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { sendMattEmail } from "@/lib/email";
import { expireCheckoutSession, expireCheckoutSessionForChange } from "@/lib/stripeServer";
import { syncBookingCalendar } from "@/lib/googleCalendar";
import { quoteWithSavedBillingLines } from "@/lib/companyBookingAdjustments";
import { bookingPricingFields, calculateCompanyQuote } from "@/lib/companyPricing";
import { sendDriverPush, sendAdminPush } from "@/lib/pushServer";

const EDITABLE_STATUSES = ["pending", "confirmed", "assigned"];

function htmlUpdate(number: string, message: string) {
  return `
  <div style="font-family:Arial,sans-serif;background:#0b0e13;color:#fff;padding:28px">
    <div style="max-width:650px;margin:auto;background:#151923;padding:28px;border-radius:16px">
      <h2 style="color:#f1d28b">MATT TRANSPORT</h2>
      <h1>Zmiana rezerwacji ${number}</h1>
      <p>${message}</p>
      <p>Wszystkie ceny B2B są cenami netto + 8% VAT.</p>
      <p>W razie pytań: +48 691 242 691</p>
    </div>
  </div>`;
}

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  let responseLocale=requestCustomerLocale(req);
  const json=(payload:any,init?:ResponseInit)=>customerJson(responseLocale,payload,init);
  const { id } = await params;
  const auth = await createClient();
  const { data: { user } } = await auth.auth.getUser();

  if (!user) {
    return json({ error: "Brak autoryzacji." }, { status: 401 });
  }

  const { data: membership } = await auth
    .from("company_users")
    .select("company_id,role")
    .eq("user_id", user.id)
    .eq("active", true)
    .single();

  if (!membership) {
    return json({ error: "Brak firmy." }, { status: 403 });
  }

  const parsed = await readCustomerBody(req);
  if (!parsed.ok) return parsed.response;
  const body = parsed.body;
  responseLocale = parsed.locale;
  const admin = createAdminClient();

  const { data: current } = await admin
    .from("bookings")
    .select("*")
    .eq("id", id)
    .eq("company_id", membership.company_id)
    .single();

  if (!current) {
    return json({ error: "Nie znaleziono rezerwacji." }, { status: 404 });
  }

  if (body.action === "cancel") {
    if (!EDITABLE_STATUSES.includes(current.status)) {
      return json(
        { error: current.status === "cancelled" ? "Ta rezerwacja jest już anulowana." : "Rezerwacji w realizacji lub zakończonej nie można anulować w portalu firmy." },
        { status: 409 }
      );
    }

    const wasPaid =
      current.payment_status === "paid" ||
      current.payment_status === "review";

    if (!wasPaid && current.payment_checkout_session_id) {
      try {
        await expireCheckoutSession(current.payment_checkout_session_id);
      } catch (error) {
        console.error("B2B cancel Stripe session:", error);
      }
    }

    const update: any = {
      status: "cancelled",
      updated_at: new Date().toISOString()
    };

    if (wasPaid) {
      update.payment_status = "review";
      update.payment_review_reason =
        "Firma anulowała rezerwację w portalu B2B. Sprawdź warunki anulacji i ewentualny zwrot.";
      update.payment_last_error = null;
    } else if (isCompanyOnlinePayment(current.payment_method)) {
      update.payment_link = null;
      update.payment_checkout_session_id = null;
      update.payment_last_error = null;
    }

    const { data: cancelled, error: cancelError } = await admin
      .from("bookings")
      .update(update)
      .eq("id", id)
      .select("*")
      .single();

    if (cancelError || !cancelled) {
      return json(
        { error: cancelError?.message || "Nie udało się anulować rezerwacji." },
        { status: 500 }
      );
    }

    await admin.from("booking_history").insert({
      booking_id: id,
      event: wasPaid
        ? "Firma ANULOWAŁA rezerwację w portalu B2B. Płatność oznaczono DO WERYFIKACJI."
        : "Firma ANULOWAŁA rezerwację w portalu B2B.",
      created_by: user.id
    });

    await syncBookingCalendar(admin, cancelled);

    await sendAdminPush(admin, {
      title: "⛔ REZERWACJA B2B ANULOWANA",
      body: `${cancelled.booking_number} · ${current.customer_name} · firma anulowała rezerwację${wasPaid ? " · płatność do weryfikacji" : ""}`,
      url: `/panel/rezerwacje/${cancelled.id}`,
      tag: `admin-company-cancel-${cancelled.id}-${cancelled.updated_at}`
    }).catch((pushError) => console.error("Admin push po anulowaniu B2B:", pushError));

    if (current.driver_id) {
      await sendDriverPush(admin, current.driver_id, {
        title: "⛔ KURS B2B ANULOWANY",
        body: `${current.travel_date} ${String(current.travel_time || "").slice(0, 5)} · ${current.customer_name}`,
        url: `/kierowca?booking=${current.id}`,
        tag: `booking-${current.id}`,
        bookingId: current.id,
        eventKey: `company-cancel:${current.id}:${cancelled.updated_at}`
      }).catch((pushError) => {
        console.error("Driver push po anulowaniu B2B:", pushError);
      });
    }

    if (current.return_driver_id && current.return_driver_id !== current.driver_id) {
      await sendDriverPush(admin, current.return_driver_id, {
        title: "⛔ KURS POWROTNY B2B ANULOWANY",
        body: `${current.return_date || current.travel_date} ${String(current.return_time || current.travel_time || "").slice(0, 5)} · ${current.customer_name}`,
        url: `/kierowca?booking=${current.id}`,
        tag: `booking-${current.id}-return`,
        bookingId: current.id,
        eventKey: `company-cancel-return:${current.id}:${cancelled.updated_at}`
      }).catch((pushError) => console.error("Return driver push po anulowaniu B2B:", pushError));
    }

    const { data: companyForMail } = await admin
      .from("companies")
      .select("name,email")
      .eq("id", membership.company_id)
      .single();

    if (companyForMail?.email) {
      await sendMattEmail({
        to: companyForMail.email,
        ...companyBookingUpdateEmail("cancelled", cancelled, wasPaid)
      });
    }

    await sendMattEmail({
      to: "kontakt@matt-transport.pl",
      subject: `B2B · ANULOWANA PRZEZ FIRMĘ · ${cancelled.booking_number}`,
      html: htmlUpdate(
        cancelled.booking_number,
        `${companyForMail?.name || "Kontrahent"} anulował rezerwację w portalu B2B. ${wasPaid ? "UWAGA: płatność wymaga weryfikacji ewentualnego zwrotu." : ""}`
      )
    });

    return json({
      ...cancelled,
      payment_requires_review: wasPaid
    });
  }

  if (body.action === "repeat") {
    const departure = bookingDateTime(body.travelDate, body.travelTime);
    if (!departure) return json({ error: "Podaj prawidłowy termin wyjazdu." }, { status: 400 });
    if (departure.getTime() <= Date.now()) return json({ error: pastBookingDateMessage }, { status: 400 });
    if (current.service_type === "roundtrip") {
      const back = bookingDateTime(body.returnDate, body.returnTime);
      if (!back || back.getTime() <= departure.getTime()) {
        return json({ error: "Termin powrotu musi być późniejszy niż wyjazd." }, { status: 400 });
      }
    }

    let quote;
    try {
      // Powtórzona rezerwacja korzysta z AKTUALNYCH warunków handlowych.
      quote = await calculateCompanyQuote(admin, {
        companyId: membership.company_id,
        pickupAddress: current.pickup_address,
        airportKey: current.airport_key,
        vehicleType: current.vehicle_type,
        serviceType: current.service_type,
        routeStops: current.pricing_snapshot?.route_stops ?? {outbound:current.additional_stop_primary && current.additional_stop_address ? [current.additional_stop_address] : [],inbound:current.additional_stop_return && current.additional_stop_address ? [current.additional_stop_address] : []}
      });
    } catch (error) {
      return json(
        { error: error instanceof Error ? error.message : "Nie udało się wycenić nowej rezerwacji." },
        { status: 400 }
      );
    }

    const copy: any = {
      ...current,
      id: undefined,
      booking_number: undefined,
      // PostgreSQL generates this from email; SELECT * includes it, INSERT must not.
      customer_email_normalized: undefined,
      customer_access_token: crypto.randomUUID(),
      created_at: undefined,
      updated_at: undefined,
      driver_id: null,
      vehicle_id: null,
      return_driver_id: null,
      return_vehicle_id: null,
      status: "pending",
      travel_date: body.travelDate,
      travel_time: body.travelTime,
      return_date: current.service_type === "roundtrip" ? body.returnDate : null,
      return_time: current.service_type === "roundtrip" ? body.returnTime : null,
      invoice_number: null,
      invoice_status: "not_invoiced",
      ordered_by_user_id: user.id,
      booking_source: "b2b_repeat",
      customer_locale: requestCustomerLocale(req, body.locale ?? current.customer_locale),
      payment_status: "pending",
      payment_link: null,
      payment_provider: null,
      payment_checkout_session_id: null,
      payment_intent_id: null,
      payment_amount_cents: null,
      payment_paid_at: null,
      payment_refunded_at: null,
      payment_last_error: null,
      payment_review_reason: null,
      google_calendar_event_id: null,
      google_calendar_return_event_id: null,
      google_calendar_synced_at: null,
      google_calendar_sync_error: null,
      completed_at: null,
      review_request_started_at: null,
      review_request_sent_at: null,
      review_request_email_sent_at: null,
      review_request_push_sent_at: null,
      ...bookingPricingFields(quote)
    };

    const { data, error } = await admin
      .from("bookings")
      .insert(copy)
      .select("*")
      .single();

    if (error || !data) {
      return json({ error: error?.message || "Błąd zapisu." }, { status: 500 });
    }

    await admin.from("booking_history").insert({
      booking_id: data.id,
      event:
        `Powtórzono rezerwację ${current.booking_number} wg aktualnych warunków B2B · ` +
        `${quote.net.toFixed(2)} zł netto + VAT = ${quote.gross.toFixed(2)} zł brutto`,
      created_by: user.id
    });

    return json(data);
  }

  if (body.action !== "update") {
    return json({ error: "Nieznana operacja." }, { status: 400 });
  }

  if (["paid", "review", "refunded"].includes(current.payment_status) || current.payment_paid_at || current.payment_intent_id) {
    return json(
      { error: "Rezerwacji z zaksięgowaną lub weryfikowaną płatnością nie można edytować w portalu firmy. Skontaktuj się z MATT TRANSPORT." },
      { status: 409 }
    );
  }

  if (!EDITABLE_STATUSES.includes(current.status)) {
    return json(
      { error: "Tej rezerwacji nie można już edytować w portalu firmy." },
      { status: 409 }
    );
  }

  const paymentMethod = body.paymentMethod ?? current.payment_method;
  if (body.paymentMethod !== undefined && !["company_transfer", "employee_payment", "sl_company_online", "client_online"].includes(body.paymentMethod)) {
    return json({ error: "Nieprawidłowy sposób płatności." }, { status: 400 });
  }
  if (["client_online", "sl_company_online"].includes(paymentMethod)) {
    if (!await permitsClientOnlinePayment(admin, membership.company_id)) {
      return json({ error: "Ta metoda płatności nie jest dostępna dla tej firmy." }, { status: 403 });
    }
    if (paymentMethod === "client_online" && !current.email?.trim()) {
      return json({ error: "Podaj e-mail pasażera dla płatności online klienta." }, { status: 400 });
    }
  }
  const paymentMethodChanged = paymentMethod !== current.payment_method;
  if (paymentMethodChanged && ([paymentMethod, current.payment_method].some((method) => method === "client_online" || method === "sl_company_online"))) {
    const { data: held, error: holdError } = await admin.rpc("admin_b2b_has_financial_hold", { p_id: id });
    if (holdError) return json({ error: "Nie udało się sprawdzić płatności i dokumentów." }, { status: 500 });
    if (held || current.invoice_number || (current.invoice_status && current.invoice_status !== "not_invoiced") || (current.payment_link && !current.payment_checkout_session_id)) {
      return json({ error: "Płatność wymaga weryfikacji przez MATT TRANSPORT." }, { status: 409 });
    }
  }

  const vehicle = body.vehicleType === "bus" ? "bus" : "car";
  const serviceType = body.serviceType || current.service_type;
  const address = String(body.address || current.pickup_address || "");
  const airport = String(body.airport || current.airport_key || "");

  const departure = bookingDateTime(body.travelDate, body.travelTime);
  if (!departure) return json({ error: "Podaj prawidłowy termin wyjazdu." }, { status: 400 });
  if (bookingScheduleChanged(body.travelDate, body.travelTime, current.travel_date, current.travel_time) && departure.getTime() <= Date.now()) {
    return json({ error: pastBookingDateMessage }, { status: 400 });
  }
  const returnDate = serviceType === "roundtrip" ? (body.returnDate ?? current.return_date) : null;
  const returnTime = serviceType === "roundtrip" ? String(body.returnTime ?? current.return_time ?? "").slice(0, 5) : null;
  if (serviceType === "roundtrip") {
    const back = bookingDateTime(returnDate, returnTime);
    if (!back || back.getTime() <= departure.getTime()) return json({ error: "Termin powrotu musi być późniejszy niż wyjazd." }, { status: 400 });
    if (bookingScheduleChanged(returnDate, returnTime, current.return_date, current.return_time) && back.getTime() <= Date.now()) {
      return json({ error: pastBookingDateMessage }, { status: 400 });
    }
  }

  let quote;
  try {
    // Edycja zachowuje wersję warunków, według której rezerwacja została zawarta.
    quote = await calculateCompanyQuote(admin, {
      companyId: membership.company_id,
      pickupAddress: address,
      airportKey: airport,
      vehicleType: vehicle,
      serviceType,
      termsId: current.company_pricing_terms_id || null,
      routeStops: current.pricing_snapshot?.route_stops ? {...current.pricing_snapshot.route_stops,inbound:serviceType==="roundtrip" ? current.pricing_snapshot.route_stops.inbound : []} : undefined,
      additionalStopAddress: current.additional_stop_address, additionalStopPrimary: current.additional_stop_primary, additionalStopReturn: current.additional_stop_return,
      allowInactiveAirport: true
    });
  } catch (error) {
    return json(
      { error: error instanceof Error ? error.message : "Nie udało się przeliczyć rezerwacji." },
      { status: 400 }
    );
  }

  try {
    quote = quoteWithSavedBillingLines(quote, current.pricing_snapshot);
  } catch (error) {
    return json({ error: error instanceof Error ? error.message : "Sprawdź pozycje rozliczeniowe rezerwacji." }, { status: 400 });
  }

  const changes: string[] = [];
  const compare = (label: string, oldV: any, newV: any) => {
    if (String(oldV ?? "") !== String(newV ?? "")) {
      changes.push(`${label}: ${oldV ?? "—"} → ${newV ?? "—"}`);
    }
  };

  if (paymentMethodChanged) {
    const label = companyPaymentMethodLabel;
    changes.push(`sposób płatności: ${label(current.payment_method)} → ${label(paymentMethod)}; wymaga ponownego potwierdzenia MATT TRANSPORT`);
  }
  compare("adres", current.pickup_address, address);
  compare("data", current.travel_date, body.travelDate);
  compare("godzina", String(current.travel_time ?? "").slice(0, 5), String(body.travelTime ?? "").slice(0, 5));
  compare("data powrotu", current.return_date, returnDate);
  compare("godzina powrotu", String(current.return_time ?? "").slice(0, 5), returnTime);
  compare("lot", current.flight_number, body.flightNumber);
  compare("liczba pasażerów", current.passengers, body.passengers);
  compare("pojazd", current.vehicle_type, vehicle);

  const oldGross = Number(current.price_gross ?? current.total_price ?? 0);
  if (Math.round(oldGross * 100) !== Math.round(quote.gross * 100)) {
    changes.push(`brutto: ${oldGross.toFixed(2)} → ${quote.gross.toFixed(2)} zł`);
  }

  const materialChange =
    paymentMethodChanged ||
    String(current.pickup_address ?? "") !== address ||
    String(current.travel_date ?? "") !== String(body.travelDate ?? "") ||
    String(current.travel_time ?? "").slice(0, 5) !== String(body.travelTime ?? "").slice(0, 5) ||
    String(current.return_date ?? "") !== String(returnDate ?? "") ||
    String(current.return_time ?? "").slice(0, 5) !== String(returnTime ?? "") ||
    String(current.airport_key ?? "") !== airport ||
    String(current.service_type ?? "") !== String(serviceType ?? "") ||
    String(current.vehicle_type ?? "") !== String(vehicle ?? "") ||
    Number(current.passengers || 0) !== Number(body.passengers || 0) ||
    Math.round(oldGross * 100) !== Math.round(quote.gross * 100);

  if (materialChange) {
    try {
      await expireCheckoutSessionForChange(current.payment_checkout_session_id);
    } catch {
      return json({ error: "Płatność wymaga weryfikacji przez MATT TRANSPORT." }, { status: 409 });
    }
  }

  const { data, error } = await admin
    .from("bookings")
    .update({
      payment_method: paymentMethod,
      service_type: serviceType,
      pickup_address: address,
      airport_key: quote.airportKey,
      airport_label: quote.airportLabel,
      travel_date: body.travelDate,
      travel_time: body.travelTime,
      return_date: returnDate,
      return_time: returnTime,
      passengers: Number(body.passengers),
      vehicle_type: vehicle,
      flight_number: body.flightNumber || null,
      notes: body.notes || null,
      ...bookingPricingFields(quote),
      status: materialChange
        ? "pending"
        : current.status === "assigned"
        ? "confirmed"
        : current.status,
      ...(materialChange
        ? {
            payment_link: null,
            payment_status: "pending",
            payment_provider: null,
            payment_checkout_session_id: null,
            payment_intent_id: null,
            payment_amount_cents: null,
            payment_paid_at: null,
            payment_last_error: null,
            payment_review_reason: null
          }
        : {}),
      updated_at: new Date().toISOString()
    })
    .eq("id", id)
    .eq("company_id", membership.company_id)
    .eq("updated_at", current.updated_at)
    .select("*")
    .single();

  if (error || !data) {
    return json({ error: "Rezerwacja została zmieniona. Odśwież stronę i spróbuj ponownie." }, { status: 409 });
  }

  await admin.from("booking_history").insert({
    booking_id: id,
    event: `Edycja przez firmę: ${changes.join("; ") || "zapisano dane"}`,
    created_by: user.id
  });

  await syncBookingCalendar(admin, data);

  if (changes.length) {
    await sendAdminPush(admin, {
      title: "✏️ ZMIANA REZERWACJI B2B",
      body: `${data.booking_number} · ${data.customer_name} · ${changes.slice(0, 2).join(" · ")}`,
      url: `/panel/rezerwacje/${data.id}`,
      tag: `admin-company-edit-${data.id}-${data.updated_at}`
    }).catch((pushError) => console.error("Admin push po edycji B2B:", pushError));
  }

  if (paymentMethodChanged) {
    try {
      const label = companyPaymentMethodLabel;
      await sendMattEmail({
        to: "kontakt@matt-transport.pl",
        subject: `B2B · ZMIANA PŁATNOŚCI DO POTWIERDZENIA · ${data.booking_number}`,
        html: htmlUpdate(data.booking_number, `Firma zgłosiła zmianę: ${label(current.payment_method)} → ${label(paymentMethod)}. Rezerwacja oczekuje na ponowne potwierdzenie w panelu MATT TRANSPORT.`)
      });
    } catch (error) {
      console.error("Admin email after B2B payment method change:", error);
    }
  }

  if (current.driver_id && changes.length) {
    const routeText =
      data.service_type === "from_airport"
        ? `${data.airport_label} → ${data.pickup_address}`
        : `${data.pickup_address} → ${data.airport_label}`;

    await sendDriverPush(admin, current.driver_id, {
      title: "⚠ ZMIANA W KURSIE B2B",
      body:
        `${data.travel_date} ${String(data.travel_time || "").slice(0, 5)} · ` +
        `${data.customer_name} · ${routeText}`,
      url: `/kierowca?booking=${data.id}`,
      tag: `booking-${data.id}`,
      bookingId: data.id,
      eventKey: `company-edit:${data.id}:${data.updated_at}`
    }).catch((pushError) => {
      console.error("Driver push po edycji B2B:", pushError);
    });
  }

  if (current.return_driver_id && current.return_driver_id !== current.driver_id && changes.length) {
    await sendDriverPush(admin, current.return_driver_id, {
      title: "⚠ ZMIANA KURSU POWROTNEGO B2B",
      body: `${data.return_date || data.travel_date} ${String(data.return_time || data.travel_time || "").slice(0, 5)} · ${data.customer_name}`,
      url: `/kierowca?booking=${data.id}`,
      tag: `booking-${data.id}-return`,
      bookingId: data.id,
      eventKey: `company-edit-return:${data.id}:${data.updated_at}`
    }).catch((pushError) => console.error("Return driver push po edycji B2B:", pushError));
  }

  const { data: companyForMail } = await admin
    .from("companies")
    .select("email")
    .eq("id", membership.company_id)
    .single();

  if (companyForMail?.email && changes.length) {
    try {
      await sendMattEmail({
        to: companyForMail.email,
        ...companyBookingUpdateEmail("updated", data)
      });
    } catch (error) {
      console.error("E-mail po edycji B2B:", error);
    }
  }

  return json(data);
}
