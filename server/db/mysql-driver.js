import { readFileSync } from "node:fs";
import { AsyncLocalStorage } from "node:async_hooks";
import mysql from "mysql2";
import deasync from "deasync";

// Use mysql2's callback API: Promise continuations may not run while a
// synchronous ESM/module or async continuation is waiting in deasync.
function awaitCallback(start) {
  let done = false;
  let result;
  let error;
  start((err, value) => {
    result = value;
    error = err;
    done = true;
  });
  deasync.loopWhile(() => !done);
  if (error) throw error;
  return result;
}

function createStatement(executor, sql) {
  const trimmed = sql.trim();
  return {
    get(...params) {
      const rows = awaitCallback(cb => executor(trimmed, params, cb));
      return rows[0] || undefined;
    },
    all(...params) {
      const rows = awaitCallback(cb => executor(trimmed, params, cb));
      return rows;
    },
    run(...params) {
      const result = awaitCallback(cb => executor(trimmed, params, cb));
      return {
        changes: result.affectedRows ?? 0,
        lastInsertRowid: result.insertId ?? 0,
      };
    },
  };
}

class MysqlDb {
  constructor(pool) {
    this.dialect = "mysql";
    this.pool = pool;
    this._transactions = new AsyncLocalStorage();
  }

  _executor() {
    return (sql, params, cb) => (this._transactions.getStore() || this.pool).execute(sql, params, cb);
  }

  prepare(sql) {
    return createStatement(this._executor(), sql);
  }

  exec(sql) {
    const statements = sql
      .split(";")
      .map((s) => s.trim())
      .filter(Boolean);
    const executor = this._transactions.getStore() || this.pool;
    const run = (statement) => awaitCallback(cb => executor.query(statement, cb));
    for (const statement of statements) {
      run(statement);
    }
  }

  close() {
    return new Promise((resolve, reject) => this.pool.end(err => err ? reject(err) : resolve()));
  }

  transaction(fn) {
    return (...args) => {
      if (this._transactions.getStore()) return fn(...args);
      const conn = awaitCallback(cb => this.pool.getConnection(cb));
      try {
        awaitCallback(cb => conn.beginTransaction(cb));
        return this._transactions.run(conn, () => {
          try {
            const result = fn(...args);
            awaitCallback(cb => conn.commit(cb));
            return result;
          } catch (err) {
            awaitCallback(cb => conn.rollback(cb));
            throw err;
          }
        });
      } finally {
        conn.release();
      }
    };
  }
}

export function createMysqlDb(config) {
  const pool = mysql.createPool({
    host: config.host,
    port: Number(config.port) || 3306,
    user: config.user,
    password: config.password,
    database: config.database,
    waitForConnections: true,
    connectionLimit: 10,
    charset: "utf8mb4_unicode_ci",
    dateStrings: true,
    enableKeepAlive: true,
    ...(process.env.MYSQL_SERVER_PUBLIC_KEY_FILE ? {serverPublicKey: readFileSync(process.env.MYSQL_SERVER_PUBLIC_KEY_FILE, "utf8")} : {}),
    ...(config.socketPath ? { socketPath: config.socketPath } : {}),
  });

  const db = new MysqlDb(pool);
  try {
    awaitCallback(cb => pool.query("SELECT 1", cb));
  } catch (err) {
    pool.end(() => {});
    if (err.code === "ER_ACCESS_DENIED_ERROR") {
      throw new Error(
        `MySQL erisim reddedildi (${config.user}@${config.host}/${config.database}). ` +
          "Hostinger hPanel: MYSQL_HOST=127.0.0.1 kullanin, kullanici sifresini ve veritabani atamasini kontrol edin."
      );
    }
    if (err.code === "ER_BAD_DB_ERROR") {
      throw new Error(
        `MySQL veritabani bulunamadi: ${config.database}. hPanel'den veritabani olusturup MYSQL_DATABASE ile eslestirin.`
      );
    }
    throw err;
  }
  return db;
}

/** Hostinger'da localhost → ::1 olur; MySQL kullanicisi genelde 127.0.0.1 icin tanimlidir. */
export function resolveMysqlHost(host) {
  const value = String(host || process.env.MYSQL_HOST || "127.0.0.1").trim();
  if (!value || value === "localhost") return "127.0.0.1";
  return value;
}

export function getMysqlConfigFromEnv() {
  const socketPath = process.env.MYSQL_SOCKET?.trim();
  return {
    host: resolveMysqlHost(process.env.MYSQL_HOST),
    port: process.env.MYSQL_PORT || 3306,
    user: (process.env.MYSQL_USER || "").trim(),
    password: process.env.MYSQL_PASSWORD ?? "",
    database: (process.env.MYSQL_DATABASE || "ugurpos").trim(),
    ...(socketPath ? { socketPath } : {}),
  };
}
