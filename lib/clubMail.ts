import QRCode from "qrcode";
const panel="https://booking.matt-transport.pl/partner";
const rules="https://matt-transport.pl/partner/";
const gold="#e9c57c";
const esc=(v:string)=>v.replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;").replaceAll('"',"&quot;");
const label=(s:string)=>`<div style="font:700 11px/18px Arial;letter-spacing:1.6px;text-transform:uppercase;color:#80602a">${s}</div>`;
const button=(url:string,title:string)=>`<a href="${url}" style="display:inline-block;background:${gold};border-radius:8px;padding:14px 20px;font:bold 15px/20px Arial;color:#151619;text-decoration:none">${title} &nbsp; →</a>`;
export function clubFrame(preview:string,title:string,body:string,photo=false){
return `<div lang="pl" style="background:#f1f0ec;padding:16px 4px;font:15px/23px Arial,sans-serif;color:#22252a">
<div style="display:none;max-height:0;overflow:hidden">${esc(preview)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" align="center" style="max-width:600px;background:white;border-radius:16px;overflow:hidden;table-layout:fixed;margin:auto">
<tr><td bgcolor="#101318" style="padding:25px 24px;color:${gold};border-top:4px solid ${gold}">
<div style="font:italic 900 23px/28px Arial;letter-spacing:-1px">MATT <span style="font:700 11px Arial;letter-spacing:2px">TRANSPORT</span></div>
<div style="margin-top:24px;font:bold 11px Arial;letter-spacing:3px">PARTNER CLUB</div>
<h1 style="font:normal 32px/37px Georgia,serif;color:#fff;margin:7px 0 0">${title}</h1></td></tr>
${photo?'<tr><td><img width="600" src="https://matt-transport.pl/wp-content/uploads/2025/06/transport_terminal.webp" alt="Flota MATT Transport przed terminalem" style="display:block;width:100%;height:174px;object-fit:cover;object-position:center 65%"></td></tr>':""}
<tr><td style="padding:24px;font:15px/23px Arial,sans-serif;color:#25282c;overflow-wrap:anywhere">${body}</td></tr>
<tr><td align="center" bgcolor="#101318" style="padding:23px 10px;color:white;font:14px/24px Arial">
<b>Obsługa partnerów MATT Transport</b><br>
<a style="color:${gold}" href="tel:+48691242691">+48 691 242 691</a> &nbsp; · &nbsp; <a style="color:${gold}" href="https://wa.me/48691242691">WhatsApp</a><br>
<a style="color:white" href="mailto:kontakt@matt-transport.pl">kontakt@matt-transport.pl</a><br>
<a style="color:#ccc" href="${rules}">Zasady programu</a></td></tr></table></div>`;
}
export const levels=["Bronze","Silver","Gold","Diamond"];
export async function invitation(p:{code:string;model:string;access_key:string;started:string}){
 const discount=p.model==="discount",url="https://booking.matt-transport.pl/?ref="+encodeURIComponent(p.code);
 const until=new Date(Date.parse(p.started.slice(0,10))+59*86400000).toLocaleDateString("pl-PL",{timeZone:"UTC"});
 const terms=discount?"4% rabatu dla klientów":"4% prowizji powitalnej";
 const info=discount?"Klient korzysta z rabatu zamiast prowizji dla partnera.":"Stawka obowiązuje przez pierwsze 60 dni od aktywacji, do "+until+" włącznie. Później miesięczna stawka zależy od liczby zakończonych i opłaconych rezerwacji.";
 const qr=await QRCode.toBuffer(url+"&utm_medium=qr",{width:480,margin:4,errorCorrectionLevel:"M"});
 const html=clubFrame("Konto jest aktywne. W środku znajdziesz link do rezerwacji i kod QR.","Witamy w gronie partnerów!",`
 <div style="background:#faf5e9;border:1px solid #e7d4a9;border-radius:12px;padding:18px">
 ${label("Konto aktywne &nbsp; · &nbsp; "+esc(p.code))}
 <div style="font:bold 24px/29px Georgia;color:#151619;margin:8px 0">${terms}</div>${info}</div>
 <h2 style="font:700 21px Arial;margin:24px 0 9px">Jak polecić przejazd?</h2>
 Przekaż klientowi poniższy link lub pokaż kod QR. Klient sam wybierze trasę i termin, a my przypiszemy rezerwację do Twojego konta.
 <div style="text-align:center;padding:14px 0">
 <a href="${url}"><img width="158" height="158" alt="Kod QR do rezerwacji" style="display:block;margin:auto" src="cid:matt-qr"></a>
 ${label("Link dla klientów")}
 <a style="color:#75500d;word-break:break-all" href="${url}">${url}</a></div>
 ${discount?"":`<div style="border-top:1px solid #ddd;padding:18px 0">${label("Po okresie powitalnym")}
 <table role="presentation" width="100%" cellspacing="0" cellpadding="0">${levels.map((name,i)=>`<tr><td style="padding:6px 0"><b>${name}</b></td><td align="center">${["1–5","6–15","16–30","31+"][i]} rez.</td><td align="right"><b>${i+2}%</b></td></tr>`).join("")}</table>
 <div style="margin-top:8px">Przykład dla poziomu Gold przy 20 przejazdach po 300 zł netto<br><b>6 000 zł × 4% = 240 zł prowizji</b></div></div>`}
 <div style="background:#171b20;color:white;padding:20px;border-radius:12px">
 <b style="color:${gold}">Tylko dla Ciebie</b><br>Skopiuj prywatny klucz i wklej go w panelu. Tam pobierzesz kod QR i sprawdzisz rozliczenia.
 <div style="font:15px/22px monospace;word-break:break-all;margin:14px 0;background:#30353c;padding:12px;border-radius:6px">${esc(p.access_key)}</div>
 ${button(panel,"Otwórz panel partnera")}
 <div style="font-size:13px;margin-top:12px">Nie przekazuj tej wiadomości klientom. Udostępniaj tylko link lub kod QR.</div></div>`,true);
 return {subject:"Witamy w MATT Partner Club | "+p.code,html,text:[p.code+" · "+terms,info,"Link dla klientów: "+url,"Panel i pobieranie QR: "+panel,"Prywatny klucz (nie przekazuj dalej): "+p.access_key,rules,"MATT Transport · +48 691 242 691"].join("\n\n"),qr:qr.toString("base64")};
}
export function clubNote(title:string,copy:string,action=true){
 return clubFrame(title,title,esc(copy).replaceAll("\n","<br>")+(action?"<br><br>"+button(panel,"Otwórz panel partnera"):""));
}
