// Cumulative rounding keeps split lines and successive refunds at the receipt total.
export const cents = value => Math.round((Number(value)+Number.EPSILON)*100);
export function allocatedLines(sale) {
  const lines = [...sale.items].sort((a,b)=>a.id<b.id?-1:a.id>b.id?1:0);
  const weights = lines.map(i=>Math.abs(i.qty*i.price-(Number(i.discount)||0)));
  const gross=weights.reduce((sum,v)=>sum+v,0);
  let sum=0,previous=0;
  return lines.map((item,index)=>{
    sum+=weights[index];
    const cumulative=gross ? Math.round(cents(sale.total)*sum/gross) : 0;
    const amount=(cumulative-previous)/100;
    previous=cumulative;
    return {...item,amount,signedQty:sale.paymentType==="refund"?-item.qty:item.qty};
  });
}
export function refundCents(line,returned,qty) {
  const portion=q=>Math.round(cents(line.amount)*q/line.qty);
  return portion(returned+qty)-portion(returned);
}
export const isGram=unit=>/gram|qram|^(g|gr)$/i.test(String(unit||"").trim());
export const pricePerUnit=(price,unit)=>Number(price||0)/(isGram(unit)?1000:1);
export const validStock=v=>["string","number"].includes(typeof v)&&String(v).trim()!==""&&Number.isFinite(+v)&&+v>=0&&+v<=1e9;
export const validAmount=v=>validStock(v)&&+v>0&&Math.abs(+v*100-cents(v))<1e-6;
