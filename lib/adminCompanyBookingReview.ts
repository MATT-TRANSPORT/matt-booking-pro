import { createHmac, timingSafeEqual } from "node:crypto";
import type { CompanyQuote } from "@/lib/companyPricing";

const reviewLifetimeMs = 10 * 60 * 1000;

function signature(payload: string) {
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!key) throw new Error("Brak konfiguracji podpisu podglądu wyceny.");
  return createHmac("sha256", key).update("matt-admin-b2b-review:").update(payload).digest();
}

export function signBookingReview(fingerprint: string, quote: CompanyQuote | null) {
  const review = { fingerprint, quote, validUntil: Date.now() + reviewLifetimeMs };
  const payload = Buffer.from(JSON.stringify(review)).toString("base64url");
  return `${payload}.${signature(payload).toString("base64url")}`;
}

export function readBookingReview(token: unknown, fingerprint: string): { quote: CompanyQuote | null } | null {
  if (typeof token !== "string" || token.length > 60_000) return null;
  const parts = token.split(".");
  if (parts.length !== 2 || parts.some((part) => !/^[A-Za-z0-9_-]+$/.test(part))) return null;

  const [payload, encodedSignature] = parts;
  const supplied = Buffer.from(encodedSignature, "base64url");
  const expected = signature(payload);
  if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) return null;

  try {
    const review = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    if (review.fingerprint !== fingerprint || !Number.isFinite(review.validUntil) || review.validUntil <= Date.now()) return null;
    return { quote: review.quote };
  } catch {
    return null;
  }
}
