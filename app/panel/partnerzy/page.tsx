import {panelClient} from "@/lib/panel";
import {redirect} from "next/navigation";
import {invitation} from "@/lib/clubMail";
import {prepareMattEmail,sendPreparedMattEmail} from "@/lib/email";
import PanelNav from "@/components/PanelNav";
import {revalidatePath} from "next/cache";
import {conversion,type Activity} from "@/lib/clubActivity";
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
  if (action==="add" || action==="invite") {
    const name=String(form.get("name")).trim();
    const email=String(form.get("email")).trim();
    const model=String(form.get("model"));
    if (!/^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/.test(email)) throw new Error("Sprawdź adres");
    const {data:partner,error}=await db.from("club_partners").insert({code,name,email,model}).select("code,email,model,access_key,started").single();
    if (error) throw new Error("Sprawdź dane i unikalność kodu");
    const status=action==="invite"
      ? (await welcome(db,partner,"club-manual-"+code+"-first")).sent?"approved":"mail"
      : "created";
    revalidatePath("/panel/partnerzy");
    redirect("/panel/partnerzy?result="+status);
  } else {
    if(action!=="pause" && action!=="resume" && action!=="reset") throw new Error("Nieznana operacja");
    const change=action==="reset" ? {access_key:crypto.randomUUID()} : {active:action==="resume"};
    const {error}=await db.from("club_partners").update(change).eq("code",code);
    if (error) throw new Error("Nie zapisano zmian");
  }
  revalidatePath("/panel/partnerzy");
}

const notices: Record<string,string>={
  unsaved:"Resend przyjął wiadomość, ale nie zapisano statusu. Przed ponowieniem sprawdź Resend.",
  status:"Zaktualizowano status wiadomości.",
  lookup:"Brak odczytu statusu. Sprawdź wiadomość w Resend i uprawnienia klucza API.",
  created:"Partner aktywny. Kod QR jest gotowy. Zaproszenie nie zostało wysłane.",
  approved:"Partner aktywny. Wiadomość przekazana do wysyłki.",
  mail:"Partner aktywny. Ponów wysyłkę danych poniżej.",
  taken:"Ten kod jest zajęty. Wpisz inny kod.",
  duplicate:"Ten e-mail jest już w bazie partnerów.",
  closed:"Zgłoszenie zostało już obsłużone.",
  declined:"Odrzucono zgłoszenie.",
  invalid:"Kod wymaga 6–40 znaków A–Z, cyfr, myślników lub podkreśleń.",
  error:"Nie udało się wykonać operacji. Sprawdź listę i ponów próbę."
};

type DB=Awaited<ReturnType<typeof admin>>;
async function welcome(db:DB,p:{code:string,email:string,model:string,access_key:string,started:string},key:string){
  const {qr,...body}=await invitation(p);
  const mail=prepareMattEmail({...body,to:p.email});
  mail.attachments=[{filename:p.code+".png",content:qr,content_id:"matt-qr",content_type:"image/png"}];
  const result=await sendPreparedMattEmail(mail,key);

  const saved=await db.from("club_partners").update({welcome_id:result.id??null,welcome_at:new Date().toISOString(),welcome_status:result.sent?"accepted":"error"}).eq("code",p.code);
  if(saved.error && result.sent) redirect("/panel/partnerzy?result=unsaved");
  return result;
}
const states:Record<string,string>={accepted:"Przyjęte przez Resend",sent:"Wysłane",delivered:"Przyjęte przez serwer odbiorcy",opened:"Odnotowano otwarcie",clicked:"Odnotowano kliknięcie",bounced:"Odbite",delivery_delayed:"Opóźnione",complained:"Zgłoszone jako spam",failed:"Błąd wysyłki",error:"Błąd wysyłki",suppressed:"Wstrzymane przez Resend"};
async function mailAction(form:FormData){
  "use server";
  const db=await admin();
  const code=String(form.get("code"));
  const {data:p}=await db.from("club_partners").select("*").eq("code",code).single();
  if(!p) redirect("/panel/partnerzy?result=error");
  let notice="status";
  if(form.get("op")==="check" && p.welcome_id){
    const status=await fetch("https://api.resend.com/emails/"+encodeURIComponent(p.welcome_id),{headers:{Authorization:"Bearer "+process.env.RESEND_API_KEY},cache:"no-store",signal:AbortSignal.timeout(8000)})
      .then(async r=>r.ok?(await r.json()).last_event:null).catch(()=>null);
    if(!status) notice="lookup";
    else {
      const updated=await db.from("club_partners").update({welcome_status:status}).eq("code",code).eq("welcome_id",p.welcome_id);
      if(updated.error) notice="error";
    }
  } else if(form.get("op")==="send" && p.active && String(form.get("version"))===(p.welcome_at??"")){
    const r=await welcome(db,p,"club-manual-"+code+"-"+(p.welcome_at??"first"));
    notice=r.sent?"approved":"mail";
    if(r.sent) await db.from("club_applications").update({notified:new Date().toISOString()}).eq("code",code).eq("state","approved").is("notified",null);
  } else notice="closed";
  revalidatePath("/panel/partnerzy");
  redirect("/panel/partnerzy?result="+notice);
}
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
  const {data:p}=await db.from("club_partners").select("code,email,model,access_key,started")
    .eq("code",app.code).eq("email",app.email).eq("active",true).maybeSingle();
  if(!p) finish("mail");
  const result=await welcome(db,p,"club-welcome-"+id);
  if(!result.sent) finish("mail");
  const saved=await db.from("club_applications").update({notified:new Date().toISOString()}).eq("id",id);
  finish(saved.error?"mail":"approved");
}

export default async function Club({searchParams}:{searchParams:Promise<{result?:string,days?:string}>}) {
  const {s,profile}=await panelClient();
  if (profile.role!=="admin") return <p>Panel dostępny dla administratora.</p>;
  const {data,error}=await s.from("club_partners").select("*").order("name");
  if(error) throw new Error("Nie można pobrać partnerów");
  const totals=await s.from("club_totals").select("*").order("month",{ascending:false});
  if(totals.error) throw new Error("Błąd raportu");
  const queue=await s.from("club_applications").select("id,company,email,phone,model,verified,state,code")
    .in("state",["pending","approved"]).is("notified",null).order("verified");
  const period=Number((await searchParams).days);
  const days=[7,30,90,365].includes(period)?period:30;
  const today=new Intl.DateTimeFormat("sv-SE",{timeZone:"Europe/Warsaw"}).format(new Date());
  const date=(i:number)=>new Date(Date.parse(today)+86400000*i).toISOString().slice(0,10);
  const stamp=(v:string)=>new Date(v).toLocaleString("pl-PL",{timeZone:"Europe/Warsaw"});
  const activity=await s.rpc("club_activity",{d1:date(1-days),d2:date(1)});
  const message=(await searchParams).result;
  return <main className="container"><PanelNav/><h1>MATT Partner Club</h1>
    {message && Object.prototype.hasOwnProperty.call(notices,message) && <p role="status">{notices[message]}</p>}
    <section className="card"><h2>Ranking partnerów</h2>
      <nav>{[7,30,90,365].map(n=><a key={n} style={{marginRight:16,fontWeight:n===days?900:400}} href={"?days="+n}>{n} dni</a>)}</nav>
      <p>{date(1-days)} – {today} · według wartości rezerwacji bez anulowanych</p>
      {activity.error ? <p>Nie udało się pobrać ruchu.</p> : activity.data?.map((r:Activity,i:number)=>
        <article key={r.code} style={{borderTop:"1px solid #9996",paddingBlock:14}}>
          <strong>{i+1}. {data.find(p=>p.code===r.code)?.name} · {r.code}</strong>
          <p>{r.visits} wizyt · QR {r.qr} · link i pozostałe {r.visits-r.qr} · ostatnia wizyta {r.last_seen?stamp(r.last_seen):"—"}</p>
          <div style={{display:"flex",alignItems:"end",height:48,gap:1}} aria-label="Wizyty dziennie">{r.daily.map((v,j)=><span key={j} title={date(1-days+j)+" · "+v} style={{flex:1,background:v?"#c99b45":"#9995",height:v?Math.max(3,48*v/Math.max(...r.daily)):1}}/>)}</div>
          <p>Wyceny {r.quotes} · bez rezerwacji {r.lost} · konwersja {conversion(r)}</p>
          <b>{r.rides} rez. · {r.amount} zł</b> · zakończone i opłacone {r.paid} zł
        </article>)}
      <small>Wizyty i wyceny liczymy raz na sesję. Konwersja to udział sesji z wizytą i rezerwacją w okresie, także później anulowaną. Starsze QR i powroty mogą znaleźć się w ruchu bez oznaczenia QR.</small>
    </section>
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
      <small>Sprawdź adres e-mail. Zaproszenie zawiera prywatny klucz do panelu partnera.</small>
      <button className="btn" type="submit" name="action" value="invite">Aktywuj i wyślij zaproszenie</button>
      <button type="submit" name="action" value="add">Aktywuj bez wysyłki</button>
    </form></section>
    {await Promise.all(data.map(async p=>{
      const url="https://booking.matt-transport.pl/?ref="+p.code;
      const qr=await QRCode.toDataURL(url+"&utm_medium=qr",{width:320});
      return <details key={p.code} className="card">
        <summary>{p.name} · {p.code} · {p.active?"aktywny":"wstrzymany"}</summary>
        <p>{p.email} · od {p.started} · {p.model==="discount"?"rabat":"prowizja"}</p>
        <form action={mailAction}>
          <input type="hidden" name="code" value={p.code}/><input type="hidden" name="version" value={p.welcome_at??""}/>
          <p>Zaproszenie · {states[p.welcome_status]??p.welcome_status??"Brak zapisanej wysyłki"} {p.welcome_at && stamp(p.welcome_at)}</p>
          {p.welcome_id && <button name="op" value="check">Sprawdź status w Resend</button>}
          {p.active && <details><summary>{p.welcome_at?"Wyślij ponownie":"Wyślij zaproszenie"}</summary>
          <p>Wiadomość zawiera prywatny klucz. Sprawdź adres odbiorcy.</p>
          <button name="op" value="send">Wyślij dane dostępu na {p.email}</button></details>}
        </form>
        <a href={url}>{url}</a><p><a download={p.code+".png"} href={qr}>Pobierz QR</a></p>
        <details><summary>Dostęp do /partner</summary><code>{p.access_key}</code></details>
        {totals.data.filter(r=>r.code===p.code).map(r=><p key={r.month}>{r.month.slice(0,7)} · {r.rides} rez. · {r.net} zł netto · {p.model==="commission" ? "Próg "+r.tier+"%, powitalne 4% od "+r.welcome+" zł" : "Rabat 4%"} · {r.commission} zł prowizji</p>)}
        <form action={save}><input name="code" type="hidden" value={p.code}/>
          <button name="action" value={p.active?"pause":"resume"}>{p.active?"Wstrzymaj":"Wznów"}</button>
          <button name="action" value="reset">Zmień klucz dostępu</button>
        </form></details>
    }))}</main>;
}