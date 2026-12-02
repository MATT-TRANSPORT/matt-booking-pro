export type CompanyPaymentMethod = "company_transfer" | "employee_payment" | "sl_company_online" | "client_online";

export function isSlPoland(name: unknown) {
  return typeof name === "string" && /^SL Poland(?: Sp\. z o\.o\.?)?$/i.test(name.trim());
}

export function companyPaymentMethodLabel(method: unknown) {
  if (method === "client_online") return "Płatność online klienta";
  if (method === "sl_company_online") return "Płatność online SL Poland";
  if (method === "employee_payment") return "Płatność online firmy";
  return "Przelew firmowy";
}

export function isCompanyOnlinePayment(method: unknown) {
  return companyCanPayOnline(method) || method === "client_online";
}

export function companyCanPayOnline(method: unknown) {
  return method === "employee_payment" || method === "sl_company_online";
}

export async function permitsClientOnlinePayment(admin: any, companyId: string) {
  const { data, error } = await admin.from("companies").select("name").eq("id", companyId).single();
  if (error) throw new Error("Nie udało się sprawdzić ustawień płatności firmy.");
  return isSlPoland(data?.name);
}
