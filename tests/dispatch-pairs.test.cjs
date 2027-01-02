const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path'),fs=require('node:fs'),Module=require('node:module'),ts=require('typescript');
const resolve=Module._resolveFilename;
Module._resolveFilename=function(id,...args){return resolve.call(this,id.startsWith('@/')?path.join(__dirname,'..',id.slice(2))+'.ts':id,...args)};
require.extensions['.ts']=(mod,file)=>mod._compile(ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,esModuleInterop:true}}).outputText,file);

const {tooSoon}=require('../lib/bookingLead.ts');
const {urgent,connections}=require('../lib/rideConnections.ts');
const {assignmentWarning,nearbyDates}=require('../lib/assignmentWarning.ts');
const {confirmAssignment}=require('../lib/confirmAssignment.ts');
const a={id:"a",booking_number:"A",service_type:"to_airport",status:"pending",travel_date:"2030-01-02",travel_time:"08:00",driver_id:"d",vehicle_id:"v",airport_label:"Pyrzowice",pickup_address:"Rybnik, Rynek 1",passengers:2,distance_km:75,created_at:"2030-01-01T22:00:00Z"};
const b={...a,id:"b",booking_number:"B",travel_time:"09:30",service_type:"from_airport"};
const pairs=(x,y,n=9)=>connections([x,y],[{id:"v",seats:n}],0);
test("inclusive 6 hour threshold and pending urgency",()=>{
 assert.ok(tooSoon(new Date(21599999),0));assert.ok(!tooSoon(new Date(21600000),0));
 assert.ok(urgent(a));assert.ok(!urgent({...a,status:"confirmed"}));
});
test("same direction, passenger count excludes driver, time limit",()=>{
 const c={...a,id:"c",travel_time:"08:30",pickup_address:"Rybnik Dworcowa 4"};
 const [pair]=pairs(a,c,4);
 assert.equal(pair.seats,4);assert.equal(pair.capacity,3);assert.ok(pair.issues.length);
 assert.equal(pairs(a,c)[0].issues.length,0);
 assert.equal(pairs(a,{...c,travel_time:"08:31"}).length,0);
});
test("return journey and insufficient travel time",()=>{
 const [pair]=pairs(a,b);assert.equal(pair.same,false);assert.equal(pair.seats,2);assert.equal(pair.issues.length,0);
 assert.ok(pairs(a,{...b,travel_time:"08:30"})[0].issues.length);
 assert.equal(pairs(a,{...b,status:"cancelled"}).length,0);
 assert.equal(pairs(a,{...b,airport_label:"Balice"}).length,0);
});
test("roundtrip return across midnight",()=>{
 const x={...a,service_type:"roundtrip",return_date:"2030-01-04",return_time:"00:30"};
 const y={...a,id:"y",travel_date:"2030-01-03",travel_time:"23:00"};
 assert.equal(pairs(x,y)[0].b.leg.kind,"return");
 assert.ok(nearbyDates(["2030-01-03"]).includes("2030-01-04"));
});
test("only current conflict can be accepted",()=>{
 const warn=assignmentWarning(a,[b]);assert.equal(warn.conflicts.length,2);
 assert.notEqual(warn.conflictKey,assignmentWarning(a,[{...b,travel_time:"09:31"}]).conflictKey);
 assert.equal(assignmentWarning(a,[{...b,driver_id:"x",vehicle_id:"y"}]),null);
});
test("decline or accept conflict, never retry unrelated 409",async t=>{
 const oldFetch=global.fetch,oldWindow=global.window;
 t.after(()=>{global.fetch=oldFetch;global.window=oldWindow});
 const calls=[];let warning=assignmentWarning(a,[b]);
 global.fetch=async(_,o)=>{let p=JSON.parse(o.body);calls.push(p);return p.acceptedConflict?Response.json({ok:true}):Response.json(warning,{status:409})};
 const save=()=>confirmAssignment('/demo',{body:JSON.stringify({id:'a'})});
 global.window={confirm:()=>false};assert.equal((await save()).status,409);assert.equal(calls.length,1);
 global.window.confirm=()=>true;assert.equal((await save()).status,200);assert.equal(calls[2].acceptedConflict,warning.conflictKey);
 warning={error:"Too small"};assert.equal((await save()).status,409);assert.equal(calls.length,4);
});
