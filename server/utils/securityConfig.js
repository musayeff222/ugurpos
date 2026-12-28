import { hostingerKey } from "./hostingerKey.js";
import { PROJECT_ROOT } from "./uploadsDir.js";
import { randomBytes, createHash } from "node:crypto";

export const production = process.env.NODE_ENV === "production" || !!process.env.VERCEL;

export function getJwtSecret() {
  const value = process.env.JWT_SECRET;
  if (value && value.length >= 32 && !/change|degistir|example|placeholder/i.test(value)) return value;
  if (production && !process.env.VERCEL) {
    const stored = hostingerKey(PROJECT_ROOT);
    if (stored) return stored;
  }
  if (production) throw new Error("JWT_SECRET must be a unique random secret of at least 32 characters");
  // Ephemeral development secret: never silently use the same secret across installations.
  return randomBytes(48).toString("hex");
}

export function bootstrapAdminPassword() {
  const value = process.env.BOOTSTRAP_ADMIN_PASSWORD;
  if (!value || value.length < 12 || Buffer.byteLength(value) > 72 || isRetiredPassword(value)) {
    throw new Error("An empty database requires BOOTSTRAP_ADMIN_PASSWORD (12–72 bytes)");
  }
  return value;
}

export function randomInitialPassword() {
  return randomBytes(32).toString("base64url");
}

const retiredPasswordHashes = new Set(["240be518fabd2724ddb6f04eeb1da5967448d7e831c08c8fa822809f74c720a9", "f3269874394d97a676ffad7b9a271e15b98401f0d3e17396173741676fdfb975"]);
export function isRetiredPassword(password) {
  return typeof password === "string" && retiredPasswordHashes.has(createHash("sha256").update(password).digest("hex"));
}
