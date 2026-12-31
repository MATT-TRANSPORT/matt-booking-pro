export function clubPrice(total:number, vat:number, enabled:boolean) {
  if (!enabled) return {total, vat, discount:0};
  const gross = Math.round(total*100);
  const net = gross - Math.round(vat*100);
  const reduced = Math.round(net*0.96);
  const tax = vat > 0 ? Math.round(reduced*0.08) : 0;
  return {total:(reduced+tax)/100, vat:tax/100, discount:(gross-reduced-tax)/100};
}

export function clubQuote<T extends {totalPrice:number;vatPrice:number}>(quote:T, enabled:boolean) {
  if (!enabled) return quote;
  const price = clubPrice(quote.totalPrice,quote.vatPrice,true);
  return {...quote,totalPrice:price.total,vatPrice:price.vat};
}