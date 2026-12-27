/**
 * Force progression (Programme Force spec, §7). The history is kept per movement — not per slot — with its
 * setting (assistance / bodyweight / load, variation, how the load is carried) and, for dips and pike push-ups,
 * whether another push came first. It is read back from the logged sets, so both week formats share it and the
 * original program's remembered loads are never touched.
 */
import {
  FORCE_EASY_RIR,
  FORCE_PRESCRIPTIONS,
  FORCE_RIR,
  forceRx,
  isForceVariant,
  MOVEMENT_NAMES,
  MOVEMENTS,
  movementOf,
  type ForceTemplate,
  type Movement,
} from '../data/force';
import type { Prescription, Range } from '../data/types';
import type { SessionRecord, SetRecord, Settings, SkipReason } from '../db/db';
import { chainOf, isLoadable, variationOf, type Suggestion } from './progression';
import type { SlotPlan } from './runner';

const DAY = 24 * 3600 * 1000;

/** Whether the movement is the first push of its session or comes after the other one. */
export type PushContext = 'first' | 'after';

export interface ForceSetting extends SlotPlan {
  /** Assisted pull-ups; the kind of help is the variation. Never a negative load. */
  assisted: boolean;
}

/** All sets of one movement in one Force session. */
export interface Exposure {
  sessionId: number;
  at: number;
  movement: Movement;
  /** Dips and pike push-ups only. */
  context?: PushContext;
  /** Setting of the last set (the one to carry on from when it changed mid-session). */
  setting: ForceSetting;
  /** The sets done at that setting. */
  sets: SetRecord[];
  /** Working sets the session had planned. */
  planned: number;
  targets?: number[];
  /** False for bad days and reduced weeks: they never move the progression or replace the reference. */
  normal: boolean;
  /** One of the two easy single-leg RDL sessions. */
  intro: boolean;
  skipped?: SkipReason;
  raise?: 'accepted' | 'declined';
}

const isPush = (m: Movement) => m === 'dip' || m === 'pike';

function settingOf(s: SetRecord): ForceSetting {
  return {
    assisted: s.slot.endsWith('.apullup'),
    variationId: s.variationId,
    loadKg: s.loadKg,
    ...(s.carry ? { carry: s.carry } : {}),
  };
}

export function sameSetting(a: ForceSetting, b: ForceSetting): boolean {
  return a.assisted === b.assisted && a.variationId === b.variationId && (a.loadKg ?? 0) === (b.loadKg ?? 0) && (a.carry ?? 'held') === (b.carry ?? 'held');
}

/** A per-leg set with one leg not done is incomplete: neither volume nor a result. */
export function isIncompleteSet(s: Pick<SetRecord, 'reps' | 'repsLeft' | 'repsRight'>): boolean {
  return s.repsLeft !== undefined || s.repsRight !== undefined ? !(s.repsLeft && s.repsRight) : false;
}

/** Every movement of every finished Force session, newest first. */
export function exposuresOf(sets: SetRecord[], sessions: SessionRecord[]): Exposure[] {
  const bySession = new Map<number, SetRecord[]>();
  for (const s of sets) {
    const list = bySession.get(s.sessionId);
    if (list) list.push(s);
    else bySession.set(s.sessionId, [s]);
  }
  const out: Exposure[] = [];
  for (const session of sessions) {
    if (!session.endedAt || !isForceVariant(session.variantId)) continue;
    const own = [...(bySession.get(session.id!) ?? [])].sort((a, b) => a.completedAt - b.completedAt);
    const firstPush = own.map((s) => movementOf(s.slot)).find((m) => m && isPush(m));
    for (const movement of MOVEMENTS) {
      const mine = own.filter((s) => movementOf(s.slot) === movement).sort((a, b) => a.setNumber - b.setNumber);
      if (!mine.length) continue;
      const last = mine[mine.length - 1];
      const setting = settingOf(last);
      out.push({
        sessionId: session.id!,
        at: session.startedAt,
        movement,
        context: isPush(movement) ? (firstPush === movement ? 'first' : 'after') : undefined,
        setting,
        sets: mine.filter((s) => sameSetting(settingOf(s), setting)),
        planned: session.force?.planned[movement] ?? mine.length,
        targets: session.coach?.targets?.[last.slot],
        normal: !session.flags.badDay && !session.flags.deload,
        intro: movement === 'rdl' && !!session.force?.rdlIntro,
        skipped: session.force?.skipped?.[movement],
        raise: session.force?.raise?.[movement],
      });
    }
  }
  return out.sort((a, b) => b.at - a.at);
}

/** Sessions in which the single-leg RDL was really done; the first two stay at one easy set per leg. */
export const RDL_INTRO_SESSIONS = 2;
export function rdlIntroLeft(exposures: Exposure[]): number {
  return Math.max(0, RDL_INTRO_SESSIONS - exposures.filter((e) => e.movement === 'rdl' && e.sets.some((s) => !isIncompleteSet(s))).length);
}

export type ExposureResult = 'hard' | 'unknown' | 'success' | 'easy' | 'steady';

/** What an exposure says, in the order of the spec: too hard, incomplete, a success, room to spare, or steady. */
export function classify(e: Pick<Exposure, 'sets' | 'planned' | 'skipped'>, reps: Range): ExposureResult {
  const complete = e.sets.filter((s) => !isIncompleteSet(s));
  if (e.skipped === 'form' || complete.some((s) => (s.rir !== undefined && s.rir <= 1) || s.formBreak || s.reps < reps.min)) return 'hard';
  if (complete.length < e.planned || e.skipped || complete.some((s) => s.rir === undefined)) return 'unknown';
  if (complete.every((s) => s.reps >= reps.max)) return 'success';
  if (complete.every((s) => s.rir! >= 3)) return 'easy';
  return 'steady';
}

const repsRange = (m: Movement): Range => FORCE_PRESCRIPTIONS[`A.${m}`].reps;

/**
 * Consecutive successes at the current setting, newest first. An incomplete or unknown exposure is skipped over
 * (neither success nor failure). A step up that was turned down restarts the count at that session, so it is
 * offered once and not at every session after.
 */
export function successStreak(newestFirst: Exposure[]): number {
  let n = 0;
  const setting = newestFirst[0]?.setting;
  for (const e of newestFirst) {
    if (!setting || !sameSetting(e.setting, setting) || e.intro) break;
    const r = classify(e, repsRange(e.movement));
    if (r === 'success') n++;
    else if (r !== 'unknown') break;
    if (e.raise === 'declined') break;
  }
  return n;
}

/* ---------- settings ---------- */

const LEGS: Movement[] = ['bss', 'rdl'];

/** Smallest weight step for a movement: the one set for Force, else ≤ 1 kg (upper body) or ≤ 2.5 kg (legs). */
export function forceStep(m: Movement, settings: Pick<Settings, 'loadStep' | 'forceStepUpper' | 'forceStepLegs'>): number {
  return LEGS.includes(m) ? settings.forceStepLegs ?? Math.min(2.5, settings.loadStep || 2.5) : settings.forceStepUpper ?? Math.min(1, settings.loadStep || 1);
}

const kg = (n: number) => Math.round(n * 100) / 100;
const rxOf = (m: Movement, assisted: boolean) => FORCE_PRESCRIPTIONS[`A.${assisted ? 'apullup' : m}`];

/** One notch harder: more load, the next variation, less assistance. Undefined at the end of the road. */
export function harder(m: Movement, s: ForceSetting, step: number): ForceSetting | undefined {
  const p = rxOf(m, s.assisted);
  if (isLoadable(p, s.variationId)) return { ...s, loadKg: kg((s.loadKg ?? 0) + step) };
  const chain = chainOf(p);
  const next = chain[chain.findIndex((v) => v.id === s.variationId) + 1];
  if (next) return { ...s, variationId: next.id, loadKg: next.loadable ? (m === 'rdl' ? step : 0) : undefined };
  return s.assisted ? { assisted: false, loadKg: 0 } : undefined;
}

/** One notch easier; strict pull-ups without load go to a band, keeping the number of sets. */
export function easier(m: Movement, s: ForceSetting, step: number, assistId = 'band-light'): ForceSetting | undefined {
  const p = rxOf(m, s.assisted);
  if ((s.loadKg ?? 0) > 0) {
    const left = kg(Math.max(0, s.loadKg! - step));
    if (left > 0 || m !== 'rdl') return { ...s, loadKg: left };
  }
  if (m === 'pullup' && !s.assisted) return { assisted: true, variationId: assistId };
  if (variationOf(p, s.variationId)?.alt) return { ...s, variationId: p.defaultVariation };
  const chain = chainOf(p);
  const prev = chain[chain.findIndex((v) => v.id === s.variationId) - 1];
  return prev ? { ...s, variationId: prev.id, loadKg: prev.loadable ? 0 : undefined } : undefined;
}

export function settingText(m: Movement, s: ForceSetting): string {
  const p = rxOf(m, s.assisted);
  const v = chainOf(p).length > 1 ? variationOf(p, s.variationId)?.name : undefined;
  const load = isLoadable(p, s.variationId) ? (s.loadKg ? `${m === 'pullup' || m === 'dip' ? '+' : ''}${s.loadKg} kg` : m === 'pullup' || m === 'dip' ? 'bodyweight' : 'no load') : undefined;
  return [v, load].filter(Boolean).join(', ');
}

/* ---------- the plan of one movement ---------- */

export type ForceMode = 'normal' | 'bad-day' | 'reduced';

export interface PlanInput {
  template: ForceTemplate;
  movement: Movement;
  /** Working sets for this session, reductions included. */
  sets: number;
  context?: PushContext;
  exposures: Exposure[];
  settings: Settings;
  mode: ForceMode;
  /** An introductory single-leg RDL session (number 1 or 2). */
  intro?: 1 | 2;
  /** Last setting of this movement in the original program, as a starting point. */
  original?: ForceSetting;
  /** Picked by hand on the setup screen. */
  chosen?: { assisted?: boolean; variationId?: string };
}

export interface MovementPlan {
  rx: Prescription;
  suggestion: Suggestion;
  basis?: Exposure;
}

export function planMovement(input: PlanInput): MovementPlan {
  const { template, movement: m, sets, context, exposures, settings, mode, intro, original, chosen } = input;
  const step = forceStep(m, settings);
  const range = repsRange(m);
  const fill = (n: number) => Array.from({ length: sets }, () => n);
  const clamp = (n: number) => Math.max(range.min, Math.min(range.max, n));
  const ofMovement = exposures.filter((e) => e.movement === m && e.normal && (chosen?.assisted === undefined || e.setting.assisted === chosen.assisted));
  const inContext = ofMovement.filter((e) => e.context === context);
  const ref = inContext[0];
  const rir = mode !== 'normal' || intro ? FORCE_EASY_RIR : FORCE_RIR;

  const result = (kind: Suggestion['kind'], setting: ForceSetting, repsTarget: number[], message: string, extra: Partial<Suggestion> = {}): MovementPlan => {
    const picked = chosen?.variationId;
    const base = rxOf(m, setting.assisted);
    if (picked && picked !== (setting.variationId ?? base.defaultVariation) && variationOf(base, picked)) {
      // Another variation picked by hand: back to the setting that was kept, or a fresh start at the bottom.
      const kept = extra.keep?.plan.variationId === picked ? extra.keep : undefined;
      const loadable = variationOf(base, picked)?.loadable;
      const past = ofMovement.find((e) => e.setting.variationId === picked);
      setting = kept ? { ...setting, ...kept.plan } : { ...setting, variationId: picked, loadKg: loadable ? past?.setting.loadKg ?? 0 : undefined };
      repsTarget = kept ? kept.repsTarget : fill(range.min);
      message = kept ? 'Keeping the current variation.' : `Your pick: start at the bottom of the range (${range.min}).`;
      kind = kept ? 'hold' : 'changed';
      extra = kept ? { keep: kept } : {};
    }
    const { assisted, ...plan } = setting;
    const rx = forceRx(template, assisted ? 'apullup' : m, sets, { rir });
    return {
      rx,
      basis: ref,
      suggestion: { slot: rx.key, kind, plan: { ...plan, loadKg: isLoadable(rx, plan.variationId) ? plan.loadKg ?? 0 : undefined }, repsTarget, message, basisSessionId: ref?.sessionId, ...extra },
    };
  };
  const introText = intro ? `Learning the movement (${intro} of ${RDL_INTRO_SESSIONS}): one light set per leg at 3–4 RIR. ` : '';

  if (!ref) {
    // Never done in this context: the closest known setting, made easier when it comes from a fresh push.
    const other = ofMovement[0];
    if (other) {
      const fresher = other.context === 'first' && context === 'after';
      const s = fresher ? easier(m, other.setting, step) ?? other.setting : other.setting;
      const where = context === 'after' ? 'after another push' : 'as the first push';
      return result('first', s, fill(range.min), `First time ${where}: ${fresher ? 'starting a notch easier' : 'starting from your usual setting'}. Check that it leaves 2–3 RIR.`);
    }
    const p = rxOf(m, !!chosen?.assisted);
    const usable = original && (chosen?.assisted === undefined || original.assisted === chosen.assisted) ? original : undefined;
    const s = usable ?? { assisted: !!chosen?.assisted, variationId: p.defaultVariation, loadKg: isLoadable(p, p.defaultVariation) ? 0 : undefined };
    const from = usable ? `Starting from your last log (${settingText(m, usable)}). Check that it leaves` : isLoadable(p, s.variationId) ? 'First time: pick a load that leaves' : 'First time: pick a setting that leaves';
    return result('first', s, fill(range.min), `${introText}${from} ${intro ? '3–4' : '2–3'} RIR.`);
  }

  const complete = ref.sets.filter((s) => !isIncompleteSet(s));
  const done = complete.map((s) => clamp(s.reps));
  const verdict = classify(ref, range);
  // An incomplete session keeps its targets; otherwise carry on from the reps done.
  const from = verdict === 'unknown' && ref.targets?.length ? ref.targets : done;
  // More sets than last time: the extra ones start at the minimum. Fewer: keep the first ones.
  const base = Array.from({ length: sets }, (_, i) => clamp(from[i] ?? range.min));
  const text = base.join('-');

  if (mode === 'reduced') return result('deload', ref.setting, base.map((r) => clamp(r - 1)), 'Reduced week: one set at 3–4 RIR, same setting.');
  if (mode === 'bad-day') return result('bad-day', ref.setting, base.map((r) => clamp(r - 1)), 'Hard day: 3–4 RIR, go lighter if you need to. It does not count for or against you.');
  if (intro) return result('hold', ref.setting, base, `${introText}Same setting as last time.`);

  if (verdict === 'hard') {
    const target = [...base];
    const tooHard = target.map((_, i) => {
      const s = complete[i];
      return !!s && ((s.rir !== undefined && s.rir <= 1) || !!s.formBreak || s.reps < range.min);
    });
    let lowered = false;
    target.forEach((r, i) => {
      if (tooHard[i] && r > range.min) {
        target[i] = r - 1;
        lowered = true;
      }
    });
    if (!lowered) {
      const i = target.findIndex((r) => r > range.min);
      if (i >= 0) {
        target[i]--;
        lowered = true;
      }
    }
    if (lowered) return result('hold', ref.setting, target, `Last time was too close to the limit: one rep less (${target.join('-')}), keeping 2–3 in reserve.`);
    const assistId = exposures.find((e) => e.setting.assisted)?.setting.variationId;
    const down = easier(m, ref.setting, step, assistId);
    if (down && chosen?.assisted !== undefined && down.assisted !== chosen.assisted) {
      return result('hold', ref.setting, fill(range.min), `Strict as you chose. Last time left less than 2 in reserve at ${range.min} reps: stop earlier, or switch to assisted.`);
    }
    if (down) return result('changed', down, fill(range.min), `Too hard at the bottom of the range: lighter this time (${settingText(m, down)}).`);
    return result('hold', ref.setting, fill(range.min), 'Already the easiest setting: shorten the range a little and stop with 2 in reserve.');
  }

  const streak = successStreak(inContext);
  if (streak >= 2) {
    const up = harder(m, ref.setting, step);
    if (!up) return result('hold', ref.setting, fill(range.max), 'Top of the range at the hardest setting: hold it, with a slower descent.');
    const { assisted: wasAssisted, ...keepPlan } = ref.setting;
    const swap = wasAssisted !== up.assisted;
    // Assistance kept by hand: same setting, and the step to strict counts as turned down.
    if (swap && chosen?.assisted) return result('hold', ref.setting, fill(range.max), 'Staying assisted, at the top of the range.', { keep: { plan: keepPlan, repsTarget: fill(range.max) } });
    return result(up.loadKg !== undefined && up.variationId === ref.setting.variationId && !swap ? 'add-load' : 'next-variation', up, fill(range.min), `Two sessions at the top with 2+ RIR: step up to ${settingText(m, up)}, back to ${range.min} reps. Keeping the current setting is fine too.`, {
      // Going from a band to strict changes the slot; turning that down is done with the assistance switch.
      ...(swap ? {} : { keep: { plan: keepPlan, repsTarget: fill(range.max) } }),
    });
  }
  if (verdict === 'success') return result('hold', ref.setting, base, `Top of the range with room to spare. Once more at this setting and it steps up.`);
  if (verdict === 'unknown') return result('hold', ref.setting, base, 'Last time was incomplete or missing an RIR, so nothing changes.');
  if (sets !== ref.planned) return result('hold', ref.setting, base, sets > ref.planned ? `${sets} sets this time: same setting, the extra set starts at ${range.min}.` : `${sets} sets this time: same setting, first ${sets} targets kept.`);
  if (verdict === 'easy') {
    const i = base.findIndex((r) => r < range.max);
    const target = base.map((r, j) => (j === i ? r + 1 : r));
    return result('add-reps', ref.setting, target, `3+ RIR on every set: one more rep (${text} → ${target.join('-')})${LEGS.includes(m) ? ', on both legs' : ''}.`);
  }
  return result('hold', ref.setting, base, `Hold ${text} at 2–3 RIR. Add a rep only if there is clearly room today.`);
}

/* ---------- stalls, fatigue, six-week review ---------- */

/** Setting first, then load, then the reps of the first set (totals are not comparable between 2 and 3 sets). */
function scoreOf(e: Exposure): number {
  const chain = chainOf(rxOf(e.movement, e.setting.assisted));
  const rank = e.movement === 'pullup' && !e.setting.assisted ? 99 : Math.max(0, chain.findIndex((v) => v.id === e.setting.variationId));
  return rank * 1e6 + (e.setting.loadKg ?? 0) * 1e3 + (e.sets[0]?.reps ?? 0);
}

export function exposureName(e: Pick<Exposure, 'movement' | 'context'>): string {
  return `${MOVEMENT_NAMES[e.movement]}${e.context === 'after' ? ' (second push)' : ''}`;
}

function groups(exposures: Exposure[]): Exposure[][] {
  const map = new Map<string, Exposure[]>();
  for (const e of exposures) {
    if (!e.normal || e.intro) continue;
    const key = `${e.movement}:${e.context ?? ''}`;
    if (!map.has(key)) map.set(key, []);
    map.get(key)!.push(e);
  }
  return [...map.values()];
}

export interface ForceStall {
  movement: Movement;
  context?: PushContext;
  name: string;
  weeks: number;
}

/** Movements without progress for three weeks or more (at least two sessions since the best one). */
export function forceStalls(exposures: Exposure[]): ForceStall[] {
  const out: ForceStall[] = [];
  for (const list of groups(exposures)) {
    const chrono = [...list].reverse();
    let best = -1;
    let bestAt = 0;
    let since = 0;
    for (const e of chrono) {
      const s = scoreOf(e);
      if (s > best) {
        best = s;
        bestAt = e.at;
        since = 0;
      } else since++;
    }
    const weeks = Math.floor((list[0].at - bestAt) / (7 * DAY));
    if (since >= 2 && weeks >= 3) out.push({ movement: list[0].movement, context: list[0].context, name: exposureName(list[0]), weeks });
  }
  return out;
}

/** Two sessions in a row with several movements too hard: general fatigue rather than one stalled lift. */
export function forceFatigue(exposures: Exposure[]): boolean {
  const ids = [...new Set(exposures.filter((e) => e.normal).map((e) => e.sessionId))].slice(0, 2);
  // A reduced week or a hard day since then already answers it.
  if (ids.length < 2 || exposures[0]?.sessionId !== ids[0]) return false;
  return ids.every((id) => exposures.filter((e) => e.sessionId === id && classify(e, repsRange(e.movement)) === 'hard').length >= 2);
}

export interface ReviewRow {
  name: string;
  from: string;
  to: string;
  /** Same variation / assistance and RIR within 1: the two can be compared. */
  comparable: boolean;
  change: string;
}

export interface ForceReview {
  since: number;
  weeks: number;
  /** Every six weeks. */
  due: boolean;
  rows: ReviewRow[];
}

/** First sets then and now, per movement and context, across both formats. */
export function forceReview(exposures: Exposure[], now: number): ForceReview | undefined {
  if (!exposures.length) return undefined;
  const since = exposures[exposures.length - 1].at;
  const weeks = Math.floor((now - since) / (7 * DAY));
  const rows: ReviewRow[] = [];
  for (const list of groups(exposures)) {
    const usable = list.filter((e) => e.sets.length && !isIncompleteSet(e.sets[0]) && e.sets[0].rir !== undefined);
    if (usable.length < 2) continue;
    const a = usable[usable.length - 1];
    const b = usable[0];
    const show = (e: Exposure) => `${[settingText(e.movement, e.setting), `${e.sets[0].reps} reps`].filter(Boolean).join(' · ')} at ${e.sets[0].rir} RIR`;
    const comparable = a.setting.assisted === b.setting.assisted && a.setting.variationId === b.setting.variationId && (a.setting.carry ?? 'held') === (b.setting.carry ?? 'held') && Math.abs(a.sets[0].rir! - b.sets[0].rir!) <= 1;
    const dKg = kg((b.setting.loadKg ?? 0) - (a.setting.loadKg ?? 0));
    const dReps = b.sets[0].reps - a.sets[0].reps;
    const signed = (n: number, unit: string) => `${n > 0 ? '+' : ''}${n} ${unit}`;
    const change = !comparable ? 'Not directly comparable' : [dKg ? signed(dKg, 'kg') : '', dReps ? signed(dReps, Math.abs(dReps) === 1 ? 'rep' : 'reps') : ''].filter(Boolean).join(', ') || 'Same';
    rows.push({ name: exposureName(b), from: show(a), to: show(b), comparable, change });
  }
  return { since, weeks, due: weeks >= 6 && weeks % 6 === 0, rows };
}
