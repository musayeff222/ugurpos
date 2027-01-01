import { getDb } from "../db/index.js";
import { parseLocalTimestamp, shiftDateISO, getBranchBusinessHours, getBusinessWindowForDate } from "./businessHours.js";
import { closeBusinessDayForBranch } from "./businessDayClose.js";

export function dueBusinessWindow(branch, now) {
  const { openTime, closeTime } = getBranchBusinessHours(branch);
  const local = parseLocalTimestamp(now);
  if (local.time < closeTime) return null;
  const day = closeTime<=openTime ? shiftDateISO(local.date,-1) : local.date;
  return getBusinessWindowForDate(day,openTime,closeTime);
}

export function runBusinessDaySchedulerTick(now = new Date()) {
  const db = getDb();
  const branches = db.prepare("SELECT * FROM branches WHERE COALESCE(kind, 'sales') IN ('sales', 'franchise') AND active = 1").all();
  branches.forEach((branch) => {
    const window = dueBusinessWindow(branch, now);
    if (!window) return;
    try {
      closeBusinessDayForBranch(db, branch.id, window.businessDate, new Date(window.end+"+04:00").toISOString());
    } catch (err) {
      console.error("[business-day] close failed", branch.id, err.message);
    }
  });
}

export function startBusinessDayScheduler() {
  const intervalMs = Number(process.env.BUSINESS_DAY_SCHEDULER_MS) || 60_000;
  const tick = () => {
    try {
      runBusinessDaySchedulerTick();
    } catch (err) {
      console.error("[business-day] scheduler error", err);
    }
    const next = setTimeout(tick, intervalMs - Date.now() % intervalMs);
    next.unref?.();
  };
  const timer = setTimeout(tick, 0);
  timer.unref?.();
  return timer;
}
