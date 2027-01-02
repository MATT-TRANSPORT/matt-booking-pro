import {bookingLegs} from "@/lib/dispatcherOps";
import {bookingDateTime} from "@/lib/bookingDateTime";

function simplify(value:unknown){
 return String(value??"").toLowerCase().replaceAll("ł","l").normalize("NFD").replace(/[\u0300-\u036f]/g,"").replace(/[^a-z0-9]+/g," ").trim();
}
function point(value:unknown){
 const address=simplify(value);
 const city=address.match(/\b(rybnik|zory|gliwice|raciborz|radlin|pszow|knurow|katowice|wodzislaw slaski|jastrzebie zdroj|ruda slaska|zabrze|tychy|mikolow|ostrava|ostrawa)\b/)?.[1];
 return {address,area:city||address};
}
export function urgent(b:any){
 const when=bookingDateTime(b.travel_date,b.travel_time)?.getTime();
 const lead=(when??NaN)-Date.parse(b.created_at);
 return b.status==="pending" && lead>=0 && lead<86400000;
}

export function connections(bookings:any[],vehicles:any[],now=Date.now()){
 const fleet=new Map(vehicles.map(v=>[v.id,Math.max(0,Number(v.seats)-1)]));
 const legs=bookings.flatMap(b=>{
   if(!["pending","confirmed","assigned"].includes(b.status)||b.quote_required&&b.quote_status!=="accepted")return [];
   const start=point(b.pickup_address);
   const end=b.destination_address?point(b.destination_address):point(b.airport_label||b.airport_key);
   if(!start.address||!end.address||!(Number(b.passengers)>0))return [];
   return bookingLegs(b).flatMap(leg=>{
     const time=bookingDateTime(leg.date,leg.time)?.getTime();
     if(!time||time<now)return [];
     const reverse=leg.kind==="return"||b.service_type==="from_airport";
     const alert=leg.kind==="return"?b.returnFlightAlert:b.flightAlert;
     if(alert?.alert_type==="cancelled"||alert?.alert_type==="diverted")return [];
     return [{b,leg,time,from:reverse?end:start,to:reverse?start:end,
       route:reverse?[b.destination_address||b.airport_label||b.airport_key,b.pickup_address]:[b.pickup_address,b.destination_address||b.airport_label||b.airport_key],
       alert:Boolean(alert),count:Number(b.passengers)}];
   });
 }).sort((a,b)=>a.time-b.time);
 const pairs=[];
 for(let i=0;i<legs.length;i++){
   const a=legs[i];
   for(let j=i+1;j<legs.length;j++){
     const b=legs[j], gap=(b.time-a.time)/60000;
     if(gap>300)break;
     if(a.b.id===b.b.id)continue;
     const local=a.from.area===a.to.area||b.from.area===b.to.area;
     const same=gap<=30&&a.from.area===b.from.area&&a.to.area===b.to.area&&(!local||(a.from.address===b.from.address&&a.to.address===b.to.address));
     const back=!same&&gap>=15&&a.to.area===b.from.area&&a.from.area===b.to.area&&(!local||(a.from.address===b.to.address&&a.to.address===b.from.address));
     if(!same&&!back)continue;
     const seats=same?a.count+b.count:Math.max(a.count,b.count);
     const assigned=[a.leg.vehicleId,b.leg.vehicleId].filter(Boolean);
     const available=assigned.length?assigned.map(id=>fleet.get(id!)).filter((n):n is number=>!!n):Array.from(fleet.values());
     const capacity=Math.max(0,...available);
     const km=Number(a.b.distance_km);
     const estimate=back&&km>0?Math.ceil(km/65*60)+15:0;
     const issues:string[]=[];
     if(!capacity)issues.push("Sprawdź pojemność auta");
     else if(seats>capacity)issues.push("Za mało miejsc w aucie");
     if(estimate&&gap<estimate)issues.push("Może zabraknąć czasu");
     if(back&&!estimate)issues.push("Brak długości trasy");
     if(a.alert||b.alert)issues.push("Sprawdź zmianę lotu");
     if(a.leg.driverId&&b.leg.driverId&&a.leg.driverId!==b.leg.driverId)issues.push("Różni kierowcy");
     if(new Set(assigned).size>1)issues.push("Różne auta");
     const exact=same?a.from.address===b.from.address&&a.to.address===b.to.address:a.from.address===b.to.address&&a.to.address===b.from.address;
     pairs.push({a,b,same,gap,seats,capacity,estimate,issues,exact});
   }
 }
 return pairs.sort((x,y)=>Number(!!x.issues.length)-Number(!!y.issues.length)||x.a.time-y.a.time||Number(y.exact)-Number(x.exact)||x.gap-y.gap);
}
