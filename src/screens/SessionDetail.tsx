import { useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { isForceVariant } from '../data/force';
import { prescriptionFor, sessionName } from '../data/program';
import { SessionEcgCard } from './hr/Ecg';
import { db, deleteSession, getSettings, saveSettings, type SetRecord } from '../db/db';
import { Sheet, Stepper, VariationSelect } from '../components/controls';
import { formatClock } from '../hooks/useNow';
import { variationOf } from '../logic/progression';
import { groupSlots } from './Summary';
import { RowerCard } from './rower/RowerCard';
import { RowGameCard } from './rower/RowGameCard';

export default function SessionDetail() {
  const id = Number(useParams().id);
  const navigate = useNavigate();
  const session = useLiveQuery(() => db.sessions.get(id), [id]);
  const sets = useLiveQuery(() => db.sets.where('sessionId').equals(id).toArray(), [id]);
  const [editing, setEditing] = useState<SetRecord>();

  if (session === undefined || !sets) return null;
  if (!session) return <div className="page empty">Session not found.</div>;

  return (
    <div className="page">
      <div className="page-head">
        <div className="stack tight">
          <Link to="/history" className="faint" style={{ textDecoration: 'none' }}>
            ‹ History
          </Link>
          <h1>{sessionName(session.templateId, session.variantId)}</h1>
          <div className="muted">
            {new Date(session.startedAt).toLocaleString(undefined, { weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' })} ·{' '}
            {formatClock(((session.endedAt ?? session.startedAt) - session.startedAt) / 1000)}
          </div>
        </div>
        <button
          className="btn danger"
          onClick={async () => {
            if (confirm('Delete this session and all its sets?')) {
              await deleteSession(id);
              navigate('/history');
            }
          }}
        >
          Delete session
        </button>
      </div>

      <RowGameCard session={session} />
      <RowerCard session={session} />
      {session.rowing && !session.rower?.summary && (
        <div className="card">
          {session.rowing.distanceM ?? '—'} m · split {session.rowing.avgSplit ?? '—'}
        </div>
      )}
      {session.notes && <div className="card muted">{session.notes}</div>}

      {sets.length > 0 && (
        <div className="card scroll-x">
          <table className="data">
            <thead>
              <tr>
                <th>Exercise</th>
                <th>Set</th>
                <th>Reps</th>
                <th>Load</th>
                <th>RIR</th>
                <th>Time</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {groupSlots(sets).flatMap(([slot, list]) =>
                list.map((s, i) => (
                  <tr key={s.id}>
                    <td>
                      {i === 0 && (
                        <>
                          <div style={{ fontWeight: 650 }}>{prescriptionFor(slot, session.variantId)?.name ?? slot}</div>
                          <div className="faint" style={{ fontSize: 14 }}>
                            {variationOf(prescriptionFor(slot, session.variantId), s.variationId)?.name}
                            {s.carry === 'backpack' ? ' · backpack' : ''}
                          </div>
                        </>
                      )}
                    </td>
                    <td>{s.setNumber}</td>
                    <td>{s.repsLeft !== undefined ? `${s.repsLeft} / ${s.repsRight}` : s.reps}</td>
                    <td>{s.loadKg !== undefined ? `+${s.loadKg} kg` : '—'}</td>
                    <td>
                      {s.rir ?? '—'}
                      {s.formBreak ? ' · form broke' : ''}
                    </td>
                    <td>{s.durationSec ? formatClock(s.durationSec) : '—'}</td>
                    <td>
                      <button className="btn small" onClick={() => setEditing(s)}>
                        Edit
                      </button>
                    </td>
                  </tr>
                )),
              )}
            </tbody>
          </table>
        </div>
      )}

      <SessionEcgCard session={session} />

      <Sheet open={!!editing} onClose={() => setEditing(undefined)}>
        {editing && <EditSet set={editing} variantId={session.variantId} onDone={() => setEditing(undefined)} />}
      </Sheet>
    </div>
  );
}

function EditSet({ set, variantId, onDone }: { set: SetRecord; variantId: string; onDone: () => void }) {
  const [s, setS] = useState(set);
  const [allSets, setAllSets] = useState(true);
  const perSide = set.repsLeft !== undefined;
  const p = prescriptionFor(set.slot, variantId);
  const variationEdited = s.variationId !== set.variationId;
  return (
    <div className="stack">
      <h2>
        {p?.name} — set {set.setNumber}
      </h2>
      <div className="grid grid-3">
        {perSide ? (
          <>
            <Stepper label="Weaker leg" value={s.repsLeft ?? 0} onChange={(v) => setS({ ...s, repsLeft: v })} />
            <Stepper label="Other leg" value={s.repsRight ?? 0} onChange={(v) => setS({ ...s, repsRight: v })} />
          </>
        ) : (
          <Stepper label="Reps" value={s.reps} onChange={(v) => setS({ ...s, reps: v })} />
        )}
        {set.loadKg !== undefined && <Stepper label="Load" unit="kg" step={0.25} value={s.loadKg ?? 0} onChange={(v) => setS({ ...s, loadKg: v })} />}
        <Stepper label="RIR" value={s.rir ?? 0} format={(v) => (s.rir === undefined ? '—' : String(v))} max={10} onChange={(v) => setS({ ...s, rir: v })} />
      </div>
      {p?.variations && (
        <div className="stack tight">
          <VariationSelect variations={p.variations} value={s.variationId ?? p.defaultVariation} onChange={(id) => setS({ ...s, variationId: id })} />
          {variationEdited && (
            <label className="check">
              <input type="checkbox" checked={allSets} onChange={(e) => setAllSets(e.target.checked)} />
              Apply to all sets of this exercise in this session
            </label>
          )}
        </div>
      )}
      <div className="row">
        <button
          className="btn danger"
          onClick={async () => {
            await db.sets.delete(set.id);
            onDone();
          }}
        >
          Delete set
        </button>
        <div className="spacer" />
        <button className="btn" onClick={onDone}>
          Cancel
        </button>
        <button
          className="btn primary"
          onClick={async () => {
            const reps = perSide ? Math.min(s.repsLeft ?? 0, s.repsRight ?? 0) : s.reps;
            await db.transaction('rw', db.sets, async () => {
              await db.sets.put({ ...s, reps });
              if (variationEdited && allSets) {
                await db.sets
                  .where('sessionId')
                  .equals(set.sessionId)
                  .filter((x) => x.slot === set.slot)
                  .modify({ variationId: s.variationId });
              }
            });
            // Relabelling the latest session of an exercise also changes the variation remembered for next time.
            if (variationEdited && s.variationId && !isForceVariant(variantId)) {
              // Force shares the slot but keeps its settings in its own logs.
              const force = new Set((await db.sessions.toArray()).filter((x) => isForceVariant(x.variantId)).map((x) => x.id));
              const latest = (await db.sets.where('slot').equals(set.slot).toArray()).filter((x) => !force.has(x.sessionId)).reduce((a, b) => (b.completedAt > a.completedAt ? b : a));
              if (latest.sessionId === set.sessionId) {
                const settings = await getSettings();
                await saveSettings({ variations: { ...settings.variations, [set.slot]: s.variationId } });
              }
            }
            onDone();
          }}
        >
          Save
        </button>
      </div>
    </div>
  );
}
