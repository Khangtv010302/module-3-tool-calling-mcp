import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

export function openDatabase(dbPath) {
  if (dbPath !== ":memory:") {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }
  const db = new DatabaseSync(dbPath);
  db.exec("PRAGMA journal_mode = WAL;");
  db.exec("PRAGMA foreign_keys = ON;");
  initSchema(db);
  return db;
}

export function initSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS policy_docs (
      doc_id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      category TEXT NOT NULL,
      content TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS orders (
      order_id TEXT PRIMARY KEY,
      customer_id TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('pending', 'shipping', 'delivered', 'cancelled', 'refund_requested')),
      delivery_date TEXT,
      category TEXT NOT NULL CHECK (category IN ('general', 'fresh_food', 'personal_care', 'electronics_clearance')),
      item_condition TEXT NOT NULL CHECK (item_condition IN ('sealed', 'opened', 'damaged_by_user', 'defective')),
      discount_pct REAL NOT NULL DEFAULT 0 CHECK (discount_pct >= 0 AND discount_pct <= 100),
      product_name TEXT NOT NULL,
      amount_vnd INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS refund_requests (
      refund_id TEXT PRIMARY KEY,
      order_id TEXT NOT NULL UNIQUE,
      customer_id TEXT NOT NULL,
      reason TEXT NOT NULL,
      idempotency_key TEXT NOT NULL UNIQUE,
      status TEXT NOT NULL CHECK (status IN ('pending_review', 'approved', 'rejected')),
      created_at TEXT NOT NULL,
      FOREIGN KEY (order_id) REFERENCES orders(order_id)
    );

    CREATE TABLE IF NOT EXISTS escalation_tickets (
      ticket_id TEXT PRIMARY KEY,
      order_id TEXT,
      customer_id TEXT,
      request_id TEXT,
      reason_code TEXT NOT NULL,
      summary TEXT NOT NULL,
      idempotency_key TEXT NOT NULL UNIQUE,
      status TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
  `);
}

export function resetTables(db) {
  db.exec(`
    DROP TABLE IF EXISTS refund_requests;
    DROP TABLE IF EXISTS escalation_tickets;
    DROP TABLE IF EXISTS orders;
    DROP TABLE IF EXISTS policy_docs;
  `);
  initSchema(db);
}
