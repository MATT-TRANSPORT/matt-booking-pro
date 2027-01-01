import QRCode from "qrcode";
import {bookingOrigin} from "@/lib/bookingOrigin";

const escape=(s:string)=>s.replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;").replaceAll('"',"&quot;");
const palette:Record<string,string>={};
for(const [target,group] of Object.entries({
 "#ffffff":"0b0e13 151923 10141b",
 "#f7f4ed":"1c222d 242d3c 202633 1b2930 493915 3d3425",
 "#27292e":"fff ffffff f7f7f7 d8dee8",
 "#545b64":"aab1bc b9c1cf aab4c3",
 "#795418":"f1d28b e9c780 ffe5a3 ffe0a3",
 "#dedbd4":"343b49 404858 4f4733",
 "#e4f5ea":"1b3a2a", "#145539":"c2efd2 b1e3c7",
 "#fff0ee":"3a2023","#852f2b":"ffd1d6"
})) for(const key of group.split(" ")) palette[key]=target;

function light(html:string){
 return html.replace(/style="([^"]*)"/gi,(_all,style:string)=>{
  const dark=/background(?:-color)?\s*:\s*#(?:0b0e13|10141b|151923)/i.test(style);
  const css=style.replace(/(^|;)\s*color:\s*white\b/gi,"$1color:#25282e").replace(/(background(?:-color)?:\s*)#(?:fff|ffffff)\b/gi,"$1white").replace(/#([a-f0-9]{6}|[a-f0-9]{3})\b/gi,(hex,key:string)=>palette[key.toLowerCase()]??hex)
    .replace(/background:#217d51/gi,"background:#edca84")
    .replace(/background:#d5ae5d/gi,"background:#edca84")
    .replace(/padding:28px(?=;|$)/g,"padding:14px");
  return 'style="'+css+(dark?";color:#25282e":"")+'"';
 });
}
function artFor(subject:string,html:string){
 if(html.includes("<!--matt:club-->")||/Partner Club|Ranking partnerów/i.test(subject))return "club";
 if(/<!--matt:wedding-->|wesel|ślub|wedding|hochzeit|svateb/i.test(html.slice(0,120)+" "+subject))return "wedding";
 if(html.includes("<!--matt:sunset-->")||/dziękujemy za (?:wspólną )?(?:podróż|przejazd)|jak minęła podróż|review|opinię|bewertung|hodnocení/i.test(subject))return "sunset";
 if(html.includes("<!--matt:city-->")||/B2B|faktur|invoice|rechnung|firma|company/i.test(subject))return "city";
 if(html.includes("<!--matt:van-->")||/zapytanie o transport|transport quote|transportanfrage|poptávka/i.test(subject))return "van";
 return "airport";
}
export function premiumMail(subject:string,html:string,text:string,notice:string,language:unknown){
 const locale=String(language??"pl").toLowerCase();
 const lang=["en","cs","de"].includes(locale)?locale:"pl";
 const art=artFor(subject,html);
 const pass=html.includes("<!--matt:pass-->");
 const label=pass?"MATT TRAVEL PASS":art==="city"?"BUSINESS":art==="wedding"?"WEDDING":art==="club"?"PARTNER CLUB":"MATT BOOKING";
 const title=html.match(/<h1[^>]*>([^<]{1,130})<\/h1>/i);
 const headline=title && title[1].trim()!=="MATT TRANSPORT"?title[1]:escape(subject);
 const clean=html.replace(/<h2[^>]*>MATT TRANSPORT<\/h2>/i,"");
 const content=html?light(title?clean.replace(title[0],""):clean):escape(text).replace(/https?:\/\/[^\s<>"]+/g,url=>'<a style="color:#795418;word-break:break-all" href="'+url+'">'+url+'</a>').replace(/\r?\n/g,"<br>");
 return `<div lang="${lang}" style="background:#efeee9;padding:16px 4px;color:#24272b;font:15px/1.55 Arial,sans-serif">
<table align="center" width="100%" role="presentation" cellpadding="0" cellspacing="0" style="table-layout:fixed;margin:auto;max-width:620px;border-radius:18px;background:white;overflow:hidden">
<tr><td bgcolor="#191c23" style="padding:22px 22px 12px;border-top:4px solid #eac57c;color:#edcb89">
<strong style="font:900 24px Arial">MATT</strong> <b style="font:700 11px Arial;letter-spacing:2px">TRANSPORT</b>
<h1 style="font:normal 28px/1.25 Georgia,serif;color:#fff;margin:18px 0 7px;overflow-wrap:anywhere">${headline}</h1>
<span style="font:700 11px Arial;letter-spacing:2px">${label}</span></td></tr>
<tr><td bgcolor="#191c23"><img src="https://booking.matt-transport.pl/mail/${art}.png" width="620" alt="" style="display:block;width:100%;height:auto"></td></tr>
<tr><td bgcolor="#ffffff" style="padding:18px 16px;overflow-wrap:anywhere;word-break:break-word;color:#24272b;font:15px/1.55 Arial,sans-serif">${content}</td></tr>
<tr><td align="center" bgcolor="#15191e" style="padding:19px 10px;color:#edcb89;font:13px/1.9 Arial;letter-spacing:1px"><b>MATT TRANSPORT</b><br>
<a style="letter-spacing:0;color:white" href="tel:+48691242691">+48 691 242 691</a> · <a style="letter-spacing:0;color:white" href="mailto:kontakt@matt-transport.pl">kontakt@matt-transport.pl</a><br>
<a style="color:#edcb89" href="https://matt-transport.pl">matt-transport.pl</a></td></tr></table>
<div style="margin:auto;max-width:620px">${notice}</div></div>`;
}

// Encode only the existing private portal URL, locally. Never send tokens to an image provider.
export async function attachPass(mail:Record<string,unknown>){
 if(typeof mail.html!=="string"||!mail.html.includes("<!--matt:pass-->"))return;
 const match=mail.html.match(/<!--matt:qr:([a-zA-Z0-9%._~!()*'-]+)-->/);
 if(!match)return;
 mail.html=mail.html.replaceAll(/<!--matt:qr:[^>]*-->/g,"<!--qr-slot-->");
 try{
  const url=new URL(decodeURIComponent(match[1]));
  if(url.origin!==new URL(bookingOrigin()).origin||url.protocol!=="https:"||!/^\/rezerwacja\/[\w-]+$/.test(url.pathname))return;
  const caption=({en:"Private booking QR code",pl:"Prywatny kod QR do rezerwacji",de:"Privater QR-Code zur Buchung",cs:"Soukromý QR kód rezervace"} as Record<string,string>)[url.searchParams.get("lang")??"pl"]??"MATT Travel Pass";
  const png=await QRCode.toBuffer(url.href,{width:480,margin:4,errorCorrectionLevel:"M"});
  mail.attachments=[...(Array.isArray(mail.attachments)?mail.attachments:[]),{content_id:"matt-pass",filename:"MATT-Travel-Pass.png",content_type:"image/png",content:png.toString("base64")}];
  mail.html=String(mail.html).replace("<!--qr-slot-->",'<div style="text-align:center;padding:15px 0"><a href="'+escape(url.href)+'"><img alt="MATT Travel Pass" src="cid:matt-pass" width="154" height="154" style="display:block;margin:auto"></a><span style="font:13px Arial;color:#545b64">'+caption+'</span></div>');
 }catch{ /* The portal link remains usable even if image generation fails. */ }
}
