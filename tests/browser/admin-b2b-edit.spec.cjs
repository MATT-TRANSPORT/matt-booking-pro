const { test, expect } = require("@playwright/test");

test("administrator previews and saves a B2B adjustment on desktop and mobile", async ({ page, context }, info) => {
  test.skip(info.project.metadata.bookingLocale !== "pl", "Panel administracyjny jest po polsku.");
  const user = { id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", email: "admin@example.invalid", aud: "authenticated",
    role: "authenticated", app_metadata: {}, user_metadata: {} };
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const access_token = [encode({ alg: "HS256", typ: "JWT" }),
    encode({ sub: user.id, aud: user.aud, role: user.role, exp: 4102444800, email: user.email }), "test-signature"].join(".");
  const session = { access_token, refresh_token: "test-only-refresh", expires_at: 4102444800, expires_in: 3600, token_type: "bearer", user };
  await context.addCookies([{ name: "sb-127-auth-token", value: "base64-" + encode(session), domain: "127.0.0.1", path: "/" }]);

  const requests = [];
  await context.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.hostname !== "127.0.0.1") return route.abort();
    if (!url.pathname.endsWith("/edit-b2b")) return route.continue();
    const body = route.request().postDataJSON();
    requests.push(body);
    if (body.action === "save") return route.fulfill({ json: { ok: true, calendarSynced: true } });
    return route.fulfill({ json: { price: { net: 790, vat: 63.2, gross: 853.2 }, oldPrice: 864,
      changes: ["Pozycje rozliczeniowe: — → Rabat firmowy (−10.00 zł netto)"], reviewToken: "review-fixture", clearCheckout: false } });
  });

  await page.goto("/panel/rezerwacje/fixture-booking");
  await page.getByText("Edytuj rezerwację B2B", { exact: true }).click();
  await page.getByLabel("Data powrotu", { exact: true }).fill("2027-02-01");
  await page.getByLabel("Godzina powrotu", { exact: true }).fill("15:45");
  await page.getByRole("button", { name: "Dodaj pozycję" }).click();
  await page.getByLabel("Rodzaj pozycji 1").selectOption("discount");
  await page.getByLabel("Opis", { exact: true }).fill("Rabat firmowy");
  await page.getByLabel("Kwota netto (zł)").fill("10,00");
  await page.getByRole("button", { name: "Sprawdź zmiany" }).click();
  await expect(page.getByRole("region", { name: "Podgląd zmian" })).toContainText("853,20");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  expect(requests).toHaveLength(1);
  await page.getByRole("button", { name: "Zapisz zmiany" }).click();
  await expect(page.getByText("Zmiany zapisane.", { exact: true })).toBeVisible();
  expect(requests[1]).toMatchObject({ action: "save", reviewToken: "review-fixture",
    values: { return_date: "2027-02-01", return_time: "15:45",
      lines: [{ kind: "discount", label: "Rabat firmowy", netCents: 1000 }] } });
});
