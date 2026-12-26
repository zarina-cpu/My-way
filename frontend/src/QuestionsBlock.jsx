import React, { useState } from 'react';
import axios from 'axios';
import { formatLocalDate, formatLocalTime as formatTime } from './datetime.js';

const sameId = (a, b) => String(a) === String(b);

/** «Вопросы» в разделе «Мысли и идеи»: запись, сохранение, комментарии. */
export default function QuestionsBlock({
  questions,
  setQuestions,
  comments,
  setComments,
  openId,
  setOpenId,
  errorText,
  ui,
}) {
  const [draft, setDraft] = useState('');
  const [commentDraft, setCommentDraft] = useState('');
  const [edit, setEdit] = useState(null); // { kind: 'question' | 'comment', id, text }
  const [removal, setRemoval] = useState(null); // { kind, id }
  const [busy, setBusy] = useState(false);

  const { HeartIcon, PencilIcon, TrashIcon, CommentIcon, DeleteConfirm } = ui;

  const run = async (action) => {
    if (busy) return;
    setBusy(true);
    try {
      await action();
    } catch (err) {
      alert(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  const replace = (setList, row) =>
    setList((prev) => prev.map((item) => (sameId(item.id, row.id) ? row : item)));

  const open = (id) => {
    setOpenId(id);
    setCommentDraft('');
    setEdit(null);
    setRemoval(null);
  };

  const addQuestion = (e) => {
    e.preventDefault();
    const text = draft.trim();
    if (!text) return;
    run(async () => {
      const { data } = await axios.post('/api/questions', { text });
      setQuestions((prev) => [data, ...prev]);
      setDraft('');
    });
  };

  const addComment = (e) => {
    e.preventDefault();
    const text = commentDraft.trim();
    if (!text) return;
    run(async () => {
      const { data } = await axios.post(`/api/questions/${openId}/comments`, { text });
      setComments((prev) => [...prev, data]);
      setCommentDraft('');
    });
  };

  const saveEdit = (e) => {
    e.preventDefault();
    const text = edit.text.trim();
    if (!text) return;
    run(async () => {
      const isComment = edit.kind === 'comment';
      const base = isComment ? '/api/questions/comments' : '/api/questions';
      const { data } = await axios.put(`${base}/${edit.id}`, { text });
      replace(isComment ? setComments : setQuestions, data);
      setEdit(null);
    });
  };

  const confirmRemoval = () =>
    run(async () => {
      const { kind, id } = removal;
      if (kind === 'comment') {
        await axios.post(`/api/questions/comments/${id}/delete`);
        setComments((prev) => prev.filter((c) => !sameId(c.id, id)));
      } else {
        await axios.post(`/api/questions/${id}/delete`);
        setQuestions((prev) => prev.filter((q) => !sameId(q.id, id)));
        setComments((prev) => prev.filter((c) => !sameId(c.question_id, id)));
        if (sameId(openId, id)) setOpenId(null);
      }
      setRemoval(null);
    });

  const toggleLike = (item) =>
    run(async () => {
      const { data } = await axios.post(`/api/questions/${item.id}/like`, {
        liked: !Number(item.liked),
      });
      replace(setQuestions, data);
    });

  const commentsFor = (id) => comments.filter((c) => sameId(c.question_id, id));
  const cardItem = `w-full text-sm rounded-xl border ${ui.borderFrame} bg-warm-50/80 dark:bg-cocoa-800/40 p-3`;

  const editForm = () => (
    <form onSubmit={saveEdit} className="space-y-2">
      <textarea
        className={`${ui.inputClass} min-h-[80px] text-sm`}
        aria-label="Текст"
        value={edit.text}
        onChange={(e) => setEdit({ ...edit, text: e.target.value })}
        required
      />
      <div className="flex gap-2 flex-wrap">
        <button type="submit" className={ui.btnPrimary} disabled={busy || !edit.text.trim()}>
          Сохранить
        </button>
        <button type="button" className={ui.actionBtn} onClick={() => setEdit(null)}>
          Отмена
        </button>
      </div>
    </form>
  );

  // Карточка вопроса или комментария: текст, удаление и правка на месте.
  const entry = (kind, item, { onOpen, clamp } = {}) => {
    if (removal?.kind === kind && sameId(removal.id, item.id)) {
      return (
        <div className="space-y-2">
          <p className="whitespace-pre-wrap leading-relaxed line-clamp-3">{item.body_text}</p>
          <DeleteConfirm
            text={kind === 'comment' ? 'Удалить этот комментарий?' : 'Удалить этот вопрос безвозвратно?'}
            saving={busy}
            onYes={confirmRemoval}
            onNo={() => setRemoval(null)}
          />
        </div>
      );
    }
    if (edit?.kind === kind && sameId(edit.id, item.id)) return editForm();

    const liked = Boolean(Number(item.liked));
    const count = kind === 'question' ? commentsFor(item.id).length : 0;
    const time = kind === 'comment' ? formatTime(item.created_at) : '';
    const body = (
      <>
        <p className={`whitespace-pre-wrap leading-relaxed ${clamp ? 'line-clamp-3' : ''}`}>
          {item.body_text}
        </p>
        <span className={`text-xs ${ui.subtleText} mt-2 flex items-center gap-3`}>
          <time>
            {formatLocalDate(item.created_at)}
            {time ? ` · ${time}` : ''}
          </time>
          {onOpen ? (
            <span className="inline-flex items-center gap-1">
              <CommentIcon className="w-3.5 h-3.5" />
              {count > 0 ? count : null}
            </span>
          ) : null}
        </span>
      </>
    );

    return (
      <div className="flex items-start gap-2">
        {onOpen ? (
          <button type="button" className="flex-1 min-w-0 text-left touch-manipulation" onClick={onOpen}>
            {body}
          </button>
        ) : (
          <div className="flex-1 min-w-0">{body}</div>
        )}
        <div className="flex flex-col gap-0.5 shrink-0">
          {kind === 'question' ? (
            <button
              type="button"
              className={`${ui.iconBtn} ${liked ? 'text-rose-500 dark:text-rose-300' : ''}`}
              title={liked ? 'Убрать отметку' : 'Нравится'}
              aria-label="Нравится"
              aria-pressed={liked}
              onClick={() => toggleLike(item)}
            >
              <HeartIcon className="w-3.5 h-3.5" filled={liked} />
            </button>
          ) : null}
          <button
            type="button"
            className={ui.iconBtn}
            title="Изменить"
            aria-label="Изменить"
            onClick={() => {
              setRemoval(null);
              setEdit({ kind, id: item.id, text: item.body_text });
            }}
          >
            <PencilIcon className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            className={`${ui.iconBtn} text-accent-700 dark:text-accent-400`}
            title="Удалить"
            aria-label="Удалить"
            onClick={() => {
              setEdit(null);
              setRemoval({ kind, id: item.id });
            }}
          >
            <TrashIcon className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>
    );
  };

  const opened = questions.find((q) => sameId(q.id, openId));

  if (opened) {
    const openedComments = commentsFor(opened.id);
    return (
      <section className={ui.cardClass}>
        <button type="button" className={`${ui.actionBtn} mb-4`} onClick={() => open(null)}>
          ← К мыслям
        </button>
        {entry('question', opened)}
        <div className={`mt-6 border-t ${ui.borderDivider} pt-4`}>
          <h3 className="font-semibold mb-3 flex items-center gap-2 text-sm">
            <CommentIcon className="w-4 h-4" />
            Комментарии
            {openedComments.length > 0 ? (
              <span className={ui.subtleText}>{openedComments.length}</span>
            ) : null}
          </h3>
          {openedComments.length === 0 ? (
            <p className={`text-sm mb-3 ${ui.mutedText}`}>Пока нет комментариев</p>
          ) : (
            <ul className="space-y-2 mb-4">
              {openedComments.map((comment) => (
                <li key={comment.id} className={cardItem}>
                  {entry('comment', comment)}
                </li>
              ))}
            </ul>
          )}
          <form onSubmit={addComment} className="space-y-2">
            <textarea
              className={`${ui.inputClass} min-h-[80px]`}
              placeholder="Написать комментарий…"
              value={commentDraft}
              onChange={(e) => setCommentDraft(e.target.value)}
              required
            />
            <button type="submit" className={ui.btnPrimary} disabled={busy || !commentDraft.trim()}>
              Добавить комментарий
            </button>
          </form>
        </div>
      </section>
    );
  }

  return (
    <section className={ui.cardClass}>
      <h2 className="font-semibold mb-4">Вопросы для размышления</h2>
      <form onSubmit={addQuestion} className="space-y-3">
        <textarea
          className={`${ui.inputClass} min-h-[120px]`}
          placeholder="Вопрос…"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          required
        />
        <button type="submit" className={ui.btnPrimary} disabled={busy || !draft.trim()}>
          Сохранить
        </button>
      </form>
      {questions.length > 0 ? (
        <ul className={`mt-6 space-y-3 border-t ${ui.borderDivider} pt-4`}>
          {questions.map((item) => (
            <li key={item.id} className={cardItem}>
              {entry('question', item, { onOpen: () => open(item.id), clamp: true })}
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}
