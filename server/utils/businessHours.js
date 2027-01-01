import { normalizeTime, businessDateAt, getBusinessWindowForDate, parseLocalTimestamp } from "../../shared/businessClock.js";
export * from "../../shared/businessClock.js";
process.env.TZ = "Asia/Baku";

export function getBranchBusinessHours(branch) {
  return {
    openTime:normalizeTime(branch?.business_open_time || branch?.menu_open_time),
    closeTime:normalizeTime(branch?.business_close_time || branch?.menu_close_time,"17:00")
  };
}

export function localDateISO(now=new Date()) {
  return parseLocalTimestamp(now)?.date;
}

export function getActiveBusinessWindow(branch, now=new Date()) {
  const {openTime,closeTime}=getBranchBusinessHours(branch);
  return getBusinessWindowForDate(businessDateAt(now,openTime,closeTime),openTime,closeTime);
}

export function isDateInBusinessRange(date, from, to) {
  return date>=from && date<=to;
}
