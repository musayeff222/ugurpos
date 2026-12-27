import jwt from "jsonwebtoken";
import { getJwtSecret } from "../utils/securityConfig.js";
import { getDb } from "../db/index.js";

const JWT_SECRET = getJwtSecret();

export function signToken(payload) {
  return jwt.sign(payload, JWT_SECRET, { algorithm: "HS256", expiresIn: "7d" });
}

export function signAdminToken(user, branchId, branchName, options = {}) {
  return signToken({
    id: user.id,
    email: user.email,
    firmId: user.firm_id,
    firmName: user.firm_name,
    branchId: branchId || user.branch_id,
    branchName: branchName || user.branch,
    role: user.role || "admin",
    loginType: "admin",
    impersonating: !!options.impersonating,
    branchKind: options.branchKind || "sales",
  });
}

export function signBranchToken(branch, firmName) {
  return signToken({
    id: `branch_${branch.id}`,
    email: branch.email,
    firmId: branch.firm_id,
    firmName,
    branchId: branch.id,
    branchName: branch.name,
    branchNo: branch.code ? String(parseInt(branch.code, 10) || branch.code) : "",
    role: "branch",
    loginType: "branch",
    branchKind: branch.kind === "production" ? "production" : "sales",
  });
}

export function signElemanToken(person) {
  return signToken({
    id: `eleman_${person.id}`,
    email: person.login,
    firmId: person.firm_id,
    elemanId: person.id,
    staffName: `${person.first_name || ""} ${person.last_name || ""}`.trim(),
    role: "eleman",
    loginType: "eleman",
  });
}

export function signStaffToken(staff, branch, firmName, options = {}) {
  const payload = {
    id: `staff_${staff.id}`,
    email: staff.login,
    firmId: branch.firm_id,
    firmName,
    branchId: branch.id,
    branchName: branch.name,
    branchNo: branch.code ? String(parseInt(branch.code, 10) || branch.code) : "",
    staffId: staff.id,
    staffName: `${staff.name || ""} ${staff.surname || ""}`.trim() || staff.name,
    staffRole: staff.role || "Kasiyer",
    canCashExpense: !!staff.can_cash_expense,
    role: "staff",
    loginType: "staff",
    impersonating: !!options.impersonating,
  };
  if (options.impersonating) {
    payload.returnToBranchId = options.returnToBranchId || branch.id;
  }
  return signToken(payload);
}

function readAuthToken(req) {
  const header = req.headers.authorization;
  if (header?.startsWith("Bearer ")) return header.slice(7);
  return null;
}

export function authMiddleware(req, res, next) {
  const token = readAuthToken(req);
  if (!token) {
    return res.status(401).json({ error: "Unauthorized" });
  }
  try {
    const user = jwt.verify(token, JWT_SECRET, { algorithms: ["HS256"] });
    const db = getDb();
    if (user.role === "admin") {
      if (!db.prepare("SELECT id FROM users WHERE id = ? AND firm_id = ? AND role = 'admin'").get(user.id, user.firmId)) throw new Error("Account disabled");
    } else if (user.role === "branch" || user.role === "sync" || user.role === "staff") {
      if (!db.prepare("SELECT id FROM branches WHERE id = ? AND firm_id = ? AND active = 1").get(user.branchId, user.firmId)) throw new Error("Branch disabled");
      if (user.role === "staff") {
        const staff = db.prepare("SELECT * FROM staff WHERE id = ? AND branch_id = ? AND active = 1").get(user.staffId, user.branchId);
        if (!staff) throw new Error("Staff disabled");
        user.staffRole = staff.role;
        user.canCashExpense = !!staff.can_cash_expense;
      }
    } else if (user.role === "eleman") {
      if (!db.prepare("SELECT id FROM eleman_people WHERE id = ? AND firm_id = ? AND blocked = 0").get(user.elemanId, user.firmId)) throw new Error("Account disabled");
    } else {
      throw new Error("Unknown role");
    }
    if (user.role === "sync") {
      const pathname = req.originalUrl.split("?")[0];
      const allowed = new Set(["/api/sales", "/api/cash-withdrawals", "/api/expense", "/api/staff/shifts/open", "/api/staff/shifts/close"]);
      if (req.method !== "POST" || !allowed.has(pathname)) return res.status(403).json({ error: "Sync permission denied" });
    }
    req.user = user;
    next();
  } catch {
    return res.status(401).json({ error: "Invalid token" });
  }
}

export function signSyncToken(branch, firmName, staffId = null) {
  return signToken({ id: `sync_${branch.id}`, firmId: branch.firm_id, firmName, branchId: branch.id, branchName: branch.name, staffId, role: "sync", loginType: "sync" });
}
