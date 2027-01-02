import { companyPaymentMethodLabel, permitsClientOnlinePayment } from "@/lib/companyPaymentMethod";
import { createHash } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { apiAdmin } from "@/lib/apiAdmin";
import {
  canEditCompanyBooking, companyBookingEditValues, companyBookingFinancialLock,
  editLabels, readCompanyBookingEdit, routeFields, scheduleFields
} from "@/lib/adminCompanyBooking";
import { billWithLines } from "@/lib/companyBookingAdjustments";
import { bookingPricingFields, calculateCompanyQuote } from "@/lib/companyPricing";
import { readBookingReview, signBookingReview } from "@/lib/adminCompanyBookingReview";
import { isPastBookingDate, pastBookingDateMessage } from "@/lib/bookingDateTime";
import {assignmentWarning,nearbyDates} from "@/lib/assignmentWarning";
import { bookingLegs } from "@/lib/dispatcherOps";
import { expireCheckoutSessionForChange } from "@/lib/stripeServer";
import { syncEditedCompanyBooking } from "@/lib/adminCompanyBookingCalendar";
import { sendDriverPush } from "@/lib/pushServer";
import { bookingRouteText } from "@/lib/bookingRoute";

export const maxDuration = 60;

const fail = (error: string, status = 400) => NextResponse.json({ error }, { status });
const stale = () => fail("Rezerwacja, płatność lub wycena uległa zmianie. Odśwież i sprawdź dane ponownie.", 409);
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const formattedMoney = (value: number) => `${value.toFixed(2)} zł`;

async function checkAssignments(admin: any, booking: any) {
  const legs = bookingLegs(booking);
  const dates = [...new Set(legs.flatMap((leg) => [leg.date, leg.operationalStartDate, leg.operationalEndDate]))];
  if (!dates.length || !legs.some((leg) => leg.driverId || leg.vehicleId)) return null;
  const vehicleIds = [...new Set(legs.flatMap((leg) => leg.vehicleId ? [leg.vehicleId] : []))];
  if (vehicleIds.length) {
    const { data: vehicles, error } = await admin.from("vehicles").select("name,seats").in("id", vehicleIds);
    if (error) throw new Error("Nie udało się sprawdzić liczby miejsc w pojazdach.");
    const tooSmall = vehicles?.find((vehicle: { name: string; seats: number }) => vehicle.seats <= booking.passengers);
    if (tooSmall) return `Pojazd ${tooSmall.name} ma zbyt mało miejsc. Zmień obsadę przed zapisaniem kursu.`;
  }

  const [primary, returns] = await Promise.all(["travel_date", "return_date"].map((column) =>
    admin.from("bookings").select("id,booking_number,travel_date,travel_time,return_date,return_time,service_type,driver_id,vehicle_id,return_driver_id,return_vehicle_id,status,distance_km,pricing_snapshot,airport_key,airport_label,destination_address,booking_source,pickup_address")
      .in(column, nearbyDates(dates)).neq("id", booking.id).not("status", "in", "(completed,cancelled)")
  ));
  if (primary.error || returns.error) throw new Error("Nie udało się sprawdzić zajętości obsady.");
  const nearby = new Map([...primary.data, ...returns.data].map((row) => [row.id, row]));
  return assignmentWarning(booking,Array.from(nearby.values()));

}

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await apiAdmin();
  if ("error" in auth) return fail(auth.error ?? "Brak uprawnień.", auth.status ?? 403);
  if (auth.profile.role !== "admin") return fail("Wymagane uprawnienia administratora.", 403);
  const { id } = await params;
  const body = await req.json().catch(() => null);
  if (!["preview", "save"].includes(body?.action)) return fail("Nieprawidłowa akcja.");

  const { admin } = auth;
  const { data: booking, error } = await admin.from("bookings").select("*").eq("id", id).maybeSingle();
  if (error) return fail("Nie udało się odczytać rezerwacji.", 500);
  if (!booking?.company_id) return fail("Nie znaleziono rezerwacji B2B.", 404);
  if (!canEditCompanyBooking(booking)) return fail("Ten kurs jest w realizacji, anulowany lub zarchiwizowany.", 409);
  if (booking.updated_at !== body.version) return stale();

  const { data: externalHold, error: holdError } = await admin.rpc("admin_b2b_has_financial_hold", { p_id: id });
  if (holdError) return fail("Nie udało się sprawdzić płatności i dokumentów.", 500);

  try {
    const before = companyBookingEditValues(booking);
    const next = readCompanyBookingEdit(body.values);
    const changed = (Object.keys(next) as (keyof typeof next)[]).filter((key) => !same(before[key], next[key]));
    const methodChanged = changed.includes("payment_method");
    if (methodChanged && (!["company_transfer", "employee_payment", "sl_company_online", "client_online"].includes(next.payment_method)
        || !await permitsClientOnlinePayment(admin, booking.company_id))) {
      return fail("Nieprawidłowy sposób płatności.");
    }
    if (next.payment_method === "client_online" && !next.email) {
      return fail("Podaj e-mail pasażera dla płatności online klienta.");
    }
    const completed = booking.status === "completed";
    const financiallyLocked = companyBookingFinancialLock(booking) || externalHold;
    const reprice = body.reprice === true || routeFields.some((key) => changed.includes(key));
    const routeOrTimeChanged = reprice || changed.some((key) => key !== "lines");

    if (completed && (reprice || changed.some((key) => key !== "lines"))) {
      return fail("W zakończonym kursie można edytować wyłącznie pozycje rozliczeniowe.", 409);
    }
    if (financiallyLocked && (reprice || changed.some((key) => !scheduleFields.some((field) => field === key)))) {
      return fail("Rozliczenie jest zablokowane. W aktywnym kursie można zmienić termin i numer lotu.", 409);
    }
    if (!completed) {
      const { data: progress, error: progressError } = await admin.from("booking_history").select("id")
        .eq("booking_id", id).like("event", "MATT DRIVER · %").not("event", "like", "MATT DRIVER · % · PRZYPISANY · %").limit(1);
      if (progressError) return fail("Nie udało się sprawdzić postępu kursu.", 500);
      if (progress?.length) return fail("Kierowca rozpoczął kurs. Edycja jest możliwa po jego zakończeniu w zakresie rozliczenia.", 409);
    }

    const changedDeparture = changed.includes("travel_date") || changed.includes("travel_time");
    const changedReturn = changed.includes("return_date") || changed.includes("return_time");
    if ((changedDeparture && isPastBookingDate(next.travel_date, next.travel_time)) ||
        (changedReturn && next.return_date && isPastBookingDate(next.return_date, next.return_time))) {
      return fail(pastBookingDateMessage);
    }

    const patch: Record<string, unknown> = {};
    for (const key of changed) {
      if (key !== "outbound" && key !== "inbound" && key !== "lines") patch[key] = key === "email" || key === "phone" ? next[key] : next[key] || null;
    }
    if (changed.includes("service_type") && next.service_type !== "roundtrip") {
      patch.return_driver_id = null;
      patch.return_vehicle_id = null;
    }
    // Detach the saved company contact so later notifications use the edited booking fields.
    if (changed.some((key) => key === "customer_name" || key === "email" || key === "phone")) {
      patch.company_employee_id = null;
    }
    const clearCheckout = !financiallyLocked && Boolean(booking.payment_checkout_session_id);
    const fingerprint = createHash("sha256").update(JSON.stringify({
      id, actor: auth.user.id, version: booking.updated_at, checkout: booking.payment_checkout_session_id,
      clearCheckout, financiallyLocked, reprice, values: next
    })).digest("hex");
    const review = body.action === "save" ? readBookingReview(body.reviewToken, fingerprint) : null;
    if (body.action === "save" && !review) return stale();

    // Use the reviewed Google Routes quote on save. A repeat request can return another route.
    const quote = review ? review.quote : reprice ? await calculateCompanyQuote(admin, {
      companyId: booking.company_id, pickupAddress: next.pickup_address, airportKey: next.airport_key,
      serviceType: next.service_type, vehicleType: next.vehicle_type, termsId: booking.company_pricing_terms_id,
      routeStops: { outbound: next.outbound, inbound: next.inbound },
      allowInactiveAirport: next.airport_key === before.airport_key
    }) : null;

    const oldPrice = Number(booking.price_gross ?? booking.total_price ?? 0);
    let price = { net: Number(booking.price_net ?? booking.pricing_snapshot?.price_net ?? (oldPrice - Number(booking.vat_price ?? 0))),
      vat: Number(booking.vat_price ?? 0), gross: oldPrice };
    if (quote || changed.includes("lines")) {
      const vatRate = Number(quote?.vatRate ?? booking.vat_rate ?? 8);
      const baseNet = Number(quote?.net ?? booking.pricing_snapshot?.net_before_manual_lines ?? price.net);
      price = billWithLines(baseNet, vatRate, next.lines);
      const snapshot = quote?.snapshot ?? booking.pricing_snapshot ?? {};
      Object.assign(patch, quote ? { ...bookingPricingFields(quote), airport_label: quote.airportLabel } : {}, {
        price_net: price.net, vat_price: price.vat, price_gross: price.gross, total_price: price.gross,
        pricing_snapshot: { ...snapshot, net_before_manual_lines: baseNet, manual_billing_lines: next.lines,
          price_net: price.net, vat_rate: vatRate, vat_amount: price.vat, price_gross: price.gross }
      });
    }

    if (!Object.keys(patch).length) return fail("Brak zmian do zapisania.");
    let warningText="";
    if (routeOrTimeChanged) {
      const conflict = await checkAssignments(admin, { ...booking, ...patch });
      if(typeof conflict==="string")return fail(conflict,409);
      if(conflict){
        if(body.action==="save" && body.acceptedConflict!==conflict.conflictKey)return NextResponse.json(conflict,{status:409});
        warningText=(body.action==="save"?"Zaakceptowano: ":"")+conflict.error;
      }
    }

    const changes = changed.map((key) => {
      const display = (value: unknown) => key === "payment_method" ? companyPaymentMethodLabel(value) : key === "lines" && Array.isArray(value)
        ? value.map((line) => `${line.label} (${line.kind === "discount" ? "−" : "+"}${formattedMoney(line.netCents / 100)} netto)`).join(", ") || "—"
        : (Array.isArray(value) ? value.join(" → ") : String(value ?? "").replace(/\s+/g, " ")) || "—";
      return `${editLabels[key]}: ${display(before[key])} → ${display(next[key])}`;
    });
    if(warningText)changes.push(warningText);
    if (methodChanged) changes.push("Zmiana sposobu płatności wymaga ponownego potwierdzenia.");
    if (quote) changes.push(`Przeliczono trasę: ${booking.distance_km ?? "—"} → ${quote.distanceKm} km`);
    if (quote || changed.includes("lines")) changes.push(`Brutto: ${formattedMoney(oldPrice)} → ${formattedMoney(price.gross)}`);

    if (body.action === "preview") {
      return NextResponse.json({
        price, oldPrice, changes, clearCheckout, reviewToken: signBookingReview(fingerprint, quote)
      });
    }

    if (clearCheckout) {
      try {
        await expireCheckoutSessionForChange(booking.payment_checkout_session_id);
      } catch {
        return fail("Stripe nie potwierdził wygaśnięcia płatności. Sprawdź jej stan przed ponowną edycją.", 409);
      }
    }

    const { data: revision, error: saveError } = await admin.rpc("admin_edit_b2b_booking", {
      p_id: id, p_actor: auth.user.id, p_expected_updated_at: booking.updated_at,
      p_expected_checkout: booking.payment_checkout_session_id, p_clear_checkout: clearCheckout,
      p_patch: patch, p_event: `ADMINISTRATOR ZMIENIŁ REZERWACJĘ B2B\n${changes.join("\n")}`
    });
    if (saveError) {
      console.error("Admin B2B edit database:", saveError.code);
      return fail("Zapis zmian się nie powiódł. Odśwież rezerwację.", 500);
    }
    if (!revision) return stale();

    const updated = { ...booking, ...patch, updated_at: revision };
    const calendar = syncEditedCompanyBooking(admin, id, revision).catch(() => false);
    if (!completed) {
      const recipients = new Map(bookingLegs(updated).filter((leg) => leg.driverId).map((leg) => [leg.driverId!, leg]));
      for (const leg of bookingLegs(booking)) {
        if (leg.driverId && !recipients.has(leg.driverId)) recipients.set(leg.driverId, leg);
      }
      await Promise.allSettled([...recipients].map(([driverId, leg]) =>
        sendDriverPush(admin, driverId, {
          title: "Zmieniono kurs B2B",
          body: `${booking.booking_number} · ${leg.date} ${leg.time} · ${bookingRouteText(updated, leg.kind)}`.slice(0, 200),
          url: `/kierowca?booking=${id}`, tag: `booking-${id}-${leg.kind}`,
          bookingId: id, eventKey: `admin-b2b-edit:${id}:${revision}:${driverId}`
        })
      ));
    }
    return NextResponse.json({ ok: true, calendarSynced: await calendar });
  } catch (caught) {
    return fail(caught instanceof Error ? caught.message : "Nie udało się przygotować edycji.");
  }
}
