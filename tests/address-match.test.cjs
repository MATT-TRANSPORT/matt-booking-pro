const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const ts=require('typescript');
require.extensions['.ts']=(m,p)=>m._compile(ts.transpileModule(fs.readFileSync(p,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,p);
const {exactAddressSuggestion:match}=require('../lib/addressMatch.ts');
const candidate=(text,placeId='one')=>({placeId,text});
const radlin=candidate('Mariacka 9, Radlin, Polska');
for(const input of ['Mariacka 9, Radlin','Radlin, Mariacka 9','Radlin Mariacka 9','ul. Mariacka 9 Radlin','Mariacka 9, Radlin, Poland','RADLIN, ULICA MARIACKA 9']){
 test('full equivalent address: '+input,()=>assert.equal(match(input,[radlin,candidate('Mariacka 10, Radlin, Polska','other')]),radlin));
}
for(const input of ['Mariacka 9','Radlin Mariacka','Radlin Mariacka 90','Rybnik Mariacka 9','Mariacka 9/1 Radlin','Mariacka 9 Radlin Germany','44-100 Mariacka 9 Radlin','Radlin','Mariacka']){
 test('incomplete or different address does not auto select: '+input,()=>assert.equal(match(input,[radlin]),null));
}
test('postal code can be omitted but conflicting supplied postcode is not ignored',()=>{
 const x=candidate('Mariacka 9, 44-310 Radlin, Polska');
 assert.equal(match('Mariacka 9 Radlin',[x]),x);
 assert.equal(match('Mariacka 9 44-311 Radlin',[x]),null);
 assert.equal(match('Mariacka 9 44-310 Radlin',[x]),x);
});
test('diacritics may be omitted, but duplicate exact-place IDs must remain manual',()=>{
 const x=candidate('Główna 5, Żory, Polska');
 assert.equal(match('Zory Glowna 5',[x]),x);
 assert.equal(match('Zory Glowna 5',[x,candidate('Główna 5, Żory, Polska','different')]),null);
});
test('street number with apartment/letter must match exactly',()=>{
 const x=candidate('Kościelna 29A/3, Rybnik, Polska');
 assert.equal(match('Rybnik Koscielna 29a/3',[x]),x);
 assert.equal(match('Rybnik Koscielna 29a',[x]),null);
 assert.equal(match('Rybnik Koscielna 29a/4',[x]),null);
});
test('non-address results, city-only, unsupported provider shapes and no ID are not auto-selected',()=>{
 for(const item of [candidate('Radlin, Polska'),candidate('Mariacka, Radlin, Polska'),candidate('Hotel, Radlin, Polska'),{text:'Mariacka 9, Radlin, Polska'},candidate('Hotel, Mariacka 9, Radlin, Polska')]){
  assert.equal(match(item.text,[item]),null);
 }
});
