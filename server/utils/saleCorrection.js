import { createHash } from "node:crypto";
import { getSaleWithItems, uid } from "../db/index.js";
import { cents, pricePerUnit, validAmount } from "../../shared/ledger.js";
import { resolvePaymentAmounts } from "../../shared/payments.js";
import { adjustDebt, conflict, lockOriginal } from "./ledger.js";
import { finiteNumber, saleTotals } from "./saleValidation.js";
import { prepareStockDeduction, productUsesRecipe, adjustRecipeStock } from "./ingredientStock.js";
import { refreshClosedDays } from "./businessDayClose.js";
import { logActivity } from "./activityLog.js";

export function saleRevision(sale) {
  const items = [...sale.items].sort((a,b)=>a.id.localeCompare(b.id));
  return createHash("sha256").update(JSON.stringify({...sale,items})).digest("hex");
}

function correctedLines(db, branchId, before, items) {
  if (!Array.isArray(items) || !items.length || items.length>500) conflict("Ən azı bir satış sətri saxlayın.");
  const old = new Map(before.items.map(line=>[line.id,line]));
  const find = db.prepare("SELECT * FROM products WHERE branch_id=? AND id=? AND active=1");
  return items.map(line=>{
    const qty = finiteNumber(line?.qty,"Miqdar",{min:0.000001});
    const prev = old.get(line.id);
    if (line.id && !prev) conflict("Çek sətri uyğun deyil.");
    if (prev) old.delete(prev.id);
    if (prev && prev.productId===line.productId) {
      if (!prev.productId && qty!==prev.qty) conflict("Sərbəst məbləğin miqdarı dəyişmir.");
      if (prev.discount>qty*prev.price) conflict("Sətir endirimi məbləğdən çoxdur.");
      return {...prev,qty,discount:Number(prev.discount||0)};
    }
    const p = typeof line.productId==="string" && find.get(branchId,line.productId);
    if (!p) conflict("Məhsul bu filialda aktiv deyil.");
    const price=pricePerUnit(p.price1,p.unit);
    if (price!==line.price) conflict("Məhsulun qiyməti dəyişib. Siyahını yeniləyin.");
    return {id:uid("line"),productId:p.id,name:p.name,qty,price,unitCost:pricePerUnit(p.buy_price,p.unit),discount:0,note:""};
  });
}

// Restore reductions first so replacements can use the same ingredients.
function reconcileStock(db,branchId,previous,next) {
  const changes = new Map();
  for (const [lines,sign] of [[previous,-1],[next,1]]) {
    for (const line of lines) if(line.productId) {
      changes.set(line.productId,(changes.get(line.productId)||0)+sign*line.qty);
    }
  }
  const restore=db.prepare("UPDATE products SET stock=stock+? WHERE id=? AND branch_id=?");
  const deduct=prepareStockDeduction(db);
  for(const [productId,change] of [...changes].sort((a,b)=>a[1]-b[1])) {
    const qty=Math.abs(change);
    if(qty<1e-9) continue;
    const product=db.prepare("SELECT active,name FROM products WHERE id=? AND branch_id=?").get(productId,branchId);
    if(!product || (change>0 && !product.active)) conflict("Filialda məhsul tapılmadı və ya deaktivdir.");
    if(!productUsesRecipe(db,branchId,productId)) {
      const result=change<0 ? restore.run(qty,productId,branchId) : deduct.run(qty,productId,branchId,qty);
      if(!result.changes) conflict("Stok kifayət deyil: "+product.name);
    }
    adjustRecipeStock(db,branchId,productId,qty,change<0?"restore":"deduct");
  }
}

function describe(sale) {
  const payment={cash:"Nağd",pos:"Kart",partial:"Qarışıq",open:"Nisyə",other:sale.paymentMethodName||"Digər"};
  const split=sale.paymentType==="partial" ? " (nağd "+sale.cashAmount+", kart "+sale.posAmount+")" : "";
  return payment[sale.paymentType]+split+" · "+Number(sale.total).toFixed(2)+" · "+
    sale.items.map(i=>i.name+" × "+i.qty+" @ "+i.price+(i.discount?" − "+i.discount:"")).join(", ");
}

export function correctSale(db,branch,user,id,body) {
  const reason=typeof body?.reason==="string"?body.reason.trim():"";
  if(!reason || reason.length>500) conflict("Düzəliş səbəbini yazın (maksimum 500 simvol).");
  return db.transaction(()=>{
    const row=db.prepare("SELECT * FROM sales WHERE id=? AND branch_id=?"+(db.dialect==="mysql"?" FOR UPDATE":"")).get(id,branch.id);
    if(!row || row.payment_type==="refund") conflict("Bu çeki dəyişmək olmur.");
    lockOriginal(db,branch.id,row);
    const before=getSaleWithItems(db,id);
    if(body.revision!==saleRevision(before)) conflict("Satış dəyişib. Səhifəni yeniləyin.");
    const type=body.paymentType;
    if(!["cash","pos","partial"].includes(type) && !(["open","other"].includes(type)&&type===before.paymentType))
      conflict("Ödəniş üsulu düzgün deyil.");
    const lines=correctedLines(db,branch.id,before,body.items);
    const changed=lines.length!==before.items.length || lines.some(i=>!before.items.some(old=>old.id===i.id && old.qty===i.qty));
    const total=changed ? saleTotals(lines,before.discount||0,before.discountType||"AZN").subtotal : Number(before.total);
    if(!Number.isFinite(total)||total<0||total>1e9) conflict("Yekun məbləğ düzgün deyil.");
    if(type==="partial" && (!validAmount(body.cashAmount)||!validAmount(body.posAmount))) conflict("Hər iki ödəniş məbləğini daxil edin.");
    const parts=resolvePaymentAmounts(type,total,body.cashAmount,body.posAmount);
    if(!changed && type===before.paymentType && (type!=="partial" || (parts.cash===before.cashAmount && parts.pos===before.posAmount)))
      conflict("Dəyişiklik edilməyib.");
    if(changed) {
      reconcileStock(db,branch.id,before.items,lines);
      db.prepare("DELETE FROM sale_items WHERE sale_id=?").run(id);
      const insert=db.prepare("INSERT INTO sale_items (id,sale_id,product_id,name,qty,price,discount,note,unit_cost) VALUES (?,?,?,?,?,?,?,?,?)");
      for(const l of lines) insert.run(l.id,id,l.productId,l.name,l.qty,l.price,l.discount,l.note,l.unitCost);
    }
    if(before.paymentType==="open") {
      const delta=(type==="open"?cents(total):0)-cents(before.total);
      if(delta) adjustDebt(db,branch.id,before.customerId,delta/100);
    }
    db.prepare(`UPDATE sales SET total=?,payment_type=?,cash_amount=?,pos_amount=?,paid_amount=?,
      payment_method_id=?,payment_method_name=? WHERE id=? AND branch_id=?`).run(
      total,type,parts.cash,parts.pos,type==="open"?0:total,type==="other"?before.paymentMethodId:null,
      type==="other"?before.paymentMethodName:null,id,branch.id);
    refreshClosedDays(db,branch.id,row.created_at);
    const after=getSaleWithItems(db,id);
    const detail=reason+"\nƏvvəl — "+describe(before)+"\nSonra — "+describe(after);
    if(Buffer.byteLength(detail)>65000) conflict("Çek düzəliş tarixçəsi üçün çox böyükdür.");
    logActivity(db,{firmId:user.firmId,branchId:branch.id,branchName:branch.name,type:"sale_edit",refId:id,
      title:before.code+" · "+user.email+" ("+user.id+")",detail});
    return after;
  })();
}
