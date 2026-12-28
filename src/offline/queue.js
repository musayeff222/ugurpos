import { stockRequirements } from "./stock.js";
import { offlineGet, offlineSet } from "./storage.js";
const STORAGE_KEY = "ugurpos_sync_queue_v1";
const listeners = new Set();

function read(strict=false) {
  try {
    const raw=offlineGet(STORAGE_KEY);
    const list=raw==null ? [] : JSON.parse(raw);
    if (!Array.isArray(list)) throw new Error("invalid queue");
    return list;
  } catch {
    if (strict) throw new Error("Oflayn növbəni oxumaq olmur. Əməliyyat saxlanmadı.");
    return [];
  }
}

function write(list) {
  offlineSet(STORAGE_KEY, JSON.stringify(list));
  listeners.forEach((fn) => {
    try {
      fn(list);
    } catch {
      /* ignore */
    }
  });
}

export function subscribeQueue(fn) {
  listeners.add(fn);
  fn(read());
  return () => listeners.delete(fn);
}

export function getQueue() {
  return read();
}

export function getQueueCount(branchId) {
  return read().filter(row => branchId && row.branchId === branchId).length;
}

export function enqueueItem(item) {
  if (!item.branchId) throw new Error("Oflayn əməliyyatın filialı məlum deyil");
  const list = read(true);
  if (list.some((row) => row.id === item.id)) return list;
  const next = [...list, { ...item, tries: 0, lastError: "", queuedAt: item.queuedAt || new Date().toISOString() }];
  write(next);
  return next;
}

export function removeQueueItem(id) {
  write(read(true).filter((row) => row.id !== id));
}

export function updateQueueItem(id, patch) {
  write(read(true).map((row) => (row.id === id ? { ...row, ...patch } : row)));
}

export function mergeQueueIntoState(state, branchId) {
  const queue = read().filter(item => branchId && item.branchId === branchId);
  if (!queue.length) return state;

  const customers=(state.customers||[]).map(c=>({...c}));
  const sales = [...(state.sales || [])];
  const cashWithdrawals = [...(state.cashWithdrawals || [])];
  const expense = [...(state.expense || [])];
  const products = (state.products || []).map((p) => ({ ...p }));

  queue.forEach((item) => {
    if (item.type === "sale") {
      const sale = item.local;
      if (!sale) return;
      if (sales.some((s) => s.id === sale.id || s.clientSaleId === sale.clientSaleId)) return;
      sales.unshift(sale);
      const customer=customers.find(c=>c.id===sale.customerId);
      if (customer && sale.paymentType==="open") customer.debt=Math.round((Number(customer.debt||0)+sale.total)*100)/100;
      if (sale.paymentType !== "refund") {
        for (const [product, qty] of stockRequirements(products, sale.items || [], false)) {
          product.stock = Math.max(0, Number(product.stock || 0) - qty);
        }
      }
    } else if (item.type === "cash-withdrawal") {
      const row = item.local;
      if (!row) return;
      if (cashWithdrawals.some((w) => w.id === row.id || w.clientId === row.clientId)) return;
      cashWithdrawals.unshift(row);
    } else if (item.type === "expense") {
      const row = item.local;
      if (!row) return;
      if (expense.some((e) => e.id === row.id || e.clientId === row.clientId)) return;
      expense.unshift(row);
    }
  });

  return { ...state, products, customers, sales, cashWithdrawals, expense };
}
