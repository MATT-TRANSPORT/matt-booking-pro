import {cookies} from "next/headers";
import {createAdminClient} from "@/lib/supabase/admin";
import {makeExcel,makePdf} from "@/lib/clubReports";

export async function GET(req:Request) {
  const key=(await cookies()).get("club_session")?.value;
  const params=new URL(req.url).searchParams;
  const db=createAdminClient();
  const partner=key && (await db.from("club_partners").select("code").eq("active",true).eq("access_key",key).maybeSingle()).data;
  if (!partner) return new Response(null,{status:403});
  const {data}=await db.from("club_totals").select("*").eq("code",partner.code).eq("month",params.get("month")).maybeSingle();
  if(!data) return new Response(null,{status:404});
  const pdf=params.get("format")==="pdf";
  return new Response(new Uint8Array(pdf?await makePdf(data):makeExcel(data)),{headers:{
    "Cache-Control":"private, no-store",
    "Content-Type":pdf?"application/pdf":"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "Content-Disposition":'attachment; filename="MATT-'+data.month+'.'+(pdf?"pdf":"xlsx")+'"'
  }});
}