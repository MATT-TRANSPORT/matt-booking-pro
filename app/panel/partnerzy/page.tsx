import {panelClient} from "@/lib/panel";
import {redirect} from "next/navigation";
import {sendMattEmail} from "@/lib/email";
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

const notices: Record<string,string>={
  approved:"Partner aktywny. Wiadomość przekazana do wysyłki.",
  mail:"Partner aktywny. Ponów wysyłkę danych poniżej.",
  taken:"Ten kod jest zajęty. Wpisz inny kod.",
  duplicate:"Ten e-mail jest już w bazie partnerów.",
  closed:"Zgłoszenie zostało już obsłużone.",
  declined:"Odrzucono zgłoszenie.",
  invalid:"Kod wymaga 6–40 znaków A–Z, cyfr, myślników lub podkreśleń.",
  error:"Nie udało się wykonać operacji. Sprawdź listę i ponów próbę."
};

async function review(form:FormData) {
  "use server";
  const db=await admin();
  const id=String(form.get("id"));
  const action=form.get("decision");
  function finish(state:string):never {
    revalidatePath("/panel/partnerzy");
    redirect("/panel/partnerzy?result="+state);
  }
  if(action==="decline") {
    const {data,error}=await db.from("club_applications").update({state:"declined"})
      .eq("id",id).eq("state","pending").select("id");
    finish(error?"error":data?.length?"declined":"closed");
  }
  if(action==="approve") {
    const code=String(form.get("partnerCode")).trim().toUpperCase();
    if(!/^[A-Z0-9][A-Z0-9_-]{5,39}$/.test(code)) finish("invalid");
    const {data,error}=await db.rpc("club_approve",{p_id:id,p_code:code});
    if(error) finish("error");
    if(data!=="approved") finish(data);
  } else if(action!=="retry") finish("invalid");
  const {data:app}=await db.from("club_applications").select("code,email").eq("id",id)
    .eq("state","approved").is("notified",null).maybeSingle();
  if(!app) finish("closed");
  const {data:p}=await db.from("club_partners").select("code,email,model,access_key")
    .eq("code",app.code).eq("email",app.email).eq("active",true).maybeSingle();
  if(!p) finish("mail");
  const terms=p.model==="discount"?"4% rabatu dla klienta":"4% prowizji netto przez 60 dni, potem 2–5%";
  const result=await sendMattEmail({to:p.email,subject:"Witamy w MATT Partner Club",
    text:["Twoje konto jest aktywne. Wybrany wariant: "+terms+".",
      "Link dla klientów: https://booking.matt-transport.pl/?ref="+p.code,
      "Panel i kod QR: https://booking.matt-transport.pl/partner",
      "Prywatny klucz do panelu (zachowaj dla siebie): "+p.access_key,
      "Zasady: https://matt-transport.pl/partner/"].join("\n\n"),
    idempotencyKey:"club-welcome-"+id});
  if(!result.sent) finish("mail");
  const saved=await db.from("club_applications").update({notified:new Date().toISOString()}).eq("id",id);
  finish(saved.error?"mail":"approved");
}

export default async function Club({searchParams}:{searchParams:Promise<{result?:string}>}) {
  const {s,profile}=await panelClient();
  if (profile.role!=="admin") return <p>Panel dostępny dla administratora.</p>;
  const {data,error}=await s.from("club_partners").select("*").order("name");
  if(error) throw new Error("Nie można pobrać partnerów");
  const totals=await s.from("club_totals").select("*").order("month",{ascending:false});
  if(totals.error) throw new Error("Błąd raportu");
  const queue=await s.from("club_applications").select("id,company,email,phone,model,verified,state,code")
    .in("state",["pending","approved"]).is("notified",null).order("verified");
  const message=(await searchParams).result;
  return <main className="container"><PanelNav/><h1>MATT Partner Club</h1>
    {message && Object.prototype.hasOwnProperty.call(notices,message) && <p role="status">{notices[message]}</p>}
    <section className="card"><h2>Zgłoszenia ze strony ({queue.data?.length??0})</h2>
      {queue.error ? <p>Błąd pobierania zgłoszeń.</p> : !queue.data.length && <p>Brak zgłoszeń do obsłużenia.</p>}
      {queue.data?.map(a=><form action={review} key={a.id} style={{paddingBlock:20,borderTop:"1px solid #9996",overflowWrap:"anywhere"}}>
        <input type="hidden" name="id" value={a.id}/>
        <h3>{a.company}</h3>
        <p>{a.email} · {a.phone||"bez telefonu"} · {a.model==="commission"?"Prowizja":"Rabat dla klienta"} · e-mail potwierdzony {new Date(a.verified).toLocaleDateString("pl-PL")}</p>
        {a.state==="pending" ? <>
          <label>Kod partnera <input name="partnerCode" maxLength={40} defaultValue={"MT-"+a.id.slice(0,8).toUpperCase()}/></label>
          <p>Akceptacja aktywuje konto i wysyła link oraz prywatny klucz na potwierdzony adres.</p>
          <button className="btn" name="decision" value="approve">Zatwierdź i wyślij</button>{" "}
          <button className="btn secondary" name="decision" value="decline">Odrzuć</button>
        </> : <button className="btn" name="decision" value="retry">Ponów wysyłkę · {a.code}</button>}
      </form>)}
    </section>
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