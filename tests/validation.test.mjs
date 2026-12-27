import test from "node:test";
import assert from "node:assert/strict";
import { validateSaleLines, saleTotals, finiteNumber } from "../server/utils/saleValidation.js";
import { resolvePaymentAmounts } from "../server/utils/salePayments.js";
import { getJwtSecret } from "../server/utils/securityConfig.js";
const db = { prepare() { return { get(id, branch) { return branch === "a" && id === "p" ? { name: "Product", price1: 10, price2: 8, unit: "qram" } : null; } }; } };
const line = { productId: "p", qty: 500, price: .01, name: "fake" };
test("server validates per-gram pricing and authoritative name", () => {
  const items = validateSaleLines(db, "a", [line]);
  assert.equal(items[0].name, "Product");
  assert.equal(saleTotals(items).subtotal, 5);
});
test("rejects foreign products, manipulated prices and bad quantities", () => {
  assert.throws(() => validateSaleLines(db, "b", [line]));
  assert.throws(() => validateSaleLines(db, "a", [{...line, price: .001}]));
  for (const qty of [0, -1, Infinity, NaN, "", null]) assert.throws(() => validateSaleLines(db, "a", [{...line, qty}]));
});
test("rejects excessive discounts and invalid split payment", () => {
  const items = validateSaleLines(db, "a", [line]);
  assert.throws(() => saleTotals(items, 101, "Yüzde"));
  assert.throws(() => saleTotals(items, 6, "AZN"));
  assert.throws(() => resolvePaymentAmounts("partial", 5, -1, 6));
  assert.throws(() => finiteNumber(Infinity, "amount"));
  assert.deepEqual(resolvePaymentAmounts("partial", 5, 2, 3), {cash:2,pos:3});
});
test("refunds require catalog product and positive quantity", () => {
  assert.throws(() => validateSaleLines(db, "a", [{...line, productId:null}], {refund:true}));
  assert.throws(() => validateSaleLines(db, "a", [{...line, qty:-1}], {refund:true}));
});
test("generated development JWT keys are not constant", () => {
  if (!process.env.JWT_SECRET) assert.notEqual(getJwtSecret(), getJwtSecret());
});
