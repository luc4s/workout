import { useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { Link, useNavigate } from 'react-router-dom';
import { Chips, Note, ToggleRow } from '../../components/controls';
import { IconCheck } from '../../components/icons';
import { FORCE_FORMATS, FORCE_SUMMARY, MOVEMENT_NAMES, movementOf, type ForceFormat, type ForceTemplate } from '../../data/force';
import { getTemplate, getVariant, sessionName } from '../../data/program';
import { db, DEFAULT_SETTINGS, saveSettings, type Settings } from '../../db/db';
import { addDays, DAY_NAMES, DAY_SHORT, dayConflicts, patchWeek, planWeek, resolveWeek, weekView } from '../../logic/forceWeek';
import { weekStart } from '../../logic/schedule';

export function dateText(ts: number): string {
  return new Date(ts).toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' });
}

/** "Pull-ups 3 · Dips 2 · …" of a written session. */
function preview(t: ForceTemplate, format: ForceFormat): string {
  const v = getVariant(getTemplate(t), `force${FORCE_FORMATS[format].length}-balanced`);
  return v.blocks
    .flatMap((b) => (b.kind === 'pair' ? b.exercises : []))
    .map((p) => `${MOVEMENT_NAMES[movementOf(p.key)!]} ${p.sets.max}`)
    .join(' · ');
}

/** Choose 3 × 30 or 2 × 45, the days, and what to skip, for this week or a later one. */
export default function WeekPlanner() {
  const navigate = useNavigate();
  const sessions = useLiveQuery(() => db.sessions.toArray(), []);
  const sets = useLiveQuery(() => db.sets.toArray(), []);
  const row = useLiveQuery(async () => ({ s: (await db.kv.get('settings'))?.value as Partial<Settings> | undefined }), []);
  const [offset, setOffset] = useState(0);
  const [draft, setDraft] = useState<{ format: ForceFormat; days: number[] }>();
  const [saved, setSaved] = useState<string>();

  if (!sessions || !sets || !row) return null;
  const settings: Settings = { ...DEFAULT_SETTINGS, ...(row.s ?? {}) };
  const now = Date.now();
  const at = offset === 0 ? now : addDays(weekStart(now), 7 * offset);
  const current = resolveWeek(settings, at);
  const plan = draft ?? { format: current.format, days: current.days };
  const change = planWeek(settings, sessions, at, plan);
  const draftSettings = { ...settings, forceWeeks: change.forceWeeks };
  // The week the draft lands in: this one, or the next when strength has already started.
  const shownAt = change.deferred ? change.effective : at;
  const view = weekView(draftSettings, sessions, sets, shownAt);
  const conflicts = dayConflicts(draftSettings, sessions, shownAt, now);
  const active = settings.program === 'force';
  const dirty = !active || !!draft;

  const setDays = (i: number, day: number) => {
    setSaved(undefined);
    setDraft({ format: plan.format, days: plan.days.map((d, j) => (j === i ? day : d)) });
  };
  const patch = async (p: Parameters<typeof patchWeek>[2]) => {
    await saveSettings({ forceWeeks: patchWeek(settings, at, p) });
  };

  return (
    <div className="page">
      <div className="page-head">
        <div className="stack tight">
          <Link to="/" className="faint" style={{ textDecoration: 'none' }}>
            ‹ Today
          </Link>
          <h1>Force week</h1>
          <div className="muted">{FORCE_SUMMARY}</div>
        </div>
      </div>

      <Chips
        options={[0, 1, 2].map((o) => {
          const d = addDays(weekStart(now), 7 * o);
          return { id: String(o), label: o === 0 ? 'This week' : o === 1 ? 'Next week' : `Week of ${new Date(d).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}` };
        })}
        value={String(offset)}
        onChange={(v) => {
          setOffset(Number(v));
          setDraft(undefined);
          setSaved(undefined);
        }}
      />

      <div className="grid grid-2">
        {Object.values(FORCE_FORMATS).map((f) => (
          <button
            key={f.id}
            type="button"
            className={`card card-link stack tight format-card${f.id === plan.format ? ' on' : ''}`}
            aria-pressed={f.id === plan.format}
            onClick={() => {
              setSaved(undefined);
              setDraft(f.id === current.format ? undefined : { format: f.id, days: [...f.days] });
            }}
          >
            <div className="row between">
              <h2>{f.name}</h2>
              {f.id === plan.format && (
                <span className="badge good">
                  <IconCheck width={14} height={14} /> Selected
                </span>
              )}
            </div>
            <div className="muted">{f.sessions.length * f.length} min in total, 28 working sets</div>
            {f.sessions.map((t) => (
              <div key={t} style={{ fontSize: 14 }}>
                <b>{sessionName(t, `force${f.length}-balanced`)}</b>
                <div className="faint">{preview(t, f.id)}</div>
              </div>
            ))}
          </button>
        ))}
      </div>

      {change.deferred && (
        <Note kind="info">
          This week&apos;s strength has started, so it stays as it is. {FORCE_FORMATS[plan.format].name} starts on <b>{dateText(change.effective)}</b>. To change only the next session, pick 30 or 45 min on Today: it adapts to what you have done.
        </Note>
      )}

      <div className="card stack">
        <div className="section-title">Days, week of {new Date(view.start).toLocaleDateString(undefined, { day: 'numeric', month: 'long' })}</div>
        <div className="list">
          {view.entries.map((e) => {
            const conflict = conflicts.find((c) => c.index === e.index);
            return (
              <div key={e.index} className="stack tight">
                <div className="row between wrap">
                  <b>{sessionName(e.template, `force${e.length}-balanced`)}</b>
                  {e.status === 'done' ? (
                    <span className="badge good">
                      <IconCheck width={14} height={14} /> Done {DAY_NAMES[(new Date(e.session!.startedAt).getDay() + 6) % 7]}
                    </span>
                  ) : (
                    !dirty && (
                      <button
                        type="button"
                        className="btn small ghost"
                        onClick={() => patch({ skipped: e.status === 'skipped' ? (current.skipped ?? []).filter((i) => i !== e.index) : [...(current.skipped ?? []), e.index] })}
                      >
                        {e.status === 'skipped' ? 'Put it back' : 'Skip this one'}
                      </button>
                    )
                  )}
                </div>
                {e.status === 'planned' && <Chips options={DAY_SHORT.map((d, i) => ({ id: String(i), label: d }))} value={String(e.day)} onChange={(v) => setDays(e.index, Number(v))} />}
                {e.status === 'skipped' && <div className="faint">Skipped. Its sets are not carried over.</div>}
                {conflict && (
                  <Note kind="warn">
                    {conflict.message}{' '}
                    {conflict.suggestDay !== undefined ? (
                      <button type="button" className="btn small" onClick={() => setDays(e.index, conflict.suggestDay!)}>
                        Move to {DAY_NAMES[conflict.suggestDay]}
                      </button>
                    ) : (
                      'No other day fits this week: consider skipping one.'
                    )}
                  </Note>
                )}
              </div>
            );
          })}
        </div>
        {!dirty && (
          <ToggleRow title="Reduced week" description="One set per movement at 3–4 RIR, when several movements drop and you feel run down." checked={!!current.reduced} onChange={(v) => patch({ reduced: v || undefined })} />
        )}
        {saved && <Note kind="good">{saved}</Note>}
        {dirty && (
          <button
            type="button"
            className="btn primary huge block"
            onClick={async () => {
              await saveSettings({ program: 'force', forceWeeks: change.forceWeeks });
              setDraft(undefined);
              if (!active) navigate('/');
              else setSaved(`Saved: ${FORCE_FORMATS[plan.format].name} from ${dateText(change.effective)}.`);
            }}
          >
            {active ? 'Save this plan' : 'Follow the Force plan'}
          </button>
        )}
      </div>

      <div className="faint">Rowing stays separate. Your original program and all your logs are kept: switch back any time in Settings.</div>
    </div>
  );
}
