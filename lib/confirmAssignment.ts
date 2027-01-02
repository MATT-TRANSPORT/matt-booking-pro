export async function confirmAssignment(url:string,options:RequestInit){
 const response=await fetch(url,options);
 if(response.status!==409)return response;
 const warning=await response.clone().json().catch(()=>null);
 if(!warning?.conflictKey || !warning.conflicts?.length)return response;
 if(!window.confirm(warning.error+"\n\nSprawdź dojazd, liczbę miejsc i zgodę pasażerów na wspólny przejazd. Zapisać mimo konfliktu?"))return response;
 const payload=JSON.parse(String(options.body));
 return fetch(url,{...options,body:JSON.stringify({...payload,acceptedConflict:warning.conflictKey})});
}
