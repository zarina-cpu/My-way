import { useState } from 'react';
import axios from 'axios';

/** Окно «Вопросы для размышления»: запись сразу попадает в «Мысли и идеи». */
export default function QuestionsBlock({ onSaved, errorText, ui }) {
  const [draft, setDraft] = useState('');
  const [saving, setSaving] = useState(false);

  const save = async (e) => {
    e.preventDefault();
    const text = draft.trim();
    if (!text || saving) return;
    setSaving(true);
    try {
      const { data } = await axios.post('/api/questions', { text });
      onSaved(data);
      setDraft('');
    } catch (err) {
      alert(errorText(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className={ui.cardClass}>
      <h2 className="font-semibold mb-4">Вопросы для размышления</h2>
      <form onSubmit={save} className="space-y-3">
        <textarea
          className={`${ui.inputClass} min-h-[120px]`}
          placeholder="Вопрос…"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          required
        />
        <button type="submit" className={ui.btnPrimary} disabled={saving || !draft.trim()}>
          {saving ? 'Сохранение…' : 'Сохранить'}
        </button>
      </form>
    </section>
  );
}
