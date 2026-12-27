export function normalizeBranchKind(value) {
  const v = String(value || "")
    .trim()
    .toLowerCase();
  if (v === "franchise" || v === "fransiz" || v === "franşiz") {
    return "franchise";
  }
  return "sales";
}

export function isFranchiseBranch(row) {
  return normalizeBranchKind(row?.kind || row?.branchKind) === "franchise";
}
