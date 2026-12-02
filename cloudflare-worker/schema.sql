-- QRLater Cloudflare D1 QR Redirect Engine Schema
-- Run with: wrangler d1 execute <DB_NAME> --file=./schema.sql
-- or paste into Cloudflare Dashboard > D1 > Console

CREATE TABLE IF NOT EXISTS qr_codes (
  id TEXT PRIMARY KEY,
  short_code TEXT UNIQUE NOT NULL,
  target_url TEXT NOT NULL,
  title TEXT,
  is_active INTEGER DEFAULT 1,
  scan_count INTEGER DEFAULT 0,
  created_at TEXT,
  updated_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_qr_codes_short_code ON qr_codes(short_code);
CREATE INDEX IF NOT EXISTS idx_qr_codes_is_active ON qr_codes(is_active);
CREATE INDEX IF NOT EXISTS idx_qr_codes_created_at ON qr_codes(created_at);