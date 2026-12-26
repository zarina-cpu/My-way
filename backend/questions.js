const { toIsoUtc } = require('./datetime');
const { authenticateToken } = require('./middleware');

// Вопросы для размышления хранятся в «Мыслях и идеях» (practice_insights).
const LABEL = 'Вопрос для размышления';
const MAX_LENGTH = 4000;

function setupQuestions(app, { pool }) {
  async function insertThought(db, userId, text, liked = 0, createdAt = null) {
    const columns = 'user_id, source_type, title, body_text, section_label, liked';
    const args = [userId, LABEL, text, LABEL, liked];
    if (createdAt) args.push(createdAt);
    const result = await db.query(
      `INSERT INTO practice_insights (${columns}${createdAt ? ', created_at' : ''})
       VALUES ($1, 'question', $2, $3, $4, $5${createdAt ? ', $6' : ''})
       RETURNING id, source_type, title, body_text, section_label, liked, created_at`,
      args
    );
    return result.rows[0];
  }

  // Переносит вопросы из прежней отдельной таблицы вместе с комментариями.
  // Всё в одной транзакции: при ошибке старые записи остаются на месте.
  async function moveOldQuestions(userId) {
    const old = await pool
      .query('SELECT id FROM user_questions WHERE user_id = $1 ORDER BY id', [userId])
      .catch(() => ({ rows: [] })); // таблицы нет — переносить нечего
    if (!old.rows.length) return;

    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      for (const { id } of old.rows) {
        // Удаление первым: параллельный запрос не перенесёт тот же вопрос дважды.
        const taken = await client.query(
          `DELETE FROM user_questions WHERE id = $1 AND user_id = $2
           RETURNING body_text, liked, created_at`,
          [id, userId]
        );
        if (!taken.rows.length) continue;
        const question = taken.rows[0];
        const thought = await insertThought(
          client,
          userId,
          question.body_text,
          question.liked,
          question.created_at
        );
        await client.query(
          `INSERT INTO insight_comments (user_id, insight_id, body_text, created_at)
           SELECT user_id, $1, body_text, created_at FROM question_comments
           WHERE question_id = $2 AND user_id = $3`,
          [thought.id, id, userId]
        );
        await client.query('DELETE FROM question_comments WHERE question_id = $1 AND user_id = $2', [
          id,
          userId,
        ]);
      }
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }

  async function deleteOldQuestions(userId) {
    await pool.query('DELETE FROM question_comments WHERE user_id = $1', [userId]).catch(() => {});
    await pool.query('DELETE FROM user_questions WHERE user_id = $1', [userId]).catch(() => {});
  }

  app.post('/api/questions', authenticateToken, async (req, res) => {
    try {
      const text = String(req.body?.text ?? '').trim();
      if (!text || text.length > MAX_LENGTH) {
        return res.status(400).json({ message: text ? 'Текст слишком длинный' : 'text is required' });
      }
      const thought = await insertThought(pool, req.user.id, text);
      res.status(201).json({ ...thought, comment_count: 0, created_at: toIsoUtc(thought.created_at) });
    } catch (err) {
      console.error(err);
      res.status(500).json({ message: 'Server error' });
    }
  });

  return { moveOldQuestions, deleteOldQuestions };
}

module.exports = { setupQuestions };
