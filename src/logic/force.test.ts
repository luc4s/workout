import { describe, expect, it } from 'vitest';
import { FORCE_PRESCRIPTIONS, MOVEMENTS, movementOf, WEEKLY_SETS, type ForceTemplate, type Movement } from '../data/force';
import { getTemplate, getVariant, PRESCRIPTIONS, prescriptionFor, visibleVariants } from '../data/program';
import type { TemplateId } from '../data/types';
import { DEFAULT_SETTINGS, type ForceSession, type SessionRecord, type SetRecord, type Settings } from '../db/db';
import { recommendSession, setFeedback } from './coach';
import { classify, exposuresOf, forceFatigue, forceReview, forceStalls, harder, planMovement, successStreak } from './force';
import { addDays, composeForce, dayConflicts, forceVariantFor, patchWeek, planWeek, resolveWeek, weekKey, weekView } from './forceWeek';
import { createRunner, runnerReducer, type RunnerState } from './runner';
import { weekStart } from './schedule';
import { buildForceSession, type SessionOptions } from './session';
import { estimateDurationSec, type RestStep, type Step, type WorkStep } from './steps';
import { loadFor, targetFor } from './targets';

/** Monday 5 January 2026, local. */
const MON = new Date(2026, 0, 5, 18).getTime();
const day = (n: number) => new Date(2026, 0, 5 + n, 18).getTime();
const FLAGS = { badDay: false, deload: false, finisher: true };
const S: Settings = { ...DEFAULT_SETTINGS, program: 'force', loadStep: 1 };
const works = (steps: Step[]) => steps.filter((s): s is WorkStep => s.kind === 'work');
const rests = (steps: Step[]) => steps.filter((s): s is RestStep => s.kind === 'rest' && !s.transition);

interface World {
  sessions: SessionRecord[];
  sets: SetRecord[];
  settings: Settings;
}
const world = (settings: Partial<Settings> = {}): World => ({ sessions: [], sets: [], settings: { ...S, ...settings } });

const prep = (w: World, templateId: TemplateId, variantId: string, now: number, opts: Partial<SessionOptions> = {}) =>
  buildForceSession({ templateId, variantId, flags: FLAGS, ...opts }, { ...w, now });

type Log = { reps?: number; rir?: number; kg?: number; v?: string; skip?: boolean; left?: number; right?: number; formBreak?: boolean };

/** Does a prepared session: every set at its target and 2 RIR unless `log` says otherwise. */
function perform(w: World, templateId: ForceTemplate, variantId: string, at: number, log: (m: Movement, set: number, target: number) => Log = () => ({}), force: Partial<ForceSession> = {}, opts: Partial<SessionOptions> = {}) {
  const p = prep(w, templateId, variantId, at, opts);
  const id = w.sessions.length + 1;
  let t = at;
  for (const step of works(p.steps)) {
    const target = p.suggestions[step.slot].repsTarget[step.setNumber - 1];
    const l = log(movementOf(step.slot)!, step.setNumber, target);
    t += 60000;
    if (l.skip) continue;
    const plan = p.plans[step.slot];
    const reps = l.reps ?? target;
    w.sets.push({
      id: `${id}:${step.id}`,
      sessionId: id,
      templateId,
      slot: step.slot,
      exerciseId: step.exerciseId,
      variationId: l.v ?? plan.variationId,
      setNumber: step.setNumber,
      reps: step.perSide ? Math.min(l.left ?? reps, l.right ?? reps) : reps,
      ...(step.perSide ? { repsLeft: l.left ?? reps, repsRight: l.right ?? reps } : {}),
      loadKg: l.kg ?? plan.loadKg,
      rir: 'rir' in l ? l.rir : 2,
      formBreak: l.formBreak,
      completedAt: t,
    });
  }
  w.sessions.push({ id, templateId, variantId, startedAt: at, endedAt: t, flags: opts.flags ?? FLAGS, coach: { targets: Object.fromEntries(Object.entries(p.suggestions).map(([k, s]) => [k, s.repsTarget])) }, force: { ...p.force!, ...force } });
  return p;
}

/** A world in which the two introductory RDL sessions are behind us (three weeks earlier). */
function afterIntro(settings: Partial<Settings> = {}): World {
  const w = world(settings);
  perform(w, 'A', 'force45-balanced', day(-21));
  perform(w, 'B', 'force45-balanced', day(-18));
  return w;
}

describe('Force sessions as written', () => {
  const layout = (t: ForceTemplate, v: string) =>
    works(prep(afterIntro(), t, v, MON).steps).map((s) => `${s.slot}#${s.setNumber} ${s.reps.min}-${s.reps.max}${s.perSide ? '/leg' : ''}`);

  it('3 × 30: order, ranges and both legs', () => {
    expect(layout('A', 'force30-balanced')).toEqual(['A.pullup#1 2-4', 'A.dip#1 3-5', 'A.pullup#2 2-4', 'A.dip#2 3-5', 'A.bss#1 4-6/leg', 'A.row#1 5-8', 'A.bss#2 4-6/leg', 'A.row#2 5-8', 'A.rollout#1 5-8']);
    expect(layout('micro', 'force30-balanced')).toEqual(['M.pike#1 4-6', 'M.pullup#1 2-4', 'M.pike#2 4-6', 'M.pullup#2 2-4', 'M.rdl#1 4-6/leg', 'M.row#1 5-8', 'M.rdl#2 4-6/leg', 'M.row#2 5-8', 'M.rollout#1 5-8']);
    expect(layout('B', 'force30-balanced')).toEqual(['B.pullup#1 2-4', 'B.dip#1 3-5', 'B.pullup#2 2-4', 'B.dip#2 3-5', 'B.rdl#1 4-6/leg', 'B.pike#1 4-6', 'B.rdl#2 4-6/leg', 'B.pike#2 4-6', 'B.bss#1 4-6/leg', 'B.bss#2 4-6/leg']);
  });

  it('2 × 45: seven movements a session, the third pull-up set alone at the end of block 1', () => {
    expect(layout('A', 'force45-balanced').map((x) => x.split(' ')[0])).toEqual(['A.pullup#1', 'A.dip#1', 'A.pullup#2', 'A.dip#2', 'A.pullup#3', 'A.bss#1', 'A.row#1', 'A.bss#2', 'A.row#2', 'A.rdl#1', 'A.pike#1', 'A.rdl#2', 'A.pike#2', 'A.rollout#1']);
    expect(layout('B', 'force45-balanced').map((x) => x.split(' ')[0])).toEqual(['B.pullup#1', 'B.pike#1', 'B.pullup#2', 'B.pike#2', 'B.pullup#3', 'B.rdl#1', 'B.row#1', 'B.rdl#2', 'B.row#2', 'B.bss#1', 'B.dip#1', 'B.bss#2', 'B.dip#2', 'B.rollout#1']);
  });

  it('45 min block 1: four rests of 105 s, none after the last set; the last session step is a set', () => {
    for (const t of ['A', 'B'] as const) {
      const { steps } = prep(afterIntro(), t, 'force45-balanced', MON);
      const end = steps.findIndex((s) => s.kind === 'rest' && s.transition);
      const block1 = steps.slice(1, end);
      expect(works(block1)).toHaveLength(5);
      expect(rests(block1).map((r) => r.durationSec)).toEqual([105, 105, 105, 105]);
      expect(block1[block1.length - 1].kind).toBe('work');
      expect(steps[steps.length - 1].kind).toBe('work');
      expect(rests(steps.slice(end)).every((r) => r.durationSec === 90)).toBe(true);
    }
    const fri = prep(afterIntro(), 'B', 'force30-balanced', MON).steps;
    expect(rests(fri).map((r) => r.durationSec)).toEqual([105, 105, 105, 90, 90, 90, 120]);
  });

  it('28 sets a week in both formats, the weekly table per movement; 26 in the RDL introduction week', () => {
    const count = (w: World, list: [ForceTemplate, string, number][]) => {
      const total = Object.fromEntries(MOVEMENTS.map((m) => [m, 0])) as Record<Movement, number>;
      for (const [t, v, d] of list) for (const s of works(perform(w, t, v, day(d)).steps)) total[movementOf(s.slot)!]++;
      return total;
    };
    const w30: [ForceTemplate, string, number][] = [['A', 'force30-balanced', 0], ['micro', 'force30-balanced', 2], ['B', 'force30-balanced', 4]];
    const w45: [ForceTemplate, string, number][] = [['A', 'force45-balanced', 0], ['B', 'force45-balanced', 3]];
    expect(count(afterIntro(), w30)).toEqual(WEEKLY_SETS);
    expect(count(afterIntro(), w45)).toEqual(WEEKLY_SETS);
    const first = count(world(), w30);
    expect(first.rdl).toBe(2);
    expect(Object.values(first).reduce((a, b) => a + b, 0)).toBe(26);
  });

  it('fits its slot on paper (warm-up, rests and transitions included)', () => {
    const est = (t: ForceTemplate, v: string) => estimateDurationSec(prep(afterIntro(), t, v, MON).steps) / 60;
    for (const t of ['A', 'micro', 'B'] as const) expect(est(t, 'force30-balanced')).toBeLessThanOrEqual(31);
    for (const t of ['A', 'B'] as const) expect(est(t, 'force45-balanced')).toBeLessThanOrEqual(45);
  });

  it('every normal set asks for 2–3 RIR and nothing invites failure', () => {
    const steps = works(prep(afterIntro(), 'B', 'force45-balanced', MON).steps);
    expect(steps.every((s) => s.rir.min === 2 && s.rir.max === 3)).toBe(true);
  });

  it('leaves the original program alone: shared slots keep their prescription and Force variants stay out of its lists', () => {
    expect(PRESCRIPTIONS['A.dip'].reps).toEqual({ min: 5, max: 8 });
    expect(PRESCRIPTIONS['B.apullup'].reps).toEqual({ min: 8, max: 12 });
    expect(prescriptionFor('A.dip', 'force30-balanced')!.reps).toEqual({ min: 3, max: 5 });
    expect(prescriptionFor('A.dip', 'standard')!.reps).toEqual({ min: 5, max: 8 });
    for (const t of ['A', 'B', 'micro'] as const) {
      expect(visibleVariants(getTemplate(t)).map((v) => v.id)).toEqual(['standard']);
      expect(getVariant(getTemplate(t), undefined).id).toBe('standard');
    }
    expect(FORCE_PRESCRIPTIONS['M.rdl'].exerciseId).toBe('single-leg-rdl');
  });
});

describe('week plan', () => {
  it('starts at 3 × 30, then repeats the last choice', () => {
    expect(resolveWeek({}, MON).format).toBe('3x30');
    const { forceWeeks } = planWeek({}, [], MON, { format: '2x45', days: [1, 4] });
    expect(resolveWeek({ forceWeeks }, day(1))).toEqual({ format: '2x45', days: [1, 4] });
    expect(resolveWeek({ forceWeeks }, day(9))).toEqual({ format: '2x45', days: [1, 4] });
  });

  it('switches 3 × 30 → 2 × 45 → 3 × 30 before the week starts, with no phantom midweek session', () => {
    const a = planWeek({}, [], MON, { format: '2x45', days: [0, 3] });
    expect(a).toMatchObject({ deferred: false, effective: weekStart(MON) });
    const v = weekView(a, [], [], MON);
    expect(v.entries.map((e) => e.template)).toEqual(['A', 'B']);
    expect(v.budget).toBe(28);
    // Survives a restart: plain JSON.
    const back = planWeek(JSON.parse(JSON.stringify(a)), [], MON, { format: '3x30', days: [0, 2, 4] });
    expect(weekView(back, [], [], MON).entries.map((e) => e.template)).toEqual(['A', 'micro', 'B']);
    // Rowing this week does not lock the format.
    const row = { id: 1, templateId: 'row', variantId: 'vo2max-30', startedAt: day(0), endedAt: day(0) + 1, flags: FLAGS } as SessionRecord;
    expect(planWeek({}, [row], day(1), { format: '2x45', days: [2, 5] }).deferred).toBe(false);
  });

  it('a change after a strength session started applies next Monday and leaves this week as it is', () => {
    const w = world();
    perform(w, 'A', 'force30-balanced', MON);
    const running = [{ ...w.sessions[0], endedAt: undefined }];
    for (const sessions of [w.sessions, running]) {
      const c = planWeek(w.settings, sessions, day(1), { format: '2x45', days: [0, 3] });
      expect(c.deferred).toBe(true);
      expect(weekKey(c.effective)).toBe('2026-01-12');
      expect(resolveWeek(c, day(1)).format).toBe('3x30');
      expect(resolveWeek(c, day(8)).format).toBe('2x45');
    }
    // Moving the days of a started week is fine.
    const moved = planWeek(w.settings, w.sessions, day(1), { format: '3x30', days: [0, 3, 5] });
    expect(moved.deferred).toBe(false);
    expect(resolveWeek(moved, MON).days).toEqual([0, 3, 5]);
  });

  it('preparing a later week does not touch the active one', () => {
    const c = planWeek({}, [], day(7), { format: '2x45', days: [0, 3] });
    expect(resolveWeek(c, MON).format).toBe('3x30');
  });

  it('wants a day without strength between sessions, across weeks too, and suggests one', () => {
    expect(dayConflicts({}, [], MON, MON)).toEqual([]);
    const tight = dayConflicts({}, [], MON, MON, { format: '3x30', days: [0, 1, 4] });
    expect(tight).toHaveLength(1);
    expect(tight[0]).toMatchObject({ index: 1, suggestDay: 2 });
    // Sunday against next week's Monday.
    const nextMonday = { forceWeeks: { '2026-01-12': { format: '2x45' as const, days: [0, 3] } } };
    const sunday = dayConflicts(nextMonday, [], MON, MON, { format: '2x45', days: [2, 6] });
    expect(sunday[0]).toMatchObject({ index: 1 });
    expect(sunday[0].suggestDay).toBe(5);
    // Last Sunday's logged session against this Monday.
    const w = world();
    perform(w, 'B', 'force30-balanced', day(-1));
    expect(dayConflicts({}, w.sessions, MON, MON)[0]).toMatchObject({ index: 0 });
  });
});

describe('adaptive sessions', () => {
  const slots = (steps: Step[]) => works(steps).map((s) => s.id);

  it('a 30 after a Monday 45 is the written midweek session: what was done tired comes first', () => {
    const w = afterIntro();
    perform(w, 'A', 'force45-balanced', MON);
    const view = weekView(w.settings, w.sessions, w.sets, day(2));
    expect(view.doneSets).toBe(14);
    expect(forceVariantFor(view, 'micro', 30)).toBe('force30-adaptive');
    const adapted = prep(w, 'micro', 'force30-adaptive', day(2));
    expect(slots(adapted.steps)).toEqual(slots(prep(afterIntro(), 'micro', 'force30-balanced', MON).steps));
    expect(adapted.force!.why!.join(' ')).toContain('14 of the week');
  });

  it('45 + 30 + 30 lands exactly on the weekly 28 sets, then nothing is left', () => {
    const w = afterIntro({ forceWeeks: { '2026-01-05': { format: '3x30', days: [0, 2, 4] } } });
    perform(w, 'A', 'force45-balanced', MON);
    perform(w, 'micro', 'force30-adaptive', day(2));
    const third = perform(w, 'B', 'force30-adaptive', day(4));
    expect(works(third.steps)).toHaveLength(5);
    expect(third.force!.why!.some((x) => x.startsWith('Only 5 sets'))).toBe(true);
    const view = weekView(w.settings, w.sessions, w.sets, day(5));
    expect(view.sets).toEqual(WEEKLY_SETS);
    expect(composeForce(view, w.sets, 30).sets).toBe(0);
    expect(prep(w, 'micro', 'force30-adaptive', day(5)).steps).toEqual([]);
  });

  it('never exceeds the weekly sets, whatever the order of lengths', () => {
    for (const lengths of [[30, 45], [45, 30, 30], [30, 30, 45], [45, 45], [30, 45, 30], [30, 30, 30, 30], [45, 30, 45]] as (30 | 45)[][]) {
      const w = afterIntro();
      lengths.forEach((l, i) => {
        const at = day(i * 2);
        const view = weekView(w.settings, w.sessions, w.sets, at);
        const t = (['A', 'micro', 'B'] as const)[i % 3];
        const p = perform(w, t, forceVariantFor(view, t, l), at);
        expect(works(p.steps).length).toBeLessThanOrEqual(l === 45 ? 14 : 10);
        expect(new Set(works(p.steps).map((s) => s.id)).size).toBe(works(p.steps).length);
      });
      const v = weekView(w.settings, w.sessions, w.sets, day(6));
      for (const m of MOVEMENTS) expect(v.sets[m]).toBeLessThanOrEqual(WEEKLY_SETS[m]);
    }
  });

  it('puts back what was skipped, this week only: Monday starts from zero', () => {
    const w = afterIntro();
    perform(w, 'A', 'force45-balanced', MON, (m) => (m === 'rollout' || m === 'bss' ? { skip: true } : {}), { skipped: { rollout: 'time', bss: 'time' } });
    const p = prep(w, 'micro', 'force30-adaptive', day(2));
    expect(works(p.steps).some((s) => s.slot === 'M.bss')).toBe(true);
    expect(p.force!.why!.some((x) => x.startsWith('Not done last time'))).toBe(true);
    const monday = weekView(w.settings, w.sessions, w.sets, day(7));
    expect(monday.doneSets).toBe(0);
    expect(forceVariantFor(monday, 'A', 30)).toBe('force30-balanced');
    expect(works(prep(w, 'A', 'force30-adaptive', day(7)).steps).length).toBeGreaterThanOrEqual(9);
  });

  it('a pure week keeps the written sessions', () => {
    const w = afterIntro();
    perform(w, 'A', 'force30-balanced', MON);
    const v = weekView(w.settings, w.sessions, w.sets, day(2));
    expect(forceVariantFor(v, 'micro', 30)).toBe('force30-balanced');
    expect(forceVariantFor(v, 'micro', 45)).toBe('force45-adaptive');
  });

  it('counts an original session done in the same week, and never makes up for a reduced one', () => {
    const w = afterIntro();
    w.sessions.push({ id: 99, templateId: 'B', variantId: 'standard', startedAt: MON, endedAt: MON + 1, flags: FLAGS });
    for (let n = 1; n <= 3; n++) w.sets.push({ id: `99:B.pistol#${n}`, sessionId: 99, templateId: 'B', slot: 'B.pistol', exerciseId: 'pistol-squat', setNumber: n, reps: 8, repsLeft: 8, repsRight: 8, completedAt: MON + n });
    expect(weekView(w.settings, w.sessions, w.sets, day(1)).sets.bss).toBe(3);
    const r = afterIntro();
    perform(r, 'A', 'force45-balanced', MON, undefined, {}, { flags: { ...FLAGS, deload: true } });
    expect(weekView(r.settings, r.sessions, r.sets, day(1)).doneSets).toBe(14);
  });
});

describe('progression', () => {
  const plan = (w: World, movement: Movement, over: Partial<Parameters<typeof planMovement>[0]> = {}) =>
    planMovement({ template: 'A', movement, sets: 2, context: movement === 'dip' || movement === 'pike' ? 'first' : undefined, exposures: exposuresOf(w.sets, w.sessions), settings: w.settings, mode: 'normal', ...over }).suggestion;
  /** One Force session with the given results for one movement; everything else skipped. */
  const only = (w: World, m: Movement, at: number, logs: Log[], variantId = 'force30-balanced', t: ForceTemplate = 'A', force: Partial<ForceSession> = {}) =>
    perform(w, t, variantId, at, (x, n) => (x === m ? logs[n - 1] ?? { skip: true } : { skip: true }), force);

  it('two full sessions at the top with 2 RIR give one smallest step, across formats', () => {
    const w = world();
    only(w, 'pullup', day(-7), [{ reps: 4, kg: 5 }, { reps: 4, kg: 5 }]);
    expect(plan(w, 'pullup')).toMatchObject({ kind: 'hold', repsTarget: [4, 4], plan: { loadKg: 5 } });
    only(w, 'pullup', day(-4), [{ reps: 4, kg: 5 }, { reps: 4, kg: 5 }, { reps: 4, kg: 5 }], 'force45-balanced');
    const up = plan(w, 'pullup', { sets: 2 });
    expect(up).toMatchObject({ kind: 'add-load', plan: { loadKg: 6 }, repsTarget: [2, 2], keep: { plan: { loadKg: 5 }, repsTarget: [4, 4] } });
    // Accepted: the counter restarts at the new load.
    only(w, 'pullup', MON, [{ reps: 4, kg: 6 }, { reps: 4, kg: 6 }]);
    expect(plan(w, 'pullup')).toMatchObject({ kind: 'hold', plan: { loadKg: 6 } });
  });

  it('a step up that was turned down is not offered again at the very next session', () => {
    const w = world();
    only(w, 'pullup', day(-7), [{ reps: 4, kg: 5 }, { reps: 4, kg: 5 }]);
    only(w, 'pullup', day(-5), [{ reps: 4, kg: 5 }, { reps: 4, kg: 5 }]);
    only(w, 'pullup', day(-3), [{ reps: 4, kg: 5 }, { reps: 4, kg: 5 }], 'force30-balanced', 'A', { raise: { pullup: 'declined' } });
    expect(successStreak(exposuresOf(w.sets, w.sessions).filter((e) => e.movement === 'pullup'))).toBe(1);
    expect(plan(w, 'pullup').kind).toBe('hold');
  });

  it('1 RIR blocks any increase and takes a rep off; at the bottom it lightens', () => {
    const w = world();
    only(w, 'pullup', day(-7), [{ reps: 4, kg: 5 }, { reps: 4, kg: 5 }]);
    only(w, 'pullup', day(-5), [{ reps: 4, kg: 5 }, { reps: 4, kg: 5, rir: 1 }]);
    expect(plan(w, 'pullup')).toMatchObject({ kind: 'hold', plan: { loadKg: 5 }, repsTarget: [4, 3] });
    only(w, 'pullup', day(-3), [{ reps: 2, kg: 5 }, { reps: 2, kg: 5, rir: 0 }]);
    expect(plan(w, 'pullup')).toMatchObject({ kind: 'changed', plan: { loadKg: 4 }, repsTarget: [2, 2] });
  });

  it('two strict reps without 2 in reserve → assisted pull-ups, same number of sets, not a negative load', () => {
    const w = world();
    only(w, 'pullup', day(-3), [{ reps: 2, kg: 0, rir: 1 }, { reps: 2, kg: 0, rir: 1 }, { reps: 2, kg: 0, rir: 1 }], 'force45-balanced');
    const p = prep(w, 'A', 'force45-balanced', MON);
    expect(works(p.steps).filter((s) => movementOf(s.slot) === 'pullup').map((s) => s.id)).toEqual(['A.apullup#1', 'A.apullup#2', 'A.apullup#3']);
    expect(works(p.steps)).toHaveLength(13); // one RDL set in the introduction
    expect(p.plans['A.apullup']).toEqual({ variationId: 'band-light', loadKg: undefined });
    // And back to strict after two good sessions with the lightest band.
    expect(harder('pullup', { assisted: true, variationId: 'band-light' }, 1)).toEqual({ assisted: false, loadKg: 0 });
  });

  it('assistance kept by hand stays, and the step to strict is not offered again right away', () => {
    const w = world();
    const assisted = (at: number, force: Partial<ForceSession> = {}) => perform(w, 'A', 'force30-balanced', at, (m) => (m === 'pullup' ? { reps: 4 } : { skip: true }), force, { assisted: true });
    assisted(day(-7));
    assisted(day(-5));
    expect(prep(w, 'A', 'force30-balanced', MON).suggestions['A.pullup']).toMatchObject({ kind: 'next-variation', plan: { loadKg: 0 } });
    const kept = prep(w, 'A', 'force30-balanced', MON, { assisted: true }).suggestions['A.apullup'];
    expect(kept).toMatchObject({ kind: 'hold', repsTarget: [4, 4] });
    expect(kept.keep).toBeDefined();
    assisted(day(-3), { raise: { pullup: 'declined' } });
    expect(prep(w, 'A', 'force30-balanced', MON).suggestions['A.apullup'].kind).toBe('hold');
  });

  it('missing RIR, a skipped set or one missing leg change nothing either way', () => {
    const cases: [Movement, Log[], Partial<ForceSession>][] = [
      ['row', [{ reps: 8 }, { reps: 8, rir: undefined }], {}],
      ['row', [{ reps: 8 }], { skipped: { row: 'time' } }],
      ['bss', [{ reps: 6, kg: 10 }, { left: 6, right: 0, kg: 10 }], {}],
    ];
    for (const [m, logs, force] of cases) {
      const w = world();
      const kg = m === 'bss' ? 10 : undefined;
      only(w, m, day(-7), [{ reps: 99, kg }, { reps: 99, kg }].map((x) => ({ ...x, reps: m === 'bss' ? 6 : 8 })));
      only(w, m, day(-5), logs, 'force30-balanced', 'A', force);
      const e = exposuresOf(w.sets, w.sessions).filter((x) => x.movement === m);
      expect(classify(e[0], FORCE_PRESCRIPTIONS[`A.${m}`].reps)).toBe('unknown');
      expect(plan(w, m)).toMatchObject({ kind: 'hold', message: 'Last time was incomplete or missing an RIR, so nothing changes.' });
      expect(successStreak(e)).toBe(1);
      // The earlier success still counts: one more complete one steps up.
      only(w, m, day(-3), [{ reps: m === 'bss' ? 6 : 8, kg }, { reps: m === 'bss' ? 6 : 8, kg }]);
      expect(['add-load', 'next-variation']).toContain(plan(w, m).kind);
    }
  });

  it('3+ RIR adds one rep to the first set below the top; 2 RIR holds', () => {
    const w = world();
    only(w, 'pike', day(-7), [{ reps: 4, rir: 3 }, { reps: 4, rir: 3 }], 'force30-balanced', 'micro');
    expect(plan(w, 'pike')).toMatchObject({ kind: 'add-reps', repsTarget: [5, 4] });
    only(w, 'pike', day(-5), [{ reps: 5, rir: 3 }, { reps: 4, rir: 3 }], 'force30-balanced', 'micro');
    expect(plan(w, 'pike').repsTarget).toEqual([6, 4]);
    only(w, 'pike', day(-3), [{ reps: 6, rir: 2 }, { reps: 4, rir: 2 }], 'force30-balanced', 'micro');
    expect(plan(w, 'pike')).toMatchObject({ kind: 'hold', repsTarget: [6, 4] });
  });

  it('a change in the number of sets keeps the setting: 4/3 → 4/3/2, and back to the first two', () => {
    const w = world();
    only(w, 'pullup', day(-7), [{ reps: 4, kg: 5, rir: 3 }, { reps: 3, kg: 5, rir: 3 }]);
    expect(plan(w, 'pullup', { sets: 3 })).toMatchObject({ kind: 'hold', plan: { loadKg: 5 }, repsTarget: [4, 3, 2] });
    only(w, 'pullup', day(-5), [{ reps: 4, kg: 5 }, { reps: 3, kg: 5 }, { reps: 2, kg: 5 }], 'force45-balanced');
    expect(plan(w, 'pullup', { sets: 2 })).toMatchObject({ kind: 'hold', plan: { loadKg: 5 }, repsTarget: [4, 3] });
  });

  it('keeps separate references for a fresh push and one done after another', () => {
    const w = world();
    perform(w, 'micro', 'force30-balanced', day(-5), (m) => (m === 'pike' ? { reps: 6, v: 'feet-low' } : {}));
    // Never done after dips: a notch easier, to be confirmed.
    expect(plan(w, 'pike', { context: 'after' })).toMatchObject({ kind: 'first', plan: { variationId: 'floor' }, repsTarget: [4, 4] });
    perform(w, 'B', 'force30-balanced', day(-3), (m) => (m === 'pike' ? { reps: 5, v: 'floor' } : {}));
    const pikes = exposuresOf(w.sets, w.sessions).filter((e) => e.movement === 'pike');
    expect(pikes.map((e) => e.context)).toEqual(['after', 'first']);
    // The Thursday 45 leads with pike push-ups, like the midweek 30.
    expect(prep(w, 'B', 'force45-balanced', MON).plans['B.pike'].variationId).toBe('feet-low');
    expect(prep(w, 'A', 'force45-balanced', MON).plans['A.pike'].variationId).toBe('floor');
  });

  it('the first two RDL sessions are one set per leg at 3–4 RIR, whatever the format', () => {
    const w = world();
    const rdl = (p: ReturnType<typeof prep>) => works(p.steps).filter((s) => movementOf(s.slot) === 'rdl');
    expect(rdl(perform(w, 'A', 'force45-balanced', day(-7)))).toMatchObject([{ rir: { min: 3, max: 4 } }]);
    expect(rdl(perform(w, 'micro', 'force30-balanced', day(-5)))).toHaveLength(1);
    expect(rdl(prep(w, 'B', 'force45-balanced', MON))).toMatchObject([{ rir: { min: 2 } }, { rir: { min: 2 } }]);
  });

  it('hard days and reduced weeks: 3–4 RIR, never below one set, and the normal reference stays', () => {
    const w = afterIntro();
    only(w, 'pullup', day(-7), [{ reps: 4, kg: 5 }, { reps: 3, kg: 5 }]);
    const both = prep(w, 'A', 'force45-balanced', MON, { flags: { badDay: true, deload: true, finisher: true } });
    const perSlot = works(both.steps).reduce<Record<string, number>>((a, s) => ({ ...a, [s.slot]: (a[s.slot] ?? 0) + 1 }), {});
    expect(Object.values(perSlot).every((n) => n === 1)).toBe(true);
    expect(works(both.steps).every((s) => s.rir.min === 3 && s.rir.max === 4)).toBe(true);
    perform(w, 'A', 'force30-balanced', day(-3), () => ({ reps: 9, rir: 4 }), {}, { flags: { ...FLAGS, badDay: true } });
    expect(plan(w, 'pullup')).toMatchObject({ plan: { loadKg: 5 }, repsTarget: [4, 3] });
  });

  it('starts from the last setting of the original program, without touching it', () => {
    const w = world();
    w.sessions.push({ id: 50, templateId: 'A', variantId: 'standard', startedAt: day(-3), endedAt: day(-3) + 1, flags: FLAGS });
    w.sets.push({ id: '50:A.dip#1', sessionId: 50, templateId: 'A', slot: 'A.dip', exerciseId: 'dip', variationId: 'bar', setNumber: 1, reps: 8, loadKg: 10, rir: 1, completedAt: day(-3) });
    const s = prep(w, 'A', 'force30-balanced', MON).suggestions['A.dip'];
    expect(s).toMatchObject({ kind: 'first', plan: { loadKg: 10 }, repsTarget: [3, 3] });
    expect(exposuresOf(w.sets, w.sessions)).toEqual([]);
  });

  it('tells one stalled movement from general fatigue, and reviews first sets', () => {
    const w = world();
    for (const d of [-35, -28, -14, -7]) only(w, 'row', day(d), [{ reps: 6 }, { reps: 6 }]);
    const e = exposuresOf(w.sets, w.sessions);
    expect(forceStalls(e)).toMatchObject([{ movement: 'row', weeks: 4 }]);
    expect(forceFatigue(e)).toBe(false);
    const f = world();
    perform(f, 'A', 'force30-balanced', day(-5), () => ({ rir: 1 }));
    expect(forceFatigue(exposuresOf(f.sets, f.sessions))).toBe(false);
    perform(f, 'micro', 'force30-balanced', day(-3), () => ({ rir: 0 }));
    expect(forceFatigue(exposuresOf(f.sets, f.sessions))).toBe(true);
    const r = world();
    only(r, 'pullup', day(-42), [{ reps: 3, kg: 0 }, { reps: 2, kg: 0 }]);
    only(r, 'pullup', day(-1), [{ reps: 4, kg: 2 }, { reps: 4, kg: 2 }, { reps: 2, kg: 2 }], 'force45-balanced');
    expect(forceReview(exposuresOf(r.sets, r.sessions), MON)).toMatchObject({ weeks: 6, due: true, rows: [{ change: '+2 kg, +1 rep', comparable: true }] });
  });
});

describe('in session', () => {
  const run = (w: World, t: ForceTemplate, v: string): RunnerState => {
    const p = prep(w, t, v, MON);
    return createRunner({ sessionId: 1, templateId: t, variantId: v, flags: FLAGS, steps: p.steps, plans: p.plans, suggestions: p.suggestions, lastTime: p.lastTime, prescriptions: Object.fromEntries(p.prescriptions.map((x) => [x.key, x])), force: p.force, now: MON });
  };
  const at = (s: RunnerState, id: string) => ({ ...s, index: s.steps.findIndex((x) => x.id === id) });

  it('resumes from its own prescriptions, not the original ones on the same slots', () => {
    const s = JSON.parse(JSON.stringify(run(afterIntro(), 'A', 'force30-balanced'))) as RunnerState;
    const first = works(s.steps)[0];
    expect(loadFor(s, first)).toBe(0);
    expect(targetFor(s, first)).toBe(2);
    // A runner saved by an earlier release has none and still resolves.
    expect(loadFor({ plans: { 'A.pullup': {} } }, { slot: 'A.pullup' })).toBeUndefined();
  });

  it('leaving out sets notes the reason and moves on', () => {
    let s: RunnerState = { ...at(run(afterIntro(), 'A', 'force30-balanced'), 'A.row#2'), done: { 'A.row#1': true } };
    s = runnerReducer(s, { type: 'skipSlot', slot: 'A.row', reason: 'time', now: MON });
    expect(s.steps[s.index].id).toBe('A.rollout#1');
    expect(works(s.steps).filter((x) => x.slot === 'A.row')).toHaveLength(1);
    expect(s.force!.skipped).toEqual({ row: 'time' });
    const last = runnerReducer(s, { type: 'skipSlot', slot: 'A.rollout', reason: 'time', now: MON });
    expect(last.index).toBe(last.steps.length - 1);
    expect(last.steps[last.index].kind).toBe('work');
  });

  it('switching to assisted mid-session keeps the logged set and the set count', () => {
    let s = run(afterIntro(), 'A', 'force45-balanced');
    s = runnerReducer(at(s, 'A.pullup#1'), { type: 'complete', stepId: 'A.pullup#1', now: MON });
    s = runnerReducer(s, { type: 'swapSlot', from: 'A.pullup', to: FORCE_PRESCRIPTIONS['A.apullup'], plan: { variationId: 'band-light' }, message: 'x' });
    expect(works(s.steps).filter((x) => movementOf(x.slot) === 'pullup').map((x) => x.id)).toEqual(['A.pullup#1', 'A.apullup#2', 'A.apullup#3']);
    expect(targetFor(s, works(s.steps).find((x) => x.id === 'A.apullup#3')!)).toBe(2);
  });

  it('Friday: past 27 min after the first split squat, offers to leave out the second one', () => {
    const s = at(run(afterIntro(), 'B', 'force30-balanced'), 'B.bss#1');
    const step = s.steps[s.index] as WorkStep;
    const set = { id: '1:B.bss#1', sessionId: 1, templateId: 'B', slot: 'B.bss', exerciseId: 'bulgarian-split-squat', setNumber: 1, reps: 4, rir: 2, completedAt: MON } as SetRecord;
    const next = { ...s, index: s.index + 1, done: { 'B.bss#1': true as const } };
    expect(setFeedback(next, step, set, [set], MON + 27.5 * 60000).suggestion).toMatchObject({ kind: 'drop-sets', slot: 'B.bss', value: 'time' });
    expect(setFeedback(next, step, set, [set], MON + 24 * 60000).suggestion).toBeUndefined();
  });

  it('feedback never pushes: a short set in reserve is fine, a grind asks to stop earlier', () => {
    const s = at(run(afterIntro(), 'A', 'force30-balanced'), 'A.dip#1');
    const step = s.steps[s.index] as WorkStep;
    const set = (reps: number, rir: number) => ({ id: '1:A.dip#1', sessionId: 1, templateId: 'A', slot: 'A.dip', exerciseId: 'dip', setNumber: 1, reps, rir, completedAt: MON }) as SetRecord;
    const f = (reps: number, rir: number) => setFeedback(s, step, set(reps, rir), [set(reps, rir)], MON + 6 * 60000);
    expect(f(2, 2)).toMatchObject({ verdict: 'under', tone: 'info', cue: undefined });
    expect(f(3, 1)).toMatchObject({ tone: 'warn', cue: 'Stop with 2 clean reps left' });
    for (const x of [f(2, 2), f(3, 1), f(5, 4)]) expect(`${x.headline} ${x.cue}`).not.toMatch(/closer|failure|tighten/i);
  });
});

describe('recommendation', () => {
  it('follows the week plan, never the original rotation, and proposes no midweek session in 2 × 45', () => {
    const w = afterIntro({ forceWeeks: { '2025-12-15': { format: '2x45', days: [0, 3] } } });
    expect(recommendSession(w.sessions, w.sets, w.settings, MON)).toMatchObject({ templateId: 'A', variantId: 'force45-balanced' });
    perform(w, 'A', 'force45-balanced', MON);
    expect(recommendSession(w.sessions, w.sets, w.settings, day(3))).toMatchObject({ templateId: 'B', variantId: 'force45-balanced' });
    // The user's case: 45 done, 30 now.
    expect(recommendSession(w.sessions, w.sets, w.settings, day(3), {}, 30)).toMatchObject({ templateId: 'B', variantId: 'force30-adaptive' });
    perform(w, 'B', 'force45-balanced', day(3));
    expect(recommendSession(w.sessions, w.sets, w.settings, day(5)).templateId).toBe('row');
  });

  it('warns the day after a strength session and keeps the 48 h rowing warning before A', () => {
    const w = afterIntro();
    perform(w, 'A', 'force30-balanced', MON);
    expect(recommendSession(w.sessions, w.sets, w.settings, day(1)).warnings.join()).toContain('yesterday');
    const r = afterIntro();
    r.sessions.push({ id: 77, templateId: 'row', variantId: 'vo2max-30', startedAt: day(-1), endedAt: day(-1), flags: FLAGS });
    expect(recommendSession(r.sessions, r.sets, r.settings, MON).warnings.join()).toContain('48 h');
  });

  it('without the Force plan nothing changes', () => {
    const w = afterIntro({ program: undefined });
    expect(recommendSession(w.sessions, w.sets, w.settings, MON).force).toBeUndefined();
  });

  it('with all 28 sets done early, a session still on the plan is not proposed', () => {
    const w = afterIntro({ forceWeeks: { '2026-01-05': { format: '3x30', days: [0, 2, 4] } } });
    perform(w, 'A', 'force45-balanced', MON);
    perform(w, 'micro', 'force45-adaptive', day(2));
    expect(weekView(w.settings, w.sessions, w.sets, day(4)).leftSets).toBe(0);
    expect(recommendSession(w.sessions, w.sets, w.settings, day(4), {}, 30)).toMatchObject({ templateId: 'row' });
  });

  it('week storage helpers', () => {
    expect(patchWeek({}, MON, { reduced: true })[weekKey(MON)]).toMatchObject({ format: '3x30', reduced: true });
    expect(addDays(MON, 7) - weekStart(MON)).toBeGreaterThan(0);
  });
});
