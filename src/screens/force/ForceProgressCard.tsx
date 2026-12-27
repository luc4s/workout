import { useMemo, useState } from 'react';
import { LineChart } from '../../components/charts';
import type { SessionRecord, SetRecord } from '../../db/db';
import { exposureName, exposuresOf, forceReview, forceStalls, settingText } from '../../logic/force';

/** Force progress: first sets then and now (the six-week review), and a history per movement across both formats. */
export function ForceProgressCard({ sessions, sets }: { sessions: SessionRecord[]; sets: SetRecord[] }) {
  const exposures = useMemo(() => exposuresOf(sets, sessions), [sets, sessions]);
  const [name, setName] = useState<string>();
  if (!exposures.length) return null;
  const review = forceReview(exposures, Date.now());
  const stalls = forceStalls(exposures);
  const names = [...new Set(exposures.map(exposureName))];
  const current = name && names.includes(name) ? name : names[0];
  const history = exposures.filter((e) => exposureName(e) === current && e.sets.length).reverse();
  const loaded = history.some((e) => (e.setting.loadKg ?? 0) > 0);

  return (
    <div className="card stack">
      <div className="row between wrap">
        <div className="section-title">Force · first sets, then and now</div>
        {review && <span className={`badge ${review.due ? 'good' : ''}`}>{review.due ? 'Six-week review' : `Week ${review.weeks + 1}`}</span>}
      </div>
      {review && review.rows.length > 0 ? (
        <div className="scroll-x">
          <table className="data">
            <thead>
              <tr>
                <th>Movement</th>
                <th>First</th>
                <th>Latest</th>
                <th>Change</th>
              </tr>
            </thead>
            <tbody>
              {review.rows.map((r) => (
                <tr key={r.name}>
                  <td>
                    <b>{r.name}</b>
                  </td>
                  <td>{r.from}</td>
                  <td>{r.to}</td>
                  <td className={r.comparable ? '' : 'faint'}>{r.change}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="muted">Needs two sessions of the same movement with RIR logged.</div>
      )}
      {stalls.map((s) => (
        <div key={s.name} className="note warn" style={{ display: 'block' }}>
          {s.name}: no progress for {s.weeks} weeks. Check rest, setting, range of motion and step size before changing the volume.
        </div>
      ))}
      <div className="chips">
        {names.map((n) => (
          <button key={n} type="button" className={`chip${n === current ? ' on' : ''}`} onClick={() => setName(n)}>
            {n}
          </button>
        ))}
      </div>
      <div className="grid grid-2">
        <div className="stack tight">
          <h3>First set (reps)</h3>
          <LineChart points={history.map((e) => ({ x: e.at, y: e.sets[0].reps, label: settingText(e.movement, e.setting) }))} />
        </div>
        {loaded && (
          <div className="stack tight">
            <h3>Load (kg)</h3>
            <LineChart points={history.map((e) => ({ x: e.at, y: e.setting.loadKg ?? 0 }))} unit=" kg" />
          </div>
        )}
      </div>
      <div className="faint" style={{ fontSize: 14 }}>
        Both formats together. Total reps are not compared: the number of sets differs between them.
      </div>
    </div>
  );
}
