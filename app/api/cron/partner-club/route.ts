import {createAdminClient} from "@/lib/supabase/admin";
import {conversion,type Activity} from "@/lib/clubActivity";
import {closedMonth,makeExcel,makePdf} from "@/lib/clubReports";
import {prepareMattEmail,sendPreparedMattEmail} from "@/lib/email";

export const maxDuration=60;
export async function GET(req:Request) {
  if(!process.env.CRON_SECRET || req.headers.get("authorization")!=="Bearer "+process.env.CRON_SECRET)
    return new Response(null,{status:401});
  const db=createAdminClient();
  const month=closedMonth();
  const {data,error}=await db.from("club_totals").select("*").eq("month",month);
  if(error) throw new Error("Błąd raportu");
  let sent=0, failed=0;
  for(const row of data) {
    if(sent+failed>=20) break;
    const {code}=row;
    const {data:partner,error:lookup}=await db.from("club_partners").select("email").eq("code",code).eq("active",true).maybeSingle();
    if(lookup) throw new Error("Błąd partnera");
    if(!partner) continue;
    const now=new Date().toISOString();
    const claim=await db.from("club_reports").insert({code,month,claim_at:now});
    if(claim.error) {
      if(claim.error.code!=="23505") throw new Error("Błąd zapisu raportu");
      const retry=await db.from("club_reports").update({claim_at:now}).eq("code",code).eq("month",month)
        .is("sent_at",null).lt("claim_at",new Date(Date.now()-3600000).toISOString()).select("code");
      if(retry.error) throw new Error("Błąd ponowienia");
      if(!retry.data.length) continue;
    }
    const mail=prepareMattEmail({to:partner.email,subject:"MATT Partner Club | "+month.slice(0,7),
      text:"Dzień dobry,\n\nW załącznikach przesyłamy raport za "+month.slice(0,7)+
        ". Liczba zakończonych i opłaconych rezerwacji: "+row.rides+". Prowizja: "+row.commission+" zł.\n\nMATT TRANSPORT"});
    mail.attachments=[
      {filename:"MATT.pdf",content:Buffer.from(await makePdf(row)).toString("base64")},
      {filename:"MATT.xlsx",content:Buffer.from(makeExcel(row)).toString("base64")}
    ];
    const result=await sendPreparedMattEmail(mail,"club-"+code+"-"+month);
    if(!result.sent){failed++; continue;}
    const saved=await db.from("club_reports").update({sent_at:now}).eq("code",code).eq("month",month);
    if(saved.error) throw new Error("Błąd potwierdzenia wysyłki");
    sent++;
    await new Promise(resolve=>setTimeout(resolve,550));
  }
  if(month>="2027-01-01" && !(await ownerReport(db,month))) failed++;
  return Response.json({sent,failed},{status:failed?503:200});
}
async function ownerReport(db:ReturnType<typeof createAdminClient>,month:string){
  const now=new Date().toISOString();
  const reports=()=>db.from("club_owner_reports");
  const claim=await reports().insert({month,claim_at:now});
  if(claim.error){
    if(claim.error.code!=="23505") return false;
    const retry=await reports().update({claim_at:now}).eq("month",month).is("sent_at",null)
      .lt("claim_at",new Date(Date.now()-3600000).toISOString()).select("month");
    if(retry.error) return false;
    if(!retry.data.length) return true;
  }
  const end=new Date(month);
  end.setUTCMonth(end.getUTCMonth()+1);
  const rows=await db.rpc("club_activity",{d1:month,d2:end.toISOString().slice(0,10)});
  if(rows.error) return false;
  const lines=rows.data.map((r:Activity)=>r.code+" · wizyty "+r.visits+" (QR "+r.qr+", pozostałe "+(r.visits-r.qr)+") · wyceny "+r.quotes+" (bez rezerwacji "+r.lost+") · konwersja "+conversion(r)+" · rezerwacje bez anulowanych "+r.rides+" / "+r.amount+" zł · zakończone i opłacone "+r.paid+" zł");
  const result=await sendPreparedMattEmail(prepareMattEmail({to:"kontakt@matt-transport.pl",subject:"MATT | Ranking partnerów "+month.slice(0,7),
    text:["Ranking według wartości rezerwacji · "+month.slice(0,7),...lines,"https://panel.matt-transport.pl/panel/partnerzy"].join("\n\n")}),"club-owner-"+month);
  if(!result.sent) return false;
  return !(await reports().update({sent_at:now}).eq("month",month)).error;
}
