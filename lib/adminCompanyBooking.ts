import { bookingDateTime } from "@/lib/bookingDateTime";
import { normalizeFlightNumber } from "@/lib/flightDisplay";
import { normalizeRouteStops } from "@/lib/routeDetourPolicy";
import { readBillingLines } from "@/lib/companyBookingAdjustments";

const transferTypes = ["to_airport", "from_airport", "roundtrip"];
const preTripStatuses = ["pending", "confirmed", "assigned"];

export function companyBookingFinancialLock(booking: any) {
  return ![null, undefined, "pending", "unpaid", "failed"].includes(booking.payment_status)
    || Boolean(booking.payment_paid_at || booking.payment_refunded_at || booking.payment_intent_id
      || booking.invoice_number || (booking.invoice_status && booking.invoice_status !== "not_invoiced")
      || (booking.payment_link && !booking.payment_checkout_session_id));
}

export function canEditCompanyBooking(booking: any) {
  return Boolean(booking.company_id && !booking.archived_at && transferTypes.includes(booking.service_type)
    && [...preTripStatuses, "completed"].includes(booking.status));
}

export function companyBookingEditValues(booking: any) {
  const savedStops = booking.pricing_snapshot?.route_stops;
  const stop = booking.additional_stop_address;
  return {
    service_type: String(booking.service_type),
    pickup_address: String(booking.pickup_address ?? ""),
    airport_key: String(booking.airport_key ?? ""),
    travel_date: String(booking.travel_date ?? ""),
    travel_time: String(booking.travel_time ?? "").slice(0, 5),
    return_date: String(booking.return_date ?? ""),
    return_time: String(booking.return_time ?? "").slice(0, 5),
    passengers: Number(booking.passengers),
    vehicle_type: String(booking.vehicle_type),
    customer_name: String(booking.customer_name ?? ""),
    phone: String(booking.phone ?? ""),
    email: String(booking.email ?? ""),
    flight_number: normalizeFlightNumber(booking.flight_number),
    return_flight_number: normalizeFlightNumber(booking.return_flight_number),
    notes: String(booking.notes ?? ""),
    payment_method: String(booking.payment_method ?? "company_transfer"),
    outbound: normalizeRouteStops(savedStops?.outbound ?? (stop && booking.additional_stop_primary ? [stop] : [])),
    inbound: normalizeRouteStops(savedStops?.inbound ?? (stop && booking.additional_stop_return ? [stop] : [])),
    lines: readBillingLines(booking.pricing_snapshot?.manual_billing_lines ?? [])
  };
}

export type CompanyBookingEditValues = ReturnType<typeof companyBookingEditValues>;
export const scheduleFields = ["travel_date", "travel_time", "return_date", "return_time", "flight_number", "return_flight_number"] as const;
export const routeFields = ["service_type", "pickup_address", "airport_key", "vehicle_type", "outbound", "inbound"] as const;

export const editLabels: Record<keyof CompanyBookingEditValues, string> = {
  service_type: "Rodzaj transferu", pickup_address: "Adres pasażera", airport_key: "Lotnisko",
  travel_date: "Data przejazdu", travel_time: "Godzina przejazdu",
  return_date: "Data powrotu", return_time: "Godzina powrotu", passengers: "Liczba pasażerów",
  vehicle_type: "Kategoria pojazdu", customer_name: "Imię i nazwisko pasażera", phone: "Telefon",
  email: "E-mail", flight_number: "Numer lotu", return_flight_number: "Numer lotu powrotnego",
  notes: "Uwagi", outbound: "Przystanki pierwszego przejazdu", inbound: "Przystanki powrotne",
  lines: "Pozycje rozliczeniowe", payment_method: "Sposób płatności"
};

export function readCompanyBookingEdit(value: any): CompanyBookingEditValues {
  function field(key: keyof CompanyBookingEditValues, max: number, required = false) {
    const input = value?.[key];
    if (typeof input !== "string" || input.length > max || (required && !input.trim())) {
      throw new Error(`Sprawdź pole „${editLabels[key]}”.`);
    }
    return input.trim();
  }

  const service = field("service_type", 20, true);
  const vehicle = field("vehicle_type", 10, true);
  const passengers = value?.passengers;
  if (!transferTypes.includes(service)) throw new Error("Wybierz rodzaj transferu.");
  if (!["car", "bus"].includes(vehicle) || !Number.isInteger(passengers) || passengers < 1 ||
      passengers > (vehicle === "bus" ? 8 : 3)) throw new Error("Dobierz pojazd do liczby pasażerów (samochód do 3, bus do 8).");

  const date = field("travel_date", 10, true);
  const time = field("travel_time", 5, true);
  const departure = bookingDateTime(date, time);
  if (!departure) throw new Error("Podaj prawidłową datę i godzinę przejazdu.");
  const roundtrip = service === "roundtrip";
  const returnDate = roundtrip ? field("return_date", 10, true) : "";
  const returnTime = roundtrip ? field("return_time", 5, true) : "";
  if (roundtrip) {
    const back = bookingDateTime(returnDate, returnTime);
    if (!back || back <= departure) throw new Error("Powrót musi nastąpić po pierwszym przejeździe.");
  }

  const email = field("email", 254);
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error("Podaj prawidłowy adres e-mail pasażera.");

  return {
    service_type: service, vehicle_type: vehicle, passengers,
    pickup_address: field("pickup_address", 400, true), airport_key: field("airport_key", 60, true),
    travel_date: date, travel_time: time, return_date: returnDate, return_time: returnTime,
    customer_name: field("customer_name", 150, true), phone: field("phone", 50), email,
    flight_number: normalizeFlightNumber(field("flight_number", 24)),
    return_flight_number: roundtrip ? normalizeFlightNumber(field("return_flight_number", 24)) : "",
    notes: field("notes", 4000),
    payment_method: field("payment_method", 32, true),
    outbound: normalizeRouteStops(value?.outbound), inbound: roundtrip ? normalizeRouteStops(value?.inbound) : [],
    lines: readBillingLines(value?.lines)
  };
}
