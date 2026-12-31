import {panelClient} from "@/lib/panel";
import PanelNav from "@/components/PanelNav";
import {revalidatePath} from "next/cache";
import QRCode from "qrcode";

async function admin() {
  const {s,profile}=await panelClient();
  if (profile.role!=="admin") throw new Error("Tylko administrator");
  return s;
}

async function save(form:FormData) {
  "use server";
  const db=await admin();
  const code=String(form.get("code")).trim().toUpperCase();
  const action=form.get("action");
  if (action==="add") {
    const name=String(form.get("name")).trim();
    const email=String(form.get("email")).trim();
    const model=String(form.get("model"));
    if (!/^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/.test(email)) throw new Error("Sprawdź adres");
    const {error}=await db.from("club_partners").insert({code,name,email,model});
    if (error) throw new Error("Sprawdź dane i unikalność kodu");
  } else {
    const change=action==="reset" ? {access_key:crypto.randomUUID()} : {active:action==="resume"};
    const {error}=await db.from("club_partners").update(change).eq("code",code);
    if (error) throw new Error("Nie zapisano zmian");
  }
  revalidatePath("/panel/partnerzy");
}

export default async function Club() {
  const {s,profile}=await panelClient();
  if (profile.role!=="admin") return <p>Panel dostępny dla administratora.</p>;
  const {data,error}=await s.from("club_partners").select("*").order("name");
  if(error) throw new Error("Nie można pobrać partnerów");
  const totals=await s.from("club_totals").select("*").order("month",{ascending:false});
  if(totals.error) throw new Error("Błąd raportu");
  return <main className="container"><PanelNav/><h1>MATT Partner Club</h1>
    <section className="card"><h2>Aktywuj partnera</h2>
    <p>Od dziś biegnie 60 dni. Wpisz uzgodniony model oraz zweryfikowany adres do raportów. Prywatny klucz przekaż wyłącznie partnerowi.</p>
    <form action={save} style={{display:"grid",gap:12}}>
      <label>Nazwa <input name="name" required maxLength={100}/></label>
      <label>Kod z bazy <input name="code" required pattern="[A-Z0-9][A-Z0-9_\-]{5,39}" placeholder="MT27-001"/></label>
      <label>E-mail <input type="email" name="email" required/></label>
      <label>Model <select name="model"><option value="commission">Prowizja 2–5%, na start 4%</option><option value="discount">Rabat dla klienta 4%</option></select></label>
      <button className="btn" name="action" value="add">Aktywuj i utwórz kod QR</button>
    </form></section>
    {await Promise.all(data.map(async p=>{
      const url="https://booking.matt-transport.pl/?ref="+p.code;
      const qr=await QRCode.toDataURL(url,{width:320});
      return <details key={p.code} className="card">
        <summary>{p.name} · {p.code} · {p.active?"aktywny":"wstrzymany"}</summary>
        <p>{p.email} · od {p.started} · {p.model==="discount"?"rabat":"prowizja"}</p>
        <a href={url}>{url}</a><p><a download={p.code+".png"} href={qr}>Pobierz QR</a></p>
        <details><summary>Dostęp do /partner</summary><code>{p.access_key}</code></details>
        {totals.data.filter(r=>r.code===p.code).map(r=><p key={r.month}>{r.month.slice(0,7)} · {r.rides} rez. · {r.net} zł netto · {p.model==="commission" ? "Próg "+r.tier+"%, powitalne 4% od "+r.welcome+" zł" : "Rabat 4%"} · {r.commission} zł prowizji</p>)}
        <form action={save}><input name="code" type="hidden" value={p.code}/>
          <button name="action" value={p.active?"pause":"resume"}>{p.active?"Wstrzymaj":"Wznów"}</button>
          <button name="action" value="reset">Zmień klucz dostępu</button>
        </form></details>
    }))}</main>;
}