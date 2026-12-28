import { addColumnIfMissing } from "./columns.js";

function tryExec(db, sql) {
  try {
    db.exec(sql);
  } catch {
    /* index already exists or dialect nuance */
  }
}

export function migrateOfflineSync(db) {
  const mysql = db.dialect === "mysql";
  addColumnIfMissing(db, "sales", "client_sale_id", mysql ? "VARCHAR(80)" : "TEXT");
  addColumnIfMissing(db, "cash_withdrawals", "client_id", mysql ? "VARCHAR(80)" : "TEXT");
  addColumnIfMissing(db, "expense_entries", "client_id", mysql ? "VARCHAR(80)" : "TEXT");

  const id = mysql ? "VARCHAR(64)" : "TEXT";
  addColumnIfMissing(db,"sales","original_sale_id",id);
  addColumnIfMissing(db,"sale_items","original_line_id",id);
  addColumnIfMissing(db,"sale_items","unit_cost",mysql?"DOUBLE":"REAL");
  db.exec(`CREATE TABLE IF NOT EXISTS customer_payments (
    id ${id} PRIMARY KEY, customer_id ${id} NOT NULL, branch_id ${id} NOT NULL,
    amount ${mysql?"DECIMAL(15,2)":"REAL"} NOT NULL, created_at VARCHAR(32) NOT NULL)`);
  for (const [name, table, columns] of [
    ["idx_payment_branch_time","customer_payments","branch_id, created_at"],
    ["idx_sales_branch_time","sales","branch_id, created_at"],
    ["idx_refund_source","sales","original_sale_id"],
    ["idx_refund_line","sale_items","original_line_id"],
    ...(mysql ? [] : [["idx_sale_item_lookup","sale_items","sale_id"]]),
  ]) {
    if (mysql && db.prepare("SELECT INDEX_NAME FROM information_schema.statistics WHERE table_schema=DATABASE() AND table_name=? AND index_name=?").get(table,name)) continue;
    db.exec(`CREATE INDEX ${mysql ? "" : "IF NOT EXISTS "}${name} ON ${table} (${columns})`);
  }
  if (mysql) {
    tryExec(db, "CREATE UNIQUE INDEX idx_sales_branch_client ON sales (branch_id, client_sale_id)");
    tryExec(db, "CREATE UNIQUE INDEX idx_cash_withdrawals_branch_client ON cash_withdrawals (branch_id, client_id)");
    tryExec(db, "CREATE UNIQUE INDEX idx_expense_branch_client ON expense_entries (branch_id, client_id)");
  } else {
    tryExec(
      db,
      "CREATE UNIQUE INDEX IF NOT EXISTS idx_sales_branch_client ON sales (branch_id, client_sale_id) WHERE client_sale_id IS NOT NULL"
    );
    tryExec(
      db,
      "CREATE UNIQUE INDEX IF NOT EXISTS idx_cash_withdrawals_branch_client ON cash_withdrawals (branch_id, client_id) WHERE client_id IS NOT NULL"
    );
    tryExec(
      db,
      "CREATE UNIQUE INDEX IF NOT EXISTS idx_expense_branch_client ON expense_entries (branch_id, client_id) WHERE client_id IS NOT NULL"
    );
  }
}
