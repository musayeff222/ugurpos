export function newClientId(prefix = "off") {
  const rand = crypto.randomUUID();
  return `${prefix}_${Date.now()}_${rand}`;
}
