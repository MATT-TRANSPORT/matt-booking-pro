import {connections,urgent} from "@/lib/rideConnections";
import {useMemo,useState} from "react";

export function UrgentBadge({booking}:{booking:any}){
 return urgent(booking)?<strong style={{display:"block",color:"#ffaaaa",background:"#531a20",padding:"4px 8px",borderRadius:6,fontSize:12}}>PILNA REZERWACJA · poniżej 24 h</strong>:null;
}
export function RideSuggestions({rows,vehicles,minute}:{rows:any[];vehicles:any[];minute:string}){
 const pairs=useMemo(()=>connections(rows,vehicles),[rows,vehicles,minute]);
 const [limit,show]=useState(6);
 if(!pairs.length)return null;
 return <details className="card" style={{marginBlock:14,overflowWrap:"anywhere"}}>
 <summary style={{cursor:"pointer",fontWeight:700}}>Możliwe połączenia kursów ({pairs.length})</summary>
 <p>W bieżącym widoku porównujemy kierunki i godziny. Przed wspólnym przejazdem potwierdź zgodę pasażerów, przystanki i bagaż. Godziny lotów mogą różnić się od godzin odbioru.</p>
 {pairs.slice(0,limit).map(({a,b,same,gap,seats,capacity,estimate,issues,exact})=>
 <div key={[a.b.id,a.leg.kind,b.b.id,b.leg.kind].join(":")} style={{borderTop:"1px solid #8886",paddingBlock:14}}>
 <b>{same?"Wspólny przejazd":"Kurs powrotny"} · {gap} min różnicy · {exact?"zgodne adresy":"podobny kierunek"}</b>
 {[a,b].map(({b:ride,leg,route,count})=><p key={ride.id} style={{margin:"6px 0"}}>
 <a href={"/panel/rezerwacje/"+ride.id}><strong>{ride.booking_number}</strong></a> · {leg.label} · {leg.date} {leg.time} · {count} os.<br/>{route.join(" → ")}</p>)}
 <div>{same?"Łącznie":"Potrzeba"} {seats} miejsc{capacity?" · "+(a.leg.vehicleId||b.leg.vehicleId?"największe przypisane auto":"największe auto we flocie")+": "+capacity:""}</div>
 {!!estimate&&<small>Orientacyjnie {estimate} min na pierwszy kurs (65 km/h + 15 min). Bez danych o korkach.</small>}
 {!!issues.length&&<div role="note" style={{marginTop:5,color:"#ffcc84",background:"#422a15",padding:8}}>⚠ {issues.join(" · ")}</div>}
 </div>)}
 {pairs.length>limit&&<button type="button" className="btn secondary" onClick={()=>show(n=>n+10)}>Pokaż więcej</button>}
 </details>;
}
