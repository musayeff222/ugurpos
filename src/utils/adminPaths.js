export function isFranchiseKind(branch) {
  return String(branch?.kind || "").toLowerCase() === "franchise";
}

export function branchListKind(branch) {
  if (isFranchiseKind(branch)) return "franchise";
  return "sales";
}

export function adminListPath(kind) {
  if (kind === "franchise") return "/admin/franchise";
  return "/admin/branches";
}

export function adminRecordPath(branch) {
  if (!branch?.id) return adminListPath(branchListKind(branch));
  if (isFranchiseKind(branch)) return `/admin/franchise/${branch.id}`;
  return `/admin/branches/${branch.id}`;
}

export function adminCreatePath(kind) {
  if (kind === "franchise") return "/admin/franchise/ekle";
  return "/admin/branches/new";
}
