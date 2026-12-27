import { Link } from 'react-router-dom';
import { IconCheck } from '../../components/icons';
import { FORCE_FORMATS, MOVEMENT_NAMES, MOVEMENTS, WEEKLY_SETS } from '../../data/force';
import { sessionName } from '../../data/program';
import type { SessionRecord, SetRecord, Settings } from '../../db/db';
import { addDays, DAY_SHORT, dayConflicts, daysBetween, weekView } from '../../logic/forceWeek';
import { sessionLabel, sessionsInWeek } from '../../logic/schedule';

/** "This week" on Today for the Force plan: days, sets done out of 28, and what is left per movement. */
export function ForceWeekCard({ sessions, sets, settings }: { sessions: SessionRecord[]; sets: SetRecord[]; settings: Settings }) {
  const now = Date.now();
  const view = weekView(settings, sessions, sets, now);
  const conflicts = dayConflicts(settings, sessions, now, now);
  const logged = sessionsInWeek(sessions, view.start);
  const today = daysBetween(view.start, now);
  return (
    <div className="card stack">
      <div className="row between wrap">
        <div className="section-title">
          This week · {FORCE_FORMATS[view.week.format].name}
          {view.week.reduced ? ' · reduced' : ''}
        </div>
        <Link to="/week" className="btn small">
          Plan the week
        </Link>
      </div>
      <div className="stack tight">
        <div className="row between">
          <span className="muted">Working sets</span>
          <b className="num">
            {view.doneSets} / {view.budget}
          </b>
        </div>
        <div className="set-meter" role="img" aria-label={`${view.doneSets} of ${view.budget} sets done`}>
          <span style={{ width: `${(view.doneSets / view.budget) * 100}%` }} />
        </div>
        {view.doneSets > 0 && view.leftSets > 0 && (
          <div className="faint" style={{ fontSize: 14 }}>
            Left: {MOVEMENTS.filter((m) => view.remaining[m] > 0).map((m) => `${MOVEMENT_NAMES[m]} ${view.remaining[m]}/${WEEKLY_SETS[m]}`).join(' · ')}
          </div>
        )}
      </div>
      <div className="stack tight">
        {DAY_SHORT.map((label, i) => {
          const day = addDays(view.start, i);
          const done = logged.filter((s) => daysBetween(day, s.startedAt) === 0);
          const planned = view.entries.filter((e) => e.day === i && e.status !== 'done');
          return (
            <div key={label} className="row" style={{ padding: '6px 12px', borderRadius: 12, background: i === today ? 'var(--accent-soft)' : undefined, fontWeight: i === today ? 700 : 500 }}>
              <span style={{ width: 44 }}>{label}</span>
              <span className={done.length || planned.length ? '' : 'faint'} style={{ flex: 1 }}>
                {[...done.map((s) => sessionLabel(s)), ...planned.map((e) => `${sessionName(e.template, `force${e.length}-balanced`)}${e.status === 'skipped' ? ' (skipped)' : ''}`)].join(' · ') || 'Free'}
              </span>
              {done.length > 0 && (
                <span className="badge good">
                  <IconCheck width={14} height={14} /> Done
                </span>
              )}
            </div>
          );
        })}
      </div>
      {conflicts.map((c) => (
        <div key={c.index} className="note warn" style={{ display: 'block' }}>
          {c.message}
        </div>
      ))}
      <div className="faint" style={{ fontSize: 14 }}>
        The count restarts on Monday. Nothing is carried over.
      </div>
    </div>
  );
}
