import test from "node:test";
import assert from "node:assert/strict";
import { DESIGN_KEY, normalizeDesign, readDesign, applyDesign, setDesign, currentDesign, subscribeDesign } from "../src/utils/designPreference.js";

test("new design is default; classic restores after reload and does not alter session or cart", () => {
  const values = new Map([["benimpos_token", "test-session"], ["cart", "test-cart"]]);
  globalThis.document = { documentElement: { dataset: {} } };
  globalThis.window = new EventTarget();
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true, value: { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value) },
  });
  try {
    assert.equal(normalizeDesign("invalid"), "modern");
    assert.equal(applyDesign(readDesign()), "modern");
    let updates = 0;
    const unsubscribe = subscribeDesign(() => updates++);
    assert.equal(setDesign("classic"), "classic");
    assert.equal(currentDesign(), "classic");
    assert.equal(values.get(DESIGN_KEY), "classic");
    globalThis.document.documentElement.dataset = {};
    assert.equal(applyDesign(readDesign()), "classic");
    assert.equal(setDesign("modern"), "modern");
    assert.equal(updates, 2);
    values.set(DESIGN_KEY, "classic");
    const event = new Event("storage");
    Object.defineProperty(event, "key", { value: DESIGN_KEY });
    window.dispatchEvent(event);
    assert.equal(currentDesign(), "classic");
    assert.equal(updates, 3);
    unsubscribe();
    assert.equal(values.get("benimpos_token"), "test-session");
    assert.equal(values.get("cart"), "test-cart");
    assert.equal(values.size, 3);
  } finally {
    delete globalThis.document;
    delete globalThis.window;
    delete globalThis.localStorage;
  }
});

test("design remains usable when browser storage is blocked", () => {
  globalThis.document = { documentElement: { dataset: {} } };
  Object.defineProperty(globalThis, "localStorage", { configurable: true, get() { throw new Error("blocked"); } });
  try {
    assert.equal(readDesign(), "modern");
    assert.equal(setDesign("classic"), "classic");
    assert.equal(currentDesign(), "classic");
  } finally {
    delete globalThis.document;
    delete globalThis.localStorage;
  }
});
