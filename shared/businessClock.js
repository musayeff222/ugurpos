// Store instants in UTC, group them by the outlet's Baku clock even on a remote device.
export function normalizeTime(value, fallback = "08:00") {
  const match = String(value || "").trim().match(/^(\d{1,2}):(\d{2})/);
  if (!match || +match[1] > 23 || +match[2] > 59) return fallback;
  return match[1].padStart(2,"0")+":"+match[2];
}

export function shiftDateISO(day, delta) {
  const d = new Date(day+"T00:00:00Z");
  d.setUTCDate(d.getUTCDate()+delta);
  return d.toISOString().slice(0,10);
}

export function parseLocalTimestamp(value) {
  if (!value) return null;
  // Legacy entries without an offset already represent Baku wall time.
  const raw = typeof value === "string" && !/(Z|[+-]\d\d:?\d\d)$/i.test(value)
    ? value.slice(0,10)+"T"+(value.slice(11)||"00:00:00")+"+04:00" : value;
  const ms = new Date(raw).getTime();
  if (!Number.isFinite(ms)) return null;
  const local = new Date(ms+4*3600000);
  const iso = local.toISOString();
  return {date:iso.slice(0,10),time:iso.slice(11,16),minutes:local.getUTCHours()*60+local.getUTCMinutes()};
}

// The date identifies the opening day. At close the next ledger starts immediately.
// Off-hours corrections must belong to one ledger and must never be counted twice.
export function businessDateAt(at, openTime="08:00", closeTime="17:00") {
  const local = parseLocalTimestamp(at);
  if (!local) return "";
  const close = normalizeTime(closeTime,"17:00");
  const delta = Number(local.time>=close) - Number(close<=normalizeTime(openTime));
  return delta ? shiftDateISO(local.date,delta) : local.date;
}

export function getBusinessWindowForDate(businessDate, openTime, closeTime) {
  const open = normalizeTime(openTime);
  const close = normalizeTime(closeTime,"17:00");
  const endDate = close<=open ? shiftDateISO(businessDate,1) : businessDate;
  return {businessDate,openTime:open,closeTime:close,endDate,
    start:businessDate+"T"+open+":00",end:endDate+"T"+close+":00"};
}

export function getReportRangeForBusinessDate(day, open, close) {
  const w = getBusinessWindowForDate(day,open,close);
  return {businessDate:day,startDate:day,endDate:w.endDate,startTime:w.openTime,endTime:w.closeTime};
}

export function isTimestampInReportRange(value, startDate, endDate, startTime, endTime) {
  const local = parseLocalTimestamp(value);
  if (!local) return false;
  const key = local.date+"T"+local.time;
  // A multi-day report repeats the selected hours on each business day.
  const inside = startTime < endTime
    ? local.time >= startTime && local.time < endTime
    : local.time >= startTime || local.time < endTime;
  return inside && key>=startDate+"T"+startTime && key<endDate+"T"+endTime;
}

export function formatReportRangeLabel(range) {
  if(!range) return "";
  return range.startDate+" "+range.startTime+" – "+(range.endDate===range.startDate?"":range.endDate+" ")+range.endTime;
}

export function isTimestampInWindow(value, window) {
  return !!window && isTimestampInReportRange(value, window.businessDate, window.endDate || window.businessDate,
    window.openTime, window.closeTime);
}
