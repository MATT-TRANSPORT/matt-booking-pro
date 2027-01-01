const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path'),fs=require('node:fs'),Module=require('node:module'),ts=require('typescript');
const resolve=Module._resolveFilename;
Module._resolveFilename=function(id,...args){return resolve.call(this,id.startsWith('@/')?path.join(__dirname,'..',id.slice(2))+'.ts':id,...args)};
require.extensions['.ts']=(mod,file)=>mod._compile(ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,esModuleInterop:true}}).outputText,file);
const {prepareMattEmail}=require('../lib/email.ts');
const {attachPass}=require('../lib/premiumMail.ts');
const templates=require('../lib/emailTemplates.ts');
const {invitation}=require('../lib/clubMail.ts');
const {localizedReceivedEmail}=require('../lib/localizedBookingEmails.ts');
const make=x=>prepareMattEmail({...x,to:'test@example.invalid'});
const base={booking_number:"TEST-001",pickup_address:"Rybnik",airport_label:"Katowice",customer_access_token:"test-only",customer_name:"Test",service_type:"to_airport",travel_date:"2027-01-18",travel_time:"05:30",passengers:3,vehicle_type:"car",total_price:290,driver_name:"Driver",driver_phone:"+48123456789",payment_status:"pending",payment_method:"cash"};
for(const locale of ['pl','en','de','cs']){
 const b={...base,locale,customer_locale:locale};
 test('pass and portal match '+locale,async()=>{
  const msg=make(templates.confirmedEmail(b));
  await attachPass(msg);
  assert.ok(msg.html.includes("MATT TRAVEL PASS")&&msg.html.includes('cid:matt-pass'));
  assert.ok(msg.html.includes('/rezerwacja/test-only?lang='+locale));
  assert.ok(msg.html.includes('05:30')&&msg.html.includes('Rybnik'));
  assert.equal(msg.attachments.length,1);
  assert.equal(msg.attachments[0].content_id,'matt-pass');
  assert.ok(!msg.html.includes('matt:qr:'));
  assert.ok(!msg.html.includes('/platnosc/'));
  const noPortal=make(templates.confirmedEmail({...b,customer_access_token:null}));
  await attachPass(noPortal);assert.equal(noPortal.attachments,undefined);
 });
 test('status mail links preserved '+locale,async()=>{
  for(const payload of [localizedReceivedEmail(b),templates.assignedEmail(b),templates.cancelledEmail(b),templates.paymentReceivedEmail(b),templates.completedEmail(b),templates.paymentRefundedEmail(b),templates.reviewRequestEmail(b,'https://example.invalid/review')]){
    const msg=make(payload);await attachPass(msg);
    assert.ok(!msg.attachments&&!msg.html.includes('cid:matt-pass'));
    for(const [a] of payload.html.matchAll(/href="[^"]+"/g)) assert.ok(msg.html.includes(a),a);
    assert.ok(msg.html.includes('lang="'+locale+'"'));
  }
 });
}
test('club QR stays separate and discount mail does not advertise commission',async()=>{
 const payload=await invitation({code:"TEST-ONLY",model:"discount",access_key:"fake",started:"2027-01-01"});
 const msg=make(payload);await attachPass(msg);
 assert.ok(msg.html.includes('cid:matt-qr')&&msg.html.includes("4% rabatu")&&msg.html.includes('/mail/club.png'));
 assert.ok(!msg.html.includes("Diamond")&&!msg.html.includes('matt-pass'));
});
test('text only mail is escaped and stays readable',()=>{
 const msg=make({text:"<Test> https://example.invalid/test",subject:"Test"});
 assert.ok(msg.html.includes("&lt;Test&gt;")&&msg.html.includes('href="https://example.invalid/test"')&&msg.text.includes("<Test>"));
});
