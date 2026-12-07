-- SQLite/Turso: ADD COLUMN IF NOT EXISTS may be unavailable — run ADD COLUMN and ignore duplicate.
ALTER TABLE achievements ADD COLUMN liked INTEGER NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS practice_insights (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    source_type TEXT NOT NULL CHECK (source_type IN ('achievement', 'day_journal')),
    achievement_id INTEGER REFERENCES achievements(id) ON DELETE CASCADE,
    entry_date TEXT,
    journal_section TEXT,
    journal_entry_id TEXT,
    title TEXT NOT NULL,
    body_text TEXT NOT NULL DEFAULT '',
    section_label TEXT NOT NULL DEFAULT '',
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE UNIQUE INDEX IF NOT EXISTS practice_insights_achievement_uidx
  ON practice_insights (user_id, achievement_id)
  WHERE achievement_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS practice_insights_journal_uidx
  ON practice_insights (user_id, entry_date, journal_section, journal_entry_id)
  WHERE source_type = 'day_journal';

CREATE TABLE IF NOT EXISTS user_practices (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    subtitle TEXT NOT NULL DEFAULT '',
    description TEXT NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);