import type {BookingLocale} from "@/lib/bookingLocale";

export function travelCard(route:string,booking:{travel_date:string;travel_time:string;passengers:unknown;service_type:string},locale:BookingLocale){
 const labels={pl:["Data","Wylot","Przylot","Pasażerowie","Godzina"],en:["Date","Departure","Arrival","Passengers","Time"],de:["Datum","Abflug","Ankunft","Fahrgäste","Uhrzeit"],cs:["Datum","Odlet","Přílet","Cestující","Čas"]}[locale];
 const display=(v:unknown)=>String(v??"—").replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;");
 const timeLabel=booking.service_type==="from_airport"?2:booking.service_type?.startsWith("point_to_point")?4:1;
 return '<div style="font:700 19px/1.4 Arial;overflow-wrap:anywhere;margin:6px 0 15px">'+display(route)+'</div>'+
 '<table role="presentation" cellpadding="0" cellspacing="0" width="100%" style="table-layout:fixed;border-radius:12px;background:#f6f3ed;margin-bottom:16px"><tr>'+
 [[labels[0],booking.travel_date],[labels[timeLabel],booking.travel_time],[labels[3],booking.passengers]].map(([label,v])=>
 '<td style="padding:12px 4px;vertical-align:top;text-align:center;overflow-wrap:anywhere"><div style="color:#805925;font:700 11px/18px Arial">'+label+'</div><strong style="font:700 14px/21px Arial">'+display(v)+'</strong></td>').join("")+'</tr></table>';
}
