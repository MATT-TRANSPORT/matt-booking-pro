const {test,expect}=require('@playwright/test');
const exact='Radlin Mariacka 9',canonical='Mariacka 9, Radlin, Polska';
const second='Rybnik Kościelna 29',secondCanonical='Kościelna 29, Rybnik, Polska';
const partial='Radlin Mariacka';
const text={pl:{recognized:'Adres rozpoznany',next:'DALEJ',journey:'🛫 Transfer na lotnisko',address:'Wpisz adres'},en:{recognized:'Address recognized',next:'NEXT',journey:'🛫 Transfer to airport',address:'Enter address'},de:{recognized:'Adresse erkannt',next:'WEITER',journey:'🛫 Transfer zum Flughafen',address:'Adresse eingeben'},cs:{recognized:'Adresa rozpoznána',next:'DALŠÍ',journey:'🛫 Transfer na letiště',address:'Zadejte adresu'}};
const suggestion=(text,placeId)=>({text,placeId});
async function fixture(context){
 const calls=[],routeBodies=[],stopBodies=[],bookingPosts=[];
 await context.route('**/*',async route=>{
  const req=route.request(),u=new URL(req.url());
  if(u.hostname!=='127.0.0.1')return route.abort();
  if(!u.pathname.startsWith('/api/'))return route.continue();
  let data={};
  if(u.pathname==='/api/places'){
   const q=u.searchParams.get('q');calls.push(q);
   const one=suggestion(canonical,'radlin-9'),two=suggestion('Mariacka 10, Radlin, Polska','radlin-10');
   if(q===exact||q===canonical)data={suggestions:[one,two]};
   else if(q===second||q===secondCanonical)data={suggestions:[suggestion(secondCanonical,'rybnik-29')]};
   else if(q===partial)data={suggestions:[one,two]};
   else if(q==='Radlin Mariacka 10')data={suggestions:[two,suggestion(two.text,'different-place-id')]};
   else if(q==='Radlin Mariacka 8'){await new Promise(r=>setTimeout(r,700));data={suggestions:[suggestion('Mariacka 8, Radlin, Polska','old')]};}
   else data={suggestions:[]};
  }
  else if(u.pathname==='/api/airports')data={airports:{pyrzowice:{label:'Katowice-Pyrzowice',car:290,bus:400},balice:{label:'Kraków-Balice',car:390,bus:500}}};
  else if(u.pathname==='/api/route'){routeBodies.push(req.postDataJSON());data={distanceKm:20}}
  else if(u.pathname==='/api/additional-stop/quote'){stopBodies.push(req.postDataJSON());data={stopCount:0,totalExtraKm:0,stopFee:0,stopExtraPrice:0,pickupExtraPrice:0};}
  else if(u.pathname==='/api/general-route'){routeBodies.push(req.postDataJSON());data={distanceKm:120,durationSeconds:7200}}
  else if(u.pathname==='/api/company/quote'){routeBodies.push(req.postDataJSON());data={net:800,gross:864,vatRate:8,distanceKm:20,billableKm:0}}
  else if(u.pathname.startsWith('/api/growth/'))data={ok:true};
  else if(/bookings$/.test(u.pathname)&&req.method()==='POST'){bookingPosts.push(u.pathname);return route.fulfill({status:403,json:{error:'No booking submits in test'}})}
  else return route.fulfill({status:404,json:{}});
  return route.fulfill({json:data});
 });
 return {calls,routeBodies,stopBodies,bookingPosts};
}
async function airport(page,locale,mobile){
 await page.goto('/booking?service=airport&lang='+locale);
 if(mobile){await page.locator('.wizard-choice-list button').first().click();}
 return page.getByPlaceholder(text[locale].address,{exact:true});
}
async function expectRouteReady(page,locale,mobile){
 await expect(page.locator('.route-status.ok')).toHaveCount(0);
 if(mobile){
   await expect(page.locator('.booking-price-rule')).toHaveCount(0);
   await expect(page.getByRole('button',{name:text[locale].next,exact:true})).toBeEnabled();
 }else{
   await expect(page.locator('.summary .booking-price-rule')).toBeVisible();
   await expect(page.locator('.booking-price-rule')).toHaveCount(1);
   await expect(page.locator('.summary')).toContainText('20.0 km');
 }
}
test('airport complete address is recognized without selecting suggestions; manual alternatives remain available',async({page,context},info)=>{
 const locale=info.project.metadata.bookingLocale,mobile=info.project.metadata.mobile;
 const f=await fixture(context),input=await airport(page,locale,mobile);
 await input.fill(exact);
 await expect(input).toHaveAttribute('data-address-resolved','true');
 await expect(page.locator('.matt-address-resolved')).toContainText(text[locale].recognized);
 await expect(input).toHaveValue(exact);
 await expect(page.locator('.matt-address-suggestions')).toHaveCount(0);
 await expectRouteReady(page,locale,info.project.metadata.mobile);
 expect(f.routeBodies.some(x=>x.address===exact)).toBe(true);
 if(process.env.MATT_CAPTURE_UI&&locale==='pl')await page.screenshot({path:process.env.MATT_CAPTURE_UI+'/adres-'+info.project.name+'.png',fullPage:mobile,animations:'disabled'});
 // Edit recognized address, including two ambiguous matches of the same display address.
 await input.fill('Radlin Mariacka 10');
 await expect(input).not.toHaveAttribute('data-address-resolved','true');
 await expect(page.locator('.matt-address-suggestions button')).toHaveCount(2);
 await expect(input).toHaveValue('Radlin Mariacka 10');
 await input.fill(partial);
 await expect(page.locator('.matt-address-suggestions button')).toHaveCount(2);
 await page.locator('.matt-address-suggestions button').filter({hasText:canonical}).click();
 await expect(input).toHaveValue(canonical);
 await expect(input).toHaveAttribute('data-address-resolved','true');
 await expect(page.locator('.matt-address-suggestions')).toHaveCount(0);
 await expectRouteReady(page,locale,info.project.metadata.mobile);
 expect(f.calls.includes(canonical)).toBe(false); // selecting a result must not reopen autocomplete
 expect(f.bookingPosts).toEqual([]);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);
});
test('late suggestions never overwrite newer input; manual input is valid without results',async({page,context},info)=>{
 const locale=info.project.metadata.bookingLocale;
 const f=await fixture(context),input=await airport(page,locale,info.project.metadata.mobile);
 await input.fill('Radlin Mariacka 8');
 await expect.poll(()=>f.calls.includes('Radlin Mariacka 8')).toBe(true);
 await input.fill(exact);
 await expect(input).toHaveAttribute('data-address-resolved','true');
 await expect(input).toHaveValue(exact);
 await input.fill('TEST ONLY – manual address');
 await expectRouteReady(page,locale,info.project.metadata.mobile);
 await expect(input).toHaveValue('TEST ONLY – manual address');
 await expect(input).not.toHaveAttribute('data-address-resolved','true');
 expect(f.bookingPosts).toEqual([]);
});
test('general transport and wedding use the same safe autocomplete in every language',async({page,context},info)=>{
 const locale=info.project.metadata.bookingLocale,f=await fixture(context);
 await page.goto('/transport?lang='+locale);
 const inputs=page.locator('.matt-address-field input');
 await expect(inputs).toHaveCount(2);
 await inputs.nth(0).fill(exact);await inputs.nth(1).fill(second);
 await expect(inputs.nth(0)).toHaveAttribute('data-address-resolved','true');
 await expect(inputs.nth(1)).toHaveAttribute('data-address-resolved','true');
 await expect(inputs.nth(0)).toHaveValue(exact);await expect(inputs.nth(1)).toHaveValue(second);
 await expect.poll(()=>f.routeBodies.some(x=>x.origin===exact&&x.destination===second)).toBe(true);
 await expect(page.locator('.general-transport-summary')).toContainText('120.0 km');
 await page.goto('/wesele?lang='+locale);
 const wedding=page.locator('.matt-address-field input');
 await wedding.fill(second);
 await expect(wedding).toHaveAttribute('data-address-resolved','true');
 await expect(wedding).toHaveValue(second);
 expect(f.bookingPosts).toEqual([]);
});
test('authenticated new company booking recognizes address with local fixtures',async({page,context},info)=>{
 const locale=info.project.metadata.bookingLocale;
 const user={id:'11111111-1111-4111-8111-111111111111',email:'test@example.invalid',aud:'authenticated',role:'authenticated',app_metadata:{},user_metadata:{}};
 const encode=value=>Buffer.from(JSON.stringify(value)).toString('base64url');
 const access_token=encode({alg:'HS256',typ:'JWT'})+'.'+encode({sub:user.id,aud:'authenticated',role:'authenticated',exp:4102444800,email:user.email})+'.test-signature';
 const session={access_token,refresh_token:'test-only-refresh',expires_at:4102444800,expires_in:3600,token_type:'bearer',user};
 await context.addCookies([{name:'sb-127-auth-token',value:'base64-'+encode(session),domain:'127.0.0.1',path:'/'}]);
 const f=await fixture(context);
 await page.goto('/firma/nowa-rezerwacja?lang='+locale);
 const input=page.locator('.matt-address-field input').first();
 await input.fill(exact);
 await expect(input).toHaveAttribute('data-address-resolved','true');
 await expect(input).toHaveValue(exact);
 expect(f.bookingPosts).toEqual([]);
});
test('service hub uses lightweight SVG icons and still links to all three forms',async({page,context},info)=>{
 const locale=info.project.metadata.bookingLocale;
 await fixture(context);await page.emulateMedia({reducedMotion:'reduce'});
 await page.goto('/booking?lang='+locale);
 const cards=page.locator('.booking-service-card');
 await expect(cards).toHaveCount(3);
 await expect(cards.locator('svg')).toHaveCount(3);
 await expect(cards.nth(0)).toHaveAttribute('href',/\/booking\?service=airport/);
 await expect(cards.nth(1)).toHaveAttribute('href',/\/wesele/);
 await expect(cards.nth(2)).toHaveAttribute('href',/\/transport/);
 if(process.env.MATT_CAPTURE_UI&&locale==='pl')await page.screenshot({path:process.env.MATT_CAPTURE_UI+'/start-'+info.project.name+'.png',fullPage:true});
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);
});

test('additional address is recognized and sent unchanged to the existing multi-stop quote',async({page,context},info)=>{
 const locale=info.project.metadata.bookingLocale,f=await fixture(context),input=await airport(page,locale,info.project.metadata.mobile);
 await input.fill(exact);
 await expect(input).toHaveAttribute('data-address-resolved','true');
 await page.locator('.additional-stop-box button').first().click();
 const stop=page.locator('.additional-stop-box .matt-address-field input').first();
 await stop.fill(second);await expect(stop).toHaveAttribute('data-address-resolved','true');
 await expect(stop).toHaveValue(second);
 await expect.poll(()=>f.stopBodies.some(x=>x.routeStops?.outbound?.[0]===second)).toBe(true);
 expect(f.bookingPosts).toEqual([]);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);
});
test.describe('touch interaction',()=>{
 test.use({hasTouch:true});
 test('an ambiguous result can still be selected with one tap on a touch device',async({page,context},info)=>{
  test.skip(!info.project.metadata.mobile,'Mobile touch scenario');
  const locale=info.project.metadata.bookingLocale,f=await fixture(context),input=await airport(page,locale,true);
  await input.fill(partial);
  await expect(page.locator('.matt-address-suggestions button')).toHaveCount(2);
  await page.locator('.matt-address-suggestions button').filter({hasText:canonical}).tap();
  await expect(input).toHaveValue(canonical);
  await expect(input).toHaveAttribute('data-address-resolved','true');
  await expect(page.locator('.matt-address-suggestions')).toHaveCount(0);
  await expectRouteReady(page,locale,info.project.metadata.mobile);
  expect(f.calls.includes(canonical)).toBe(false);
  expect(f.bookingPosts).toEqual([]);
 });
});
