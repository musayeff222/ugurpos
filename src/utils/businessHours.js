import { businessDateAt, getBusinessWindowForDate, parseLocalTimestamp } from "../../shared/businessClock.js";
export * from "../../shared/businessClock.js";
export { getReportRangeForBusinessDate as getInclusiveReportRangeForBusinessDate } from "../../shared/businessClock.js";

export function getActiveBusinessWindow(open="08:00",close="17:00",now=new Date()) {
  return getBusinessWindowForDate(businessDateAt(now,open,close),open,close);
}

export function toLocalDateKey(value) {
  return parseLocalTimestamp(value)?.date || "";
}

export function branchDate(settings, value=new Date()) {
  return businessDateAt(value,settings?.businessOpenTime,settings?.businessCloseTime);
}
