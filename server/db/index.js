import { randomUUID } from "node:crypto";
import { bootstrapAdminPassword, production } from "../utils/securityConfig.js";
import Database from "better-sqlite3";
import bcrypt from "bcryptjs";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { initSchema } from "./schema.js";
import { ensureDefaultBranch, rowToBranch } from "./migrate-branches.js";
import { useMysql } from "./dialect.js";
import { createMysqlDb, getMysqlConfigFromEnv } from "./mysql-driver.js";
import { seedCigkofteProducts } from "../seed/cigkofte/seedProducts.js";
import { migrateUploadsFromDataDir } from "../utils/migrateUploads.js";
import { productImagePublicUrl } from "../utils/uploadsDir.js";
import { resolveProductImageFile } from "../utils/productImage.js";
import { repairBranchCatalogImages } from "../utils/catalogImage.js";
import { alignAllSalesBranchesWithAdminCatalog, alignBranchWithAdminCatalog } from "../utils/firmCatalog.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function resolveDataDir() {
  if (process.env.DATA_DIR) return process.env.DATA_DIR;
  if (process.env.VERCEL) return path.join("/tmp", "ugurpos");
  return path.join(__dirname, "..", "data");
}

const DATA_DIR = resolveDataDir();
const DB_PATH = path.join(DATA_DIR, "benimpos.db");

let db;

function createSqliteDb() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const sqlite = new Database(DB_PATH);
  sqlite.pragma("journal_mode = WAL");
  sqlite.dialect = "sqlite";
  return sqlite;
}

export function getDb() {
  if (!db) {
    if (useMysql()) {
      const cfg = getMysqlConfigFromEnv();
      db = createMysqlDb(cfg);
      console.log(`[DB] MySQL: ${cfg.user}@${cfg.host}/${cfg.database}`);
    } else {
      if (production && (process.env.VERCEL || !process.env.DATA_DIR)) throw new Error("Production requires MySQL or an explicitly configured persistent DATA_DIR");
      db = createSqliteDb();
      console.log("[DB] SQLite:", DB_PATH);
    }
    if (process.env.DB_AUTO_MIGRATE === "on" || (!production && process.env.DB_AUTO_MIGRATE !== "off")) {
      initSchema(db);
      migrateUploadsFromDataDir(DATA_DIR);
      seedIfEmpty(db);
      normalizeFirmBranding(db);
      ensureAdminCatalogOnBranches(db);
      ensureDefaultExpenseTypes(db);
    } else {
      // In production, updating schema/data must be a deliberate maintenance action.
      if (!db.prepare("SELECT id FROM users WHERE role = 'admin' LIMIT 1").get()) {
        throw new Error("No administrator found; prepare the database explicitly");
      }
    }
  }
  return db;
}

const BRAND_NAME = "İstanbul Çiğköfte";

function normalizeFirmBranding(database) {
  try {
    database
      .prepare(
        `UPDATE users SET firm_name = ?
         WHERE firm_name IS NULL OR TRIM(firm_name) = ''
            OR UPPER(firm_name) LIKE '%SMART%ADMIN%'
            OR UPPER(firm_name) LIKE '%SMARTADM%'
            OR LOWER(TRIM(firm_name)) = 'cigkofte'`
      )
      .run(BRAND_NAME);

    database
      .prepare(
        `UPDATE firm_settings SET menu_title = ?
         WHERE menu_title IS NULL OR TRIM(menu_title) = ''
            OR UPPER(menu_title) LIKE '%SMART%ADMIN%'
            OR UPPER(menu_title) LIKE '%SMARTADM%'
            OR LOWER(TRIM(menu_title)) = 'cigkofte'`
      )
      .run(BRAND_NAME);

    database
      .prepare(
        `UPDATE firm_settings SET
          menu_social_instagram = CASE WHEN menu_social_instagram IS NULL OR TRIM(menu_social_instagram) = '' THEN 'cigkofte' ELSE menu_social_instagram END,
          menu_social_tiktok = CASE WHEN menu_social_tiktok IS NULL OR TRIM(menu_social_tiktok) = '' THEN 'cigkofte' ELSE menu_social_tiktok END,
          menu_social_facebook = CASE WHEN menu_social_facebook IS NULL OR TRIM(menu_social_facebook) = '' THEN 'cigkofte' ELSE menu_social_facebook END`
      )
      .run();
  } catch (err) {
    console.warn("[DB] Firma marka guncellemesi atlandi:", err.message);
  }
}

function ensureAdminCatalogOnBranches(database) {
  try {
    alignAllSalesBranchesWithAdminCatalog(database);
  } catch (err) {
    console.warn("[DB] Admin kataloq şöbələrə yazılmadı:", err.message);
  }
}

function ensureDefaultExpenseTypes(database) {
  try {
    const required = ["Kira", "Elektrik", "Personel Maaşı", "Masraf"];
    const branches = database.prepare("SELECT id FROM branches WHERE COALESCE(kind, 'sales') IN ('sales', 'franchise')").all();
    const hasType = database.prepare("SELECT id FROM expense_types WHERE branch_id = ? AND name = ? LIMIT 1");
    const insertType = database.prepare("INSERT INTO expense_types (id, name, branch_id) VALUES (?, ?, ?)");
    branches.forEach((branch) => {
      required.forEach((name) => {
        if (!hasType.get(branch.id, name)) {
          insertType.run(uid("et"), name, branch.id);
        }
      });
    });
  } catch (err) {
    console.warn("[DB] Varsayilan gider turleri kontrolu atlandi:", err.message);
  }
}

export function getDbDriver() {
  return useMysql() ? "mysql" : "sqlite";
}

export function getDataDir() {
  getDb();
  return DATA_DIR;
}

export function uid(prefix = "id") {
  return `${prefix}_${randomUUID()}`;
}

function seedIfEmpty(database) {
  const row = database.prepare("SELECT COUNT(*) as c FROM users").get();
  const userCount = Number(row.c);
  if (userCount > 0) return;

  const password = bootstrapAdminPassword();
  const firmId = "U261269153";
  const branch = ensureDefaultBranch(database, firmId, "ANA HESAP");
  const branchId = branch.id;

  const hash = bcrypt.hashSync(password, 12);
  database.prepare(
    "INSERT INTO users (id, email, password_hash, firm_id, firm_name, branch, role, branch_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
  ).run("u1", (process.env.BOOTSTRAP_ADMIN_EMAIL || "admin@ugurpos.az").trim().toLowerCase(), hash, firmId, "İstanbul Çiğköfte", "ANA HESAP", "admin", branchId);

  const groups = [["g_cigkofte", "Çiğköfte"]];
  const insGroup = database.prepare("INSERT INTO `groups` (id, name, branch_id) VALUES (?, ?, ?)");
  groups.forEach((g) => insGroup.run(g[0], g[1], branchId));

  seedCigkofteProducts(database, branchId, DATA_DIR, { uid });

  if (production) return;

  database.prepare(`
    INSERT INTO customers (id, name, phone, address, note, credit_limit, debt, purchase_count, last_payment_date, branch_id)
    VALUES ('c1', 'Perakende Müşteri', '', '', '', 0, 0, 0, NULL, ?),
           ('c2', 'Ahmet Market', '5320000001', 'Ankara', 'Veresiye müşteri', 5000, 850, 12, '2026-05-20', ?),
           ('c3', 'Mehmet Bakkal', '5330000002', 'İstanbul', '', 3000, 0, 5, '2026-05-15', ?)
  `).run(branchId, branchId, branchId);

  database.prepare(`
    INSERT INTO staff (id, name, code, role, active, branch_id) VALUES
    ('s1', 'Admin', 'ADM001', 'Yönetici', 1, ?),
    ('s2', 'Kasiyer 1', 'KS001', 'Kasiyer', 1, ?)
  `).run(branchId, branchId);

  database.prepare(`
    INSERT INTO firms (id, name, phone, tax_no, balance, branch_id) VALUES
    ('f1', 'Metro Toptan', '0312 000 0000', '1234567890', 0, ?),
    ('f2', 'Anadolu Gıda', '0212 000 0000', '9876543210', 1250, ?)
  `).run(branchId, branchId);

  database.prepare(`
    INSERT INTO payment_methods (id, name, active, branch_id) VALUES
    ('pm1', 'Nakit', 1, ?), ('pm2', 'POS / Kredi Kartı', 1, ?),
    ('pm3', 'Açık Hesap', 1, ?), ('pm4', 'Parçalı Ödeme', 1, ?)
  `).run(branchId, branchId, branchId, branchId);

  database.prepare(`
    INSERT INTO income_types (id, name, branch_id) VALUES ('it1', 'Ek Satış Geliri', ?), ('it2', 'Faiz Geliri', ?)
  `).run(branchId, branchId);
  database.prepare(`
    INSERT INTO expense_types (id, name, branch_id) VALUES ('et1', 'Kira', ?), ('et2', 'Elektrik', ?), ('et3', 'Personel Maaşı', ?), ('et4', 'Masraf', ?)
  `).run(branchId, branchId, branchId, branchId);

  database.prepare(`
    INSERT INTO tasks (id, title, status, assignee, due_date, branch_id) VALUES
    ('t1', 'Stok sayımı yap', 'open', 'Admin', '2026-05-30', ?),
    ('t2', 'Yeni ürün fiyatlarını güncelle', 'done', 'Kasiyer 1', '2026-05-25', ?)
  `).run(branchId, branchId);

  database.prepare(`
    INSERT INTO notices (id, title, read_flag, date, branch_id) VALUES
    ('n1', 'E-posta İle Satış Performans Raporu', 0, '2026-05-20', ?),
    ('n2', 'İki Faktörlü Doğrulama (2FA) Yayınlandı', 0, '2026-05-18', ?),
    ('n3', 'Ürün Bazlı İskonto', 1, '2026-05-10', ?)
  `).run(branchId, branchId, branchId);

  database.prepare(`
    INSERT INTO integrations (id, name, status, description, branch_id) VALUES
    ('i1', 'E-Fatura', 'inactive', 'E-fatura entegrasyonu', ?),
    ('i2', 'Yazarkasa', 'inactive', 'ÖKC entegrasyonu', ?)
  `).run(branchId, branchId);

  console.log("Development demo database seeded.");
}

export function rowToProduct(row) {
  if (!row) return null;
  const uploadUrl = row.image_path ? productImagePublicUrl(row.branch_id, row.image_path) : null;
  let imageUrl = uploadUrl;
  if (uploadUrl && row.image_path) {
    const filePath = resolveProductImageFile(row.branch_id, row.image_path);
    if (filePath) {
      try {
        imageUrl = `${uploadUrl}?v=${fs.statSync(filePath).mtimeMs}`;
      } catch {
        imageUrl = uploadUrl;
      }
    }
  }
  return {
    id: row.id,
    barcode: row.barcode,
    stockCode: row.stock_code,
    name: row.name,
    groupId: row.group_id,
    stock: row.stock,
    criticalStock: row.critical_stock,
    vat: row.vat,
    buyPrice: row.buy_price,
    price1: row.price1,
    price2: row.price2,
    unit: row.unit || "Adet",
    onSalePage: !!row.on_sale_page,
    active: !!row.active,
    hasImage: !!uploadUrl,
    imageUrl,
    firmProductId: row.firm_product_id || null,
  };
}

export function rowToCustomer(row) {
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    phone: row.phone || "",
    address: row.address || "",
    note: row.note || "",
    creditLimit: row.credit_limit,
    debt: row.debt,
    purchaseCount: row.purchase_count,
    lastPaymentDate: row.last_payment_date,
  };
}

export function getSaleWithItems(database, saleId) {
  const sale = database.prepare("SELECT * FROM sales WHERE id = ?").get(saleId);
  if (!sale) return null;
  return saleView(sale,database.prepare("SELECT * FROM sale_items WHERE sale_id = ?").all(saleId));
}

export function loadSales(database, sql, ...params) {
  const rows = database.prepare(sql).all(...params);
  const grouped = new Map();
  for (let offset=0; offset<rows.length; offset+=500) {
    const ids = rows.slice(offset,offset+500).map(r=>r.id);
    const items = database.prepare(`SELECT * FROM sale_items WHERE sale_id IN (${ids.map(()=>"?").join(",")}) ORDER BY sale_id,id`).all(...ids);
    for (const item of items) {
      if (!grouped.has(item.sale_id)) grouped.set(item.sale_id, []);
      grouped.get(item.sale_id).push(item);
    }
  }
  return rows.map(row=>saleView(row,grouped.get(row.id)||[]));
}

function saleView(sale,items) {
  return {
    id: sale.id,
    code: sale.code,
    originalSaleId: sale.original_sale_id || null,
    createdAt: sale.created_at,
    paymentType: sale.payment_type,
    customerId: sale.customer_id,
    staffName: sale.staff_name,
    note: sale.note || "",
    discount: sale.discount,
    discountType: sale.discount_type,
    paidAmount: sale.paid_amount,
    total: sale.total,
    cashAmount: Number(sale.cash_amount || 0),
    posAmount: Number(sale.pos_amount || 0),
    paymentMethodId: sale.payment_method_id || null,
    paymentMethodName: sale.payment_method_name || null,
    clientSaleId: sale.client_sale_id || null,
    items: items.map((i) => ({
      id: i.id,
      productId: i.product_id,
      originalLineId: i.original_line_id || null,
      unitCost: i.unit_cost ?? null,
      name: i.name,
      qty: i.qty,
      price: i.price,
      discount: i.discount,
      note: i.note || "",
    })),
  };
}

function attachProductIngredients(database, products) {
  if (!products?.length) return products || [];
  try {
    const branchId = database
      .prepare("SELECT branch_id FROM products WHERE id = ?")
      .get(products[0].id)?.branch_id;
    const firmId = branchId
      ? database.prepare("SELECT firm_id FROM branches WHERE id = ?").get(branchId)?.firm_id
      : null;
    const catalog = firmId
      ? database
          .prepare("SELECT id, name FROM firm_products WHERE firm_id = ? AND active = 1")
          .all(firmId)
      : [];
    const ids = [
      ...new Set([
        ...products.map((product) => product.firmProductId).filter(Boolean),
        ...catalog.map((row) => row.id),
      ]),
    ];
    if (!ids.length) return products.map((product) => ({ ...product, ingredients: [] }));

    const placeholders = ids.map(() => "?").join(",");
    const rows = database
      .prepare(
        `SELECT firm_product_id, ingredient_name, grams
         FROM firm_product_ingredients
         WHERE firm_product_id IN (${placeholders})`
      )
      .all(...ids);
    const byFirm = new Map();
    for (const row of rows) {
      const list = byFirm.get(row.firm_product_id) || [];
      list.push({ name: row.ingredient_name, grams: Number(row.grams) || 0 });
      byFirm.set(row.firm_product_id, list);
    }
    const byName = new Map(
      catalog.map((row) => [
        String(row.name || "")
          .trim()
          .toLocaleLowerCase("tr-TR"),
        row.id,
      ])
    );
    return products.map((product) => {
      const linkedId =
        product.firmProductId ||
        byName.get(
          String(product.name || "")
            .trim()
            .toLocaleLowerCase("tr-TR")
        ) ||
        null;
      return {
        ...product,
        ingredients: linkedId ? byFirm.get(linkedId) || [] : [],
      };
    });
  } catch {
    return products.map((product) => ({ ...product, ingredients: [] }));
  }
}

export function getAllState(database, branchId, since=null) {
  if (!branchId) {
    return {
      products: [],
      customers: [],
      sales: [],
      groups: [],
      firms: [],
      staff: [],
      paymentMethods: [],
      income: [],
      expense: [],
      incomeTypes: [],
      expenseTypes: [],
      tasks: [],
      notices: [],
      stockCounts: [],
      purchaseInvoices: [],
      refundRequests: [],
      integrations: [],
      variants: [],
      subProducts: [],
      eInvoices: [],
    };
  }

  try {
    alignBranchWithAdminCatalog(database, branchId);
    repairBranchCatalogImages(database, branchId);
  } catch {
    /* şəkil təmiri satış siyahısını dayandırmasın */
  }
  const products = attachProductIngredients(
    database,
    database
      .prepare("SELECT * FROM products WHERE branch_id = ? ORDER BY name")
      .all(branchId)
      .map(rowToProduct)
  );
  const customers = database
    .prepare("SELECT * FROM customers WHERE branch_id = ? ORDER BY name")
    .all(branchId)
    .map(rowToCustomer);
  const timeFilter=since?" AND created_at>=?":"";
  const params=since?[branchId,since]:[branchId];
  const sales=loadSales(database,"SELECT * FROM sales WHERE branch_id=?"+timeFilter+" ORDER BY created_at DESC",...params);
  const customerPayments=database.prepare("SELECT * FROM customer_payments WHERE branch_id=?"+timeFilter).all(...params)
    .map(r=>({id:r.id,customerId:r.customer_id,amount:Number(r.amount),createdAt:r.created_at}));
  const groups = database
    .prepare("SELECT * FROM `groups` WHERE branch_id = ? ORDER BY name")
    .all(branchId)
    .map((r) => ({ id: r.id, name: r.name }));
  const firms = database
    .prepare("SELECT * FROM firms WHERE branch_id = ? ORDER BY name")
    .all(branchId)
    .map((r) => ({
      id: r.id,
      name: r.name,
      phone: r.phone || "",
      taxNo: r.tax_no || "",
      balance: r.balance,
    }));
  const staff = database
    .prepare("SELECT * FROM staff WHERE branch_id = ? ORDER BY name")
    .all(branchId)
    .map((r) => ({
      id: r.id,
      name: r.name,
      surname: r.surname || "",
      login: r.login || "",
      hasPassword: !!r.password_hash,
      code: r.code || "",
      role: r.role || "",
      active: !!r.active,
      canCashExpense: !!r.can_cash_expense,
      salary: Number(r.salary || 0),
      phone: r.phone || "",
      startedAt: r.started_at || "",
    }));
  let paymentMethods = [];
  try {
    const branch = database.prepare("SELECT firm_id FROM branches WHERE id = ?").get(branchId);
    if (branch?.firm_id) {
      paymentMethods = database
        .prepare("SELECT * FROM firm_payment_methods WHERE firm_id = ? ORDER BY sort_order, name")
        .all(branch.firm_id)
        .map((r) => ({
          id: r.id,
          name: r.name,
          active: !!r.active,
          sort: Number(r.sort_order || 0),
        }));
    }
  } catch {
    paymentMethods = database
      .prepare("SELECT * FROM payment_methods WHERE branch_id = ?")
      .all(branchId)
      .map((r) => ({
        id: r.id,
        name: r.name,
        active: !!r.active,
      }));
  }
  const income = database
    .prepare("SELECT * FROM income_entries WHERE branch_id = ? ORDER BY date DESC")
    .all(branchId)
    .map((r) => ({
      id: r.id,
      title: r.title,
      amount: r.amount,
      typeId: r.type_id,
      date: r.date,
    }));
  const expense = database
    .prepare("SELECT * FROM expense_entries WHERE branch_id = ? ORDER BY date DESC")
    .all(branchId)
    .map((r) => ({
      id: r.id,
      title: r.title,
      amount: r.amount,
      typeId: r.type_id,
      date: r.date,
      clientId: r.client_id || null,
    }));
  const incomeTypes = database
    .prepare("SELECT * FROM income_types WHERE branch_id = ?")
    .all(branchId)
    .map((r) => ({ id: r.id, name: r.name }));
  const expenseTypes = database
    .prepare("SELECT * FROM expense_types WHERE branch_id = ?")
    .all(branchId)
    .map((r) => ({ id: r.id, name: r.name }));
  const tasks = database
    .prepare("SELECT * FROM tasks WHERE branch_id = ? ORDER BY due_date DESC")
    .all(branchId)
    .map((r) => ({
      id: r.id,
      title: r.title,
      status: r.status,
      assignee: r.assignee || "",
      dueDate: r.due_date || "",
    }));
  const notices = database
    .prepare("SELECT * FROM notices WHERE branch_id = ? ORDER BY date DESC")
    .all(branchId)
    .map((r) => ({
      id: r.id,
      title: r.title,
      read: !!r.read_flag,
      date: r.date,
    }));
  const stockCounts = database
    .prepare("SELECT * FROM stock_counts WHERE branch_id = ? ORDER BY date DESC")
    .all(branchId)
    .map((r) => ({
      id: r.id,
      productId: r.product_id,
      productName: r.product_name,
      previous: r.previous_stock,
      counted: r.counted,
      difference: r.difference,
      note: r.note || "",
      date: r.date,
    }));
  const purchaseInvoices = database
    .prepare("SELECT * FROM purchase_invoices WHERE branch_id = ? ORDER BY date DESC")
    .all(branchId)
    .map((r) => ({
      id: r.id,
      invoiceNo: r.invoice_no,
      firmId: r.firm_id,
      firmName: r.firm_name || "",
      total: r.total,
      date: r.date,
    }));
  const refundRequests = database
    .prepare("SELECT * FROM refund_requests WHERE branch_id = ? ORDER BY date DESC")
    .all(branchId)
    .map((r) => ({
      id: r.id,
      productName: r.product_name || "",
      reason: r.reason || "",
      status: r.status,
      date: r.date,
    }));
  const integrations = database
    .prepare("SELECT * FROM integrations WHERE branch_id = ?")
    .all(branchId)
    .map((r) => ({
      id: r.id,
      name: r.name,
      status: r.status,
      description: r.description || "",
    }));
  const variants = database
    .prepare("SELECT * FROM variants WHERE branch_id = ?")
    .all(branchId)
    .map((r) => ({
      id: r.id,
      productId: r.product_id,
      name: r.name,
      sku: r.sku || "",
      price: r.price,
      stock: r.stock,
    }));
  const subProducts = database
    .prepare("SELECT * FROM sub_products WHERE branch_id = ?")
    .all(branchId)
    .map((r) => ({
      id: r.id,
      parentProductId: r.parent_product_id,
      name: r.name,
      qty: r.qty,
    }));
  const eInvoices = database
    .prepare("SELECT * FROM e_invoices WHERE branch_id = ? ORDER BY date DESC")
    .all(branchId)
    .map((r) => ({
      id: r.id,
      direction: r.direction,
      invoiceNo: r.invoice_no || "",
      customerName: r.customer_name || "",
      total: r.total,
      status: r.status,
      date: r.date,
    }));

  const branchRow = database.prepare("SELECT * FROM branches WHERE id = ?").get(branchId);

  let cashWithdrawals = [];
  try {
    cashWithdrawals = database
      .prepare("SELECT * FROM cash_withdrawals WHERE branch_id = ? ORDER BY created_at DESC")
      .all(branchId)
      .map((r) => ({
        id: r.id,
        staffId: r.staff_id || null,
        staffName: r.staff_name,
        amount: Number(r.amount),
        reason: r.reason,
        note: r.note || "",
        createdAt: r.created_at,
        clientId: r.client_id || null,
      }));
  } catch {
    cashWithdrawals = [];
  }

  return {
    salesSince:since,
    products,
    customers,
    customerPayments,
    sales,
    groups,
    firms,
    staff,
    paymentMethods,
    income,
    expense,
    incomeTypes,
    expenseTypes,
    tasks,
    notices,
    stockCounts,
    purchaseInvoices,
    refundRequests,
    integrations,
    variants,
    subProducts,
    eInvoices,
    cashWithdrawals,
    branchSettings: branchRow
      ? {
          businessOpenTime: branchRow.business_open_time || branchRow.menu_open_time || "08:00",
          businessCloseTime: branchRow.business_close_time || branchRow.menu_close_time || "17:00",
        }
      : { businessOpenTime: "08:00", businessCloseTime: "17:00" },
  };
}

export { rowToBranch };
