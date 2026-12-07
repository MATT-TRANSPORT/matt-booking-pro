import { permitsClientOnlinePayment } from "@/lib/companyPaymentMethod";
import { bookingDateTime, pastBookingDateMessage } from "@/lib/bookingDateTime";
import { customerJson, requestCustomerLocale, readCustomerBody } from "@/lib/customerErrors";
import { resolveCustomerLocale } from "@/lib/bookingLocale";
import { localizedReceivedEmail } from "@/lib/localizedBookingEmails";
import { after, NextRequest, NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { sendMattEmail } from "@/lib/email";
import { adminNewBookingEmail } from "@/lib/emailTemplates";
import { bookingPricingFields, calculateCompanyQuote } from "@/lib/companyPricing";
import { sendNewBookingAdminPush } from "@/lib/adminNotifications";

export const runtime = "nodejs";

export async function POST(req: NextRequest) {
  let responseLocale=requestCustomerLocale(req);
  const json=(payload:any,init?:ResponseInit)=>customerJson(responseLocale,payload,init);
  const auth = await createClient();
  const { data: { user } } = await auth.auth.getUser();

  if (!user) {
    return json({ error: "Brak autoryzacji." }, { status: 401 });
  }

  const { data: membership } = await auth
    .from("company_users")
    .select("company_id,role")
    .eq("user_id", user.id)
    .eq("active", true)
    .single();

  if (!membership) {
    return json({ error: "Brak przypisanej firmy." }, { status: 403 });
  }

  const parsed = await readCustomerBody(req);
  if (!parsed.ok) return parsed.response;
  const body = parsed.body;
  responseLocale = parsed.locale;
  if (!body.address || !body.airport || !body.travelDate || !body.travelTime) {
    return json({ error: "Uzupełnij wymagane pola." }, { status: 400 });
  }
  const departure = bookingDateTime(body.travelDate, body.travelTime);
  if (!departure) {
    return json({ error: "Podaj prawidłowy termin wyjazdu." }, { status: 400 });
  }
  if (departure.getTime() <= Date.now()) return json({ error: pastBookingDateMessage }, { status: 400 });
  if (body.serviceType === "roundtrip") {
    if (!body.returnDate || !body.returnTime) {
      return json({ error: "Dla przejazdu w obie strony podaj datę i godzinę powrotu." }, { status: 400 });
    }
    const back = bookingDateTime(body.returnDate, body.returnTime);
    if (!back || back.getTime() <= departure.getTime()) {
      return json({ error: "Termin powrotu musi być późniejszy niż wyjazd." }, { status: 400 });
    }
  }
  if (body.passengers !== undefined && (!Number.isInteger(Number(body.passengers)) || Number(body.passengers) < 1 || Number(body.passengers) > 8)) {
    return json({ error: "Nieprawidłowe dane formularza." }, { status: 400 });
  }
  const admin = createAdminClient();

  if (["client_online", "sl_company_online"].includes(body.paymentMethod) && !await permitsClientOnlinePayment(admin, membership.company_id)) {
    return json({ error: "Ta metoda płatności nie jest dostępna dla tej firmy." }, { status: 403 });
  }

  let employee: any = null;

  if (body.employeeId) {
    const { data } = await admin
      .from("company_employees")
      .select("*")
      .eq("id", body.employeeId)
      .eq("company_id", membership.company_id)
      .eq("active", true)
      .single();
    employee = data;
  } else if (body.newEmployee) {
    const n = body.newEmployee;

    if (!n.firstName || !n.lastName) {
      return json(
        { error: "Podaj imię i nazwisko nowego pracownika." },
        { status: 400 }
      );
    }

    if (n.email) {
      const { data } = await admin
        .from("company_employees")
        .select("*")
        .eq("company_id", membership.company_id)
        .eq("email", n.email)
        .limit(1)
        .maybeSingle();
      employee = data;
    }

    if (!employee && n.phone) {
      const { data } = await admin
        .from("company_employees")
        .select("*")
        .eq("company_id", membership.company_id)
        .eq("phone", n.phone)
        .limit(1)
        .maybeSingle();
      employee = data;
    }

    if (!employee) {
      const { data, error } = await admin
        .from("company_employees")
        .insert({
          company_id: membership.company_id,
          first_name: n.firstName,
          last_name: n.lastName,
          phone: n.phone || null,
          email: n.email || null,
          default_address: n.defaultAddress || body.address || null,
          department: n.department || null,
          active: true
        })
        .select("*")
        .single();

      if (error) {
        return json({ error: error.message }, { status: 500 });
      }
      employee = data;
    }
  }

  if (!employee) {
    return json(
      { error: "Nie udało się ustalić pasażera." },
      { status: 400 }
    );
  }

  if (body.paymentMethod === "client_online" && !employee.email?.trim()) {
    return json({ error: "Podaj e-mail pasażera dla płatności online klienta." }, { status: 400 });
  }

  const vehicle = body.vehicleType === "bus" ? "bus" : "car";
  const passengers = Math.max(1, Math.min(8, Number(body.passengers || 1)));

  if (passengers > 3 && vehicle !== "bus") {
    return json(
      { error: "Dla więcej niż 3 pasażerów wybierz bus." },
      { status: 400 }
    );
  }

  let quote;
  try {
    // Cena i kilometry są ZAWSZE liczone ponownie na backendzie.
    // Nie ufamy distanceKm/total przesłanym z przeglądarki.
    quote = await calculateCompanyQuote(admin, {
      companyId: membership.company_id,
      pickupAddress: String(body.address || ""),
      airportKey: String(body.airport || ""),
      vehicleType: vehicle,
      serviceType: String(body.serviceType || "to_airport"),
      routeStops: body.routeStops !== undefined ? body.routeStops : {
        outbound: body.additionalStopAddress && (body.serviceType!=="roundtrip" || body.additionalStopPrimary) ? [body.additionalStopAddress] : [],
        inbound: body.additionalStopAddress && body.serviceType==="roundtrip" && body.additionalStopReturn ? [body.additionalStopAddress] : []
      },
      additionalStopAddress: body.additionalStopAddress ? String(body.additionalStopAddress) : null,
      additionalStopPrimary: Boolean(body.additionalStopPrimary),
      additionalStopReturn: Boolean(body.additionalStopReturn)
    });
  } catch (error) {
    return json(
      {
        error:
          error instanceof Error
            ? error.message
            : "Nie udało się obliczyć wyceny B2B."
      },
      { status: 400 }
    );
  }

  if (body.expectedTotal != null && Math.round(Number(body.expectedTotal)*100)!==Math.round(quote.gross*100)) return json({error:"Cena trasy uległa zmianie. Odśwież wycenę."},{status:409});

  const paymentMethod = body.paymentMethod === "client_online" || body.paymentMethod === "sl_company_online" ? body.paymentMethod :
    body.paymentMethod === "employee_payment"
      ? "employee_payment"
      : body.paymentMethod === "company_transfer"
      ? "company_transfer"
      : quote.defaultPaymentMethod;

  const { data, error } = await admin
    .from("bookings")
    .insert({
      company_id: membership.company_id,
      company_employee_id: employee.id,
      ordered_by_user_id: user.id,
      booking_source: "b2b_portal",
      customer_locale: resolveCustomerLocale(body.locale),
      acquisition_source: "b2b_portal",
      utm_source: "company_portal",
      utm_medium: "owned",
      landing_page: "/firma/nowa-rezerwacja",
      payment_method: paymentMethod,
      service_type: quote.serviceType,
      pickup_address: body.address,
      airport_key: quote.airportKey,
      airport_label: quote.airportLabel,
      travel_date: body.travelDate,
      travel_time: body.travelTime,
      return_date: quote.serviceType === "roundtrip" ? body.returnDate : null,
      return_time: quote.serviceType === "roundtrip" ? body.returnTime : null,
      passengers,
      vehicle_type: quote.vehicleType,
      customer_name: `${employee.first_name} ${employee.last_name}`,
      phone: employee.phone || "",
      email: employee.email || "",
      invoice_required: true,
      flight_number: body.flightNumber || null,
      return_flight_number: body.returnFlightNumber || null,
      status: "pending",
      notes: body.notes || null,
      ...bookingPricingFields(quote)
    })
    .select("*")
    .single();

  if (error || !data) {
    return json(
      { error: error?.message || "Nie udało się zapisać rezerwacji." },
      { status: 500 }
    );
  }

  await admin.from("booking_history").insert({
    booking_id: data.id,
    event:
      `Rezerwacja utworzona przez portal B2B · ` +
      `${quote.net.toFixed(2)} zł netto + VAT ${quote.vatRate.toFixed(0)}% = ${quote.gross.toFixed(2)} zł brutto · ` +
      `${quote.distanceKm.toFixed(1)} km od siedziby, ${quote.billableKm.toFixed(1)} km płatne` +
      (quote.additionalStopAddress
        ? ` · dodatkowy przystanek: ${quote.additionalStopAddress} · ${quote.additionalStopFeeNet.toFixed(2)} zł netto` +
          (quote.additionalStopExtraKm > 0 ? ` + objazd ${quote.additionalStopExtraKm.toFixed(1)} km` : " · bez dopłaty km")
        : ""),
    created_by: user.id
  });

  // Notifications are deliberately deferred until after the HTTP response.
  // A slow mail/push provider must never leave the booking form stuck on “ordering”.
  after(async () => {
    try {
    const { data: companyForMail } = await admin
      .from("companies")
      .select("email")
      .eq("id", membership.company_id)
      .single();
  
    let emailSent = false;
    let adminEmailSent = false;
    let emailWarning: string | null = null;
  
    try {
      const companyAdminEmail = companyForMail?.email || user.email || null;
  
      if (companyAdminEmail) {
        const customerLocale = resolveCustomerLocale(data.customer_locale);
        const primaryMail = localizedReceivedEmail({ ...data, locale: customerLocale });
        const englishMail = customerLocale === "en"
          ? null
          : localizedReceivedEmail({ ...data, locale: "en" });
        const customerMail = {
          subject: primaryMail.subject,
          html: primaryMail.html + (englishMail
            ? `<hr style="border:0;border-top:2px solid #d5ae5d;margin:28px 0"><p style="font-weight:700;color:#a77b2d">ENGLISH VERSION</p>${englishMail.html}`
            : "")
        };
        const customerResult = await sendMattEmail({
          to: companyAdminEmail,
          subject: customerMail.subject,
          html: customerMail.html
        });
        emailSent = customerResult.sent;
  
        if (!customerResult.sent) {
          emailWarning = `Firma: ${customerResult.error || "nie udało się wysłać"}`;
        }
      } else {
        emailWarning = "Firma: brak adresu e-mail odbiorcy.";
      }
  
      const adminMail = adminNewBookingEmail(data, data.email, data.phone);
      const adminResult = await sendMattEmail({
        to: "kontakt@matt-transport.pl",
        subject: `B2B · ${adminMail.subject}`,
        text: adminMail.text
      });
      adminEmailSent = adminResult.sent;
  
      if (!adminResult.sent) {
        emailWarning = [
          emailWarning,
          `MATT: ${adminResult.error || "nie udało się wysłać"}`
        ].filter(Boolean).join(" · ");
      }
    } catch (mailError) {
      emailWarning =
        mailError instanceof Error ? mailError.message : "Nieznany błąd e-mail B2B";
    }
  
    const { error: emailHistoryError } = await admin
      .from("booking_history")
      .insert({
        booking_id: data.id,
        event:
          emailSent && adminEmailSent
            ? "E-mail B2B: firma i MATT otrzymali powiadomienie."
            : `E-mail B2B: firma=${emailSent ? "OK" : "BŁĄD"}, MATT=${adminEmailSent ? "OK" : "BŁĄD"}${emailWarning ? ` · ${emailWarning}` : ""}`,
        created_by: user.id
      });
  
    if (emailHistoryError) {
      console.error("Historia e-mail B2B:", emailHistoryError);
    }
  
    let adminPushResult: any = null;
    try {
      adminPushResult = await sendNewBookingAdminPush(admin, data, "B2B");
    } catch (pushError) {
      console.error("Admin push po nowej rezerwacji B2B:", pushError);
    }
  
    await admin.from("booking_history").insert({
      booking_id: data.id,
      event:
        adminPushResult?.sent > 0
          ? `Push administratora: OK · wysłano=${adminPushResult.sent}`
          : `Push administratora: BŁĄD · wysłano=${Number(adminPushResult?.sent || 0)} · nieudane=${Number(adminPushResult?.failed || 0)}${adminPushResult?.skipped ? " · pominięto" : ""}${adminPushResult?.errors?.[0]?.statusCode ? ` · HTTP ${adminPushResult.errors[0].statusCode}` : ""}`,
      created_by: null
    });
    } catch (notificationError) {
      console.error("Powiadomienia po utworzeniu rezerwacji B2B:", notificationError);
    }
  });

  return json({
    ...data,
    quote
  });
}
