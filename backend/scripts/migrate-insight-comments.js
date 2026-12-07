require('dotenv').config({ path: require('path').resolve(__dirname, '../.env') });
const { createClient } = require('@libsql/client');

async function exec(c, sql) {
  try {
    await c.execute(sql);
    console.log('ok:', sql.slice(0, 90).replace(/\s+/g, ' '));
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

  await exec(c, 'ALTER TABLE practice_insights ADD COLUMN liked INTEGER NOT NULL DEFAULT 0');
  await exec(
    c,
    `CREATE TABLE IF NOT EXISTS insight_comments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      insight_id INTEGER NOT NULL,
      body_text TEXT NOT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )`
  );
  await exec(
    c,
    `CREATE INDEX IF NOT EXISTS insight_comments_insight_idx
     ON insight_comments (user_id, insight_id)`
  );
  console.log('migrate-insight-comments done');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
