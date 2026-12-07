require('dotenv').config({ path: require('path').resolve(__dirname, '../.env') });
const { createClient } = require('@libsql/client');

async function main() {
  const c = createClient({
    url: process.env.TURSO_DATABASE_URL,
    authToken: process.env.TURSO_AUTH_TOKEN,
  });
  const tables = await c.execute(
    "SELECT name FROM sqlite_master WHERE type='table' ORDER BY name"
  );
  console.log('tables', tables.rows.map((r) => r.name));
  const ach = await c.execute('PRAGMA table_info(achievements)');
  console.log('achievements columns', ach.rows.map((r) => r.name));
  try {
    const q = await c.execute(
      'SELECT id, title, COALESCE(liked, 0) AS liked FROM achievements LIMIT 1'
    );
    console.log('liked query ok', q.rows);
  } catch (e) {
    console.log('liked query fail', e.message);
  }
  try {
    const pi = await c.execute('PRAGMA table_info(practice_insights)');
    console.log('practice_insights', pi.rows.map((r) => r.name));
  } catch (e) {
    console.log('no practice_insights', e.message);
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
