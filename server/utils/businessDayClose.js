import { parseLocalTimestamp, shiftDateISO, getBranchBusinessHours, getBusinessWindowForDate, isTimestampInWindow } from "./businessHours.js";
import { computeCashRegisterBalance,windowBounds } from "./cashRegister.js";
import { getSalePaymentParts, groupOtherPaymentTotals } from "./salePayments.js";
import { uid } from "../db/index.js";
import { logActivity } from "./activityLog.js";

function sumSalesInWindow(db, branchId, window) {
  const sales = db
    .prepare("SELECT * FROM sales WHERE branch_id = ? AND created_at>=? AND created_at<?")
    .all(branchId,...windowBounds(window));
  const inWindow = sales.filter((s) => isTimestampInWindow(s.created_at, window));
  const nonRefund = inWindow.filter((s) => s.payment_type !== "refund");
  const refunds = inWindow.filter((s) => s.payment_type === "refund");
  return {
    saleCount: nonRefund.length,
    totalSales: nonRefund.reduce((sum, s) => sum + Number(s.total || 0), 0),
    cashTotal: inWindow.reduce((sum, s) => sum + getSalePaymentParts(s).cash, 0),
    posTotal: inWindow.reduce((sum, s) => sum + getSalePaymentParts(s).pos, 0),
    openTotal: nonRefund.filter((s) => s.payment_type === "open").reduce((sum, s) => sum + Number(s.total || 0), 0),
    partialTotal: nonRefund.filter((s) => s.payment_type === "partial").reduce((sum, s) => sum + Number(s.total || 0), 0),
    otherTotal: nonRefund.filter((s) => s.payment_type === "other").reduce((sum, s) => sum + Number(s.total || 0), 0),
    methods: groupOtherPaymentTotals(nonRefund),
    refundTotal: refunds.reduce((sum, s) => sum + Math.abs(Number(s.total || 0)), 0),
  };
}

export function closeBusinessDayForBranch(db, branchId, businessDate, closedAtISO) {
  const existing = db
    .prepare("SELECT id FROM business_day_reports WHERE branch_id = ? AND business_date = ?")
    .get(branchId, businessDate);
  if (existing) return { skipped: true, id: existing.id };

  const branch = db.prepare("SELECT * FROM branches WHERE id = ?").get(branchId);
  if (!branch) return { skipped: true, reason: "branch_not_found" };

  const { openTime, closeTime } = getBranchBusinessHours(branch);
  const window = getBusinessWindowForDate(businessDate, openTime, closeTime);
  const {cash,stats}=calculate(db,branchId,window);
  return storeClose(db,branch,window,closedAtISO,cash,stats);
}

function calculate(db,branchId,window) {
  const cash = computeCashRegisterBalance(db, branchId, window, { ignoreClose: false });
  const sales = sumSalesInWindow(db, branchId, window);

  const stats = {
    ...sales,
    receivedPayments: cash.receivedPayments,
    expenses: cash.expenses,
    withdrawals: cash.withdrawals,
    closingCash: cash.balance,
    cashSales: cash.cashSales,
  };

  return {cash,stats};
}

export function refreshClosedDays(db,branchId,timestamp) {
  const day=parseLocalTimestamp(timestamp)?.date;
  if(!day) return;
  const reports=db.prepare("SELECT * FROM business_day_reports WHERE branch_id=? AND business_date IN (?,?,?)"+(db.dialect==="mysql"?" FOR UPDATE":""))
    .all(branchId,day,shiftDateISO(day,-1),shiftDateISO(day,1));
  for(const report of reports){
    const window=getBusinessWindowForDate(report.business_date,report.open_time,report.close_time);
    if(timestamp.length===10 ? day!==report.business_date : !isTimestampInWindow(timestamp,window)) continue;
    const {cash,stats}=calculate(db,branchId,window);
    db.prepare("UPDATE business_day_reports SET closing_cash=?, stats_json=? WHERE id=? AND branch_id=?")
      .run(cash.balance,JSON.stringify(stats),report.id,branchId);
  }
}

function storeClose(db,branch,window,closedAtISO,cash,stats) {
  const branchId=branch.id;
  const {businessDate,openTime,closeTime}=window;
  const id = uid("bday");
  const now = closedAtISO || new Date().toISOString();
  db.prepare(
    `INSERT INTO business_day_reports
      (id, branch_id, business_date, open_time, close_time, opened_at, closed_at, opening_cash, closing_cash, stats_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    id,
    branchId,
    businessDate,
    openTime,
    closeTime,
    window.start,
    now,
    0,
    cash.balance,
    JSON.stringify(stats),
    now
  );

  logActivity(db, {
    firmId: branch.firm_id,
    branchId,
    branchName: branch.name,
    type: "business_day_close",
    title: `İş günü kapandı: ${businessDate}`,
    detail: `Kapanış nakit: ${cash.balance.toFixed(2)}`,
    refId: id,
  });

  return { id, stats, closingCash: cash.balance };
}
