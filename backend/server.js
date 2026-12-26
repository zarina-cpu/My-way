require('dotenv').config();
const express = require('express');
const cors = require('cors');
const session = require('express-session');
const passport = require('passport');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const pool = require('./db');
const {
  ensureHabitMilestoneAchievements,
  syncAllHabitMilestonesForUser,
} = require('./habitMilestones');
const { normalizePhone, phonePlaceholderEmail } = require('./phoneUtils');
const { authenticateToken } = require('./middleware');
const { setupOAuth } = require('./oauth');
const {
  validateAvatarUrl,
  setManualAvatar,
  clearUserAvatar,
} = require('./avatar');
const { localDateKey, toIsoUtc, nowIsoUtc } = require('./datetime');
const { setupQuestions } = require('./questions');
const app = express();
const PORT = process.env.PORT || 5000;

function resolveFrontendOrigin() {
  if (process.env.FRONTEND_URL) {
    return process.env.FRONTEND_URL.replace(/\/$/, '');
  }
  if (process.env.VERCEL_URL) {
    return `https://${process.env.VERCEL_URL}`;
  }
  return 'http://localhost:3000';
}

app.use(
  cors({
    origin: resolveFrontendOrigin(),
    credentials: true,
  })
);
app.use(express.json({ limit: '15mb' }));
app.use(express.urlencoded({ extended: true, limit: '15mb' }));
app.use(
  session({
    secret: process.env.SESSION_SECRET || process.env.JWT_SECRET,
    resave: false,
    saveUninitialized: false,
    cookie: { maxAge: 15 * 60 * 1000 },
  })
);
app.use(passport.initialize());
app.use(passport.session());

function signToken(userId) {
  return jwt.sign(
    { id: userId },
    process.env.JWT_SECRET,
    { expiresIn: process.env.JWT_EXPIRES_IN || '30d' }
  );
}

function normalizeGratitude(raw) {
  if (!Array.isArray(raw)) return [];
  return raw
    .slice(0, 10)
    .map((item) => ({
      what: String(item?.what ?? '').trim(),
      whom: String(item?.whom ?? '').trim(),
    }))
    .filter((item) => item.what || item.whom);
}

function parseEntryDate(raw) {
  if (!raw) {
    return localDateKey();
  }
  const s = String(raw).slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    return null;
  }
  return s;
}

function formatEntryDateFromDb(value) {
  if (value instanceof Date) {
    const y = value.getFullYear();
    const m = String(value.getMonth() + 1).padStart(2, '0');
    const d = String(value.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }
  return String(value).slice(0, 10);
}

function stableJournalEntryId(rawId, index, prefix) {
  if (rawId != null && String(rawId) !== '') {
    return String(rawId);
  }
  return `${prefix}-${index}`;
}

function normalizeGratitudeStored(raw) {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((item, index) => {
      const what = String(item?.what ?? '').trim();
      const whom = String(item?.whom ?? '').trim();
      if (!what && !whom) return null;
      return {
        what,
        whom,
        id: stableJournalEntryId(item?.id, index, 'gratitude'),
        created_at: item?.created_at || null,
        liked: item?.liked == null || item?.liked === '' ? null : Boolean(Number(item.liked)),
      };
    })
    .filter(Boolean);
}

function parseTextEntries(raw, legacyText) {
  if (Array.isArray(raw) && raw.length > 0) {
    return raw
      .map((item, index) => ({
        id: stableJournalEntryId(item?.id, index, 'entry'),
        text: String(item?.text ?? '').trim(),
        created_at: item?.created_at || null,
        liked: item?.liked == null || item?.liked === '' ? null : Boolean(Number(item.liked)),
      }))
      .filter((item) => item.text);
  }
  const legacy = String(legacyText ?? '').trim();
  if (legacy) {
    return [{ id: 'legacy', text: legacy, created_at: null }];
  }
  return [];
}

function resolveJournalEntryIndex(list, entryId, idPrefix) {
  const id = String(entryId);
  const byId = list.findIndex((item) => item?.id != null && String(item.id) === id);
  if (byId >= 0) return byId;
  if (id === 'legacy') {
    const legacyIdx = list.findIndex((item) => String(item?.id) === 'legacy');
    if (legacyIdx >= 0) return legacyIdx;
    if (list.length === 1) return 0;
  }
  const prefixed = `${idPrefix}-`;
  if (id.startsWith(prefixed)) {
    const n = parseInt(id.slice(prefixed.length), 10);
    if (!Number.isNaN(n) && n >= 0 && n < list.length) return n;
  }
  if (/^\d+$/.test(id)) {
    const n = parseInt(id, 10);
    if (n >= 0 && n < list.length) return n;
  }
  return -1;
}

function serializeJournalTimestamps(entries) {
  if (!Array.isArray(entries)) return entries;
  return entries.map((item) =>
    item && typeof item === 'object'
      ? { ...item, created_at: item.created_at ? toIsoUtc(item.created_at) : item.created_at }
      : item
  );
}

function serializeDayJournalRow(row) {
  const entryDate = formatEntryDateFromDb(row.entry_date);
  const gratitude = normalizeGratitudeStored(row.gratitude).map((g) => ({
    ...g,
    created_at: g.created_at ? toIsoUtc(g.created_at) : g.created_at,
  }));
  return {
    id: row.id,
    entry_date: entryDate,
    gratitude,
    stress_entries: serializeJournalTimestamps(
      parseTextEntries(row.stress_entries, row.stress_text)
    ),
    lesson_entries: serializeJournalTimestamps(
      parseTextEntries(row.lesson_entries, row.lesson_text)
    ),
    note_entries: serializeJournalTimestamps(
      parseTextEntries(row.note_entries, row.note_text)
    ),
    updated_at: row.updated_at ? toIsoUtc(row.updated_at) : row.updated_at,
  };
}

function serializeHabitRow(row) {
  let logs = row.logs;
  if (typeof logs === 'string') {
    try {
      logs = JSON.parse(logs);
    } catch {
      logs = [];
    }
  }
  if (Array.isArray(logs)) {
    logs = logs.map((log) => toIsoUtc(log));
  }
  return {
    ...row,
    created_at: toIsoUtc(row.created_at),
    logs,
  };
}

function serializeRowTimestamps(row, fields) {
  const out = { ...row };
  for (const field of fields) {
    if (out[field] != null) out[field] = toIsoUtc(out[field]);
  }
  return out;
}

const DAY_JOURNAL_SECTIONS = new Set(['gratitude', 'stress', 'lesson', 'note']);

function userProfilePayload(row) {
  const email = row.email || '';
  const isPlaceholder =
    email.includes('@phone.myway.local') || email.endsWith('@oauth.myway.local');
  return {
    email: !isPlaceholder ? email : null,
    phone: row.phone || null,
    avatar_url: row.avatar_url || null,
    avatar_source: row.avatar_source || null,
    oauth_provider: row.oauth_provider || null,
  };
}

// --- Auth ---

app.post('/api/auth/register', async (req, res) => {
  try {
    const { email, password, phone } = req.body;
    if (!password || String(password).length < 6) {
      return res.status(400).json({ message: 'Password must be at least 6 characters' });
    }

    const passwordHash = await bcrypt.hash(password, 10);

    if (phone) {
      const normalized = normalizePhone(phone);
      if (!normalized) {
        return res.status(400).json({ message: 'Invalid phone number' });
      }
      const existingPhone = await pool.query('SELECT id FROM users WHERE phone = $1', [
        normalized,
      ]);
      if (existingPhone.rows.length > 0) {
        return res.status(409).json({ message: 'User with this phone already exists' });
      }
      const placeholderEmail = phonePlaceholderEmail(normalized);
      await pool.query(
        'INSERT INTO users (email, phone, password_hash) VALUES ($1, $2, $3)',
        [placeholderEmail, normalized, passwordHash]
      );
      return res.status(201).json({ message: 'User registered successfully', phone: normalized });
    }

    if (!email) {
      return res.status(400).json({ message: 'Email or phone is required' });
    }

    const existing = await pool.query('SELECT id FROM users WHERE email = $1', [email]);
    if (existing.rows.length > 0) {
      return res.status(409).json({ message: 'User with this email already exists' });
    }

    await pool.query(
      'INSERT INTO users (email, password_hash) VALUES ($1, $2)',
      [email, passwordHash]
    );

    res.status(201).json({ message: 'User registered successfully' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Server error' });
  }
});

app.post('/api/auth/login', async (req, res) => {
  try {
    const { email, password, phone } = req.body;
    if (!password) {
      return res.status(400).json({ message: 'Password is required' });
    }

    let result;
    if (phone) {
      const normalized = normalizePhone(phone);
      if (!normalized) {
        return res.status(400).json({ message: 'Invalid phone number' });
      }
      result = await pool.query(
        'SELECT id, email, phone, password_hash, avatar_url, avatar_source FROM users WHERE phone = $1',
        [normalized]
      );
    } else if (email) {
      result = await pool.query(
        'SELECT id, email, phone, password_hash, avatar_url, avatar_source FROM users WHERE email = $1',
        [email]
      );
    } else {
      return res.status(400).json({ message: 'Email or phone is required' });
    }

    if (result.rows.length === 0) {
      return res.status(401).json({ message: 'Invalid credentials' });
    }

    const user = result.rows[0];
    if (!user.password_hash) {
      return res.status(401).json({
        message: 'SOCIAL_LOGIN_ONLY',
      });
    }
    const valid = await bcrypt.compare(password, user.password_hash);
    if (!valid) {
      return res.status(401).json({ message: 'Invalid credentials' });
    }

    const token = signToken(user.id);
    const displayEmail =
      user.email && !user.email.includes('@phone.myway.local') ? user.email : null;
    res.json({
      token,
      email: displayEmail,
      phone: user.phone || null,
      avatar_url: user.avatar_url || null,
      avatar_source: user.avatar_source || null,
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Server error' });
  }
});

setupOAuth(app, { pool, signToken });
const { fetchQuestions, deleteAllQuestions } = setupQuestions(app, { pool });

// --- User data ---

let practiceCommentsEnsured = false;

async function ensurePracticeCommentsTable() {
  if (practiceCommentsEnsured) return;
  const sql = pool.isTurso
    ? `CREATE TABLE IF NOT EXISTS practice_comments (
         id INTEGER PRIMARY KEY AUTOINCREMENT,
         user_id INTEGER NOT NULL,
         practice_id INTEGER NOT NULL,
         body_text TEXT NOT NULL,
         created_at DATETIME DEFAULT CURRENT_TIMESTAMP
       )`
    : `CREATE TABLE IF NOT EXISTS practice_comments (
         id SERIAL PRIMARY KEY,
         user_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
         practice_id INT NOT NULL,
         body_text TEXT NOT NULL,
         created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
       )`;
  await pool.query(sql);
  await pool
    .query(
      `CREATE INDEX IF NOT EXISTS practice_comments_practice_idx
       ON practice_comments (user_id, practice_id)`
    )
    .catch(() => {});
  practiceCommentsEnsured = true;
}

let affirmationsEnsured = false;

async function ensureAffirmations() {
  if (affirmationsEnsured) return;
  const tableSql = pool.isTurso
    ? `CREATE TABLE IF NOT EXISTS user_affirmations (
         id INTEGER PRIMARY KEY AUTOINCREMENT,
         user_id INTEGER NOT NULL,
         description TEXT NOT NULL,
         liked INTEGER NOT NULL DEFAULT 0,
         created_at DATETIME DEFAULT CURRENT_TIMESTAMP
       )`
    : `CREATE TABLE IF NOT EXISTS user_affirmations (
         id SERIAL PRIMARY KEY,
         user_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
         description TEXT NOT NULL,
         liked INT NOT NULL DEFAULT 0,
         created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
       )`;
  const commentsSql = pool.isTurso
    ? `CREATE TABLE IF NOT EXISTS affirmation_comments (
         id INTEGER PRIMARY KEY AUTOINCREMENT,
         user_id INTEGER NOT NULL,
         affirmation_id INTEGER NOT NULL,
         body_text TEXT NOT NULL,
         created_at DATETIME DEFAULT CURRENT_TIMESTAMP
       )`
    : `CREATE TABLE IF NOT EXISTS affirmation_comments (
         id SERIAL PRIMARY KEY,
         user_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
         affirmation_id INT NOT NULL,
         body_text TEXT NOT NULL,
         created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
       )`;
  await pool.query(tableSql);
  await pool.query(commentsSql);
  await pool
    .query(
      `CREATE INDEX IF NOT EXISTS affirmation_comments_item_idx
       ON affirmation_comments (user_id, affirmation_id)`
    )
    .catch(() => {});
  await pool
    .query(`ALTER TABLE practice_insights ADD COLUMN affirmation_id INTEGER`)
    .catch(() => {});
  affirmationsEnsured = true;
}

async function fetchAffirmationComments(userId, affirmationId) {
  await ensureAffirmations();
  const sql = affirmationId
    ? `SELECT id, affirmation_id, body_text, created_at
       FROM affirmation_comments
       WHERE user_id = $1 AND affirmation_id = $2
       ORDER BY created_at ASC`
    : `SELECT id, affirmation_id, body_text, created_at
       FROM affirmation_comments
       WHERE user_id = $1
       ORDER BY created_at ASC`;
  const args = affirmationId ? [userId, affirmationId] : [userId];
  const list = await pool.query(sql, args);
  return list.rows.map((r) => serializeRowTimestamps(r, ['created_at']));
}

let insightCommentsEnsured = false;

async function ensureInsightExtras() {
  if (insightCommentsEnsured) return;
  await pool
    .query(`ALTER TABLE practice_insights ADD COLUMN liked INTEGER NOT NULL DEFAULT 0`)
    .catch(() => {});
  const sql = pool.isTurso
    ? `CREATE TABLE IF NOT EXISTS insight_comments (
         id INTEGER PRIMARY KEY AUTOINCREMENT,
         user_id INTEGER NOT NULL,
         insight_id INTEGER NOT NULL,
         body_text TEXT NOT NULL,
         created_at DATETIME DEFAULT CURRENT_TIMESTAMP
       )`
    : `CREATE TABLE IF NOT EXISTS insight_comments (
         id SERIAL PRIMARY KEY,
         user_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
         insight_id INT NOT NULL,
         body_text TEXT NOT NULL,
         created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
       )`;
  await pool.query(sql);
  await pool
    .query(
      `CREATE INDEX IF NOT EXISTS insight_comments_insight_idx
       ON insight_comments (user_id, insight_id)`
    )
    .catch(() => {});
  insightCommentsEnsured = true;
}

async function fetchInsightComments(userId, insightId) {
  await ensureInsightExtras();
  const sql = insightId
    ? `SELECT id, insight_id, body_text, created_at
       FROM insight_comments
       WHERE user_id = $1 AND insight_id = $2
       ORDER BY created_at ASC`
    : `SELECT id, insight_id, body_text, created_at
       FROM insight_comments
       WHERE user_id = $1
       ORDER BY created_at ASC`;
  const args = insightId ? [userId, insightId] : [userId];
  const list = await pool.query(sql, args);
  return list.rows.map((r) => serializeRowTimestamps(r, ['created_at']));
}

async function insertInsightIfMissing(userId, matchSql, matchArgs, insertSql, insertArgs) {
  const existing = await pool.query(matchSql, matchArgs);
  if (existing.rows.length > 0) return existing.rows[0];
  const inserted = await pool.query(insertSql, insertArgs);
  return inserted.rows[0] || null;
}

async function fetchPracticeComments(userId, practiceId) {
  await ensurePracticeCommentsTable();
  const sql = practiceId
    ? `SELECT id, practice_id, body_text, created_at
       FROM practice_comments
       WHERE user_id = $1 AND practice_id = $2
       ORDER BY created_at ASC`
    : `SELECT id, practice_id, body_text, created_at
       FROM practice_comments
       WHERE user_id = $1
       ORDER BY created_at ASC`;
  const args = practiceId ? [userId, practiceId] : [userId];
  const list = await pool.query(sql, args);
  return list.rows.map((r) => serializeRowTimestamps(r, ['created_at']));
}

app.get('/api/user/data', authenticateToken, async (req, res) => {
  try {
    const userId = req.user.id;
    await ensurePracticeCommentsTable().catch(() => {});
    await ensureInsightExtras().catch(() => {});
    await ensureAffirmations().catch(() => {});
    const profileResult = await pool.query(
      'SELECT email, phone, avatar_url, avatar_source, oauth_provider FROM users WHERE id = $1',
      [userId]
    );
    const profileRow = profileResult.rows[0];
    const [moods, habitsResult, basics] = await Promise.all([
      pool.query(
        'SELECT id, emoji, text_reason, created_at FROM mood_logs WHERE user_id = $1 ORDER BY created_at DESC',
        [userId]
      ),
      pool.query(
        'SELECT id, title, type, logs, thoughts_milestones, created_at FROM habits WHERE user_id = $1 ORDER BY created_at DESC',
        [userId]
      ),
      pool.query(
        `SELECT id, type, title, created_at, COALESCE(liked, 0) AS liked
         FROM basics WHERE user_id = $1 ORDER BY created_at DESC`,
        [userId]
      ).catch(async () =>
        pool.query(
          'SELECT id, type, title, created_at FROM basics WHERE user_id = $1 ORDER BY created_at DESC',
          [userId]
        )
      ),
    ]);

    try {
      await syncAllHabitMilestonesForUser(pool, userId, habitsResult.rows);
    } catch (syncErr) {
      console.error('Habit milestone sync skipped:', syncErr.message);
    }

    const achievementsQuery = async () => {
      try {
        return await pool.query(
          `SELECT id, title, type, completed_at, habit_id, milestone_day, habit_snapshot,
                  COALESCE(hidden_from_hall, 0) AS hidden_from_hall,
                  COALESCE(liked, 0) AS liked
           FROM achievements WHERE user_id = $1 ORDER BY completed_at DESC`,
          [userId]
        );
      } catch (err) {
        if (!/no such column:\s*liked/i.test(String(err.message || err))) throw err;
        const fallback = await pool.query(
          `SELECT id, title, type, completed_at, habit_id, milestone_day, habit_snapshot,
                  COALESCE(hidden_from_hall, 0) AS hidden_from_hall
           FROM achievements WHERE user_id = $1 ORDER BY completed_at DESC`,
          [userId]
        );
        fallback.rows = fallback.rows.map((row) => ({ ...row, liked: 0 }));
        return fallback;
      }
    };

    const userPracticesQuery = async () => {
      try {
        return await pool.query(
          `SELECT id, subtitle, description, created_at, COALESCE(liked, 0) AS liked,
                  (SELECT COUNT(*) FROM practice_comments c
                    WHERE c.practice_id = user_practices.id AND c.user_id = $1) AS comment_count
           FROM user_practices WHERE user_id = $1 ORDER BY created_at DESC`,
          [userId]
        );
      } catch {
        try {
          return await pool.query(
            `SELECT id, subtitle, description, created_at, COALESCE(liked, 0) AS liked
             FROM user_practices WHERE user_id = $1 ORDER BY created_at DESC`,
            [userId]
          );
        } catch {
          return { rows: [] };
        }
      }
    };

    const userAffirmationsQuery = async () => {
      try {
        await ensureAffirmations();
        return await pool.query(
          `SELECT id, description, created_at, COALESCE(liked, 0) AS liked,
                  (SELECT COUNT(*) FROM affirmation_comments c
                    WHERE c.affirmation_id = user_affirmations.id AND c.user_id = $1) AS comment_count
           FROM user_affirmations WHERE user_id = $1 ORDER BY created_at DESC`,
          [userId]
        );
      } catch {
        return { rows: [] };
      }
    };

    const [achievements, diary, dayJournals, practiceInsights, userPractices, practiceComments, insightComments, userAffirmations, affirmationComments] = await Promise.all([
      achievementsQuery(),
      pool.query(
        'SELECT id, text_reflection, created_at FROM diary_entries WHERE user_id = $1 ORDER BY created_at DESC',
        [userId]
      ),
      pool.query(
        `SELECT id, to_char(entry_date, 'YYYY-MM-DD') AS entry_date, gratitude,
                stress_text, lesson_text, note_text,
                stress_entries, lesson_entries, note_entries, updated_at
         FROM day_journals WHERE user_id = $1 ORDER BY entry_date DESC`,
        [userId]
      ),
      fetchPracticeInsights(userId).catch(() => []),
      userPracticesQuery(),
      fetchPracticeComments(userId).catch(() => []),
      fetchInsightComments(userId).catch(() => []),
      userAffirmationsQuery(),
      fetchAffirmationComments(userId).catch(() => []),
    ]);

    const questionData = await fetchQuestions(userId).catch((err) => {
      console.error('Questions skipped:', err.message);
      return { user_questions: [], question_comments: [] };
    });

    res.json({
      ...questionData,
      user: profileRow ? userProfilePayload(profileRow) : null,
      moods: moods.rows.map((r) => serializeRowTimestamps(r, ['created_at'])),
      habits: habitsResult.rows.map(serializeHabitRow),
      basics: basics.rows.map((r) =>
        serializeRowTimestamps({ liked: r.liked ?? 0, ...r }, ['created_at'])
      ),
      achievements: achievements.rows.map((r) => serializeRowTimestamps(r, ['completed_at'])),
      diary: diary.rows.map((r) => serializeRowTimestamps(r, ['created_at'])),
      day_journals: dayJournals.rows.map(serializeDayJournalRow),
      practice_insights: practiceInsights || [],
      insight_comments: insightComments || [],
      user_practices: (userPractices.rows || []).map((r) =>
        serializeRowTimestamps(
          { liked: r.liked ?? 0, comment_count: Number(r.comment_count) || 0, ...r },
          ['created_at']
        )
      ),
      practice_comments: practiceComments || [],
      user_affirmations: (userAffirmations.rows || []).map((r) =>
        serializeRowTimestamps(
          { liked: r.liked ?? 0, comment_count: Number(r.comment_count) || 0, ...r },
          ['created_at']
        )
      ),
      affirmation_comments: affirmationComments || [],
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Server error' });
  }
});

app.put('/api/user/avatar', authenticateToken, async (req, res) => {
  try {
    const { avatar_url } = req.body;
    const row = await setManualAvatar(pool, req.user.id, avatar_url);
    res.json({ avatar_url: row.avatar_url, avatar_source: row.avatar_source });
  } catch (err) {
    if (err.status === 400) {
      return res.status(400).json({ message: err.message });
    }
    console.error(err);
    res.status(500).json({ message: 'Server error' });
  }
});

app.delete('/api/user/avatar', authenticateToken, async (req, res) => {
  try {
    const row = await clearUserAvatar(pool, req.user.id);
    res.json({ avatar_url: row.avatar_url, avatar_source: row.avatar_source });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Server error' });
  }
});

app.delete('/api/user/reset', authenticateToken, async (req, res) => {
  const client = await pool.connect();
  try {
    const userId = req.user.id;
    await client.query('BEGIN');
    await client.query('DELETE FROM mood_logs WHERE user_id = $1', [userId]);
    await client.query('DELETE FROM habits WHERE user_id = $1', [userId]);
    await client.query('DELETE FROM basics WHERE user_id = $1', [userId]);
    await client.query('DELETE FROM achievements WHERE user_id = $1', [userId]);
    await client.query('DELETE FROM diary_entries WHERE user_id = $1', [userId]);
    await client.query('DELETE FROM day_journals WHERE user_id = $1', [userId]);
    await client.query('DELETE FROM insight_comments WHERE user_id = $1', [userId]).catch(() => {});
    await client.query('DELETE FROM practice_insights WHERE user_id = $1', [userId]).catch(() => {});
    await client.query('DELETE FROM practice_comments WHERE user_id = $1', [userId]).catch(() => {});
    await client.query('DELETE FROM user_practices WHERE user_id = $1', [userId]).catch(() => {});
    await client.query('DELETE FROM affirmation_comments WHERE user_id = $1', [userId]).catch(() => {});
    await client.query('DELETE FROM user_affirmations WHERE user_id = $1', [userId]).catch(() => {});
    await client.query('COMMIT');
    await deleteAllQuestions(userId);
    res.json({ message: 'All user data cleared' });
  } catch (err) {
    await client.query('ROLLBACK');
    console.error(err);
    res.status(500).json({ message: 'Server error' });
  } finally {
    client.release();
  }
});

// --- CRUD entities ---

app.post('/api/moods', authenticateToken, async (req, res) => {
  try {
    const { emoji, text_reason } = req.body;
    if (!emoji) {
      return res.status(400).json({ message: 'emoji is required' });
    }
    const result = await pool.query(
      `INSERT INTO mood_logs (user_id, emoji, text_reason)
       VALUES ($1, $2, $3)
       RETURNING id, emoji, text_reason, created_at`,
      [req.user.id, emoji, text_reason ?? null]
    );
    res.status(201).json(result.rows[0]);
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Server error' });
  }
});

app.put('/api/moods/:id', authenticateToken, async (req, res) => {
  try {
    const moodId = Number(req.params.id);
    const { emoji, text_reason } = req.body;
    if (!emoji) {
      return res.status(400).json({ message: 'emoji is required' });
    }
    const result = await pool.query(
      `UPDATE mood_logs
       SET emoji = $1, text_reason = $2
       WHERE id = $3 AND user_id = $4
       RETURNING id, emoji, text_reason, created_at`,
      [emoji, text_reason ?? null, moodId, req.user.id]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ message: 'Mood not found' });
    }
    res.json(result.rows[0]);
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Server error' });
  }
});

async function removeMoodHandler(req, res) {
  try {
    const moodId = Number(req.params.id);
    const userId = Number(req.user.id);
    if (!Number.isFinite(moodId)) {
      return res.status(400).json({ message: 'Invalid id' });
    }
    if (!Number.isFinite(userId)) {
      return res.status(401).json({ message: 'Invalid session' });
    }
    const deleted = await pool.query(
      `DELETE FROM mood_logs WHERE id = $1 AND user_id = $2 RETURNING id`,
      [moodId, userId]
    );
    if (deleted.rows.length === 0) {
      return res.status(404).json({ message: 'Запись настроения не найдена' });
    }
    res.json({ ok: true, id: moodId });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Server error' });
  }
}

app.delete('/api/moods/:id', authenticateToken, removeMoodHandler);
app.post('/api/moods/:id/delete', authenticateToken, removeMoodHandler);

app.post('/api/habits', authenticateToken, async (req, res) => {
  try {
    const { title, type } = req.body;
    if (!title || !type) {
      return res.status(400).json({ message: 'title and type are required' });
    }
    if (!['will_do', 'wont_do'].includes(type)) {
      return res.status(400).json({ message: 'type must be will_do or wont_do' });
    }
    const result = await pool.query(
      `INSERT INTO habits (user_id, title, type)
       VALUES ($1, $2, $3)
       RETURNING id, title, type, logs, thoughts_milestones, created_at`,
      [req.user.id, title, type]
    );
    res.status(201).json(result.rows[0]);
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Server error' });
  }
});

app.put('/api/habits/:id', authenticateToken, async (req, res) => {
  try {
    const habitId = Number(req.params.id);
    const { title, type } = req.body;
    if (!title || !type) {
      return res.status(400).json({ message: 'title and type are required' });
    }
    if (!['will_do', 'wont_do'].includes(type)) {
      return res.status(400).json({ message: 'type must be will_do or wont_do' });
    }
    const result = await pool.query(
      `UPDATE habits
       SET title = $1, type = $2
       WHERE id = $3 AND user_id = $4
       RETURNING id, title, type, logs, thoughts_milestones, created_at`,
      [String(title).trim(), type, habitId, req.user.id]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ message: 'Habit not found' });
    }
    res.json(result.rows[0]);
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Server error' });
  }
});

app.post('/api/basics', authenticateToken, async (req, res) => {
  try {
    const { title, type } = req.body;
    if (!title || !type) {
      return res.status(400).json({ message: 'title and type are required' });
    }
    if (!['want', 'can'].includes(type)) {
      return res.status(400).json({ message: 'type must be want or can' });
    }
    const result = await pool.query(
      `INSERT INTO basics (user_id, title, type)
       VALUES ($1, $2, $3)
       RETURNING id, type, title, created_at`,
      [req.user.id, title, type]
    );
    res.status(201).json(result.rows[0]);
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Server error' });
  }
});

app.put('/api/basics/:id', authenticateToken, async (req, res) => {
  try {
    const basicId = Number(req.params.id);
    const { title, type } = req.body;
    if (!title || !type) {
      return res.status(400).json({ message: 'title and type are required' });
    }
    if (!['want', 'can'].includes(type)) {
      return res.status(400).json({ message: 'type must be want or can' });
    }
    const result = await pool.query(
      `UPDATE basics
       SET title = $1, type = $2
       WHERE id = $3 AND user_id = $4
       RETURNING id, type, title, created_at`,
      [String(title).trim(), type, basicId, req.user.id]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ message: 'Basic not found' });
    }
    res.json(result.rows[0]);
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Server error' });
  }
});

async function removeBasicHandler(req, res) {
  try {
    const basicId = Number(req.params.id);
    const userId = Number(req.user.id);
    if (!Number.isFinite(basicId)) {
      return res.status(400).json({ message: 'Invalid id' });
    }
    if (!Number.isFinite(userId)) {
      return res.status(401).json({ message: 'Invalid session' });
    }
    const deleted = await pool.query(
      `DELETE FROM basics WHERE id = $1 AND user_id = $2 RETURNING id`,
      [basicId, userId]
    );
    if (deleted.rows.length === 0) {
      return res.status(404).json({ message: 'Пункт базиса не найден' });
    }
    res.json({ ok: true, id: basicId });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Server error' });
  }
}

app.delete('/api/basics/:id', authenticateToken, removeBasicHandler);
app.post('/api/basics/:id/delete', authenticateToken, removeBasicHandler);

app.post('/api/achievements', authenticateToken, async (req, res) => {
  try {
    const { title, type } = req.body;
    if (!title || !type) {
      return res.status(400).json({ message: 'title and type are required' });
    }
    if (type !== 'manual_achievement') {
      return res.status(400).json({ message: 'type must be manual_achievement' });
    }
    const result = await pool.query(
      `INSERT INTO achievements (user_id, title, type)
       VALUES ($1, $2, $3)
       RETURNING id, title, type, completed_at`,
      [req.user.id, title, type]
    );
    res.status(201).json(result.rows[0]);
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Server error' });
  }
});

app.put('/api/achievements/:id', authenticateToken, async (req, res) => {
  try {
    const achievementId = Number(req.params.id);
    const { title } = req.body;
    if (!title || !String(title).trim()) {
      return res.status(400).json({ message: 'title is required' });
    }
    const result = await pool.query(
      `UPDATE achievements
       SET title = $1
       WHERE id = $2 AND user_id = $3
       RETURNING id, title, type, completed_at`,
      [String(title).trim(), achievementId, req.user.id]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ message: 'Achievement not found' });
    }
    res.json(result.rows[0]);
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Server error' });
  }
});

const DELETABLE_ACHIEVEMENT_TYPES = new Set(['manual_achievement', 'habit_archive']);

async function removeAchievementHandler(req, res) {
  try {
    const achievementId = Number(req.params.id);
    const userId = Number(req.user.id);
    if (!Number.isFinite(achievementId)) {
      return res.status(400).json({ message: 'Invalid id' });
    }
    if (!Number.isFinite(userId)) {
      return res.status(401).json({ message: 'Invalid session' });
    }
    const existing = await pool.query(
      `SELECT id, type FROM achievements WHERE id = $1 AND user_id = $2`,
      [achievementId, userId]
    );
    if (existing.rows.length === 0) {
      return res.status(404).json({ message: 'Достижение не найдено' });
    }
    const type = String(existing.rows[0].type).trim();
    if (!DELETABLE_ACHIEVEMENT_TYPES.has(type)) {
      return res.status(400).json({ message: 'Эту запись нельзя удалить' });
    }
    if (type === 'habit_archive') {
      const hidden = await pool.query(
        `UPDATE achievements SET hidden_from_hall = TRUE
         WHERE id = $1 AND user_id = $2
         RETURNING id, title, type, completed_at, habit_id, milestone_day, habit_snapshot,
                   hidden_from_hall`,
        [achievementId, userId]
      );
      if (hidden.rows.length === 0) {
        return res.status(404).json({ message: 'Достижение не найдено' });
      }
      return res.json({
        ok: true,
        id: achievementId,
        hiddenFromHall: true,
        achievement: hidden.rows[0],
      });
    }
    await pool.query(
      `UPDATE practice_insights SET achievement_id = NULL
       WHERE user_id = $1 AND achievement_id = $2`,
      [userId, achievementId]
    ).catch(() => {});
    const deleted = await pool.query(
      `DELETE FROM achievements WHERE id = $1 AND user_id = $2 RETURNING id`,
      [achievementId, userId]
    );
    if (deleted.rows.length === 0) {
      return res.status(404).json({ message: 'Достижение не найдено' });
    }
    res.json({ ok: true, id: achievementId });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Server error' });
  }
}

app.delete('/api/achievements/:id', authenticateToken, removeAchievementHandler);
app.post('/api/achievements/:id/delete', authenticateToken, removeAchievementHandler);

function achievementSectionLabel(type) {
  if (type === 'habit_archive') return 'Архив привычки';
  if (type === 'habit_milestone') return 'Веха привычки';
  return 'Достижение';
}

app.put('/api/insights/:id', authenticateToken, async (req, res) => {
  try {
    const insightId = Number(req.params.id);
    const title = String(req.body.title ?? req.body.section_label ?? '').trim();
    const bodyText = String(req.body.body_text ?? req.body.text ?? '').trim();
    const sectionLabel = String(req.body.section_label ?? title).trim();
    if (!bodyText) {
      return res.status(400).json({ message: 'text is required' });
    }
    const result = await pool.query(
      `UPDATE practice_insights
       SET title = $1, body_text = $2, section_label = $3
       WHERE id = $4 AND user_id = $5
       RETURNING id, source_type, achievement_id, basic_id, practice_id, entry_date,
                 journal_section, journal_entry_id, title, body_text, section_label,
                 created_at, COALESCE(liked, 0) AS liked`,
      [title || sectionLabel || 'Мысль', bodyText, sectionLabel || title, insightId, req.user.id]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ message: 'Insight not found' });
    }
    res.json(
      serializeRowTimestamps(
        { comment_count: result.rows[0].comment_count, ...result.rows[0] },
        ['created_at']
      )
    );
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Server error' });
  }
});

app.post('/api/insights/:id/delete', authenticateToken, async (req, res) => {
  try {
    const insightId = Number(req.params.id);
    await pool.query(
      `DELETE FROM insight_comments WHERE user_id = $1 AND insight_id = $2`,
      [req.user.id, insightId]
    ).catch(() => {});
    const result = await pool.query(
      `DELETE FROM practice_insights WHERE id = $1 AND user_id = $2 RETURNING id`,
      [insightId, req.user.id]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ message: 'Insight not found' });
    }
    res.json({ deleted: true, id: insightId });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Server error' });
  }
});

app.post('/api/insights/:id/like', authenticateToken, async (req, res) => {
  try {
    const insightId = Number(req.params.id);
    const liked = Boolean(req.body.liked);
    const result = await pool.query(
      `UPDATE practice_insights SET liked = $1 WHERE id = $2 AND user_id = $3 RETURNING id`,
      [liked ? 1 : 0, insightId, req.user.id]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ message: 'Insight not found' });
    }
    res.json({ id: insightId, liked });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Server error' });
  }
});

app.post('/api/insights/:id/comments', authenticateToken, async (req, res) => {
  try {
    const insightId = Number(req.params.id);
    const bodyText = String(req.body.text ?? req.body.body_text ?? '').trim();
    if (!bodyText) {
      return res.status(400).json({ message: 'text is required' });
    }
    if (bodyText.length > 4000) {
      return res.status(400).json({ message: 'Комментарий слишком длинный' });
    }
    const found = await pool.query(
      `SELECT id FROM practice_insights WHERE id = $1 AND user_id = $2`,
      [insightId, req.user.id]
    );
    if (found.rows.length === 0) {
      return res.status(404).json({ message: 'Insight not found' });
    }
    await ensureInsightExtras();
    const result = await pool.query(
      `INSERT INTO insight_comments (user_id, insight_id, body_text)
       VALUES ($1, $2, $3)
       RETURNING id, insight_id, body_text, created_at`,
      [req.user.id, insightId, bodyText]
    );
    res.status(201).json(serializeRowTimestamps(result.rows[0], ['created_at']));
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Server error' });
  }
});

app.put('/api/insights/comments/:id', authenticateToken, async (req, res) => {
  try {
    const commentId = Number(req.params.id);
    const bodyText = String(req.body.text ?? req.body.body_text ?? '').trim();
    if (!bodyText) {
      return res.status(400).json({ message: 'text is required' });
    }
    const result = await pool.query(
      `UPDATE insight_comments SET body_text = $1
       WHERE id = $2 AND user_id = $3
       RETURNING id, insight_id, body_text, created_at`,
      [bodyText, commentId, req.user.id]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ message: 'Comment not found' });
    }
    res.json(serializeRowTimestamps(result.rows[0], ['created_at']));
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Server error' });
  }
});

app.post('/api/insights/comments/:id/delete', authenticateToken, async (req, res) => {
  try {
    const commentId = Number(req.params.id);
    const result = await pool.query(
      `DELETE FROM insight_comments WHERE id = $1 AND user_id = $2 RETURNING id, insight_id`,
      [commentId, req.user.id]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ message: 'Comment not found' });
    }
    res.json({ deleted: true, id: commentId, insight_id: result.rows[0].insight_id });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Server error' });
  }
});

async function fetchPracticeInsights(userId) {
  await ensureInsightExtras().catch(() => {});
  try {
    const list = await pool.query(
      `SELECT id, source_type, achievement_id, basic_id, practice_id, entry_date, journal_section,
              journal_entry_id, title, body_text, section_label, created_at,
              COALESCE(liked, 0) AS liked,
              (SELECT COUNT(*) FROM insight_comments c
                WHERE c.insight_id = practice_insights.id AND c.user_id = $1) AS comment_count
       FROM practice_insights WHERE user_id = $1 ORDER BY created_at DESC`,
      [userId]
    );
    return list.rows.map((r) =>
      serializeRowTimestamps(
        { liked: Number(r.liked) || 0, comment_count: Number(r.comment_count) || 0, ...r },
        ['created_at']
      )
    );
  } catch {
    try {
      const list = await pool.query(
        `SELECT id, source_type, achievement_id, basic_id, practice_id, entry_date, journal_section,
                journal_entry_id, title, body_text, section_label, created_at, COALESCE(liked, 0) AS liked
         FROM practice_insights WHERE user_id = $1 ORDER BY created_at DESC`,
        [userId]
      );
      return list.rows.map((r) =>
        serializeRowTimestamps({ liked: Number(r.liked) || 0, comment_count: 0, ...r }, ['created_at'])
      );
    } catch {
      const list = await pool.query(
        `SELECT id, source_type, achievement_id, entry_date, journal_section, journal_entry_id,
                title, body_text, section_label, created_at
         FROM practice_insights WHERE user_id = $1 ORDER BY created_at DESC`,
        [userId]
      );
      return list.rows.map((r) =>
        serializeRowTimestamps({ liked: 0, comment_count: 0, ...r }, ['created_at'])
      );
    }
  }
}


app.post('/api/achievements/:id/like', authenticateToken, async (req, res) => {
  try {
    const achievementId = Number(req.params.id);
    const liked = Boolean(req.body.liked);
    const userId = req.user.id;
    const aRes = await pool.query(
      `SELECT id, title, type FROM achievements WHERE id = $1 AND user_id = $2`,
      [achievementId, userId]
    );
    if (aRes.rows.length === 0) {
      return res.status(404).json({ message: 'Achievement not found' });
    }
    const row = aRes.rows[0];
    await pool.query(`UPDATE achievements SET liked = $1 WHERE id = $2 AND user_id = $3`, [
      liked ? 1 : 0,
      achievementId,
      userId,
    ]);
    if (liked) {
      await insertInsightIfMissing(
        userId,
        `SELECT id FROM practice_insights
         WHERE user_id = $1 AND achievement_id = $2 AND source_type = 'achievement'`,
        [userId, achievementId],
        `INSERT INTO practice_insights (
           user_id, source_type, achievement_id, title, body_text, section_label, liked
         ) VALUES ($1, 'achievement', $2, $3, $3, $4, 1)
         RETURNING id`,
        [userId, achievementId, row.title, achievementSectionLabel(row.type)]
      );
    }
    res.json({
      id: achievementId,
      liked,
      practice_insights: await fetchPracticeInsights(userId),
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Server error' });
  }
});

app.post('/api/day-journal/entry/like', authenticateToken, async (req, res) => {
  try {
    const userId = req.user.id;
    const liked = Boolean(req.body.liked);
    const entryDate = parseEntryDate(req.body.entry_date);
    const section = String(req.body.section || '');
    const entryId = String(req.body.entry_id || '');
    const title = String(req.body.title || '').trim();
    const text = String(req.body.text || '').trim();
    const sectionLabel = String(req.body.section_label || '').trim();
    if (!entryDate || !DAY_JOURNAL_SECTIONS.has(section) || !entryId || !text) {
      return res.status(400).json({ message: 'Invalid like payload' });
    }
    await ensureInsightExtras().catch(() => {});
    const row = await fetchDayJournalRow(pool, userId, entryDate);
    let dayJournal = null;
    if (row) {
      const arrays = loadJournalArrays(row);
      if (setJournalEntryLiked(arrays, section, entryId, liked)) {
        dayJournal = await persistDayJournalArrays(pool, userId, entryDate, arrays);
      }
    }
    if (liked) {
      await insertInsightIfMissing(
        userId,
        `SELECT id FROM practice_insights
         WHERE user_id = $1 AND source_type = 'day_journal'
           AND entry_date = $2 AND journal_section = $3 AND journal_entry_id = $4`,
        [userId, entryDate, section, entryId],
        `INSERT INTO practice_insights (
           user_id, source_type, entry_date, journal_section, journal_entry_id,
           title, body_text, section_label, liked
         ) VALUES ($1, 'day_journal', $2, $3, $4, $5, $6, $7, 1)
         RETURNING id`,
        [userId, entryDate, section, entryId, title || sectionLabel, text, sectionLabel || title]
      );
    }
    res.json({
      liked,
      day_journal: dayJournal,
      practice_insights: await fetchPracticeInsights(userId),
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Server error' });
  }
});

app.post('/api/practices', authenticateToken, async (req, res) => {
  try {
    const description = String(req.body.description ?? '').trim();
    const subtitle = String(req.body.subtitle ?? '').trim();
    if (!description) {
      return res.status(400).json({ message: 'description is required' });
    }
    const result = await pool.query(
      `INSERT INTO user_practices (user_id, subtitle, description)
       VALUES ($1, $2, $3)
       RETURNING id, subtitle, description, created_at, COALESCE(liked, 0) AS liked`,
      [req.user.id, subtitle, description]
    );
    res.status(201).json(
      serializeRowTimestamps(
        { liked: 0, comment_count: 0, ...result.rows[0] },
        ['created_at']
      )
    );
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Server error' });
  }
});

app.post('/api/practices/:id/delete', authenticateToken, async (req, res) => {
  try {
    const practiceId = Number(req.params.id);
    const result = await pool.query(
      `DELETE FROM user_practices WHERE id = $1 AND user_id = $2 RETURNING id`,
      [practiceId, req.user.id]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ message: 'Practice not found' });
    }
    await pool.query(
      `UPDATE practice_insights SET practice_id = NULL
       WHERE user_id = $1 AND practice_id = $2`,
      [req.user.id, practiceId]
    ).catch(() => {});
    await pool.query(
      `DELETE FROM practice_comments WHERE user_id = $1 AND practice_id = $2`,
      [req.user.id, practiceId]
    ).catch(() => {});
    res.json({ deleted: true, id: practiceId });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Server error' });
  }
});

app.put('/api/practices/:id', authenticateToken, async (req, res) => {
  try {
    const practiceId = Number(req.params.id);
    const description = String(req.body.description ?? '').trim();
    const subtitle = String(req.body.subtitle ?? '').trim();
    if (!description) {
      return res.status(400).json({ message: 'description is required' });
    }
    const result = await pool.query(
      `UPDATE user_practices
       SET subtitle = $1, description = $2
       WHERE id = $3 AND user_id = $4
       RETURNING id, subtitle, description, created_at, COALESCE(liked, 0) AS liked`,
      [subtitle, description, practiceId, req.user.id]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ message: 'Practice not found' });
    }
    res.json(serializeRowTimestamps({ comment_count: result.rows[0].comment_count, ...result.rows[0] }, ['created_at']));
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Server error' });
  }
});

app.get('/api/practices/:id/comments', authenticateToken, async (req, res) => {
  try {
    const practiceId = Number(req.params.id);
    const found = await pool.query(
      `SELECT id FROM user_practices WHERE id = $1 AND user_id = $2`,
      [practiceId, req.user.id]
    );
    if (found.rows.length === 0) {
      return res.status(404).json({ message: 'Practice not found' });
    }
    const comments = await fetchPracticeComments(req.user.id, practiceId);
    res.json({ comments });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Server error' });
  }
});

app.post('/api/practices/:id/comments', authenticateToken, async (req, res) => {
  try {
    const practiceId = Number(req.params.id);
    const bodyText = String(req.body.text ?? req.body.body_text ?? '').trim();
    if (!bodyText) {
      return res.status(400).json({ message: 'text is required' });
    }
    if (bodyText.length > 4000) {
      return res.status(400).json({ message: 'Комментарий слишком длинный' });
    }
    const found = await pool.query(
      `SELECT id FROM user_practices WHERE id = $1 AND user_id = $2`,
      [practiceId, req.user.id]
    );
    if (found.rows.length === 0) {
      return res.status(404).json({ message: 'Practice not found' });
    }
    await ensurePracticeCommentsTable();
    const result = await pool.query(
      `INSERT INTO practice_comments (user_id, practice_id, body_text)
       VALUES ($1, $2, $3)
       RETURNING id, practice_id, body_text, created_at`,
      [req.user.id, practiceId, bodyText]
    );
    res.status(201).json(serializeRowTimestamps(result.rows[0], ['created_at']));
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Server error' });
  }
});

app.put('/api/practices/comments/:id', authenticateToken, async (req, res) => {
  try {
    const commentId = Number(req.params.id);
    const bodyText = String(req.body.text ?? req.body.body_text ?? '').trim();
    if (!bodyText) {
      return res.status(400).json({ message: 'text is required' });
    }
    const result = await pool.query(
      `UPDATE practice_comments SET body_text = $1
       WHERE id = $2 AND user_id = $3
       RETURNING id, practice_id, body_text, created_at`,
      [bodyText, commentId, req.user.id]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ message: 'Comment not found' });
    }
    res.json(serializeRowTimestamps(result.rows[0], ['created_at']));
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Server error' });
  }
});

app.post('/api/practices/comments/:id/delete', authenticateToken, async (req, res) => {
  try {
    const commentId = Number(req.params.id);
    const result = await pool.query(
      `DELETE FROM practice_comments WHERE id = $1 AND user_id = $2 RETURNING id, practice_id`,
      [commentId, req.user.id]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ message: 'Comment not found' });
    }
    res.json({ deleted: true, id: commentId, practice_id: result.rows[0].practice_id });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Server error' });
  }
});

app.post('/api/practices/:id/like', authenticateToken, async (req, res) => {
  try {
    const practiceId = Number(req.params.id);
    const liked = Boolean(req.body.liked);
    const userId = req.user.id;
    const found = await pool.query(
      `SELECT id, subtitle, description FROM user_practices WHERE id = $1 AND user_id = $2`,
      [practiceId, userId]
    );
    if (found.rows.length === 0) {
      return res.status(404).json({ message: 'Practice not found' });
    }
    const row = found.rows[0];
    await pool.query(`UPDATE user_practices SET liked = $1 WHERE id = $2 AND user_id = $3`, [
      liked ? 1 : 0,
      practiceId,
      userId,
    ]);
    if (liked) {
      const title = row.subtitle || 'Моя практика';
      await insertInsightIfMissing(
        userId,
        `SELECT id FROM practice_insights
         WHERE user_id = $1 AND practice_id = $2 AND source_type = 'practice'`,
        [userId, practiceId],
        `INSERT INTO practice_insights (
           user_id, source_type, practice_id, title, body_text, section_label, liked
         ) VALUES ($1, 'practice', $2, $3, $4, $5, 1)
         RETURNING id`,
        [userId, practiceId, title, row.description, 'Практика']
      );
    }
    res.json({
      id: practiceId,
      liked,
      practice_insights: await fetchPracticeInsights(userId),
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Server error' });
  }
});

app.post('/api/affirmations', authenticateToken, async (req, res) => {
  try {
    const description = String(req.body.description ?? '').trim();
    if (!description) {
      return res.status(400).json({ message: 'description is required' });
    }
    await ensureAffirmations();
    const result = await pool.query(
      `INSERT INTO user_affirmations (user_id, description)
       VALUES ($1, $2)
       RETURNING id, description, created_at, COALESCE(liked, 0) AS liked`,
      [req.user.id, description]
    );
    res.status(201).json(
      serializeRowTimestamps(
        { liked: 0, comment_count: 0, ...result.rows[0] },
        ['created_at']
      )
    );
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Server error' });
  }
});

app.post('/api/affirmations/:id/delete', authenticateToken, async (req, res) => {
  try {
    const affirmationId = Number(req.params.id);
    const result = await pool.query(
      `DELETE FROM user_affirmations WHERE id = $1 AND user_id = $2 RETURNING id`,
      [affirmationId, req.user.id]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ message: 'Affirmation not found' });
    }
    await pool.query(
      `UPDATE practice_insights SET affirmation_id = NULL
       WHERE user_id = $1 AND affirmation_id = $2`,
      [req.user.id, affirmationId]
    ).catch(() => {});
    await pool.query(
      `DELETE FROM affirmation_comments WHERE user_id = $1 AND affirmation_id = $2`,
      [req.user.id, affirmationId]
    ).catch(() => {});
    res.json({ deleted: true, id: affirmationId });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Server error' });
  }
});

app.put('/api/affirmations/:id', authenticateToken, async (req, res) => {
  try {
    const affirmationId = Number(req.params.id);
    const description = String(req.body.description ?? '').trim();
    if (!description) {
      return res.status(400).json({ message: 'description is required' });
    }
    const result = await pool.query(
      `UPDATE user_affirmations
       SET description = $1
       WHERE id = $2 AND user_id = $3
       RETURNING id, description, created_at, COALESCE(liked, 0) AS liked`,
      [description, affirmationId, req.user.id]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ message: 'Affirmation not found' });
    }
    res.json(serializeRowTimestamps(result.rows[0], ['created_at']));
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Server error' });
  }
});

app.post('/api/affirmations/:id/comments', authenticateToken, async (req, res) => {
  try {
    const affirmationId = Number(req.params.id);
    const bodyText = String(req.body.text ?? req.body.body_text ?? '').trim();
    if (!bodyText) {
      return res.status(400).json({ message: 'text is required' });
    }
    if (bodyText.length > 4000) {
      return res.status(400).json({ message: 'Комментарий слишком длинный' });
    }
    const found = await pool.query(
      `SELECT id FROM user_affirmations WHERE id = $1 AND user_id = $2`,
      [affirmationId, req.user.id]
    );
    if (found.rows.length === 0) {
      return res.status(404).json({ message: 'Affirmation not found' });
    }
    await ensureAffirmations();
    const result = await pool.query(
      `INSERT INTO affirmation_comments (user_id, affirmation_id, body_text)
       VALUES ($1, $2, $3)
       RETURNING id, affirmation_id, body_text, created_at`,
      [req.user.id, affirmationId, bodyText]
    );
    res.status(201).json(serializeRowTimestamps(result.rows[0], ['created_at']));
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Server error' });
  }
});

app.put('/api/affirmations/comments/:id', authenticateToken, async (req, res) => {
  try {
    const commentId = Number(req.params.id);
    const bodyText = String(req.body.text ?? req.body.body_text ?? '').trim();
    if (!bodyText) {
      return res.status(400).json({ message: 'text is required' });
    }
    const result = await pool.query(
      `UPDATE affirmation_comments SET body_text = $1
       WHERE id = $2 AND user_id = $3
       RETURNING id, affirmation_id, body_text, created_at`,
      [bodyText, commentId, req.user.id]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ message: 'Comment not found' });
    }
    res.json(serializeRowTimestamps(result.rows[0], ['created_at']));
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Server error' });
  }
});

app.post('/api/affirmations/comments/:id/delete', authenticateToken, async (req, res) => {
  try {
    const commentId = Number(req.params.id);
    const result = await pool.query(
      `DELETE FROM affirmation_comments WHERE id = $1 AND user_id = $2 RETURNING id, affirmation_id`,
      [commentId, req.user.id]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ message: 'Comment not found' });
    }
    res.json({ deleted: true, id: commentId, affirmation_id: result.rows[0].affirmation_id });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Server error' });
  }
});

app.post('/api/affirmations/:id/like', authenticateToken, async (req, res) => {
  try {
    const affirmationId = Number(req.params.id);
    const liked = Boolean(req.body.liked);
    const userId = req.user.id;
    await ensureAffirmations();
    const found = await pool.query(
      `SELECT id, description FROM user_affirmations WHERE id = $1 AND user_id = $2`,
      [affirmationId, userId]
    );
    if (found.rows.length === 0) {
      return res.status(404).json({ message: 'Affirmation not found' });
    }
    const row = found.rows[0];
    await pool.query(`UPDATE user_affirmations SET liked = $1 WHERE id = $2 AND user_id = $3`, [
      liked ? 1 : 0,
      affirmationId,
      userId,
    ]);
    if (liked) {
      await insertInsightIfMissing(
        userId,
        `SELECT id FROM practice_insights
         WHERE user_id = $1 AND affirmation_id = $2 AND source_type = 'affirmation'`,
        [userId, affirmationId],
        `INSERT INTO practice_insights (
           user_id, source_type, affirmation_id, title, body_text, section_label, liked
         ) VALUES ($1, 'affirmation', $2, $3, $4, $5, 1)
         RETURNING id`,
        [userId, affirmationId, 'Аффирмация', row.description, 'Аффирмация']
      );
    }
    res.json({
      id: affirmationId,
      liked,
      practice_insights: await fetchPracticeInsights(userId),
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Server error' });
  }
});

app.post('/api/basics/:id/like', authenticateToken, async (req, res) => {
  try {
    const basicId = Number(req.params.id);
    const liked = Boolean(req.body.liked);
    const userId = req.user.id;
    const found = await pool.query(
      `SELECT id, title, type FROM basics WHERE id = $1 AND user_id = $2`,
      [basicId, userId]
    );
    if (found.rows.length === 0) {
      return res.status(404).json({ message: 'Basic not found' });
    }
    const row = found.rows[0];
    await pool.query(`UPDATE basics SET liked = $1 WHERE id = $2 AND user_id = $3`, [
      liked ? 1 : 0,
      basicId,
      userId,
    ]);
    if (liked) {
      const sectionLabel = row.type === 'can' ? 'Могу' : 'Хочу';
      await insertInsightIfMissing(
        userId,
        `SELECT id FROM practice_insights
         WHERE user_id = $1 AND basic_id = $2 AND source_type = 'basic'`,
        [userId, basicId],
        `INSERT INTO practice_insights (
           user_id, source_type, basic_id, title, body_text, section_label, liked
         ) VALUES ($1, 'basic', $2, $3, $3, $4, 1)
         RETURNING id`,
        [userId, basicId, row.title, sectionLabel]
      );
    }
    res.json({
      id: basicId,
      liked,
      practice_insights: await fetchPracticeInsights(userId),
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Server error' });
  }
});

app.post('/api/habits/:id/to-basic', authenticateToken, async (req, res) => {
  try {
    const habitId = Number(req.params.id);
    const basicType = String(req.body.type || '');
    if (!['want', 'can'].includes(basicType)) {
      return res.status(400).json({ message: 'type must be want or can' });
    }
    const hRes = await pool.query(
      `SELECT id, title FROM habits WHERE id = $1 AND user_id = $2`,
      [habitId, req.user.id]
    );
    if (hRes.rows.length === 0) {
      return res.status(404).json({ message: 'Habit not found' });
    }
    const title = String(req.body.title || hRes.rows[0].title).trim() || hRes.rows[0].title;
    const basic = await pool.query(
      `INSERT INTO basics (user_id, title, type)
       VALUES ($1, $2, $3)
       RETURNING id, type, title, created_at, COALESCE(liked, 0) AS liked`,
      [req.user.id, title, basicType]
    );
    await pool.query(`DELETE FROM habits WHERE id = $1 AND user_id = $2`, [
      habitId,
      req.user.id,
    ]);
    res.json({
      basic: serializeRowTimestamps(basic.rows[0], ['created_at']),
      deletedHabitId: habitId,
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Server error' });
  }
});

app.post('/api/basics/:id/to-habit', authenticateToken, async (req, res) => {
  try {
    const basicId = Number(req.params.id);
    const habitType = String(req.body.type || 'will_do');
    if (!['will_do', 'wont_do'].includes(habitType)) {
      return res.status(400).json({ message: 'type must be will_do or wont_do' });
    }
    const bRes = await pool.query(
      `SELECT id, title FROM basics WHERE id = $1 AND user_id = $2`,
      [basicId, req.user.id]
    );
    if (bRes.rows.length === 0) {
      return res.status(404).json({ message: 'Basic not found' });
    }
    const title = String(req.body.title || bRes.rows[0].title).trim() || bRes.rows[0].title;
    const habit = await pool.query(
      `INSERT INTO habits (user_id, title, type)
       VALUES ($1, $2, $3)
       RETURNING id, title, type, logs, thoughts_milestones, created_at`,
      [req.user.id, title, habitType]
    );
    await pool.query(
      `UPDATE practice_insights SET basic_id = NULL WHERE user_id = $1 AND basic_id = $2`,
      [req.user.id, basicId]
    ).catch(() => {});
    await pool.query(`DELETE FROM basics WHERE id = $1 AND user_id = $2`, [
      basicId,
      req.user.id,
    ]);
    res.json({
      habit: serializeHabitRow(habit.rows[0]),
      deletedBasicId: basicId,
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Server error' });
  }
});

app.post('/api/day-journal/entry', authenticateToken, async (req, res) => {
  try {
    const section = String(req.body.section || '');
    const text = String(req.body.text ?? '').trim();
    if (!DAY_JOURNAL_SECTIONS.has(section)) {
      return res.status(400).json({ message: 'Invalid section' });
    }
    if (!text) {
      return res.status(400).json({ message: 'Заполните поле перед сохранением' });
    }
    const entryDate = parseEntryDate(req.body.entry_date);
    if (!entryDate) {
      return res.status(400).json({ message: 'Invalid entry_date' });
    }

    const existingRow = await pool.query(
      `SELECT gratitude, stress_text, lesson_text, note_text, stress_entries, lesson_entries, note_entries
       FROM day_journals WHERE user_id = $1 AND entry_date = $2`,
      [req.user.id, entryDate]
    );
    const prev = existingRow.rows[0];
    const stamp = {
      id: String(Date.now()),
      created_at: nowIsoUtc(),
    };

    let gratitude = Array.isArray(prev?.gratitude) ? [...prev.gratitude] : [];
    let stressEntries = parseTextEntries(prev?.stress_entries, prev?.stress_text);
    let lessonEntries = parseTextEntries(prev?.lesson_entries, prev?.lesson_text);
    let noteEntries = parseTextEntries(prev?.note_entries, prev?.note_text);

    if (section === 'gratitude') {
      gratitude.push({ what: text, whom: '', id: stamp.id, created_at: stamp.created_at });
    } else if (section === 'stress') {
      stressEntries.push({ id: stamp.id, text, created_at: stamp.created_at });
    } else if (section === 'lesson') {
      lessonEntries.push({ id: stamp.id, text, created_at: stamp.created_at });
    } else if (section === 'note') {
      noteEntries.push({ id: stamp.id, text, created_at: stamp.created_at });
    }

    const result = await pool.query(
      `INSERT INTO day_journals (
         user_id, entry_date, gratitude, stress_text, lesson_text, note_text,
         stress_entries, lesson_entries, note_entries, updated_at
       )
       VALUES ($1, $2, $3::jsonb, '', '', '', $4::jsonb, $5::jsonb, $6::jsonb, NOW())
       ON CONFLICT (user_id, entry_date)
       DO UPDATE SET
         gratitude = EXCLUDED.gratitude,
         stress_text = '',
         lesson_text = '',
         note_text = '',
         stress_entries = EXCLUDED.stress_entries,
         lesson_entries = EXCLUDED.lesson_entries,
         note_entries = EXCLUDED.note_entries,
         updated_at = NOW()
       RETURNING id, to_char(entry_date, 'YYYY-MM-DD') AS entry_date, gratitude,
                 stress_text, lesson_text, note_text,
                 stress_entries, lesson_entries, note_entries, updated_at`,
      [
        req.user.id,
        entryDate,
        JSON.stringify(gratitude),
        JSON.stringify(stressEntries),
        JSON.stringify(lessonEntries),
        JSON.stringify(noteEntries),
      ]
    );
    res.json(serializeDayJournalRow(result.rows[0]));
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Server error' });
  }
});

async function fetchDayJournalRow(pool, userId, entryDate) {
  const result = await pool.query(
    `SELECT id, to_char(entry_date, 'YYYY-MM-DD') AS entry_date, gratitude,
            stress_text, lesson_text, note_text, stress_entries, lesson_entries, note_entries, updated_at
     FROM day_journals WHERE user_id = $1 AND entry_date = $2`,
    [userId, entryDate]
  );
  return result.rows[0];
}

function loadJournalArrays(row) {
  return {
    gratitude: normalizeGratitudeStored(row?.gratitude),
    stressEntries: parseTextEntries(row?.stress_entries, row?.stress_text),
    lessonEntries: parseTextEntries(row?.lesson_entries, row?.lesson_text),
    noteEntries: parseTextEntries(row?.note_entries, row?.note_text),
  };
}

async function persistDayJournalArrays(pool, userId, entryDate, arrays) {
  const { gratitude, stressEntries, lessonEntries, noteEntries } = arrays;
  const result = await pool.query(
    `INSERT INTO day_journals (
       user_id, entry_date, gratitude, stress_text, lesson_text, note_text,
       stress_entries, lesson_entries, note_entries, updated_at
     )
     VALUES ($1, $2, $3::jsonb, '', '', '', $4::jsonb, $5::jsonb, $6::jsonb, NOW())
     ON CONFLICT (user_id, entry_date)
     DO UPDATE SET
       gratitude = EXCLUDED.gratitude,
       stress_text = '',
       lesson_text = '',
       note_text = '',
       stress_entries = EXCLUDED.stress_entries,
       lesson_entries = EXCLUDED.lesson_entries,
       note_entries = EXCLUDED.note_entries,
       updated_at = NOW()
     RETURNING id, to_char(entry_date, 'YYYY-MM-DD') AS entry_date, gratitude,
               stress_text, lesson_text, note_text,
               stress_entries, lesson_entries, note_entries, updated_at`,
    [
      userId,
      entryDate,
      JSON.stringify(gratitude),
      JSON.stringify(stressEntries),
      JSON.stringify(lessonEntries),
      JSON.stringify(noteEntries),
    ]
  );
  return serializeDayJournalRow(result.rows[0]);
}

function removeJournalItem(arrays, section, entryId) {
  if (section === 'gratitude') {
    const idx = resolveJournalEntryIndex(arrays.gratitude, entryId, 'gratitude');
    if (idx < 0) return false;
    arrays.gratitude = arrays.gratitude.filter((_, i) => i !== idx);
    return true;
  }
  const listKey =
    section === 'stress'
      ? 'stressEntries'
      : section === 'lesson'
        ? 'lessonEntries'
        : 'noteEntries';
  const idx = resolveJournalEntryIndex(arrays[listKey], entryId, 'entry');
  if (idx < 0) return false;
  arrays[listKey] = arrays[listKey].filter((_, i) => i !== idx);
  return true;
}

function setJournalEntryLiked(arrays, section, entryId, liked) {
  const flag = liked ? 1 : 0;
  if (section === 'gratitude') {
    const idx = resolveJournalEntryIndex(arrays.gratitude, entryId, 'gratitude');
    if (idx < 0) return false;
    arrays.gratitude = arrays.gratitude.map((g, i) =>
      i === idx ? { ...g, liked: flag } : g
    );
    return true;
  }
  const listKey =
    section === 'stress'
      ? 'stressEntries'
      : section === 'lesson'
        ? 'lessonEntries'
        : 'noteEntries';
  const list = arrays[listKey];
  const idx = resolveJournalEntryIndex(list, entryId, 'entry');
  if (idx < 0) return false;
  arrays[listKey] = list.map((e, i) => (i === idx ? { ...e, liked: flag } : e));
  return true;
}

function updateJournalItem(arrays, section, entryId, text) {
  if (section === 'gratitude') {
    const idx = resolveJournalEntryIndex(arrays.gratitude, entryId, 'gratitude');
    if (idx < 0) return false;
    arrays.gratitude = arrays.gratitude.map((g, i) =>
      i === idx
        ? {
            ...g,
            what: text,
            whom: '',
            id: stableJournalEntryId(g.id, i, 'gratitude'),
          }
        : g
    );
    return true;
  }
  const listKey =
    section === 'stress'
      ? 'stressEntries'
      : section === 'lesson'
        ? 'lessonEntries'
        : 'noteEntries';
  const list = arrays[listKey];
  const idx = resolveJournalEntryIndex(list, entryId, 'entry');
  if (idx < 0) return false;
  arrays[listKey] = list.map((e, i) =>
    i === idx ? { ...e, text, id: stableJournalEntryId(e.id, i, 'entry') } : e
  );
  return true;
}

app.put('/api/day-journal/entry', authenticateToken, async (req, res) => {
  try {
    const section = String(req.body.section || '');
    const entryId = String(req.body.entry_id || '');
    const text = String(req.body.text ?? '').trim();
    if (!DAY_JOURNAL_SECTIONS.has(section) || !entryId) {
      return res.status(400).json({ message: 'Invalid section or entry_id' });
    }
    if (!text) {
      return res.status(400).json({ message: 'Заполните поле перед сохранением' });
    }
    const entryDate = parseEntryDate(req.body.entry_date);
    if (!entryDate) {
      return res.status(400).json({ message: 'Invalid entry_date' });
    }

    const row = await fetchDayJournalRow(pool, req.user.id, entryDate);
    if (!row) {
      return res.status(404).json({ message: 'Day journal not found' });
    }

    const arrays = loadJournalArrays(row);
    const updated = updateJournalItem(arrays, section, entryId, text);
    if (!updated) {
      return res.status(404).json({ message: 'Запись не найдена' });
    }
    const serialized = await persistDayJournalArrays(pool, req.user.id, entryDate, arrays);
    res.json(serialized);
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Server error' });
  }
});

app.delete('/api/day-journal/entry', authenticateToken, async (req, res) => {
  try {
    const section = String(req.body.section || '');
    const entryId = String(req.body.entry_id || '');
    if (!DAY_JOURNAL_SECTIONS.has(section) || !entryId) {
      return res.status(400).json({ message: 'Invalid section or entry_id' });
    }
    const entryDate = parseEntryDate(req.body.entry_date);
    if (!entryDate) {
      return res.status(400).json({ message: 'Invalid entry_date' });
    }

    const row = await fetchDayJournalRow(pool, req.user.id, entryDate);
    if (!row) {
      return res.status(404).json({ message: 'Day journal not found' });
    }

    const arrays = loadJournalArrays(row);
    const removed = removeJournalItem(arrays, section, entryId);
    if (!removed) {
      return res.status(404).json({ message: 'Запись не найдена' });
    }

    const hasAny =
      arrays.gratitude.length > 0 ||
      arrays.stressEntries.length > 0 ||
      arrays.lessonEntries.length > 0 ||
      arrays.noteEntries.length > 0;

    if (!hasAny) {
      await pool.query('DELETE FROM day_journals WHERE user_id = $1 AND entry_date = $2', [
        req.user.id,
        entryDate,
      ]);
      return res.json({ entry_date: entryDate, deleted: true });
    }

    const serialized = await persistDayJournalArrays(pool, req.user.id, entryDate, arrays);
    res.json(serialized);
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Server error' });
  }
});

app.put('/api/day-journal', authenticateToken, async (req, res) => {
  try {
    const entryDate = parseEntryDate(req.body.entry_date);
    if (!entryDate) {
      return res.status(400).json({ message: 'Invalid entry_date' });
    }
    const existingRow = await pool.query(
      `SELECT gratitude, stress_text, lesson_text, note_text
       FROM day_journals WHERE user_id = $1 AND entry_date = $2`,
      [req.user.id, entryDate]
    );
    const prev = existingRow.rows[0];

    let gratitude = normalizeGratitude(req.body.gratitude);
    let stressText = String(req.body.stress_text ?? '').trim();
    let lessonText = String(req.body.lesson_text ?? '').trim();
    let noteText = String(req.body.note_text ?? '').trim();

    if (prev) {
      if (!gratitude.length && prev.gratitude) {
        gratitude = Array.isArray(prev.gratitude) ? prev.gratitude : [];
      }
      if (!stressText && prev.stress_text) stressText = prev.stress_text;
      if (!lessonText && prev.lesson_text) lessonText = prev.lesson_text;
      if (!noteText && prev.note_text) noteText = prev.note_text;
    }

    const hasContent =
      gratitude.length > 0 || stressText || lessonText || noteText;
    if (!hasContent) {
      return res.status(400).json({ message: 'Заполните хотя бы одно поле' });
    }

    const result = await pool.query(
      `INSERT INTO day_journals (user_id, entry_date, gratitude, stress_text, lesson_text, note_text, updated_at)
       VALUES ($1, $2, $3::jsonb, $4, $5, $6, NOW())
       ON CONFLICT (user_id, entry_date)
       DO UPDATE SET
         gratitude = EXCLUDED.gratitude,
         stress_text = EXCLUDED.stress_text,
         lesson_text = EXCLUDED.lesson_text,
         note_text = EXCLUDED.note_text,
         updated_at = NOW()
       RETURNING id, to_char(entry_date, 'YYYY-MM-DD') AS entry_date, gratitude, stress_text, lesson_text, note_text, updated_at`,
      [
        req.user.id,
        entryDate,
        JSON.stringify(gratitude),
        stressText,
        lessonText,
        noteText,
      ]
    );
    res.json(serializeDayJournalRow(result.rows[0]));
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Server error' });
  }
});

app.post('/api/diary', authenticateToken, async (req, res) => {
  try {
    const { text_reflection } = req.body;
    if (!text_reflection || !String(text_reflection).trim()) {
      return res.status(400).json({ message: 'text_reflection is required' });
    }
    const result = await pool.query(
      `INSERT INTO diary_entries (user_id, text_reflection)
       VALUES ($1, $2)
       RETURNING id, text_reflection, created_at`,
      [req.user.id, text_reflection]
    );
    res.status(201).json(result.rows[0]);
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Server error' });
  }
});

app.put('/api/diary/:id', authenticateToken, async (req, res) => {
  try {
    const entryId = Number(req.params.id);
    const { text_reflection } = req.body;
    if (!text_reflection || !String(text_reflection).trim()) {
      return res.status(400).json({ message: 'text_reflection is required' });
    }
    const result = await pool.query(
      `UPDATE diary_entries
       SET text_reflection = $1
       WHERE id = $2 AND user_id = $3
       RETURNING id, text_reflection, created_at`,
      [String(text_reflection).trim(), entryId, req.user.id]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ message: 'Diary entry not found' });
    }
    res.json(result.rows[0]);
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Server error' });
  }
});

// --- Habits business logic ---

app.put('/api/habits/:id/log', authenticateToken, async (req, res) => {
  try {
    const habitId = Number(req.params.id);
    const iso = nowIsoUtc();
    const hRes = await pool.query(
      'SELECT id, title, type, logs, thoughts_milestones, created_at FROM habits WHERE id = $1 AND user_id = $2',
      [habitId, req.user.id]
    );
    if (hRes.rows.length === 0) {
      return res.status(404).json({ message: 'Habit not found' });
    }
    const current = hRes.rows[0];
    let logs = Array.isArray(current.logs) ? [...current.logs] : [];
    if (typeof logs === 'string') {
      try { logs = JSON.parse(logs); } catch { logs = []; }
    }
    logs.push(iso);

    const result = await pool.query(
      `UPDATE habits
       SET logs = $1
       WHERE id = $2 AND user_id = $3
       RETURNING id, title, type, logs, thoughts_milestones, created_at`,
      [logs, habitId, req.user.id]
    );
    const habit = result.rows[0];
    const newAchievements = await ensureHabitMilestoneAchievements(
      pool,
      req.user.id,
      habit
    );
    res.json({ habit, newAchievements });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Server error' });
  }
});

app.put('/api/habits/:id/milestone', authenticateToken, async (req, res) => {
  try {
    const habitId = Number(req.params.id);
    const { day, text } = req.body;
    const allowedDays = ['7', '14', '21'];
    const dayKey = String(day);
    if (!allowedDays.includes(dayKey)) {
      return res.status(400).json({ message: 'day must be 7, 14, or 21' });
    }
    if (text === undefined) {
      return res.status(400).json({ message: 'text is required' });
    }

    const hRes = await pool.query(
      'SELECT id, thoughts_milestones FROM habits WHERE id = $1 AND user_id = $2',
      [habitId, req.user.id]
    );
    if (hRes.rows.length === 0) {
      return res.status(404).json({ message: 'Habit not found' });
    }
    let tm = hRes.rows[0].thoughts_milestones;
    if (!tm || typeof tm !== 'object') {
      try {
        tm = typeof tm === 'string' ? JSON.parse(tm) : {};
      } catch {
        tm = {};
      }
    }
    tm = { '7': '', '14': '', '21': '', ...tm };
    tm[dayKey] = text;

    const result = await pool.query(
      `UPDATE habits
       SET thoughts_milestones = $1
       WHERE id = $2 AND user_id = $3
       RETURNING id, title, type, logs, thoughts_milestones, created_at`,
      [tm, habitId, req.user.id]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ message: 'Habit not found' });
    }
    res.json(result.rows[0]);
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Server error' });
  }
});

app.post('/api/basics/:id/complete', authenticateToken, async (req, res) => {
  const client = await pool.connect();
  try {
    const basicId = Number(req.params.id);
    const userId = req.user.id;

    await client.query('BEGIN');

    const basicResult = await client.query(
      'SELECT id, title FROM basics WHERE id = $1 AND user_id = $2',
      [basicId, userId]
    );
    if (basicResult.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ message: 'Basic not found' });
    }

    const basic = basicResult.rows[0];
    const achievementResult = await client.query(
      `INSERT INTO achievements (user_id, title, type)
       VALUES ($1, $2, 'manual_achievement')
       RETURNING id, title, type, completed_at`,
      [userId, basic.title]
    );

    await client.query('DELETE FROM basics WHERE id = $1 AND user_id = $2', [basicId, userId]);
    await client.query('COMMIT');

    res.json({
      message: 'Basic completed',
      achievement: achievementResult.rows[0],
    });
  } catch (err) {
    await client.query('ROLLBACK');
    console.error(err);
    res.status(500).json({ message: 'Server error' });
  } finally {
    client.release();
  }
});

app.delete('/api/habits/:id/archive', authenticateToken, async (req, res) => {
  const client = await pool.connect();
  try {
    const habitId = Number(req.params.id);
    const userId = req.user.id;

    await client.query('BEGIN');

    const habitResult = await client.query(
      `SELECT id, title, type, logs, thoughts_milestones, created_at
       FROM habits WHERE id = $1 AND user_id = $2`,
      [habitId, userId]
    );
    if (habitResult.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ message: 'Habit not found' });
    }

    const habit = habitResult.rows[0];
    const habitSnapshot = {
      title: habit.title,
      type: habit.type,
      logs: habit.logs ?? [],
      thoughts_milestones: habit.thoughts_milestones ?? { 7: '', 14: '', 21: '' },
      created_at: habit.created_at,
    };
    const achievementResult = await client.query(
      `INSERT INTO achievements (user_id, title, type, habit_snapshot)
       VALUES ($1, $2, 'habit_archive', $3::jsonb)
       RETURNING id, title, type, completed_at, habit_snapshot`,
      [userId, habit.title, JSON.stringify(habitSnapshot)]
    );

    await client.query('DELETE FROM habits WHERE id = $1 AND user_id = $2', [habitId, userId]);
    await client.query('COMMIT');

    res.json({
      message: 'Habit archived',
      achievement: achievementResult.rows[0],
    });
  } catch (err) {
    await client.query('ROLLBACK');
    console.error(err);
    res.status(500).json({ message: 'Server error' });
  } finally {
    client.release();
  }
});

app.post('/api/achievements/:id/restore-habit', authenticateToken, async (req, res) => {
  const client = await pool.connect();
  try {
    const achievementId = Number(req.params.id);
    const userId = req.user.id;

    await client.query('BEGIN');

    const achievementResult = await client.query(
      `SELECT id, title, type, habit_snapshot
       FROM achievements WHERE id = $1 AND user_id = $2`,
      [achievementId, userId]
    );
    if (achievementResult.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ message: 'Achievement not found' });
    }
    const achievement = achievementResult.rows[0];
    if (achievement.type !== 'habit_archive') {
      await client.query('ROLLBACK');
      return res.status(400).json({ message: 'Эту запись нельзя восстановить как привычку' });
    }

    const snap = achievement.habit_snapshot || {};
    const title = String(snap.title || achievement.title || '').trim();
    const type = snap.type === 'wont_do' ? 'wont_do' : 'will_do';
    const logs = Array.isArray(snap.logs) ? snap.logs : [];
    const thoughtsMilestones =
      snap.thoughts_milestones && typeof snap.thoughts_milestones === 'object'
        ? snap.thoughts_milestones
        : { 7: '', 14: '', 21: '' };

    if (!title) {
      await client.query('ROLLBACK');
      return res.status(400).json({ message: 'Нет данных для восстановления привычки' });
    }

    const habitResult = await client.query(
      `INSERT INTO habits (user_id, title, type, logs, thoughts_milestones)
       VALUES ($1, $2, $3, $4::text[], $5::jsonb)
       RETURNING id, title, type, logs, thoughts_milestones, created_at`,
      [userId, title, type, logs, JSON.stringify(thoughtsMilestones)]
    );

    await client.query('DELETE FROM achievements WHERE id = $1 AND user_id = $2', [
      achievementId,
      userId,
    ]);

    await client.query('COMMIT');

    res.json({
      message: 'Habit restored',
      habit: habitResult.rows[0],
    });
  } catch (err) {
    await client.query('ROLLBACK');
    console.error(err);
    if (String(err.message || '').includes('habit_snapshot')) {
      return res.status(500).json({
        message: 'Нужна миграция БД: backend/migrate-habit-restore.sql',
      });
    }
    res.status(500).json({ message: 'Server error' });
  } finally {
    client.release();
  }
});

async function checkDatabase() {
  try {
    await pool.query('SELECT 1');
    return {
      ok: true,
      driver: pool.isTurso ? 'turso' : 'postgres',
    };
  } catch (err) {
    return { ok: false, message: err.message };
  }
}

async function healthHandler(_req, res) {
  const db = await checkDatabase();
  const body = {
    status: db.ok ? 'ok' : 'degraded',
    db,
  };
  res.status(db.ok ? 200 : 503).json(body);
}

app.get('/health', healthHandler);
app.get('/api/health', healthHandler);

app.use((err, _req, res, next) => {
  if (err?.type === 'entity.too.large') {
    return res.status(413).json({ message: 'Файл слишком большой (максимум 10 МБ)' });
  }
  next(err);
});

if (require.main === module && !process.env.VERCEL) {
  app.listen(PORT, () => {
    console.log(`Server running on port ${PORT}`);
  });
}

module.exports = app;
