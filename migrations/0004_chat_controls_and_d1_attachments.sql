-- Chatoid milestone 4: no-card small attachments, disappearing messages, stars and per-user chat controls.
ALTER TABLE attachments ADD COLUMN data BLOB;
ALTER TABLE messages ADD COLUMN expires_at TEXT;
ALTER TABLE conversations ADD COLUMN disappearing_seconds INTEGER NOT NULL DEFAULT 0;
CREATE TABLE IF NOT EXISTS starred_messages (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY(user_id,message_id)
);
CREATE INDEX IF NOT EXISTS idx_starred_user ON starred_messages(user_id,created_at DESC);
CREATE TABLE IF NOT EXISTS conversation_settings (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  archived INTEGER NOT NULL DEFAULT 0,
  muted_until TEXT,
  PRIMARY KEY(user_id,conversation_id)
);
