import type {
  Block,
  ExerciseId,
  IntervalPhase,
  Prescription,
  Range,
  SessionTemplate,
} from '../data/types';
import { getTemplate, getVariant, templateOfKey } from '../data/program';

export interface WarmupStep {
  kind: 'warmup';
  id: string;
  title: string;
  durationSec: number;
  checklist: string[];
}

export interface WorkStep {
  kind: 'work';
  id: string;
  blockTitle: string;
  slot: string;
  exerciseId: ExerciseId;
  name: string;
  setNumber: number;
  totalSets: number;
  reps: Range;
  rir: Range;
  perSide: boolean;
  notes: string;
  hint?: string;
  restPause?: { mini: number; of: number };
}

export interface RestStep {
  kind: 'rest';
  id: string;
  durationSec: number;
  label: string;
  /** Between two blocks: no timer to wait for, just the change of station (Force). */
  transition?: boolean;
}

export interface IntervalStep {
  kind: 'interval';
  id: string;
  title: string;
  exerciseId: ExerciseId;
  phases: IntervalPhase[];
}

export type Step = WarmupStep | WorkStep | RestStep | IntervalStep;

export interface BuildOptions {
  finisher: boolean;
  deload: boolean;
  badDay: boolean;
  /** Slot key for the rest-pause finisher (defaults to the first option). */
  restPauseSlot?: string;
  /** Multiplier applied to rest durations. */
  restScale?: number;
  /** Adjust a prescription before steps are generated (e.g. pull-up roadmap stage). */
  override?: (p: Prescription) => Prescription;
  /** Use these blocks instead of the variant's (Force sessions carry their own sets and RIR). */
  blocks?: Block[];
  /** No rest after the last set of a block, only an untimed change of station. */
  transitions?: boolean;
}

export const BAD_DAY_RIR: Range = { min: 3, max: 3 };
export const DELOAD_RIR: Range = { min: 3, max: 4 };
export const DELOAD_MAX_SETS = 2;

export function effectiveRir(p: Prescription, opts: Pick<BuildOptions, 'badDay' | 'deload'>): Range {
  if (opts.deload) return DELOAD_RIR;
  if (opts.badDay) return BAD_DAY_RIR;
  return p.rir;
}

export function plannedSets(p: Prescription, opts: Pick<BuildOptions, 'deload'>): number {
  return opts.deload ? Math.min(DELOAD_MAX_SETS, p.sets.max) : p.sets.max;
}

export function buildSteps(template: SessionTemplate, variantId: string | undefined, opts: BuildOptions): Step[] {
  const blocks = opts.blocks ?? getVariant(template, variantId).blocks;
  const steps: Step[] = [];
  const scale = opts.restScale ?? 1;
  let restCounter = 0;
  const rest = (sec: number, label: string): RestStep => ({
    kind: 'rest',
    id: `rest:${++restCounter}`,
    durationSec: Math.round(sec * scale),
    label,
  });

  blocks.forEach((block, bi) => {
    switch (block.kind) {
      case 'warmup':
        steps.push({ kind: 'warmup', id: `warmup:${bi}`, ...pick(block, 'title', 'durationSec', 'checklist') });
        break;
      case 'interval':
        steps.push({ kind: 'interval', id: `interval:${bi}`, ...pick(block, 'title', 'exerciseId', 'phases') });
        break;
      case 'pair': {
        if (block.optional && !opts.finisher) break;
        const exercises = block.exercises.map((p) => (opts.override ? opts.override(p) : p));
        const setsPer = exercises.map((p) => plannedSets(p, opts));
        const rounds = Math.max(...setsPer);
        for (let r = 1; r <= rounds; r++) {
          exercises.forEach((p, ei) => {
            if (r > setsPer[ei]) return;
            steps.push(workStep(p, block.title, r, setsPer[ei], opts));
            steps.push(rest(block.restSec, 'Rest'));
          });
        }
        if (opts.transitions) steps[steps.length - 1] = { ...rest(0, 'Next block'), transition: true };
        break;
      }
      case 'rest-pause': {
        if (!opts.finisher) break;
        const base = block.exercises.find((e) => e.key === opts.restPauseSlot) ?? block.exercises[0];
        const p = opts.override ? opts.override(base) : base;
        for (let m = 1; m <= block.miniSets; m++) {
          const w = workStep(p, block.title, m, block.miniSets, opts);
          w.id = `rp:${p.key}#${m}`;
          w.restPause = { mini: m, of: block.miniSets };
          w.rir = { min: 0, max: 0 };
          steps.push(w);
          if (m < block.miniSets) steps.push(rest(block.miniRestSec, 'Rest-pause — 15–20 s'));
        }
        break;
      }
    }
  });

  return normalizeRests(steps);
}

function workStep(p: Prescription, blockTitle: string, setNumber: number, totalSets: number, opts: BuildOptions): WorkStep {
  return {
    kind: 'work',
    id: `${p.key}#${setNumber}`,
    blockTitle,
    slot: p.key,
    exerciseId: p.exerciseId,
    name: p.name,
    setNumber,
    totalSets,
    reps: p.reps,
    rir: effectiveRir(p, opts),
    perSide: !!p.perSide,
    notes: p.notes,
    hint: p.hint,
  };
}

/** Remove rests that are leading, trailing, doubled, or directly before a non-work step without purpose. */
export function normalizeRests(steps: Step[]): Step[] {
  const out: Step[] = [];
  for (const s of steps) {
    if (s.kind === 'rest') {
      const prev = out[out.length - 1];
      if (!prev || prev.kind !== 'work') continue;
    }
    out.push(s);
  }
  while (out.length && out[out.length - 1].kind === 'rest') out.pop();
  return out;
}

/**
 * Leave out every set of a slot that is not logged yet, the current one included. Returns the step to go to:
 * the next one still to do, or undefined when nothing is left.
 */
export function skipSlot(steps: Step[], index: number, slot: string, done: Record<string, true>): { steps: Step[]; next?: number } {
  const skipped = (s: Step) => s.kind === 'work' && s.slot === slot && !done[s.id];
  const kept = normalizeRests(steps.filter((s) => !skipped(s)));
  const after = steps.slice(index).find((s) => s.kind === 'work' && !skipped(s) && !done[s.id]);
  const at = after ? kept.findIndex((s) => s.id === after.id) : -1;
  return { steps: kept, next: at >= 0 ? at : undefined };
}

/** Drop the remaining sets of a slot after `fromIndex` (for "2–3 sets" ranges or bailing on an exercise). */
export function dropRemainingSets(steps: Step[], fromIndex: number, slot: string): Step[] {
  const kept = steps.filter((s, i) => i <= fromIndex || s.kind !== 'work' || s.slot !== slot);
  return normalizeRests(kept);
}

/** Point the rest-pause finisher's mini-sets at another exercise. */
export function swapRestPause(steps: Step[], p: Prescription): Step[] {
  return steps.map((s) =>
    s.kind === 'work' && s.restPause
      ? { ...s, id: `rp:${p.key}#${s.restPause.mini}`, slot: p.key, exerciseId: p.exerciseId, name: p.name, notes: p.notes, hint: p.hint }
      : s,
  );
}

/** Slots that belong to an optional block (finisher) of their template. */
export function isOptionalSlot(slot: string): boolean {
  const t = getTemplate(templateOfKey(slot));
  return t.variants.some((v) => v.blocks.some((b) => (b.kind === 'pair' || b.kind === 'rest-pause') && b.optional && b.exercises.some((e) => e.key === slot)));
}

/** Drop every finisher step after `fromIndex` (skip-finisher mid-session). */
export function dropOptionalSteps(steps: Step[], fromIndex: number): Step[] {
  return normalizeRests(steps.filter((s, i) => i <= fromIndex || s.kind !== 'work' || (!s.restPause && !isOptionalSlot(s.slot))));
}

export function remainingSetsOf(steps: Step[], fromIndex: number, slot: string): number {
  return steps.filter((s, i) => i > fromIndex && s.kind === 'work' && s.slot === slot).length;
}

export function nextWorkStep(steps: Step[], fromIndex: number): WorkStep | IntervalStep | undefined {
  for (let i = fromIndex + 1; i < steps.length; i++) {
    const s = steps[i];
    if (s.kind === 'work' || s.kind === 'interval') return s;
  }
  return undefined;
}

/** Program tempo: explosive up, ~2 s down. */
export const TEMPO_SEC_PER_REP = 3;
/** Getting into position, chalk, grabbing the bar. */
export const SET_SETUP_SEC = 15;
/** Switching legs on a per-side exercise. */
export const SIDE_SWITCH_SEC = 10;
/** Walking from one pair / block to the next (bar → dip station → bench). */
export const BLOCK_TRANSITION_SEC = 45;

/** Time for one work set from the reps it is planned at (target, else the top of the range) and the program tempo. */
export function estimateWorkSec(step: WorkStep, targetReps?: number): number {
  const reps = targetReps ?? step.reps.max;
  const lifting = reps * TEMPO_SEC_PER_REP;
  return SET_SETUP_SEC + (step.perSide ? lifting * 2 + SIDE_SWITCH_SEC : lifting);
}

export interface DurationOptions {
  /** Planned reps per set by slot (the session's suggestions); falls back to the top of the range. */
  targets?: Record<string, number[]>;
  /** Observed time for a work step (e.g. the athlete's own set durations today); undefined → estimate. */
  workSec?: (step: WorkStep) => number | undefined;
}

/**
 * Estimated length of a step list: warm-up and rest timers as written, interval phases, and each
 * work set at its planned reps × tempo plus setup, with a transition every time the block changes.
 */
export function estimateDurationSec(steps: Step[], opts: DurationOptions = {}): number {
  let sum = 0;
  let block: string | undefined;
  for (const s of steps) {
    switch (s.kind) {
      case 'warmup':
      case 'rest':
        sum += s.durationSec;
        break;
      case 'interval':
        sum += s.phases.reduce((a, p) => a + p.durationSec, 0);
        break;
      case 'work': {
        if (block !== undefined && s.blockTitle !== block) sum += BLOCK_TRANSITION_SEC;
        block = s.blockTitle;
        const idx = (s.restPause?.mini ?? s.setNumber) - 1;
        const target = s.restPause ? undefined : opts.targets?.[s.slot]?.[idx];
        sum += opts.workSec?.(s) ?? estimateWorkSec(s, target);
        break;
      }
    }
  }
  return sum;
}

function pick<T, K extends keyof T>(obj: T, ...keys: K[]): Pick<T, K> {
  const out = {} as Pick<T, K>;
  for (const k of keys) out[k] = obj[k];
  return out;
}
