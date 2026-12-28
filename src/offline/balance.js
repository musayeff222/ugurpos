import {getActiveBusinessWindow,isTimestampInWindow} from "../utils/businessHours.js";
import {getSalePaymentParts} from "../utils/salePayments.js";
export function estimateLocalBalance(state,now=new Date()) {
  const settings=state.branchSettings || {};
  const window=getActiveBusinessWindow(settings.businessOpenTime,settings.businessCloseTime,now);
  const active=row=>isTimestampInWindow(row.createdAt,window,{ignoreClose:true});
  const sum=rows=>rows.reduce((n,row)=>n+Number(row.amount||0),0);
  const cash=(state.sales||[]).filter(active).reduce((n,s)=>n+getSalePaymentParts(s).cash,0);
  const payments=sum((state.customerPayments||[]).filter(active));
  const expenses=sum((state.expense||[]).filter(r=>r.date===window.businessDate));
  return {balance:Math.round((cash+payments-expenses-sum((state.cashWithdrawals||[]).filter(active)))*100)/100};
}
