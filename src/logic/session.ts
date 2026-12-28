import { FORCE_PRESCRIPTIONS, forceBlock, forceLengthOf, forceWarmup, isAdaptiveForce, isForceVariant, movementOf, type ForceTemplate, type Movement } from '../data/force';
import { getTemplate, getVariant, PULLUP_ROADMAP } from '../data/program';
import type { IntervalPhase, Prescription, TemplateId } from '../data/types';
import { db, getSettings, saveRunner, saveSettings, type ForceSession, type SessionFlags, type SessionRecord, type SetHr, type SetRecord, type Settings } from '../db/db';
import { ecgRecorder } from '../hr/ecg';
import { finalizeHr, recorder } from '../hr/recorder';
import { finalizeRower, rowerRecorder } from '../rower/recorder';
import { gameInputOf, gameSummary, scoreTimeline } from './rowgame';
import {
  applyStage,
  clampStage,
  estimatePullupMax,
  groupBySession,
  suggest,
  type SlotSession,
  type Suggestion,
} from './progression';
import { exposuresOf, planMovement, RDL_INTRO_SESSIONS, rdlIntroLeft, type Exposure, type ForceMode, type ForceSetting, type PushContext } from './force';
import { composeForce, weekView, type ComposedBlock } from './forceWeek';
import { createRunner, type LastTime, type RunnerState, type SlotPlan } from './runner';
import { buildSteps, plannedSets, type Step, type WorkStep } from './steps';

export interface SessionOptions {
  templateId: TemplateId;
  variantId: string;
  flags: SessionFlags;
  restPauseSlot?: string;
  /** Variations picked on the setup screen, by slot (override the remembered ones). */
  variations?: Record<string, string>;
  /** Force: do the pull-ups assisted (true) or strict (false) whatever the history says. */
  assisted?: boolean;
}

/** Prescriptions used by a template (with roadmap applied), keyed by slot. */
export function slotsOf(templateId: TemplateId, variantId: string | undefined, settings: Settings): Prescription[] {
  const variant = getVariant(getTemplate(templateId), variantId);
  return variant.blocks
    .flatMap((b) => (b.kind === 'pair' || b.kind === 'rest-pause' ? b.exercises : []))
    .map((p) => applyStage(p, settings));
}

export async function loadHistory(slots: string[]): Promise<Record<string, SlotSession[]>> {
  const [sets, sessions] = await Promise.all([db.sets.where('slot').anyOf(slots).toArray(), db.sessions.toArray()]);
  // Force logs share some slots but not their rep ranges: they have their own history (force.ts).
  const ended = new Set(sessions.filter((s) => s.endedAt && !isForceVariant(s.variantId)).map((s) => s.id));
  const out: Record<string, SlotSession[]> = {};
  for (const slot of slots) {
    out[slot] = groupBySession(
      sets.filter((s) => s.slot === slot && ended.has(s.sessionId)),
      sessions,
    );
  }
  return out;
}

export interface Preparation {
  steps: Step[];
  suggestions: Record<string, Suggestion>;
  plans: Record<string, SlotPlan>;
  lastTime: Record<string, LastTime>;
  prescriptions: Prescription[];
  settings: Settings;
  /** Force sessions only: what the session is built as. */
  force?: ForceSession;
}

/** The last setting a movement had in the original program, when Force has it too: a starting point, not a result. */
export function originalSetting(movement: Movement, sets: SetRecord[], forceSessions: Set<number>): ForceSetting | undefined {
  const own = sets.filter((s) => !s.slot.includes('.rp-') && movementOf(s.slot) === movement && !s.slot.endsWith('.apullup') && !forceSessions.has(s.sessionId));
  if (!own.length) return undefined;
  const last = own.reduce((a, b) => (b.completedAt > a.completedAt ? b : a));
  // Session A carries the pull-up load; the micro session was always bodyweight.
  const loaded = movement === 'pullup' ? own.filter((s) => s.loadKg !== undefined).sort((a, b) => b.completedAt - a.completedAt)[0] : last;
  const p = FORCE_PRESCRIPTIONS[`A.${movement}`];
  if (p.variations && !p.variations.some((v) => v.id === last.variationId)) return undefined;
  return { assisted: false, variationId: p.variations ? last.variationId : undefined, loadKg: loaded?.loadKg };
}

/** Pure core of a Force preparation: which blocks, at which settings, with which targets. */
export function buildForceSession(opts: SessionOptions, data: { sessions: SessionRecord[]; sets: SetRecord[]; settings: Settings; now: number }): Preparation {
  const { sessions, sets, settings, now } = data;
  const template = opts.templateId as ForceTemplate;
  const length = forceLengthOf(opts.variantId);
  const mode: ForceMode = opts.flags.deload ? 'reduced' : opts.flags.badDay ? 'bad-day' : 'normal';
  const view = weekView(settings, sessions, sets, now);
  const composed = isAdaptiveForce(opts.variantId) ? composeForce(view, sets, length) : undefined;
  const blocks: ComposedBlock[] =
    composed?.blocks ??
    getVariant(getTemplate(template), opts.variantId).blocks.flatMap((b) =>
      b.kind === 'pair' ? [{ title: b.title, restSec: b.restSec, items: b.exercises.map((p) => ({ movement: movementOf(p.key)!, sets: p.sets.max })) }] : [],
    );

  const exposures = exposuresOf(sets, sessions);
  const forceIds = new Set(sessions.filter((s) => isForceVariant(s.variantId)).map((s) => s.id!));
  const introLeft = rdlIntroLeft(exposures);
  const suggestions: Preparation['suggestions'] = {};
  const plans: Preparation['plans'] = {};
  const lastTime: Preparation['lastTime'] = {};
  const prescriptions: Prescription[] = [];
  const planned: ForceSession['planned'] = {};
  let pushes = 0;
  let rdlIntro = false;
  const built = blocks.map((b) => {
    const exercises = b.items.map(({ movement, sets: full }) => {
      const intro = movement === 'rdl' && introLeft > 0 ? ((RDL_INTRO_SESSIONS + 1 - introLeft) as 1 | 2) : undefined;
      if (intro) rdlIntro = true;
      // Reductions never add up to less than one set.
      const count = mode === 'reduced' || intro ? 1 : full;
      const context: PushContext | undefined = movement === 'dip' || movement === 'pike' ? (pushes++ ? 'after' : 'first') : undefined;
      const slots = [`.${movement}`, ...(movement === 'pullup' ? ['.apullup'] : [])];
      const variationId = Object.entries(opts.variations ?? {}).find(([k]) => slots.some((x) => k.endsWith(x)) && (movement !== 'pullup' || opts.assisted === undefined || k.endsWith('.apullup') === opts.assisted))?.[1];
      const plan = planMovement({
        template,
        movement,
        sets: count,
        context,
        exposures,
        settings,
        mode,
        intro,
        original: originalSetting(movement, sets, forceIds),
        chosen: { assisted: movement === 'pullup' ? opts.assisted : undefined, variationId },
      });
      planned[movement] = count;
      prescriptions.push(plan.rx);
      suggestions[plan.rx.key] = plan.suggestion;
      plans[plan.rx.key] = plan.suggestion.plan;
      if (plan.basis) lastTime[plan.rx.key] = lastTimeOfExposure(plan.basis);
      return plan.rx;
    });
    return forceBlock(b.title, b.restSec, exercises);
  });
  const steps = built.length
    ? buildSteps(getTemplate(template), opts.variantId, {
        // Sets and RIR are already in the prescriptions.
        finisher: true,
        deload: false,
        badDay: false,
        restScale: settings.restScale,
        blocks: [forceWarmup(length, built), ...built],
        transitions: true,
      })
    : [];
  return { steps, suggestions, plans, lastTime, prescriptions, settings, force: { length, planned, ...(composed ? { why: composed.why } : {}), ...(rdlIntro ? { rdlIntro } : {}) } };
}

function lastTimeOfExposure(e: Exposure): LastTime {
  return { at: e.at, reps: e.sets.map((s) => s.reps), loadKg: e.setting.loadKg, variationId: e.setting.variationId };
}

export async function prepareSession(opts: SessionOptions): Promise<Preparation> {
  if (isForceVariant(opts.variantId)) {
    const [sessions, sets, settings] = await Promise.all([db.sessions.toArray(), db.sets.toArray(), getSettings()]);
    return buildForceSession(opts, { sessions, sets, settings, now: Date.now() });
  }
  const stored = await getSettings();
  const settings = opts.variations ? { ...stored, variations: { ...stored.variations, ...opts.variations } } : stored;
  const template = getTemplate(opts.templateId);
  const steps = buildSteps(template, opts.variantId, {
    ...opts.flags,
    restPauseSlot: opts.restPauseSlot,
    restScale: settings.restScale,
    override: (p) => applyStage(p, settings),
  });
  const prescriptions = slotsOf(opts.templateId, opts.variantId, settings);
  const history = await loadHistory(prescriptions.map((p) => p.key));
  const suggestions: Record<string, Suggestion> = {};
  const plans: Record<string, SlotPlan> = {};
  const lastTime: Record<string, LastTime> = {};
  for (const p of prescriptions) {
    const planned = steps.filter((s) => s.kind === 'work' && s.slot === p.key).length || plannedSets(p, opts.flags);
    const s = suggest(p, planned, history[p.key] ?? [], settings, opts.flags);
    suggestions[p.key] = s;
    plans[p.key] = s.plan;
    // "Last time" is the session the targets were built from, so the two always agree.
    const slotHistory = history[p.key] ?? [];
    const last = slotHistory.find((h) => h.sessionId === s.basisSessionId) ?? slotHistory[0];
    if (last) lastTime[p.key] = lastTimeOf(last);
  }
  return { steps, suggestions, plans, lastTime, prescriptions, settings };
}

export function lastTimeOf(h: SlotSession): LastTime {
  return {
    at: h.at,
    reps: h.sets.map((x) => x.reps),
    loadKg: h.sets[0]?.loadKg,
    variationId: h.sets[0]?.variationId,
    flag: h.badDay ? 'bad-day' : h.deload ? 'deload' : undefined,
  };
}

export async function startSession(opts: SessionOptions, prep: Preparation): Promise<RunnerState> {
  const now = Date.now();
  const force = prep.force && { ...prep.force, ...raisesOf(prep) };
  const sessionId = await db.sessions.add({
    templateId: opts.templateId,
    variantId: opts.variantId,
    startedAt: now,
    flags: opts.flags,
    ...(force ? { force } : {}),
  });
  if (opts.flags.deload) await saveSettings({ lastDeloadAt: now });
  const runner = createRunner({
    sessionId,
    templateId: opts.templateId,
    variantId: opts.variantId,
    flags: opts.flags,
    steps: prep.steps,
    plans: prep.plans,
    suggestions: prep.suggestions,
    lastTime: prep.lastTime,
    ...(force ? { force, prescriptions: Object.fromEntries(prep.prescriptions.map((p) => [p.key, p])) } : {}),
    now,
  });
  await saveRunner(runner);
  await db.kv.delete('coach:next');
  return runner;
}

/** Which proposed steps up were taken: a declined one is not proposed again at the very next session. */
function raisesOf(prep: Preparation): Pick<ForceSession, 'raise'> {
  const raise: NonNullable<ForceSession['raise']> = {};
  for (const [slot, s] of Object.entries(prep.suggestions)) {
    const m = movementOf(slot);
    if (m && s.keep) raise[m] = s.kind === 'add-load' || s.kind === 'next-variation' ? 'accepted' : 'declined';
  }
  return Object.keys(raise).length ? { raise } : {};
}

export interface SetInput {
  reps: number;
  repsLeft?: number;
  repsRight?: number;
  loadKg?: number;
  rir?: number;
  durationSec?: number;
  hr?: SetHr;
  formBreak?: boolean;
}

export async function logSet(runner: RunnerState, step: WorkStep, input: SetInput): Promise<SetRecord> {
  const plan = runner.plans[step.slot] ?? {};
  const id = `${runner.sessionId}:${step.id}`;
  // Correcting a logged set keeps when and how it was done: the time spent on the correction is not the set's.
  const before = runner.done[step.id] ? await db.sets.get(id) : undefined;
  const record: SetRecord = {
    id,
    sessionId: runner.sessionId,
    templateId: runner.templateId,
    slot: step.slot,
    exerciseId: step.exerciseId,
    variationId: plan.variationId,
    setNumber: step.restPause ? step.restPause.mini : step.setNumber,
    ...input,
    ...(runner.force && plan.carry ? { carry: plan.carry } : {}),
    ...(runner.force && step.slot.endsWith('.apullup') ? { assistance: runner.prescriptions?.[step.slot]?.variations?.find((v) => v.id === plan.variationId)?.name } : {}),
    completedAt: Date.now(),
    badDay: runner.flags.badDay || undefined,
    deload: runner.flags.deload || undefined,
  };
  if (before) {
    record.completedAt = before.completedAt;
    record.durationSec = before.durationSec;
    if (before.hr) record.hr = before.hr;
    else delete record.hr;
  }
  await db.sets.put(record);

  // Remember variation / load choices for next time.
  const settings = await getSettings();
  const patch: Partial<Settings> = {};
  // Force reads its settings back from the logged sets; the remembered ones stay those of the original program.
  if (!runner.force && plan.variationId && settings.variations[step.slot] !== plan.variationId) {
    patch.variations = { ...settings.variations, [step.slot]: plan.variationId };
  }
  if (!runner.force && input.loadKg !== undefined && settings.loads[step.slot] !== input.loadKg) {
    patch.loads = { ...settings.loads, [step.slot]: input.loadKg };
  }
  const est = estimatePullupMax(record);
  if (est !== undefined && est > settings.pullupMax && !runner.flags.badDay) patch.pullupMax = est;
  if (Object.keys(patch).length) await saveSettings(patch);
  return record;
}

export async function finishSession(runner: RunnerState, extra: { notes?: string; rowing?: SessionRecord['rowing'] } = {}) {
  const current = await db.sessions.get(runner.sessionId);
  const targets = Object.fromEntries(Object.entries(runner.suggestions).map(([slot, s]) => [slot, s.repsTarget]));
  const coach = { ...current?.coach, targets, ...(runner.coach?.notes && Object.keys(runner.coach.notes).length ? { notes: runner.coach.notes } : {}) };
  await db.sessions.update(runner.sessionId, { endedAt: Date.now(), flags: runner.flags, coach, ...(runner.force ? { force: runner.force } : {}), ...extra });
  await saveRunner(undefined);
  // Saved in the background: the raw ECG never holds up the end of a session.
  if (ecgRecorder.sessionId === runner.sessionId) void ecgRecorder.stop();
  await finalizeHr(runner.sessionId);
  await finalizeRower(runner.sessionId);
  const interval = runner.steps.find((s) => s.kind === 'interval');
  await finalizeRowGame(runner.sessionId, interval?.kind === 'interval' ? interval.phases : undefined);
}

/** Freeze the rowing game into the session (after the recordings are final). Safe without any recording. */
export async function finalizeRowGame(sessionId: number, rowedPhases?: IntervalPhase[]): Promise<void> {
  const session = await db.sessions.get(sessionId);
  if (!session?.rowing) return;
  const input = gameInputOf(session, await getSettings(), rowedPhases);
  const game = input ? gameSummary(scoreTimeline(input), input.phases) : undefined;
  if (game) await db.sessions.update(sessionId, { rowing: { ...session.rowing, game } });
}

/** Mid-session protocol switch (bad day / finisher off): the session record follows the runner. */
export async function setSessionFlags(sessionId: number, flags: Partial<SessionFlags>) {
  const s = await db.sessions.get(sessionId);
  if (s) await db.sessions.update(sessionId, { flags: { ...s.flags, ...flags } });
}

export async function abandonSession(runner: RunnerState) {
  if (recorder.sessionId === runner.sessionId) await recorder.stop();
  if (rowerRecorder.sessionId === runner.sessionId) await rowerRecorder.stop();
  await db.transaction('rw', db.sessions, db.sets, async () => {
    await db.sets.where('sessionId').equals(runner.sessionId).delete();
    await db.sessions.delete(runner.sessionId);
  });
  await saveRunner(undefined);
  void ecgRecorder.discard(runner.sessionId);
}

export async function advanceStage(to: number) {
  const settings = await getSettings();
  const stage = PULLUP_ROADMAP[clampStage(to)];
  const patch: Partial<Settings> = { pullupStage: clampStage(to) };
  if (stage.addKg) {
    patch.loads = { ...settings.loads, 'A.pullup': (settings.loads['A.pullup'] ?? 0) + stage.addKg };
  }
  await saveSettings(patch);
}

/** Slot of the most recently logged rest-pause finisher among `slots`, ignoring one session. */
export async function lastRestPauseSlot(slots: string[], excludeSessionId?: number): Promise<string | undefined> {
  const sets = await db.sets.where('slot').anyOf(slots).toArray();
  let latest: SetRecord | undefined;
  for (const s of sets) {
    if (s.sessionId !== excludeSessionId && (!latest || s.completedAt > latest.completedAt)) latest = s;
  }
  return latest?.slot;
}

/** Force: the next plan of each movement a session trained, in the same push order and with the same number of sets. */
async function forceNextTime(session: SessionRecord) {
  const [sessions, sets, settings] = await Promise.all([db.sessions.toArray(), db.sets.toArray(), getSettings()]);
  const exposures = exposuresOf(sets, sessions);
  const introLeft = rdlIntroLeft(exposures);
  const template = session.templateId as ForceTemplate;
  return exposures
    .filter((e) => e.sessionId === session.id)
    .sort((a, b) => a.sets[0].completedAt - b.sets[0].completedAt)
    .map((e) => {
      const intro = e.movement === 'rdl' && introLeft > 0 ? ((RDL_INTRO_SESSIONS + 1 - introLeft) as 1 | 2) : undefined;
      const full = e.movement === 'rollout' ? 1 : 2;
      const { rx, suggestion } = planMovement({
        template,
        movement: e.movement,
        sets: intro ? 1 : e.normal && !e.intro ? e.planned : full,
        context: e.context,
        exposures,
        settings,
        mode: 'normal',
        intro,
      });
      return { prescription: rx, suggestion };
    });
}

/** Suggestions for the next time each slot of a session is trained. */
export async function nextTimeSuggestions(templateId: TemplateId, variantId?: string, session?: SessionRecord) {
  if (session && isForceVariant(variantId)) return forceNextTime(session);
  const settings = await getSettings();
  const prescriptions = slotsOf(templateId, variantId, settings);
  const history = await loadHistory(prescriptions.map((p) => p.key));
  return prescriptions
    .filter((p) => !p.key.includes('.rp-'))
    .map((p) => ({ prescription: p, suggestion: suggest(p, plannedSets(p, { deload: false }), history[p.key] ?? [], settings, { badDay: false, deload: false }) }));
}
