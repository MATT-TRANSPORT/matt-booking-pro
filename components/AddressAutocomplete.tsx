"use client";
import {useEffect,useId,useRef,useState} from "react";
import {customerFetch} from "@/lib/customerFetch";
import {resolveCustomerLocale} from "@/lib/bookingLocale";
import {exactAddressSuggestion,type AddressSuggestion} from "@/lib/addressMatch";

const copy={
  pl:"Adres rozpoznany — nie musisz wybierać go ponownie.",
  en:"Address recognized — no need to select it again.",
  de:"Adresse erkannt — keine erneute Auswahl nötig.",
  cs:"Adresa rozpoznána — nemusíte ji znovu vybírat."
};
type Props={value:string;onChange:(value:string)=>void;locale:unknown;label:string;placeholder?:string;maxLength?:number};

export default function AddressAutocomplete({value,onChange,locale,label,placeholder,maxLength}:Props){
  const [accepted,setAccepted]=useState<string|null>(null);
  const [matches,setMatches]=useState<{query:string;items:AddressSuggestion[]}|null>(null);
  const [focused,setFocused]=useState(false);
  const [dismissed,setDismissed]=useState(false);
  const controller=useRef<AbortController|null>(null);
  const id=useId();
  const resolved=accepted===value&&value.trim()!=="";
  const suggestions=matches?.query===value ? matches.items : [];
  const visible=focused&&!dismissed&&!resolved&&suggestions.length>0;
  useEffect(()=>{
    controller.current?.abort();
    setMatches(null);
    if(resolved||value.trim().length<3)return;
    const request=new AbortController();
    controller.current=request;
    const timer=setTimeout(async()=>{
      try{
        const r=await customerFetch(locale,"/api/places?q="+encodeURIComponent(value.trim()),{signal:request.signal});
        const data=await r.json();
        if(request.signal.aborted||!r.ok||!Array.isArray(data.suggestions))return;
        const items:AddressSuggestion[]=data.suggestions.filter((s:unknown):s is AddressSuggestion=>!!s&&typeof s==="object"&&typeof (s as AddressSuggestion).text==="string"&&!!(s as AddressSuggestion).text?.trim());
        if(exactAddressSuggestion(value,items)){
          // The typed text identifies the exact same street, number and city.
          // Keep the text and caret unchanged; route calculation already uses it.
          setAccepted(value);
          return;
        }
        setMatches({query:value,items:items.slice(0,5)});
      }catch{/* Manual address input remains available on provider errors. */}
    },350);
    return()=>{clearTimeout(timer);request.abort();};
  },[value,locale,resolved]);

  function typeAddress(next:string){
    controller.current?.abort();
    setAccepted(null);
    setMatches(null);
    setDismissed(false);
    onChange(next);
  }
  function choose(s:AddressSuggestion){
    const text=s.text?.trim();
    if(!text)return;
    controller.current?.abort();
    setAccepted(text);
    setMatches(null);
    onChange(text);
  }
  return <span className="matt-address-field"
    onFocus={()=>setFocused(true)}
    onBlur={e=>{if(!e.currentTarget.contains(e.relatedTarget))setFocused(false);}}>
    <input aria-label={label} value={value} onChange={e=>typeAddress(e.target.value)}
      autoComplete="off" placeholder={placeholder} maxLength={maxLength}
      aria-describedby={resolved?id:undefined} data-address-resolved={resolved?"true":undefined}
      onFocus={()=>setDismissed(false)} onKeyDown={e=>{if(e.key==="Escape"){setDismissed(true);e.stopPropagation();}}}/>
    {resolved&&<span id={id} role="status" className="matt-address-resolved"><span aria-hidden="true">✓</span> {copy[resolveCustomerLocale(locale)]}</span>}
    {visible&&<span className="address-suggestions matt-address-suggestions">{suggestions.map((s,i)=><button type="button" key={s.placeId??i} onPointerDown={e=>e.preventDefault()} onClick={()=>choose(s)}>{s.text}</button>)}</span>}
  </span>;
}
