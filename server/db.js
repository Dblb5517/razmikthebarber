import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import pg from "pg";

function toPgSql(sql) {
  let index = 0;
  let inString = false;
  let result = "";
  for (let i = 0; i < sql.length; i += 1) {
    const ch = sql[i];
    if (ch === "'") {
      result += ch;
      if (inString && sql[i + 1] === "'") {
        result += sql[i + 1];
        i += 1;
      } else {
        inString = !inString;
      }
      continue;
    }
    if (ch === "?" && !inString) {
      index += 1;
      result += `$${index}`;
    } else {
      result += ch;
    }
  }
  return result;
}

function buildPgConfig(rawUrl) {
  const parsed = new URL(rawUrl);
  const isLocal = ["localhost", "127.0.0.1", "::1"].includes(parsed.hostname);
  if (!isLocal) {
    parsed.searchParams.delete("sslmode");
    parsed.searchParams.delete("channel_binding");
  }
  return {
    connectionString: parsed.toString(),
    ssl: isLocal ? false : { rejectUnauthorized: false },
    max: 5,
  };
}

function createSchemaSql(isPostgres) {
  const priceType = isPostgres ? "DOUBLE PRECISION" : "REAL";
  return `
    CREATE TABLE IF NOT EXISTS products (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      category TEXT NOT NULL,
      price ${priceType} NOT NULL,
      description TEXT NOT NULL,
      image TEXT NOT NULL,
      images TEXT NOT NULL,
      published INTEGER NOT NULL DEFAULT 0,
      position INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS customers (
      id TEXT PRIMARY KEY,
      email TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      password_salt TEXT NOT NULL,
      email_verified INTEGER NOT NULL DEFAULT 0,
      verification_token_hash TEXT,
      verification_expires_at TEXT,
      reset_token_hash TEXT,
      reset_expires_at TEXT,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS orders (
      id TEXT PRIMARY KEY,
      customer_id TEXT NOT NULL REFERENCES customers(id),
      provider TEXT NOT NULL,
      provider_order_id TEXT,
      status TEXT NOT NULL,
      amount_cents INTEGER NOT NULL,
      shipping_address TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS order_items (
      id TEXT PRIMARY KEY,
      order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
      product_id TEXT NOT NULL,
      name TEXT NOT NULL,
      unit_price_cents INTEGER NOT NULL,
      quantity INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS orders_customer_created_idx ON orders(customer_id, created_at DESC);
    ${isPostgres ? `
    CREATE TABLE IF NOT EXISTS uploads (
      filename TEXT PRIMARY KEY,
      data BYTEA NOT NULL,
      content_type TEXT NOT NULL DEFAULT 'image/webp',
      created_at TEXT NOT NULL
    );` : ""}
  `;
}

export async function openDatabase({ databaseUrl = process.env.DATABASE_URL, databasePath, uploadDirectory }) {
  if (databaseUrl && databaseUrl.trim()) {
    const pool = new pg.Pool(buildPgConfig(databaseUrl.trim()));
    const wrapClient = (client) => ({
      async exec(sql) {
        await client.query(sql);
      },
      async get(sql, params = []) {
        const result = await client.query(toPgSql(sql), params);
        return result.rows[0];
      },
      async all(sql, params = []) {
        const result = await client.query(toPgSql(sql), params);
        return result.rows;
      },
      async run(sql, params = []) {
        const result = await client.query(toPgSql(sql), params);
        return { changes: result.rowCount ?? 0 };
      },
    });

    const db = {
      isPostgres: true,
      ...wrapClient(pool),
      async transaction(fn) {
        const client = await pool.connect();
        try {
          await client.query("BEGIN");
          const result = await fn(wrapClient(client));
          await client.query("COMMIT");
          return result;
        } catch (error) {
          await client.query("ROLLBACK");
          throw error;
        } finally {
          client.release();
        }
      },
      async saveUpload(filename, buffer) {
        await pool.query(
          "INSERT INTO uploads (filename, data, content_type, created_at) VALUES ($1, $2, 'image/webp', $3) ON CONFLICT (filename) DO NOTHING",
          [filename, buffer, new Date().toISOString()],
        );
      },
      async getUpload(filename) {
        const result = await pool.query("SELECT data FROM uploads WHERE filename = $1", [filename]);
        return result.rows[0]?.data || null;
      },
      async deleteUpload(filename) {
        await pool.query("DELETE FROM uploads WHERE filename = $1", [filename]);
      },
      async close() {
        await pool.end();
      },
    };

    await db.exec(createSchemaSql(true));
    return db;
  }

  const { DatabaseSync } = await import("node:sqlite");
  mkdirSync(dirname(databasePath), { recursive: true });
  mkdirSync(uploadDirectory, { recursive: true });
  const sqlite = new DatabaseSync(databasePath);
  sqlite.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;");
  sqlite.exec(createSchemaSql(false));

  const productColumns = sqlite.prepare("PRAGMA table_info(products)").all();
  if (!productColumns.some((column) => column.name === "position")) {
    sqlite.exec("ALTER TABLE products ADD COLUMN position INTEGER NOT NULL DEFAULT 0");
    const existingIds = sqlite.prepare("SELECT id FROM products ORDER BY updated_at DESC, id ASC").all();
    const setInitialPosition = sqlite.prepare("UPDATE products SET position = ? WHERE id = ?");
    sqlite.exec("BEGIN IMMEDIATE");
    try {
      existingIds.forEach((product, position) => setInitialPosition.run(position, product.id));
      sqlite.exec("COMMIT");
    } catch (error) {
      sqlite.exec("ROLLBACK");
      throw error;
    }
  }

  const ops = {
    async exec(sql) {
      sqlite.exec(sql);
    },
    async get(sql, params = []) {
      return sqlite.prepare(sql).get(...params);
    },
    async all(sql, params = []) {
      return sqlite.prepare(sql).all(...params);
    },
    async run(sql, params = []) {
      const result = sqlite.prepare(sql).run(...params);
      return { changes: Number(result.changes ?? 0) };
    },
  };

  return {
    isPostgres: false,
    ...ops,
    async transaction(fn) {
      sqlite.exec("BEGIN IMMEDIATE");
      try {
        const result = await fn(ops);
        sqlite.exec("COMMIT");
        return result;
      } catch (error) {
        sqlite.exec("ROLLBACK");
        throw error;
      }
    },
    async saveUpload(filename, buffer) {
      writeFileSync(join(uploadDirectory, filename), buffer, { flag: "wx" });
    },
    async getUpload(filename) {
      const path = join(uploadDirectory, filename);
      if (!existsSync(path)) return null;
      return readFileSync(path);
    },
    async deleteUpload(filename) {
      const path = join(uploadDirectory, filename);
      if (!existsSync(path)) return;
      try {
        unlinkSync(path);
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
      }
    },
    async close() {
      sqlite.close();
    },
  };
}
