export function tooSoon(when:Date,now=Date.now()){
  return when.getTime()-now < 6*3600000;
}
