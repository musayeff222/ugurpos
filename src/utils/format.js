export function uid(prefix = "id") {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

let displayCurrency = "AZN";

export function setDisplayCurrency(code) {
  displayCurrency = code === "TL" ? "TL" : "AZN";
}

export function getDisplayCurrency() {
  return displayCurrency;
}

export function formatMoney(value) {
  const num = Number(value) || 0;
  const formatted = num.toLocaleString(displayCurrency === "TL" ? "tr-TR" : "az-AZ", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  return displayCurrency === "TL" ? `₺ ${formatted}` : `${formatted} ₼`;
}

export function formatDate(date = new Date(), lang = "tr") {
  const d = date instanceof Date ? date : new Date(date);
  return d.toLocaleDateString(lang === "az" ? "az-AZ" : "tr-TR");
}

export function formatDateTime(date = new Date(), lang = "tr") {
  const d = date instanceof Date ? date : new Date(date);
  const locales = { az: "az-AZ", tr: "tr-TR", ru: "ru-RU", en: "en-GB" };
  return d.toLocaleString(locales[lang] || "tr-TR");
}

export function todayISO(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function generateSaleCode() {
  const now = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  return `S${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
}

export function calcLineTotal(qty, price, discount = 0) {
  const subtotal = qty * price;
  return Math.max(0, subtotal - discount);
}

export function calcCartTotal(items, cartDiscount = 0, cartDiscountType = "TL") {
  const subtotal = items.reduce((sum, item) => sum + calcLineTotal(item.qty, item.price, item.discount || 0), 0);
  if (cartDiscountType === "Yüzde") {
    return Math.round((Math.max(0, subtotal * (1 - cartDiscount / 100)) + Number.EPSILON) * 100) / 100;
  }
  return Math.round((Math.max(0, subtotal - cartDiscount) + Number.EPSILON) * 100) / 100;
}

export function isSameDay(a, b) {
  return a.slice(0, 10) === b.slice(0, 10);
}

export function downloadCsv(filename, rows) {
  const csv = rows.map((row) => row.map((cell) => `"${String(cell ?? "").replace(/"/g, '""')}"`).join(",")).join("\n");
  const blob = new Blob(["\uFEFF" + csv], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}
