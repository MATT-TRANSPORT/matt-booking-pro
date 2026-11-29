const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const Module = require("node:module");
const ts = require("typescript");

process.env.SUPABASE_SERVICE_ROLE_KEY = "fixture-test-signing-key";

const routePaths = { outbound: ["Postój testowy"], inbound: [] };
let booking, role, held, saveConflict, expiryFails, calls;
function reset(options = {}) {
  booking = {
    id: "test-id", company_id: "company-test", booking_number: "B2B-TEST", status: "confirmed",
    service_type: "to_airport", vehicle_type: "car", passengers: 2, customer_name: "Test User",
    travel_date: "2031-01-02", travel_time: "09:00:00", pickup_address: "Adres testowy",
    airport_key: "pyrzowice", airport_label: "Pyrzowice", email: "test@example.invalid", phone: "",
    price_net: 300, vat_rate: 8, vat_price: 24, price_gross: 324, updated_at: "v1",
    payment_status: "pending", payment_checkout_session_id: "cs_test", ...options
  };
  role = "admin";
  held = saveConflict = expiryFails = false;
  calls = [];
}

const admin = {
  from(table) {
    if (table === "bookings") return { select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: booking }) }) }) };
    if (table === "booking_history") {
      const q = { select: () => q, eq: () => q, like: () => q, not: () => q, limit: async () => ({ data: [] }) };
      return q;
    }
    throw new Error(`Unmocked table: ${table}`);
  },
  async rpc(name, args) {
    if (name === "admin_b2b_has_financial_hold") return { data: held };
    calls.push({ name, args });
    return { data: saveConflict ? null : "2030-01-01T00:00:00Z" };
  }
};

const original = Module._load;
Module._load = function(id, parent, main) {
  if (id === "@/lib/apiAdmin") return { apiAdmin: async () => ({ admin, user: { id: "administrator" }, profile: { role } }) };
  if (id === "@/lib/companyPricing") return {
    calculateCompanyQuote: async (_admin, input) => {
      if (calls.some((call) => call.quote)) throw new Error("Route provider changed the result after preview");
      calls.push({ quote: input });
      return { airportLabel: "Pyrzowice", net: 340, vatRate: 8, distanceKm: 50, snapshot: { route_stops: input.routeStops, calculated_at: new Date().toISOString() } };
    },
    bookingPricingFields: () => ({ distance_km: 50 })
  };
  if (id === "@/lib/stripeServer") return { expireCheckoutSessionForChange: async (session) => {
    calls.push({ expired: session });
    if (expiryFails) throw new Error("Fixture Stripe error");
  } };
  if (id === "@/lib/adminCompanyBookingCalendar") return { syncEditedCompanyBooking: async () => {
    calls.push({ calendar: true });
    return true;
  } };
  if (id === "@/lib/pushServer") return { sendDriverPush: async () => {} };
  if (id.startsWith("@/")) id = path.join(__dirname, "..", id.slice(2));
  return original.call(this, id, parent, main);
};

require.extensions[".ts"] = (mod, file) => mod._compile(ts.transpileModule(fs.readFileSync(file, "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true }
}).outputText, file);

const { companyBookingEditValues } = require("../lib/adminCompanyBooking.ts");
const { billWithLines, quoteWithSavedBillingLines } = require("../lib/companyBookingAdjustments.ts");
const { POST } = require("../app/api/admin/bookings/[id]/edit-b2b/route.ts");
const request = (body) => POST({ json: async () => body }, { params: Promise.resolve({ id: "test-id" }) });
const makeBody = (changed) => ({ action: "preview", version: booking.updated_at, values: { ...companyBookingEditValues(booking), ...changed } });
const charge = { label: "Postój", kind: "charge", netCents: 2500 };
const discount = { label: "Rabat firmowy", kind: "discount", netCents: 1000 };

test("manual charges and discounts persist across a later route quote and are included once", () => {
  assert.deepEqual(billWithLines(340, 8, [charge, discount]), { net: 355, vat: 28.4, gross: 383.4 });
  const original = { net: 340, vatRate: 8, snapshot: { price_net: 340 } };
  const recalculated = quoteWithSavedBillingLines(original, { manual_billing_lines: [charge, discount] });
  assert.equal(recalculated.gross, 383.4);
  assert.equal(recalculated.snapshot.net_before_manual_lines, 340);
  assert.throws(() => billWithLines(5, 8, [discount]), /Rabaty/);
});

test("admin edits ordered stops, passenger and billing after reviewing the price, then renews the stable payment flow", async () => {
  reset();
  const body = makeBody({ passengers: 3, pickup_address: "Nowy adres", email: "", ...routePaths, lines: [charge, discount] });
  const previewResponse = await request(body);
  assert.equal(previewResponse.status, 200);
  const preview = await previewResponse.json();
  assert.equal(preview.price.gross, 383.4);
  assert.equal(calls.length, 1);
  assert.equal((await request({ ...body, action: "save", reviewToken: "incorrect" })).status, 409);
  const changedAfterReview = { ...body, values: { ...body.values, passengers: 2 }, action: "save", reviewToken: preview.reviewToken };
  assert.equal((await request(changedAfterReview)).status, 409);
  const response = await request({ ...body, action: "save", reviewToken: preview.reviewToken });
  assert.equal(response.status, 200);
  assert.equal(calls.filter((call) => call.quote).length, 1);
  const save = calls.find((call) => call.name === "admin_edit_b2b_booking");
  assert.equal(save.args.p_patch.email, "");
  assert.equal(save.args.p_patch.company_employee_id, null);
  assert.equal(save.args.p_patch.total_price, 383.4);
  assert.deepEqual(save.args.p_patch.pricing_snapshot.route_stops, routePaths);
  assert.match(save.args.p_event, /Postój/);
  assert.ok(calls.findIndex((call) => call.expired) < calls.findIndex((call) => call.name));
  assert.equal(calls.at(-1).calendar, true);
});

test("paid and externally settled bookings accept a new time without altering price or Stripe", async () => {
  for (const external of [false, true]) {
    reset(external ? {} : { payment_status: "paid", payment_paid_at: "2030-01-01", payment_intent_id: "pi_paid" });
    held = external;
    assert.equal((await request(makeBody({ lines: [charge] }))).status, 409);
    const body = makeBody({ travel_time: "11:30" });
    const preview = await (await request(body)).json();
    assert.equal(preview.clearCheckout, false);
    const response = await request({ ...body, action: "save", reviewToken: preview.reviewToken });
    assert.equal(response.status, 200);
    assert.deepEqual(calls[0].args.p_patch, { travel_time: "11:30" });
  }
});

test("forbidden role, stale form, bad return dates and failed Stripe expiry cannot change the booking", async () => {
  reset();
  const body = makeBody({ notes: "Test" });
  role = "dispatcher";
  assert.equal((await request(body)).status, 403);
  role = "admin";
  assert.equal((await request({ ...body, version: "already stale" })).status, 409);
  assert.equal((await request(makeBody({ service_type: "roundtrip", return_date: "2031-01-01", return_time: "10:00" }))).status, 400);
  const preview = await (await request(body)).json();
  expiryFails = true;
  assert.equal((await request({ ...body, action: "save", reviewToken: preview.reviewToken })).status, 409);
  assert.equal(calls.some((call) => call.name || call.calendar), false);
  expiryFails = false;
  saveConflict = true;
  assert.equal((await request({ ...body, action: "save", reviewToken: preview.reviewToken })).status, 409);
  assert.equal(calls.some((call) => call.calendar), false);
});
