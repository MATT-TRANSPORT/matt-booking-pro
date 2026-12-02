/** Driver-facing collection rules. Company invoices / online transfers are not cash due. */
export function driverPaymentDue(booking: any, leg: "primary" | "return" = "primary") {
  const gross = Number(booking?.company_id
    ? booking?.price_gross ?? booking?.total_price ?? 0
    : booking?.total_price ?? 0);
  const grossCents = Number.isFinite(gross) && gross > 0 ? Math.round(gross * 100) : 0;
  const status = String(booking?.payment_status || "pending").toLowerCase();
  const method = String(booking?.payment_method || "").toLowerCase();
  const company = Boolean(booking?.company_id);
  const settled = status === "paid";
  const review = status === "review";
  const refunded = status === "refunded";
  const online = method === "online" || ["employee_payment", "client_online", "sl_company_online"].includes(method) || Boolean(booking?.online_payment_requested);
  const transfer = method === "bank_transfer";
  const cash = !company && !online && !transfer && !settled && !review && !refunded && status !== "failed";
  const returnOfRoundtrip = leg === "return" && Boolean(booking?.return_date);
  const collectibleCents = cash && !returnOfRoundtrip ? grossCents : 0;
  let label = "KWOTA DO POBRANIA";
  let note = "Gotówka od pasażera; potwierdź, czy płatność nie została już rozliczona.";
  if (settled) { label = "OPŁACONO"; note = "Nie pobieraj ponownie ceny przejazdu."; }
  else if (returnOfRoundtrip && cash) { label = "SPRAWDŹ ROZLICZENIE POWROTU"; note = "Pokazana kwota obejmuje całą rezerwację w obie strony. Nie pobieraj jej ponownie bez potwierdzenia przez dyspozytora."; }
  else if (review || refunded || status === "failed") {
    label = "PŁATNOŚĆ DO WYJAŚNIENIA";
    note = "Skontaktuj się z dyspozytorem przed pobraniem kwoty.";
  } else if (company) {
    label = method === "client_online" ? "PŁATNOŚĆ ONLINE KLIENTA" : ["employee_payment", "sl_company_online"].includes(method) ? "PŁATNOŚĆ ONLINE FIRMY" : "ROZLICZENIE FIRMOWE";
    note = method === "client_online" ? "Pasażer płaci przez link online. Nie pobieraj opłaty w pojeździe." : "Nie pobieraj ceny przejazdu od pasażera; rozliczenie prowadzi firma.";
  } else if (online) {
    label = "PŁATNOŚĆ ONLINE";
    note = "Klient płaci online — nie pobieraj ponownie bez potwierdzenia.";
  } else if (transfer) {
    label = "PRZELEW TRADYCYJNY";
    note = "Płatność przelewem — nie pobieraj gotówki bez potwierdzenia.";
  }
  return { grossCents, collectibleCents, label, note };
}

export function driverPln(cents: number): string {
  return (Math.max(0, cents) / 100).toLocaleString("pl-PL", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  }) + " zł";
}
