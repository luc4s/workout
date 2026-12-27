import { PRESCRIPTIONS } from '../data/program';
import { FORCE_EASY_RIR, movementOf } from '../data/force';
import type { Prescription, TemplateId } from '../data/types';
import type { ForceSession, SessionFlags, SkipReason } from '../db/db';
import type { CoachSuggestion, SetFeedback } from './coach';
import { badDaySuggestion, type Suggestion } from './progression';
import { BAD_DAY_RIR, dropOptionalSteps, dropRemainingSets, skipSlot, swapRestPause, type Step, type WorkStep } from './steps';

export interface LastTime {
  at: number;
  reps: number[];
  loadKg?: number;
  variationId?: string;
  /** The session shown was a bad-day or deload session. */
  flag?: 'bad-day' | 'deload';
}

export interface SlotPlan {
  variationId?: string;
  loadKg?: number;
  assistance?: string;
  carry?: 'held' | 'backpack';
}

/** Coach feedback for one logged set: the instant rule verdict and, when it arrives, Claude's note. */
export interface CoachStepNote {
  rule?: SetFeedback;
  claude?: { note: string; cue?: string; suggestion?: CoachSuggestion; model: string; at: number; fallback?: boolean };
}

export interface RunnerCoach {
  notes: Record<string, CoachStepNote>;
  /** Step id at which bad-day mode was switched on mid-session. */
  badDaySince?: string;
  /** Ids of coach suggestions already applied this session. */
  accepted?: string[];
}

export interface RunnerState {
  sessionId: number;
  templateId: TemplateId;
  variantId: string;
  flags: SessionFlags;
  steps: Step[];
  index: number;
  startedAt: number;
  stepStartedAt: number;
  pausedAt?: number;
  pausedTotalMs: number;
  /** Seconds added/removed on the current rest step. */
  restExtraSec: number;
  /** Step ids that have a logged result. */
  done: Record<string, true>;
  /** Variation / load chosen for each slot during this session. */
  plans: Record<string, SlotPlan>;
  /** Ticked warm-up checklist items, keyed `${stepId}:${index}`. */
  checks: Record<string, boolean>;
  suggestions: Record<string, Suggestion>;
  lastTime: Record<string, LastTime>;
  /** Coach state (absent on runners saved before the coach existed). */
  coach?: RunnerCoach;
  /** Pauses since the current step was (re)started: wall-clock start and length (absent on older runners). */
  pauses?: { at: number; ms: number }[];
  /** Force sessions: this session's own prescriptions by slot (absent = the original program's). */
  prescriptions?: Record<string, Prescription>;
  /** Force sessions: how the session was built, and what was left out so far. */
  force?: ForceSession;
}

export type RunnerAction =
  | { type: 'next'; now: number }
  | { type: 'prev'; now: number }
  | { type: 'goto'; index: number; now: number }
  | { type: 'pause'; now: number }
  | { type: 'resume'; now: number }
  | { type: 'adjustRest'; deltaSec: number }
  | { type: 'complete'; stepId: string; now: number }
  | { type: 'dropRemaining'; slot: string; reason?: SkipReason }
  /** Leave out the current and remaining sets of a slot (Force). */
  | { type: 'skipSlot'; slot: string; reason: SkipReason; now: number }
  /** Do the sets still to come as another movement, same count (pull-ups ↔ assisted pull-ups, Force). */
  | { type: 'swapSlot'; from: string; to: Prescription; plan: SlotPlan; message: string }
  | { type: 'swapRestPause'; slot: string }
  | { type: 'plan'; slot: string; plan: SlotPlan }
  | { type: 'check'; key: string; value: boolean }
  | { type: 'restartStep'; now: number }
  | { type: 'coachNote'; stepId: string; note: Partial<CoachStepNote> }
  | { type: 'coachAccept'; id: string }
  /** Mid-session protocol switch: bad-day mode on, or finisher off. Deload cannot start mid-session. */
  | { type: 'setFlags'; flags: Partial<Pick<SessionFlags, 'badDay' | 'finisher'>>; now: number };

export function createRunner(init: {
  sessionId: number;
  templateId: TemplateId;
  variantId: string;
  flags: SessionFlags;
  steps: Step[];
  plans: Record<string, SlotPlan>;
  suggestions?: Record<string, Suggestion>;
  lastTime?: Record<string, LastTime>;
  prescriptions?: Record<string, Prescription>;
  force?: ForceSession;
  now: number;
}): RunnerState {
  return {
    suggestions: {},
    lastTime: {},
    ...init,
    index: 0,
    startedAt: init.now,
    stepStartedAt: init.now,
    pausedTotalMs: 0,
    restExtraSec: 0,
    done: {},
    checks: {},
  };
}

/**
 * Replace the step list, keeping the index valid: dropping the finisher from the rest just before
 * it also removes that (now trailing) rest, so the index lands on the last remaining step.
 */
function withSteps(state: RunnerState, steps: Step[]): RunnerState {
  if (steps === state.steps) return state;
  const index = Math.max(0, Math.min(steps.length - 1, state.index));
  return { ...state, steps, index };
}

/** Remember why sets were left out, so the progression neither rewards nor punishes a lack of time. */
function noteSkip(state: RunnerState, slot: string, reason?: SkipReason): RunnerState {
  const m = movementOf(slot);
  if (!state.force || !m || !reason) return state;
  return { ...state, force: { ...state.force, skipped: { ...state.force.skipped, [m]: reason } } };
}

function moveTo(state: RunnerState, index: number, now: number): RunnerState {
  const clamped = Math.max(0, Math.min(state.steps.length - 1, index));
  if (clamped === state.index) return state;
  return {
    ...state,
    index: clamped,
    stepStartedAt: now,
    restExtraSec: 0,
    ...(state.pausedAt !== undefined ? { pausedAt: now } : {}),
  };
}

export function runnerReducer(state: RunnerState, action: RunnerAction): RunnerState {
  switch (action.type) {
    case 'next':
      return moveTo(state, state.index + 1, action.now);
    case 'prev':
      return moveTo(state, state.index - 1, action.now);
    case 'goto':
      return moveTo(state, action.index, action.now);
    case 'pause':
      return state.pausedAt !== undefined ? state : { ...state, pausedAt: action.now };
    case 'resume': {
      if (state.pausedAt === undefined) return state;
      const pausedMs = action.now - state.pausedAt;
      return {
        ...state,
        pausedAt: undefined,
        stepStartedAt: state.stepStartedAt + pausedMs,
        pausedTotalMs: state.pausedTotalMs + pausedMs,
        pauses: [...(state.pauses ?? []), { at: state.pausedAt, ms: pausedMs }],
      };
    }
    case 'adjustRest':
      return { ...state, restExtraSec: state.restExtraSec + action.deltaSec };
    case 'complete': {
      const done = { ...state.done, [action.stepId]: true as const };
      const isCurrent = state.steps[state.index]?.id === action.stepId;
      const next = { ...state, done };
      return isCurrent && state.index < state.steps.length - 1 ? moveTo(next, state.index + 1, action.now) : next;
    }
    case 'dropRemaining':
      return withSteps(noteSkip(state, action.slot, action.reason), dropRemainingSets(state.steps, state.index, action.slot));
    case 'skipSlot': {
      const { steps, next } = skipSlot(state.steps, state.index, action.slot, state.done);
      if (steps.length === state.steps.length || !steps.length) return state;
      return {
        ...noteSkip(state, action.slot, action.reason),
        steps,
        index: next ?? steps.length - 1,
        stepStartedAt: action.now,
        restExtraSec: 0,
        ...(state.pausedAt !== undefined ? { pausedAt: action.now } : {}),
      };
    }
    case 'swapSlot': {
      const { from, to } = action;
      const move = (s: Step): s is WorkStep => s.kind === 'work' && s.slot === from && !state.done[s.id];
      if (from === to.key || !state.steps.some(move)) return state;
      const steps = state.steps.map((s) =>
        move(s) ? { ...s, id: `${to.key}#${s.setNumber}`, slot: to.key, exerciseId: to.exerciseId, name: to.name, notes: to.notes, hint: to.hint, reps: to.reps } : s,
      );
      const planned = state.steps.filter((s) => s.kind === 'work' && s.slot === from).length;
      return {
        ...state,
        steps,
        prescriptions: { ...state.prescriptions, [to.key]: to },
        plans: { ...state.plans, [to.key]: action.plan },
        suggestions: {
          ...state.suggestions,
          [to.key]: { slot: to.key, kind: 'changed', plan: action.plan, repsTarget: Array.from({ length: Math.max(planned, ...steps.filter((s) => s.kind === 'work' && s.slot === to.key).map((s) => (s as WorkStep).setNumber)) }, () => to.reps.min), message: action.message },
        },
      };
    }
    case 'swapRestPause': {
      // Only before the first mini-set is logged.
      const p = PRESCRIPTIONS[action.slot];
      if (!p || state.steps.some((s) => s.kind === 'work' && s.restPause && state.done[s.id])) return state;
      return withSteps(state, swapRestPause(state.steps, p));
    }
    case 'plan':
      return { ...state, plans: { ...state.plans, [action.slot]: { ...state.plans[action.slot], ...action.plan } } };
    case 'check':
      return { ...state, checks: { ...state.checks, [action.key]: action.value } };
    case 'restartStep':
      return { ...state, stepStartedAt: action.now, pausedAt: undefined, restExtraSec: 0, pauses: [] };
    case 'coachNote': {
      const notes = state.coach?.notes ?? {};
      return { ...state, coach: { ...state.coach, notes: { ...notes, [action.stepId]: { ...notes[action.stepId], ...action.note } } } };
    }
    case 'coachAccept': {
      const accepted = state.coach?.accepted ?? [];
      if (accepted.includes(action.id)) return state;
      return { ...state, coach: { notes: {}, ...state.coach, accepted: [...accepted, action.id] } };
    }
    case 'setFlags': {
      let next: RunnerState = { ...state, flags: { ...state.flags, ...action.flags } };
      if (action.flags.badDay && !state.flags.badDay) {
        const steps = state.steps.map((s) => (s.kind === 'work' && !s.restPause && !state.done[s.id] ? { ...s, rir: state.force ? FORCE_EASY_RIR : BAD_DAY_RIR } : s));
        const suggestions = { ...state.suggestions };
        for (const slot of Object.keys(suggestions)) {
          const first = steps.find((s): s is WorkStep => s.kind === 'work' && s.slot === slot && !s.restPause);
          if (!first || !steps.some((s) => s.kind === 'work' && s.slot === slot && !state.done[s.id])) continue;
          suggestions[slot] = badDaySuggestion(suggestions[slot], { reps: first.reps }, first.totalSets, state.lastTime[slot]?.reps);
        }
        next = { ...next, steps, suggestions, coach: { notes: {}, ...state.coach, badDaySince: state.steps[state.index]?.id } };
      }
      if (action.flags.finisher === false && state.flags.finisher) {
        next = withSteps(next, dropOptionalSteps(next.steps, state.index));
      }
      return next;
    }
  }
}

/** Milliseconds elapsed on the current step, excluding pauses. */
export function stepElapsedMs(state: RunnerState, now: number): number {
  return Math.max(0, (state.pausedAt ?? now) - state.stepStartedAt);
}

/** Milliseconds elapsed in the whole session, excluding pauses. */
export function sessionElapsedMs(state: RunnerState, now: number): number {
  const currentPause = state.pausedAt !== undefined ? now - state.pausedAt : 0;
  return Math.max(0, now - state.startedAt - state.pausedTotalMs - currentPause);
}

/** Seconds remaining on the current rest (negative when overtime). */
export function restRemainingSec(state: RunnerState, now: number): number {
  const step = state.steps[state.index];
  if (!step || (step.kind !== 'rest' && step.kind !== 'warmup')) return 0;
  const extra = step.kind === 'rest' ? state.restExtraSec : 0;
  return step.durationSec + extra - stepElapsedMs(state, now) / 1000;
}

export interface IntervalPosition {
  phaseIndex: number;
  phaseRemainingSec: number;
  totalRemainingSec: number;
  finished: boolean;
}

export function intervalPosition(phases: { durationSec: number }[], elapsedSec: number): IntervalPosition {
  const total = phases.reduce((a, p) => a + p.durationSec, 0);
  if (elapsedSec >= total) {
    return { phaseIndex: phases.length - 1, phaseRemainingSec: 0, totalRemainingSec: 0, finished: true };
  }
  let acc = 0;
  for (let i = 0; i < phases.length; i++) {
    acc += phases[i].durationSec;
    if (elapsedSec < acc) {
      return { phaseIndex: i, phaseRemainingSec: acc - elapsedSec, totalRemainingSec: total - elapsedSec, finished: false };
    }
  }
  return { phaseIndex: phases.length - 1, phaseRemainingSec: 0, totalRemainingSec: 0, finished: true };
}
