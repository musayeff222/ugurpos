import { adjustDebt, conflict, lockOriginal, recordRefund } from "../utils/ledger.js";
import { refreshClosedDays } from "../utils/businessDayClose.js";
import { allocatedLines, validStock, validAmount } from "../../shared/ledger.js";
import { loadSales } from "../db/index.js";
import fs from "fs";
import { cashTendered } from "../../shared/payments.js";
import { businessDateSql, scheduledDaySql } from "../utils/businessDateSql.js";
import { validateSaleLines, saleTotals } from "../utils/saleValidation.js";
import { Router } from "express";
import { getDb, getAllState, getSaleWithItems, uid, rowToProduct, rowToCustomer } from "../db/index.js";
import { generateProductBarcode, generateStockCode } from "../utils/barcode.js";
import { branchMiddleware } from "../middleware/branch.js";
import {
  saveProductImage,
  deleteProductImage,
  resolveProductImageFile,
  contentTypeForImagePath,
} from "../utils/productImage.js";
import { productImageUpload } from "../middleware/imageUpload.js";
import { listQrOrders, updateQrOrderStatus } from "../utils/qrOrderService.js";
import { logActivity } from "../utils/activityLog.js";
import {
  getActiveBusinessWindow,

  localDateISO,
} from "../utils/businessHours.js";
import { computeCashRegisterBalance } from "../utils/cashRegister.js";
import { resolvePaymentAmounts } from "../utils/salePayments.js";
import { hashBranchPassword } from "../utils/branchAuth.js";
import { sanitizeClientSyncId } from "../utils/clientSyncId.js";
import {
  findFirmPaymentMethodForBranch,
  getFirmIdForBranch,
  listFirmPaymentMethodsForBranch,
  rowToFirmPaymentMethod,
} from "../utils/firmPaymentMethods.js";
import { closeStaffShift, openStaffShift } from "../utils/staffShifts.js";
import { getFirmCurrency } from "../utils/qrMenu.js";
import {
  prepareStockDeduction, adjustRecipeStock,
  productUsesRecipe,
} from "../utils/ingredientStock.js";
import { repairBranchCatalogImages } from "../utils/catalogImage.js";

const router = Router();

router.get("/currency", (req, res) => {
  res.json({ currency: getFirmCurrency(getDb(), req.user.firmId) });
});

router.use(branchMiddleware);
router.use((req, res, next) => {
  if (!["admin", "branch", "staff", "sync"].includes(req.user.role)) return res.status(403).json({ error: "Forbidden" });
  if (req.user.role === "staff" && !["GET", "HEAD"].includes(req.method)) {
    const permitted = [
      ["POST", /^\/(sales|customers|cash-withdrawals|expense|staff\/shifts\/(open|close)|staff\/end-shift)$/],
      ["PATCH", /^\/(sales|qr-orders)\/[^/]+$/],
      ["POST", /^\/customers\/[^/]+\/payments$/],
    ];
    if (!permitted.some(([method, pattern]) => method === req.method && pattern.test(req.path))) return res.status(403).json({ error: "Personalın bu əməliyyata icazəsi yoxdur" });
  }
  // A sync credential is intentionally limited to queued writes for active staff.
  if (req.user.role === "sync") {
    if (req.user.staffId && req.user.staffId !== req.body?.staffId) return res.status(403).json({ error: "Sync staff mismatch" });
    const staff = getDb().prepare("SELECT * FROM staff WHERE id = ? AND branch_id = ? AND active = 1").get(req.body?.staffId || "", req.branchId);
    if (!staff) return res.status(403).json({ error: "Active staff required for synchronization" });
    req.user = { ...req.user, role: "staff", loginType: "staff", staffId: staff.id, staffName: `${staff.name || ""} ${staff.surname || ""}`.trim(), canCashExpense: !!staff.can_cash_expense, staffRole: staff.role };
  }
  next();
});

function canManageSales(req) {
  return ["admin", "branch"].includes(req.user?.role);
}

function canRecordCashExpense(req, db) {
  if (req.user?.loginType !== "staff" && req.user?.role !== "staff") return true;
  const staff = db.prepare("SELECT can_cash_expense, role FROM staff WHERE id = ? AND branch_id = ? AND active = 1").get(req.user.staffId, req.branchId);
  if (!staff) return false;
  return !!staff.can_cash_expense;
}

function rowToCashWithdrawal(row) {
  return {
    id: row.id,
    branchId: row.branch_id,
    staffId: row.staff_id || null,
    staffName: row.staff_name,
    amount: Number(row.amount),
    reason: row.reason,
    note: row.note || "",
    createdAt: row.created_at,
    clientId: row.client_id || null,
  };
}

function rejectStaffSaleManage(req, res) {
  if (!canManageSales(req)) {
    res.status(403).json({ error: "Personel satış düzenleyemez veya silemez" });
    return true;
  }
  return false;
}

const LAST_SALE_EDIT_MS = 2 * 60 * 1000;

function saleAgeMs(createdAt) {
  const time = new Date(String(createdAt || "").replace(" ", "T")).getTime();
  if (!Number.isFinite(time)) return Number.POSITIVE_INFINITY;
  return Date.now() - time;
}

function applyProductImage(db, branchId, productId, body, existingPath = null) {
  if (body.removeImage) {
    deleteProductImage(branchId, productId);
    db.prepare("UPDATE products SET image_path = NULL WHERE id = ? AND branch_id = ?").run(productId, branchId);
    return null;
  }

  if (body.imageData && body.imageMime) {
    const filename = saveProductImage(branchId, productId, body.imageData, body.imageMime);
    db.prepare("UPDATE products SET image_path = ? WHERE id = ? AND branch_id = ?").run(filename, productId, branchId);
    return filename;
  }

  return existingPath;
}

function handleProductImageError(res, err) {
  const message = err?.message || "Resim kaydedilemedi";
  console.error("[uploads] Urun resmi hatasi:", message);
  if (/resim|format|gecersiz|geçersiz|desteklenen|dosya|logo|gorsel|görsel|2mb|kaydedilemedi|permission|eacces/i.test(message)) {
    return res.status(400).json({ error: message });
  }
  throw err;
}

function generateSaleCode() {
  const now = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  return `S${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
}

// Full state sync (for frontend bootstrap)
router.get("/state", (req, res) => {
  // Terminals need only the current shift and business day. Reports request full history.
  const shift=Date.parse(req.query.shift || "");
  const cutoff=Date.now()-3*86400000;
  const since=req.query.terminal==="1" ? new Date(Number.isFinite(shift)?Math.min(shift,cutoff):cutoff).toISOString() : null;
  const state = getAllState(getDb(), req.branchId, since);
  state.branchSettings = { ...state.branchSettings, branchId: req.branchId, allowNegativeStock: req.allowNegativeStock };
  res.json(state);
});

// Dashboard
router.get("/dashboard/summary", (req, res) => {
  const db = getDb();
  const { branchId } = req;
  const today = getActiveBusinessWindow(req.businessHoursRow).businessDate;
  const month = today.slice(0, 7);
  const todaySales = db
    .prepare(
      `SELECT COUNT(CASE WHEN payment_type!='refund' THEN 1 END) as c, COALESCE(SUM(total),0) as t FROM sales WHERE branch_id = ? AND ${scheduledDaySql(req.businessHoursRow)}=?`
    )
    .get(branchId, today);
  const monthSales = db
    .prepare(
      `SELECT COUNT(CASE WHEN payment_type!='refund' THEN 1 END) as c, COALESCE(SUM(total),0) as t FROM sales WHERE branch_id = ? AND substr(${scheduledDaySql(req.businessHoursRow)},1,7)=?`
    )
    .get(branchId, month);
  const debt = db.prepare("SELECT COALESCE(SUM(debt),0) as t FROM customers WHERE branch_id = ?").get(branchId);
  const critical = db
    .prepare("SELECT COUNT(*) as c FROM products WHERE branch_id = ? AND stock <= critical_stock")
    .get(branchId);
  res.json({
    todayCount: todaySales.c,
    todayTotal: todaySales.t,
    monthCount: monthSales.c,
    monthTotal: monthSales.t,
    totalDebt: debt.t,
    criticalStock: critical.c,
    productCount: db.prepare("SELECT COUNT(*) as c FROM products WHERE branch_id = ?").get(branchId).c,
    customerCount: db.prepare("SELECT COUNT(*) as c FROM customers WHERE branch_id = ?").get(branchId).c,
  });
});

// Products
router.get("/products", (req, res) => {
  const db = getDb();
  let sql = "SELECT * FROM products WHERE branch_id = ?";
  const params = [req.branchId];
  if (req.query.active === "true") sql += " AND active = 1";
  if (req.query.onSalePage === "true") sql += " AND on_sale_page = 1";
  if (req.query.search) {
    sql += " AND (name LIKE ? OR barcode LIKE ? OR stock_code LIKE ?)";
    const q = `%${req.query.search}%`;
    params.push(q, q, q);
  }
  if (req.query.barcode) {
    sql += " AND (barcode = ? OR stock_code = ?)";
    params.push(req.query.barcode, req.query.barcode);
  }
  sql += " ORDER BY name";
  res.json(db.prepare(sql).all(...params).map(rowToProduct));
});

router.get("/products/:id/image", (req, res) => {
  const db = getDb();
  try {
    repairBranchCatalogImages(db, req.branchId);
  } catch {
    /* şəkil təmiri sorğunu dayandırmasın */
  }
  const row = db
    .prepare("SELECT image_path FROM products WHERE id = ? AND branch_id = ?")
    .get(req.params.id, req.branchId);
  if (!row?.image_path) return res.status(404).end();

  const filePath = resolveProductImageFile(req.branchId, row.image_path);
  if (!filePath) return res.status(404).end();

  res.setHeader("Content-Type", contentTypeForImagePath(row.image_path));
  res.setHeader("Cache-Control", "private, max-age=3600");
  res.sendFile(filePath);
});

router.get("/products/:id", (req, res) => {
  const row = getDb().prepare("SELECT * FROM products WHERE id = ? AND branch_id = ?").get(req.params.id, req.branchId);
  if (!row) return res.status(404).json({ error: "Not found" });
  res.json(rowToProduct(row));
});

router.post("/products", (req, res) => {
  const db = getDb();
  const p = req.body;
  if (!validStock(p.stock ?? 0)) return res.status(400).json({error:"Stok düzgün deyil"});
  const id = uid("p");
  const barcode = (p.barcode && String(p.barcode).trim()) || generateProductBarcode(db, req.branchId);
  const stockCode = (p.stockCode && String(p.stockCode).trim()) || generateStockCode(db, req.branchId);
  db.prepare(`
    INSERT INTO products (id, barcode, stock_code, name, group_id, stock, critical_stock, vat, buy_price, price1, price2, unit, on_sale_page, active, branch_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)
  `).run(
    id,
    barcode,
    stockCode,
    p.name,
    p.groupId || null,
    Number(p.stock) || 0,
    Number(p.criticalStock) || 5,
    Number(p.vat) || 20,
    Number(p.buyPrice) || 0,
    Number(p.price1) || 0,
    Number(p.price2) || 0,
    p.unit || "Adet",
    p.onSalePage ? 1 : 0,
    req.branchId
  );
  try {
    applyProductImage(db, req.branchId, id, p);
  } catch (err) {
    db.prepare("DELETE FROM products WHERE id = ? AND branch_id = ?").run(id, req.branchId);
    return handleProductImageError(res, err);
  }
  res.status(201).json(rowToProduct(db.prepare("SELECT * FROM products WHERE id = ?").get(id)));
});

/** Multipart urun resmi (Multer) — kalici public_html/uploads/products/ */
router.post("/products/:id/image-file", (req, res) => {
  productImageUpload.single("image")(req, res, (err) => {
    if (err) return handleProductImageError(res, err);

    const db = getDb();
    const existing = db
      .prepare("SELECT id, firm_product_id FROM products WHERE id = ? AND branch_id = ?")
      .get(req.params.id, req.branchId);
    if (!existing) return res.status(404).json({ error: "Not found" });
    if (existing.firm_product_id) {
      return res.status(400).json({ error: "Katalog ürün resmi yalnızca admin panelinden değişir" });
    }
    if (!req.file) return res.status(400).json({ error: "Resim dosyasi gerekli" });

    try {
      if (!req.file.path || !fs.existsSync(req.file.path)) {
        return res.status(500).json({ error: "Resim dosyasi diske yazilamadi" });
      }
      db.prepare("UPDATE products SET image_path = ? WHERE id = ? AND branch_id = ?").run(
        req.file.filename,
        req.params.id,
        req.branchId
      );
      console.log(`[uploads] Urun resmi kaydedildi: ${req.file.path}`);
      res.json(rowToProduct(db.prepare("SELECT * FROM products WHERE id = ?").get(req.params.id)));
    } catch (saveErr) {
      return handleProductImageError(res, saveErr);
    }
  });
});

router.patch("/products/:id", (req, res) => {
  if (req.body.stock !== undefined && !validStock(req.body.stock)) return res.status(400).json({error:"Stok düzgün deyil"});
  const db = getDb();
  const existing = db.prepare("SELECT * FROM products WHERE id = ? AND branch_id = ?").get(req.params.id, req.branchId);
  if (!existing) return res.status(404).json({ error: "Not found" });

  if (existing.firm_product_id) {
    db.prepare("UPDATE products SET stock=?, critical_stock=? WHERE id=? AND branch_id=?").run(
      req.body.stock != null ? Number(req.body.stock) : existing.stock,
      req.body.criticalStock != null ? Number(req.body.criticalStock) : existing.critical_stock,
      req.params.id,
      req.branchId
    );
    return res.json(rowToProduct(db.prepare("SELECT * FROM products WHERE id = ?").get(req.params.id)));
  }

  const p = { ...rowToProduct(existing), ...req.body };
  db.prepare(`
    UPDATE products SET barcode=?, stock_code=?, name=?, group_id=?, stock=?, critical_stock=?, vat=?,
    buy_price=?, price1=?, price2=?, unit=?, on_sale_page=?, active=? WHERE id=?
  `).run(
    p.barcode,
    p.stockCode,
    p.name,
    p.groupId,
    p.stock,
    p.criticalStock,
    p.vat,
    p.buyPrice,
    p.price1,
    p.price2,
    p.unit || "Adet",
    p.onSalePage ? 1 : 0,
    p.active !== false ? 1 : 0,
    req.params.id
  );
  try {
    applyProductImage(db, req.branchId, req.params.id, req.body, existing.image_path);
  } catch (err) {
    return handleProductImageError(res, err);
  }
  res.json(rowToProduct(db.prepare("SELECT * FROM products WHERE id = ?").get(req.params.id)));
});

router.delete("/products", (req, res) => {
  const ids = req.body.ids || [];
  const db = getDb();
  const find = db.prepare("SELECT id, name, firm_product_id, image_path FROM products WHERE id = ? AND branch_id = ?");
  const del = db.prepare("DELETE FROM products WHERE id = ? AND branch_id = ?");
  const drop = (sql, ...params) => {
    try {
      db.prepare(sql).run(...params);
    } catch {
      /* bağlı cədvəl olmaya bilər */
    }
  };
  ids.forEach((id) => {
    const row = find.get(id, req.branchId);
    if (!row) return;
    drop("DELETE FROM stock_counts WHERE product_id = ? AND branch_id = ?", row.id, req.branchId);
    drop("DELETE FROM variants WHERE product_id = ? AND branch_id = ?", row.id, req.branchId);
    drop("DELETE FROM sub_products WHERE parent_product_id = ? AND branch_id = ?", row.id, req.branchId);
    if (row.firm_product_id) {
      drop(
        "DELETE FROM firm_product_branches WHERE firm_product_id = ? AND branch_id = ?",
        row.firm_product_id,
        req.branchId
      );
    }
    try {
      deleteProductImage(req.branchId, row.id);
    } catch {
      /* şəkil olmaya bilər */
    }
    del.run(row.id, req.branchId);
  });
  res.json({ ok: true });
});

// Groups
router.get("/groups", (req, res) => {
  res.json(getDb().prepare("SELECT id, name FROM `groups` WHERE branch_id = ? ORDER BY name").all(req.branchId));
});

router.post("/groups", (req, res) => {
  const id = uid("g");
  getDb().prepare("INSERT INTO `groups` (id, name, branch_id) VALUES (?, ?, ?)").run(id, req.body.name, req.branchId);
  res.status(201).json({ id, name: req.body.name });
});

router.delete("/groups/:id", (req, res) => {
  const db = getDb();
  const group = db.prepare("SELECT firm_group_id FROM `groups` WHERE id = ? AND branch_id = ?").get(req.params.id, req.branchId);
  if (group?.firm_group_id) {
    return res.status(400).json({ error: "Merkez katalog grubu şubeden silinemez" });
  }
  db.prepare("DELETE FROM `groups` WHERE id = ? AND branch_id = ?").run(req.params.id, req.branchId);
  res.json({ ok: true });
});

// Customers
router.get("/customers", (req, res) => {
  res.json(getDb().prepare("SELECT * FROM customers WHERE branch_id = ? ORDER BY name").all(req.branchId).map(rowToCustomer));
});

router.get("/customers/:id", (req, res) => {
  const row = getDb().prepare("SELECT * FROM customers WHERE id = ? AND branch_id = ?").get(req.params.id, req.branchId);
  if (!row) return res.status(404).json({ error: "Not found" });
  res.json(rowToCustomer(row));
});

router.post("/customers", (req, res) => {
  const db = getDb();
  const c = req.body;
  if (!validStock(c.creditLimit ?? 0) || !validStock(c.debt ?? 0) || (Number(c.creditLimit)>0 && Number(c.debt)>Number(c.creditLimit)))
    return res.status(400).json({error:"Borc və kredit limitini yoxlayın"});
  const id = uid("c");
  db.prepare(`
    INSERT INTO customers (id, name, phone, address, note, credit_limit, debt, purchase_count, branch_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?)
  `).run(id, c.name, c.phone || "", c.address || "", c.note || "", req.user.role === "staff" ? 0 : Number(c.creditLimit) || 0, req.user.role === "staff" ? 0 : Number(c.debt) || 0, req.branchId);
  res.status(201).json(rowToCustomer(db.prepare("SELECT * FROM customers WHERE id = ?").get(id)));
});

router.patch("/customers/:id", (req, res) => {
  const db = getDb();
  const existing = rowToCustomer(db.prepare("SELECT * FROM customers WHERE id = ? AND branch_id = ?").get(req.params.id, req.branchId));
  if (!existing) return res.status(404).json({ error: "Not found" });
  const c = { ...existing, ...req.body };
  if (!validStock(c.creditLimit ?? 0) || Number(c.debt)!==Number(existing.debt) || (Number(c.creditLimit)>0 && Number(c.debt)>Number(c.creditLimit)))
    return res.status(400).json({error:"Borc və kredit limitini yoxlayın"});
  db.prepare(`
    UPDATE customers SET name=?, phone=?, address=?, note=?, credit_limit=? WHERE id=? AND branch_id=?
  `).run(c.name, c.phone, c.address, c.note, c.creditLimit, req.params.id, req.branchId);
  res.json(rowToCustomer(db.prepare("SELECT * FROM customers WHERE id = ?").get(req.params.id)));
});

router.delete("/customers/:id", (req, res) => {
  const result = getDb().prepare(`DELETE FROM customers WHERE id=? AND branch_id=? AND COALESCE(debt,0)=0
    AND NOT EXISTS (SELECT 1 FROM sales WHERE customer_id=?)
    AND NOT EXISTS (SELECT 1 FROM customer_payments WHERE customer_id=?)`).run(req.params.id,req.branchId,req.params.id,req.params.id);
  if (!result.changes) conflict("Borc və ya əməliyyat tarixçəsi olan müştəri silinə bilməz");
  res.json({ ok: true });
});

router.post("/customers/:id/payments", (req, res) => {
  const db = getDb();
  const amount = Number(req.body.amount);
  if (!["number","string"].includes(typeof req.body.amount) || !Number.isFinite(amount) || amount <= 0 || Math.abs(amount * 100 - Math.round(amount * 100)) > 1e-7) return res.status(400).json({ error: "Məbləğ düzgün deyil" });
  const customer = db.prepare("SELECT * FROM customers WHERE id = ? AND branch_id = ?").get(req.params.id, req.branchId);
  if (!customer) return res.status(404).json({ error: "Not found" });
  db.transaction(()=>{
    adjustDebt(db,req.branchId,req.params.id,-amount);
    const now=new Date().toISOString();
    db.prepare("INSERT INTO customer_payments (id,customer_id,branch_id,amount,created_at) VALUES (?,?,?,?,?)")
      .run(uid("pay"),req.params.id,req.branchId,amount,now);
    db.prepare("UPDATE customers SET last_payment_date=? WHERE id=? AND branch_id=?").run(localDateISO(),req.params.id,req.branchId);
    refreshClosedDays(db,req.branchId,now);
  })();
  res.json(rowToCustomer(db.prepare("SELECT * FROM customers WHERE id = ? AND branch_id = ?").get(req.params.id, req.branchId)));
});

// Sales
router.get("/sales", (req, res) => {
  const db = getDb();
  let sql = "SELECT * FROM sales WHERE branch_id = ?";
  const params = [req.branchId];
  if (req.query.customerId) {
    sql += " AND customer_id = ?";
    params.push(req.query.customerId);
  }
  if (req.query.date) {
    sql += ` AND ${businessDateSql(req.businessHoursRow)} = ?`;
    params.push(req.query.date);
  }
  sql += " ORDER BY created_at DESC";
  if (req.query.limit) sql += ` LIMIT ${Number(req.query.limit)}`;
  res.json(loadSales(db,sql,...params));
});

router.post("/sales", (req, res) => {
  const db = getDb();
  const { items: requestedItems, paymentType, customerId, staffName, note, discount, discountType, paidAmount, cashAmount, posAmount } =
    req.body;
  const clientSaleId = sanitizeClientSyncId(req.body.clientSaleId || req.body.client_sale_id);
  const resolvedStaffName = req.user?.loginType === "staff" ? req.user.staffName : staffName || "Admin";

  if (!["cash", "pos", "open", "partial", "other"].includes(paymentType)) {
    return res.status(400).json({ error: "Geçersiz ödeme tipi" });
  }

  let paymentMethodId = null;
  let paymentMethodName = null;
  if (paymentType === "other") {
    const methodId = req.body.paymentMethodId || req.body.payment_method_id;
    const method = findFirmPaymentMethodForBranch(db, req.branchId, methodId);
    if (!method) {
      return res.status(400).json({ error: "Geçersiz ödeme yöntemi" });
    }
    paymentMethodId = method.id;
    paymentMethodName = method.name;
  }

  if (clientSaleId) {
    const existing = db
      .prepare("SELECT id FROM sales WHERE branch_id = ? AND client_sale_id = ?")
      .get(req.branchId, clientSaleId);
    if (existing) {
      return res.status(200).json(getSaleWithItems(db, existing.id));
    }
  }

  let items, subtotal, disc, paymentParts, paid;
  try {
    items = validateSaleLines(db, req.branchId, requestedItems);
    ({ subtotal, disc } = saleTotals(items, discount ?? 0, discountType || "AZN"));
    if ((paymentType === "open" && !customerId) ||
        (customerId && !db.prepare("SELECT id FROM customers WHERE id = ? AND branch_id = ?").get(customerId, req.branchId))) {
      throw new Error("Bu filialın müştərisi seçilməlidir");
    }
    paymentParts = resolvePaymentAmounts(paymentType, subtotal, cashAmount, posAmount);
    paid = paymentType === "open" ? 0 : paymentType === "cash" ? cashTendered(paidAmount, subtotal) : subtotal;
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }

  const saleId = uid("sale");
  const code = generateSaleCode();
  const createdAt = req.body.createdAt ? new Date(req.body.createdAt) : new Date();
  if (!Number.isFinite(createdAt.getTime()) || createdAt.getTime() > Date.now() + 60_000) return res.status(400).json({ error: "Satış tarixi düzgün deyil" });

  const tx = db.transaction(() => {
    db.prepare(`
      INSERT INTO sales (id, code, created_at, payment_type, customer_id, staff_name, note, discount, discount_type, paid_amount, total, cash_amount, pos_amount, branch_id, client_sale_id, payment_method_id, payment_method_name)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      saleId,
      code,
      createdAt.toISOString(),
      paymentType,
      customerId || null,
      resolvedStaffName,
      note || "",
      disc,
      discountType || "TL",
      paid,
      subtotal,
      paymentParts.cash,
      paymentParts.pos,
      req.branchId,
      clientSaleId,
      paymentMethodId,
      paymentMethodName
    );

    const insItem = db.prepare(`
      INSERT INTO sale_items (id, sale_id, product_id, name, qty, price, discount, note, unit_cost) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const updStock = prepareStockDeduction(db);

    items.forEach((item) => {
      insItem.run(uid("line"), saleId, item.productId || null, item.name, item.qty, item.price, item.discount || 0, item.note || "", item.unitCost);
      if (item.productId && paymentType !== "refund") {
        if (!productUsesRecipe(db, req.branchId, item.productId)) {
          const changed = updStock.run(item.qty, item.productId, req.branchId, item.qty);
          if (!changed.changes) throw new Error("Stok kifayət deyil: " + item.name);
        }
        adjustRecipeStock(db, req.branchId, item.productId, item.qty, "deduct");
      }
    });

    if (customerId) {
      if (paymentType === "open") adjustDebt(db,req.branchId,customerId,subtotal);
      db.prepare("UPDATE customers SET purchase_count=purchase_count+1 WHERE id=? AND branch_id=?").run(customerId,req.branchId);
    }
    refreshClosedDays(db,req.branchId,createdAt.toISOString());
  });

  try {
    tx();
  } catch (err) {
    if (clientSaleId) {
      const duplicate = db.prepare("SELECT id FROM sales WHERE branch_id = ? AND client_sale_id = ?").get(req.branchId, clientSaleId);
      if (duplicate) return res.json(getSaleWithItems(db, duplicate.id));
    }
    if (String(err.message).startsWith("Stok kifayət deyil")) return res.status(409).json({ error: err.message });
    throw err;
  }
  res.status(201).json(getSaleWithItems(db, saleId));
});

router.patch("/sales/:id", (req, res) => {
  const staffEdit = !canManageSales(req);
  const { paymentType } = req.body;
  const allowed = staffEdit ? ["cash", "pos"] : ["cash", "pos", "open"];
  if (!allowed.includes(paymentType)) {
    return res.status(400).json({ error: staffEdit ? "Yalnız nəğd və ya kart seçilə bilər" : "Geçersiz ödeme tipi" });
  }

  const db = getDb();
  const sale = db.prepare("SELECT * FROM sales WHERE id = ? AND branch_id = ?").get(req.params.id, req.branchId);
  if (!sale) return res.status(404).json({ error: "Satış bulunamadı" });
  if (sale.payment_type === "refund") {
    return res.status(400).json({ error: "İade kaydı düzenlenemez" });
  }

  if (staffEdit) {
    const staffName = String(req.user?.staffName || "");
    if (!staffName || sale.staff_name !== staffName) {
      return res.status(403).json({ error: "Yalnız öz satışınızın ödənişini dəyişə bilərsiniz" });
    }
    const age = saleAgeMs(sale.created_at);
    if (age < -5000 || age > LAST_SALE_EDIT_MS) {
      return res.status(400).json({ error: "Son satışın ödənişi yalnız 2 dəqiqə ərzində dəyişir" });
    }
  }

  const oldType = sale.payment_type;
  const newType = paymentType;
  const total = Number(sale.total) || 0;
  const customerId = sale.customer_id;

  if (newType === "open" && !customerId) {
    return res.status(400).json({ error: "Açık hesap için müşteri seçili olmalı" });
  }

  if (oldType === newType) {
    return res.json(getSaleWithItems(db, sale.id));
  }

  const parts = resolvePaymentAmounts(newType, total, 0, 0);

  const tx = db.transaction(() => {
    lockOriginal(db,req.branchId,sale);
    if (customerId) {
      if (oldType === "open" && newType !== "open") {
        adjustDebt(db,req.branchId,customerId,-total);
      } else if (oldType !== "open" && newType === "open") {
        adjustDebt(db,req.branchId,customerId,total);
      }
    }
    db.prepare(
      `UPDATE sales
       SET payment_type = ?, cash_amount = ?, pos_amount = ?, paid_amount = ?, payment_method_id = NULL, payment_method_name = NULL
       WHERE id = ? AND branch_id = ?`
    ).run(newType, parts.cash, parts.pos, newType==="open"?0:total, sale.id, req.branchId);
    refreshClosedDays(db,req.branchId,sale.created_at);
  });

  try {
    tx();
    res.json(getSaleWithItems(db, sale.id));
  } catch (err) {
    res.status(400).json({ error: err.message || "Ödeme tipi güncellenemedi" });
  }
});

router.delete("/sales/:id", (req, res) => {
  if (rejectStaffSaleManage(req, res)) return;

  const db = getDb();
  const sale = db.prepare("SELECT * FROM sales WHERE id = ? AND branch_id = ?").get(req.params.id, req.branchId);
  if (!sale) return res.status(404).json({ error: "Satış bulunamadı" });

  const items = db.prepare("SELECT * FROM sale_items WHERE sale_id = ?").all(sale.id);
  const isRefund = sale.payment_type === "refund";
  if (isRefund && sale.customer_id) conflict("Müştəriyə bağlı qaytarma silinə bilməz");
  const total = Number(sale.total) || 0;
  const customerId = sale.customer_id;

  const tx = db.transaction(() => {
    lockOriginal(db,req.branchId,sale);
    const updStock = db.prepare("UPDATE products SET stock = stock + ? WHERE id = ? AND branch_id = ?");
    const decStock = prepareStockDeduction(db);

    items.forEach((item) => {
      if (!item.product_id) return;
      const qty = Number(item.qty) || 0;
      if (isRefund) {
        if (!productUsesRecipe(db, req.branchId, item.product_id) && !decStock.run(qty, item.product_id, req.branchId, qty).changes) throw new Error("Stok kifayət deyil: " + item.name);
        adjustRecipeStock(db, req.branchId, item.product_id, qty, "deduct");
      } else {
        if (!productUsesRecipe(db, req.branchId, item.product_id)) updStock.run(qty, item.product_id, req.branchId);
        adjustRecipeStock(db, req.branchId, item.product_id, qty, "restore");
      }
    });

    if (!isRefund && customerId) {
      if (sale.payment_type === "open") {
        adjustDebt(db,req.branchId,customerId,-total);
      }
      db.prepare("UPDATE customers SET purchase_count = CASE WHEN purchase_count > 0 THEN purchase_count - 1 ELSE 0 END WHERE id = ? AND branch_id = ?").run(
        customerId, req.branchId
      );
    }

    db.prepare("DELETE FROM sale_items WHERE sale_id = ?").run(sale.id);
    db.prepare("DELETE FROM sales WHERE id = ? AND branch_id = ?").run(sale.id, req.branchId);
    refreshClosedDays(db,req.branchId,sale.created_at);
  });

  try { tx(); } catch (error) {
    if (error.message.startsWith("Stok kifayət deyil")) return res.status(409).json({ error: error.message });
    throw error;
  }
  res.json({ ok: true });
});

router.post("/refunds", (req, res) => {
  if (rejectStaffSaleManage(req, res)) return;
  const db = getDb();
  const id=db.transaction(()=>recordRefund(db,req.branchId,req.body,req.user.staffName || req.user.email || "Admin",generateSaleCode()))();
  res.status(201).json(getSaleWithItems(db,id));
});

router.get("/cash-register/balance", (req, res) => {
  const db = getDb();
  const branch = db.prepare("SELECT * FROM branches WHERE id = ?").get(req.branchId);
  const window = getActiveBusinessWindow(branch);
  const cash = computeCashRegisterBalance(db, req.branchId, window);
  res.json({ window, ...cash });
});

router.get("/cash-withdrawals", (req, res) => {
  const db = getDb();
  const rows = db
    .prepare("SELECT * FROM cash_withdrawals WHERE branch_id = ? ORDER BY created_at DESC")
    .all(req.branchId)
    .map(rowToCashWithdrawal);

  const from = req.query.from;
  const to = req.query.to;
  const staffId = req.query.staffId;

  const filtered = rows.filter((row) => {
    const day = getActiveBusinessWindow(req.businessHoursRow,row.createdAt).businessDate;
    if (from && day < from) return false;
    if (to && day > to) return false;
    if (staffId && row.staffId !== staffId) return false;
    return true;
  });

  res.json(filtered);
});

router.post("/cash-withdrawals", (req, res) => {
  const db = getDb();
  if (!canRecordCashExpense(req, db)) {
    return res.status(403).json({ error: "Kassadan xərc icazəsi yoxdur" });
  }

  const amount = Number(req.body.amount);
  const reason = String(req.body.reason || "").trim();
  const note = String(req.body.note || "").trim();

  if (!Number.isFinite(amount) || amount <= 0) return res.status(400).json({ error: "Geçerli məbləğ girin" });
  if (!reason) return res.status(400).json({ error: "Xərc səbəbi zəruridir" });

  const clientId = sanitizeClientSyncId(req.body.clientId || req.body.client_id);
  if (clientId) {
    const existing = db
      .prepare("SELECT * FROM cash_withdrawals WHERE branch_id = ? AND client_id = ?")
      .get(req.branchId, clientId);
    if (existing) return res.status(200).json(rowToCashWithdrawal(existing));
  }

  const branch = db.prepare("SELECT * FROM branches WHERE id = ?").get(req.branchId);
  const id = uid("cw");
  const supplied = req.body.createdAt;
  const instant = supplied ? new Date(supplied) : new Date();
  if (!Number.isFinite(instant.getTime())) return res.status(400).json({error:"Tarix düzgün deyil"});
  const now = instant.toISOString();
  let staffId = req.user?.staffId || null;
  let staffName =
    req.user?.loginType === "staff"
      ? req.user.staffName || "Personal"
      : req.user?.branchName || "Şube";
  if (req.user?.loginType !== "staff" && req.body.staffId) {
    const staff = db
      .prepare("SELECT id, name, surname FROM staff WHERE id = ? AND branch_id = ?")
      .get(String(req.body.staffId), req.branchId);
    if (staff) {
      staffId = staff.id;
      staffName = `${staff.name || ""} ${staff.surname || ""}`.trim() || staff.name;
    }
  }

  db.transaction(() => {
    db.prepare(
      `INSERT INTO cash_withdrawals (id, branch_id, staff_id, staff_name, amount, reason, note, created_at, client_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      id,
      req.branchId,
      staffId,
      staffName,
      amount,
      reason,
      note,
      now,
      clientId
    );
    refreshClosedDays(db,req.branchId,now);
  })();

  logActivity(db, {
    firmId: branch.firm_id,
    branchId: req.branchId,
    branchName: branch.name,
    type: "cash_withdrawal",
    title: `Kassadan xərc: ${amount.toFixed(2)}`,
    detail: `${staffName} — ${reason}`,
    refId: id,
  });

  res.status(201).json(rowToCashWithdrawal(db.prepare("SELECT * FROM cash_withdrawals WHERE id = ?").get(id)));
});

router.patch("/cash-withdrawals/:id", (req, res) => {
  if (rejectStaffSaleManage(req, res)) return;

  const db = getDb();
  const existing = db
    .prepare("SELECT * FROM cash_withdrawals WHERE id = ? AND branch_id = ?")
    .get(req.params.id, req.branchId);
  if (!existing) return res.status(404).json({ error: "Xərc tapılmadı" });

  const amount = Number(req.body.amount ?? existing.amount);
  const reason = String(req.body.reason ?? existing.reason).trim();
  const note = String(req.body.note ?? existing.note ?? "").trim();

  if (!Number.isFinite(amount) || amount <= 0) return res.status(400).json({ error: "Geçerli məbləğ girin" });
  if (!reason) return res.status(400).json({ error: "Xərc səbəbi zəruridir" });

  const branch = db.prepare("SELECT * FROM branches WHERE id = ?").get(req.branchId);
  const editorName =
    req.user?.loginType === "staff"
      ? req.user.staffName || "Personal"
      : req.user?.branchName || req.user?.email || "Admin";

  db.transaction(() => {
    db.prepare("UPDATE cash_withdrawals SET amount = ?, reason = ?, note = ? WHERE id = ? AND branch_id = ?").run(
      amount,
      reason,
      note,
      req.params.id,
      req.branchId
    );

    logActivity(db, {
      firmId: branch.firm_id,
      branchId: req.branchId,
      branchName: branch.name,
      type: "cash_withdrawal_edit",
      title: `Kassadan xərc düzəldildi: ${amount.toFixed(2)}`,
      detail: `${editorName} — ${reason}`,
      refId: req.params.id,
    });

    refreshClosedDays(db,req.branchId,existing.created_at);
  })();
  res.json(rowToCashWithdrawal(db.prepare("SELECT * FROM cash_withdrawals WHERE id = ?").get(req.params.id)));
});

function staffOnBranch(db, staffId, branchId) {
  if (!staffId || !branchId) return null;
  return db.prepare("SELECT * FROM staff WHERE id = ? AND branch_id = ?").get(String(staffId), branchId);
}

router.post("/staff/shifts/open", (req, res) => {
  const db = getDb();
  const staff = staffOnBranch(db, req.user.role === "staff" ? req.user.staffId : req.body.staffId, req.branchId);
  if (!staff) return res.status(404).json({ error: "Personel tapılmadı" });
  const staffName = `${staff.name || ""} ${staff.surname || ""}`.trim() || staff.name;
  const shift = openStaffShift(db, {
    staffId: staff.id,
    branchId: req.branchId,
    staffName,
    startedAt: req.body.startedAt,
  });
  res.json({ ok: true, shift: shift || null });
});

router.post("/staff/shifts/close", (req, res) => {
  const db = getDb();
  const staff = staffOnBranch(db, req.user.role === "staff" ? req.user.staffId : req.body.staffId, req.branchId);
  if (!staff) return res.status(404).json({ error: "Personel tapılmadı" });
  const closed = closeStaffShift(db, staff.id, req.body.endedAt);
  res.json({ ok: true, shift: closed || null });
});

router.post("/staff/end-shift", (req, res) => {
  const db = getDb();
  const staffId = req.user?.staffId;
  if (!staffId) return res.status(403).json({ error: "Yalnızca personel növbəni bitirə bilər" });
  const closed = closeStaffShift(db, staffId);
  if (closed) {
    logActivity(db, {
      firmId: req.user.firmId,
      branchId: req.branchId,
      branchName: req.user.branchName || "",
      type: "staff_shift_end",
      title: `${req.user.staffName || "Personel"} növbəni bitirdi`,
      detail: staffId,
      refId: closed.id,
    });
  }
  res.json({
    ok: true,
    shift: closed
      ? {
          id: closed.id,
          startedAt: closed.started_at,
          endedAt: closed.ended_at,
        }
      : null,
  });
});

// Staff
router.get("/staff", (req, res) => {
  res.json(
    getDb()
      .prepare("SELECT * FROM staff WHERE branch_id = ? ORDER BY name")
      .all(req.branchId)
      .map((r) => ({
        id: r.id,
        name: r.name,
        surname: r.surname || "",
        login: r.login || "",
        hasPassword: !!r.password_hash,
        code: r.code,
        role: r.role,
        active: !!r.active,
        canCashExpense: !!r.can_cash_expense,
        salary: Number(r.salary || 0),
        commissionPercent: Number(r.commission_percent || 0),
        phone: r.phone || "",
        startedAt: r.started_at || "",
      }))
  );
});

router.post("/staff", (req, res) => {
  const id = uid("s");
  const { name, surname, login, password, code, role, canCashExpense } = req.body;
  const normalizedLogin = login?.trim().toLowerCase() || "";
  const passwordHash = password?.trim() ? hashBranchPassword(password) : null;
  const isKasiyer = String(role || "Kasiyer").toLocaleLowerCase("tr").includes("kasiyer");
  const canCash =
    canCashExpense === true || canCashExpense === 1 || canCashExpense === "1"
      ? 1
      : canCashExpense === false || canCashExpense === 0 || canCashExpense === "0"
        ? 0
        : isKasiyer
          ? 1
          : 0;
  getDb()
    .prepare(
      "INSERT INTO staff (id, name, surname, login, password_hash, code, role, active, can_cash_expense, branch_id) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?)"
    )
    .run(id, name, surname || "", normalizedLogin, passwordHash, code || "", role || "Kasiyer", canCash, req.branchId);
  res.status(201).json({
    id,
    name,
    surname: surname || "",
    login: normalizedLogin,
    code,
    role,
    active: true,
    canCashExpense: !!canCash,
  });
});

router.patch("/staff/:id", (req, res) => {
  const db = getDb();
  const s = req.body;
  const existing = db.prepare("SELECT * FROM staff WHERE id = ? AND branch_id = ?").get(req.params.id, req.branchId);
  if (!existing) return res.status(404).json({ error: "Not found" });
  const passwordHash = s.password?.trim() ? hashBranchPassword(s.password) : existing.password_hash;
  const canCash =
    s.canCashExpense === undefined
      ? existing.can_cash_expense
      : s.canCashExpense === true || s.canCashExpense === 1 || s.canCashExpense === "1"
        ? 1
        : 0;
  db.prepare(
    "UPDATE staff SET name=?, surname=?, login=?, password_hash=?, code=?, role=?, active=?, can_cash_expense=? WHERE id=? AND branch_id=?"
  ).run(
    s.name ?? existing.name,
    s.surname !== undefined ? s.surname || "" : existing.surname || "",
    s.login !== undefined ? s.login.trim().toLowerCase() : existing.login || "",
    passwordHash,
    s.code !== undefined ? s.code : existing.code,
    s.role ?? existing.role ?? "Kasiyer",
    s.active === false ? 0 : s.active === true ? 1 : existing.active ? 1 : 0,
    canCash,
    req.params.id,
    req.branchId
  );
  res.json({ ok: true });
});

router.delete("/staff/:id", (req, res) => {
  getDb().prepare("DELETE FROM staff WHERE id = ? AND branch_id = ?").run(req.params.id, req.branchId);
  res.json({ ok: true });
});

// Firms
router.get("/firms", (req, res) => {
  res.json(
    getDb()
      .prepare("SELECT * FROM firms WHERE branch_id = ? ORDER BY name")
      .all(req.branchId)
      .map((r) => ({ id: r.id, name: r.name, phone: r.phone, taxNo: r.tax_no, balance: r.balance }))
  );
});

router.post("/firms", (req, res) => {
  const id = uid("f");
  const { name, phone, taxNo } = req.body;
  getDb()
    .prepare("INSERT INTO firms (id, name, phone, tax_no, balance, branch_id) VALUES (?, ?, ?, ?, 0, ?)")
    .run(id, name, phone || "", taxNo || "", req.branchId);
  res.status(201).json({ id, name, phone, taxNo, balance: 0 });
});

router.patch("/firms/:id", (req, res) => {
  const db = getDb();
  const existing = db.prepare("SELECT * FROM firms WHERE id = ? AND branch_id = ?").get(req.params.id, req.branchId);
  if (!existing) return res.status(404).json({ error: "Not found" });
  const { name, phone, taxNo, balance } = req.body;
  db.prepare("UPDATE firms SET name=?, phone=?, tax_no=?, balance=? WHERE id=?").run(
    name ?? existing.name,
    phone ?? existing.phone,
    taxNo ?? existing.tax_no,
    balance ?? existing.balance,
    req.params.id
  );
  const row = db.prepare("SELECT * FROM firms WHERE id = ?").get(req.params.id);
  res.json({ id: row.id, name: row.name, phone: row.phone, taxNo: row.tax_no, balance: row.balance });
});

router.delete("/firms/:id", (req, res) => {
  getDb().prepare("DELETE FROM firms WHERE id = ? AND branch_id = ?").run(req.params.id, req.branchId);
  res.json({ ok: true });
});

// Payment methods (firm-level catalog, visible on every branch POS)
router.get("/payment-methods", (req, res) => {
  res.json(listFirmPaymentMethodsForBranch(getDb(), req.branchId));
});

router.post("/payment-methods", (req, res) => {
  const db = getDb();
  const firmId = getFirmIdForBranch(db, req.branchId);
  if (!firmId) return res.status(400).json({ error: "Firma bulunamadı" });
  const name = String(req.body.name || "").trim();
  if (!name) return res.status(400).json({ error: "Ödeme yöntemi adı zorunludur" });
  const id = uid("fpm");
  const maxSort = db
    .prepare("SELECT COALESCE(MAX(sort_order), 0) as s FROM firm_payment_methods WHERE firm_id = ?")
    .get(firmId);
  const sort = Number(maxSort?.s || 0) + 1;
  db.prepare(
    "INSERT INTO firm_payment_methods (id, firm_id, name, active, sort_order) VALUES (?, ?, ?, 1, ?)"
  ).run(id, firmId, name, sort);
  res.status(201).json({ id, name, active: true, sort });
});

router.patch("/payment-methods/:id", (req, res) => {
  const db = getDb();
  const existing = findFirmPaymentMethodForBranch(db, req.branchId, req.params.id);
  if (!existing) return res.status(404).json({ error: "Ödeme yöntemi bulunamadı" });
  const name = req.body.name != null ? String(req.body.name).trim() : existing.name;
  if (!name) return res.status(400).json({ error: "Ödeme yöntemi adı zorunludur" });
  const active = req.body.active === undefined ? existing.active : req.body.active ? 1 : 0;
  const sort =
    req.body.sort != null || req.body.sort_order != null
      ? Number(req.body.sort ?? req.body.sort_order) || 0
      : existing.sort_order;
  db.prepare("UPDATE firm_payment_methods SET name=?, active=?, sort_order=? WHERE id=?").run(
    name,
    active,
    sort,
    existing.id
  );
  res.json(rowToFirmPaymentMethod({ ...existing, name, active, sort_order: sort }));
});

// Finance
router.get("/income", (req, res) => {
  res.json(getAllState(getDb(), req.branchId).income);
});

router.post("/income", (req, res) => {
  if (!validAmount(req.body.amount)) return res.status(400).json({error:"Məbləğ düzgün deyil"});
  const id = uid("inc");
  const { title, amount, typeId, date } = req.body;
  getDb()
    .prepare("INSERT INTO income_entries (id, title, amount, type_id, date, branch_id) VALUES (?, ?, ?, ?, ?, ?)")
    .run(id, title, Number(amount), typeId, date || getActiveBusinessWindow(req.businessHoursRow).businessDate, req.branchId);
  res.status(201).json({ id, title, amount: Number(amount), typeId, date });
});

router.get("/expense", (req, res) => {
  res.json(getAllState(getDb(), req.branchId).expense);
});

router.post("/expense", (req, res) => {
  const db = getDb();
  const { title, amount, typeId, date } = req.body;
  if (!canRecordCashExpense(req, db)) return res.status(403).json({ error: "Xərc icazəsi yoxdur" });
  if (!Number.isFinite(Number(amount)) || Number(amount) <= 0 || !String(title || "").trim()) return res.status(400).json({ error: "Xərc məlumatları düzgün deyil" });
  if (typeId && !db.prepare("SELECT id FROM expense_types WHERE id = ? AND branch_id = ?").get(typeId, req.branchId)) return res.status(400).json({ error: "Xərc növü düzgün deyil" });
  const clientId = sanitizeClientSyncId(req.body.clientId || req.body.client_id);
  if (clientId) {
    const existing = db
      .prepare("SELECT * FROM expense_entries WHERE branch_id = ? AND client_id = ?")
      .get(req.branchId, clientId);
    if (existing) {
      return res.status(200).json({
        id: existing.id,
        title: existing.title,
        amount: Number(existing.amount),
        typeId: existing.type_id,
        date: existing.date,
        clientId: existing.client_id || null,
      });
    }
  }
  const id = uid("exp");
  const entryDate = date || getActiveBusinessWindow(req.businessHoursRow).businessDate;
  db.transaction(() => {
    db.prepare("INSERT INTO expense_entries (id, title, amount, type_id, date, branch_id, client_id) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run(id, title, Number(amount), typeId, entryDate, req.branchId, clientId);
    refreshClosedDays(db,req.branchId,entryDate);
  })();
  res.status(201).json({ id, title, amount: Number(amount), typeId, date: entryDate, clientId });
});

router.get("/income-types", (req, res) => res.json(getAllState(getDb(), req.branchId).incomeTypes));
router.get("/expense-types", (req, res) => res.json(getAllState(getDb(), req.branchId).expenseTypes));

router.post("/income-types", (req, res) => {
  const id = uid("it");
  getDb().prepare("INSERT INTO income_types (id, name, branch_id) VALUES (?, ?, ?)").run(id, req.body.name, req.branchId);
  res.status(201).json({ id, name: req.body.name });
});

router.post("/expense-types", (req, res) => {
  const id = uid("et");
  getDb().prepare("INSERT INTO expense_types (id, name, branch_id) VALUES (?, ?, ?)").run(id, req.body.name, req.branchId);
  res.status(201).json({ id, name: req.body.name });
});

// Tasks
router.get("/tasks", (req, res) => res.json(getAllState(getDb(), req.branchId).tasks));

router.post("/tasks", (req, res) => {
  const id = uid("t");
  const { title, assignee, dueDate, status } = req.body;
  getDb()
    .prepare("INSERT INTO tasks (id, title, status, assignee, due_date, branch_id) VALUES (?, ?, ?, ?, ?, ?)")
    .run(id, title, status || "open", assignee || "", dueDate || "", req.branchId);
  res.status(201).json({ id, title, status: status || "open", assignee, dueDate });
});

router.patch("/tasks/:id", (req, res) => {
  const { title, status, assignee, dueDate } = req.body;
  getDb()
    .prepare("UPDATE tasks SET title=?, status=?, assignee=?, due_date=? WHERE id=? AND branch_id=?")
    .run(title, status, assignee, dueDate, req.params.id, req.branchId);
  res.json({ ok: true });
});

router.delete("/tasks/:id", (req, res) => {
  getDb().prepare("DELETE FROM tasks WHERE id = ? AND branch_id = ?").run(req.params.id, req.branchId);
  res.json({ ok: true });
});

// Stock counts
router.get("/stock-counts", (req, res) => res.json(getAllState(getDb(), req.branchId).stockCounts));

router.post("/stock-counts", (req, res) => {
  const db = getDb();
  const { productId, counted, note } = req.body;
  if (!validStock(counted)) return res.status(400).json({error:"Sayım düzgün deyil"});
  const product = db.prepare("SELECT * FROM products WHERE id = ? AND branch_id = ?").get(productId, req.branchId);
  if (!product) return res.status(404).json({ error: "Product not found" });
  const id = uid("sc");
  const date = localDateISO();
  const diff = Number(counted) - product.stock;
  db.transaction(()=>{
  db.prepare(`
    INSERT INTO stock_counts (id, product_id, product_name, previous_stock, counted, difference, note, date, branch_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(id, productId, product.name, product.stock, Number(counted), diff, note || "", date, req.branchId);
  if (!db.prepare("UPDATE products SET stock = ? WHERE id = ? AND branch_id = ? AND stock=?").run(Number(counted), productId, req.branchId,product.stock).changes) conflict("Stok dəyişib. Yeniləyin.");
  })();
  res.status(201).json({ id, productId, productName: product.name, previous: product.stock, counted: Number(counted), difference: diff, note, date });
});

// Purchase invoices
router.get("/purchase-invoices", (req, res) => res.json(getAllState(getDb(), req.branchId).purchaseInvoices));

router.post("/purchase-invoices", (req, res) => {
  const db = getDb();
  const { invoiceNo, firmId, total, date } = req.body;
  const firm = db.prepare("SELECT * FROM firms WHERE id = ? AND branch_id = ?").get(firmId, req.branchId);
  if (!firm || !validAmount(total)) return res.status(400).json({error:"Firma və məbləği yoxlayın"});
  const id = uid("pi");
  db.prepare(
    "INSERT INTO purchase_invoices (id, invoice_no, firm_id, firm_name, total, date, branch_id) VALUES (?, ?, ?, ?, ?, ?, ?)"
  ).run(id, invoiceNo, firmId, firm?.name || "", Number(total), date || localDateISO(), req.branchId);
  res.status(201).json({ id, invoiceNo, firmId, firmName: firm?.name, total: Number(total), date });
});

// Refund requests
router.get("/refund-requests", (req, res) => res.json(getAllState(getDb(), req.branchId).refundRequests));

router.post("/refund-requests", (req, res) => {
  const id = uid("rr");
  const { productName, reason } = req.body;
  const date = localDateISO();
  getDb()
    .prepare("INSERT INTO refund_requests (id, product_name, reason, status, date, branch_id) VALUES (?, ?, ?, 'pending', ?, ?)")
    .run(id, productName, reason, date, req.branchId);
  res.status(201).json({ id, productName, reason, status: "pending", date });
});

router.patch("/refund-requests/:id", (req, res) => {
  getDb()
    .prepare("UPDATE refund_requests SET status=? WHERE id=? AND branch_id=?")
    .run(req.body.status, req.params.id, req.branchId);
  res.json({ ok: true });
});

// Notices
router.get("/notices", (req, res) => res.json(getAllState(getDb(), req.branchId).notices));

router.patch("/notices/:id/read", (req, res) => {
  getDb().prepare("UPDATE notices SET read_flag = 1 WHERE id = ? AND branch_id = ?").run(req.params.id, req.branchId);
  res.json({ ok: true });
});

// Integrations
router.get("/integrations", (req, res) => res.json(getAllState(getDb(), req.branchId).integrations));

router.patch("/integrations/:id", (req, res) => {
  getDb()
    .prepare("UPDATE integrations SET status=? WHERE id=? AND branch_id=?")
    .run(req.body.status, req.params.id, req.branchId);
  res.json({ ok: true });
});

// Variants & sub-products
router.get("/variants", (req, res) => res.json(getAllState(getDb(), req.branchId).variants));
router.post("/variants", (req, res) => {
  const id = uid("v");
  const { productId, name, sku, price, stock } = req.body;
  getDb()
    .prepare("INSERT INTO variants (id, product_id, name, sku, price, stock, branch_id) VALUES (?, ?, ?, ?, ?, ?, ?)")
    .run(id, productId, name, sku || "", Number(price) || 0, Number(stock) || 0, req.branchId);
  res.status(201).json({ id, productId, name, sku, price, stock });
});
router.delete("/variants/:id", (req, res) => {
  getDb().prepare("DELETE FROM variants WHERE id = ? AND branch_id = ?").run(req.params.id, req.branchId);
  res.json({ ok: true });
});

router.get("/sub-products", (req, res) => res.json(getAllState(getDb(), req.branchId).subProducts));
router.post("/sub-products", (req, res) => {
  const id = uid("sp");
  const { parentProductId, name, qty } = req.body;
  getDb()
    .prepare("INSERT INTO sub_products (id, parent_product_id, name, qty, branch_id) VALUES (?, ?, ?, ?, ?)")
    .run(id, parentProductId, name, Number(qty) || 1, req.branchId);
  res.status(201).json({ id, parentProductId, name, qty });
});
router.delete("/sub-products/:id", (req, res) => {
  getDb().prepare("DELETE FROM sub_products WHERE id = ? AND branch_id = ?").run(req.params.id, req.branchId);
  res.json({ ok: true });
});

// E-invoices
router.get("/e-invoices", (req, res) => {
  const db = getDb();
  let sql = "SELECT * FROM e_invoices WHERE branch_id = ?";
  const params = [req.branchId];
  if (req.query.direction) {
    sql += " AND direction = ?";
    params.push(req.query.direction);
  }
  sql += " ORDER BY date DESC";
  res.json(
    db
      .prepare(sql)
      .all(...params)
      .map((r) => ({
        id: r.id,
        direction: r.direction,
        invoiceNo: r.invoice_no,
        customerName: r.customer_name,
        total: r.total,
        status: r.status,
        date: r.date,
      }))
  );
});

router.post("/e-invoices", (req, res) => {
  const id = uid("ei");
  const { direction, invoiceNo, customerName, total } = req.body;
  const date = localDateISO();
  getDb()
    .prepare(
      "INSERT INTO e_invoices (id, direction, invoice_no, customer_name, total, status, date, branch_id) VALUES (?, ?, ?, ?, ?, 'sent', ?, ?)"
    )
    .run(id, direction || "outgoing", invoiceNo || "", customerName || "", Number(total) || 0, date, req.branchId);
  res.status(201).json({ id, direction, invoiceNo, customerName, total, status: "sent", date });
});

// Reports
router.get("/reports/daily", (req, res) => {
  const db = getDb();
  const branch = db.prepare("SELECT * FROM branches WHERE id = ?").get(req.branchId);
  const date = req.query.date || getActiveBusinessWindow(branch).businessDate;
  const sales = loadSales(db, `SELECT * FROM sales WHERE branch_id=? AND ${scheduledDaySql(branch)}=? ORDER BY created_at DESC`, req.branchId,date);
  res.json(sales);
});

router.get("/reports/historical", (req, res) => {
  const today = getActiveBusinessWindow(req.businessHoursRow).businessDate;
  const from = req.query.from || today.slice(0,8)+"01";
  const to = req.query.to || today;
  const rows = getDb()
    .prepare(`
      SELECT ${businessDateSql(req.businessHoursRow)} as date, COUNT(CASE WHEN payment_type!='refund' THEN 1 END) as count, SUM(total) as total
      FROM sales WHERE branch_id = ? AND ${businessDateSql(req.businessHoursRow)} BETWEEN ? AND ?
      GROUP BY ${businessDateSql(req.businessHoursRow)} ORDER BY date DESC
    `)
    .all(req.branchId, from, to);
  res.json(rows.map((r) => ({ id: r.date, date: r.date, count: r.count, total: r.total })));
});

router.get("/reports/products", (req, res) => {
  const db = getDb();
  const sales = loadSales(db,"SELECT * FROM sales WHERE branch_id=?",req.branchId);
  const map = Object.create(null);
  sales.forEach(sale=>{
    allocatedLines(sale).forEach(item=>{
      const key = item.productId || item.name;
      if (!map[key]) map[key] = { id:key,name:item.name,qty:0,total:0 };
      map[key].qty+=item.signedQty;
      map[key].total+=item.amount;
    });
  });
  res.json(Object.values(map).sort((a, b) => b.total - a.total));
});

router.get("/reports/groups", (req, res) => {
  const state = getAllState(getDb(), req.branchId);
  const groupMap = Object.fromEntries(state.groups.map((g) => [g.id, g.name]));
  const map = {};
  state.sales.forEach((sale) => {
      allocatedLines(sale).forEach((item) => {
        const product = state.products.find((p) => p.id === item.productId);
        const group = groupMap[product?.groupId] || "Diğer";
        if (!map[group]) map[group] = { id: group, group, qty: 0, total: 0 };
        map[group].qty += item.signedQty;
        map[group].total += item.amount;
      });
    });
  res.json(Object.values(map).sort((a, b) => b.total - a.total));
});

router.get("/reports/stock", (req, res) => {
  const db = getDb();
  const sold = {};
  for(const row of db.prepare(`SELECT i.product_id, SUM(CASE WHEN s.payment_type='refund' THEN -i.qty ELSE i.qty END) AS qty
    FROM sale_items i JOIN sales s ON s.id=i.sale_id WHERE s.branch_id=? GROUP BY i.product_id`).all(req.branchId)) {
    sold[row.product_id]=row.qty;
  }
  res.json(
    getAllState(db, req.branchId).products.map((p) => ({
      id: p.id,
      name: p.name,
      stock: p.stock,
      sold: sold[p.id] || 0,
      criticalStock: p.criticalStock,
    }))
  );
});

router.get("/reports/staff-motions", (req, res) => {
  res.json(getAllState(getDb(), req.branchId).sales);
});

router.get("/qr-orders", (req, res) => {
  const orders = listQrOrders(getDb(), {
    branchId: req.branchId,
    status: req.query.status || "all",
    limit: Number(req.query.limit) || 50,
  });
  res.json(orders);
});

router.patch("/qr-orders/:id", (req, res) => {
  try {
    const updated = updateQrOrderStatus(getDb(), req.params.id, req.body.status, req.branchId, req.body.paymentType);
    if (!updated) return res.status(404).json({ error: "Sipariş bulunamadı" });
    res.json(updated);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

export default router;
