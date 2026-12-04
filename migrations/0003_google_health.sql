-- Keep historical tables, but never leave dead OAuth credentials in D1.
DELETE FROM auth_tokens;
CREATE TABLE oauth_state (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  expires_at TEXT NOT NULL,
  scope TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE collector_status (
  source TEXT PRIMARY KEY,
  state TEXT NOT NULL CHECK (state IN ('ok', 'transient_error', 'auth_required', 'permanent_error')),
  last_attempt_at TEXT NOT NULL,
  last_success_at TEXT,
  error_status INTEGER,
  error_reason TEXT,
  error_since TEXT,
  next_attempt_after TEXT,
  fingerprint TEXT,
  worker_version TEXT,
  consecutive_failures INTEGER NOT NULL DEFAULT 0
);
