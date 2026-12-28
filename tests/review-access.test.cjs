// Actual review API with local in-memory fixtures. No DB, mail, push, or Google requests.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const Module=require('node:module');
const ts=require('typescript');
const root=path.resolve(__dirname,'..');
const url='https://g.page/r/Ce8RDPaWkNhrEBM/review';
delete process.env.NEXT_PUBLIC_GOOGLE_REVIEW_URL;
let booking, review, writes, emails, pushes;
function reset(locale,rating=null,status='completed'){
 booking={id:'fixture-booking',booking_number:'TEST-ONLY',customer_name:'Test User',customer_locale:locale,status,customer_access_token:'fixture-token'};
 review=rating===null?null:{rating,feedback:'fixture',google_clicked_at:null};
 writes=[];emails=[];pushes=[];
}
function query(table){
 let filter, update, upsert, insert, onlyUnclicked=false;
 const q={select(){return q},eq(key,value){filter={key,value};return q},is(key,value){assert.equal(key,'google_clicked_at');assert.equal(value,null);onlyUnclicked=true;return q},
 update(value){update=value;return q},upsert(value){upsert=value;return q},insert(value){insert=value;return q},maybeSingle(){return q},single(){return q},
 then(resolve,reject){return Promise.resolve().then(()=>{
  if(table==='bookings')return {data:filter?.value===booking.customer_access_token?booking:null,error:null};
  if(table==='booking_reviews'){
   assert.equal(upsert?.booking_id??filter?.value,booking.id);
   if(update){assert.ok(onlyUnclicked);if(!review||review.google_clicked_at)return {data:null,error:null};
    writes.push({table,update});review={...review,...update};return {data:{booking_id:booking.id},error:null}}
   if(upsert){writes.push({table,upsert});review={...review,...upsert};return {data:review,error:null}}
   return {data:review,error:null};
  }
  assert.equal(table,'booking_history');assert.ok(insert);writes.push({table,insert});return {data:null,error:null};
 }).then(resolve,reject)}};return q;
}
const load=Module._load;
Module._load=function(id,parent,isMain){
 if(id==='next/server')return {NextResponse:{json:(body,init={})=>new Response(JSON.stringify(body),{status:init.status||200})}};
 if(id==='@/lib/supabase/admin')return {createAdminClient:()=>({from:query})};
 if(id==='@/lib/email')return {sendMattEmail:async m=>{emails.push(m);return {sent:true}}};
 if(id==='@/lib/pushServer')return {sendAdminPush:async(_a,p)=>{pushes.push(p)}};
 if(id.startsWith('@/'))id=path.join(root,id.slice(2));
 return load.call(this,id,parent,isMain);
};
require.extensions['.ts']=function(module,file){module._compile(ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,esModuleInterop:true}}).outputText,file)};
const {GET,POST}=require('../app/api/review/[token]/route.ts');
const req=(locale,body)=>({headers:new Headers({'x-matt-locale':locale}),nextUrl:new URL('http://localhost/test'),json:async()=>body});
const params=(token='fixture-token')=>({params:Promise.resolve({token})});
const {customerText}=require('../lib/customerCopy.ts');
for(const locale of ['pl','en','de','cs']){
 test(locale+' — unreviewed trip: link exists, click creates no review or notification',async()=>{
  reset(locale);
  const get=await GET(req(locale),params());assert.equal(get.status,200);assert.equal((await get.json()).google_url,url);
  const click=await POST(req(locale,{action:'google_click'}),params());assert.equal(click.status,200);assert.equal((await click.json()).google_url,url);
  assert.equal(review,null);assert.deepEqual(writes,[]);assert.deepEqual(emails,[]);assert.deepEqual(pushes,[]);
 });
 for(const rating of [1,2,3,4,5])test(locale+' — '+rating+'/5: same link before and after score, click tracked exactly once',async()=>{
  reset(locale);
  const saved=await POST(req(locale,{rating,feedback:'local fixture'}),params());assert.equal(saved.status,200);assert.equal((await saved.json()).google_url,url);
  assert.equal(review.rating,rating);assert.equal(emails.length,1);assert.equal(pushes.length,rating<5?1:0);
  assert.ok(writes.some(w=>w.table==='booking_history'&&w.insert.event.startsWith('Ocena klienta: '+rating)));
  assert.equal((await (await GET(req(locale),params())).json()).google_url,url);
  for(let i=0;i<2;i++){
   const click=await POST(req(locale,{action:'google_click'}),params());
   assert.equal(click.status,200);assert.equal((await click.json()).google_url,url);
  }
  assert.equal(review.rating,rating);assert.ok(review.google_clicked_at);
  assert.equal(writes.filter(w=>w.update?.google_clicked_at).length,1);assert.equal(emails.length,2);
  assert.doesNotMatch(emails[1].html,/po ocenie.*5\/5/);assert.match(emails[1].html,/nie oznacza jeszcze/);
  assert.equal(writes.filter(w=>w.insert?.event==='Klient kliknął przejście do opinii Google.').length,1);
 });
 test(locale+' — invalid token or unfinished trip cannot obtain link or save',async()=>{
  for(const [status,token,code] of [['completed','unknown',404],['confirmed','fixture-token',409]]){
   reset(locale,null,status);
   for(const body of [undefined,{rating:5},{action:'google_click'}]){
    const res=body===undefined?await GET(req(locale),params(token)):await POST(req(locale,body),params(token));
    assert.equal(res.status,code);assert.equal((await res.json()).google_url,undefined);
   }
   assert.deepEqual(writes,[]);assert.deepEqual(emails,[]);
  }
 });
 test(locale+' — review copy is translated',()=>{
  const keys=['Ocena {n} na 5','Opcjonalnie możesz wystawić publiczną opinię w Google, niezależnie od oceny w tym formularzu.','⭐ DODAJ OPINIĘ W GOOGLE','Dziękujemy za opinię. Twoje uwagi trafiły bezpośrednio do MATT TRANSPORT.'];
  for(const key of keys)assert.equal(customerText(key,locale)===key,locale==='pl');
 });
}
