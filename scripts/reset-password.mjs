// Run in the intended environment only; an explicit password is supplied through env.
import bcrypt from "bcryptjs";
import { getDb } from "../server/db/index.js";
const [accountType, email] = process.argv.slice(2);
const password = process.env.RESET_ACCOUNT_PASSWORD;
if (!["admin", "branch"].includes(accountType) || !email || !password || password.length < 12 || Buffer.byteLength(password) > 72) {
  console.error("Usage: RESET_ACCOUNT_PASSWORD=<12–72 bytes> node scripts/reset-password.mjs admin|branch <email>");
  process.exit(1);
}
const db = getDb();
const table = accountType === "admin" ? "users" : "branches";
const result = db.prepare(`UPDATE ${table} SET password_hash = ? WHERE LOWER(email) = ?${accountType === "admin" ? " AND role = 'admin'" : ""}`)
  .run(bcrypt.hashSync(password, 12), email.trim().toLowerCase());
if (result.changes !== 1) throw new Error("Exactly one account must match");
console.log("Password updated. Rotate JWT_SECRET to invalidate existing sessions if needed.");
