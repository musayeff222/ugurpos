export function resolvePaymentAmounts(paymentType, total, cashAmount, posAmount) {
  const amount = Number(total);
  if (!Number.isFinite(amount) || amount < 0) throw new Error("Məbləğ düzgün deyil");
  if (paymentType === "partial") {
    const cash = Number(cashAmount ?? 0);
    const pos = Number(posAmount ?? 0);
    if (!Number.isFinite(cash) || !Number.isFinite(pos) || cash < 0 || pos < 0) throw new Error("Ödəniş məbləği düzgün deyil");
    if (cash <= 0 && pos <= 0) {
      throw new Error("Nakit və ya kart məbləği daxil edin");
    }
    if ([cash, pos].some(n => Math.abs(n * 100 - Math.round(n * 100)) > 1e-7) ||
        Math.round(cash * 100) + Math.round(pos * 100) !== Math.round(amount * 100)) {
      throw new Error("Nakit + kart məbləği toplam satışa bərabər olmalıdır");
    }
    return { cash, pos };
  }
  if (paymentType === "cash") return { cash: amount, pos: 0 };
  if (paymentType === "pos") return { cash: 0, pos: amount };
  return { cash: 0, pos: 0 };
}

export function cashTendered(value, total) {
  const paid = Number(value);
  if (!["number","string"].includes(typeof value) || !String(value).trim() ||
      !Number.isFinite(paid) || paid < total || paid > 1e9 ||
      Math.abs(paid * 100 - Math.round(paid * 100)) > 1e-7) {
    throw new Error("Ödənilən nağd məbləğ satış məbləğindən az ola bilməz. Qəpiyi yoxlayın.");
  }
  return paid;
}
