// Desktop-only vault is encrypted by the OS account through Electron safeStorage.
export function offlineGet(key) {
  if (!globalThis.window?.ugurpos?.isDesktop) return localStorage.getItem(key);
  const result = window.ugurpos.vault?.("get", key);
  if (!result?.ok) throw new Error("Təhlükəsiz oflayn yaddaş əlçatan deyil");
  if (result.value !== null) return result.value;
  const legacy = localStorage.getItem(key);
  if (legacy !== null) offlineSet(key, legacy);
  return legacy;
}
export function offlineSet(key, value) {
  if (!globalThis.window?.ugurpos?.isDesktop) return localStorage.setItem(key, value);
  if (!window.ugurpos.vault?.("set", key, value)?.ok) throw new Error("Oflayn məlumat saxlanmadı");
  localStorage.removeItem(key);
}
export function offlineRemove(key) {
  if (globalThis.window?.ugurpos?.isDesktop) {
    if (!window.ugurpos.vault?.("remove", key)?.ok) throw new Error("Oflayn məlumat silinmədi");
  }
  localStorage.removeItem(key);
}
