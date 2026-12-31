import { clubQuote } from "@/lib/clubPrice";
import { bookingDateTime, bookingScheduleChanged, pastBookingDateMessage } from "@/lib/bookingDateTime";
import { bookingHasReturnLeg } from "@/lib/bookingOps";
import { quotePublicMultiStopRoute } from "@/lib/publicRouteQuote";
import {publicRouteSnapshot} from "@/lib/multiStopRoutes";
import {PUBLIC_BOOKING_BASE_ADDRESS} from "@/lib/bookingRouteBase";
import {calculateQuote} from "@/lib/pricing";
import {bookingRouteText} from "@/lib/bookingRoute";
import { customerJson, requestCustomerLocale } from "@/lib/customerErrors";
import { NextRequest, NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { sendMattEmail } from "@/lib/email";
import { getAirportPricing } from "@/lib/airportPricingServer";
import { expireCheckoutSession, expireCheckoutSessionForChange } from "@/lib/stripeServer";
import { syncBookingCalendar } from "@/lib/googleCalendar";
import { sendBookingNotification } from "@/lib/customerNotifications";
import { cancelledEmail } from "@/lib/emailTemplates";
import { quoteWithSavedBillingLines } from "@/lib/companyBookingAdjustments";
import { bookingPricingFields, calculateCompanyQuote } from "@/lib/companyPricing";
import { sendDriverPush } from "@/lib/pushServer";

const EDITABLE_STATUSES = ["pending", "confirmed", "assigned"];

function cleanNip(value: unknown) {
  return String(value ?? "").replace(/\D/g, "").slice(0, 10);
}

function escapeHtml(value: unknown) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

function displayDate(value: unknown) {
  if (!value) return "—";
  const text = String(value);
  const date = new Date(text);
  return Number.isFinite(date.getTime())
    ? date.toLocaleDateString("pl-PL")
    : text;
}

function displayTime(value: unknown) {
  if (!value) return "—";
  return String(value).slice(0, 5);
}

function displayValue(value: unknown) {
  const text = String(value ?? "").trim();
  return text || "—";
}

async function getBooking(token: string) {
  const admin = createAdminClient();
  const { data } = await admin
    .from("bookings")
    .select("*,drivers:drivers!bookings_driver_id_fkey(full_name,phone),vehicles:vehicles!bookings_vehicle_id_fkey(name,registration)")
    .eq("customer_access_token", token)
    .single();
  return data;
}

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ token: string }> }
) {
  let responseLocale=requestCustomerLocale(_req);
  const json=(payload:any,init?:ResponseInit)=>customerJson(responseLocale,payload,init);
  const { token } = await params;
  const booking = await getBooking(token);

  if (!booking) {
    return json({ error: "Rezerwacja nie istnieje lub link wygasł." }, { status: 404 });
  }

  return json({
    booking,
    editable: EDITABLE_STATUSES.includes(booking.status),
    cancellable: EDITABLE_STATUSES.includes(booking.status)
  });
}

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ token: string }> }
) {
  let responseLocale=requestCustomerLocale(req);
  const json=(payload:any,init?:ResponseInit)=>customerJson(responseLocale,payload,init);
  const { token } = await params;
  const admin = createAdminClient();
  const booking = await getBooking(token);

  if (!booking) {
    return json({ error: "Rezerwacja nie istnieje lub link wygasł." }, { status: 404 });
  }

  if (!EDITABLE_STATUSES.includes(booking.status)) {
    return json(
      { error: "Ta rezerwacja jest już w realizacji i nie może być samodzielnie edytowana." },
      { status: 409 }
    );
  }

  const body = await req.json();
 responseLocale=requestCustomerLocale(req,body?.locale);
  const travelDate = body.travelDate ?? booking.travel_date;
  const travelTime = body.travelTime ?? booking.travel_time;
  const roundtrip = bookingHasReturnLeg(booking);
  const returnDate = roundtrip ? body.returnDate ?? booking.return_date : null;
  const returnTime = roundtrip ? body.returnTime ?? booking.return_time : null;
  const departureChanged = bookingScheduleChanged(travelDate, travelTime, booking.travel_date, booking.travel_time);
  const returnChanged = bookingScheduleChanged(returnDate, returnTime, booking.return_date, booking.return_time);
  if (departureChanged || returnChanged) {
    const departure = bookingDateTime(travelDate, travelTime);
    if (!departure) return json({ error: "Podaj prawidłowy termin wyjazdu." }, { status: 400 });
    const now = Date.now();
    if (departureChanged && departure.getTime() <= now) return json({ error: pastBookingDateMessage }, { status: 400 });
    if (roundtrip) {
      const back = bookingDateTime(returnDate, returnTime);
      if (!back || back.getTime() <= departure.getTime()) {
        return json({ error: "Termin powrotu musi być późniejszy niż wyjazd." }, { status: 400 });
      }
      if (returnChanged && back.getTime() <= now) return json({ error: pastBookingDateMessage }, { status: 400 });
    }
  }

  const wasPaid = booking.payment_status === "paid";
  const isB2B = Boolean(booking.company_id);
  if (isB2B && (wasPaid || ["review", "refunded"].includes(booking.payment_status) || booking.payment_paid_at || booking.payment_intent_id)) {
    return json({ error: "Skontaktuj się z MATT TRANSPORT, aby zmienić rezerwację z zaksięgowaną płatnością." }, { status: 409 });
  }
  const passengers = Math.max(1, Math.min(8, Number(body.passengers ?? booking.passengers)));
  const vehicleType = passengers > 3 ? "bus" : String(body.vehicleType ?? booking.vehicle_type);
  const pickupAddress = String(body.pickupAddress ?? booking.pickup_address).trim();

  let invoiceRequired = isB2B ? true : Boolean(body.invoiceRequired ?? booking.invoice_required);
  const nip = !isB2B && invoiceRequired ? cleanNip(body.companyNip) : booking.company_nip ?? null;

  if (!isB2B && invoiceRequired && nip?.length !== 10) {
    return json({ error: "Podaj poprawny 10-cyfrowy NIP." }, { status: 400 });
  }

  const airport = String(booking.airport_key);
  const airportPricing = await getAirportPricing(admin, airport, { includeInactive: true });
  if (!airportPricing) {
    return json({ error: "Nie udało się odczytać cennika tej rezerwacji. Skontaktuj się z MATT TRANSPORT." }, { status: 400 });
  }

  const routeChanged = pickupAddress !== String(booking.pickup_address ?? "").trim();
  const dateChanged = departureChanged || returnChanged;

  let total = Number(booking.total_price || 0);
  let priceChanged = false;
  let pricingUpdate: Record<string, unknown> = {};

  if (!routeChanged && vehicleType === booking.vehicle_type && invoiceRequired === Boolean(booking.invoice_required || isB2B)) {
    // Contact/date edits retain the agreed fare, including confirmed and paid bookings.
  } else if (isB2B) {
    try {
      // B2B zawsze przeliczamy po siedzibie kontrahenta i po wersji warunków
      // zapisanej na tej rezerwacji. Klient nie może podać własnego dystansu/ceny.
      const baseQuote = await calculateCompanyQuote(admin, {
        companyId: booking.company_id,
        pickupAddress,
        airportKey: airport,
        vehicleType,
        serviceType: booking.service_type,
        termsId: booking.company_pricing_terms_id || null,
        routeStops: booking.pricing_snapshot?.route_stops,
        additionalStopAddress: booking.additional_stop_address, additionalStopPrimary: booking.additional_stop_primary, additionalStopReturn: booking.additional_stop_return,
        allowInactiveAirport: true
      });
      const quote = quoteWithSavedBillingLines(baseQuote, booking.pricing_snapshot);
      pricingUpdate = bookingPricingFields(quote);
      total = quote.gross;
      const oldGross = Number(booking.price_gross ?? booking.total_price ?? 0);
      priceChanged = Math.round(oldGross * 100) !== Math.round(total * 100);
    } catch (error) {
      return json(
        { error: error instanceof Error ? error.message : "Nie udało się przeliczyć wyceny B2B." },
        { status: 400 }
      );
    }
  } else {
    const saved=booking.pricing_snapshot;
    const stops=saved?.route_stops ?? {
      outbound: booking.additional_stop_address && booking.additional_stop_primary ? [booking.additional_stop_address] : [],
      inbound: booking.additional_stop_address && booking.additional_stop_return ? [booking.additional_stop_address] : []
    };
    try {
      // For a date/contact edit the saved route remains authoritative.
      const updatedRoute=await quotePublicMultiStopRoute({
        baseAddress:PUBLIC_BOOKING_BASE_ADDRESS, pickupAddress,airportAddress:airportPricing.route_address,
        serviceType:booking.service_type,outboundStops:stops.outbound,inboundStops:stops.inbound
      });
      const snapshot=updatedRoute ? { clubModel:saved?.clubModel, ...publicRouteSnapshot(booking.service_type,updatedRoute), billable_km:updatedRoute.billableKm,
        pickup_billable_km:updatedRoute.pickupBillableKm, stop_billable_km:updatedRoute.stopBillableKm, free_pickup_km:30 } : saved;
      const rawQuote=calculateQuote({serviceType:booking.service_type,airport,vehicleType,distanceKm:0,invoiceRequired,
        pickupBillableKm:Number(snapshot.pickup_billable_km ?? 0),
        additionalStopCount:stops.outbound.length+stops.inbound.length,additionalStopExtraKm:Number(snapshot.stop_billable_km ?? snapshot.route_detour_km),
        priceRow:{car:airportPricing.car_price,bus:airportPricing.bus_price}});
      const q=clubQuote(rawQuote,saved?.clubModel==="discount");
      total=q.totalPrice;priceChanged=Math.round(total*100)!==Math.round(Number(booking.total_price)*100);
      pricingUpdate={pricing_snapshot:snapshot,base_price:q.basePrice,extra_price:q.extraPrice,
        additional_stop_fee:q.additionalStopFee,additional_stop_extra_price:q.additionalStopExtraPrice,
        ...(updatedRoute ? {additional_stop_primary_extra_km:booking.service_type==="from_airport" ? updatedRoute.inbound.detourKm : updatedRoute.outbound.detourKm,
          additional_stop_return_extra_km:booking.service_type==="roundtrip" ? updatedRoute.inbound.detourKm : 0} : {}),
        total_price:total,vat_price:q.vatPrice};
    } catch {return json({error:"Nie udało się obliczyć trasy."},{status:400});}
  }

  const vehicleChanged = String(booking.vehicle_type ?? "") !== vehicleType;
  const requiresReconfirmation = routeChanged || dateChanged || vehicleChanged || priceChanged;

  if (requiresReconfirmation && !wasPaid) {
    try {
      if (isB2B) await expireCheckoutSessionForChange(booking.payment_checkout_session_id);
      else await expireCheckoutSession(booking.payment_checkout_session_id);
    } catch {
      return json({ error: "Płatność wymaga weryfikacji przez MATT TRANSPORT." }, { status: 409 });
    }
  }

  const newStatus = requiresReconfirmation ? "pending" : booking.status;

  const oldVehicleLabel = booking.vehicle_type === "bus" ? "Bus" : "Samochód";
  const newVehicleLabel = vehicleType === "bus" ? "Bus" : "Samochód";
  const oldInvoice = booking.invoice_required ? "Tak" : "Nie";
  const newInvoice = invoiceRequired ? "Tak" : "Nie";

  const changes: Array<{ label: string; oldValue: string; newValue: string }> = [];

  const addChange = (label: string, oldValue: unknown, newValue: unknown) => {
    const oldText = displayValue(oldValue);
    const newText = displayValue(newValue);
    if (oldText !== newText) changes.push({ label, oldValue: oldText, newValue: newText });
  };

  addChange("Adres odbioru", booking.pickup_address, pickupAddress);
  addChange(
    "Termin",
    `${displayDate(booking.travel_date)} ${displayTime(booking.travel_time)}`,
    `${displayDate(body.travelDate ?? booking.travel_date)} ${displayTime(body.travelTime ?? booking.travel_time)}`
  );
  addChange(
    "Termin powrotu",
    `${displayDate(booking.return_date)} ${displayTime(booking.return_time)}`,
    `${displayDate(returnDate)} ${displayTime(returnTime)}`
  );
  addChange("Numer lotu", booking.flight_number, String(body.flightNumber ?? "").trim());
  addChange("Numer lotu powrotnego", booking.return_flight_number, String(body.returnFlightNumber ?? "").trim());
  addChange("Liczba pasażerów", booking.passengers, passengers);
  addChange("Pojazd", oldVehicleLabel, newVehicleLabel);
  addChange("Faktura VAT", oldInvoice, newInvoice);
  if (!isB2B) addChange("NIP", booking.company_nip, nip);
  addChange("Uwagi", booking.notes, String(body.notes ?? "").trim() || "—");

  const update = {
    pickup_address: pickupAddress,
    travel_date: travelDate,
    travel_time: travelTime,
    return_date: returnDate,
    return_time: returnTime,
    flight_number: String(body.flightNumber ?? "").trim() || null,
    return_flight_number: String(body.returnFlightNumber ?? "").trim() || null,
    passengers,
    vehicle_type: vehicleType,
    invoice_required: invoiceRequired,
    company_nip: nip,
    notes: String(body.notes ?? "").trim() || null,
    ...pricingUpdate,
    status: newStatus,
    ...(requiresReconfirmation
      ? wasPaid
        ? priceChanged
          ? {
              payment_status: "review",
              payment_review_reason:
                `Klient zmienił opłaconą rezerwację. ` +
                `Kwota zapłacona: ${(Number(booking.payment_amount_cents ?? Math.round(Number(booking.total_price || 0) * 100)) / 100).toFixed(2)} zł. ` +
                `Nowa kwota: ${total.toFixed(2)} zł${isB2B ? " brutto" : ""}. Sprawdź dopłatę lub zwrot.`,
              payment_last_error: null
            }
          : {
              payment_status: "paid",
              payment_review_reason: null,
              payment_last_error: null
            }
        : {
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
    customer_last_edited_at: new Date().toISOString(),
    updated_at: new Date().toISOString()
  };

  let save = admin.from("bookings").update(update).eq("id", booking.id);
  if (isB2B) save = booking.updated_at == null ? save.is("updated_at", null) : save.eq("updated_at", booking.updated_at);
  const { data: updated, error } = await save.select("*").single();

  if (isB2B && error?.code === "PGRST116") {
    return json({ error: "Rezerwacja została zmieniona. Odśwież stronę i spróbuj ponownie." }, { status: 409 });
  }
  if (error || !updated) {
    return json({ error: error?.message || "Błąd zapisu." }, { status: 500 });
  }

  const oldDisplayed = Number(isB2B ? (booking.price_gross ?? booking.total_price) : booking.total_price || 0);
  if (priceChanged) {
    addChange(
      "Cena",
      `${oldDisplayed.toFixed(2)} zł${isB2B ? " brutto" : ""}`,
      `${total.toFixed(2)} zł${isB2B ? " brutto" : ""}`
    );
  }

  const changeSummary =
    changes.length > 0
      ? changes.map((change) => `${change.label}: ${change.oldValue} → ${change.newValue}`).join("\n")
      : "Klient otworzył edycję, ale nie zmienił danych.";

  const rows = changes.length > 0
    ? changes.map((change) => `
        <tr>
          <td style="padding:10px 12px;border-top:1px solid #343b49"><strong>${escapeHtml(change.label)}</strong></td>
          <td style="padding:10px 12px;border-top:1px solid #343b49;color:#ffb7b7"><strong>${escapeHtml(change.oldValue)}</strong></td>
          <td style="padding:10px 12px;border-top:1px solid #343b49;color:#bcebd0"><strong>${escapeHtml(change.newValue)}</strong></td>
        </tr>`).join("")
    : `
        <tr>
          <td colspan="3" style="padding:12px;border-top:1px solid #343b49;color:#b8becb">Brak zmienionych pól.</td>
        </tr>`;

  await admin.from("booking_history").insert({
    booking_id: booking.id,
    event:
      `KLIENT ZMIENIŁ REZERWACJĘ${requiresReconfirmation ? " · WYMAGA PONOWNEGO POTWIERDZENIA" : ""}\n${changeSummary}`,
    created_by: null
  });

  await syncBookingCalendar(admin, updated);

  const driverRelevantChange =
    routeChanged ||
    dateChanged ||
    vehicleChanged ||
    String(booking.flight_number || "") !== String(updated.flight_number || "") ||
    String(booking.return_date || "") !== String(updated.return_date || "") ||
    String(booking.return_time || "") !== String(updated.return_time || "") ||
    String(booking.return_flight_number || "") !== String(updated.return_flight_number || "") ||
    String(booking.notes || "") !== String(updated.notes || "") ||
    Number(booking.passengers || 0) !== Number(updated.passengers || 0);

  if (booking.driver_id && driverRelevantChange) {
    const routeText = bookingRouteText(updated);

    await sendDriverPush(admin, booking.driver_id, {
      title: "⚠ KURS ZMIENIONY PRZEZ KLIENTA",
      body:
        `${updated.travel_date} ${String(updated.travel_time || "").slice(0, 5)} · ` +
        `${updated.customer_name} · ${routeText}`,
      url: `/kierowca?booking=${updated.id}`,
      tag: `booking-${updated.id}`,
      bookingId: updated.id,
      eventKey: `client-edit:${updated.id}:${updated.updated_at}`
    }).catch((pushError) => {
      console.error("Driver push po edycji klienta:", pushError);
    });
  }

  if (booking.return_driver_id && booking.return_driver_id !== booking.driver_id && driverRelevantChange) {
    await sendDriverPush(admin, booking.return_driver_id, {
      title: "⚠ KURS POWROTNY ZMIENIONY PRZEZ KLIENTA",
      body: `${updated.return_date || updated.travel_date} ${String(updated.return_time || updated.travel_time || "").slice(0, 5)} · ${updated.customer_name}`,
      url: `/kierowca?booking=${updated.id}`,
      tag: `booking-${updated.id}-return`,
      bookingId: updated.id,
      eventKey: `client-edit-return:${updated.id}:${updated.updated_at}`
    }).catch((pushError) => console.error("Return driver push po edycji klienta:", pushError));
  }

  const panelBase = process.env.NEXT_PUBLIC_APP_URL || "https://panel.matt-transport.pl";
  const adminUrl = `${panelBase.replace(/\/$/, "")}/panel/rezerwacje/${booking.id}`;

  try {
    await sendMattEmail({
      to: process.env.ADMIN_EMAIL || "kontakt@matt-transport.pl",
      subject: `⚠ KLIENT ZMIENIŁ REZERWACJĘ · ${booking.booking_number}`,
      html: `
        <div style="font-family:Arial,sans-serif;background:#0b0e13;color:#fff;padding:28px">
          <div style="max-width:760px;margin:auto;background:#151923;border:1px solid #343b49;border-radius:16px;padding:28px">
            <h2 style="color:#f1d28b;margin-top:0">MATT TRANSPORT</h2>
            <h1 style="margin-bottom:8px">⚠ KLIENT ZMIENIŁ REZERWACJĘ</h1>
            <p>Numer: <strong>${escapeHtml(booking.booking_number)}</strong></p>
            <p style="padding:14px;border-radius:10px;background:${requiresReconfirmation ? "#493915" : "#202733"};color:${requiresReconfirmation ? "#ffe5a3" : "#fff"}">
              <strong>${requiresReconfirmation ? "WYMAGA PONOWNEGO POTWIERDZENIA" : "ZMIANA ZAPISANA"}</strong>
            </p>
            <h3 style="color:#f1d28b">CO DOKŁADNIE SIĘ ZMIENIŁO:</h3>
            <table style="width:100%;border-collapse:collapse;background:#10141b;border:1px solid #343b49;border-radius:10px;overflow:hidden">
              <thead>
                <tr>
                  <th style="padding:10px 12px;text-align:left;color:#b8becb">Pole</th>
                  <th style="padding:10px 12px;text-align:left;color:#ffb7b7">BYŁO</th>
                  <th style="padding:10px 12px;text-align:left;color:#bcebd0">JEST</th>
                </tr>
              </thead>
              <tbody>${rows}</tbody>
            </table>
            ${isB2B ? `<p>Aktualna wycena: <strong>${Number(updated.price_net ?? 0).toFixed(2)} zł netto + VAT 8% = ${Number(updated.price_gross ?? updated.total_price).toFixed(2)} zł brutto.</strong></p>` : ""}
            ${wasPaid && priceChanged ? `<p style="padding:14px;border-radius:10px;background:#493915;color:#ffe5a3"><strong>UWAGA: rezerwacja była opłacona, a cena się zmieniła.</strong> Płatność ma status DO WERYFIKACJI — sprawdź dopłatę lub zwrot.</p>` : ""}
            <p><a href="${adminUrl}" style="display:inline-block;background:#d5ae5d;color:#111;padding:13px 18px;border-radius:10px;text-decoration:none;font-weight:bold">OTWÓRZ REZERWACJĘ W PANELU</a></p>
          </div>
        </div>`
    });
  } catch (mailError) {
    console.error("E-mail po edycji klienta:", mailError);
  }

  return json({
    booking: updated,
    requiresReconfirmation
  });
}

async function bookingRecipient(
  admin: any,
  booking: any
) {
  if (!booking.company_id) {
    return booking.email
      ? String(booking.email).trim()
      : null;
  }

  const { data: company } = await admin
    .from("companies")
    .select("email")
    .eq("id", booking.company_id)
    .maybeSingle();

  if (company?.email) {
    return String(company.email).trim();
  }

  if (booking.ordered_by_user_id) {
    const { data: account } =
      await admin.auth.admin.getUserById(
        booking.ordered_by_user_id
      );

    if (account?.user?.email) {
      return account.user.email;
    }
  }

  return null;
}

export async function DELETE(
  _req: NextRequest,
  { params }: { params: Promise<{ token: string }> }
) {
  let responseLocale=requestCustomerLocale(_req);
  const json=(payload:any,init?:ResponseInit)=>customerJson(responseLocale,payload,init);
  const { token } = await params;
  const admin = createAdminClient();
  const booking = await getBooking(token);

  if (!booking) {
    return json(
      { error: "Rezerwacja nie istnieje lub link wygasł." },
      { status: 404 }
    );
  }

  if (!EDITABLE_STATUSES.includes(booking.status)) {
    return json(
      {
        error:
          booking.status === "cancelled"
            ? "Ta rezerwacja jest już anulowana."
            : "Rezerwacja jest już w realizacji lub zakończona. W sprawie anulowania skontaktuj się z MATT TRANSPORT: +48 691 242 691."
      },
      { status: 409 }
    );
  }

  const wasPaid =
    booking.payment_status === "paid" ||
    booking.payment_status === "review";

  if (!wasPaid && booking.payment_checkout_session_id) {
    try {
      await expireCheckoutSession(
        booking.payment_checkout_session_id
      );
    } catch (error) {
      console.error(
        "Anulowanie sesji Stripe przy rezygnacji klienta:",
        error
      );
    }
  }

  const now = new Date().toISOString();
  const update: any = {
    status: "cancelled",
    updated_at: now,
    customer_last_edited_at: now
  };

  if (wasPaid) {
    update.payment_status = "review";
    update.payment_review_reason =
      "Klient samodzielnie anulował opłaconą rezerwację. Sprawdź warunki anulacji i ewentualny zwrot.";
    update.payment_last_error = null;
  }

  const { data: updated, error } = await admin
    .from("bookings")
    .update(update)
    .eq("id", booking.id)
    .select("*")
    .single();

  if (error || !updated) {
    return json(
      { error: error?.message ?? "Nie udało się anulować rezerwacji." },
      { status: 500 }
    );
  }

  await admin.from("booking_history").insert({
    booking_id: booking.id,
    event: wasPaid
      ? "Klient ANULOWAŁ rezerwację przez link. Rezerwacja była opłacona — płatność oznaczono DO WERYFIKACJI (ewentualny zwrot)."
      : "Klient ANULOWAŁ rezerwację przez link.",
    created_by: null
  });

  const calendarResult =
    await syncBookingCalendar(admin, updated);

  if (booking.driver_id) {
    await sendDriverPush(admin, booking.driver_id, {
      title: "⛔ KURS ANULOWANY",
      body: `${booking.travel_date} ${String(booking.travel_time || "").slice(0, 5)} · ${booking.customer_name}`,
      url: `/kierowca?booking=${booking.id}`,
      tag: `booking-${booking.id}`,
      bookingId: booking.id,
      eventKey: `client-cancel:${booking.id}:${updated.updated_at}`
    }).catch((pushError) => {
      console.error("Driver push po anulowaniu klienta:", pushError);
    });
  }

  if (booking.return_driver_id && booking.return_driver_id !== booking.driver_id) {
    await sendDriverPush(admin, booking.return_driver_id, {
      title: "⛔ KURS POWROTNY ANULOWANY",
      body: `${booking.return_date || booking.travel_date} ${String(booking.return_time || booking.travel_time || "").slice(0, 5)} · ${booking.customer_name}`,
      url: `/kierowca?booking=${booking.id}`,
      tag: `booking-${booking.id}-return`,
      bookingId: booking.id,
      eventKey: `client-cancel-return:${booking.id}:${updated.updated_at}`
    }).catch((pushError) => console.error("Return driver push po anulowaniu klienta:", pushError));
  }

  if (calendarResult.configured && calendarResult.synced) {
    await admin.from("booking_history").insert({
      booking_id: booking.id,
      event: calendarResult.deleted
        ? "Google Calendar: usunięto wydarzenie po anulowaniu przez klienta."
        : "Google Calendar: zsynchronizowano anulowanie.",
      created_by: null
    });
  }

  try {
    const pushResult = await sendBookingNotification(
      admin,
      updated,
      {
        kind: "cancelled",
        eventKey: `cancelled:self:${updated.id}:${updated.updated_at}`
      }
    );

    if (pushResult.sent) {
      await admin.from("booking_history").insert({
        booking_id: booking.id,
        event: "Wysłano Push potwierdzający anulowanie rezerwacji.",
        created_by: null
      });
    }
  } catch (pushError) {
    console.error("Push po anulowaniu przez klienta:", pushError);
  }

  const recipient = await bookingRecipient(admin, updated);
  const customerTemplate = cancelledEmail(updated);
  const customerMail = await sendMattEmail({
    to: recipient as any,
    subject: customerTemplate.subject,
    html: customerTemplate.html
  });

  await admin.from("booking_history").insert({
    booking_id: booking.id,
    event: customerMail.sent
      ? `Wysłano e-mail: ${customerTemplate.subject}`
      : `BŁĄD e-mail anulowania do klienta/firmy: ${customerMail.error || "nieznany błąd"}`,
    created_by: null
  });

  const panelBase =
    process.env.NEXT_PUBLIC_APP_URL ||
    "https://panel.matt-transport.pl";
  const adminUrl =
    `${panelBase.replace(/\/$/, "")}/panel/rezerwacje/${booking.id}`;

  const adminMail = await sendMattEmail({
    to: process.env.ADMIN_EMAIL || "kontakt@matt-transport.pl",
    subject: `ANULOWANA PRZEZ KLIENTA · ${booking.booking_number}`,
    html: `
      <div style="margin:0;padding:32px 14px;background:#0b0e13;font-family:Arial,sans-serif;color:#f7f7f7">
        <div style="max-width:680px;margin:auto;background:#151923;border:1px solid #343b49;border-radius:18px;padding:28px">
          <div style="font-size:20px;font-weight:800;color:#f1d28b">MATT TRANSPORT</div>
          <h1 style="margin:18px 0;color:#fff">Klient anulował rezerwację</h1>
          <p>Numer: <strong>${booking.booking_number}</strong></p>
          <p>Klient: <strong>${booking.customer_name || "—"}</strong></p>
          <p>Termin: <strong>${booking.travel_date} ${String(booking.travel_time || "").slice(0,5)}</strong></p>
          ${
            wasPaid
              ? `<p style="padding:14px;border-radius:10px;background:#493915;color:#ffe5a3"><strong>UWAGA:</strong> rezerwacja była opłacona. Płatność ma status DO WERYFIKACJI — sprawdź ewentualny zwrot.</p>`
              : ""
          }
          <p style="margin-top:20px">
            <a href="${adminUrl}" style="display:inline-block;background:#d5ae5d;color:#111;padding:13px 18px;border-radius:10px;text-decoration:none;font-weight:bold">OTWÓRZ REZERWACJĘ W PANELU</a>
          </p>
        </div>
      </div>`
  });

  await admin.from("booking_history").insert({
    booking_id: booking.id,
    event: adminMail.sent
      ? "Wysłano e-mail do MATT o anulowaniu przez klienta."
      : `BŁĄD e-mail do MATT o anulowaniu: ${adminMail.error || "nieznany błąd"}`,
    created_by: null
  });

  return json({
    ok: true,
    booking: updated,
    payment_requires_review: wasPaid,
    email_sent: customerMail.sent,
    admin_email_sent: adminMail.sent,
    calendar_deleted: Boolean(calendarResult.deleted)
  });
}
