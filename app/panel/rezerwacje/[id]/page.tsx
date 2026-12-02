import { companyPaymentMethodLabel, isSlPoland } from "@/lib/companyPaymentMethod";
import AdminCompanyBookingEdit from "@/components/AdminCompanyBookingEdit";
import { canEditCompanyBooking, companyBookingEditValues, companyBookingFinancialLock } from "@/lib/adminCompanyBooking";
import { getAirportCatalog } from "@/lib/airportPricingServer";
import BookingReadMarker from "@/components/BookingReadMarker";
import PaymentLinkBox from "@/components/PaymentLinkBox";
import { notFound } from "next/navigation";
import PanelNav from "@/components/PanelNav";
import BookingAdminActions from "@/components/BookingAdminActions";
import BookingArchiveActions from "@/components/BookingArchiveActions";
import GeneralQuoteAdminCard from "@/components/GeneralQuoteAdminCard";
import { panelClient } from "@/lib/panel";
import { statusPl } from "@/lib/status";
import { isOverdueBooking, statusStageClass } from "@/lib/bookingOps";
import { bookingRouteText } from "@/lib/bookingRoute";
import FlightMonitorCard from "@/components/FlightMonitorCard";
import FlightAlertList from "@/components/FlightAlertList";
import GoogleCalendarSyncCard from "@/components/GoogleCalendarSyncCard";
import CustomerCommunicationCard from "@/components/CustomerCommunicationCard";
import { quickSmsUrl, quickWhatsAppUrl } from "@/lib/customerNotifications";
import B2BPricingSnapshotCard from "@/components/B2BPricingSnapshotCard";
import BookingDocumentsCard from "@/components/BookingDocumentsCard";
import GrowthSourceCard from "@/components/GrowthSourceCard";

function vehicleLabel(value: unknown) {
  if (value === "bus") return "Bus do 8 osób";
  if (value === "coach") return "Autokar do 30 osób";
  if (value === "auto") return "Do doboru przez MATT";
  return "Samochód osobowy";
}

function paymentStatusShort(booking: any) {
  const status = String(booking.payment_status || "pending").toLowerCase();
  if (status === "paid") return "✓ OPŁACONO";
  if (status === "failed") return "NIEUDANA";
  if (status === "refunded") return "ZWROT";
  if (status === "review") return "DO WERYFIKACJI";
  return "DO ZAPŁATY";
}

function quoteStatusShort(status: unknown) {
  if (status === "accepted") return "✓ ZAAKCEPTOWANA";
  if (status === "rejected") return "✕ REZYGNACJA";
  if (status === "priced") return "OCZEKUJE NA KLIENTA";
  return "WYMAGA WYCENY";
}

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { s, profile } = await panelClient();

  const [
    { data: booking }, { data: drivers }, { data: vehicles }, { data: history }
  ] = await Promise.all([
    s.from("bookings").select("*").eq("id", id).single(),
    s.from("drivers").select("id,full_name,phone").order("full_name"),
    s.from("vehicles").select("id,name,registration").order("name"),
    s.from("booking_history").select("*").eq("booking_id", id).order("created_at", { ascending: false }).limit(30)
  ]);

  if (!booking) notFound();
  const general = Boolean(booking.destination_address) || booking.booking_source === "public_general";

  const allowB2BEdit = profile.role === "admin" && canEditCompanyBooking(booking);
  const [airports, financialHold, paymentCompany] = allowB2BEdit ? await Promise.all([
    getAirportCatalog(s),
    s.rpc("admin_b2b_has_financial_hold", { p_id: id }),
    s.from("companies").select("name").eq("id", booking.company_id).maybeSingle()
  ]) : [[], null, null];

  const { data: bookingDocuments } = booking.company_id
    ? await s.from("company_booking_documents").select("*").eq("booking_id", id).order("created_at", { ascending: false })
    : { data: [] as any[] };

  const [{ data: customerPushLogs }, { count: activeCustomerPush }] = await Promise.all([
    s.from("customer_push_notification_log").select("*").eq("booking_id", id).order("created_at", { ascending: false }).limit(10),
    s.from("customer_push_subscriptions").select("id", { count: "exact", head: true }).eq("booking_id", id).eq("active", true)
  ]);

  const [{ data: flights }, { data: flightHistory }, { data: flightAlerts }] = await Promise.all([
    s.from("booking_flights").select("*").eq("booking_id", id).order("leg"),
    s.from("booking_flight_history").select("*").eq("booking_id", id).order("created_at", { ascending: false }).limit(20),
    s.from("booking_flight_alerts").select("*").eq("booking_id", id).eq("active", true).order("severity", { ascending: true }).order("updated_at", { ascending: false })
  ]);

  const primaryFlight = (flights ?? []).find((f: any) => f.leg === "primary") ?? null;
  const returnFlight = (flights ?? []).find((f: any) => f.leg === "return") ?? null;
  const route = bookingRouteText(booking);
  const overdue = isOverdueBooking(booking);
  const quotePriced = !general || ["priced", "accepted", "rejected"].includes(String(booking.quote_status || ""));
  const quoteAccepted = !general || booking.quote_status === "accepted";
  const quoteRejected = general && booking.quote_status === "rejected";
  const quoteExpired = general && booking.quote_status === "priced" && Boolean(booking.quote_expires_at) && new Date(booking.quote_expires_at).getTime() < Date.now();
  const adminEditAuthors = [...new Set((history ?? [])
    .filter((entry: any) => entry.created_by && String(entry.event).startsWith("ADMINISTRATOR ZMIENIŁ REZERWACJĘ B2B"))
    .map((entry: any) => String(entry.created_by)))];
  const { data: authors } = adminEditAuthors.length
    ? await s.from("profiles").select("id,full_name").in("id", adminEditAuthors)
    : { data: [] };
  const nameByAuthor = new Map((authors ?? []).map((author: { id: string; full_name: string }) => [author.id, author.full_name]));
  const displayAmount = Number(booking.company_id ? (booking.price_gross ?? booking.total_price) : booking.total_price || 0);

  return <main className={`container reservation-admin-compact ${booking.company_id ? "reservation-is-b2b" : "reservation-is-private"}`}>
    <BookingReadMarker bookingId={booking.id} />
    <a href="/panel/dyspozytor" className="back-link">← Wróć do Planu kursów</a>
    <h1>{booking.booking_number}</h1>
    <PanelNav />

    {!general && flightAlerts?.length ? <div className="card flight-alert-detail-card"><h2>⚠ Alerty lotnicze</h2><FlightAlertList alerts={flightAlerts} /></div> : null}
    {!general && booking.flight_number && <details className="card panel-collapsible-card reservation-flight-fold"><summary className="panel-collapsible-summary"><span><strong>✈ Monitor lotu {booking.flight_number}</strong><small> · {primaryFlight?.status || "Szczegóły"}</small></span></summary><FlightMonitorCard bookingId={booking.id} leg="primary" flightNumber={booking.flight_number} flight={primaryFlight} pickupFromAirport={booking.service_type === "from_airport"} /></details>}
    {!general && booking.return_flight_number && <details className="card panel-collapsible-card reservation-flight-fold"><summary className="panel-collapsible-summary"><span><strong>✈ Monitor lotu powrotnego {booking.return_flight_number}</strong></span></summary><FlightMonitorCard bookingId={booking.id} leg="return" flightNumber={booking.return_flight_number} flight={returnFlight} pickupFromAirport /></details>}

    <div className={`reservation-detail-grid reservation-admin-compact ${booking.company_id ? "reservation-is-b2b" : "reservation-is-private"}`} style={{ marginTop: 18 }}>
      <div>
        <div className={`card booking-detail-main booking-stage-card ${statusStageClass(booking.status)} ${overdue ? "booking-overdue" : ""}`}>
          <div className="reservation-title-row">
            <div><span className="muted">Status</span><div><span className={`status ${booking.status}`}>{statusPl(booking.status)}</span></div></div>
            <div className="reservation-price">
              <span className="muted">{general ? "Wycena" : booking.company_id ? "Brutto" : "Kwota"}</span>
              <strong>{general && !quotePriced ? "DO WYCENY" : `${displayAmount.toFixed(2)} zł`}</strong>
            </div>
          </div>

          {general && <div style={{marginTop:12}}><span className="quote-required-badge">🚐 TRANSPORT A → B · {quoteStatusShort(booking.quote_status)}</span></div>}
          {overdue && <div className="overdue-badge overdue-detail">⚠ TERMIN MINĄŁ — rezerwacja nie ma statusu Zakończona/Anulowana</div>}

          <h2>Przejazd</h2>
          <div className="detail-list">
            <div><span>Trasa</span><strong>{route}</strong></div>
            {!booking.company_id && Number(booking.pricing_snapshot?.version)>=2 && <div><span>Trasa bazowa / z adresami / objazd</span><strong>{[booking.pricing_snapshot.route_baseline_km,booking.pricing_snapshot.route_actual_km,booking.pricing_snapshot.route_detour_km].map(n=>Number(n).toFixed(1)+" km").join(" / ")}</strong></div>}
            {general && <div><span>Punkt B</span><strong>{booking.destination_address || booking.airport_label}</strong></div>}
            <div><span>Data</span><strong>{booking.travel_date}</strong></div>
            <div><span>Godzina</span><strong>{booking.travel_time}</strong></div>
            <div><span>Pasażerowie</span><strong>{booking.passengers}</strong></div>
            <div><span>Pojazd</span><strong>{vehicleLabel(booking.vehicle_type)}</strong></div>
            <div><span>Odległość {general ? "A → B" : ""}</span><strong>{booking.distance_km} km</strong></div>
            {!general && <div><span>Numer lotu</span><strong>{booking.flight_number || "—"}</strong></div>}
            {booking.return_date && <><div><span>Powrót</span><strong>{booking.return_date || "—"} {booking.return_time || ""}</strong></div>{!general && <div><span>Lot powrotny</span><strong>{booking.return_flight_number || "—"}</strong></div>}</>}
            {general && booking.transport_category && <div><span>Rodzaj przewozu</span><strong>{booking.transport_category}</strong></div>}
          </div>

          <h2>Klient</h2>
          <div className="detail-list">
            <div><span>Imię i nazwisko</span><strong>{booking.customer_name}</strong></div>
            <div><span>Telefon</span><strong><a href={`tel:${booking.phone}`}>{booking.phone}</a></strong></div>
            <div><span>E-mail</span><strong><a href={`mailto:${booking.email}`}>{booking.email}</a></strong></div>
            <div><span>Faktura VAT</span><strong>{booking.invoice_required ? "Tak" : "Nie"}</strong></div>
          </div>

          <h2>Rozliczenie</h2>
          {general && !quotePriced ? (
            <div className="detail-list">
              <div className="detail-total"><span>Cena</span><strong>Wymaga indywidualnej wyceny</strong></div>
              <div><span>Status wyceny</span><strong>OCZEKUJE</strong></div>
            </div>
          ) : booking.company_id ? (
            <div className="detail-list">
              <div><span>Cena bazowa netto</span><strong>{Number(booking.base_price).toFixed(2)} zł</strong></div>
              {!general && <div><span>Dopłata za km netto</span><strong>{Number(booking.extra_price).toFixed(2)} zł</strong></div>}
              {!general && <div><span>VAT {Number(booking.vat_rate ?? 8).toFixed(0)}%</span><strong>{Number(booking.vat_price).toFixed(2)} zł</strong></div>}
              <div><span>Sposób płatności</span><strong>{companyPaymentMethodLabel(booking.payment_method)}</strong></div>
              <div><span>Status płatności</span><strong>{paymentStatusShort(booking)}</strong></div>
              <div className="detail-total"><span>Razem brutto</span><strong>{displayAmount.toFixed(2)} zł</strong></div>
            </div>
          ) : (
            <div className="detail-list payment-summary-compact">
              <div className="detail-total"><span>{general ? "Cena wyceny" : "Do zapłaty"}</span><strong>{displayAmount.toFixed(2)} zł</strong></div>
              {general && <div><span>Decyzja klienta</span><strong>{quoteStatusShort(booking.quote_status)}</strong></div>}
              {general && booking.quote_expires_at && booking.quote_status === "priced" && <div><span>Wycena ważna do</span><strong>{new Date(booking.quote_expires_at).toLocaleString("pl-PL")}</strong></div>}
              <div><span>Status płatności</span><strong className={`payment-summary-status ${String(booking.payment_status || "pending").toLowerCase()}`}>{paymentStatusShort(booking)}</strong></div>
            </div>
          )}

          {booking.notes && <><h2>Uwagi</h2><p style={{whiteSpace:"pre-wrap"}}>{booking.notes}</p></>}
        </div>

        {booking.company_id && <details className="card panel-collapsible-card reservation-snapshot-fold"><summary className="panel-collapsible-summary"><span><strong>🔒 Snapshot ceny B2B</strong><small> · {displayAmount.toFixed(2)} zł brutto</small></span></summary><B2BPricingSnapshotCard booking={booking} /></details>}
        {booking.company_id && <BookingDocumentsCard bookingId={booking.id} documents={bookingDocuments ?? []} canManage compact />}
      </div>

      <div>
        {general && !["completed","cancelled"].includes(String(booking.status || "")) && <GeneralQuoteAdminCard booking={booking} />}
        <BookingArchiveActions booking={booking} overdue={overdue} quoteExpired={quoteExpired} quoteRejected={quoteRejected} />
        {allowB2BEdit && <AdminCompanyBookingEdit
          bookingId={booking.id}
          version={booking.updated_at}
          initial={companyBookingEditValues(booking)}
          airports={airports.map((airport) => ({ key: airport.airport_key, label: airport.label }))}
          completed={booking.status === "completed"}
          allowPaymentEdit={isSlPoland(paymentCompany?.data?.name)}
          financiallyLocked={Boolean(financialHold?.data || financialHold?.error || companyBookingFinancialLock(booking))}
        />}
        <BookingAdminActions
          companyBooking={Boolean(booking.company_id)}
          bookingId={booking.id}
          initialStatus={booking.status}
          initialDriverId={booking.driver_id}
          initialVehicleId={booking.vehicle_id}
          initialReturnDriverId={booking.return_driver_id}
          initialReturnVehicleId={booking.return_vehicle_id}
          isRoundtrip={Boolean(booking.return_date)}
          drivers={drivers ?? []}
          vehicles={vehicles ?? []}
        />

        <details className="card panel-collapsible-card reservation-calendar-fold"><summary className="panel-collapsible-summary"><span><strong>📅 Google Calendar</strong><small> · {booking.google_calendar_sync_error ? "Błąd synchronizacji" : booking.google_calendar_event_id || booking.google_calendar_return_event_id ? "Zsynchronizowano" : "Brak synchronizacji"}</small></span></summary><GoogleCalendarSyncCard booking={booking} /></details>
        <CustomerCommunicationCard
          booking={booking}
          pushLogs={customerPushLogs ?? []}
          activeSubscriptions={activeCustomerPush ?? 0}
          whatsappUrl={quickWhatsAppUrl({ ...booking, _driver: (drivers ?? []).find((d: any) => d.id === booking.driver_id) ?? null, _vehicle: (vehicles ?? []).find((v: any) => v.id === booking.vehicle_id) ?? null })}
          smsUrl={quickSmsUrl({ ...booking, _driver: (drivers ?? []).find((d: any) => d.id === booking.driver_id) ?? null, _vehicle: (vehicles ?? []).find((v: any) => v.id === booking.vehicle_id) ?? null })}
        />

        <details className="card panel-collapsible-card history-collapsible" style={{ marginTop: 16 }}>
          <summary className="panel-collapsible-summary">
            <span><strong>Historia zmian</strong></span>
            <b>{history?.length ?? 0}</b>
          </summary>
          <div className="panel-collapsible-content">
            {!history?.length ? <p className="muted">Brak zapisanej historii zmian.</p> : <div className="history-list history-timeline">{history.map((item: any) => {
              const clientChanged = String(item.event || "").startsWith("KLIENT ZMIENIŁ REZERWACJĘ");
              const adminChanged = String(item.event || "").startsWith("ADMINISTRATOR ZMIENIŁ REZERWACJĘ B2B");
              return <div key={item.id} className={clientChanged ? "history-item-client-change" : undefined}>
                <strong>{adminChanged ? "Administrator zmienił rezerwację B2B" : clientChanged ? "⚠ KLIENT ZMIENIŁ REZERWACJĘ" : item.event}</strong>
                {clientChanged || adminChanged
                  ? <pre className="history-client-change-details">{String(item.event).split("\n").slice(1).join("\n")}</pre>
                  : null}
                <span>{new Date(item.created_at).toLocaleString("pl-PL", { timeZone: "Europe/Warsaw" })}
                  {adminChanged && nameByAuthor.get(item.created_by) ? ` · ${nameByAuthor.get(item.created_by)}` : ""}
                </span>
              </div>;
            })}</div>}
          </div>
        </details>
        {!general && <div className="card" style={{ marginTop: 16 }}><h2>Historia lotu</h2>{!flightHistory?.length ? <p className="muted">Brak zapisanych zmian statusu lotu.</p> : <div className="history-list history-timeline flight-history">{flightHistory.map((item: any) => <div key={item.id}><strong>{item.event}</strong><span>{new Date(item.created_at).toLocaleString("pl-PL", { timeZone: "Europe/Warsaw" })}</span></div>)}</div>}</div>}
      </div>
    </div>
    {(!general || quoteAccepted) && <PaymentLinkBox booking={booking} />}
    <GrowthSourceCard booking={booking} />
  </main>;
}
