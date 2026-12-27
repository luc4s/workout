import { useEffect, useState } from 'react';
import { AnimPlayer } from '../../anim3d/AnimPlayer';
import { EXERCISES } from '../../data/exercises';
import { FORCE_PREFIX, forceRx, movementOf, type ForceTemplate } from '../../data/force';
import { useLiveQuery } from 'dexie-react-hooks';
import { db, DEFAULT_SETTINGS, type Settings, type SkipReason } from '../../db/db';
import { Sheet, Stepper, VariationSelect } from '../../components/controls';
import { IconCheck } from '../../components/icons';
import { formatClock } from '../../hooks/useNow';
import { LOAD_STEP_KG, rangeText } from '../../logic/progression';
import { exerciseForStep, loadFor, rxInSession, targetFor, variationChanged } from '../../logic/targets';
import { relativeDay } from '../../logic/schedule';
import { stepElapsedMs, type RunnerAction, type RunnerState } from '../../logic/runner';
import { forceStep } from '../../logic/force';
import { logSet } from '../../logic/session';
import { remainingSetsOf, type WorkStep } from '../../logic/steps';
import { GuideContent } from '../GuideContent';
import { RestPauseSwitch } from './RestPauseSwitch';
import { recorder } from '../../hr/recorder';

export { exerciseForStep, loadFor, targetFor, variationChanged };

interface Form {
  reps: number;
  left: number;
  right: number;
  loadKg: number;
  /** Reps in reserve must be tapped before a set can be logged (rest-pause mini-sets are 0 by definition). */
  rir?: number;
  /** Force: "I don't know" is a valid answer and is never turned into a number. */
  rirUnknown?: boolean;
  formBreak?: boolean;
}

export function WorkView(props: {
  state: RunnerState;
  step: WorkStep;
  dispatch: (a: RunnerAction) => void;
  now: number;
  isLast: boolean;
  onFinish: () => void;
}) {
  const { state, step, dispatch, now, isLast, onFinish } = props;
  const p = rxInSession(state, step.slot);
  const movement = state.force ? movementOf(step.slot) : undefined;
  const plan = state.plans[step.slot] ?? {};
  const suggestion = state.suggestions[step.slot];
  const last = state.lastTime[step.slot];
  const idx = (step.restPause?.mini ?? step.setNumber) - 1;
  const target = targetFor(state, step);
  const changedVariation = variationChanged(state, step.slot);
  const loadable = loadFor(state, step) !== undefined;
  const stored = useLiveQuery(() => db.kv.get('settings'), [])?.value as Settings | undefined;
  const loadStep = movement ? forceStep(movement, { ...DEFAULT_SETTINGS, ...stored }) : stored?.loadStep || LOAD_STEP_KG;
  const exerciseId = exerciseForStep(state, step);
  const guide = EXERCISES[exerciseId];
  const done = !!state.done[step.id];
  const remaining = remainingSetsOf(state.steps, state.index, step.slot);
  const [guideOpen, setGuideOpen] = useState(false);
  const [skipOpen, setSkipOpen] = useState(false);
  // Cue from the coach's note on the previous set of this exercise.
  const prevNote = step.setNumber > 1 && !step.restPause ? state.coach?.notes?.[`${step.slot}#${step.setNumber - 1}`] : undefined;
  const cue = prevNote?.claude?.cue ?? prevNote?.rule?.cue;
  const [saving, setSaving] = useState(false);

  const defaultReps = target ?? (step.restPause ? (step.restPause.mini === 1 ? step.reps.min + 7 : 3) : last?.reps[idx] ?? step.reps.min);
  const [form, setForm] = useState<Form>({
    reps: defaultReps,
    left: defaultReps,
    right: defaultReps,
    loadKg: plan.loadKg ?? 0,
    rir: step.restPause ? 0 : undefined,
  });

  // When revisiting a logged set, show what was saved.
  useEffect(() => {
    if (!done) return;
    db.sets.get(`${state.sessionId}:${step.id}`).then((r) => {
      if (!r) return;
      setForm({
        reps: r.reps,
        left: r.repsLeft ?? r.reps,
        right: r.repsRight ?? r.reps,
        loadKg: r.loadKg ?? 0,
        rir: r.rir,
        rirUnknown: r.rir === undefined,
        formBreak: r.formBreak,
      });
    });
  }, [done, state.sessionId, step.id]);

  const elapsed = stepElapsedMs(state, now) / 1000;
  const reps = step.perSide ? Math.min(form.left, form.right) : form.reps;
  const lastReps = last?.reps[idx];

  const answered = form.rir !== undefined || (!!movement && !!form.rirUnknown);
  const canSubmit = answered && !saving;
  const submit = async () => {
    if (!answered) return;
    setSaving(true);
    await logSet(state, step, {
      reps,
      repsLeft: step.perSide ? form.left : undefined,
      repsRight: step.perSide ? form.right : undefined,
      loadKg: loadable ? form.loadKg : undefined,
      rir: form.rir,
      durationSec: Math.round(elapsed),
      hr: recorder.setStats(state.stepStartedAt, Date.now()),
      ...(form.formBreak ? { formBreak: true } : {}),
    });
    if (loadable && form.loadKg !== plan.loadKg) dispatch({ type: 'plan', slot: step.slot, plan: { loadKg: form.loadKg } });
    if (isLast) onFinish();
    else dispatch({ type: 'complete', stepId: step.id, now: Date.now() });
  };

  const skip = (reason: SkipReason) => {
    setSkipOpen(false);
    dispatch({ type: 'skipSlot', slot: step.slot, reason, now: Date.now() });
  };
  /** Force pull-ups: do the sets still to come with (or without) help, same number of sets. */
  const swapPullups = () => {
    const template = state.templateId as ForceTemplate;
    const assisted = step.slot.endsWith('.apullup');
    const to = forceRx(template, assisted ? 'pullup' : 'apullup', step.totalSets, { rir: step.rir });
    const known = state.plans[`${FORCE_PREFIX[template]}.${assisted ? 'pullup' : 'apullup'}`];
    dispatch({
      type: 'swapSlot',
      from: step.slot,
      to,
      plan: known ?? (assisted ? { loadKg: 0 } : { variationId: to.defaultVariation }),
      message: assisted ? 'Strict for the remaining sets.' : 'Assisted for the remaining sets: same help on every rep.',
    });
  };

  const setLabel = step.restPause ? `Mini-set ${step.restPause.mini} of ${step.restPause.of}` : `Set ${step.setNumber} of ${step.totalSets}`;

  return (
    <div className="work-grid">
      <section className="work-info">
        <div className="row wrap" style={{ gap: 8 }}>
          <span className="badge">{step.blockTitle}</span>
          <span className="badge accent">{setLabel}</span>
          {done && (
            <span className="badge good">
              <IconCheck width={14} height={14} /> Logged
            </span>
          )}
        </div>
        <h1 className="work-name">{step.name}</h1>
        <div className="target-line">
          <span>
            <b>{rangeText(step.reps)}</b> reps{step.perSide ? ' / leg' : ''}
          </span>
          <span>
            <b>{rangeText(step.rir)}</b> RIR
          </span>
          {loadable && (
            <span>
              <b>{movement && step.perSide ? '' : '+'}{plan.loadKg ?? 0}</b> kg{movement && step.perSide ? ' total' : ''}
            </span>
          )}
        </div>
        {changedVariation && !step.restPause ? (
          <div className="coach">New variation — start at the bottom of the range ({step.reps.min}).</div>
        ) : suggestion && !step.restPause && step.setNumber === 1 ? (
          <div className="coach">{suggestion.message}</div>
        ) : (
          cue && <div className="coach">Coach: {cue}</div>
        )}
        {step.restPause && (
          <div className="coach">
            {step.restPause.mini === 1 ? 'Go to ~0 RIR, then rest 15–20 s.' : 'Rep out again — stop when form breaks.'}
          </div>
        )}
        {step.restPause?.mini === 1 && !done && <RestPauseSwitch state={state} slot={step.slot} dispatch={dispatch} />}
        {p.variations && (!movement || p.variations.length > 1) && (
          <VariationSelect
            variations={p.variations}
            value={plan.variationId ?? p.defaultVariation}
            onChange={(id) => dispatch({ type: 'plan', slot: step.slot, plan: { variationId: id } })}
          />
        )}

        <div className="work-anim">
          <AnimPlayer exerciseId={exerciseId} />
        </div>
        <div className="cue-row">
          {[...new Set((step.hint ? [step.hint] : []).concat(guide.cues))].slice(0, 3).map((c) => (
            <span key={c} className="badge accent">
              {c}
            </span>
          ))}
          <button type="button" className="btn small ghost" onClick={() => setGuideOpen(true)}>
            Form guide ›
          </button>
          {movement === 'pullup' && !done && (
            <button type="button" className="btn small ghost" onClick={swapPullups}>
              {step.slot.endsWith('.apullup') ? 'Go strict' : 'Switch to assisted'}
            </button>
          )}
        </div>
      </section>

      <section className="work-log">
        <div className="stopwatch num" aria-label="Set timer">
          {formatClock(elapsed)}
        </div>

        <div className="set-goals">
          <div className="goal target">
            <span className="k">Target</span>
            <b className="num">{target ?? rangeText(step.reps)}</b>
            <span className="u">reps{step.perSide ? ' / leg' : ''}</span>
          </div>
          <div className="goal">
            <span className="k">Last time</span>
            <b className="num">{lastReps ?? '—'}</b>
            <span className="u">
              {last
                ? `${relativeDay(last.at, now)}${last.loadKg ? ` · +${last.loadKg} kg` : ''}${last.flag ? ` · ${last.flag === 'bad-day' ? 'bad day' : 'deload'}` : ''}`
                : 'first time'}
            </span>
          </div>
        </div>

        {last && last.reps.length > 1 && (
          <div className="set-history" aria-label="Reps per set last time">
            {last.reps.map((r, i) => (
              <span key={i} className={i === idx ? 'now' : undefined}>
                {r}
              </span>
            ))}
          </div>
        )}

        {/* Same button size for every control of every set. */}
        <div className="entry">
          {step.perSide ? (
            <>
              <Stepper label="Weaker leg · first" value={form.left} onChange={(v) => setForm((f) => ({ ...f, left: v }))} hint={null} hit={target !== undefined && form.left >= target} />
              <Stepper label={movement && form.right === 0 ? 'Other leg · not done' : 'Other leg · match reps'} value={form.right} onChange={(v) => setForm((f) => ({ ...f, right: v }))} hint={null} hit={target !== undefined && form.right >= target} />
            </>
          ) : (
            <div className="wide">
              <Stepper label="Reps" value={form.reps} onChange={(v) => setForm((f) => ({ ...f, reps: v }))} hint={null} hit={target !== undefined && form.reps >= target} />
            </div>
          )}
          {loadable && (
            <Stepper
              label={movement && step.perSide ? 'Total load · kg' : 'Added load · kg'}
              value={form.loadKg}
              step={loadStep}
              onChange={(v) => setForm((f) => ({ ...f, loadKg: v }))}
              hint={plan.loadKg !== undefined && form.loadKg !== plan.loadKg ? `planned +${plan.loadKg} kg` : undefined}
            />
          )}
          <div className={loadable ? undefined : 'wide'}>
            {/* No default: the first tap picks the low or high end of the target. */}
            <Stepper
              label="Reps in reserve"
              value={form.rir}
              empty={form.rirUnknown ? '?' : '—'}
              start={{ down: step.rir.min, up: Math.min(4, step.rir.max) }}
              max={4}
              format={(v) => (v === 4 ? '4+' : String(v))}
              onChange={(v) => setForm((f) => ({ ...f, rir: v, rirUnknown: false }))}
              hint={!answered ? `tap − or + · target ${rangeText(step.rir)}` : movement && step.perSide ? 'lower of both legs' : `target ${rangeText(step.rir)}`}
              hit={form.rir !== undefined && form.rir >= step.rir.min && form.rir <= step.rir.max}
            />
          </div>
        </div>

        {(movement || (remaining > 0 && step.totalSets > 1)) && (
          <div className="set-extras">
            {movement && (
              <>
                <button
                  type="button"
                  className={`chip${form.rirUnknown && form.rir === undefined ? ' on' : ''}`}
                  aria-pressed={!!form.rirUnknown && form.rir === undefined}
                  onClick={() => setForm((f) => ({ ...f, rir: undefined, rirUnknown: !(f.rirUnknown && f.rir === undefined) }))}
                >
                  RIR unsure
                </button>
                <button type="button" className={`chip${form.formBreak ? ' on' : ''}`} aria-pressed={!!form.formBreak} onClick={() => setForm((f) => ({ ...f, formBreak: !f.formBreak }))}>
                  Form broke
                </button>
              </>
            )}
            {movement && !done && (
              <button type="button" className="chip" onClick={() => setSkipOpen(true)}>
                Leave out…
              </button>
            )}
            {!movement && (
              <button
                type="button"
                className="chip"
                onClick={() => {
                  if (confirm(`Skip the remaining ${remaining} set(s) of ${step.name}?`)) dispatch({ type: 'dropRemaining', slot: step.slot });
                }}
              >
                Skip remaining {remaining} set{remaining > 1 ? 's' : ''} of this exercise
              </button>
            )}
          </div>
        )}

        <button className="btn good huge block" onClick={submit} disabled={!canSubmit} title={!answered ? 'Set your reps in reserve first' : undefined}>
          <IconCheck width={30} height={30} /> {done ? (isLast ? 'Update & finish' : 'Update set') : isLast ? 'Done — finish' : 'Done set'}
        </button>

        <div className="faint work-note">A rep counts only at full range with controlled tempo — form breaks = set over.</div>
      </section>

      <Sheet open={guideOpen} onClose={() => setGuideOpen(false)}>
        <h2 style={{ marginBottom: 12 }}>{guide.name}</h2>
        <GuideContent exerciseId={exerciseId} compact />
      </Sheet>
      <Sheet open={skipOpen} onClose={() => setSkipOpen(false)}>
        <div className="stack">
          <h2>Leave out the rest of {step.name.toLowerCase().replace('rdl', 'RDL')}?</h2>
          <button type="button" className="btn huge block" onClick={() => skip('time')}>
            Not enough time
          </button>
          <div className="faint">Changes nothing in your progression.</div>
          <button type="button" className="btn huge block" onClick={() => skip('form')}>
            Form or fatigue
          </button>
          <div className="faint">The next session asks for a little less.</div>
          <button type="button" className="btn" onClick={() => setSkipOpen(false)}>
            Keep going
          </button>
        </div>
      </Sheet>
    </div>
  );
}
