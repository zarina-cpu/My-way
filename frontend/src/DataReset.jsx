import { useEffect, useState } from 'react';
import axios from 'axios';
import { formatLocalDate, formatLocalTime } from './datetime.js';

const CONFIRM_WORD = 'УДАЛИТЬ';

/** «Стереть все данные» с подтверждением словом и восстановлением из копии. */
export default function DataReset({ onChanged, errorText, ui }) {
  const [asking, setAsking] = useState(false);
  const [word, setWord] = useState('');
  const [backups, setBackups] = useState([]);
  const [deleteId, setDeleteId] = useState(null);
  const [busy, setBusy] = useState(false);

  const { DeleteConfirm } = ui;

  const loadBackups = async () => {
    const { data } = await axios.get('/api/user/backups');
    setBackups(data.backups || []);
  };

  useEffect(() => {
    loadBackups().catch(() => {});
  }, []);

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

  const close = () => {
    setAsking(false);
    setWord('');
  };

  const confirmed = word.trim().toUpperCase() === CONFIRM_WORD;

  const reset = (e) => {
    e.preventDefault();
    if (!confirmed) return;
    run(async () => {
      await axios.delete('/api/user/reset');
      close();
      await loadBackups();
      await onChanged();
    });
  };

  const restore = (id) =>
    run(async () => {
      await axios.post(`/api/user/backups/${id}/restore`);
      await loadBackups();
      await onChanged();
      alert('Данные восстановлены');
    });

  const deleteForever = () =>
    run(async () => {
      await axios.post(`/api/user/backups/${deleteId}/delete`);
      setDeleteId(null);
      await loadBackups();
    });

  return (
    <>
      {asking ? (
        <form onSubmit={reset} className={`mb-3 space-y-3 rounded-xl border ${ui.borderFrame} p-3`}>
          <p className="text-sm">
            Все записи будут удалены. Восстановить их можно в течение 30 дней. Чтобы подтвердить,
            напишите слово <b>{CONFIRM_WORD}</b>.
          </p>
          <input
            className={ui.inputClass}
            aria-label="Слово для подтверждения"
            placeholder={CONFIRM_WORD}
            value={word}
            onChange={(e) => setWord(e.target.value)}
            autoComplete="off"
            autoFocus
          />
          <div className="flex gap-2 flex-wrap">
            <button
              type="submit"
              className={`${ui.btnPrimary} disabled:opacity-50`}
              disabled={busy || !confirmed}
            >
              Стереть
            </button>
            <button type="button" className={ui.actionBtn} onClick={close}>
              Отмена
            </button>
          </div>
        </form>
      ) : (
        <button type="button" onClick={() => setAsking(true)} className={`w-full mb-3 ${ui.btnPrimary}`}>
          Стереть все данные
        </button>
      )}

      {backups.length > 0 ? (
        <div className={`mb-3 rounded-xl border ${ui.borderFrame} p-3 text-sm`}>
          <h3 className="font-semibold mb-2">Удалённые данные</h3>
          <ul className="space-y-3">
            {backups.map((backup) => (
              <li key={backup.id} className="space-y-2">
                <p>
                  Стёрты {formatLocalDate(backup.created_at)} в {formatLocalTime(backup.created_at)}.
                  Можно вернуть до {formatLocalDate(backup.expires_at)}.
                </p>
                {deleteId === backup.id ? (
                  <DeleteConfirm
                    text="Удалить копию навсегда? Вернуть эти записи будет нельзя."
                    saving={busy}
                    onYes={deleteForever}
                    onNo={() => setDeleteId(null)}
                  />
                ) : (
                  <div className="flex gap-2 flex-wrap">
                    <button
                      type="button"
                      className={ui.btnPrimary}
                      disabled={busy}
                      onClick={() => restore(backup.id)}
                    >
                      Восстановить
                    </button>
                    <button type="button" className={ui.actionBtn} onClick={() => setDeleteId(backup.id)}>
                      Удалить навсегда
                    </button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </>
  );
}
