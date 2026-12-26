const { localDateKey, nowIsoUtc } = require('./datetime');
const { authenticateToken } = require('./middleware');

const KEEP_DAYS = 30;
// Пачками: интерактивная транзакция Turso ограничена по времени.
const BATCH = 50;

// Порядок восстановления: сначала то, на что ссылаются. Удаление идёт в обратном.
const TABLES = [
  'mood_logs',
  'habits',
  'basics',
  'diary_entries',
  'day_journals',
  'achievements',
  'user_practices',
  'user_affirmations',
  'practice_insights',
  'insight_comments',
  'practice_comments',
  'affirmation_comments',
];

const JSONB_COLUMNS = new Set([
  'thoughts_milestones',
  'habit_snapshot',
  'gratitude',
  'stress_entries',
  'lesson_entries',
  'note_entries',
]);

const SECTIONS = [
  { section: 'gratitude', column: 'gratitude' },
  { section: 'stress', column: 'stress_entries', legacy: 'stress_text' },
  { section: 'lesson', column: 'lesson_entries', legacy: 'lesson_text' },
  { section: 'note', column: 'note_entries', legacy: 'note_text' },
];

function asList(value) {
  if (Array.isArray(value)) return value;
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function dateKey(value) {
  return value instanceof Date ? localDateKey(value) : String(value ?? '').slice(0, 10);
}

// Записи раздела дневника с явными id (как их видит приложение).
function sectionEntries(row, { section, column, legacy }) {
  const list = asList(row[column]);
  if (list.length) {
    const prefix = section === 'gratitude' ? 'gratitude' : 'entry';
    return list.map((item, i) => ({ ...item, id: String(item?.id || `${prefix}-${i}`) }));
  }
  const text = legacy ? String(row[legacy] ?? '').trim() : '';
  return text ? [{ id: 'legacy', text, created_at: null }] : [];
}

/** Убирает ссылки на то, чего нет в копии, чтобы вставка не упала. */
function dropBrokenLinks(data) {
  const ids = (table) => new Set((data[table] || []).map((r) => Number(r.id)));
  const clear = (table, column, parent) => {
    const known = ids(parent);
    for (const row of data[table] || []) {
      if (row[column] != null && !known.has(Number(row[column]))) row[column] = null;
    }
  };
  const keep = (table, column, parent) => {
    const known = ids(parent);
    data[table] = (data[table] || []).filter((r) => known.has(Number(r[column])));
  };
  clear('achievements', 'habit_id', 'habits');
  clear('practice_insights', 'achievement_id', 'achievements');
  keep('insight_comments', 'insight_id', 'practice_insights');
  keep('practice_comments', 'practice_id', 'user_practices');
  keep('affirmation_comments', 'affirmation_id', 'user_affirmations');
}

function setupBackups(app, { pool, prepare }) {
  let ensured = false;

  async function ensureTable() {
    if (ensured) return;
    const id = pool.isTurso ? 'INTEGER PRIMARY KEY AUTOINCREMENT' : 'SERIAL PRIMARY KEY';
    await pool.query(
      `CREATE TABLE IF NOT EXISTS data_backups (
         id ${id},
         user_id INTEGER NOT NULL,
         payload TEXT NOT NULL,
         created_at TEXT NOT NULL,
         expires_at TEXT NOT NULL
       )`
    );
    ensured = true;
  }

  async function purgeExpiredBackups() {
    await ensureTable();
    await pool.query('DELETE FROM data_backups WHERE expires_at < $1', [nowIsoUtc()]);
  }

  async function existingTables() {
    const found = [];
    for (const table of TABLES) {
      try {
        await pool.query(`SELECT 1 FROM ${table} LIMIT 1`);
        found.push(table);
      } catch (err) {
        if (!/no such table|does not exist/i.test(String(err.message))) throw err;
      }
    }
    return found;
  }

  async function inTransaction(work) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const result = await work(client);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }

  async function insertRows(client, table, rows) {
    if (!rows.length) return;
    const columns = Object.keys(rows[0]);
    for (let start = 0; start < rows.length; start += BATCH) {
      const args = [];
      const tuples = rows.slice(start, start + BATCH).map((row) => {
        const marks = columns.map((column) => {
          let value = row[column];
          if (JSONB_COLUMNS.has(column) && value !== null && typeof value === 'object') {
            value = JSON.stringify(value);
          }
          args.push(value);
          return `$${args.length}`;
        });
        return `(${marks.join(', ')})`;
      });
      await client.query(
        `INSERT INTO ${table} (${columns.join(', ')}) VALUES ${tuples.join(', ')}`,
        args
      );
    }
  }

  // Если после стирания уже есть запись за тот же день, списки объединяются.
  async function mergeDayJournals(client, userId, data) {
    const current = await client.query('SELECT * FROM day_journals WHERE user_id = $1', [userId]);
    const byDate = new Map(current.rows.map((row) => [dateKey(row.entry_date), row]));
    const rest = [];
    for (const old of data.day_journals || []) {
      const day = dateKey(old.entry_date);
      const now = byDate.get(day);
      if (!now) {
        rest.push(old);
        continue;
      }
      const merged = SECTIONS.map((info) => {
        const fresh = sectionEntries(now, info);
        const taken = new Set(fresh.map((item) => item.id));
        const restored = sectionEntries(old, info).map((item) => {
          if (!taken.has(item.id)) return item;
          const id = `${item.id}-restored-${old.id}`;
          // Отмеченная «мысль» должна ссылаться на новый id записи.
          for (const insight of data.practice_insights || []) {
            if (
              insight.source_type === 'day_journal' &&
              dateKey(insight.entry_date) === day &&
              insight.journal_section === info.section &&
              String(insight.journal_entry_id) === item.id
            ) {
              insight.journal_entry_id = id;
            }
          }
          return { ...item, id };
        });
        return JSON.stringify([...restored, ...fresh]);
      });
      await client.query(
        `UPDATE day_journals
         SET gratitude = $1, stress_entries = $2, lesson_entries = $3, note_entries = $4,
             stress_text = '', lesson_text = '', note_text = ''
         WHERE id = $5 AND user_id = $6`,
        [...merged, now.id, userId]
      );
    }
    data.day_journals = rest;
  }

  function route(method, path, handler) {
    app[method](path, authenticateToken, async (req, res) => {
      try {
        await ensureTable();
        await handler(req, res, req.user.id);
      } catch (err) {
        console.error(err);
        res.status(500).json({ message: 'Server error' });
      }
    });
  }

  route('delete', '/api/user/reset', async (_req, res, userId) => {
    await prepare(userId);
    const tables = await existingTables();

    await inTransaction(async (client) => {
      const data = {};
      for (const table of tables) {
        const { rows } = await client.query(`SELECT * FROM ${table} WHERE user_id = $1`, [userId]);
        for (const row of rows) {
          if (row.entry_date instanceof Date) row.entry_date = localDateKey(row.entry_date);
        }
        if (rows.length) data[table] = rows;
      }
      // Копия пишется до удаления: не записалась — ничего не удаляется.
      if (Object.keys(data).length) {
        const now = Date.now();
        await client.query(
          `INSERT INTO data_backups (user_id, payload, created_at, expires_at)
           VALUES ($1, $2, $3, $4)`,
          [
            userId,
            JSON.stringify(data),
            new Date(now).toISOString(),
            new Date(now + KEEP_DAYS * 86400000).toISOString(),
          ]
        );
      }
      for (const table of [...tables].reverse()) {
        await client.query(`DELETE FROM ${table} WHERE user_id = $1`, [userId]);
      }
    });

    res.json({ message: 'All user data cleared' });
  });

  route('get', '/api/user/backups', async (_req, res, userId) => {
    await purgeExpiredBackups();
    const { rows } = await pool.query(
      `SELECT id, created_at, expires_at FROM data_backups
       WHERE user_id = $1 ORDER BY created_at DESC`,
      [userId]
    );
    res.json({ backups: rows });
  });

  route('post', '/api/user/backups/:id/restore', async (req, res, userId) => {
    await purgeExpiredBackups();
    await prepare(userId);
    await existingTables();

    const restored = await inTransaction(async (client) => {
      // Забираем копию первой: повторный запрос не восстановит её дважды.
      const taken = await client.query(
        'DELETE FROM data_backups WHERE id = $1 AND user_id = $2 RETURNING payload',
        [Number(req.params.id), userId]
      );
      if (!taken.rows.length) return false;
      const data = JSON.parse(taken.rows[0].payload);
      dropBrokenLinks(data);
      await mergeDayJournals(client, userId, data);
      for (const table of TABLES) {
        const rows = (data[table] || []).map((row) => ({ ...row, user_id: userId }));
        await insertRows(client, table, rows);
      }
      return true;
    });

    if (!restored) return res.status(404).json({ message: 'Копия не найдена' });
    res.json({ restored: true });
  });

  route('post', '/api/user/backups/:id/delete', async (req, res, userId) => {
    const { rows } = await pool.query(
      'DELETE FROM data_backups WHERE id = $1 AND user_id = $2 RETURNING id',
      [Number(req.params.id), userId]
    );
    if (!rows.length) return res.status(404).json({ message: 'Копия не найдена' });
    res.json({ deleted: true });
  });

  return { purgeExpiredBackups };
}

module.exports = { setupBackups };
