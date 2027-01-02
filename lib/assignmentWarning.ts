import {createHash} from "node:crypto";
import {bookingLegs,findResourceConflicts} from "@/lib/dispatcherOps";
import {shiftLocalDateTime} from "@/lib/bookingOperationalWindow";

export function nearbyDates(dates:string[]){
 return Array.from(new Set(dates.flatMap(d=>[-1440,0,1440].map(offset=>shiftLocalDateTime(d,"12:00",offset).date))));
}

export function assignmentWarning(candidate:any,others:any[]){
 const rows=[candidate,...others];
 const conflicts=findResourceConflicts(rows).filter(x=>x.bookingId===candidate.id||x.otherBookingId===candidate.id);
 if(!conflicts.length)return null;
 const lines=conflicts.map(c=>{
   const other=rows.find(b=>b.id===c.otherBookingId);
   const leg=bookingLegs(other).find(l=>l.kind===c.otherLeg);
   const route=[other?.pickup_address,other?.destination_address||other?.airport_label].filter(Boolean);
   if(c.otherLeg==="return"||other?.service_type==="from_airport")route.reverse();
   return (c.resource==="driver"?"Kierowca":"Pojazd")+" · "+(c.leg==="return"?"powrót":"wyjazd")+" ↔ "+c.otherBookingNumber+" · "+leg?.label+" "+leg?.date+" "+leg?.time+" · "+c.overlapMinutes+" min · "+route.join(" → ");
 });
 const fingerprint=JSON.stringify([candidate.id,bookingLegs(candidate),candidate.updated_at,conflicts.map((c,i)=>JSON.stringify([c,lines[i]])).sort()]);
 return {conflicts,conflictKey:createHash("sha256").update(fingerprint).digest("hex"),error:"Możliwy konflikt obsady. Nakładające się okna czasowe:\n"+lines.join("\n")};
}
