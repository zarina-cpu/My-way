require('dotenv').config({ path: require('path').resolve(__dirname, '../.env') });
const { createClient } = require('@libsql/client');

async function exec(c, sql) {
  try {
    await c.execute(sql);
    console.log('ok:', sql.slice(0, 80));
  } catch (e) {
    const msg = String(e.message || e);
    if (/duplicate|exists|already/i.test(msg)) {
      console.log('skip:', msg);
      return;
    }
    throw e;
  }
}

async function main() {
  const c = createClient({
    url: process.env.TURSO_DATABASE_URL,
    authToken: process.env.TURSO_AUTH_TOKEN,
  });

  await exec(c, 'ALTER TABLE basics ADD COLUMN liked INTEGER NOT NULL DEFAULT 0');
  await exec(c, 'ALTER TABLE user_practices ADD COLUMN liked INTEGER NOT NULL DEFAULT 0');
  await exec(c, 'ALTER TABLE practice_insights ADD COLUMN basic_id INTEGER');
  await exec(c, 'ALTER TABLE practice_insights ADD COLUMN practice_id INTEGER');

  await c.execute(`
    CREATE TABLE IF NOT EXISTS practice_insights_new (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      source_type TEXT NOT NULL,
      achievement_id INTEGER REFERENCES achievements(id) ON DELETE CASCADE,
      basic_id INTEGER,
      practice_id INTEGER,
      entry_date TEXT,
      journal_section TEXT,
      journal_entry_id TEXT,
      title TEXT NOT NULL,
      body_text TEXT NOT NULL DEFAULT '',
      section_label TEXT NOT NULL DEFAULT '',
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `);

  await exec(
    c,
    `INSERT OR IGNORE INTO practice_insights_new (
       id, user_id, source_type, achievement_id, basic_id, practice_id,
       entry_date, journal_section, journal_entry_id, title, body_text, section_label, created_at
     )
     SELECT id, user_id, source_type, achievement_id, basic_id, practice_id,
            entry_date, journal_section, journal_entry_id, title, body_text, section_label, created_at
     FROM practice_insights`
  );

  await c.execute('DROP TABLE IF EXISTS practice_insights');
  await c.execute('ALTER TABLE practice_insights_new RENAME TO practice_insights');
  await exec(
    c,
    `CREATE UNIQUE INDEX IF NOT EXISTS practice_insights_achievement_uidx
     ON practice_insights (user_id, achievement_id) WHERE achievement_id IS NOT NULL`
  );
  await exec(
    c,
    `CREATE UNIQUE INDEX IF NOT EXISTS practice_insights_journal_uidx
     ON practice_insights (user_id, entry_date, journal_section, journal_entry_id)
     WHERE source_type = 'day_journal'`
  );
  await exec(
    c,
    `CREATE UNIQUE INDEX IF NOT EXISTS practice_insights_basic_uidx
     ON practice_insights (user_id, basic_id) WHERE basic_id IS NOT NULL`
  );
  await exec(
    c,
    `CREATE UNIQUE INDEX IF NOT EXISTS practice_insights_practice_uidx
     ON practice_insights (user_id, practice_id) WHERE practice_id IS NOT NULL`
  );
  console.log('migrate-likes-convert done');
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
