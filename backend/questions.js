const { toIsoUtc } = require('./datetime');
const { authenticateToken } = require('./middleware');

const COLUMNS = 'id, body_text, liked, created_at';
const COMMENT_COLUMNS = 'id, question_id, body_text, created_at';
const MAX_LENGTH = 4000;

function serialize(row) {
  return { ...row, created_at: toIsoUtc(row.created_at) };
}

function setupQuestions(app, { pool }) {
  let ensured = false;

  async function ensureTables() {
    if (ensured) return;
    const id = pool.isTurso ? 'INTEGER PRIMARY KEY AUTOINCREMENT' : 'SERIAL PRIMARY KEY';
    const createdAt = pool.isTurso
      ? 'DATETIME DEFAULT CURRENT_TIMESTAMP'
      : 'TIMESTAMP WITH TIME ZONE DEFAULT NOW()';
    await pool.query(
      `CREATE TABLE IF NOT EXISTS user_questions (
         id ${id},
         user_id INTEGER NOT NULL,
         body_text TEXT NOT NULL,
         liked INTEGER NOT NULL DEFAULT 0,
         created_at ${createdAt}
       )`
    );
    await pool.query(
      `CREATE TABLE IF NOT EXISTS question_comments (
         id ${id},
         user_id INTEGER NOT NULL,
         question_id INTEGER NOT NULL,
         body_text TEXT NOT NULL,
         created_at ${createdAt}
       )`
    );
    ensured = true;
  }

  async function fetchQuestions(userId) {
    await ensureTables();
    const [questions, comments] = await Promise.all([
      pool.query(
        `SELECT ${COLUMNS} FROM user_questions WHERE user_id = $1 ORDER BY created_at DESC, id DESC`,
        [userId]
      ),
      pool.query(
        `SELECT ${COMMENT_COLUMNS} FROM question_comments WHERE user_id = $1 ORDER BY created_at ASC, id ASC`,
        [userId]
      ),
    ]);
    return {
      user_questions: questions.rows.map(serialize),
      question_comments: comments.rows.map(serialize),
    };
  }

  async function deleteAllQuestions(userId) {
    await ensureTables();
    await pool.query('DELETE FROM question_comments WHERE user_id = $1', [userId]);
    await pool.query('DELETE FROM user_questions WHERE user_id = $1', [userId]);
  }

  // Общая обёртка: авторизация, создание таблиц, проверка текста и ошибки.
  function route(method, path, handler, { needsText = false } = {}) {
    app[method](path, authenticateToken, async (req, res) => {
      try {
        const text = String(req.body?.text ?? '').trim();
        if (needsText && (!text || text.length > MAX_LENGTH)) {
          return res.status(400).json({
            message: text ? 'Текст слишком длинный' : 'text is required',
          });
        }
        await ensureTables();
        await handler(req, res, { userId: req.user.id, id: Number(req.params.id), text });
      } catch (err) {
        console.error(err);
        res.status(500).json({ message: 'Server error' });
      }
    });
  }

  const notFound = (res) => res.status(404).json({ message: 'Not found' });
  const sendRow = (res, result, status = 200) =>
    result.rows.length ? res.status(status).json(serialize(result.rows[0])) : notFound(res);

  route(
    'post',
    '/api/questions',
    async (_req, res, { userId, text }) => {
      const result = await pool.query(
        `INSERT INTO user_questions (user_id, body_text) VALUES ($1, $2) RETURNING ${COLUMNS}`,
        [userId, text]
      );
      sendRow(res, result, 201);
    },
    { needsText: true }
  );

  route(
    'put',
    '/api/questions/:id',
    async (_req, res, { userId, id, text }) => {
      const result = await pool.query(
        `UPDATE user_questions SET body_text = $1 WHERE id = $2 AND user_id = $3 RETURNING ${COLUMNS}`,
        [text, id, userId]
      );
      sendRow(res, result);
    },
    { needsText: true }
  );

  route('post', '/api/questions/:id/like', async (req, res, { userId, id }) => {
    const result = await pool.query(
      `UPDATE user_questions SET liked = $1 WHERE id = $2 AND user_id = $3 RETURNING ${COLUMNS}`,
      [req.body?.liked ? 1 : 0, id, userId]
    );
    sendRow(res, result);
  });

  route('post', '/api/questions/:id/delete', async (_req, res, { userId, id }) => {
    const result = await pool.query(
      'DELETE FROM user_questions WHERE id = $1 AND user_id = $2 RETURNING id',
      [id, userId]
    );
    if (!result.rows.length) return notFound(res);
    await pool.query('DELETE FROM question_comments WHERE question_id = $1 AND user_id = $2', [
      id,
      userId,
    ]);
    res.json({ deleted: true, id });
  });

  route(
    'post',
    '/api/questions/:id/comments',
    async (_req, res, { userId, id, text }) => {
      const found = await pool.query(
        'SELECT id FROM user_questions WHERE id = $1 AND user_id = $2',
        [id, userId]
      );
      if (!found.rows.length) return notFound(res);
      const result = await pool.query(
        `INSERT INTO question_comments (user_id, question_id, body_text)
         VALUES ($1, $2, $3) RETURNING ${COMMENT_COLUMNS}`,
        [userId, id, text]
      );
      sendRow(res, result, 201);
    },
    { needsText: true }
  );

  route(
    'put',
    '/api/questions/comments/:id',
    async (_req, res, { userId, id, text }) => {
      const result = await pool.query(
        `UPDATE question_comments SET body_text = $1 WHERE id = $2 AND user_id = $3
         RETURNING ${COMMENT_COLUMNS}`,
        [text, id, userId]
      );
      sendRow(res, result);
    },
    { needsText: true }
  );

  route('post', '/api/questions/comments/:id/delete', async (_req, res, { userId, id }) => {
    const result = await pool.query(
      'DELETE FROM question_comments WHERE id = $1 AND user_id = $2 RETURNING id',
      [id, userId]
    );
    if (!result.rows.length) return notFound(res);
    res.json({ deleted: true, id });
  });

  return { fetchQuestions, deleteAllQuestions };
}

module.exports = { setupQuestions };
