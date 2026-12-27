// Keep the preference separate from authentication, sales and offline storage.
export const DESIGN_KEY = "ugurpos_design_v1";
export const DESIGN_EVENT = "ugurpos:design";
export function normalizeDesign(value) {
  return value === "classic" ? "classic" : "modern";
}
export function readDesign() {
  try { return normalizeDesign(globalThis.localStorage?.getItem(DESIGN_KEY)); }
  catch { return "modern"; }
}
export function applyDesign(value) {
  const design = normalizeDesign(value);
  if (globalThis.document) document.documentElement.dataset.ugurDesign = design;
  return design;
}
export function setDesign(value) {
  const design = applyDesign(value);
  try { globalThis.localStorage?.setItem(DESIGN_KEY, design); } catch { /* works for this session */ }
  globalThis.window?.dispatchEvent(new Event(DESIGN_EVENT));
  return design;
}
export function currentDesign() {
  return normalizeDesign(globalThis.document?.documentElement.dataset.ugurDesign ?? readDesign());
}
export function subscribeDesign(callback) {
  const onStorage = event => {
    if (event.key !== DESIGN_KEY && event.key !== null) return;
    applyDesign(readDesign());
    callback();
  };
  window.addEventListener(DESIGN_EVENT, callback);
  window.addEventListener("storage", onStorage);
  return () => {
    window.removeEventListener(DESIGN_EVENT, callback);
    window.removeEventListener("storage", onStorage);
  };
}
