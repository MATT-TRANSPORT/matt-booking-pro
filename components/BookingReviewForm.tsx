"use client";
import { customerFetch } from "@/lib/customerFetch";
import { customerText } from "@/lib/customerCopy";
import { useCustomerLocale } from "@/lib/useCustomerLocale";

import { useEffect, useState } from "react";

export default function BookingReviewForm({ token }: { token: string }) {
 const fetchCustomer=(input:RequestInfo|URL,init?:RequestInit)=>customerFetch(locale,input,init);
  const t = (key: string) => customerText(key, locale);
  const [booking, setBooking] = useState<any>(null);
  const locale = useCustomerLocale(booking?.customer_locale);
  const [rating, setRating] = useState(0);
  const [feedback, setFeedback] = useState("");
  const [googleUrl, setGoogleUrl] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setGoogleUrl("");
    fetchCustomer(`/api/review/${token}`)
      .then(async (r) => ({ ok: r.ok, data: await r.json() }))
      .then(({ ok, data }) => {
        if (!ok) {
          setMessage(data.error || "Nie udało się otworzyć formularza oceny.");
          return;
        }
        setBooking(data.booking);
        setGoogleUrl(data.google_url || "");
        if (data.review) {
          setRating(Number(data.review.rating || 0));
          setFeedback(data.review.feedback || "");
          setMessage("Dziękujemy — Twoja ocena jest już zapisana.");
        }
      });
  }, [token]);

  async function submit() {
    if (!rating || busy) return;
    setBusy(true);
    setMessage("");
    const r = await fetchCustomer(`/api/review/${token}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ rating, feedback })
    });
    const data = await r.json();
    setBusy(false);
    if (!r.ok) {
      setMessage(data.error || "Nie udało się zapisać oceny.");
      return;
    }
    setGoogleUrl(data.google_url || "");
    setMessage("Dziękujemy za opinię. Twoje uwagi trafiły bezpośrednio do MATT TRANSPORT.");
  }

  function trackGoogleClick() {
    if (!googleUrl) return;
    void fetchCustomer(`/api/review/${token}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "google_click" }),
      keepalive: true
    }).catch(() => null);
  }

  return (
    <main className="container" style={{ maxWidth: 720 }}>
      <div className="card" style={{ marginTop: 28 }}>
        <span className="badge">MATT TRANSPORT</span>
        <h1 style={{ marginTop: 10 }}>{t("Jak minęła podróż?")}</h1>
        {booking && <p className="muted">{t("Rezerwacja")} {booking.booking_number} · {booking.customer_name}</p>}

        <div style={{ display: "flex", gap: 10, justifyContent: "center", flexWrap: "wrap", margin: "28px 0" }}>
          {[1,2,3,4,5].map((n) => (
            <button
              key={n}
              type="button"
              aria-label={t("Ocena {n} na 5").replace("{n}", String(n))}
              onClick={() => setRating(n)}
              style={{
                fontSize: 34,
                width: 58,
                height: 58,
                borderRadius: 12,
                border: rating >= n ? "1px solid #d5ae5d" : "1px solid #343b49",
                background: rating >= n ? "#3a321f" : "#10141b",
                cursor: "pointer"
              }}
            >⭐</button>
          ))}
        </div>

        <label>
          {rating && rating < 5 ? t("Co możemy poprawić?") : t("Dodatkowa uwaga (opcjonalnie)")}
          <textarea
            rows={5}
            maxLength={2000}
            value={feedback}
            onChange={(e) => setFeedback(e.target.value)}
            placeholder={rating && rating < 5 ? t("Napisz krótko, co wymagało poprawy…") : t("Możesz zostawić kilka słów…")}
          />
        </label>

        <button className="btn" style={{ width: "100%", marginTop: 16 }} disabled={!rating || busy} onClick={submit}>
          {busy ? t("ZAPISYWANIE...") : t("ZAPISZ OCENĘ")}
        </button>

        {message && <div className="admin-save-message" style={{ marginTop: 14 }}>{t(message)}</div>}

        {googleUrl && (
          <div style={{ marginTop: 20 }}>
            <p className="muted">{t("Opcjonalnie możesz wystawić publiczną opinię w Google, niezależnie od oceny w tym formularzu.")}</p>
            <a className="btn secondary" style={{ display: "block", textAlign: "center", width: "100%", marginTop: 8 }} href={googleUrl}
              target="_blank" rel="noopener noreferrer" onClick={trackGoogleClick}>
              {t("⭐ DODAJ OPINIĘ W GOOGLE")}
            </a>
          </div>
        )}
      </div>
    </main>
  );
}
