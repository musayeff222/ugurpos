import { listFirmProductIngredients } from "./firmCatalog.js";

import { normName, openIngredientBalance } from "./ingredientBalance.js";
export { normName };

function isGramUnit(unit) {
  const value = String(unit || "").toLocaleLowerCase("tr-TR");
  return value.includes("qram") || value.includes("gram") || value === "g" || value === "gr";
}

function branchProducts(db, branchId) {
  return db.prepare("SELECT * FROM products WHERE branch_id = ?").all(branchId);
}

function sameName(rows, name) {
  const key = normName(name);
  return rows.filter((row) => normName(row.name) === key);
}

function resolveFirmProductId(db, branchId, sold) {
  if (sold?.firm_product_id) return sold.firm_product_id;
  const branch = db.prepare("SELECT firm_id FROM branches WHERE id = ?").get(branchId);
  if (!branch?.firm_id || !sold?.name) return null;
  try {
    const firmProducts = db.prepare("SELECT id, name FROM firm_products WHERE firm_id = ?").all(branch.firm_id);
    const key = normName(sold.name);
    return firmProducts.find((row) => normName(row.name) === key)?.id || null;
  } catch {
    return null;
  }
}

function findIngredientStock(db, branchId, name) {
  const matches = sameName(branchProducts(db, branchId), name);
  if (!matches.length) return null;
  return (
    matches.find((row) => row.firm_product_id && !isGramUnit(row.unit)) ||
    matches.find((row) => row.firm_product_id) ||
    matches.find((row) => isGramUnit(row.unit) && !row.firm_product_id) ||
    matches.find((row) => isGramUnit(row.unit)) ||
    matches[0]
  );
}

/** Satılan kataloq məhsulunun tərkib qramını şubə stokundan çıxır və ya geri qaytarır. */
export function productUsesRecipe(db, branchId, productId) {
  const product = db.prepare("SELECT * FROM products WHERE id = ? AND branch_id = ?").get(productId, branchId);
  if (!product || isGramUnit(product.unit)) return false;
  const id = resolveFirmProductId(db, branchId, product);
  return !!id && listFirmProductIngredients(db, id).length > 0;
}

// Check the branch policy inside the stock update, including offline replays.
// Product and branch identity remain mandatory even when overselling is enabled.
export function prepareStockDeduction(db) {
  return db.prepare(`UPDATE products SET stock = COALESCE(stock,0) - ?
    WHERE id = ? AND branch_id = ? AND (stock >= ? OR EXISTS (
      SELECT 1 FROM branches b WHERE b.id = products.branch_id AND b.allow_negative_stock = 1
    ))`);
}

export function adjustRecipeStock(db, branchId, soldProductId, saleQty, direction) {
  const qty = Number(saleQty) || 0;
  if (!soldProductId || qty <= 0) return;

  const sold = db
    .prepare("SELECT id, name, unit, firm_product_id FROM products WHERE id = ? AND branch_id = ?")
    .get(soldProductId, branchId);
  if (!sold) return;

  const firmProductId = resolveFirmProductId(db, branchId, sold);
  if (!firmProductId) return;

  const recipes = listFirmProductIngredients(db, firmProductId);
  const deduct = prepareStockDeduction(db);
  const restore = db.prepare("UPDATE products SET stock = stock + ? WHERE id = ? AND branch_id = ?");

  for (const recipe of recipes) {
    const grams = Number(recipe.grams) * qty;
    if (!(grams > 0)) continue;
    const stock = findIngredientStock(db, branchId, recipe.name) ||
      (direction === "deduct" && openIngredientBalance(db, branchId, recipe.name));
    if (!stock) {
      throw new Error("Stok kifayət deyil: " + recipe.name);
    }
    if (stock.id === sold.id) continue;
    if (direction === "restore") restore.run(grams, stock.id, branchId);
    else if (!deduct.run(grams, stock.id, branchId, grams).changes) throw new Error("Stok kifayət deyil: " + recipe.name);
  }
}
