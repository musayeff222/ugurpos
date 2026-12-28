export const roundMoney = (value) => Math.round((value + Number.EPSILON) * 100) / 100;
export function finiteNumber(value, label, { min = 0, max = 1e9 } = {}) {
  if (value === null || value === "" || typeof value === "boolean" ||
      !["number", "string"].includes(typeof value)) throw new Error(`${label} düzgün deyil`);
  const n = Number(value);
  if (!Number.isFinite(n) || n < min || n > max) throw new Error(`${label} düzgün deyil`);
  return n;
}
function gram(unit) {
  const u = String(unit || "").toLowerCase();
  return u.includes("qram") || u.includes("gram") || u === "g" || u === "gr";
}
export function validateSaleLines(db, branchId, lines, { refund = false } = {}) {
  if (!Array.isArray(lines) || !lines.length || lines.length > 500) throw new Error("Satış sətirləri düzgün deyil");
  const lookup = db.prepare("SELECT * FROM products WHERE id = ? AND branch_id = ? AND active = 1");
  return lines.map(line => {
    if (!line || typeof line !== "object") throw new Error("Məhsul düzgün deyil");
    const qty = finiteNumber(line.qty, "Miqdar", { min: 0.000001 });
    let price = finiteNumber(line.price, "Qiymət");
    let name, unitCost=0;
    if (line.productId) {
      const p = lookup.get(line.productId, branchId);
      if (!p) throw new Error("Məhsul bu filialda aktiv deyil");
      const factor = gram(p.unit) ? 1000 : 1;
      const allowed = [Number(p.price1) / factor, Number(p.price2) / factor];
      if (!allowed.some(v => Number.isFinite(v) && Math.abs(price - v) < 0.000001)) {
        throw new Error("Məhsulun qiyməti dəyişib; satış sətirini yeniləyin");
      }
      price = allowed.find(v => Math.abs(price - v) < 0.000001);
      name = p.name;
      unitCost = Number(p.buy_price || 0) / factor;
    } else {
      if (refund) throw new Error("Qaytarılma üçün məhsul seçilməlidir");
      name = "Muhtelif Tutar";
      if (qty !== 1) throw new Error("Sərbəst məbləğin miqdarı 1 olmalıdır");
    }
    const discount = refund ? 0 : finiteNumber(line.discount ?? 0, "Endirim", { max: qty * price });
    return { unitCost, productId: line.productId || null, qty, price, name, discount, note: String(line.note || "").slice(0, 2000) };
  });
}
export function saleTotals(items, discount = 0, discountType = "AZN") {
  if (!["AZN", "TL", "Yüzde"].includes(discountType)) throw new Error("Endirim növü düzgün deyil");
  const gross = items.reduce((sum, line) => sum + line.qty * line.price - line.discount, 0);
  const disc = finiteNumber(discount, "Endirim", { max: discountType === "Yüzde" ? 100 : gross });
  return { subtotal: roundMoney(discountType === "Yüzde" ? gross * (1 - disc / 100) : gross - disc), disc };
}
