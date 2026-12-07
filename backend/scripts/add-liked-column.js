require('dotenv').config({ path: require('path').resolve(__dirname, '../.env') });
const { createClient } = require('@libsql/client');

async function main() {
  const c = createClient({
    url: process.env.TURSO_DATABASE_URL,
    authToken: process.env.TURSO_AUTH_TOKEN,
  });
  try {
    await c.execute(
      'ALTER TABLE achievements ADD COLUMN liked INTEGER NOT NULL DEFAULT 0'
    );
    console.log('liked column added');
  } catch (e) {
    console.log('alter result:', e.message);
  }
  const ach = await c.execute('PRAGMA table_info(achievements)');
  console.log(
    'achievements columns',
    ach.rows.map((r) => r.name)
  );
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
