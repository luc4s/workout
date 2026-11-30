import { useState } from 'react';
import { getSettings, saveSettings, type CoachNote } from '../../db/db';
import { relativeDay } from '../../logic/schedule';

const MAX_CHARS = 400;

/**
 * Free-text notes for the coach ("sick most of last week"). Saved with the settings (so they are in
 * backups); Claude gets them in every call, the rule layer never reads them. Adding or deleting one
 * makes the Today brief ask Claude again (see CoachCard).
 */
export function CoachNotes(props: { notes?: CoachNote[]; hasKey: boolean; briefOn: boolean; asking: boolean }) {
  const { hasKey, briefOn, asking } = props;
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

  const hint = !hasKey
    ? 'Saved with your data. Only Claude reads notes (add an API key in Settings → Coach); the rule-based coach ignores them.'
    : !briefOn
      ? 'Claude reads them in rest notes, reviews and the analysis (the daily brief is off in Settings).'
      : asking
        ? 'Asking the coach…'
        : 'Claude reads them in every brief, rest note, review and analysis. Delete a note once it no longer applies.';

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
          {hasKey && briefOn ? 'Save and ask the coach' : 'Save note'}
        </button>
        <span className="coach-src">{hint}</span>
      </div>
    </div>
  );
}
