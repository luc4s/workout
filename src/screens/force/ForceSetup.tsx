import { useEffect, useMemo, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { sound } from '../../audio/cues';
import { getCoachNext, type CoachNext } from '../../coach/store';
import { Chips, Note, Stepper, ToggleRow, VariationSelect } from '../../components/controls';
import { IconCheck } from '../../components/icons';
import { FORCE_FORMATS, forceLengthOf, movementOf, type ForceLength, type ForceTemplate } from '../../data/force';
import { sessionName } from '../../data/program';
import type { Prescription } from '../../data/types';
import { db } from '../../db/db';
import { enterFullscreen } from '../../hooks/useFullscreen';
import { forceStep } from '../../logic/force';
import { forceVariantFor, weekView } from '../../logic/forceWeek';
import { isLoadable, rangeText, type Suggestion } from '../../logic/progression';
import type { SlotPlan } from '../../logic/runner';
import { warningsFor } from '../../logic/schedule';
import { prepareSession, startSession, type Preparation, type SessionOptions } from '../../logic/session';
import { estimateDurationSec } from '../../logic/steps';
import { DevicesCard } from '../hr/DevicesCard';
import { WeightRow } from '../setup/WeightRow';

const LENGTHS: { id: '30' | '45'; label: string }[] = [
  { id: '30', label: '30 min' },
  { id: '45', label: '45 min' },
];

/** Setup of a Force session: length, today's settings, steps up to accept or leave, and why it looks the way it does. */
export function ForceSetup({ templateId, variantId }: { templateId: ForceTemplate; variantId: string }) {
  const navigate = useNavigate();
  const preset = (useLocation().state ?? {}) as { flags?: Partial<CoachNext['flags']> };
  const [, setParams] = useSearchParams();
  const [badDay, setBadDay] = useState(preset.flags?.badDay ?? false);
  const [reducedPick, setReduced] = useState<boolean | undefined>(preset.flags?.deload || undefined);
  const [assisted, setAssisted] = useState<boolean>();
  const [variations, setVariations] = useState<Record<string, string>>({});
  const [loads, setLoads] = useState<Record<string, number>>({});
  const [carry, setCarry] = useState<'held' | 'backpack'>();
  /** Steps up left for later, by slot. */
  const [kept, setKept] = useState<Record<string, boolean>>({});
  const [weightReady, setWeightReady] = useState<Record<string, boolean>>({});
  const [bodyweight, setBodyweight] = useState<number>();
  const [prep, setPrep] = useState<Preparation>();
  const [prepOpts, setPrepOpts] = useState<SessionOptions>();
  const [starting, setStarting] = useState(false);
  const sessions = useLiveQuery(() => db.sessions.toArray(), []);
  const sets = useLiveQuery(() => db.sets.toArray(), []);
  const runner = useLiveQuery(() => db.kv.get('runner'), []);

  useEffect(() => {
    let live = true;
    getCoachNext().then((n) => {
      if (!live || !n || (n.templateId && n.templateId !== templateId)) return;
      if (n.flags?.badDay) setBadDay(true);
      if (n.flags?.deload) setReduced(true);
    });
    return () => {
      live = false;
    };
  }, [templateId]);

  const settings = prep?.settings;
  const view = useMemo(() => (settings && sessions && sets ? weekView(settings, sessions, sets, Date.now()) : undefined), [settings, sessions, sets]);
  // A reduced week counts for every session in it, however this screen was opened.
  const reduced = reducedPick ?? !!view?.week.reduced;

  const opts: SessionOptions = useMemo(
    () => ({ templateId, variantId, flags: { badDay, deload: reduced, finisher: true }, variations, assisted }),
    [templateId, variantId, badDay, reduced, variations, assisted],
  );
  useEffect(() => {
    let live = true;
    prepareSession(opts).then((p) => {
      if (!live) return;
      setPrep(p);
      setPrepOpts(opts);
    });
    return () => {
      live = false;
    };
  }, [opts]);

  /** What will really be done: the suggestion, with the choices made here on top. */
  const chosen = useMemo(() => {
    const suggestions: Record<string, Suggestion> = {};
    const plans: Record<string, SlotPlan> = {};
    for (const p of prep?.prescriptions ?? []) {
      let s = prep!.suggestions[p.key];
      if (kept[p.key] && s.keep) s = { ...s, kind: 'hold', plan: s.keep.plan, repsTarget: s.keep.repsTarget, message: 'Keeping the current setting.' };
      let plan: SlotPlan = { ...s.plan };
      const restart = (message: string) => {
        s = { ...s, kind: 'changed', repsTarget: s.repsTarget.map(() => p.reps.min), message, keep: undefined };
      };
      const kg = loads[p.key];
      if (kg !== undefined && isLoadable(p, plan.variationId) && kg !== (plan.loadKg ?? 0)) {
        plan = { ...plan, loadKg: kg };
        if (s.keep && kg === (s.keep.plan.loadKg ?? 0) && s.keep.plan.variationId === plan.variationId) s = { ...s, kind: 'hold', repsTarget: s.keep.repsTarget, message: 'Keeping the current weight.' };
        else restart(`Weight set to ${kg} kg: start at the bottom of the range (${p.reps.min}).`);
      }
      if (movementOf(p.key) === 'rdl' && carry && carry !== (plan.carry ?? 'held')) {
        plan = { ...plan, carry };
        restart(`${carry === 'backpack' ? 'Backpack' : 'Load in the hand'}: start at the bottom of the range (${p.reps.min}).`);
      }
      suggestions[p.key] = { ...s, plan };
      plans[p.key] = plan;
    }
    return { suggestions, plans };
  }, [prep, kept, loads, carry]);

  const upToDate = !!prep && prepOpts === opts;
  const empty = upToDate && prep.steps.length === 0;
  const length = forceLengthOf(variantId);
  const warnings = sessions ? warningsFor(templateId, sessions, Date.now(), variantId) : [];
  const weighted = (prep?.prescriptions ?? []).filter((p) => isLoadable(p, chosen.plans[p.key]?.variationId));

  const start = async () => {
    if (!prep || !upToDate || empty) return;
    // Both need this tap (a user gesture), so they come before anything is awaited.
    if (prep.settings.sessionFullscreen !== false) enterFullscreen();
    sound.unlock();
    setStarting(true);
    await startSession(opts, { ...prep, ...chosen, force: { ...prep.force!, ...(bodyweight !== undefined ? { bodyweightKg: bodyweight } : {}) } });
    navigate('/run');
  };

  const setLength = (l: ForceLength) => {
    if (view) setParams({ v: forceVariantFor(view, templateId, l) }, { replace: true });
  };

  return (
    <div className="page">
      <div className="page-head">
        <div className="stack tight">
          <Link to="/" className="faint" style={{ textDecoration: 'none' }}>
            ‹ Today
          </Link>
          <h1>{sessionName(templateId, variantId)}</h1>
          {prep && !empty && (
            <div className="muted">
              {prep.steps.filter((s) => s.kind === 'work').length} sets · est. {Math.round(estimateDurationSec(prep.steps, { targets: Object.fromEntries(Object.entries(chosen.suggestions).map(([k, s]) => [k, s.repsTarget])) }) / 60)} min, warm-up included
            </div>
          )}
        </div>
        <Chips options={LENGTHS} value={String(length) as '30' | '45'} onChange={(v) => setLength(Number(v) as ForceLength)} />
      </div>

      {runner?.value ? (
        <Note kind="warn">
          A session is already in progress.{' '}
          <Link to="/run">
            <b>Resume it</b>
          </Link>{' '}
          or end it before starting another.
        </Note>
      ) : null}
      {warnings.map((w) => (
        <Note key={w} kind="warn">
          {w}
        </Note>
      ))}
      {empty && <Note kind="good">All {view?.budget ?? 28} working sets of the week are done. Strength restarts on Monday.</Note>}
      {!empty && prep?.force?.why && prep.force.why.length > 0 && (
        <div className="card stack tight">
          <div className="section-title">Adapted to your week</div>
          <ul className="bullets muted">
            {prep.force.why.map((w) => (
              <li key={w}>{w}</li>
            ))}
          </ul>
        </div>
      )}

      {!empty && (
        <div className="grid grid-2" style={{ alignItems: 'start' }}>
          <div className="card stack">
            <div className="section-title">Plan & targets</div>
            {!prep ? (
              <div className="empty">Loading…</div>
            ) : (
              <div className="list">
                {prep.prescriptions.map((p) => (
                  <ForcePlanRow
                    key={p.key}
                    p={p}
                    suggestion={chosen.suggestions[p.key]}
                    plan={chosen.plans[p.key] ?? {}}
                    raise={prep.suggestions[p.key]?.keep ? (kept[p.key] || prep.suggestions[p.key].kind === 'hold' ? 'kept' : 'up') : undefined}
                    canRaise={prep.suggestions[p.key]?.kind !== 'hold'}
                    onKeep={(k) => {
                      setKept((s) => ({ ...s, [p.key]: k }));
                      setLoads(({ [p.key]: _gone, ...rest }) => rest);
                    }}
                    onVariation={(id) => {
                      setVariations((s) => ({ ...s, [p.key]: id }));
                      setKept((s) => ({ ...s, [p.key]: false }));
                      setLoads(({ [p.key]: _gone, ...rest }) => rest);
                    }}
                    onAssisted={setAssisted}
                    onCarry={setCarry}
                  />
                ))}
              </div>
            )}
          </div>

          <div className="stack">
            {prep && (
              <div className="card stack">
                <div className="row between">
                  <div className="section-title">Prepare your weights</div>
                  {weighted.length > 0 && weighted.every((p) => weightReady[p.key]) && (
                    <span className="badge good">
                      <IconCheck width={14} height={14} /> All set
                    </span>
                  )}
                </div>
                {weighted.length === 0 ? (
                  <div className="muted">No weights needed today.</div>
                ) : (
                  <div className="stack tight">
                    {weighted.map((p) => (
                      <WeightRow
                        key={p.key}
                        name={p.perSide ? `${p.name} (total)` : p.name}
                        kg={chosen.plans[p.key]?.loadKg ?? 0}
                        step={forceStep(movementOf(p.key)!, prep.settings)}
                        suggested={prep.suggestions[p.key]?.plan.loadKg}
                        last={prep.lastTime[p.key]?.loadKg}
                        ready={!!weightReady[p.key]}
                        onReady={() => setWeightReady((s) => ({ ...s, [p.key]: !s[p.key] }))}
                        onChange={(kg) => setLoads((s) => ({ ...s, [p.key]: kg }))}
                      />
                    ))}
                  </div>
                )}
              </div>
            )}
            <div className="card stack">
              <ToggleRow title="Hard day" description="Bad sleep or stress: 3–4 RIR. It does not count for or against progression." checked={badDay} onChange={setBadDay} />
              <ToggleRow title="Reduced" description="One set per movement at 3–4 RIR, for a tired week." checked={reduced} onChange={setReduced} />
              <Stepper
                label="Body weight today (optional)"
                value={bodyweight ?? settings?.bodyweightKg ?? 75}
                step={0.5}
                unit={bodyweight === undefined ? undefined : 'kg'}
                format={(v) => (bodyweight === undefined ? '—' : String(v))}
                onChange={(v) => setBodyweight(bodyweight === undefined ? settings?.bodyweightKg ?? 75 : v)}
                hint="kept with the session, to read pull-ups and dips"
              />
            </div>
            <DevicesCard rowing={false} />
          </div>
        </div>
      )}

      {!empty && (
        <div style={{ position: 'sticky', bottom: 16 }}>
          <button className="btn primary huge block" onClick={start} disabled={!upToDate || starting || !!runner?.value} style={{ boxShadow: '0 8px 24px rgb(0 0 0 / 0.2)' }}>
            Start {length} min session
          </button>
        </div>
      )}
      {view && view.week.format === '2x45' && length === 30 && <div className="faint">Your plan is {FORCE_FORMATS['2x45'].name}. A shorter session is fine; the next one makes up what it can this week.</div>}
    </div>
  );
}

function ForcePlanRow(props: {
  p: Prescription;
  suggestion?: Suggestion;
  plan: SlotPlan;
  raise?: 'up' | 'kept';
  canRaise: boolean;
  onKeep: (keep: boolean) => void;
  onVariation: (id: string) => void;
  onAssisted: (assisted: boolean) => void;
  onCarry: (c: 'held' | 'backpack') => void;
}) {
  const { p, suggestion, plan, raise, canRaise } = props;
  const movement = movementOf(p.key);
  const loadable = isLoadable(p, plan.variationId);
  return (
    <div className="stack tight">
      <div className="row between wrap">
        <div style={{ fontWeight: 700 }}>{p.name}</div>
        <div className="row" style={{ gap: 6 }}>
          <span className="badge num">
            {(suggestion?.repsTarget ?? []).join(' · ')} reps{p.perSide ? ' /leg' : ''}
          </span>
          <span className="badge">{rangeText(p.rir)} RIR</span>
          {loadable && <span className="badge accent">{p.perSide ? '' : '+'}{plan.loadKg ?? 0} kg</span>}
        </div>
      </div>
      {suggestion?.message && (
        <div className="muted" style={{ fontSize: 15 }}>
          {suggestion.message}
        </div>
      )}
      {raise && canRaise && (
        <Chips
          options={[
            { id: 'up', label: 'Step up' },
            { id: 'kept', label: 'Keep current' },
          ]}
          value={raise}
          onChange={(v) => props.onKeep(v === 'kept')}
        />
      )}
      {movement === 'pullup' && (
        <Chips
          options={[
            { id: 'strict', label: 'Strict' },
            { id: 'assisted', label: 'Assisted' },
          ]}
          value={p.assisted ? 'assisted' : 'strict'}
          onChange={(v) => props.onAssisted(v === 'assisted')}
        />
      )}
      {p.variations && p.variations.length > 1 && <VariationSelect variations={p.variations} value={plan.variationId ?? p.defaultVariation} onChange={props.onVariation} />}
      {movement === 'rdl' && loadable && (
        <Chips
          options={[
            { id: 'held', label: 'Load in the hand' },
            { id: 'backpack', label: 'Backpack' },
          ]}
          value={plan.carry ?? 'held'}
          onChange={props.onCarry}
        />
      )}
    </div>
  );
}
