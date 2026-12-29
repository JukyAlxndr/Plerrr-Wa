import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

/**
 * Opens and initializes the SQLite database using Node.js built-in node:sqlite.
 * Zero native C++ build addons required on Windows.
 */
export function openDatabase(dbPath) {
  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }

  const db = new DatabaseSync(dbPath);

  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 5000;
  `);

  initSchema(db);
  return db;
}

function initSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS contacts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      canonical_jid TEXT NOT NULL UNIQUE,
      phone_number TEXT,
      lid TEXT,
      push_name TEXT,
      custom_name TEXT,
      takeover_until TEXT,
      takeover_reason TEXT,
      last_message_at TEXT,
      last_intro_at TEXT,
      total_incoming INTEGER NOT NULL DEFAULT 0,
      total_ai_replies INTEGER NOT NULL DEFAULT 0,
      total_manual_replies INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_contacts_phone ON contacts(phone_number);
    CREATE INDEX IF NOT EXISTS idx_contacts_lid ON contacts(lid);
    CREATE INDEX IF NOT EXISTS idx_contacts_last_msg ON contacts(last_message_at DESC);

    CREATE TABLE IF NOT EXISTS messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      contact_id INTEGER NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
      wa_message_id TEXT,
      direction TEXT NOT NULL CHECK(direction IN ('incoming', 'outgoing_ai', 'outgoing_manual', 'system')),
      sender_label TEXT,
      content TEXT NOT NULL,
      message_type TEXT NOT NULL DEFAULT 'text',
      is_urgent INTEGER NOT NULL DEFAULT 0,
      metadata_json TEXT,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_messages_contact_id ON messages(contact_id, id DESC);
    CREATE INDEX IF NOT EXISTS idx_messages_created_at ON messages(created_at DESC);

    CREATE TABLE IF NOT EXISTS exclusions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      identifier TEXT NOT NULL UNIQUE,
      identifier_type TEXT NOT NULL CHECK(identifier_type IN ('phone', 'lid')),
      phone_number TEXT,
      jid TEXT,
      name TEXT NOT NULL,
      category TEXT NOT NULL DEFAULT 'Penting',
      notes TEXT NOT NULL DEFAULT '',
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_exclusions_phone ON exclusions(phone_number);
    CREATE INDEX IF NOT EXISTS idx_exclusions_jid ON exclusions(jid);

    CREATE TABLE IF NOT EXISTS lid_mappings (
      lid TEXT PRIMARY KEY,
      phone_number TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_lid_mappings_phone ON lid_mappings(phone_number);

    CREATE TABLE IF NOT EXISTS processed_messages (
      wa_message_id TEXT PRIMARY KEY,
      chat_jid TEXT,
      direction TEXT,
      processed_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS notifications (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      contact_id INTEGER REFERENCES contacts(id) ON DELETE SET NULL,
      contact_name TEXT,
      contact_number TEXT,
      message_preview TEXT NOT NULL,
      reason TEXT NOT NULL,
      urgency_level TEXT NOT NULL DEFAULT 'high',
      target_jid TEXT,
      delivery_status TEXT NOT NULL CHECK(delivery_status IN ('pending', 'sent', 'failed', 'skipped')),
      wa_message_id TEXT,
      error_message TEXT,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_notifications_created ON notifications(created_at DESC);

    CREATE TABLE IF NOT EXISTS activity_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      level TEXT NOT NULL,
      category TEXT NOT NULL,
      message TEXT NOT NULL,
      contact_id INTEGER REFERENCES contacts(id) ON DELETE SET NULL,
      metadata_json TEXT,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_activity_logs_id ON activity_logs(id DESC);
    CREATE INDEX IF NOT EXISTS idx_activity_logs_category ON activity_logs(category);

    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      username TEXT NOT NULL,
      ip TEXT,
      user_agent TEXT,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS daily_stats (
      date TEXT PRIMARY KEY,
      incoming_count INTEGER NOT NULL DEFAULT 0,
      ai_reply_count INTEGER NOT NULL DEFAULT 0,
      manual_reply_count INTEGER NOT NULL DEFAULT 0,
      excluded_skipped_count INTEGER NOT NULL DEFAULT 0,
      urgent_count INTEGER NOT NULL DEFAULT 0,
      error_count INTEGER NOT NULL DEFAULT 0
    );
  `);
}
