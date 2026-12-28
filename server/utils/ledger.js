import {allocatedLines,cents,refundCents,pricePerUnit} from "../../shared/ledger.js";
import {getSaleWithItems,uid} from "../db/index.js";
import {productUsesRecipe,adjustRecipeStock} from "./ingredientStock.js";
import {refreshClosedDays} from "./businessDayClose.js";
import {getSalePaymentParts} from "./salePayments.js";

export function conflict(message) {
  throw Object.assign(new Error(message),{status:409});
}
const lock=db=>db.dialect==="mysql"?" FOR UPDATE":"";

export function adjustDebt(db,branchId,id,amount) {
  const row=db.prepare("SELECT debt,credit_limit FROM customers WHERE branch_id=? AND id=?"+lock(db)).get(branchId,id);
  if (!row) conflict("Müştəri tapılmadı");
  const next=cents(row.debt)+cents(amount);
  if(next<0) conflict("Borc artıq ödənilib. Əvvəl ödənişi uzlaşdırın.");
  if(amount>0 && row.credit_limit>0 && next>cents(row.credit_limit)) conflict("Kredit limiti aşılır");
  db.prepare("UPDATE customers SET debt=? WHERE branch_id=? AND id=?").run(next/100,branchId,id);
}

function checkPayments(db,row) {
  if(row.payment_type!=="open") return;
  const paid=db.prepare("SELECT id FROM customer_payments WHERE customer_id=? AND branch_id=? AND created_at>=? LIMIT 1"+lock(db)).get(row.customer_id,row.branch_id,row.created_at);
  if(paid) conflict("Bu satışdan sonra borc ödənişi var. Əvvəl ödənişi uzlaşdırın.");
}
export function lockOriginal(db,branchId,sale) {
  const row=db.prepare("SELECT * FROM sales WHERE id=? AND branch_id=?"+lock(db)).get(sale.id,branchId);
  if(!row || row.payment_type!==sale.payment_type) conflict("Satış dəyişib. Yeniləyin.");
  if(db.prepare("SELECT id FROM sales WHERE original_sale_id=? LIMIT 1"+lock(db)).get(row.id))
    conflict("Qaytarılmış satış dəyişdirilə bilməz");
  checkPayments(db,row);
}

export function recordRefund(db,branchId,body,staff,code) {
  const {saleId,items}=body;
  if(typeof saleId!=="string"||!Array.isArray(items)||!items.length||items.length>500) conflict("İlkin çeki və məhsulu seçin");
  const row=db.prepare("SELECT * FROM sales WHERE id=? AND branch_id=?"+lock(db)).get(saleId,branchId);
  if(!row||row.payment_type==="refund") conflict("Satış tapılmadı");
  checkPayments(db,row);
  const lines=allocatedLines(getSaleWithItems(db,saleId));
  const used=new Set();
  let amount=0;
  const returns=items.map(item=>{
    const line=lines.find(l=>l.id===item?.lineId);
    if(!line?.productId||used.has(line.id)||!Number.isFinite(item.qty)||item.qty<0.000001) conflict("Qaytarma sətri düzgün deyil");
    used.add(line.id);
    const prev=Number(db.prepare("SELECT SUM(qty) AS qty FROM sale_items WHERE original_line_id=?").get(line.id).qty||0);
    if(prev+item.qty>line.qty+1e-9) conflict("Miqdar qalan satışdan çoxdur");
    const value=refundCents(line,prev,item.qty);
    amount+=value;
    return {...line,qty:item.qty,value};
  });
  const prior=db.prepare("SELECT COALESCE(SUM(total),0) AS t,COALESCE(SUM(cash_amount),0) AS cash FROM sales WHERE original_sale_id=?").get(saleId);
  const cumulative=amount-cents(prior.t);
  if(amount<0||cumulative>cents(row.total)) conflict("Çek məbləği aşılır");
  const parts=getSalePaymentParts(row);
  const cash=cents(row.total)?Math.round(cumulative*cents(parts.cash)/cents(row.total))+cents(prior.cash):0;
  const card=["pos","partial"].includes(row.payment_type)?amount-cash:0;
  if(row.payment_type==="open") adjustDebt(db,branchId,row.customer_id,-amount/100);
  const id=uid("sale"),now=new Date().toISOString();
  db.prepare(`INSERT INTO sales (id,code,created_at,payment_type,customer_id,staff_name,note,total,branch_id,original_sale_id,cash_amount,pos_amount)
    VALUES (?,?,?,'refund',?,?,?,?,?,?,?,?)`).run(id,code,now,row.customer_id||null,staff,String(body.note||"Qaytarma").slice(0,2000),-amount/100,branchId,saleId,-cash/100,-card/100);
  for(const line of returns) {
    if(!productUsesRecipe(db,branchId,line.productId)&&!db.prepare("UPDATE products SET stock=stock+? WHERE branch_id=? AND id=?").run(line.qty,branchId,line.productId).changes)
      conflict("Məhsul tapılmadı");
    adjustRecipeStock(db,branchId,line.productId,line.qty,"restore");
    db.prepare("INSERT INTO sale_items (id,sale_id,product_id,name,qty,price,original_line_id,unit_cost) VALUES (?,?,?,?,?,?,?,?)")
      .run(uid("line"),id,line.productId,line.name,line.qty,-line.value/100/line.qty,line.id,line.unitCost);
  }
  refreshClosedDays(db,branchId,now);
  return id;
}

export function finishOrder(db,order,items,type) {
  if(!["cash","pos"].includes(type)) conflict("Ödəniş növünü seçin");
  const total=cents(order.total)/100,id=uid("sale"),now=new Date().toISOString();
  db.prepare(`INSERT INTO sales (id,code,created_at,payment_type,staff_name,note,total,branch_id,paid_amount,cash_amount,pos_amount)
    VALUES (?,?,?,?,'QR',?,?,?,?,?,?)`).run(id,order.code,now,type,"QR "+order.id,total,order.branch_id,total,type==="cash"?total:0,type==="pos"?total:0);
  for(const item of items) {
    const p=db.prepare("SELECT buy_price,unit FROM products WHERE id=? AND branch_id=?").get(item.product_id,order.branch_id);
    db.prepare("INSERT INTO sale_items (id,sale_id,product_id,name,qty,price,note,unit_cost) VALUES (?,?,?,?,?,?,?,?)")
      .run(uid("line"),id,item.product_id,item.name,item.qty,item.price,item.note||"",pricePerUnit(p?.buy_price,p?.unit));
  }
  refreshClosedDays(db,order.branch_id,now);
}
