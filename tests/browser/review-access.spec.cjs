const {test,expect}=require('@playwright/test');
const google='https://g.page/r/Ce8RDPaWkNhrEBM/review';
const copy={
 pl:{link:'⭐ DODAJ OPINIĘ W GOOGLE',save:'ZAPISZ OCENĘ',star:n=>'Ocena '+n+' na 5',thanks:'Dziękujemy za opinię. Twoje uwagi trafiły bezpośrednio do MATT TRANSPORT.',saved:'Dziękujemy — Twoja ocena jest już zapisana.'},
 en:{link:'⭐ LEAVE A GOOGLE REVIEW',save:'SAVE RATING',star:n=>'Rating '+n+' out of 5',thanks:'Thank you for your feedback. Your comments have been sent directly to MATT TRANSPORT.',saved:'Thank you — your rating has already been saved.'},
 de:{link:'⭐ GOOGLE-BEWERTUNG ABGEBEN',save:'BEWERTUNG SPEICHERN',star:n=>'Bewertung '+n+' von 5',thanks:'Vielen Dank für Ihr Feedback. Ihre Hinweise wurden direkt an MATT TRANSPORT übermittelt.',saved:'Vielen Dank — Ihre Bewertung wurde bereits gespeichert.'},
 cs:{link:'⭐ PŘIDAT RECENZI NA GOOGLE',save:'ULOŽIT HODNOCENÍ',star:n=>'Hodnocení '+n+' z 5',thanks:'Děkujeme za hodnocení. Vaše připomínky byly předány přímo MATT TRANSPORT.',saved:'Děkujeme — vaše hodnocení je již uloženo.'}
};
test('Google link visible before feedback, every rating, and reopening, and safe navigation',async({page,context},info)=>{
 const lang=info.project.metadata.bookingLocale,t=copy[lang];let review=null;const posts=[];
 const booking={id:'fixture',booking_number:'TEST-ONLY',customer_name:'Test User',customer_locale:lang,status:'completed'};
 await context.route('**/*',async route=>{
  const req=route.request(),u=new URL(req.url());
  if(req.url()===google)return route.fulfill({contentType:'text/html',body:'<h1>Local Google navigation fixture</h1>'});
  if(u.hostname!=='127.0.0.1')return route.abort();
  if(u.pathname==='/api/review/fixture-token'){
   if(req.method()==='GET')return route.fulfill({json:{booking,review,google_url:google}});
   const body=req.postDataJSON();posts.push(body);
   if(body.action==='google_click')return route.fulfill({json:{ok:true,google_url:google}});
   review={rating:body.rating,feedback:body.feedback};
   return route.fulfill({json:{review,google_url:google}});
  }
  if(u.pathname.startsWith('/api/'))return route.fulfill({status:404,json:{}});
  return route.continue();
 });
 await page.goto('/opinia/fixture-token');
 await expect(page.locator('html')).toHaveAttribute('lang',lang);
 const link=page.getByRole('link',{name:t.link,exact:true});
 await expect(link).toBeVisible();await expect(link).toHaveAttribute('href',google);
 await expect(page.getByRole('button',{name:t.save,exact:true})).toBeDisabled();
 const newPage=context.waitForEvent('page');await link.click();const popup=await newPage;
 await expect(popup.getByRole('heading',{name:'Local Google navigation fixture'})).toBeVisible();await popup.close();
 await expect.poll(()=>posts.length).toBe(1);expect(posts[0]).toEqual({action:'google_click'});
 expect(review).toBe(null);
 for(const rating of [1,2,3,4,5]){
  await page.getByRole('button',{name:t.star(rating),exact:true}).click();await expect(link).toBeVisible();
  await page.getByRole('button',{name:t.save,exact:true}).click();await expect(page.getByText(t.thanks,{exact:true})).toBeVisible();
  await expect(link).toHaveAttribute('href',google);expect(review.rating).toBe(rating);
  await page.reload();await expect(page.getByText(t.saved,{exact:true})).toBeVisible();await expect(link).toBeVisible();
 }
 expect(posts.filter(p=>p.rating).map(p=>p.rating)).toEqual([1,2,3,4,5]);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);
});
test('unfinished or missing booking does not expose review link',async({page,context})=>{
 await context.route('**/*',route=>{
  const u=new URL(route.request().url());if(u.hostname!=='127.0.0.1')return route.abort();
  if(u.pathname.startsWith('/api/review/'))return route.fulfill({status:409,json:{error:'Form fixture not available'}});
  if(u.pathname.startsWith('/api/'))return route.fulfill({status:404,json:{}});
  return route.continue();
 });
 await page.goto('/opinia/fixture-invalid');
 await expect(page.getByText('Form fixture not available')).toBeVisible();
 await expect(page.locator('a[href="'+google+'"]')).toHaveCount(0);
});
