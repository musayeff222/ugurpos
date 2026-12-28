import { useState } from "react";
import Modal from "../../components/ui/Modal";
import { api } from "../../api/client";
import { formatMoney } from "../../utils/format";
import { cents, isGram, pricePerUnit, validAmount } from "../../../shared/ledger.js";

const names = { cash:"Nağd", pos:"Kart / POS", partial:"Nağd + kart", open:"Nisyə", other:"Digər" };
const amount = line => line.qty * line.price - (line.discount || 0);

function Summary({ title, data }) {
  return <section>
    <strong>{title} · {formatMoney(data.total)}</strong>
    <div>{data.paymentType==="other" ? data.paymentMethodName : names[data.paymentType]}</div>
    {data.paymentType==="partial" && <small>Nağd {formatMoney(data.cashAmount)} · Kart {formatMoney(data.posAmount)}</small>}
    {data.items.map((line,i)=><div key={i}>{line.name} × {line.qty} · {formatMoney(amount(line))}</div>)}
  </section>;
}

export default function SaleEditor({ sale, products, branchId, onClose, onSaved }) {
  const [items,setItems] = useState(sale.items);
  const [paymentType,setType] = useState(sale.paymentType);
  const [cash,setCash] = useState(sale.paymentType==="partial" ? sale.cashAmount : "");
  const [reason,setReason] = useState("");
  const [review,setReview] = useState(false);
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState("");
  const catalog = products.filter(p=>p.active);
  const originals = new Map(sale.items.map(i=>[i.id,i]));
  const changed = items.length!==sale.items.length || items.some(i=>{
    const prev=originals.get(i.id);
    return !prev || prev.productId!==i.productId || prev.qty!==Number(i.qty);
  });
  const gross = items.reduce((sum,line)=>sum+amount(line),0);
  const discount = Number(sale.discount||0);
  const total = changed ? cents(sale.discountType==="Yüzde" ? gross*(1-discount/100) : gross-discount)/100 : sale.total;
  const pos = (cents(total)-cents(cash))/100;
  const draft = {items,total,paymentType,cashAmount:Number(cash),posAmount:pos,reason:reason.trim(),
    revision:sale.revision,paymentMethodName:sale.paymentMethodName};

  function choose(id,index) {
    const product=catalog.find(p=>p.id===id);
    if(!product) return;
    const original=originals.get(items[index]?.id);
    const line=original?.productId===id ? original : {id:original?.id,productId:id,name:product.name,
      qty:1,price:pricePerUnit(product.price1,product.unit),discount:0};
    setItems(index==null ? [...items,line] : items.map((item,i)=>i===index?line:item));
  }
  async function submit() {
    setError("");
    if(!items.length || items.some(i=>!(Number(i.qty)>0) || amount(i)<0) || total<0)
      return setError("Məhsul, miqdar və endirimi yoxlayın.");
    if(paymentType==="partial" && (!validAmount(cash)||!validAmount(pos)))
      return setError("Nağd və kart payları sıfırdan böyük olmalıdır.");
    if(!changed && paymentType===sale.paymentType && (paymentType!=="partial" || Number(cash)===sale.cashAmount))
      return setError("Dəyişiklik edilməyib.");
    if(!draft.reason) return setError("Düzəliş səbəbini yazın.");
    if(!review) return setReview(true);
    setBusy(true);
    try {
      await api.correctSale(branchId,sale.id,draft);
    } catch(e) {
      setBusy(false);
      setError(e.message);
      return;
    }
    onSaved();
  }
  const options=catalog.map(p=><option key={p.id} value={p.id}>{p.name}</option>);
  return <Modal open title="Satışa düzəliş" size="lg" closable={!busy} onClose={onClose}
    footer={<>
      <button className="btn" disabled={busy} onClick={()=>review?setReview(false):onClose()}>{review?"Geri":"Ləğv et"}</button>
      <button className="btn btn-primary" disabled={busy} onClick={submit}>{busy?"Saxlanılır…":review?"Təsdiqlə və saxla":"Yoxla"}</button>
    </>}>
    <div className="sale-editor">
      <strong>{sale.code} · {sale.staffName}</strong>
      {review ? <>
        <Summary title="Əvvəl" data={sale}/>
        <Summary title="Sonra" data={draft}/>
        <div>{reason}</div>
        <small>Düzəliş UgurPOS qeydlərini yeniləyir. Bank terminalında əməliyyat aparılmır.</small>
      </> : <>
        <label>Ödəniş üsulu
          <select value={paymentType} onChange={e=>setType(e.target.value)}>
            {Object.entries(names).filter(([k])=>["cash","pos","partial",sale.paymentType].includes(k))
              .map(([k,v])=><option key={k} value={k}>{k==="other"?sale.paymentMethodName:v}</option>)}
          </select>
        </label>
        {paymentType==="partial" && <section>
          <label>Nağd (₼)<input type="number" inputMode="decimal" step="0.01" value={cash} onChange={e=>setCash(e.target.value)}/></label>
          <label>Kart (₼)<input type="number" inputMode="decimal" step="0.01" value={pos} onChange={e=>setCash((cents(total)-cents(e.target.value))/100)}/></label>
        </section>}
        {items.map((line,index)=>{
          const p=products.find(x=>x.id===line.productId);
          return <section key={line.id||index}>
            <select aria-label={"Məhsul "+(index+1)} value={line.productId||""} onChange={e=>choose(e.target.value,index)}>
              {!p?.active && <option value={line.productId||""}>{line.name}</option>}
              {options}
            </select>
            <label>Miqdar {isGram(p?.unit)?"(qram)":p?.unit}
              <input type="number" min="0.000001" step="any" inputMode="decimal" disabled={!line.productId} value={line.qty}
                onChange={e=>setItems(items.map((item,i)=>i===index?{...item,qty:e.target.value}:item))}/>
            </label>
            <div><b>{formatMoney(amount(line))}</b>{" "}
              <button className="btn btn-sm" onClick={()=>setItems(items.filter((_,i)=>index!==i))}>Çıxar</button>
            </div>
          </section>;
        })}
        <select aria-label="Məhsul əlavə et" value="" onChange={e=>choose(e.target.value)}>
          <option value="">+ Məhsul əlavə et</option>{options}
        </select>
        {discount>0 && <small>Endirim {discount} {sale.discountType==="Yüzde"?"%":"₼"}</small>}
        <strong>Yekun {formatMoney(total)}</strong>
        <label>Düzəliş səbəbi<textarea rows={2} maxLength={500} value={reason} onChange={e=>setReason(e.target.value)}/></label>
      </>}
      {error && <div role="alert">{error}</div>}
    </div>
  </Modal>;
}
