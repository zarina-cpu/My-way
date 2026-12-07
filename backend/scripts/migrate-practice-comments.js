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

  await exec(
    c,
    `CREATE TABLE IF NOT EXISTS practice_comments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      practice_id INTEGER NOT NULL REFERENCES user_practices(id) ON DELETE CASCADE,
      body_text TEXT NOT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )`
  );
  await exec(
    c,
    `CREATE INDEX IF NOT EXISTS practice_comments_practice_idx
     ON practice_comments (user_id, practice_id)`
  );
  console.log('migrate-practice-comments done');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
