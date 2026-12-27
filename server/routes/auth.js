import { Router } from "express";
import bcrypt from "bcryptjs";
import { isRetiredPassword, production } from "../utils/securityConfig.js";
import { getDb } from "../db/index.js";
import { rowToBranch } from "../db/migrate-branches.js";
import { signAdminToken, signBranchToken, signElemanToken, signStaffToken, signSyncToken, authMiddleware } from "../middleware/auth.js";
import { getBranchesForFirm } from "../middleware/branch.js";
import { verifyBranchPassword, findActiveBranchByLogin } from "../utils/branchAuth.js";
import { logActivity } from "../utils/activityLog.js";
import { openStaffShift } from "../utils/staffShifts.js";
import { getFirmCurrency } from "../utils/qrMenu.js";
import { findElemanByLogin, publicElemanUser } from "../utils/eleman.js";

const router = Router();

function getFirmName(db, firmId) {
  const user = db.prepare("SELECT firm_name FROM users WHERE firm_id = ? LIMIT 1").get(firmId);
  return user?.firm_name || "Firma";
}

function buildAdminResponse(db, user, branchId) {
  const branch = db.prepare("SELECT * FROM branches WHERE id = ?").get(branchId);
  const branches = getBranchesForFirm(user.firm_id);

  return {
    email: user.email,
    firmId: user.firm_id,
    firmName: user.firm_name,
    branchId: branch?.id || branchId,
    branchName: branch?.name || user.branch || "ANA HESAP",
    branchNo: branch?.code ? String(parseInt(branch.code, 10) || branch.code) : "",
    branchEmail: branch?.email || "",
    role: user.role || "admin",
    loginType: "admin",
    currency: getFirmCurrency(db, user.firm_id),
    branchKind: branch?.kind === "production" ? "production" : "sales",
    branches,
  };
}

function buildBranchResponse(db, branch) {
  const firmName = getFirmName(db, branch.firm_id);
  return {
    email: null,
    firmId: branch.firm_id,
    firmName,
    branchId: branch.id,
    branchName: branch.name,
    branchNo: branch.code ? String(parseInt(branch.code, 10) || branch.code) : "",
    email: branch.email,
    role: "branch",
    loginType: "branch",
    currency: getFirmCurrency(db, branch.firm_id),
    branchKind: branch.kind === "production" ? "production" : "sales",
    branches: [rowToBranch(branch)],
  };
}

function buildStaffResponse(db, staff, branch) {
  const firmName = getFirmName(db, branch.firm_id);
  const staffName = `${staff.name || ""} ${staff.surname || ""}`.trim() || staff.name;
  return {
    email: staff.login || "",
    firmId: branch.firm_id,
    firmName,
    branchId: branch.id,
    branchName: branch.name,
    branchNo: branch.code ? String(parseInt(branch.code, 10) || branch.code) : "",
    branchEmail: branch.email || "",
    staffId: staff.id,
    staffName,
    staffRole: staff.role || "Kasiyer",
    canCashExpense: !!staff.can_cash_expense,
    role: "staff",
    loginType: "staff",
    currency: getFirmCurrency(db, branch.firm_id),
    branches: [rowToBranch(branch)],
  };
}

router.post("/login", (req, res) => {
  const { email, password } = req.body;
  if (typeof email !== "string" || typeof password !== "string" || !email.trim() || !password || Buffer.byteLength(password) > 72) {
    return res.status(400).json({ error: "Email and password required" });
  }

  const db = getDb();
  const user = db.prepare("SELECT * FROM users WHERE email = ?").get(email.trim().toLowerCase());
  if (!user || user.role !== "admin" || (production && isRetiredPassword(password)) || !bcrypt.compareSync(password, user.password_hash)) {
    return res.status(401).json({ error: "Invalid credentials" });
  }

  const branchId =
    user.branch_id ||
    db.prepare("SELECT id FROM branches WHERE firm_id = ? AND active = 1 ORDER BY name LIMIT 1").get(user.firm_id)?.id;

  const token = signAdminToken(user, branchId);
  logActivity(db, {
    firmId: user.firm_id,
    type: "admin_login",
    title: "Admin girişi",
    detail: user.email,
  });
  res.json({
    token,
    user: buildAdminResponse(db, user, branchId),
  });
});

router.post("/branch-login", (req, res) => {
  const { email, password } = req.body;
  if (typeof email !== "string" || typeof password !== "string" || !email.trim() || !password || Buffer.byteLength(password) > 72) {
    return res.status(400).json({ error: "E-posta ve parola gerekli" });
  }

  const db = getDb();
  const branch = findActiveBranchByLogin(db, email);

  if (!branch || (production && isRetiredPassword(password)) || !verifyBranchPassword(password, branch.password_hash)) {
    return res.status(401).json({ error: "Invalid credentials" });
  }

  const firmName = getFirmName(db, branch.firm_id);
  const token = signBranchToken(branch, firmName);
  logActivity(db, {
    firmId: branch.firm_id,
    branchId: branch.id,
    branchName: branch.name,
    type: "branch_login",
    title: `${branch.name} giriş yaptı`,
    detail: branch.email,
  });
  res.json({
    token,
    user: buildBranchResponse(db, branch),
  });
});

router.post("/eleman-login", (req, res) => {
  const { login, password } = req.body || {};
  try {
    const db = getDb();
    const person = findElemanByLogin(db, login, password);
    const firmName = getFirmName(db, person.firm_id);
    const token = signElemanToken(person);
    res.json({
      token,
      user: publicElemanUser(person, firmName, getFirmCurrency(db, person.firm_id)),
    });
  } catch (err) {
    const status = err.message === "Invalid credentials" || err.message === "Bu hesab bloklanıb" ? 401 : 400;
    res.status(status).json({ error: err.message });
  }
});

router.get("/staff-for-login", (req, res) => {
  const branchEmail = req.query.branchEmail?.trim();
  if (!branchEmail) {
    return res.status(400).json({ error: "Filial e-poçtu lazımdır" });
  }

  const db = getDb();
  const branch = findActiveBranchByLogin(db, branchEmail);
  if (!branch) {
    return res.status(404).json({ error: "Filial tapılmadı" });
  }

  const rows = db
    .prepare(
      `SELECT id, name, surname, login, role FROM staff
       WHERE branch_id = ? AND active = 1 AND password_hash IS NOT NULL AND password_hash != ''
       ORDER BY name, surname`
    )
    .all(branch.id);

  res.json(
    rows.map((row) => ({
      id: row.id,
      name: row.name,
      surname: row.surname || "",
      login: row.login || "",
      role: row.role || "Kasiyer",
      hasPassword: true,
    }))
  );
});

router.post("/staff-login", (req, res) => {
  const { login, password, staffId } = req.body;
  if (typeof password !== "string" || !password || Buffer.byteLength(password) > 72) {
    return res.status(400).json({ error: "Login ve parola gerekli" });
  }

  const db = getDb();
  let staff = null;

  if (staffId) {
    staff = db.prepare("SELECT * FROM staff WHERE id = ? AND active = 1").get(staffId);
  } else if (login?.trim()) {
    const normalizedLogin = login.trim().toLowerCase();
    staff = db.prepare("SELECT * FROM staff WHERE login = ? AND active = 1 LIMIT 1").get(normalizedLogin);
  } else {
    return res.status(400).json({ error: "Personal seçin veya login girin" });
  }

  if (!staff || !staff.password_hash || !bcrypt.compareSync(password, staff.password_hash)) {
    return res.status(401).json({ error: "Invalid credentials" });
  }

  const branch = db.prepare("SELECT * FROM branches WHERE id = ? AND active = 1").get(staff.branch_id);
  if (!branch) return res.status(403).json({ error: "Şube aktif değil" });

  const firmName = getFirmName(db, branch.firm_id);
  const staffName = `${staff.name || ""} ${staff.surname || ""}`.trim() || staff.name;
  const shift = openStaffShift(db, {
    staffId: staff.id,
    branchId: branch.id,
    staffName,
  });
  const token = signStaffToken(staff, branch, firmName);
  logActivity(db, {
    firmId: branch.firm_id,
    branchId: branch.id,
    branchName: branch.name,
    type: "staff_login",
    title: `${staff.name} giriş yaptı`,
    detail: staff.login || staff.id,
  });
  res.json({
    token,
    user: {
      ...buildStaffResponse(db, staff, branch),
      shiftStartedAt: shift?.started_at || new Date().toISOString(),
    },
  });
});

function isDesktopClient(req) {
  return req.get("x-ugurpos-desktop") === "1";
}

router.get("/offline-staff", authMiddleware, (req, res) => {
  if (!["branch", "staff"].includes(req.user.role) || !isDesktopClient(req)) return res.status(404).json({ error: "Not found" });
  const branchId = req.user?.branchId;
  if (!branchId) return res.status(403).json({ error: "Şube seçimi gerekli" });

  const db = getDb();
  const branch = db.prepare("SELECT * FROM branches WHERE id = ? AND active = 1").get(branchId);
  if (!branch || (req.user.firmId && branch.firm_id !== req.user.firmId)) {
    return res.status(404).json({ error: "Filial tapılmadı" });
  }

  const firmName = getFirmName(db, branch.firm_id);
  const ownStaffId = req.user.role === "staff" ? req.user.staffId : null;
  const rows = db
    .prepare(
      `SELECT id, name, surname, login, role, can_cash_expense, password_hash
       FROM staff
       WHERE branch_id = ? AND active = 1 AND password_hash IS NOT NULL AND password_hash != ''
       ${ownStaffId ? 'AND id = ?' : ''}
       ORDER BY name, surname`
    )
    .all(...(ownStaffId ? [branch.id, ownStaffId] : [branch.id]));

  res.json({
    syncToken: signSyncToken(branch, firmName, ownStaffId),
    syncStaffId: ownStaffId,
    branch: {
      id: branch.id,
      firmId: branch.firm_id,
      firmName,
      name: branch.name,
      branchNo: branch.code ? String(parseInt(branch.code, 10) || branch.code) : "",
      email: branch.email || "",
      currency: getFirmCurrency(db, branch.firm_id),
      kind: branch.kind === "production" ? "production" : "sales",
    },
    staff: rows.map((row) => ({
      id: row.id,
      name: row.name,
      surname: row.surname || "",
      login: row.login || "",
      role: row.role || "Kasiyer",
      canCashExpense: !!row.can_cash_expense,
      passwordHash: row.password_hash,
    })),
  });
});

router.get("/me", authMiddleware, (req, res) => {
  const db = getDb();

  if (req.user.loginType === "staff" || req.user.role === "staff") {
    const staff = db.prepare("SELECT * FROM staff WHERE id = ?").get(req.user.staffId);
    const branch = db.prepare("SELECT * FROM branches WHERE id = ?").get(req.user.branchId);
    if (!staff || !branch) return res.status(404).json({ error: "Staff not found" });
    return res.json({
      user: {
        ...buildStaffResponse(db, staff, branch),
        impersonating: !!req.user.impersonating,
        returnToBranchId: req.user.returnToBranchId || branch.id,
      },
    });
  }

  if (req.user.loginType === "branch" || req.user.role === "branch") {
    const branch = db.prepare("SELECT * FROM branches WHERE id = ?").get(req.user.branchId);
    if (!branch) return res.status(404).json({ error: "Branch not found" });
    return res.json({ user: buildBranchResponse(db, branch) });
  }

  const user = db.prepare("SELECT * FROM users WHERE id = ?").get(req.user.id);
  if (!user) return res.status(404).json({ error: "User not found" });
  res.json({
    user: {
      ...buildAdminResponse(db, user, req.user.branchId),
      impersonating: !!req.user.impersonating,
    },
  });
});

router.get("/branches", authMiddleware, (req, res) => {
  const db = getDb();

  if (req.user.role === "branch" || req.user.role === "staff" || req.user.impersonating) {
    const branch = db.prepare("SELECT * FROM branches WHERE id = ?").get(req.user.branchId);
    return res.json(branch ? [rowToBranch(branch)] : []);
  }

  res.json(getBranchesForFirm(req.user.firmId));
});

export default router;
