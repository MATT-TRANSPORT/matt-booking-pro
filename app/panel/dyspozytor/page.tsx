import PanelNav from "@/components/PanelNav";
import DispatcherClient from "@/components/DispatcherClient";
import { panelClient } from "@/lib/panel";
import FlightRefreshAllButton from "@/components/FlightRefreshAllButton";
import FlightAutomationStatus from "@/components/FlightAutomationStatus";
import FlightStatusBadge from "@/components/FlightStatusBadge";
import FlightAlertBadge from "@/components/FlightAlertBadge";
import { statusPl } from "@/lib/status";
import { bookingHasReturnLeg, sortBookingsChronologically } from "@/lib/bookingOps";
import { bookingRouteText } from "@/lib/bookingRoute";
import { isCompletedOnlineUnpaid } from "@/lib/payment";

type DispatcherView = "active" | "all" | "completed" | "cancelled" | "unpaid_online";

type DispatcherScope = "all" | "next3h" | "today" | "tomorrow" | "7d" | "overdue";

export default async function Page({ searchParams }: { searchParams: Promise<{ view?: string; scope?: string }> }) {
  const { view = "active", scope = "all" } = await searchParams;
  const allowedScopes: DispatcherScope[] = ["all", "next3h", "today", "tomorrow", "7d", "overdue"];
  const initialScope: DispatcherScope = allowedScopes.includes(scope as DispatcherScope) ? scope as DispatcherScope : "all";
  const selectedView: DispatcherView = ["all", "completed", "cancelled", "unpaid_online"].includes(view)
    ? (view as DispatcherView)
    : "active";

  const { s, user } = await panelClient();
  let bookingsQuery = s
    .from("bookings")
    .select("*,companies(name),drivers:drivers!bookings_driver_id_fkey(full_name,color)");

  if (selectedView === "active") bookingsQuery = bookingsQuery.not("status", "in", "(completed,cancelled)");
  if (selectedView === "completed") bookingsQuery = bookingsQuery.eq("status", "completed");
  if (selectedView === "cancelled") bookingsQuery = bookingsQuery.eq("status", "cancelled");
  if (selectedView === "unpaid_online") bookingsQuery = bookingsQuery.eq("status", "completed").in("payment_status", ["pending", "failed", "review"]).or("payment_method.eq.online,online_payment_requested.eq.true,payment_method.eq.employee_payment,payment_method.eq.client_online,payment_method.eq.sl_company_online");

  const [
    { data: bookings, error: bookingsError },
    { data: drivers },
    { data: vehicles },
    { data: weddings }
  ] = await Promise.all([
    bookingsQuery.limit(selectedView === "active" ? 1000 : 700),
    s.from("drivers").select("*").eq("active", true).order("full_name"),
    s.from("vehicles").select("*").eq("active", true).order("name"),
    s.from("wedding_bookings")
      .select("*")
      .not("status", "in", "(completed,cancelled)")
      .order("start_date")
      .order("start_time")
      .limit(20)
  ]);

  const bookingRows = (bookings ?? []).filter((b: any) => selectedView !== "unpaid_online" || isCompletedOnlineUnpaid(b));
  const bookingIds = bookingRows.map((b: any) => b.id);
  let flightRows: any[] = [];
  let alertRows: any[] = [];

  if (bookingIds.length) {
    const [flights, alerts] = await Promise.all([
      s.from("booking_flights").select("*").in("booking_id", bookingIds),
      s.from("booking_flight_alerts")
        .select("*")
        .in("booking_id", bookingIds)
        .eq("active", true)
        .in("alert_type", ["cancelled", "diverted", "delay", "eta_conflict"])
        .order("updated_at", { ascending: false })
    ]);
    flightRows = flights.data ?? [];
    alertRows = alerts.data ?? [];
  }

  const { data: reads, error: readsError } = bookingIds.length && selectedView === "active"
    ? await s.from("panel_booking_reads").select("booking_id").eq("user_id", user.id).in("booking_id", bookingIds)
    : { data: [], error: null };

  const flightByBookingLeg = new Map(flightRows.map((f: any) => [`${f.booking_id}:${f.leg || "primary"}`, f]));
  const alertByBookingLeg = new Map<string, any>();
  for (const alert of alertRows) {
    const key = `${alert.booking_id}:${alert.leg || "primary"}`;
    const current = alertByBookingLeg.get(key);
    const rank = alert.severity === "critical" ? 3 : alert.severity === "warning" ? 2 : 1;
    const currentRank = current?.severity === "critical" ? 3 : current?.severity === "warning" ? 2 : current ? 1 : 0;
    if (!current || rank > currentRank) alertByBookingLeg.set(key, alert);
  }

  const { data: unpaidOnlineCandidates } = await s.from("bookings").select("id,company_id,payment_method,online_payment_requested,payment_status,status").eq("status", "completed").in("payment_status", ["pending", "failed", "review"]).or("payment_method.eq.online,online_payment_requested.eq.true,payment_method.eq.employee_payment,payment_method.eq.client_online,payment_method.eq.sl_company_online").limit(2000);
  const unpaidOnlineCount = (unpaidOnlineCandidates ?? []).filter(isCompletedOnlineUnpaid).length;

  const { data: lastRun } = await s.from("flight_monitor_runs").select("*").order("started_at", { ascending: false }).limit(1).maybeSingle();

  const bookingsWithFlights = sortBookingsChronologically(bookingRows.map((b: any) => ({
    ...b,
    flight: flightByBookingLeg.get(`${b.id}:primary`) ?? null,
    returnFlight: flightByBookingLeg.get(`${b.id}:return`) ?? null,
    flightAlert: alertByBookingLeg.get(`${b.id}:primary`) ?? null,
    returnFlightAlert: alertByBookingLeg.get(`${b.id}:return`) ?? null
  })));

  const readOnlyTitle = selectedView === "completed"
    ? "Zakończone przejazdy"
    : selectedView === "cancelled"
    ? "Anulowane przejazdy"
    : "Wszystkie przejazdy";

  return <main className="container dispatcher-page">
    <span className="badge">MATT DISPATCHER PRO</span>
    <h1>Plan kursów</h1>
    <p className="muted">Główne miejsce do obsługi wszystkich przejazdów. Najbliższe kursy, obsada, konflikty i realne alerty lotnicze są w jednym widoku.</p>
    <PanelNav />

    {selectedView === "active" && (weddings ?? []).length > 0 && (
      <details className="dispatcher-wedding-strip card">
        <summary className="dispatcher-wedding-summary">
          <span>
            <span className="badge">WESELA</span>
            <strong>Transporty weselne</strong>
            <small>Najbliższe: {(weddings ?? [])[0]?.start_date} · {String((weddings ?? [])[0]?.start_time || "").slice(0, 5)}</small>
          </span>
          <b>{(weddings ?? []).length}</b>
        </summary>
        <div className="dispatcher-wedding-list">
          {(weddings ?? []).slice(0, 8).map((w: any) => (
            <a href={`/panel/wesela/${w.id}`} key={w.id}>
              <strong>💍 {w.start_date} · {String(w.start_time || "").slice(0, 5)} · {w.customer_name}</strong>
              <span>{w.restaurant_name} · samochody: {w.vehicles_count || 1} · {w.status === "pending" ? "oczekuje" : "zaakceptowane"}</span>
            </a>
          ))}
        </div>
      </details>
    )}

    {bookingsError && <div className="card" style={{ borderColor: "#dc2626", marginBottom: 16 }}><strong>Nie udało się pobrać rezerwacji.</strong></div>}

    <FlightAutomationStatus lastRun={lastRun} />
    <div className="dispatcher-flight-toolbar">
      <FlightRefreshAllButton />
      <span className="muted">AirLabs · cache 20 min · maks. 8 zapytań na jedno zbiorcze odświeżenie</span>
    </div>

    {unpaidOnlineCount > 0 && <a className="dispatcher-unpaid-online-alert" href="/panel/dyspozytor?view=unpaid_online#kursy" role="alert">⚠ ZAKOŃCZONE – NIEOPŁACONE ONLINE · {unpaidOnlineCount} · OTWÓRZ LISTĘ →</a>}

    {selectedView === "active" ? (
      <DispatcherClient bookings={bookingsWithFlights} drivers={drivers ?? []} vehicles={vehicles ?? []}
        seenNewIds={(reads ?? []).map((row: any) => row.booking_id)}
        readStateUnavailable={Boolean(readsError)} initialScope={initialScope} />
    ) : (
      <>
        <nav className="dispatcher-scope" id="kursy" aria-label="Filtry planu kursów">
          <a href="/panel/dyspozytor#kursy">WSZYSTKIE AKTUALNE</a>
          <a href="/panel/dyspozytor?scope=next3h#kursy">⏱ NASTĘPNE 3 H</a>
          <a href="/panel/dyspozytor?scope=today#kursy">DZISIAJ</a>
          <a href="/panel/dyspozytor?scope=tomorrow#kursy">JUTRO</a>
          <a href="/panel/dyspozytor?scope=7d#kursy">7 DNI</a>
          <a href="/panel/dyspozytor?scope=overdue#kursy">⚠ TERMIN MINĄŁ</a>
          <a className={selectedView === "unpaid_online" ? "active danger" : unpaidOnlineCount ? "danger" : ""} aria-current={selectedView === "unpaid_online" ? "page" : undefined}
            href="/panel/dyspozytor?view=unpaid_online#kursy">⚠ ZAKOŃCZONE – NIEOPŁACONE ONLINE ({unpaidOnlineCount})</a>
          <a className={selectedView === "completed" ? "active" : ""} aria-current={selectedView === "completed" ? "page" : undefined}
            href="/panel/dyspozytor?view=completed#kursy">✓ ZAKOŃCZONE</a>
          <a className={selectedView === "cancelled" ? "active" : ""} aria-current={selectedView === "cancelled" ? "page" : undefined}
            href="/panel/dyspozytor?view=cancelled#kursy">✕ ANULOWANE</a>
        </nav>
        <ReadOnlyDispatcherList bookings={bookingsWithFlights} title={readOnlyTitle} />
      </>
    )}
  </main>;
}

function ReadOnlyDispatcherList({ bookings, title }: { bookings: any[]; title: string }) {
  return <section className="card" style={{ marginTop: 16 }}>
    <div className="company-section-head"><div><h2>{title}</h2><p className="muted" style={{ marginBottom: 0 }}>Najbliższe i aktywne są zawsze wyżej, historia jest ułożona od najnowszej.</p></div><strong>{bookings.length}</strong></div>
    {!bookings.length ? <div className="empty-state"><strong>Brak przejazdów w tym widoku.</strong></div> :
      <div style={{ display: "grid", gap: 10, marginTop: 14 }}>
        {bookings.map((b: any) => {
          const company = Array.isArray(b.companies) ? b.companies[0] : b.companies;
          const general = String(b.service_type || "").startsWith("point_to_point");
          return <article className={`dashboard-feed-card booking-stage-card dispatcher-history-card ${b.status || ""}`} key={b.id}>
            <div className="feed-icon">{b.company_id ? "🏢" : general ? "🚐" : "✈️"}</div>
            <div style={{ minWidth: 0 }}>
              <div className="booking-origin">
                {b.company_id ? <span className="origin-badge b2b">B2B · {company?.name ?? "Firma"}</span> : <span className="origin-badge private">{general ? "TRANSPORT A→B" : "INDYWIDUALNY"}</span>}
                {b.quote_required && <span className="quote-required-badge">WYCENA INDYWIDUALNA</span>}
              </div>
              <a href={`/panel/rezerwacje/${b.id}`}><strong>{b.booking_number} · {b.customer_name}</strong></a>
              <span style={{ display: "block", marginTop: 4 }}>{b.travel_date} {String(b.travel_time || "").slice(0, 5)} · {bookingRouteText(b, "primary")}</span>
              {bookingHasReturnLeg(b) && b.return_date && <small style={{ display: "block", marginTop: 4 }}>POWRÓT: {b.return_date} {String(b.return_time || "").slice(0, 5)} · {bookingRouteText(b, "return")}</small>}
              <div className="dispatcher-flight-stack" style={{ marginTop: 8 }}>
                {b.flight_number && <FlightStatusBadge flight={b.flight} flightNumber={b.flight_number} compact={false} />}
                {b.flightAlert && <FlightAlertBadge alert={b.flightAlert} compact />}
                {b.return_flight_number && <div className="dispatcher-return-flight"><small>POWRÓT</small><FlightStatusBadge flight={b.returnFlight} flightNumber={b.return_flight_number} compact={false} />{b.returnFlightAlert && <FlightAlertBadge alert={b.returnFlightAlert} compact />}</div>}
              </div>
            </div>
            <div className="dashboard-feed-meta"><span className={`status ${isCompletedOnlineUnpaid(b) ? "completed_online_unpaid" : b.status}`}>{statusPl(isCompletedOnlineUnpaid(b) ? "completed_online_unpaid" : b.status)}</span><a className="btn secondary" href={`/panel/rezerwacje/${b.id}`}>OTWÓRZ</a></div>
          </article>;
        })}
      </div>}
  </section>;
}
