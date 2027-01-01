import {clubNote} from "@/lib/clubMail";
import {createHmac, randomInt, randomUUID} from "node:crypto";
import {createAdminClient} from "@/lib/supabase/admin";
import {sendMattEmail} from "@/lib/email";

const origins = new Set(["https://matt-transport.pl","https://www.matt-transport.pl"]);
function digest(value:string) {
  return createHmac("sha256",process.env.SUPABASE_SERVICE_ROLE_KEY!).update("club:"+value).digest("hex");
}

export async function POST(req: Request) {
  const origin=req.headers.get("origin") || "";
  if (!origins.has(origin)) return new Response(null,{status:403});
  const headers={"Access-Control-Allow-Origin":origin,"Cache-Control":"no-store","Vary":"Origin"};
  const reply=(status:number,message:string,id?:string)=>Response.json({message,id},{headers,status});
  const retry=()=>reply(503,"Zgłoszenie chwilowo niedostępne. Spróbuj ponownie lub napisz do nas.");
  try {
    if (!req.headers.get("content-type")?.startsWith("application/x-www-form-urlencoded") ||
        Number(req.headers.get("content-length"))>5000) return reply(400,"Nieprawidłowy format.");
    const form=new URLSearchParams(await req.text());
    const get=(key:string)=>(form.get(key)||"").trim();
    const db=createAdminClient();
    const id=get("id");
    if (id) {
      const pin=get("pin");
      if(!/^[a-f0-9-]{36}$/.test(id)||!/^\d{6}$/.test(pin)) return reply(400,"Wpisz sześć cyfr.");
      const {data,error}=await db.rpc("club_verify",{p_id:id,p_digest:digest(id+pin)});
      if(error) return retry();
      if(!data) {
        const previous=await db.from("club_applications").select("state").eq("id",id).maybeSingle();
        if(previous.data?.state!=="pending") return reply(400,"Kod błędny lub wygasł. Po pięciu próbach poproś o nowy kod.");
      } else {
        await sendMattEmail({to:"kontakt@matt-transport.pl",subject:"MATT Partner Club | Nowe zgłoszenie",
          text:"Adres e-mail potwierdzony. Sprawdź zgłoszenie w panelu administratora:\nhttps://panel.matt-transport.pl/panel/partnerzy",
          idempotencyKey:"club-review-"+id}).catch(()=>null);
      }
      return reply(200,"Adres potwierdzony. Zgłoszenie czeka na decyzję MATT Transport. Po akceptacji otrzymasz e-mail z linkiem.");
    }
    const company=get("company"), email=get("email").toLowerCase(), phone=get("phone"), model=get("model");
    if(company.length<2||company.length>100||/[\x00-\x1f]/.test(company)||get("website")||
      email.length>254||!/^[^\s@,;<>]+@[^\s@,;<>]+\.[a-z]{2,}$/.test(email)||
      (phone && (!/^\+?[0-9 ()-]{7,24}$/.test(phone)||phone.replace(/\D/g,"").length<7))||
      !["commission","discount"].includes(model)||get("privacy")!=="yes")
      return reply(400,"Sprawdź dane firmy, telefon, adres e-mail i wybrany wariant.");
    const ref=randomUUID();
    const pin=String(randomInt(100000,1000000));
    const ip=req.headers.get("x-vercel-forwarded-for")||req.headers.get("x-real-ip")||"unknown";
    const {data,error}=await db.rpc("club_apply",{p_id:ref,p_company:company,p_email:email,p_phone:phone,
      p_model:model,p_digest:digest(ref+pin),p_source:digest(ip)});
    if(error) return retry();
    if(!data) return reply(429,"Sprawdź poprzednią wiadomość. Jeśli zgłoszenie już istnieje, skontaktuj się z nami. Kolejna próba po 90 sekundach.");
    const sent=await sendMattEmail({to:email,subject:"Kod potwierdzający zgłoszenie do MATT Partner Club",
      html:clubNote("Potwierdź zgłoszenie","Twój kod weryfikacyjny: "+pin+"\n\nWpisz go w formularzu w ciągu 15 minut. Jeśli nie zgłaszasz firmy, pomiń tę wiadomość.",false),
      text:"Twój kod: "+pin+"\nWpisz go w formularzu w ciągu 15 minut. Jeśli nie zgłaszasz firmy, pomiń tę wiadomość.",
      idempotencyKey:"club-pin-"+ref});
    if(!sent.sent) {
      await db.from("club_applications").delete().eq("id",ref).eq("state","verify");
      return retry();
    }
    return reply(200,"Sprawdź skrzynkę i wpisz kod z wiadomości. Kod jest ważny przez 15 minut.",ref);
  } catch { return retry(); }
}