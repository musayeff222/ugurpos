import { useMysql } from "../db/dialect.js";
import { getBranchBusinessHours } from "./businessHours.js";

// SQL equivalent of businessDateAt. Only validated integer minute offsets enter SQL.
export function businessDateSql(branch, column="created_at") {
  const {openTime, closeTime}=getBranchBusinessHours(branch);
  const [h,m]=closeTime.split(":").map(Number);
  const offset=(closeTime>openTime ? 1440 : 0)-h*60-m;
  if(useMysql()) {
    const local="STR_TO_DATE(REPLACE(LEFT("+column+",19),' ','T'),'%Y-%m-%dT%H:%i:%s')";
    return `DATE(DATE_ADD(${local}, INTERVAL (${offset}+IF(RIGHT(${column},1)='Z',240,0)) MINUTE))`;
  }
  return `date(substr(${column},1,19), CASE WHEN substr(${column},-1)='Z' THEN '${offset+240} minutes' ELSE '${offset} minutes' END)`;
}

// Scheduled reports cover [opening, closing). Keep out-of-hours receipts available in history.
export function scheduledDaySql(branch) {
  const {openTime,closeTime}=getBranchBusinessHours(branch);
  const day=businessDateSql(branch);
  if(openTime===closeTime) return day;
  const clock=useMysql()
    ? "TIME_FORMAT(DATE_ADD(STR_TO_DATE(REPLACE(LEFT(created_at,19),' ','T'),'%Y-%m-%dT%H:%i:%s'), INTERVAL (IF(RIGHT(created_at,1)='Z',240,0)) MINUTE),'%H:%i')"
    : "strftime('%H:%M',substr(created_at,1,19),CASE WHEN substr(created_at,-1)='Z' THEN '+4 hours' ELSE '0 hours' END)";
  return `CASE WHEN ${clock}>='${openTime}' ${openTime<closeTime?"AND":"OR"} ${clock}<'${closeTime}' THEN ${day} END`;
}
