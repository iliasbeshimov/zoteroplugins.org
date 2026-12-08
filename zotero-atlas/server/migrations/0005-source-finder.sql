-- 2026-12: Source Finder's numbers, as people choose to share them from its settings (see worker.js).
-- Run once on the live database: wrangler d1 execute zotero-atlas --remote --file migrations/0005-source-finder.sql
CREATE TABLE IF NOT EXISTS sf_shares (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  -- The day it arrived, no time.
  received_at TEXT NOT NULL,
  version TEXT NOT NULL,
  zotero TEXT NOT NULL,
  os TEXT NOT NULL,
  -- The days the counts cover: since that copy's last share, or since it began counting.
  from_day TEXT NOT NULL,
  to_day TEXT NOT NULL,
  has_key INTEGER NOT NULL,
  has_email INTEGER NOT NULL,
  -- {"looked_up": 12, "found": 9, ...}
  counts TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS sf_shares_received ON sf_shares(received_at);
