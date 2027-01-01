export type Activity={code:string;visits:number;qr:number;quotes:number;lost:number;converted:number;last_seen:string|null;daily:number[];rides:number;amount:number;paid:number};
export function conversion(r:Activity){return r.visits?(100*r.converted/r.visits).toFixed(1).replace(".",",")+"%":"—"}
