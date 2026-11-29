import type { CompanyQuote } from "@/lib/companyPricing";

export type BillingLine = { label: string; kind: "charge" | "discount"; netCents: number };

export function readBillingLines(value: unknown): BillingLine[] {
  if (!Array.isArray(value) || value.length > 20) throw new Error("Można dodać maksymalnie 20 pozycji.");
  return value.map((line) => {
    const label = typeof line?.label === "string" ? line.label.trim() : "";
    if (!label || label.length > 120 || !["charge", "discount"].includes(line?.kind) ||
        !Number.isSafeInteger(line.netCents) || line.netCents < 1 || line.netCents > 10_000_000) {
      throw new Error("Każda pozycja wymaga opisu i prawidłowej kwoty netto.");
    }
    return { label, kind: line.kind, netCents: line.netCents };
  });
}

export function billWithLines(baseNet: number, vatRate: number, lines: BillingLine[]) {
  const baseCents = Math.round(baseNet * 100);
  const netCents = lines.reduce((total, line) => total + (line.kind === "charge" ? line.netCents : -line.netCents), baseCents);
  if (!Number.isSafeInteger(netCents) || netCents < 0 || !Number.isFinite(vatRate) || vatRate < 0) {
    throw new Error("Rabaty przekraczają wartość rezerwacji lub dane rozliczenia są nieprawidłowe.");
  }
  const vatCents = Math.round(netCents * Math.round(vatRate * 100) / 10_000);
  return { net: netCents / 100, vat: vatCents / 100, gross: (netCents + vatCents) / 100 };
}

export function quoteWithSavedBillingLines(quote: CompanyQuote, snapshot: any): CompanyQuote {
  const lines = readBillingLines(snapshot?.manual_billing_lines ?? []);
  if (!lines.length) return quote;
  const price = billWithLines(quote.net, quote.vatRate, lines);
  return {
    ...quote, ...price,
    snapshot: {
      ...quote.snapshot, manual_billing_lines: lines, net_before_manual_lines: quote.net,
      price_net: price.net, vat_amount: price.vat, price_gross: price.gross
    }
  };
}
