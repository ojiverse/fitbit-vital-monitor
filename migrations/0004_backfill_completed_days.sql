-- Completion tracks successful collection, not the existence of upstream data.
-- Do not seed from historical measurements: they may reflect only partial runs.
CREATE TABLE backfill_completed_days (
  date TEXT PRIMARY KEY NOT NULL,
  completed_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
