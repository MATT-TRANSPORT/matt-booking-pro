"use client";
import {RideSuggestions,UrgentBadge} from "./RideSuggestions";
import {confirmAssignment} from "@/lib/confirmAssignment";

import { useOperationalBookingRefresh } from "@/lib/useOperationalBookingRefresh";
import { useEffect, useMemo, useState } from "react";
import { addDays, statusStageClass, warsawToday } from "@/lib/bookingOps";
import { statusPl } from "@/lib/status";
import {
  UNASSIGNED_CRITICAL_MINUTES,
  UNASSIGNED_WARNING_MINUTES,
  bookingInNextMinutes,
  bookingHasMissingAssignment,
  bookingLegs,
  bookingMatchesDate,
  bookingMatchesRange,
  conflictsForBooking,
  dispatcherSortKey,
  findResourceConflicts,
  isDispatcherOverdue,
  minutesFromNow,
  nextDispatcherAction,
  nextOperationalLeg,
  warsawNowKey
} from "@/lib/dispatcherOps";
import FlightStatusBadge from "@/components/FlightStatusBadge";
import FlightAlertBadge from "@/components/FlightAlertBadge";

type Scope = "all" | "next3h" | "today" | "tomorrow" | "7d" | "overdue";
type Filter = "all" | "unassigned" | "b2b" | "private";
type AttentionTone = "critical" | "warning";

type AttentionItem = {
  booking: any;
  tone: AttentionTone;
  reasons: string[];
};

export default function DispatcherClient({
  bookings,
  drivers,
  vehicles,
  seenNewIds,
  readStateUnavailable = false,
  initialScope = "all"
}: {
  bookings: any[];
  drivers: any[];
  vehicles: any[];
  seenNewIds: string[];
  readStateUnavailable?: boolean;
  initialScope?: Scope;
}) {
  useEffect(() => {
    // Back/forward cache restores the old document without fetching server read receipts.
    const refreshRestoredPage = (event: PageTransitionEvent) => {
      if (event.persisted) window.location.reload();
    };
    window.addEventListener("pageshow", refreshRestoredPage);
    return () => window.removeEventListener("pageshow", refreshRestoredPage);
  }, []);
  const [rows, setRows] = useState(bookings);
  useOperationalBookingRefresh();
  useEffect(() => setRows(bookings), [bookings]);
  const [scope, setScope] = useState<Scope>(initialScope);
  const [filter, setFilter] = useState<Filter>("all");
  const [message, setMessage] = useState("");
  const [savingId, setSavingId] = useState("");
  const today = warsawToday();
  const tomorrow = addDays(today, 1);
  const weekEnd = addDays(today, 6);
  const nowKey = warsawNowKey();

  const activeRows = useMemo(
    () => rows.filter((x) => !["completed", "cancelled"].includes(String(x.status || ""))),
    [rows]
  );

  const resourceConflicts = useMemo(() => findResourceConflicts(activeRows), [activeRows]);

  const conflictBookingIds = useMemo(() => {
    const ids = new Set<string>();
    for (const conflict of resourceConflicts) {
      ids.add(conflict.bookingId);
      ids.add(conflict.otherBookingId);
    }
    return ids;
  }, [resourceConflicts]);

  const attention = useMemo<AttentionItem[]>(() => {
    const items: AttentionItem[] = [];

    for (const booking of activeRows) {
      const reasons: string[] = [];
      let tone: AttentionTone = "warning";
      const bookingConflicts = conflictsForBooking(String(booking.id), resourceConflicts);
      const nextLeg = nextOperationalLeg(booking, nowKey);
      const delta = nextLeg ? minutesFromNow(nextLeg.operationalStartKey, nowKey) : Number.POSITIVE_INFINITY;
      const missingDriver = !nextLeg?.driverId;
      const missingVehicle = !nextLeg?.vehicleId;
      const missingResources = missingDriver || missingVehicle;

      if (isDispatcherOverdue(booking, nowKey)) {
        reasons.push("Termin minął, a kurs nadal ma otwarty status");
        tone = "critical";
      }

      if (bookingConflicts.length) {
        const driver = bookingConflicts.some((x) => x.resource === "driver");
        const vehicle = bookingConflicts.some((x) => x.resource === "vehicle");
        reasons.push(
          driver && vehicle
            ? "Konflikt kierowcy i pojazdu"
            : driver
            ? "Konflikt kierowcy"
            : "Konflikt pojazdu"
        );
        tone = "critical";
      }

      const alerts = [booking.flightAlert, booking.returnFlightAlert].filter(
        (alert) => alert?.active
      );
      if (alerts.length) {
        const criticalFlight = alerts.some((alert) => alert.severity === "critical");
        reasons.push(criticalFlight ? "Krytyczny alert lotniczy" : "Alert lotniczy wymaga sprawdzenia");
        if (criticalFlight) tone = "critical";
      }

      if (missingResources && delta >= 0 && delta <= UNASSIGNED_WARNING_MINUTES) {
        const what = missingDriver && missingVehicle
          ? "brak kierowcy i pojazdu"
          : missingDriver
          ? "brak kierowcy"
          : "brak pojazdu";
        reasons.push(`${nextLeg?.label || "KURS"}: ${what}`);
        if (delta <= UNASSIGNED_CRITICAL_MINUTES) tone = "critical";
      }

      if (booking.status === "pending" && delta >= 0 && delta <= UNASSIGNED_CRITICAL_MINUTES) {
        reasons.push("Kurs w ciągu 3 h nadal oczekuje na potwierdzenie");
        tone = "critical";
      }

      if (booking.payment_status === "review") {
        reasons.push("Płatność wymaga weryfikacji");
      }

      if (booking.quote_required && booking.quote_status === "pending") {
        reasons.push("Wycena A→B czeka na przygotowanie");
      }

      if (booking.status === "pending" && booking.customer_last_edited_at) {
        reasons.push("Klient zmienił dane rezerwacji");
      }

      if (reasons.length) items.push({ booking, tone, reasons });
    }

    return items.sort((a, b) => {
      if (a.tone !== b.tone) return a.tone === "critical" ? -1 : 1;
      return dispatcherSortKey(a.booking, nowKey).localeCompare(dispatcherSortKey(b.booking, nowKey));
    });
  }, [activeRows, resourceConflicts, nowKey]);

  const visible = useMemo(() => {
    let result = [...activeRows];

    if (scope === "next3h") {
      result = result.filter((x) => bookingInNextMinutes(x, 180, nowKey));
    }
    if (scope === "today") result = result.filter((x) => bookingMatchesDate(x, today));
    if (scope === "tomorrow") result = result.filter((x) => bookingMatchesDate(x, tomorrow));
    if (scope === "7d") result = result.filter((x) => bookingMatchesRange(x, today, weekEnd));
    if (scope === "overdue") result = result.filter((x) => isDispatcherOverdue(x, nowKey));

    if (filter === "b2b") result = result.filter((x) => x.company_id);
    if (filter === "private") result = result.filter((x) => !x.company_id);
    if (filter === "unassigned") result = result.filter((x) => bookingHasMissingAssignment(x));

    return result.sort((a, b) =>
      dispatcherSortKey(a, nowKey).localeCompare(dispatcherSortKey(b, nowKey))
    );
  }, [activeRows, scope, filter, today, tomorrow, weekEnd, nowKey]);

  async function update(
    id: string,
    driverId: string,
    vehicleId: string,
    status?: string,
    returnDriverId?: string,
    returnVehicleId?: string,
    leg?: "primary" | "return"
  ) {
    setMessage("");

    if (["in_progress", "arrived", "picked_up"].includes(String(status || "")) && (!driverId || !vehicleId)) {
      setMessage("⚠ Najpierw przypisz kierowcę i pojazd do tego kursu.");
      return false;
    }

    setSavingId(id);

    try {
      const response = await confirmAssignment("/api/admin/bookings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id,
          driverId: driverId || null,
          vehicleId: vehicleId || null,
          ...(returnDriverId !== undefined ? { returnDriverId: returnDriverId || null } : {}),
          ...(returnVehicleId !== undefined ? { returnVehicleId: returnVehicleId || null } : {}),
          ...(leg ? { leg } : {}),
          status
        })
      });

      const data = await response.json();

      if (!response.ok) {
        setMessage(`⚠ ${data.error ?? "Nie udało się zapisać zmian."}`);
        return false;
      }

      setRows((old) =>
        old.map((x) =>
          x.id === id
            ? {
                ...x,
                driver_id: data.driver_id ?? driverId ?? null,
                vehicle_id: data.vehicle_id ?? vehicleId ?? null,
                return_driver_id: data.return_driver_id ?? returnDriverId ?? x.return_driver_id ?? null,
                return_vehicle_id: data.return_vehicle_id ?? returnVehicleId ?? x.return_vehicle_id ?? null,
                status: data.status ?? x.status,
                updated_at: data.updated_at ?? x.updated_at
              }
            : x
        )
      );

      setMessage("✓ Zmiana została zapisana.");
      return true;
    } finally {
      setSavingId("");
    }
  }

  const newRequests = useMemo(() => activeRows
    .filter((booking) => booking.status === "pending" && !seenNewIds.includes(String(booking.id)))
    .sort((a, b) => String(b.created_at || "").localeCompare(String(a.created_at || ""))), [activeRows, seenNewIds]);

  const overdueCount = activeRows.filter((x) => isDispatcherOverdue(x, nowKey)).length;
  const next3hCount = activeRows.filter((x) => bookingInNextMinutes(x, 180, nowKey)).length;
  const unassignedCount = activeRows.filter((x) => bookingHasMissingAssignment(x)).length;

  return (
    <>
      <section className="dispatcher-new-requests card" aria-label="Nowe rezerwacje">
        <div className="dispatcher-new-head">
          <div>
            <span className="dispatcher-new-heading">NOWE ZGŁOSZENIA</span>
            <h2>Nowe rezerwacje do obsługi</h2>
            <p>Oczekujące na potwierdzenie, od najnowszej rezerwacji.</p>
          </div>
          <strong className="dispatcher-new-count" aria-label={`Nowe rezerwacje: ${newRequests.length}`}>{newRequests.length}</strong>
        </div>
        {readStateUnavailable && <p role="alert">Nie udało się odczytać oznaczeń. Lista może zawierać wcześniej otwarte rezerwacje. Odśwież stronę.</p>}
        {newRequests.length ? (
          <div className="dispatcher-new-list">
            {newRequests.slice(0, 12).map((booking) => (
              <a className="dispatcher-new-item" key={booking.id} href={`/panel/rezerwacje/${booking.id}`}>
                <span className="dispatcher-new-sticker">NOWA!</span>
                <span className="dispatcher-new-details"><UrgentBadge booking={booking}/>
                  <strong>{booking.booking_number} · {booking.customer_name}</strong>
                  <span>{booking.company_id ? "B2B" : "INDYWIDUALNA"} · {booking.travel_date} {String(booking.travel_time || "").slice(0, 5)} {booking.quote_required ? "· WYMAGA WYCENY" : ""}</span>
                  <small>{booking.pickup_address || "Sprawdź trasę w szczegółach"}</small>
                </span>
                <span className="dispatcher-new-open">OTWÓRZ →</span>
              </a>
            ))}
            {newRequests.length > 12 && <p className="muted">Pozostałe {newRequests.length - 12} rezerwacje znajdziesz na liście kursów poniżej.</p>}
          </div>
        ) : <p className="dispatcher-new-empty">✓ Brak nowych, nieodczytanych rezerwacji.</p>}
      </section>
      <section className={`dispatcher-command-center card ${attention.length ? "has-attention" : "is-clear"}`}>
        <div className="dispatcher-command-head">
          <div>
            <span className="badge">OPERATIONS 2.0</span>
            <h2>Wymaga uwagi</h2>
            <p className="muted">
              Konflikty, brak obsady, zaległe statusy i ważne alerty lotnicze w jednym miejscu.
            </p>
          </div>
          <strong className="dispatcher-attention-count">{attention.length}</strong>
        </div>

        <div className="dispatcher-kpi-grid">
          <button type="button" onClick={() => setScope("next3h")}>
            <strong>{next3hCount}</strong><span>Następne 3 godziny</span>
          </button>
          <button type="button" onClick={() => setFilter("unassigned")}>
            <strong>{unassignedCount}</strong><span>Bez pełnej obsady</span>
          </button>
          <div className={conflictBookingIds.size ? "danger" : ""}>
            <strong>{conflictBookingIds.size}</strong><span>Konflikty zasobów</span>
          </div>
          <button type="button" className={overdueCount ? "danger" : ""} onClick={() => setScope("overdue")}>
            <strong>{overdueCount}</strong><span>Termin minął</span>
          </button>
        </div>

        {attention.length ? (
          <div className="dispatcher-attention-list">
            {attention.map(({ booking, tone, reasons }) => (
              <a
                href={`/panel/rezerwacje/${booking.id}`}
                key={booking.id}
                className={`dispatcher-attention-item ${tone}`}
              >
                <div>
                  <strong>{booking.booking_number} · {booking.customer_name}</strong>
                  <span>{formatOperationalTerm(booking, nowKey)}</span>
                </div>
                <div className="dispatcher-attention-reasons">
                  {reasons.map((reason) => <span key={reason}>{reason}</span>)}
                </div>
              </a>
            ))}
          </div>
        ) : (
          <div className="dispatcher-all-clear">✓ Brak pilnych problemów operacyjnych.</div>
        )}
      </section>

      <nav className="dispatcher-scope" id="kursy" aria-label="Filtry planu kursów">
        <button className={scope === "all" ? "active" : ""} onClick={() => setScope("all")}>
          WSZYSTKIE AKTUALNE ({activeRows.length})
        </button>
        <button className={scope === "next3h" ? "active" : ""} onClick={() => setScope("next3h")}>
          ⏱ NASTĘPNE 3 H ({next3hCount})
        </button>
        <button className={scope === "today" ? "active" : ""} onClick={() => setScope("today")}>
          DZISIAJ
        </button>
        <button className={scope === "tomorrow" ? "active" : ""} onClick={() => setScope("tomorrow")}>
          JUTRO
        </button>
        <button className={scope === "7d" ? "active" : ""} onClick={() => setScope("7d")}>
          7 DNI
        </button>
        <button
          className={scope === "overdue" ? "active danger" : overdueCount ? "danger" : ""}
          onClick={() => setScope("overdue")}
        >
          ⚠ TERMIN MINĄŁ ({overdueCount})
        </button>
        <a href="/panel/dyspozytor?view=completed#kursy">✓ ZAKOŃCZONE</a>
        <a href="/panel/dyspozytor?view=cancelled#kursy">✕ ANULOWANE</a>
      </nav>

      <div className="ops-filters">
        <button className={filter === "all" ? "active" : ""} onClick={() => setFilter("all")}>
          Wszystkie
        </button>
        <button className={filter === "unassigned" ? "active" : ""} onClick={() => setFilter("unassigned")}>
          Bez obsady
        </button>
        <button className={filter === "b2b" ? "active" : ""} onClick={() => setFilter("b2b")}>
          B2B
        </button>
        <button className={filter === "private" ? "active" : ""} onClick={() => setFilter("private")}>
          Indywidualne
        </button>
      </div>

      {message && <div className="admin-save-message dispatcher-message">{message}</div>}

      <RideSuggestions rows={visible} vehicles={vehicles} minute={nowKey}/>
      {!visible.length ? (
        <div className="card empty-state">
          <strong>Brak kursów w tym widoku.</strong>
          <span>Zmień zakres dat lub filtr.</span>
        </div>
      ) : (
        <>
          <div className="dispatcher-desktop card">
            <table className="table dispatcher-table">
              <thead>
                <tr>
                  <th>Termin</th>
                  <th>Klient / trasa</th>
                  <th>Status / alerty</th>
                  <th>Kierowca</th>
                  <th>Pojazd</th>
                  <th>Akcje</th>
                </tr>
              </thead>
              <tbody>
                {visible.map((b: any) => (
                  <DispatchRow
                    key={b.id}
                    b={b}
                    drivers={drivers}
                    vehicles={vehicles}
                    update={update}
                    saving={savingId === b.id}
                    conflicts={conflictsForBooking(String(b.id), resourceConflicts)}
                    nowKey={nowKey}
                  />
                ))}
              </tbody>
            </table>
          </div>

          <div className="dispatcher-mobile-list">
            {visible.map((b: any) => (
              <DispatchCard
                key={b.id}
                b={b}
                drivers={drivers}
                vehicles={vehicles}
                update={update}
                saving={savingId === b.id}
                conflicts={conflictsForBooking(String(b.id), resourceConflicts)}
                nowKey={nowKey}
              />
            ))}
          </div>
        </>
      )}
    </>
  );
}

function formatOperationalTerm(booking: any, nowKey: string) {
  const leg = nextOperationalLeg(booking, nowKey);
  if (!leg) return "Brak terminu";
  return `${leg.label}: ${leg.date} · ${leg.time} (${leg.kind === "return" || booking.service_type === "from_airport" ? "godzina przylotu" : "godzina wyjazdu"})`;
}

function PaymentSummary({ b }: { b: any }) {
  const status = String(b.payment_status || "pending").toLowerCase();
  const method = String(b.payment_method || "").toLowerCase();
  const payer = b.company_id
    ? method === "client_online" ? "Klient · online" : ["employee_payment", "sl_company_online"].includes(method) ? "Firma · online" : "Firma · przelew"
    : method === "online" || b.online_payment_requested ? "Klient · online"
    : method === "bank_transfer" ? "Klient · przelew" : "Klient · gotówka";
  const label = status === "paid" ? "✓ OPŁACONO"
    : status === "review" ? "⚠ DO WERYFIKACJI"
    : status === "refunded" ? "↩ ZWROT"
    : status === "failed" ? "✕ NIEUDANA"
    : "NIEOPŁACONO";
  return <div className="dispatcher-payment-summary" style={{ marginTop: 5, display: "flex", flexWrap: "wrap", gap: 6, alignItems: "center", fontSize: 12 }}>
    <span>{payer}</span>
    <strong style={{ color: status === "paid" ? "#15803d" : status === "review" || status === "failed" ? "#b45309" : "inherit" }}>{label}</strong>
  </div>;
}

function DriverBadge({ b, drivers, leg = "primary" }: { b: any; drivers: any[]; leg?: "primary" | "return" }) {
  const driverId = leg === "return" ? b.return_driver_id : b.driver_id;
  const driver = drivers.find((d: any) => d.id === driverId);
  if (!driver) return <span className="dispatcher-unassigned">Bez kierowcy</span>;
  return (
    <span className="driver-color-badge" style={{ borderColor: driver.color || "#D6AD55" }}>
      <i style={{ background: driver.color || "#D6AD55" }} />
      {driver.full_name}
    </span>
  );
}

function QuickLinks({ b }: { b: any }) {
  const nav = b.service_type === "from_airport" ? b.airport_label : b.pickup_address;

  return (
    <div className="dispatcher-quick-links">
      <a href={`/panel/rezerwacje/${b.id}`}>OTWÓRZ</a>
      {b.phone && <a href={`tel:${b.phone}`}>TEL.</a>}
      {nav && (
        <a
          href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(nav)}`}
          target="_blank"
          rel="noreferrer"
        >
          MAPA
        </a>
      )}
    </div>
  );
}

function OperationalLegs({ b, nowKey }: { b: any; nowKey: string }) {
  const next = nextOperationalLeg(b, nowKey);
  return (
    <div className="dispatcher-leg-list">
      {bookingLegs(b).map((leg) => (
        <div key={leg.kind} className={next?.kind === leg.kind ? "next" : ""}>
          <span>{leg.label}</span>
          <strong>{leg.date}</strong>
          <b>{leg.kind === "return" || b.service_type === "from_airport" ? "PRZYLOT" : "WYJAZD"} {leg.time}</b>
          {(!leg.driverId || !leg.vehicleId) && <small className="dispatcher-leg-unassigned">brak pełnej obsady</small>}
        </div>
      ))}
    </div>
  );
}

function ConflictBadges({ conflicts }: { conflicts: any[] }) {
  if (!conflicts.length) return null;
  const driver = conflicts.some((x) => x.resource === "driver");
  const vehicle = conflicts.some((x) => x.resource === "vehicle");

  return (
    <div className="dispatcher-conflict-box">
      {driver && <span>⚠ KONFLIKT KIEROWCY</span>}
      {vehicle && <span>⚠ KONFLIKT POJAZDU</span>}
      <small>
        {conflicts.slice(0, 2).map((x) => `${x.otherBookingNumber} · nakłada się ${x.overlapMinutes ?? "?"} min`).join(" · ")}
      </small>
    </div>
  );
}

function FlightOps({ b, compact = false }: { b: any; compact?: boolean }) {
  return (
    <div className="dispatcher-flight-stack">
      {b.flight_number && (
        <FlightStatusBadge flight={b.flight} flightNumber={b.flight_number} compact={false} />
      )}
      {b.flightAlert && <FlightAlertBadge alert={b.flightAlert} compact={compact} />}
      {b.return_flight_number && (
        <div className="dispatcher-return-flight">
          <small>POWRÓT</small>
          <FlightStatusBadge
            flight={b.returnFlight}
            flightNumber={b.return_flight_number}
            compact={false}
          />
          {b.returnFlightAlert && <FlightAlertBadge alert={b.returnFlightAlert} compact={compact} />}
        </div>
      )}
    </div>
  );
}

function QuickStatusAction({
  b,
  driverId,
  vehicleId,
  update,
  saving,
  leg
}: {
  b: any;
  driverId: string;
  vehicleId: string;
  update: any;
  saving: boolean;
  leg?: "primary" | "return";
}) {
  const action = nextDispatcherAction(b.status);
  if (!action) return null;

  const needsResources = ["in_progress", "arrived", "picked_up"].includes(action.status);
  const blocked = needsResources && (!driverId || !vehicleId);

  return (
    <button
      type="button"
      className={`dispatcher-status-next ${blocked ? "blocked" : ""}`}
      disabled={saving}
      title={blocked ? "Najpierw przypisz kierowcę i pojazd" : undefined}
      onClick={() => update(b.id, driverId, vehicleId, action.status, leg)}
    >
      {saving ? "ZAPIS..." : action.label}
    </button>
  );
}

function DispatchRow({
  b, drivers, vehicles, update, saving, conflicts, nowKey
}: {
  b: any; drivers: any[]; vehicles: any[]; update: any; saving: boolean; conflicts: any[]; nowKey: string;
}) {
  const [driverId, setDriverId] = useState(b.driver_id ?? "");
  const [vehicleId, setVehicleId] = useState(b.vehicle_id ?? "");
  const [returnDriverId, setReturnDriverId] = useState(b.return_driver_id ?? "");
  const [returnVehicleId, setReturnVehicleId] = useState(b.return_vehicle_id ?? "");
  const company = Array.isArray(b.companies) ? b.companies[0] : b.companies;
  const overdue = isDispatcherOverdue(b, nowKey);
  const activeLeg = nextOperationalLeg({ ...b, driver_id: driverId || null, vehicle_id: vehicleId || null, return_driver_id: returnDriverId || null, return_vehicle_id: returnVehicleId || null }, nowKey);
  const activeDriver = activeLeg?.kind === "return" ? returnDriverId : driverId;
  const activeVehicle = activeLeg?.kind === "return" ? returnVehicleId : vehicleId;

  async function save(status = b.status, leg?: "primary" | "return") {
    await update(b.id, driverId, vehicleId, status, returnDriverId, returnVehicleId, leg);
  }

  const route = b.service_type === "from_airport"
    ? `${b.airport_label} → ${b.pickup_address}`
    : b.service_type === "roundtrip"
    ? `${b.pickup_address} ↔ ${b.airport_label}`
    : `${b.pickup_address} → ${b.airport_label}`;

  return (
    <tr className={`${statusStageClass(b.status)} ${b.company_id ? "dispatcher-b2b" : ""} ${overdue ? "booking-overdue" : ""} ${conflicts.length ? "dispatcher-has-conflict" : ""}`}>
      <td><UrgentBadge booking={b}/><OperationalLegs b={b} nowKey={nowKey} />{overdue && <div className="overdue-badge">⚠ TERMIN MINĄŁ</div>}</td>
      <td>
        <div className="booking-origin">{b.company_id ? <span className="origin-badge b2b">🏢 B2B · {company?.name ?? "Firma"}</span> : <span className="origin-badge private">👤 INDYWIDUALNY</span>}</div>
        <a href={`/panel/rezerwacje/${b.id}`}><strong>{b.booking_number}</strong></a>
        <div className="dispatcher-route">{route}</div><PaymentSummary b={b} /><FlightOps b={b} compact /><small>{b.customer_name}{b.phone ? ` · ${b.phone}` : ""}</small>
      </td>
      <td>
        <span className={`status ${b.status}`}>{statusPl(b.status)}</span>
        <ConflictBadges conflicts={conflicts} />
        {bookingHasMissingAssignment({ ...b, driver_id: driverId || null, vehicle_id: vehicleId || null, return_driver_id: returnDriverId || null, return_vehicle_id: returnVehicleId || null }) && <div className="dispatcher-missing-badge">⚠ NIEPEŁNA OBSADA</div>}
        <QuickStatusAction b={b} driverId={activeDriver} vehicleId={activeVehicle} leg={activeLeg?.kind} update={(_id:any,_d:any,_v:any,status:any,leg:any)=>save(status, leg)} saving={saving} />
      </td>
      <td colSpan={2}>
        <LegAssignmentControls b={b} drivers={drivers} vehicles={vehicles} driverId={driverId} vehicleId={vehicleId} returnDriverId={returnDriverId} returnVehicleId={returnVehicleId} setDriverId={setDriverId} setVehicleId={setVehicleId} setReturnDriverId={setReturnDriverId} setReturnVehicleId={setReturnVehicleId} />
      </td>
      <td><button className="btn dispatcher-save" disabled={saving} onClick={() => save()}>{saving ? "ZAPIS..." : "ZAPISZ OBSADĘ"}</button><QuickLinks b={b} /></td>
    </tr>
  );
}

function LegAssignmentControls({ b, drivers, vehicles, driverId, vehicleId, returnDriverId, returnVehicleId, setDriverId, setVehicleId, setReturnDriverId, setReturnVehicleId }: any) {
  const selects = (leg: "primary" | "return", d: string, v: string, setD: any, setV: any) => (
    <div className={`dispatcher-leg-assignment ${leg}`}>
      <strong>{leg === "return" ? "↩ POWRÓT" : "→ WYJAZD"}</strong>
      <select aria-label={`${leg === "return" ? "Powrót" : "Wyjazd"} — kierowca`} title={drivers.find((x:any) => x.id === d)?.full_name || "Wybierz kierowcę"} value={d} onChange={(e) => setD(e.target.value)}><option value="">— Kierowca —</option>{drivers.map((x:any)=><option key={x.id} value={x.id}>{x.full_name}</option>)}</select>
      <select aria-label={`${leg === "return" ? "Powrót" : "Wyjazd"} — pojazd`} title={vehicles.find((x:any) => x.id === v)?.name || "Wybierz pojazd"} value={v} onChange={(e) => setV(e.target.value)}><option value="">— Pojazd —</option>{vehicles.map((x:any)=><option key={x.id} value={x.id}>{x.name} · {x.registration}</option>)}</select>
    </div>
  );
  return <div className="dispatcher-leg-assignments">{selects("primary",driverId,vehicleId,setDriverId,setVehicleId)}{b.service_type === "roundtrip" && selects("return",returnDriverId,returnVehicleId,setReturnDriverId,setReturnVehicleId)}</div>;
}

function DispatchCard({ b, drivers, vehicles, update, saving, conflicts, nowKey }: any) {
  const [driverId, setDriverId] = useState(b.driver_id ?? "");
  const [vehicleId, setVehicleId] = useState(b.vehicle_id ?? "");
  const [returnDriverId, setReturnDriverId] = useState(b.return_driver_id ?? "");
  const [returnVehicleId, setReturnVehicleId] = useState(b.return_vehicle_id ?? "");
  const overdue = isDispatcherOverdue(b, nowKey);
  const company = Array.isArray(b.companies) ? b.companies[0] : b.companies;
  const activeLeg = nextOperationalLeg({ ...b, driver_id: driverId || null, vehicle_id: vehicleId || null, return_driver_id: returnDriverId || null, return_vehicle_id: returnVehicleId || null }, nowKey);
  const activeDriver = activeLeg?.kind === "return" ? returnDriverId : driverId;
  const activeVehicle = activeLeg?.kind === "return" ? returnVehicleId : vehicleId;
  async function save(status = b.status, leg?: "primary" | "return") { await update(b.id, driverId, vehicleId, status, returnDriverId, returnVehicleId, leg); }
  const route = b.service_type === "from_airport" ? `${b.airport_label} → ${b.pickup_address}` : b.service_type === "roundtrip" ? `${b.pickup_address} ↔ ${b.airport_label}` : `${b.pickup_address} → ${b.airport_label}`;

  return (
    <article className={`dispatcher-card dispatcher-trip-card ${statusStageClass(b.status)} ${b.company_id ? "dispatcher-b2b" : ""} ${overdue ? "booking-overdue" : ""} ${conflicts.length ? "dispatcher-has-conflict" : ""}`}>
      <UrgentBadge booking={b}/><header className="dispatcher-card-head dispatcher-trip-header">
        <div className="dispatcher-trip-identity">
          <span className="booking-origin">{b.company_id ? <span className="origin-badge b2b">🏢 {company?.name ?? "B2B"}</span> : <span className="origin-badge private">👤 INDYWIDUALNY</span>}</span>
          <a className="dispatcher-trip-number" href={`/panel/rezerwacje/${b.id}`}>{b.booking_number}</a>
        </div>
        <div className="dispatcher-trip-status">
          <span className={`status ${b.status}`}>{statusPl(b.status)}</span>
          <PaymentSummary b={b} />
        </div>
      </header>

      <div className="dispatcher-trip-overview">
        <section className="dispatcher-trip-dates" aria-label="Terminy kursu">
          <h3>Termin</h3>
          <OperationalLegs b={b} nowKey={nowKey} />
        </section>
        <section className="dispatcher-card-route dispatcher-trip-route" aria-label="Klient i trasa">
          <h3>Klient / trasa</h3>
          <strong>{b.customer_name}</strong>
          <span>{route}</span>
          {b.phone && <a className="dispatcher-trip-phone" href={`tel:${b.phone}`}>{b.phone}</a>}
          <FlightOps b={b} compact />
        </section>
      </div>

      {overdue && <div className="overdue-badge">⚠ TERMIN MINĄŁ — status niezamknięty</div>}
      <ConflictBadges conflicts={conflicts} />
      {bookingHasMissingAssignment({ ...b, driver_id: driverId || null, vehicle_id: vehicleId || null, return_driver_id: returnDriverId || null, return_vehicle_id: returnVehicleId || null }) && <div className="dispatcher-missing-badge">⚠ NIEPEŁNA OBSADA</div>}

      <section className="dispatcher-trip-crew" aria-label="Obsada kursu">
        <h3>Obsada kursu</h3>
        <LegAssignmentControls b={b} drivers={drivers} vehicles={vehicles} driverId={driverId} vehicleId={vehicleId} returnDriverId={returnDriverId} returnVehicleId={returnVehicleId} setDriverId={setDriverId} setVehicleId={setVehicleId} setReturnDriverId={setReturnDriverId} setReturnVehicleId={setReturnVehicleId}/>
      </section>
      <footer className="dispatcher-trip-footer">
        <div className="dispatcher-mobile-actions">
          <button type="button" className="btn secondary" disabled={saving} onClick={() => save()}>{saving ? "ZAPIS..." : "ZAPISZ OBSADĘ"}</button>
          <QuickStatusAction b={b} driverId={activeDriver} vehicleId={activeVehicle} leg={activeLeg?.kind} update={(_id:any,_d:any,_v:any,status:any,leg:any)=>save(status, leg)} saving={saving}/>
        </div>
        <QuickLinks b={b}/>
      </footer>
    </article>
  );
}

