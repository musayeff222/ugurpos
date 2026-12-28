import { isGramUnit } from "../utils/grams.js";

const normalize = name => String(name || "").trim().toLocaleLowerCase("tr-TR").replace(/ı/g, "i").replace(/\s+/g, " ");

// Aggregate overlapping lines and ingredients before committing an offline sale.
export function stockRequirements(products, items, strict = true, allowNegativeStock = false) {
  const required = new Map();
  const missing = new Map();
  const add = (product, qty) => {
    if (!product || !Number.isFinite(qty) || qty <= 0) {
      if (strict) throw new Error("Məhsul və ya miqdar düzgün deyil");
      return;
    }
    required.set(product, (required.get(product) || 0) + qty);
  };
  for (const line of items) {
    if (!line.productId) continue;
    const product = products.find(p => p.id === line.productId);
    if (!product && strict) throw new Error("Satış məhsulu tapılmadı");
    if (!product?.ingredients?.length || isGramUnit(product.unit)) {
      add(product, Number(line.qty));
      continue;
    }
    for (const ingredient of product.ingredients) {
      const matches = products.filter(p => normalize(p.name) === normalize(ingredient.name));
      let stock = matches.find(p => p.firmProductId && !isGramUnit(p.unit)) ||
        matches.find(p => p.firmProductId) || matches.find(p => isGramUnit(p.unit)) || matches[0];
      const key = normalize(ingredient.name);
      if (!stock && key && (allowNegativeStock === true || !strict)) {
        if (!missing.has(key)) missing.set(key, {
          id:"pending-raw:"+key, name:ingredient.name, unit:"qram", stock:0, active:false, onSalePage:false
        });
        stock = missing.get(key);
        if (!strict) products.push(stock);
      }
      if (stock?.id !== product.id) add(stock, Number(ingredient.grams) * Number(line.qty));
    }
  }
  if (strict) for (const [product, qty] of required) {
    if (!Number.isFinite(Number(product.stock)) || (allowNegativeStock !== true && Number(product.stock) < qty)) {
      throw new Error("Stok kifayət deyil: " + product.name);
    }
  }
  return required;
}
