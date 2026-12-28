export function useMysql() {
  return process.env.DB_DRIVER === "mysql" || !!process.env.MYSQL_HOST;
}

export const sql = {
  date(col) {
    if (col === "date") return useMysql() ? "LEFT(date, 10)" : "substr(date, 1, 10)";
    // UTC ISO timestamps belong to the Baku calendar. Plain local dates stay unchanged.
    return useMysql()
      ? `CASE WHEN RIGHT(${col},1)='Z' THEN DATE(DATE_ADD(STR_TO_DATE(LEFT(${col},19),'%Y-%m-%dT%H:%i:%s'), INTERVAL 4 HOUR)) ELSE LEFT(${col},10) END`
      : `CASE WHEN substr(${col},-1)='Z' THEN date(${col},'+4 hours') ELSE substr(${col},1,10) END`;
  },
  month(col) {
    return `substr(${this.date(col)},1,7)`;
  },
  now() {
    return useMysql() ? "NOW()" : "datetime('now')";
  },
  branchOrder() {
    return useMysql() ? "CAST(code AS UNSIGNED)" : "CAST(code AS INTEGER)";
  },
};
