import Dexie, { type Table } from 'dexie';
import { deleteEcg } from './ecg';
import type { ForceFormat, ForceLength, Movement } from '../data/force';
import type { ExerciseId, TemplateId } from '../data/types';
import type { CoachStepNote, RunnerState } from '../logic/runner';

/** A Claude answer kept with the session it was written for. */
export interface CoachStored<T> {
  data: T;
  model: string;
  at: number;
  fallback?: boolean;
}

/** Coach data attached to a session (all optional: sessions logged before the coach existed have none). */
export interface SessionCoachData {
  /** Rep targets per slot the session was run with. */
  targets?: Record<string, number[]>;
  brief?: CoachStored<unknown>;
  review?: CoachStored<unknown>;
  /** Rest-screen notes by work-step id. */
  notes?: Record<string, CoachStepNote>;
}

/* ---------- heart rate (Polar H10 or any BLE heart-rate strap) ---------- */

/** Per-session HR summary, computed when the session ends (src/hr/metrics.ts). */
export interface HrSummary {
  avg: number;
  max: number;
  min: number;
  /** Seconds in zones 1–5 (see `ZONE_BOUNDS` in `src/hr/metrics.ts`; computed with the bounds in force when the session ended). */
  zonesSec: number[];
  /** Banister TRIMP (HR reserve) when resting HR is known, else Edwards zone TRIMP. */
  trimp?: number;
  trimpMethod?: 'banister' | 'edwards';
  /** Keytel HR-based estimate; only an estimate for strength work. */
  kcal?: number;
  /** Mean 60 s heart-rate recovery after sets (bpm). */
  recoveryMean?: number;
  samples: number;
  /** Share of the session with a valid sample (0–1). */
  coverage: number;
  hrMax: number;
  hrRest?: number;
}

/** Pre-session readiness check: 60 s seated, resting HR and HRV (RMSSD from RR intervals). */
export interface Readiness {
  at: number;
  restingHr: number;
  rmssd: number;
  lnRmssd: number;
  score: 'go' | 'caution' | 'rest';
  reason: string;
  baseline?: { n: number; lnRmssd: number; lnRmssdSd: number; restingHr: number; restingHrSd: number };
}

export type Medal = 'gold' | 'silver' | 'bronze';

/**
 * The rowing game of a session (src/logic/rowgame.ts), frozen when the session ends so later changes
 * to the 2k pace or max HR do not move past scores.
 */
export interface RowGame {
  /** Rules version: 1 = a second counted only with every target on (raw readings); 2 = partial credit, smoothed readings. */
  v: 1 | 2;
  score: number;
  /** Seconds on target (v2: credited seconds — a second with 2 of 3 targets on counts 2/3), and seconds where at least one target could be judged. */
  onSec: number;
  judgedSec: number;
  maxMultiplier: number;
  /** One per medal-eligible block (work intervals, or the steady blocks of the Z2 workout). */
  medals: (Medal | null)[];
  /** Cumulative score every 10 s of rowing (the ghost for the next session). */
  curve: number[];
  /** Metres rowed every 10 s, when a console was connected. */
  distCurve?: number[];
  /** v2: per medal block, the on-target share per target and the main reason for lost time. */
  blocks?: BlockResult[];
}

/** One medal block of a rowing game: % on target overall and per target, and where the time was lost. */
export interface BlockResult {
  pct: number;
  hr?: number;
  spm?: number;
  pace?: number;
  worst?: 'hr-low' | 'hr-high' | 'spm-low' | 'spm-high' | 'pace-slow' | 'pace-fast';
  worstSec?: number;
}

/** Per-session rower summary, computed when the session ends (src/logic/rowing.ts). */
export interface RowerSummary {
  distanceM: number;
  strokes?: number;
  /** Mean pace over the samples that had one, seconds per 500 m. */
  avgPaceSec?: number;
  avgSpm?: number;
  avgWatts?: number;
  maxWatts?: number;
  kcal?: number;
  samples: number;
  coverage: number;
}

/** Recording from a Bluetooth (FTMS) rowing machine, one sample per second (-1 where the console sent nothing). */
export interface SessionRower {
  startedAt: number;
  deviceName?: string;
  spm: number[];
  paceSec: number[];
  watts: number[];
  /** Cumulative distance reported by the console, metres. */
  distanceM: number[];
  strokes?: number;
  summary?: RowerSummary;
}

export interface SessionHr {
  /** Timestamp of bpm[0]; one sample per second, -1 where the strap had no reading. */
  startedAt: number;
  bpm: number[];
  /** RR intervals in ms, artifact-filtered, in order (not aligned to bpm). */
  rr?: number[];
  summary?: HrSummary;
  readiness?: Readiness;
  deviceName?: string;
}

export interface SetHr {
  start?: number;
  end?: number;
  max?: number;
  mean?: number;
  /** HR drop 60 s after the set ended (bpm). */
  recovery60?: number;
}

export interface SessionFlags {
  badDay: boolean;
  deload: boolean;
  finisher: boolean;
}

/** Why sets were left out: no time (neutral) or form / fatigue (counts as "too hard"). */
export type SkipReason = 'time' | 'form';

/** What a Force session was built as, kept apart from what was logged (absent on every other session). */
export interface ForceSession {
  length: ForceLength;
  /** Working sets planned per movement. */
  planned: Partial<Record<Movement, number>>;
  /** Composed from what was left of the week, with the reasons shown to the athlete. */
  why?: string[];
  /** Sets left out on purpose. */
  skipped?: Partial<Record<Movement, SkipReason>>;
  /** A step up was proposed: taken, or the setting was kept. */
  raise?: Partial<Record<Movement, 'accepted' | 'declined'>>;
  /** One easy set per leg: the first two single-leg RDL sessions. */
  rdlIntro?: boolean;
  bodyweightKg?: number;
}

/** The Force plan of one week (Monday to Sunday, local time). */
export interface ForceWeek {
  format: ForceFormat;
  /** Weekday per session, Monday = 0. */
  days: number[];
  /** Sessions skipped on purpose (indexes into `days`). */
  skipped?: number[];
  /** Reduced week: one set per movement at 3–4 RIR. */
  reduced?: boolean;
}

export interface SessionRecord {
  id?: number;
  templateId: TemplateId;
  variantId: string;
  startedAt: number;
  endedAt?: number;
  flags: SessionFlags;
  notes?: string;
  /**
   * Distance / split for rowing sessions; `phaseStartedAt` is when the interval timer started (for
   * per-phase HR), `pauses` the pauses taken after that (absent: none, or an older session).
   */
  rowing?: { distanceM?: number; avgSplit?: string; phaseStartedAt?: number; pauses?: { at: number; ms: number }[]; game?: RowGame };
  coach?: SessionCoachData;
  /** Heart-rate recording, when a strap was connected. */
  hr?: SessionHr;
  /** Rowing-machine recording, when a console was connected. */
  rower?: SessionRower;
  /** Force plan sessions only. */
  force?: ForceSession;
}

export interface SetRecord {
  /** `${sessionId}:${stepId}` */
  id: string;
  sessionId: number;
  templateId: TemplateId;
  /** Prescription slot key, e.g. "A.pullup". */
  slot: string;
  exerciseId: ExerciseId;
  variationId?: string;
  setNumber: number;
  /** For per-side exercises, reps is the lower of left/right. */
  reps: number;
  repsLeft?: number;
  repsRight?: number;
  loadKg?: number;
  assistance?: string;
  rir?: number;
  durationSec?: number;
  completedAt: number;
  badDay?: boolean;
  deload?: boolean;
  hr?: SetHr;
  /** Form broke down on this set (Force). */
  formBreak?: boolean;
  /** How the single-leg RDL load was carried (Force). */
  carry?: 'held' | 'backpack';
}

export interface Settings {
  bodyweightKg?: number;
  pullupMax: number;
  pullupStage: number;
  /** Selected variation per slot key. */
  variations: Record<string, string>;
  /** Working load per slot key (kg). */
  loads: Record<string, number>;
  lastDeloadAt?: number;
  /** Overrides rest seconds scale: 1 = as written. */
  restScale: number;
  /** Smallest weight jump available (kg); used for steppers and load progression. */
  loadStep: number;
  /* Heart-rate strap profile (all optional). */
  birthYear?: number;
  sex?: 'male' | 'female';
  /** Max HR: measured (highest seen while wearing the strap) or set by hand; else estimated from age. */
  hrMax?: number;
  /** Resting HR: from the readiness checks, or set by hand. */
  hrRest?: number;
  /** 60 s seated readiness check before the warm-up when the strap is on (default on). */
  readinessCheck?: boolean;
  /** Rest timer turns green only once HR has come down (default off). */
  hrGuidedRest?: boolean;
  /** Save the strap's raw ECG during sessions (Polar H10; default off). Kept out of the backup: see `src/db/ecg.ts`. */
  ecgRecord?: boolean;
  /** Name of the strap last paired, to reconnect without the picker. */
  strapName?: string;
  /** 2000 m test pace, seconds per 500 m; gives the rowing workouts their pace targets. */
  pace2kSec?: number;
  /** Name of the rowing-machine console last paired, to reconnect without the picker. */
  rowerName?: string;
  /** Start the interval timer on the first stroke when the console is connected (default on). */
  rowerAutoStart?: boolean;
  /** Sound cues on the rowing screen (default on). */
  rowingSound?: boolean;
  /** Click at every catch of the stroke-rate pacer (default off). */
  rowingPacerBeat?: boolean;
  /** Go full screen when a session starts (default on). */
  sessionFullscreen?: boolean;
  /** Free-text notes for the coach ("sick last week"), oldest first; Claude reads them, the rules do not. */
  coachNotes?: CoachNote[];
  /** Strength plan followed on Today; absent = the original program. */
  program?: 'standard' | 'force';
  /** Force plan per week, keyed by the local date of its Monday (YYYY-MM-DD). A week without one follows the latest before it. */
  forceWeeks?: Record<string, ForceWeek>;
  /** Smallest weight steps for Force: upper body and legs (kg). */
  forceStepUpper?: number;
  forceStepLegs?: number;
}

export interface CoachNote {
  /** When it was written; also its id. */
  at: number;
  text: string;
}

export const DEFAULT_SETTINGS: Settings = {
  pullupMax: 5,
  pullupStage: 0,
  variations: {},
  loads: {},
  restScale: 1,
  loadStep: 2.5,
};

interface KV {
  key: string;
  value: unknown;
}

class WorkoutDB extends Dexie {
  sessions!: Table<SessionRecord, number>;
  sets!: Table<SetRecord, string>;
  kv!: Table<KV, string>;

  constructor(name = 'workout') {
    super(name);
    this.version(1).stores({
      sessions: '++id, templateId, startedAt, endedAt',
      sets: 'id, sessionId, slot, exerciseId, completedAt',
      kv: 'key',
    });
  }
}

export const db = new WorkoutDB();

export async function getSettings(): Promise<Settings> {
  const row = await db.kv.get('settings');
  return { ...DEFAULT_SETTINGS, ...((row?.value as Partial<Settings>) ?? {}) };
}

export async function saveSettings(patch: Partial<Settings>): Promise<Settings> {
  const next = { ...(await getSettings()), ...patch };
  await db.kv.put({ key: 'settings', value: next });
  return next;
}

export async function getRunner(): Promise<RunnerState | undefined> {
  const row = await db.kv.get('runner');
  return row?.value as RunnerState | undefined;
}

export async function saveRunner(state: RunnerState | undefined) {
  if (state) await db.kv.put({ key: 'runner', value: state });
  else await db.kv.delete('runner');
}

/** Marks the profile the calorie backfill last ran with. Device-local: never exported, dropped on import. */
export const KCAL_BACKFILL_KEY = 'hr:kcal-backfill';

/** kv rows that belong to the coach (API key, caches, usage): never exported in backups, kept on import. */
export function isCoachKey(key: string): boolean {
  return key === 'coach' || key.startsWith('coach:');
}

export async function requestPersistence() {
  try {
    if (navigator.storage?.persist && !(await navigator.storage.persisted())) {
      await navigator.storage.persist();
    }
  } catch {
    /* not supported */
  }
}

export async function deleteSession(id: number) {
  await db.transaction('rw', db.sessions, db.sets, async () => {
    await db.sets.where('sessionId').equals(id).delete();
    await db.sessions.delete(id);
  });
  await deleteEcg(id).catch(() => undefined);
}
