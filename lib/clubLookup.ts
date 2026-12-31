import {createAdminClient} from "@/lib/supabase/admin";

export async function activeClub(code:unknown) {
  if (typeof code !== "string" || !/^[A-Z0-9][A-Z0-9_-]{5,39}$/.test(code)) return null;
  const today = new Intl.DateTimeFormat("sv-SE",{timeZone:"Europe/Warsaw"}).format(new Date());
  const {data,error} = await createAdminClient().from("club_partners").select("model")
    .eq("code",code).eq("active",true).lte("started",today).maybeSingle();
  if (error) throw new Error("Partner lookup unavailable");
  return data?.model ?? null;
}