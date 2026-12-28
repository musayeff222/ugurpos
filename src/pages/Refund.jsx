import { useMemo, useState } from "react";
import { useStore } from "../store/StoreContext";
import PageHeader from "../components/ui/PageHeader";
import { formatMoney, formatDateTime } from "../utils/format";
import { allocatedLines, refundCents } from "../../shared/ledger.js";

export default function Refund() {
  const { state, processRefund } = useStore();
  const [search,setSearch]=useState("");
  const [saleId,setSaleId]=useState("");
  const [qty,setQty]=useState({});
  const [note,setNote]=useState("");
  const [message,setMessage]=useState("");
  const [busy,setBusy]=useState(false);
  const returned=useMemo(()=>{
    const map=new Map();
    for (const s of state.sales) if (s.paymentType==="refund") {
      for(const line of s.items) if(line.originalLineId)
        map.set(line.originalLineId,(map.get(line.originalLineId)||0)+line.qty);
    }
    return map;
  },[state.sales]);
  const matches=useMemo(()=>{
    const q=search.trim().toLowerCase();
    const products=new Set(state.products.filter(p=>[p.barcode,p.stockCode,p.name].some(v=>v?.toLowerCase().includes(q))).map(p=>p.id));
    return state.sales.filter(s=>s.paymentType!=="refund" && s.items.some(i=>i.productId &&
      (returned.get(i.id)||0)<i.qty && (!q || s.code?.toLowerCase().includes(q) || products.has(i.productId))));
  },[search,state.sales,state.products,returned]);
  const sale=matches.find(s=>s.id===saleId);
  const lines=sale ? allocatedLines(sale).filter(line=>line.productId && (returned.get(line.id)||0)<line.qty) : [];
  const total=lines.reduce((sum,l)=>sum+refundCents(l,returned.get(l.id)||0,Number(qty[l.id]||0)),0)/100;
  const submit=async e=>{
    e.preventDefault();
    const items=lines.filter(l=>Number(qty[l.id])>0).map(l=>({lineId:l.id,qty:Number(qty[l.id])}));
    if(!items.length || busy) return;
    setBusy(true);
    try {
      await processRefund({saleId,items,note});
      setQty({}); setNote(""); setSaleId(""); setSearch("");
      setMessage("Qaytarma qeydə alındı. Stok yeniləndi.");
    } catch(err) { setMessage(err.message); }
    finally {setBusy(false);}
  };
  return <div>
    <PageHeader title="Məhsul qaytarma"/>
    {message && <div role="status" className="alert alert-info">{message}</div>}
    <form className="card" onSubmit={submit}>
      <div className="card-body form-stack">
        <label>Çek nömrəsi, barkod və ya məhsul adı
          <input className="form-control" value={search} onChange={e=>{setSearch(e.target.value);setSaleId("");setQty({});}}/>
        </label>
        <label>İlkin satış
          <select className="form-control" required value={saleId} onChange={e=>{setSaleId(e.target.value);setQty({});}}>
            <option value="">{matches.length?"Çeki seçin":"Uyğun satış yoxdur"}</option>
            {matches.slice(0,200).map(s=><option key={s.id} value={s.id}>{s.code} · {formatDateTime(s.createdAt)} · {formatMoney(s.total)}</option>)}
          </select>
        </label>
        {matches.length>200 && <small>İlk 200 nəticə göstərilir. Çek nömrəsi ilə axtarın.</small>}
        {lines.map(l=>{
          const max=l.qty-(returned.get(l.id)||0);
          return <label key={l.id}>{l.name} · qalan {max} · {formatMoney(l.amount/l.qty)} / vahid
            <input className="form-control" type="number" min="0" max={max} step="any" placeholder="Miqdar"
              value={qty[l.id]||""} onChange={e=>setQty({...qty,[l.id]:e.target.value})}/>
          </label>;
        })}
        <input className="form-control" placeholder="Qaytarma qeydi" value={note} onChange={e=>setNote(e.target.value)}/>
        <button className="btn btn-warning" disabled={busy || !lines.some(l=>Number(qty[l.id])>0)}>
          {sale?.paymentType==="open"?"Borcdan çıx":"İlkin ödəniş üsuluna qaytar"} · {formatMoney(total)}
        </button>
      </div>
    </form>
  </div>;
}
