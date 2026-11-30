import { useState } from 'react';
import { getSettings, saveSettings, type CoachNote } from '../../db/db';
import { relativeDay } from '../../logic/schedule';

const MAX_CHARS = 400;

/**
 * Free-text notes for the coach ("sick most of last week"). Saved with the settings (so they are in
 * backups); Claude gets them in every call, the rule layer never reads them. Saving a note never
 * calls Claude by itself: the coach is only asked with the "Ask the coach" button (see CoachCard).
 */
export function CoachNotes(props: { notes?: CoachNote[]; hasKey: boolean }) {
  const { hasKey } = props;
  const notes = [...(props.notes ?? [])].sort((a, b) => b.at - a.at);
  const [text, setText] = useState('');
  const [saving, setSaving] = useState(false);
  const now = Date.now();

  const add = async () => {
    const t = text.trim();
    if (!t || saving) return;
    setSaving(true);
    try {
      const cur = (await getSettings()).coachNotes ?? [];
      await saveSettings({ coachNotes: [...cur, { at: Date.now(), text: t.slice(0, MAX_CHARS) }] });
      setText('');
    } finally {
      setSaving(false);
    }
  };

  const remove = async (at: number) => {
    const cur = (await getSettings()).coachNotes ?? [];
    await saveSettings({ coachNotes: cur.filter((n) => n.at !== at) });
  };

  const hint = hasKey
    ? 'Claude reads them whenever it is asked (brief, rest notes, review, analysis). Delete a note once it no longer applies.'
    : 'Saved with your data. Only Claude reads notes (add an API key in Settings → Coach); the rule-based coach ignores them.';

  return (
    <div className="coach-notes stack tight">
      <div className="section-title">Notes for the coach</div>
      {notes.length > 0 && (
        <div className="list">
          {notes.map((n) => (
            <div key={n.at} className="row" style={{ gap: 10, alignItems: 'flex-start' }}>
              <span className="faint num" style={{ fontSize: 13, minWidth: 74, paddingTop: 2 }}>
                {relativeDay(n.at, now)}
              </span>
              <span style={{ flex: 1, fontSize: 15, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{n.text}</span>
              <button type="button" className="btn small ghost" onClick={() => remove(n.at)} aria-label={`Delete the note "${n.text.slice(0, 40)}"`}>
                ✕
              </button>
            </div>
          ))}
        </div>
      )}
      <textarea
        className="input"
        rows={2}
        maxLength={MAX_CHARS}
        value={text}
        onChange={(e) => setText(e.target.value)}
        placeholder="e.g. Sick most of last week, still a bit tired."
      />
      <div className="row wrap" style={{ gap: 10, alignItems: 'center' }}>
        <button type="button" className="btn small primary" onClick={add} disabled={!text.trim() || saving}>
          Save note
        </button>
        <span className="coach-src">{hint}</span>
      </div>
    </div>
  );
}
