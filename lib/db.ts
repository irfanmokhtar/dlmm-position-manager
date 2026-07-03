// Server-only SQLite persistence. Never import this from a "use client" module.
// The DB file lives at data/app.db (gitignored) and is created on first access;
// migrations run automatically, tracked via PRAGMA user_version.
import Database from "better-sqlite3";
import fs from "node:fs";
import path from "node:path";

if (typeof window !== "undefined") {
  throw new Error("lib/db.ts must never be imported on the client");
}

// Ordered migrations: index+1 = resulting user_version. Append only — never
// edit an entry that has shipped, add a new one.
const MIGRATIONS: string[] = [
  `
  CREATE TABLE tx_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    created_at INTEGER NOT NULL,
    wallet TEXT NOT NULL,
    pool TEXT,
    action TEXT NOT NULL,
    origin TEXT NOT NULL DEFAULT 'manual',
    step INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL,
    signature TEXT,
    error TEXT
  );
  CREATE INDEX idx_tx_log_wallet ON tx_log(wallet, created_at DESC);

  CREATE TABLE pools (
    address TEXT PRIMARY KEY,
    name TEXT,
    added_at INTEGER NOT NULL
  );

  CREATE TABLE alert_rules (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    created_at INTEGER NOT NULL,
    wallet TEXT,
    pool TEXT NOT NULL,
    position TEXT,
    kind TEXT NOT NULL,
    params TEXT NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 1,
    cooldown_sec INTEGER NOT NULL DEFAULT 1800,
    last_fired_at INTEGER,
    armed INTEGER NOT NULL DEFAULT 1,
    state TEXT
  );

  CREATE TABLE alerts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    rule_id INTEGER,
    created_at INTEGER NOT NULL,
    pool TEXT,
    wallet TEXT,
    position TEXT,
    kind TEXT NOT NULL,
    message TEXT NOT NULL,
    value TEXT,
    delivered INTEGER NOT NULL DEFAULT 0
  );

  CREATE TABLE snapshots (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    created_at INTEGER NOT NULL,
    wallet TEXT NOT NULL,
    pool TEXT NOT NULL,
    position TEXT NOT NULL,
    active_bin INTEGER,
    lower_bin INTEGER,
    upper_bin INTEGER,
    price REAL,
    value_quote REAL,
    amount_x TEXT,
    amount_y TEXT,
    fees_x TEXT,
    fees_y TEXT,
    fee_value_quote REAL
  );
  CREATE INDEX idx_snapshots_pos ON snapshots(position, created_at);

  CREATE TABLE automation_policies (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    created_at INTEGER NOT NULL,
    wallet TEXT NOT NULL,
    pool TEXT NOT NULL,
    position TEXT NOT NULL,
    kind TEXT NOT NULL,
    params TEXT NOT NULL,
    mode TEXT NOT NULL DEFAULT 'paper',
    max_actions_per_day INTEGER NOT NULL DEFAULT 4,
    cooldown_sec INTEGER NOT NULL DEFAULT 900,
    last_action_at INTEGER,
    state TEXT
  );

  CREATE TABLE automation_actions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    policy_id INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    mode TEXT NOT NULL,
    decision TEXT NOT NULL,
    reason TEXT,
    trigger_json TEXT,
    result_json TEXT,
    status TEXT NOT NULL,
    error TEXT
  );

  CREATE TABLE kv (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
  `,
];

let db: Database.Database | null = null;

export function getDb(): Database.Database {
  if (db) return db;
  const dir = path.join(process.cwd(), "data");
  fs.mkdirSync(dir, { recursive: true });
  db = new Database(path.join(dir, "app.db"));
  // WAL: worker process and Next server both write to this file.
  db.pragma("journal_mode = WAL");
  db.pragma("busy_timeout = 5000");
  migrate(db);
  return db;
}

function migrate(d: Database.Database) {
  const version = d.pragma("user_version", { simple: true }) as number;
  for (let i = version; i < MIGRATIONS.length; i++) {
    const run = d.transaction(() => {
      d.exec(MIGRATIONS[i]);
      d.pragma(`user_version = ${i + 1}`);
    });
    run();
  }
}

// -- kv helpers (worker heartbeat, kill switch, misc flags) ------------------

export function kvGet(key: string): string | null {
  const row = getDb()
    .prepare("SELECT value FROM kv WHERE key = ?")
    .get(key) as { value: string } | undefined;
  return row?.value ?? null;
}

export function kvSet(key: string, value: string) {
  getDb()
    .prepare(
      "INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    )
    .run(key, value);
}
