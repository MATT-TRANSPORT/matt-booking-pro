"use client";
import AddressAutocomplete from "./AddressAutocomplete";
export default function RouteStopInput({label,placeholder,value,onChange,locale}:{label:string;placeholder:string;value:string;onChange:(value:string)=>void;locale:unknown}){
  return <AddressAutocomplete label={label} placeholder={placeholder} value={value} onChange={onChange} locale={locale} maxLength={400}/>;
}
