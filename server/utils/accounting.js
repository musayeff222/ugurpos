import { uid } from "../db/index.js";
import { sql as SQL } from "../db/dialect.js";
import { localDateISO } from "./businessHours.js";
import { getSalePaymentParts } from "./salePayments.js";
import { listFranchiseDebts } from "./eleman.js";

const PAYMENTS = new Set(["borc", "nagd", "kart"]);

function num(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

function roundMoney(value) {
  return Math.round(num(value) * 100) / 100;
}

function textEq(db, left, right) {
  if (db.dialect !== "mysql") return `${left} = ${right}`;
  return `${left} COLLATE utf8mb4_unicode_ci = ${right} COLLATE utf8mb4_unicode_ci`;
}

export function ensureAccountKassas(db, firmId) {
  const existing = db.prepare("SELECT id FROM account_kassas WHERE firm_id = ? LIMIT 1").get(firmId);
  if (existing) return;
  const insert = db.prepare(
    "INSERT INTO account_kassas (id, firm_id, name, kind) VALUES (?, ?, ?, ?)"
  );
  insert.run(uid("kassa"), firmId, "Nakit kasa", "nakit");
  insert.run(uid("kassa"), firmId, "Banka kasa", "banka");
}

function kassaBalances(db, firmId) {
  const kassas = db
    .prepare("SELECT id, name, kind FROM account_kassas WHERE firm_id = ? ORDER BY created_at, name")
    .all(firmId);
  return kassas.map((kassa) => {
    const inn = num(
      db
        .prepare(
          "SELECT COALESCE(SUM(amount), 0) AS t FROM account_movements WHERE kassa_id = ? AND direction = 'in'"
        )
        .get(kassa.id)?.t
    );
    const out = num(
      db
        .prepare(
          "SELECT COALESCE(SUM(amount), 0) AS t FROM account_movements WHERE kassa_id = ? AND direction = 'out'"
        )
        .get(kassa.id)?.t
    );
    return { ...kassa, balance: roundMoney(inn - out) };
  });
}

function recentMovements(db, firmId) {
  return db
    .prepare(
      `SELECT id, kassa_id AS kassaId, direction, amount, kind, note, created_at AS createdAt
       FROM account_movements
       WHERE firm_id = ?
       ORDER BY created_at DESC
       LIMIT 80`
    )
    .all(firmId)
    .map((row) => ({ ...row, amount: num(row.amount) }));
}

function wholesalerDebts(db, firmId) {
  const people = db
    .prepare(
      `SELECT w.id, w.name, w.phone, w.note, w.created_at AS createdAt,
              (SELECT COALESCE(SUM(total), 0) FROM account_purchases p
                WHERE p.firm_id = w.firm_id AND p.wholesaler_id = w.id AND p.payment_type = 'borc') AS debtBought,
              (SELECT COALESCE(SUM(amount), 0) FROM account_movements m
                WHERE m.firm_id = w.firm_id AND m.kind = 'debt' AND m.ref_id = w.id) AS debtPaid,
              (SELECT COUNT(*) FROM account_purchases p WHERE p.firm_id = w.firm_id AND p.wholesaler_id = w.id) AS purchaseCount,
              (SELECT COALESCE(SUM(total), 0) FROM account_purchases p WHERE p.firm_id = w.firm_id AND p.wholesaler_id = w.id) AS purchaseTotal,
              (SELECT MAX(created_at) FROM account_purchases p WHERE p.firm_id = w.firm_id AND p.wholesaler_id = w.id) AS lastPurchaseAt
       FROM account_wholesalers w
       WHERE w.firm_id = ?
       ORDER BY w.name`
    )
    .all(firmId);
  return people.map((person) => {
    const bought = num(person.debtBought);
    const paid = num(person.debtPaid);
    return {
      id: person.id,
      name: person.name,
      phone: person.phone || "",
      note: person.note || "",
      createdAt: person.createdAt || "",
      debt: roundMoney(Math.max(0, bought - paid)),
      debtBought: roundMoney(bought),
      debtPaid: roundMoney(paid),
      purchaseCount: Number(person.purchaseCount) || 0,
      purchaseTotal: roundMoney(person.purchaseTotal),
      lastPurchaseAt: person.lastPurchaseAt || "",
    };
  });
}

function rememberedPrices(db, firmId) {
  return db
    .prepare(
      "SELECT wholesaler_id AS wholesalerId, firm_product_id AS productId, buy_price AS buyPrice FROM account_buy_prices WHERE firm_id = ?"
    )
    .all(firmId)
    .map((row) => ({ ...row, buyPrice: num(row.buyPrice) }));
}

function recentPurchases(db, firmId) {
  const rows = db
    .prepare(
      `SELECT p.id, p.wholesaler_id AS wholesalerId, w.name AS wholesalerName, w.phone AS wholesalerPhone,
              p.payment_type AS paymentType, p.kassa_id AS kassaId, k.name AS kassaName,
              p.total, p.note, p.created_at AS createdAt
       FROM account_purchases p
       LEFT JOIN account_wholesalers w ON ${textEq(db, "w.id", "p.wholesaler_id")}
       LEFT JOIN account_kassas k ON ${textEq(db, "k.id", "p.kassa_id")}
       WHERE p.firm_id = ?
       ORDER BY p.created_at DESC
       LIMIT 200`
    )
    .all(firmId);
  return rows.map((row) => ({
    ...row,
    total: num(row.total),
    lines: db
      .prepare(
        "SELECT firm_product_id AS productId, name, qty, buy_price AS buyPrice FROM account_purchase_lines WHERE purchase_id = ?"
      )
      .all(row.id)
      .map((line) => ({ ...line, qty: num(line.qty), buyPrice: num(line.buyPrice) })),
  }));
}

function bakuToday(now = new Date()) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Baku",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}

function addDays(dateStr, days) {
  const date = new Date(`${dateStr}T12:00:00+04:00`);
  date.setUTCDate(date.getUTCDate() + days);
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Baku",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
}

function salesBranches(db, firmId) {
  return db
    .prepare("SELECT id, name, kind FROM branches WHERE firm_id = ? AND active = 1 ORDER BY name")
    .all(firmId)
    .filter((branch) => branch.kind !== "production" && branch.kind !== "franchise");
}

function ensureFirmDay(db, firmId) {
  const existing = db.prepare("SELECT business_date AS businessDate, opened_at AS openedAt FROM account_firm_days WHERE firm_id = ?").get(firmId);
  if (existing) return existing;
  const businessDate = bakuToday();
  const openedAt = `${businessDate}T00:00:00.000+04:00`;
  db.prepare("INSERT INTO account_firm_days (firm_id, business_date, opened_at) VALUES (?, ?, ?)").run(
    firmId,
    businessDate,
    openedAt
  );
  return { businessDate, openedAt };
}

function daySaleParts(db, branchId, date) {
  const sales = db
    .prepare(
      `SELECT payment_type, total, cash_amount, pos_amount FROM sales
       WHERE branch_id = ? AND payment_type != 'refund' AND ${SQL.date("created_at")} = ?`
    )
    .all(branchId, date);
  return sales.reduce(
    (sum, sale) => {
      const parts = getSalePaymentParts(sale);
      const covered = parts.cash + parts.pos;
      sum.cash += parts.cash;
      sum.pos += parts.pos;
      sum.other += Math.max(0, num(sale.total) - covered);
      return sum;
    },
    { cash: 0, pos: 0, other: 0 }
  );
}

function dayExpenses(db, branchId, date) {
  const withdrawals = num(
    db
      .prepare(
        `SELECT COALESCE(SUM(amount), 0) AS t FROM cash_withdrawals WHERE branch_id = ? AND ${SQL.date("created_at")} = ?`
      )
      .get(branchId, date)?.t
  );
  const entries = num(
    db
      .prepare(
        `SELECT COALESCE(SUM(amount), 0) AS t FROM expense_entries WHERE branch_id = ? AND ${SQL.date("date")} = ?`
      )
      .get(branchId, date)?.t
  );
  return roundMoney(withdrawals + entries);
}

function branchCloseRow(db, branchId, businessDate) {
  return db
    .prepare(
      "SELECT id, amount, closed_at AS closedAt FROM account_day_closes WHERE branch_id = ? AND business_date = ?"
    )
    .get(branchId, businessDate);
}

function dayBranches(db, firmId, businessDate, openedAt) {
  return salesBranches(db, firmId).map((branch) => {
    const available = branchAvailable(db, branch.id);
    const cardAvailable = branchCardAvailable(db, branch.id);
    const close = branchCloseRow(db, branch.id, businessDate);
    const parts = daySaleParts(db, branch.id, localDateISO());
    const closed = Boolean(close) && available <= 0.009 && cardAvailable <= 0.009;
    return {
      id: branch.id,
      name: branch.name,
      cashSales: roundMoney(parts.cash),
      cardSales: roundMoney(parts.pos),
      otherSales: roundMoney(parts.other),
      expenses: dayExpenses(db, branch.id, localDateISO()),
      available,
      cardAvailable,
      closed,
      closedAt: close?.closedAt || "",
    };
  });
}

export function getFirmDay(db, firmId) {
  const day = ensureFirmDay(db, firmId);
  const today = bakuToday();
  const branches = dayBranches(db, firmId, day.businessDate, day.openedAt);
  const openCount = branches.filter((branch) => !branch.closed).length;
  return {
    businessDate: day.businessDate,
    today,
    blocked: day.businessDate < today && openCount > 0,
    ahead: day.businessDate > today,
    openCount,
    branches,
  };
}

function maybeAdvanceFirmDay(db, firmId, businessDate) {
  const today = bakuToday();
  if (businessDate > today) return;
  const branches = dayBranches(db, firmId, businessDate, ensureFirmDay(db, firmId).openedAt);
  if (!branches.length || branches.some((branch) => !branch.closed)) return;
  const next = businessDate < today ? today : addDays(businessDate, 1);
  db.prepare("UPDATE account_firm_days SET business_date = ?, opened_at = ? WHERE firm_id = ?").run(
    next,
    new Date().toISOString(),
    firmId
  );
}

export function closeBranchDay(db, firmId, branchId) {
  ensureAccountKassas(db, firmId);
  const day = ensureFirmDay(db, firmId);
  const branch = salesBranches(db, firmId).find((row) => row.id === branchId);
  if (!branch) {
    const row = db.prepare("SELECT kind FROM branches WHERE id = ? AND firm_id = ?").get(branchId, firmId);
    if (String(row?.kind || "") === "franchise") throw new Error("Franchise şubenin günü kapatılmaz");
    throw new Error("Satış şubesi bulunamadı");
  }
  const available = branchAvailable(db, branch.id);
  const cardAvailable = branchCardAvailable(db, branch.id);
  const existing = branchCloseRow(db, branch.id, day.businessDate);
  if (existing && available <= 0.009 && cardAvailable <= 0.009) throw new Error("Bu şube bu gün kapandı");
  const nakit = db
    .prepare("SELECT id, name FROM account_kassas WHERE firm_id = ? AND kind = 'nakit' ORDER BY created_at LIMIT 1")
    .get(firmId);
  const banka = db
    .prepare("SELECT id, name FROM account_kassas WHERE firm_id = ? AND kind = 'banka' ORDER BY created_at LIMIT 1")
    .get(firmId);
  if (available > 0.009 && !nakit) throw new Error("Nakit kasa yok");
  if (cardAvailable > 0.009 && !banka) throw new Error("Banka kasa yok");
  const collected = roundMoney(available + cardAvailable);
  const write = db.transaction(() => {
    const pull = (kassaId, amount, kind, label) => {
      const pullId = uid("pull");
      db.prepare(
        "INSERT INTO account_branch_pulls (id, firm_id, branch_id, kassa_id, amount, kind, note) VALUES (?, ?, ?, ?, ?, ?, ?)"
      ).run(pullId, firmId, branch.id, kassaId, amount, kind, `${day.businessDate} gün sonu ${label}`);
      db.prepare(
        "INSERT INTO account_movements (id, firm_id, kassa_id, direction, amount, kind, ref_id, note) VALUES (?, ?, ?, 'in', ?, 'branch', ?, ?)"
      ).run(uid("mov"), firmId, kassaId, amount, pullId, `${branch.name} ${label}`);
    };
    if (available > 0.009) pull(nakit.id, available, "nakit", "nakit");
    if (cardAvailable > 0.009) pull(banka.id, cardAvailable, "kart", "kart");
    const closedAt = new Date().toISOString();
    if (existing) {
      db.prepare("UPDATE account_day_closes SET amount = ?, closed_at = ? WHERE id = ?").run(
        roundMoney(num(existing.amount) + collected),
        closedAt,
        existing.id
      );
    } else {
      db.prepare(
        "INSERT INTO account_day_closes (id, firm_id, branch_id, business_date, amount, kassa_id, closed_at) VALUES (?, ?, ?, ?, ?, ?, ?)"
      ).run(uid("day"), firmId, branch.id, day.businessDate, collected, nakit?.id || banka?.id || null, closedAt);
    }
    maybeAdvanceFirmDay(db, firmId, day.businessDate);
  });
  write();
  return getFirmDay(db, firmId);
}

function branchAvailable(db, branchId) {
  const sales = db
    .prepare(
      "SELECT payment_type, total, cash_amount, pos_amount FROM sales WHERE branch_id = ? AND payment_type != 'refund'"
    )
    .all(branchId);
  const cash = sales.reduce((sum, sale) => sum + getSalePaymentParts(sale).cash, 0);
  const expenses = num(
    db.prepare("SELECT COALESCE(SUM(amount), 0) AS t FROM expense_entries WHERE branch_id = ?").get(branchId)?.t
  );
  const withdrawn = num(
    db.prepare("SELECT COALESCE(SUM(amount), 0) AS t FROM cash_withdrawals WHERE branch_id = ?").get(branchId)?.t
  );
  const pulled = num(
    db
      .prepare(
        "SELECT COALESCE(SUM(amount), 0) AS t FROM account_branch_pulls WHERE branch_id = ? AND (kind IS NULL OR kind = '' OR kind = 'nakit')"
      )
      .get(branchId)?.t
  );
  return roundMoney(Math.max(0, cash - expenses - withdrawn - pulled));
}

function branchCardAvailable(db, branchId) {
  const sales = db
    .prepare(
      "SELECT payment_type, total, cash_amount, pos_amount FROM sales WHERE branch_id = ? AND payment_type != 'refund'"
    )
    .all(branchId);
  const card = sales.reduce((sum, sale) => sum + getSalePaymentParts(sale).pos, 0);
  const pulled = num(
    db
      .prepare("SELECT COALESCE(SUM(amount), 0) AS t FROM account_branch_pulls WHERE branch_id = ? AND kind = 'kart'")
      .get(branchId)?.t
  );
  return roundMoney(Math.max(0, card - pulled));
}

export function getAccountingOverview(db, firmId) {
  ensureAccountKassas(db, firmId);
  const products = db
    .prepare(
      "SELECT id, name, unit, buy_price AS buyPrice FROM firm_products WHERE firm_id = ? AND active = 1 ORDER BY name"
    )
    .all(firmId)
    .map((row) => ({ ...row, buyPrice: num(row.buyPrice) }));
  const branches = db
    .prepare("SELECT id, name, code FROM branches WHERE firm_id = ? AND active = 1 ORDER BY name")
    .all(firmId)
    .map((branch) => ({ ...branch, available: branchAvailable(db, branch.id) }));
  return {
    kassas: kassaBalances(db, firmId),
    movements: recentMovements(db, firmId),
    wholesalers: wholesalerDebts(db, firmId),
    products,
    prices: rememberedPrices(db, firmId),
    purchases: recentPurchases(db, firmId),
    branches,
    franchiseDebts: listFranchiseDebts(db, firmId),
    day: getFirmDay(db, firmId),
  };
}

export function createWholesaler(db, firmId, body) {
  const name = String(body.name || "").trim();
  const phone = String(body.phone || "").trim();
  const note = String(body.note || "").trim();
  if (!name) throw new Error("Toptancı adı zorunludur");
  const id = uid("td");
  db.prepare("INSERT INTO account_wholesalers (id, firm_id, name, phone, note) VALUES (?, ?, ?, ?, ?)").run(
    id,
    firmId,
    name,
    phone,
    note
  );
  return { id, name, phone, note, debt: 0, purchaseCount: 0, purchaseTotal: 0 };
}

export function updateWholesaler(db, firmId, id, body) {
  const existing = db.prepare("SELECT id FROM account_wholesalers WHERE id = ? AND firm_id = ?").get(id, firmId);
  if (!existing) throw new Error("Toptancı bulunamadı");
  const name = String(body.name || "").trim();
  const phone = String(body.phone || "").trim();
  const note = String(body.note || "").trim();
  if (!name) throw new Error("Toptancı adı zorunludur");
  db.prepare("UPDATE account_wholesalers SET name = ?, phone = ?, note = ? WHERE id = ?").run(name, phone, note, id);
  return { id, name, phone, note };
}

function purchaseRows(db, firmId, wholesalerId) {
  const rows = db
    .prepare(
      `SELECT p.id, p.wholesaler_id AS wholesalerId, w.name AS wholesalerName, w.phone AS wholesalerPhone,
              p.payment_type AS paymentType, p.kassa_id AS kassaId, k.name AS kassaName,
              p.total, p.note, p.created_at AS createdAt
       FROM account_purchases p
       LEFT JOIN account_wholesalers w ON ${textEq(db, "w.id", "p.wholesaler_id")}
       LEFT JOIN account_kassas k ON ${textEq(db, "k.id", "p.kassa_id")}
       WHERE p.firm_id = ? AND p.wholesaler_id = ?
       ORDER BY p.created_at DESC
       LIMIT 80`
    )
    .all(firmId, wholesalerId);
  return rows.map((row) => ({
    ...row,
    total: num(row.total),
    lines: db
      .prepare(
        "SELECT firm_product_id AS productId, name, qty, buy_price AS buyPrice FROM account_purchase_lines WHERE purchase_id = ?"
      )
      .all(row.id)
      .map((line) => ({ ...line, qty: num(line.qty), buyPrice: num(line.buyPrice) })),
  }));
}

export function getWholesalerDetail(db, firmId, id) {
  const person = wholesalerDebts(db, firmId).find((row) => row.id === id);
  if (!person) throw new Error("Toptancı bulunamadı");
  const payments = db
    .prepare(
      `SELECT m.id, m.amount, m.note, m.created_at AS createdAt, k.name AS kassaName
       FROM account_movements m
       LEFT JOIN account_kassas k ON ${textEq(db, "k.id", "m.kassa_id")}
       WHERE m.firm_id = ? AND m.kind = 'debt' AND m.ref_id = ?
       ORDER BY m.created_at DESC
       LIMIT 80`
    )
    .all(firmId, id)
    .map((row) => ({ ...row, amount: num(row.amount) }));
  const prices = db
    .prepare(
      `SELECT b.firm_product_id AS productId, p.name, b.buy_price AS buyPrice
       FROM account_buy_prices b
       LEFT JOIN firm_products p ON ${textEq(db, "p.id", "b.firm_product_id")}
       WHERE b.firm_id = ? AND b.wholesaler_id = ?
       ORDER BY p.name`
    )
    .all(firmId, id)
    .map((row) => ({ ...row, buyPrice: num(row.buyPrice), name: row.name || "Ürün" }));
  return { ...person, purchases: purchaseRows(db, firmId, id), payments, prices };
}

function kassaKind(value) {
  return value === "banka" || value === "nakit" ? value : "diger";
}

function findKassa(db, firmId, id) {
  const kassa = kassaBalances(db, firmId).find((row) => row.id === id);
  if (!kassa) throw new Error("Kasa bulunamadı");
  return kassa;
}

export function createKassa(db, firmId, body) {
  const name = String(body.name || "").trim();
  const kind = kassaKind(body.kind);
  if (body.amount != null && (!Number.isFinite(Number(body.amount)) || Number(body.amount) < 0)) throw new Error("Tutar girin");
  const opening = roundMoney(body.amount);
  if (!name) throw new Error("Kasa adı zorunludur");
  if (opening < 0) throw new Error("Tutar girin");
  const id = uid("kassa");
  const write = db.transaction(() => {
    db.prepare("INSERT INTO account_kassas (id, firm_id, name, kind) VALUES (?, ?, ?, ?)").run(id, firmId, name, kind);
    if (opening > 0) {
      db.prepare(
        "INSERT INTO account_movements (id, firm_id, kassa_id, direction, amount, kind, ref_id, note) VALUES (?, ?, ?, 'in', ?, 'deposit', ?, ?)"
      ).run(uid("mov"), firmId, id, opening, id, "Açılış");
    }
  });
  write();
  return { id, name, kind, balance: opening };
}

export function updateKassa(db, firmId, id, body) {
  findKassa(db, firmId, id);
  const name = String(body.name || "").trim();
  const kind = kassaKind(body.kind);
  if (!name) throw new Error("Kasa adı zorunludur");
  db.prepare("UPDATE account_kassas SET name = ?, kind = ? WHERE id = ? AND firm_id = ?").run(name, kind, id, firmId);
  return { id, name, kind };
}

export function deleteKassa(db, firmId, id) {
  const kassa = findKassa(db, firmId, id);
  if (Math.abs(kassa.balance) > 0.009) {
    throw new Error("Kasada para var. Önce çekin veya başka kasaya aktarın");
  }
  db.prepare("DELETE FROM account_kassas WHERE id = ? AND firm_id = ?").run(id, firmId);
  return { ok: true };
}

export function moveKassaCash(db, firmId, id, body) {
  const kassa = findKassa(db, firmId, id);
  const amount = roundMoney(body.amount);
  if (amount <= 0) throw new Error("Tutar girin");
  const direction = body.direction === "out" ? "out" : "in";
  if (direction === "out" && amount > kassa.balance + 0.001) throw new Error("Kasada yeterli para yok");
  const note = String(body.note || "").trim() || (direction === "out" ? "Kasadan çıkış" : "Kasaya giriş");
  db.prepare(
    "INSERT INTO account_movements (id, firm_id, kassa_id, direction, amount, kind, ref_id, note) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
  ).run(uid("mov"), firmId, kassa.id, direction, amount, direction === "out" ? "withdraw" : "deposit", kassa.id, note);
  return { ok: true, balance: roundMoney(direction === "out" ? kassa.balance - amount : kassa.balance + amount) };
}

export function transferKassa(db, firmId, body) {
  const from = findKassa(db, firmId, String(body.fromId || ""));
  const to = findKassa(db, firmId, String(body.toId || ""));
  if (from.id === to.id) throw new Error("İki farklı kasa seçin");
  const amount = roundMoney(body.amount);
  if (amount <= 0) throw new Error("Tutar girin");
  if (amount > from.balance + 0.001) throw new Error("Kasada yeterli para yok");
  const note = String(body.note || "").trim();
  const ref = uid("tr");
  const write = db.transaction(() => {
    const insert = db.prepare(
      "INSERT INTO account_movements (id, firm_id, kassa_id, direction, amount, kind, ref_id, note) VALUES (?, ?, ?, ?, ?, 'transfer', ?, ?)"
    );
    insert.run(uid("mov"), firmId, from.id, "out", amount, ref, note || `${to.name} kasasına`);
    insert.run(uid("mov"), firmId, to.id, "in", amount, ref, note || `${from.name} kasasından`);
  });
  write();
  return { ok: true };
}

function rememberPrice(db, firmId, wholesalerId, productId, buyPrice) {
  if (!productId) return;
  const existing = db
    .prepare(
      "SELECT firm_product_id FROM account_buy_prices WHERE firm_id = ? AND wholesaler_id = ? AND firm_product_id = ?"
    )
    .get(firmId, wholesalerId, productId);
  if (existing) {
    db.prepare(
      "UPDATE account_buy_prices SET buy_price = ? WHERE firm_id = ? AND wholesaler_id = ? AND firm_product_id = ?"
    ).run(buyPrice, firmId, wholesalerId, productId);
  } else {
    db.prepare(
      "INSERT INTO account_buy_prices (firm_id, wholesaler_id, firm_product_id, buy_price) VALUES (?, ?, ?, ?)"
    ).run(firmId, wholesalerId, productId, buyPrice);
  }
  db.prepare("UPDATE firm_products SET buy_price = ? WHERE id = ? AND firm_id = ?").run(buyPrice, productId, firmId);
}

export function createPurchase(db, firmId, body) {
  ensureAccountKassas(db, firmId);
  const wholesalerId = String(body.wholesalerId || "");
  const paymentType = String(body.paymentType || "");
  const seller = db
    .prepare("SELECT id, name FROM account_wholesalers WHERE id = ? AND firm_id = ?")
    .get(wholesalerId, firmId);
  if (!seller) throw new Error("Satan topdancıyı seçin");
  if (!PAYMENTS.has(paymentType)) throw new Error("Ödeme: borç, nakit veya kart");

  const lines = (Array.isArray(body.lines) ? body.lines : [])
    .map((line) => {
      const product = line.productId
        ? db
            .prepare("SELECT id, name FROM firm_products WHERE id = ? AND firm_id = ? AND active = 1")
            .get(line.productId, firmId)
        : null;
      if (line.productId && !product) throw new Error("Ürün bulunamadı");
      const qty = Number(line.qty);
      if (!Number.isFinite(qty) || qty <= 0 || !Number.isFinite(Number(line.buyPrice)) || Number(line.buyPrice) < 0 || line.buyPrice == null || line.buyPrice === "") {
        throw new Error("Miktar veya alış fiyatı geçersiz");
      }
      const buyPrice = roundMoney(line.buyPrice);
      return {
        productId: product?.id || null,
        name: product?.name || String(line.name || "").trim(),
        qty,
        buyPrice,
      };
    })
    .filter((line) => line.name && line.qty > 0);
  if (!lines.length) throw new Error("Alınacak ürünü seçin");

  let kassa = null;
  if (paymentType !== "borc") {
    const wantedKind = paymentType === "kart" ? "banka" : "nakit";
    kassa = body.kassaId
      ? db.prepare("SELECT id, name, kind FROM account_kassas WHERE id = ? AND firm_id = ?").get(body.kassaId, firmId)
      : db
          .prepare("SELECT id, name, kind FROM account_kassas WHERE firm_id = ? AND kind = ? ORDER BY created_at LIMIT 1")
          .get(firmId, wantedKind);
    if (!kassa || kassa.kind !== wantedKind) throw new Error("Ödeme için uygun kasa seçin");
  }

  const rawTotal = lines.reduce((sum, line) => sum + line.qty * line.buyPrice, 0);
  if (!Number.isFinite(rawTotal)) throw new Error("Tutar geçersiz");
  const total = roundMoney(rawTotal);
  if (kassa) {
    const balance = kassaBalances(db, firmId).find((row) => row.id === kassa.id)?.balance || 0;
    if (total > balance + 0.001) {
      throw new Error("Kasada yeterli para yok. Önce şubeden kasaya alın veya borç seçin");
    }
  }
  const purchaseId = uid("alis");
  const write = db.transaction(() => {
    db.prepare(
      "INSERT INTO account_purchases (id, firm_id, wholesaler_id, payment_type, kassa_id, total, note) VALUES (?, ?, ?, ?, ?, ?, ?)"
    ).run(purchaseId, firmId, wholesalerId, paymentType, kassa?.id || null, total, String(body.note || "").trim());
    const lineInsert = db.prepare(
      "INSERT INTO account_purchase_lines (id, purchase_id, firm_product_id, name, qty, buy_price) VALUES (?, ?, ?, ?, ?, ?)"
    );
    for (const line of lines) {
      lineInsert.run(uid("line"), purchaseId, line.productId, line.name, line.qty, line.buyPrice);
      rememberPrice(db, firmId, wholesalerId, line.productId, line.buyPrice);
    }
    if (kassa) {
      db.prepare(
        "INSERT INTO account_movements (id, firm_id, kassa_id, direction, amount, kind, ref_id, note) VALUES (?, ?, ?, 'out', ?, 'purchase', ?, ?)"
      ).run(uid("mov"), firmId, kassa.id, total, purchaseId, `${seller.name} alışı`);
    }
  });
  write();
  return { id: purchaseId, total };
}

export function payDebt(db, firmId, body) {
  const wholesaler = db
    .prepare("SELECT id, name FROM account_wholesalers WHERE id = ? AND firm_id = ?")
    .get(body.wholesalerId, firmId);
  if (!wholesaler) throw new Error("Topdancı bulunamadı");
  const amount = roundMoney(body.amount);
  if (amount <= 0) throw new Error("Tutar girin");
  const debt = wholesalerDebts(db, firmId).find((row) => row.id === wholesaler.id)?.debt || 0;
  if (amount > debt + 0.001) throw new Error("Borçtan fazla ödeme olmaz");
  const kassa = db
    .prepare("SELECT id, name FROM account_kassas WHERE id = ? AND firm_id = ?")
    .get(body.kassaId, firmId);
  if (!kassa) throw new Error("Kasa seçin");
  const balance = kassaBalances(db, firmId).find((row) => row.id === kassa.id)?.balance || 0;
  if (amount > balance + 0.001) throw new Error("Kasada yeterli para yok");
  db.prepare(
    "INSERT INTO account_movements (id, firm_id, kassa_id, direction, amount, kind, ref_id, note) VALUES (?, ?, ?, 'out', ?, 'debt', ?, ?)"
  ).run(uid("mov"), firmId, kassa.id, amount, wholesaler.id, `${wholesaler.name} borç ödemesi`);
  return { ok: true };
}

export function pullBranchCash(db, firmId, body) {
  const branch = db.prepare("SELECT id, name FROM branches WHERE id = ? AND firm_id = ?").get(body.branchId, firmId);
  if (!branch) throw new Error("Şube bulunamadı");
  const amount = roundMoney(body.amount);
  if (amount <= 0) throw new Error("Tutar girin");
  const available = branchAvailable(db, branch.id);
  if (amount > available + 0.001) throw new Error("Şubede bu kadar nakit yok");
  const kassa = db
    .prepare("SELECT id FROM account_kassas WHERE id = ? AND firm_id = ?")
    .get(body.kassaId, firmId);
  if (!kassa) throw new Error("Kasa seçin");
  const pullId = uid("pull");
  const write = db.transaction(() => {
    db.prepare(
      "INSERT INTO account_branch_pulls (id, firm_id, branch_id, kassa_id, amount, kind, note) VALUES (?, ?, ?, ?, ?, 'nakit', ?)"
    ).run(pullId, firmId, branch.id, kassa.id, amount, String(body.note || "").trim());
    db.prepare(
      "INSERT INTO account_movements (id, firm_id, kassa_id, direction, amount, kind, ref_id, note) VALUES (?, ?, ?, 'in', ?, 'branch', ?, ?)"
    ).run(uid("mov"), firmId, kassa.id, amount, pullId, `${branch.name} şubesinden`);
  });
  write();
  return { id: pullId };
}
