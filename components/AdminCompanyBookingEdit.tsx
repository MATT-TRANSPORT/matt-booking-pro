"use client";
import {confirmAssignment} from "@/lib/confirmAssignment";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { editLabels, type CompanyBookingEditValues } from "@/lib/adminCompanyBooking";
import type { BillingLine } from "@/lib/companyBookingAdjustments";

type Preview = {
  price: { net: number; vat: number; gross: number };
  oldPrice: number;
  changes: string[];
  reviewToken: string;
  clearCheckout: boolean;
};
type AmountLine = { label: string; kind: BillingLine["kind"]; amount: string; id: number };
type TextField = "pickup_address" | "travel_date" | "travel_time" | "return_date" | "return_time" |
  "flight_number" | "return_flight_number" | "customer_name" | "phone" | "email";

const format = (amount: number) => amount.toLocaleString("pl-PL", { style: "currency", currency: "PLN" });
const formLines = (lines: BillingLine[]) => lines.map((line, id) => ({
  id, label: line.label, kind: line.kind, amount: (line.netCents / 100).toFixed(2)
}));

export default function AdminCompanyBookingEdit({
  bookingId, version, initial, airports, completed, financiallyLocked, allowPaymentEdit = false
}: {
  bookingId: string; version: string | null; initial: CompanyBookingEditValues;
  airports: { key: string; label: string }[]; completed: boolean; financiallyLocked: boolean; allowPaymentEdit?: boolean;
}) {
  const router = useRouter();
  const [values, setValues] = useState(initial);
  const [lines, setLines] = useState(() => formLines(initial.lines));
  const [stops, setStops] = useState(() => ({ outbound: initial.outbound.join("\n"), inbound: initial.inbound.join("\n") }));
  const [reprice, setReprice] = useState(false);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [savedVersion, setSavedVersion] = useState<string | null>(null);
  const editingTrip = !completed && !financiallyLocked;
  const roundtrip = values.service_type === "roundtrip";

  useEffect(() => {
    setValues(initial);
    setLines(formLines(initial.lines));
    setStops({ outbound: initial.outbound.join("\n"), inbound: initial.inbound.join("\n") });
    setPreview(null);
    setReprice(false);
  }, [initial, version]);

  function setField<K extends keyof CompanyBookingEditValues>(key: K, value: CompanyBookingEditValues[K]) {
    setPreview(null);
    setValues((current) => ({ ...current, [key]: value }));
  }

  function updateLine(id: number, patch: Partial<AmountLine>) {
    setPreview(null);
    setLines((current) => current.map((line) => line.id === id ? { ...line, ...patch } : line));
  }

  async function submit(save: boolean) {
    setMessage("");
    setBusy(true);
    try {
      const billingLines = lines.map(({ label, kind, amount }) => {
        const decimal = amount.trim().replace(",", ".");
        if (!/^\d+(\.\d{1,2})?$/.test(decimal)) throw new Error("Podaj kwotę z dokładnością do dwóch miejsc po przecinku.");
        return { label, kind, netCents: Math.round(Number(decimal) * 100) };
      });
      const split = (value: string) => value.split("\n").map((address) => address.trim()).filter(Boolean);
      const response = await confirmAssignment(`/api/admin/bookings/${bookingId}/edit-b2b`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: save ? "save" : "preview", version, reprice,
          reviewToken: preview?.reviewToken,
          values: { ...values, outbound: split(stops.outbound), inbound: split(stops.inbound), lines: billingLines }
        })
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Nie udało się zapisać zmian.");
      if (save) {
        setSavedVersion(version);
        setPreview(null);
        setMessage(data.calendarSynced ? "Zmiany zapisane." : "Zmiany zapisane. Synchronizacja kalendarza oczekuje na ponowienie.");
        router.refresh();
      } else {
        setPreview(data);
      }
    } catch (error) {
      setPreview(null);
      setMessage(error instanceof Error ? error.message : "Błąd połączenia z panelem.");
    } finally {
      setBusy(false);
    }
  }

  function textField(key: TextField, type = "text", required = false) {
    return <label>{editLabels[key]}<input type={type} required={required} value={values[key]}
      onChange={(event) => setField(key, event.target.value)} /></label>;
  }

  if (completed && financiallyLocked) return <p className="card">Edycja rozliczenia jest zablokowana przez płatność lub dokument.</p>;

  return <details className="card panel-collapsible-card" style={{ marginBottom: 16 }}>
    <summary className="panel-collapsible-summary"><strong>{completed ? "Edytuj rozliczenie B2B" : "Edytuj rezerwację B2B"}</strong></summary>
    <form className="panel-collapsible-content" onSubmit={(event) => { event.preventDefault(); void submit(false); }}>
      {financiallyLocked && <p>Rozliczenie jest zablokowane. Dostępna jest zmiana terminu i numeru lotu.</p>}
      <fieldset disabled={busy || (savedVersion !== null && savedVersion === version)} style={{ border: 0, padding: 0, minWidth: 0 }}>
        {editingTrip && <div className="admin-action-grid">
          <label>Rodzaj transferu<select value={values.service_type} onChange={(event) => setField("service_type", event.target.value)}>
            <option value="to_airport">Na lotnisko</option>
            <option value="from_airport">Z lotniska</option>
            <option value="roundtrip">W obie strony</option>
          </select></label>
          <label>Lotnisko<select value={values.airport_key} onChange={(event) => setField("airport_key", event.target.value)}>
            {!airports.some((airport) => airport.key === values.airport_key) && <option value={values.airport_key}>{values.airport_key}</option>}
            {airports.map((airport) => <option key={airport.key} value={airport.key}>{airport.label}</option>)}
          </select></label>
          {textField("pickup_address", "text", true)}
          <label>Kategoria pojazdu<select value={values.vehicle_type} onChange={(event) => setField("vehicle_type", event.target.value)}>
            <option value="car">Samochód do 3 pasażerów</option>
            <option value="bus">Bus do 8 pasażerów</option>
          </select></label>
          <label>Liczba pasażerów<input type="number" min={1} max={values.vehicle_type === "bus" ? 8 : 3}
            value={values.passengers || ""} required onChange={(event) => setField("passengers", Number(event.target.value))} /></label>
          {textField("customer_name", "text", true)}
          {textField("phone", "tel")}
          {textField("email", "email", values.payment_method === "client_online")}
          {allowPaymentEdit && <label>Sposób płatności<select value={values.payment_method === "sl_company_online" && initial.payment_method === "employee_payment" ? "employee_payment" : values.payment_method} onChange={(event) => setField("payment_method", event.target.value === "employee_payment" ? "sl_company_online" : event.target.value)}>
            <option value="company_transfer">Faktura SL Poland</option>
            <option value={initial.payment_method === "employee_payment" ? "employee_payment" : "sl_company_online"}>Płatność online SL Poland</option>
            <option value="client_online">Płatność online klienta</option>
          </select></label>}
        </div>}
        {!completed && <div className="admin-action-grid" style={{ marginTop: 12 }}>
          {textField("travel_date", "date", true)}
          {textField("travel_time", "time", true)}
          {textField("flight_number")}
          {roundtrip && <>{textField("return_date", "date", true)}{textField("return_time", "time", true)}{textField("return_flight_number")}</>}
        </div>}
        {editingTrip && <div style={{ marginTop: 12 }}>
          {(["outbound", ...(roundtrip ? ["inbound"] : [])] as ("outbound" | "inbound")[]).map((leg) =>
            <label key={leg}>{editLabels[leg]} (jeden adres w wierszu)
              <textarea rows={3} value={stops[leg]} onChange={(event) => {
                setPreview(null);
                setStops((current) => ({ ...current, [leg]: event.target.value }));
              }} />
            </label>
          )}
          <label>Uwagi<textarea rows={3} value={values.notes} onChange={(event) => setField("notes", event.target.value)} /></label>
          <label><input type="checkbox" checked={reprice} onChange={(event) => {
            setReprice(event.target.checked);
            setPreview(null);
          }} /> Przelicz cenę według warunków firmy</label>
        </div>}
        {!financiallyLocked && <section style={{ marginTop: 16 }}>
          <h3>Pozycje rozliczeniowe netto</h3>
          {lines.map((line, index) => <div className="admin-action-grid" key={line.id} style={{ marginBottom: 10 }}>
            <label>Rodzaj pozycji {index + 1}<select value={line.kind} onChange={(event) => updateLine(line.id, { kind: event.target.value as BillingLine["kind"] })}>
              <option value="charge">Dopłata</option><option value="discount">Rabat</option>
            </select></label>
            <label>Opis<input required maxLength={120} value={line.label} onChange={(event) => updateLine(line.id, { label: event.target.value })} /></label>
            <label>Kwota netto (zł)<input required inputMode="decimal" value={line.amount} onChange={(event) => updateLine(line.id, { amount: event.target.value })} /></label>
            <button className="btn secondary" type="button" onClick={() => {
              setPreview(null);
              setLines((current) => current.filter((item) => item.id !== line.id));
            }}>Usuń pozycję {index + 1}</button>
          </div>)}
          <button className="btn secondary" type="button" disabled={lines.length >= 20} onClick={() => {
            setPreview(null);
            setLines((current) => [...current, { id: Math.max(-1, ...current.map((line) => line.id)) + 1, kind: "charge", label: "", amount: "" }]);
          }}>Dodaj pozycję</button>
        </section>}
        <button className="btn secondary" type="submit" style={{ marginTop: 16 }}>Sprawdź zmiany</button>
        {preview && <section aria-label="Podgląd zmian" style={{ marginTop: 12 }}>
          <ul>{preview.changes.map((change) => <li key={change}>{change}</li>)}</ul>
          <p>Netto {format(preview.price.net)} · VAT {format(preview.price.vat)} · Brutto {format(preview.price.gross)}</p>
          {preview.clearCheckout && <p>Po zapisie rozpoczęta sesja Stripe wygaśnie. Stały link otworzy płatność z aktualnymi danymi.</p>}
          <button className="btn" type="button" onClick={() => void submit(true)}>Zapisz zmiany</button>
        </section>}
      </fieldset>
      {busy && <p role="status">Przetwarzanie zmian…</p>}
      {message && <p role="status">{message}</p>}
    </form>
  </details>;
}
