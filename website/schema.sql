CREATE TABLE IF NOT EXISTS connections (
  owner TEXT NOT NULL,
  browser TEXT NOT NULL,
  provider TEXT NOT NULL,
  ciphertext TEXT NOT NULL,
  expires INTEGER NOT NULL,
  PRIMARY KEY (owner, browser, provider)
);

CREATE TABLE IF NOT EXISTS remembered_connections (
  owner TEXT NOT NULL,
  provider TEXT NOT NULL,
  ciphertext TEXT NOT NULL,
  expires INTEGER NOT NULL,
  PRIMARY KEY (owner, provider)
);

CREATE TABLE IF NOT EXISTS site_sessions (
  token_hash TEXT PRIMARY KEY,
  owner TEXT NOT NULL,
  subject TEXT NOT NULL,
  expires INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS passkeys (
  id TEXT PRIMARY KEY,
  owner TEXT NOT NULL,
  subject TEXT NOT NULL,
  public_key TEXT NOT NULL,
  counter INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS passkey_challenges (
  challenge TEXT PRIMARY KEY,
  owner TEXT NOT NULL,
  flow TEXT NOT NULL,
  session_key TEXT NOT NULL,
  expires INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS passkey_challenges_expiry ON passkey_challenges(expires);

CREATE TABLE IF NOT EXISTS passkey_setup_requests (
  code TEXT PRIMARY KEY,
  challenge TEXT UNIQUE NOT NULL,
  owner TEXT NOT NULL,
  expires INTEGER NOT NULL,
  approved INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS phone_signins (
  token TEXT PRIMARY KEY,
  claim TEXT NOT NULL,
  owner TEXT NOT NULL,
  code TEXT NOT NULL,
  expires INTEGER NOT NULL,
  allow_enroll INTEGER NOT NULL DEFAULT 0,
  attempts INTEGER NOT NULL DEFAULT 0,
  challenge TEXT,
  ceremony TEXT,
  subject TEXT
);
CREATE INDEX IF NOT EXISTS phone_signins_expiry ON phone_signins(expires);

CREATE TABLE IF NOT EXISTS imports (
  owner TEXT NOT NULL,
  source TEXT NOT NULL,
  drive_id TEXT NOT NULL,
  PRIMARY KEY (owner, source)
);
CREATE INDEX IF NOT EXISTS imports_drive_id ON imports(owner, drive_id);

CREATE TABLE IF NOT EXISTS study_progress_versions (
  owner TEXT NOT NULL,
  record TEXT NOT NULL,
  revision TEXT NOT NULL,
  drive_id TEXT NOT NULL,
  saved_at TEXT NOT NULL,
  superseded INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (owner, record, revision)
);
CREATE INDEX IF NOT EXISTS study_progress_heads ON study_progress_versions(owner, superseded, record);

CREATE TABLE IF NOT EXISTS lecture_sources (
  owner TEXT NOT NULL,
  page_id TEXT NOT NULL,
  revision TEXT,
  subject_id TEXT,
  active_files TEXT,
  lease TEXT,
  lease_until INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (owner, page_id)
);

CREATE TABLE IF NOT EXISTS attempts (
  owner TEXT NOT NULL,
  source TEXT NOT NULL,
  reviewed_at TEXT NOT NULL,
  review TEXT NOT NULL,
  PRIMARY KEY (owner, source)
);

CREATE TABLE IF NOT EXISTS viva_reviews (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  owner TEXT NOT NULL,
  submission TEXT NOT NULL,
  chain TEXT NOT NULL,
  reviewed_at TEXT NOT NULL,
  source TEXT NOT NULL,
  lecture_title TEXT NOT NULL,
  class_title TEXT NOT NULL,
  question TEXT NOT NULL,
  topic TEXT NOT NULL,
  assessment TEXT NOT NULL,
  feedback TEXT NOT NULL,
  evidence TEXT NOT NULL,
  UNIQUE(owner, submission)
);
CREATE INDEX IF NOT EXISTS viva_reviews_history ON viva_reviews(owner, id DESC);
CREATE INDEX IF NOT EXISTS viva_reviews_chain ON viva_reviews(owner, chain, id DESC);

CREATE TABLE IF NOT EXISTS guided_topics (
  owner TEXT NOT NULL,
  subject TEXT NOT NULL,
  id TEXT NOT NULL,
  title TEXT NOT NULL,
  title_key TEXT NOT NULL,
  PRIMARY KEY (owner, id),
  UNIQUE (owner, subject, title_key)
);

CREATE TABLE IF NOT EXISTS guided_reviews (
  owner TEXT NOT NULL,
  topic TEXT NOT NULL,
  submission TEXT NOT NULL,
  reviewed_at TEXT NOT NULL,
  outcome TEXT NOT NULL,
  method TEXT NOT NULL,
  PRIMARY KEY (owner, topic, submission)
);
CREATE INDEX IF NOT EXISTS guided_reviews_replay ON guided_reviews(owner, topic, reviewed_at);

CREATE TABLE IF NOT EXISTS visual_spotters (
  owner TEXT NOT NULL,
  subject TEXT NOT NULL,
  id TEXT NOT NULL,
  file_id TEXT NOT NULL,
  file_version TEXT NOT NULL,
  file_title TEXT NOT NULL,
  page INTEGER NOT NULL,
  prompt TEXT NOT NULL,
  answer TEXT NOT NULL,
  layout TEXT NOT NULL,
  topic TEXT,
  PRIMARY KEY (owner, id)
);
CREATE INDEX IF NOT EXISTS visual_spotters_class ON visual_spotters(owner, subject);

CREATE TABLE IF NOT EXISTS visual_spotter_reviews (
  owner TEXT NOT NULL,
  spotter TEXT NOT NULL,
  submission TEXT NOT NULL,
  reviewed_at TEXT NOT NULL,
  outcome TEXT NOT NULL,
  PRIMARY KEY (owner, spotter, submission)
);
CREATE INDEX IF NOT EXISTS visual_spotter_reviews_replay ON visual_spotter_reviews(owner, spotter, reviewed_at);
