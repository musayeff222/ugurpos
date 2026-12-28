import { pricePerUnit, cents } from "../../shared/ledger.js";
import { Router } from "express";
import { getDb, uid, rowToProduct } from "../db/index.js";
import {
  getDefaultFirmSettings,
  ensureFirmSettings,
  resolveFirmByMenuSlug,
  rowToFirmMenu,
  enrichMenuBranch,
  getBranchForFirmMenu,
} from "../utils/qrMenu.js";
import { loadQrOrder, listQrOrdersByDevice } from "../utils/qrOrderService.js";
import { sanitizeDeviceId } from "../utils/deviceId.js";
import {
  resolveProductImageFile,
  contentTypeForImagePath,
} from "../utils/productImage.js";
import { repairBranchCatalogImages } from "../utils/catalogImage.js";
import { alignBranchWithAdminCatalog } from "../utils/firmCatalog.js";
import {
  resolveMenuLogoFile,
} from "../utils/menuLogo.js";
import { isMenuOpen, resolveMenuHours } from "../utils/menuHours.js";
import { buildDeliveryOrderNote } from "../utils/orderAddress.js";
import { logActivity } from "../utils/activityLog.js";
import { notifyTelegram } from "../utils/telegram.js";
import { sql as SQL } from "../db/dialect.js";

const router = Router();

function sendProductImage(req, res, firmRow) {
  const db = getDb();
  const branch = getBranchForFirmMenu(db, firmRow.firm_id, req.params.branchId);
  if (!branch) return res.status(404).end();

  try {
    alignBranchWithAdminCatalog(db, branch.id);
    repairBranchCatalogImages(db, branch.id);
  } catch {
    /* şəkil təmiri menyunu dayandırmasın */
  }
  const product = db
    .prepare(
      "SELECT image_path, stock_code, barcode FROM products WHERE id = ? AND branch_id = ? AND active = 1 AND on_sale_page = 1"
    )
    .get(req.params.productId, branch.id);
  if (!product) return res.status(404).end();

  const filePath = product.image_path
    ? resolveProductImageFile(branch.id, product.image_path)
    : null;
  if (!filePath) return res.status(404).end();
  const contentPath = product.image_path;

  res.setHeader("Content-Type", contentTypeForImagePath(contentPath || "x.jpg"));
  res.setHeader("Cache-Control", "public, max-age=86400");
  res.sendFile(filePath);
}

function getFirmName(db, firmId) {
  const user = db.prepare("SELECT firm_name FROM users WHERE firm_id = ? LIMIT 1").get(firmId);
  return user?.firm_name || "Firma";
}

function bootstrapFirmSettings(db) {
  const user = db.prepare("SELECT firm_id, firm_name FROM users LIMIT 1").get();
  if (user) ensureFirmSettings(db, user.firm_id, user.firm_name);
}

function requirePublicMenu(db, slug, res) {
  bootstrapFirmSettings(db);
  const firmRow = slug ? resolveFirmByMenuSlug(db, slug) : getDefaultFirmSettings(db);
  if (!firmRow) {
    res.status(404).json({
      error: "Menü henüz kurulmamış. Admin panelden giriş yapıp QR Menü sayfasını açın.",
    });
    return null;
  }
  if (!firmRow.menu_enabled) {
    res.status(403).json({
      error: "Menü kapalı. Admin panel → QR Menü → “QR menü aktif” seçeneğini açıp kaydedin.",
    });
    return null;
  }
  return firmRow;
}

function sendFirmMenu(db, res, firmRow) {
  const firmName = getFirmName(db, firmRow.firm_id);
  const branches = db
    .prepare(
      `SELECT * FROM branches
       WHERE firm_id = ? AND active = 1 AND menu_enabled = 1 AND COALESCE(kind, 'sales') IN ('sales', 'franchise')
       ORDER BY ${SQL.branchOrder()}, name`
    )
    .all(firmRow.firm_id)
    .map((row) => enrichMenuBranch(row, firmRow));

  res.json({
    firm: rowToFirmMenu(firmRow, firmName),
    branches,
  });
}

function sendBranchMenu(db, res, firmRow, branchId) {
  const branch = getBranchForFirmMenu(db, firmRow.firm_id, branchId);
  if (!branch) return res.status(404).json({ error: "Şube bulunamadı veya menüde değil" });

  const groups = db
    .prepare("SELECT id, name FROM `groups` WHERE branch_id = ? ORDER BY name")
    .all(branch.id);
  try {
    alignBranchWithAdminCatalog(db, branch.id);
    repairBranchCatalogImages(db, branch.id);
  } catch {
    /* şəkil təmiri menyunu dayandırmasın */
  }
  const products = db
    .prepare(
      "SELECT * FROM products WHERE branch_id = ? AND active = 1 AND on_sale_page = 1 ORDER BY name"
    )
    .all(branch.id)
    .map(rowToProduct);

  res.json({
    firm: rowToFirmMenu(firmRow, getFirmName(db, firmRow.firm_id)),
    branch: enrichMenuBranch(branch, firmRow),
    groups,
    products,
  });
}

function generateQrOrderCode() {
  const now = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  return `Q${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
}

function createOrder(db, res, firmRow, branchId, body) {
  const branch = getBranchForFirmMenu(db, firmRow.firm_id, branchId);
  if (!branch) return res.status(404).json({ error: "Şube bulunamadı" });
  if (body.branchId && body.branchId !== branch.id) {
    return res.status(400).json({ error: "Sipariş seçilen şube ile uyuşmuyor" });
  }
  if (!branch.menu_accept_orders) {
    return res.status(400).json({ error: "Bu şube şu an sipariş kabul etmiyor" });
  }

  const hours = resolveMenuHours(branch, firmRow);
  if (!isMenuOpen(hours.openTime, hours.closeTime)) {
    return res.status(400).json({ error: "Şube şu an kapalı. Çalışma saatleri dışında sipariş verilemez." });
  }

  const { customerName, customerPhone, tableNo, deliveryAddress, note, deliveryLat, deliveryLng, items, deviceId } =
    body;
  if (!Array.isArray(items) || items.length === 0 || items.length > 100) {
    return res.status(400).json({ error: "Sepet boş" });
  }
  if (typeof customerName !== "string" || !customerName.trim() || customerName.length > 200) {
    return res.status(400).json({ error: "Ad soyad gerekli" });
  }
  if (typeof customerPhone !== "string" || !customerPhone.trim() || customerPhone.length > 40) {
    return res.status(400).json({ error: "Teslimat için telefon gerekli" });
  }

  const address = String(deliveryAddress ?? tableNo ?? "").trim().slice(0, 1000);
  if (!address) {
    return res.status(400).json({ error: "Teslimat adresi gerekli" });
  }

  const orderNote = buildDeliveryOrderNote(note, deliveryLat, deliveryLng);
  const safeDeviceId = sanitizeDeviceId(deviceId);
  if (!safeDeviceId) return res.status(400).json({ error: "Cihaz kimliyi lazımdır" });

  const productLookup = db.prepare(
    "SELECT * FROM products WHERE id = ? AND branch_id = ? AND active = 1 AND on_sale_page = 1"
  );
  const orderId = uid("qo");
  const orderCode = generateQrOrderCode();
  let total = 0;
  const lineItems = [];

  for (const line of items) {
    if (!line || typeof line.productId !== "string") return res.status(400).json({ error: "Məhsul düzgün deyil" });
    const product = productLookup.get(line.productId, branch.id);
    if (!product) return res.status(400).json({ error: "Geçersiz ürün" });
    const qty = Number(line.qty);
    if (!Number.isFinite(qty) || qty < 1 || qty > 1000) return res.status(400).json({ error: "Miqdar düzgün deyil" });
    const price = pricePerUnit(product.price1,product.unit);
    total += qty * price;
    lineItems.push({
      id: uid("qoi"),
      productId: product.id,
      name: product.name,
      qty,
      price,
      note: line.note || "",
    });
  }

  const tx = db.transaction(() => {
    db.prepare(
      `INSERT INTO qr_orders (id, branch_id, code, status, customer_name, customer_phone, table_no, note, total, device_id)
       VALUES (?, ?, ?, 'pending', ?, ?, ?, ?, ?, ?)`
    ).run(
      orderId,
      branch.id,
      orderCode,
      customerName.trim(),
      customerPhone?.trim() || "",
      address,
      orderNote,
      cents(total)/100,
      safeDeviceId
    );

    const insItem = db.prepare(
      "INSERT INTO qr_order_items (id, order_id, product_id, name, qty, price, note) VALUES (?, ?, ?, ?, ?, ?, ?)"
    );
    lineItems.forEach((item) => {
      insItem.run(item.id, orderId, item.productId, item.name, item.qty, item.price, item.note);
    });
  });

  tx();
  logActivity(db, {
    firmId: firmRow.firm_id,
    branchId: branch.id,
    branchName: branch.name,
    type: "qr_order",
    title: `Yeni web siparişi: ${orderCode}`,
    detail: `${customerName.trim()} · ${total}`,
    refId: orderId,
  });
  res.status(201).json(loadQrOrder(db, orderId, branch.id));
}

// Slug-free routes (tek link: /m)
router.get("/menu", (req, res) => {
  const db = getDb();
  const firmRow = requirePublicMenu(db, null, res);
  if (!firmRow) return;
  sendFirmMenu(db, res, firmRow);
});

router.get("/menu/logo", (req, res) => {
  const db = getDb();
  const firmRow = requirePublicMenu(db, null, res);
  if (!firmRow) return;
  if (!firmRow.menu_logo_path) return res.status(404).end();

  const filePath = resolveMenuLogoFile(firmRow.firm_id, firmRow.menu_logo_path);
  if (!filePath) return res.status(404).end();

  res.setHeader("Content-Type", contentTypeForImagePath(firmRow.menu_logo_path));
  res.setHeader("Cache-Control", "no-cache");
  res.sendFile(filePath);
});

router.get("/menu/branches/:branchId", (req, res) => {
  const db = getDb();
  const firmRow = requirePublicMenu(db, null, res);
  if (!firmRow) return;
  sendBranchMenu(db, res, firmRow, req.params.branchId);
});

router.get("/menu/branches/:branchId/products/:productId/image", (req, res) => {
  const db = getDb();
  const firmRow = requirePublicMenu(db, null, res);
  if (!firmRow) return;
  sendProductImage(req, res, firmRow);
});

router.post("/menu/branches/:branchId/orders", (req, res) => {
  const db = getDb();
  const firmRow = requirePublicMenu(db, null, res);
  if (!firmRow) return;
  createOrder(db, res, firmRow, req.params.branchId, req.body);
});

// Eski slug'lı linkler (geriye uyumluluk)
router.get("/menu/:slug", (req, res) => {
  if (req.params.slug === "branches") return res.status(404).json({ error: "Geçersiz menü adresi" });
  const db = getDb();
  const firmRow = requirePublicMenu(db, req.params.slug, res);
  if (!firmRow) return;
  sendFirmMenu(db, res, firmRow);
});

router.get("/menu/:slug/branches/:branchId", (req, res) => {
  const db = getDb();
  const firmRow = requirePublicMenu(db, req.params.slug, res);
  if (!firmRow) return;
  sendBranchMenu(db, res, firmRow, req.params.branchId);
});

router.get("/menu/:slug/branches/:branchId/products/:productId/image", (req, res) => {
  const db = getDb();
  const firmRow = requirePublicMenu(db, req.params.slug, res);
  if (!firmRow) return;
  sendProductImage(req, res, firmRow);
});

router.post("/menu/:slug/branches/:branchId/orders", (req, res) => {
  const db = getDb();
  const firmRow = requirePublicMenu(db, req.params.slug, res);
  if (!firmRow) return;
  createOrder(db, res, firmRow, req.params.branchId, req.body);
});

router.get("/orders/:orderId", (req, res) => {
  const db = getDb();
  const deviceId = sanitizeDeviceId(req.get("X-Ugurpos-Device"));
  if (!deviceId || !db.prepare("SELECT id FROM qr_orders WHERE id = ? AND device_id = ?").get(req.params.orderId, deviceId)) return res.status(404).json({ error: "Sipariş bulunamadı" });
  const order = loadQrOrder(db, req.params.orderId);
  if (!order) return res.status(404).json({ error: "Sipariş bulunamadı" });
  res.json(order);
});

router.post("/franchise-apply", (req, res) => {
  const name = String(req.body?.name || "").trim();
  const phone = String(req.body?.phone || "").trim();
  const city = String(req.body?.city || "").trim();
  const budget = String(req.body?.budget || "").trim();
  const experience = String(req.body?.experience || "").trim() === "yes" ? "yes" : "no";
  const note = String(req.body?.note || "").trim();

  if (!name || !phone || !city) {
    return res.status(400).json({ error: "Ad, telefon və şəhər lazımdır" });
  }

  const db = getDb();
  bootstrapFirmSettings(db);
  const firmRow = getDefaultFirmSettings(db);
  const firmId = firmRow?.firm_id || "firm";
  const id = uid("fr");
  const now = new Date().toISOString();
  const createdAt = db.dialect === "mysql" ? now.slice(0, 19).replace("T", " ") : now;

  db.prepare(
    `INSERT INTO franchise_applications (id, firm_id, name, phone, city, budget, experience, note, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(id, firmId, name, phone, city, budget || "40-60", experience, note || null, createdAt);

  logActivity(db, {
    firmId,
    type: "franchise_apply",
    title: `${name} franchise müraciəti`,
    detail: `${phone} · ${city} · ${budget || "40-60"}`,
    refId: id,
  });
  notifyTelegram(
    [
      "FRANCHISE MURACIET",
      `Ad: ${name}`,
      `Telefon: ${phone}`,
      `Seher: ${city}`,
      budget && `Budce: ${budget}`,
      `Tecrube: ${experience === "yes" ? "Beli" : "Xeyr"}`,
      note && `Qeyd: ${note}`,
    ]
      .filter(Boolean)
      .join("\n")
  );

  res.json({ ok: true, id });
});

router.get("/my-orders", (req, res) => {
  const db = getDb();
  const deviceId = sanitizeDeviceId(req.get("X-Ugurpos-Device"));
  if (!deviceId) return res.status(400).json({ error: "Cihaz kimliği gerekli" });
  const orders = listQrOrdersByDevice(db, deviceId, 30);
  res.json({ orders });
});

export default router;
