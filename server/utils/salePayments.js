export function getSalePaymentParts(sale) {
  const total = Number(sale?.total ?? 0);
  const type = sale?.paymentType || sale?.payment_type || "";
  const cashStored = Number(sale?.cashAmount ?? sale?.cash_amount);
  const posStored = Number(sale?.posAmount ?? sale?.pos_amount);

  if (type === "refund") return { cash: cashStored || 0, pos: posStored || 0 };
  if (type === "partial" || (cashStored > 0 && posStored > 0)) {
    return { cash: cashStored, pos: posStored };
  }
  if (type === "cash") return { cash: total, pos: 0 };
  if (type === "pos") return { cash: 0, pos: total };
  return { cash: 0, pos: 0 };
}

export function groupOtherPaymentTotals(sales) {
  const map = new Map();
  (sales || []).forEach((sale) => {
    const saleType = sale?.paymentType || sale?.payment_type || "";
    if (saleType !== "other") return;
    const name = sale.paymentMethodName || sale.payment_method_name || "Diğer";
    const prev = map.get(name) || { name, count: 0, total: 0 };
    prev.count += 1;
    prev.total += Number(sale.total || 0);
    map.set(name, prev);
  });
  return [...map.values()];
}

export { resolvePaymentAmounts } from "../../shared/payments.js";
