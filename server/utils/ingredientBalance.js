import { createHash } from "node:crypto";

export function normName(value) {
  return String(value || "").trim().toLocaleLowerCase("tr-TR")
    .replace(/ı/g, "i").replace(/i̇/g, "i").replace(/\s+/g, " ");
}

// One inventory-only row per branch and normalized ingredient, even on concurrent checkouts.
export function balanceId(branchId,name) {
  return "raw_" + createHash("sha256").update(JSON.stringify([branchId,normName(name)])).digest("hex").slice(0,56);
}

export function openIngredientBalance(db,branchId,name) {
  if (!normName(name)) return null;
  const branch=db.prepare("SELECT allow_negative_stock FROM branches WHERE id=?"+
    (db.dialect==="mysql"?" FOR UPDATE":"")).get(branchId);
  if (Number(branch?.allow_negative_stock)!==1) return null;
  const id=balanceId(branchId,name);
  const duplicate=db.dialect==="mysql"?"ON DUPLICATE KEY UPDATE id=id":"ON CONFLICT(id) DO NOTHING";
  db.prepare(`INSERT INTO products (id,barcode,name,unit,stock,on_sale_page,active,branch_id)
    VALUES (?,?,?,'qram',0,0,0,?) ${duplicate}`).run(id,id,name,branchId);
  return {id};
}
