import { getDb } from "../db/index.js";
import { isFranchiseBranch } from "./branchKind.js";
import { localDateISO, getBranchBusinessHours, getBusinessWindowForDate } from "./businessHours.js";
import { closeBusinessDayForBranch } from "./businessDayClose.js";

export function dueBusinessWindow(branch, now) {
  const { openTime, closeTime } = getBranchBusinessHours(branch);
  const date = new Date(now);
  const clock = String(now.getHours()).padStart(2, "0") + ":" + String(now.getMinutes()).padStart(2, "0");
  if (clock < closeTime) return null;
  if (closeTime <= openTime) date.setDate(date.getDate() - 1);
  return getBusinessWindowForDate(localDateISO(date), openTime, closeTime);
}

export function runBusinessDaySchedulerTick(now = new Date()) {
  const db = getDb();
  const branches = db.prepare("SELECT * FROM branches WHERE COALESCE(kind, 'sales') IN ('sales', 'franchise') AND active = 1").all();
  branches.forEach((branch) => {
    if (isFranchiseBranch(branch)) return;
    const window = dueBusinessWindow(branch, now);
    if (!window) return;
    try {
      closeBusinessDayForBranch(db, branch.id, window.businessDate, now.toISOString());
    } catch (err) {
      console.error("[business-day] close failed", branch.id, err.message);
    }
  });
}

export function startBusinessDayScheduler() {
  const intervalMs = Number(process.env.BUSINESS_DAY_SCHEDULER_MS) || 60_000;
  const timer = setInterval(() => {
    try {
      runBusinessDaySchedulerTick();
    } catch (err) {
      console.error("[business-day] scheduler error", err);
    }
  }, intervalMs);
  timer.unref?.();
  return timer;
}
