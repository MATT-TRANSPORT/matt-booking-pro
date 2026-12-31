import {activeClub} from "@/lib/clubLookup";
export async function GET(request:Request) {
  const model = await activeClub(new URL(request.url).searchParams.get("ref"));
  return Response.json({discount:model==="discount"},{headers:{"Cache-Control":"no-store"}});
}