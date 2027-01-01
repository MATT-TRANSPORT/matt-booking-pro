import QRCode from "qrcode";
import {cookies} from "next/headers";
import {redirect} from "next/navigation";
import {createAdminClient} from "@/lib/supabase/admin";
export const metadata={robots:{index:false,follow:false}};

async function login(form:FormData) {
  "use server";
  const key=String(form.get("key")??"").trim();
  const jar=await cookies();
  if (/^[0-9a-f-]{36}$/i.test(key)) {
    jar.set("club_session",key,{httpOnly:true,secure:true,sameSite:"strict",path:"/partner",maxAge:3600});
  } else jar.delete({name:"club_session",path:"/partner"});
  redirect("/partner");
}

export default async function Portal() {
  const key=(await cookies()).get("club_session")?.value;
  const db=createAdminClient();
  const partner=key ? (await db.from("club_partners").select("name,code,model,started")
    .eq("access_key",key).eq("active",true).maybeSingle()).data : null;
  if (!partner) return <main className="container"><form action={login} className="card">
    <h1>MATT Partner Club</h1>
    <label>Prywatny klucz od MATT Transport <input name="key" type="password" required/></label>
    <button className="btn">Zobacz rozliczenia</button>
    {key && <p>Sprawdź klucz lub skontaktuj się z MATT Transport.</p>}
  </form></main>;
  const qr=await QRCode.toDataURL("https://booking.matt-transport.pl/?ref="+partner.code+"&utm_medium=qr",{width:640});
  const {data,error}=await db.from("club_totals").select("*").eq("code",partner.code).order("month",{ascending:false});
  if(error) throw new Error("Błąd raportu");
  return <main className="container"><h1>{partner.name}</h1>
    <section className="card"><h2>Twój link do przekazania klientom</h2>
      <p>https://booking.matt-transport.pl/?ref={partner.code}</p>
      <a href={qr} download={partner.code+".png"}>Pobierz kod QR dla klientów</a>
      <p>Od {partner.started} · {partner.model==="commission"?"4% przez 60 dni, potem 2–5% netto według liczby rezerwacji":"4% rabatu dla klienta"}</p>
    </section>
    <h2>Opłacone i zakończone rezerwacje</h2>
    {!data.length && <p>Brak rozliczonych przejazdów.</p>}
    {data.map(row=><section className="card" key={row.month}>
      <h3>{row.month.slice(0,7)}</h3><p>Rezerwacje: {row.rides} · Wartość netto: {row.net} zł · Prowizja: {row.commission} zł</p>
      <a href={"/partner/raport?month="+row.month+"&format=pdf"}>Pobierz PDF</a> · <a href={"/partner/raport?month="+row.month+"&format=xlsx"}>Pobierz Excel</a>
    </section>)}
    <form action={login}><button>Wyloguj</button></form>
  </main>;
}