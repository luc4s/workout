/** Rowing workout targets: cadence, heart rate, effort and pace per phase, and per-phase HR after the fact. */
import type { IntervalPhase, Span } from '../data/types';
import type { RowerSummary, SessionRecord, SessionRower, Settings } from '../db/db';
import { hrMaxOf, statsBetween } from '../hr/metrics';

export function spanText(s: Span | undefined): string | undefined {
  if (s === undefined) return undefined;
  return typeof s === 'number' ? `${s}` : s[0] === s[1] ? `${s[0]}` : `${s[0]}–${s[1]}`;
}

/** Seconds per 500 m → "m:ss". */
export function fmtPace(sec: number): string {
  const total = Math.round(sec);
  const m = Math.floor(total / 60);
  const s = total - m * 60;
  return `${m}:${s.toString().padStart(2, '0')}`;
}

/** "2:05" / "2.05" / "125" → seconds per 500 m, or undefined when it is not a plausible split. */
export function parsePace(text: string): number | undefined {
  const t = text.trim().replace(',', '.');
  const m = /^(\d{1,2})[:.](\d{1,2})$/.exec(t);
  const sec = m ? Number(m[1]) * 60 + Number(m[2]) : /^\d{2,3}$/.test(t) ? Number(t) : undefined;
  return sec !== undefined && sec >= 60 && sec <= 240 ? sec : undefined;
}

export interface HrTarget {
  min?: number;
  max?: number;
}

/** HR target in bpm: the phase's % band, else the old intensity rule (hard ≥ 85 %, steady 70–80 %, easy ≤ 70 %). */
export function hrTargetBpm(phase: Pick<IntervalPhase, 'intensity' | 'hrPct'>, hrMax: number): HrTarget {
  if (phase.hrPct) {
    const [lo, hi] = phase.hrPct;
    return { ...(lo > 0 ? { min: Math.round((hrMax * lo) / 100) } : {}), ...(hi < 100 ? { max: Math.round((hrMax * hi) / 100) } : {}) };
  }
  if (phase.intensity === 'hard') return { min: Math.round(hrMax * 0.85) };
  if (phase.intensity === 'steady') return { min: Math.round(hrMax * 0.7), max: Math.round(hrMax * 0.8) };
  return { max: Math.round(hrMax * 0.7) };
}

export function hrTargetText(t: HrTarget): string {
  if (t.min !== undefined && t.max !== undefined) return `${t.min}–${t.max}`;
  if (t.min !== undefined) return `≥ ${t.min}`;
  if (t.max !== undefined) return `≤ ${t.max}`;
  return '—';
}

export type HrVerdict = 'on' | 'low' | 'high' | 'lag';

/** Live HR against the phase target; during the HR lag of a hard interval the reading is informative only. */
export function hrVerdict(bpm: number, target: HrTarget, phaseElapsedSec: number, lagSec?: number): HrVerdict {
  if (target.min !== undefined && bpm < target.min) return lagSec !== undefined && phaseElapsedSec < lagSec ? 'lag' : 'low';
  if (target.max !== undefined && bpm > target.max) return 'high';
  return 'on';
}

export interface PhaseTargets {
  spm?: string;
  hrPct?: string;
  hrBpm: HrTarget;
  /** False when the workout gives this phase no HR target (accelerations and their recoveries). */
  hasHr: boolean;
  rpe?: string;
  /** "+12–18 s → 2:05–2:11", or just the offset when no 2k pace is set. */
  pace?: string;
  /** The two halves of `pace`: "+12–18 s" and, with a 2k pace, "2:05–2:11". */
  paceOffset?: string;
  paceSplit?: string;
  lagSec?: number;
  hint?: string;
}

export function phaseTargets(phase: IntervalPhase, settings: Pick<Settings, 'hrMax' | 'birthYear' | 'pace2kSec'>): PhaseTargets {
  // Phases of the current workouts carry `kind`; one without `hrPct` has no HR target in the spec.
  // Legacy phases (no `kind`) keep the intensity rule.
  const out: PhaseTargets = { hrBpm: hrTargetBpm(phase, hrMaxOf(settings)), hasHr: !!phase.hrPct || !phase.kind };
  out.spm = spanText(phase.spm);
  if (phase.hrPct) {
    const [lo, hi] = phase.hrPct;
    out.hrPct = lo > 0 ? `${lo}–${hi} %` : `≤ ${hi} %`;
  }
  out.rpe = spanText(phase.rpe);
  if (phase.paceOffset2k) {
    const [lo, hi] = phase.paceOffset2k;
    const offset = `+${lo}–${hi} s`;
    out.paceOffset = offset;
    if (settings.pace2kSec) out.paceSplit = `${fmtPace(settings.pace2kSec + lo)}–${fmtPace(settings.pace2kSec + hi)}`;
    out.pace = out.paceSplit ? `${offset} → ${out.paceSplit}` : offset;
  }
  out.lagSec = phase.hrLagSec;
  out.hint = phase.hint;
  return out;
}

/** The work intervals of a workout (the phases that count as "hard interval x of y"). */
export function isWorkPhase(p: Pick<IntervalPhase, 'intensity' | 'kind'>): boolean {
  return p.kind ? p.kind === 'work' : p.intensity === 'hard';
}

export interface PhaseHr {
  label: string;
  mean?: number;
  max?: number;
  target: HrTarget;
  verdict?: HrVerdict;
}

/** Mean / max HR per phase of a finished rowing session, against each phase's target. Needs the strap and the phase start time. */
/**
 * Maps seconds of rowing (the timer's clock, pauses excluded) to wall-clock time, the clock the HR and
 * rower recordings use. Pauses are wall-clock starts and lengths, taken after `startedAt`.
 */
export function wallClock(startedAt: number, pauses: { at: number; ms: number }[] = []): (activeSec: number) => number {
  const sorted = [...pauses].sort((a, b) => a.at - b.at);
  return (activeSec) => {
    let wall = startedAt + activeSec * 1000;
    for (const p of sorted) {
      if (p.at <= wall) wall += p.ms;
      else break;
    }
    return wall;
  };
}

export function phaseHrReport(session: Pick<SessionRecord, 'hr' | 'rowing'>, phases: IntervalPhase[], settings: Pick<Settings, 'hrMax' | 'birthYear'> = {}): PhaseHr[] {
  const hr = session.hr;
  const start = session.rowing?.phaseStartedAt;
  if (!hr || !start) return [];
  const wall = wallClock(start, session.rowing?.pauses);
  const hrMax = hr.summary?.hrMax ?? hrMaxOf(settings);
  const out: PhaseHr[] = [];
  let t = 0;
  for (const p of phases) {
    const target = hrTargetBpm(p, hrMax);
    // Skip the HR lag of hard intervals so the mean reflects the steady part.
    const from = wall(t + Math.min(p.hrLagSec ?? 0, p.durationSec / 2));
    const st = statsBetween(hr, from, wall(t + p.durationSec));
    out.push({ label: p.label, mean: st.mean, max: st.max, target, verdict: st.mean !== undefined ? hrVerdict(st.mean, target, p.durationSec) : undefined });
    t += p.durationSec;
  }
  return out;
}

/* ---------- rowing machine (FTMS console) ---------- */

/** Mean of the valid (> 0) samples. */
function meanOf(xs: number[]): number | undefined {
  const v = xs.filter((x) => x > 0);
  return v.length ? Math.round((v.reduce((a, b) => a + b, 0) / v.length) * 10) / 10 : undefined;
}

/** Summary of a rower recording, or undefined when it holds too little to mean anything. */
export function rowerSummary(rec: Pick<SessionRower, 'spm' | 'paceSec' | 'watts' | 'distanceM' | 'strokes'>): RowerSummary | undefined {
  const n = Math.max(rec.spm.length, rec.paceSec.length, rec.watts.length, rec.distanceM.length);
  if (n < 30) return undefined;
  const distanceM = rowedMetres(rec.distanceM);
  const valid = new Set<number>();
  for (let i = 0; i < n; i++) if ((rec.spm[i] ?? -1) >= 0 || (rec.paceSec[i] ?? -1) >= 0 || (rec.watts[i] ?? -1) >= 0 || (rec.distanceM[i] ?? -1) >= 0) valid.add(i);
  const watts = rec.watts.filter((w) => w > 0);
  const avgSpm = meanOf(rec.spm);
  const avgPaceSec = meanOf(rec.paceSec);
  const avgWatts = meanOf(rec.watts);
  return {
    distanceM: Math.round(distanceM),
    strokes: rec.strokes,
    avgPaceSec: avgPaceSec === undefined ? undefined : Math.round(avgPaceSec),
    avgSpm: avgSpm === undefined ? undefined : Math.round(avgSpm * 10) / 10,
    avgWatts: avgWatts === undefined ? undefined : Math.round(avgWatts),
    maxWatts: watts.length ? Math.max(...watts) : undefined,
    samples: valid.size,
    coverage: Math.round((valid.size / n) * 100) / 100,
  };
}

/**
 * Metres rowed from the console's cumulative counter: the sum of forward steps between readings, so
 * metres already on the counter at the start are not counted and a counter reset mid-session (idle
 * consoles do this) is not a loss.
 */
export function rowedMetres(distanceM: number[]): number {
  let sum = 0;
  let prev: number | undefined;
  for (const d of distanceM) {
    if (d < 0) continue;
    if (prev !== undefined && d > prev) sum += d - prev;
    prev = d;
  }
  return sum;
}

export type RangeVerdict = 'on' | 'low' | 'high';

/** Slack around the stroke-rate band (spm): consoles report in 0.5 steps and no stroke lands exactly on 20. */
export const SPM_MARGIN = 1;
/** Slack around the split band (s / 500 m). */
export const PACE_MARGIN = 2;
/** Stroke rate and split are judged as their mean over the last seconds: a split jumps from stroke to stroke. */
export const SPM_SMOOTH_SEC = 6;
export const PACE_SMOOTH_SEC = 10;

/** The phase's stroke-rate band [low, high], without the margin. */
export function spmBand(phase: Pick<IntervalPhase, 'spm'>): [number, number] | undefined {
  if (phase.spm === undefined) return undefined;
  return typeof phase.spm === 'number' ? [phase.spm, phase.spm] : [phase.spm[0], phase.spm[1]];
}

/** The phase's split band [fastest, slowest] in s / 500 m (needs the 2k pace), without the margin. */
export function paceBand(phase: Pick<IntervalPhase, 'paceOffset2k'>, settings: Pick<Settings, 'pace2kSec'>): [number, number] | undefined {
  if (!phase.paceOffset2k || !settings.pace2kSec) return undefined;
  return [settings.pace2kSec + phase.paceOffset2k[0], settings.pace2kSec + phase.paceOffset2k[1]];
}

/** Stroke rate against the phase's span ± SPM_MARGIN (undefined when the phase has none). */
export function spmVerdict(spm: number, phase: Pick<IntervalPhase, 'spm'>): RangeVerdict | undefined {
  const band = spmBand(phase);
  if (!band) return undefined;
  return spm < band[0] - SPM_MARGIN ? 'low' : spm > band[1] + SPM_MARGIN ? 'high' : 'on';
}

/** Pace against the phase's split band ± PACE_MARGIN (needs the 2k pace); "low" = slower than the band, "high" = faster. */
export function paceVerdict(paceSec: number, phase: Pick<IntervalPhase, 'paceOffset2k'>, settings: Pick<Settings, 'pace2kSec'>): RangeVerdict | undefined {
  const band = paceBand(phase, settings);
  if (!band) return undefined;
  return paceSec > band[1] + PACE_MARGIN ? 'low' : paceSec < band[0] - PACE_MARGIN ? 'high' : 'on';
}

/** Mean of the valid samples in the `windowSec` seconds ending at index `i` (undefined when none). */
export function rollingMean(xs: number[], i: number, windowSec: number, valid: (v: number) => boolean): number | undefined {
  let sum = 0;
  let n = 0;
  for (let k = Math.max(0, i - windowSec + 1); k <= i && k < xs.length; k++) {
    const v = xs[k];
    if (v !== undefined && valid(v)) {
      sum += v;
      n++;
    }
  }
  return n ? sum / n : undefined;
}

export const validSpm = (v: number) => v >= 0;
export const validPace = (v: number) => v > 0;

/** Smoothed stroke rate and split of a recording at wall-clock `at` — what the game judges and the tiles show. */
export function smoothedRower(rec: Pick<SessionRower, 'startedAt' | 'spm' | 'paceSec'>, at: number): { spm?: number; paceSec?: number } {
  const i = Math.floor((at - rec.startedAt) / 1000);
  if (i < 0) return {};
  return { spm: rollingMean(rec.spm, i, SPM_SMOOTH_SEC, validSpm), paceSec: rollingMean(rec.paceSec, i, PACE_SMOOTH_SEC, validPace) };
}

export interface PhaseRower {
  label: string;
  spm?: number;
  paceSec?: number;
  watts?: number;
  distanceM?: number;
}

/** Mean cadence / split / power and distance per phase of a finished rowing session (after the HR lag of hard intervals). */
export function phaseRowerReport(session: Pick<SessionRecord, 'rower' | 'rowing'>, phases: IntervalPhase[]): PhaseRower[] {
  const rec = session.rower;
  const start = session.rowing?.phaseStartedAt;
  if (!rec || !start) return [];
  const idx = (ts: number) => Math.floor((ts - rec.startedAt) / 1000);
  const wall = wallClock(start, session.rowing?.pauses);
  const out: PhaseRower[] = [];
  let t = 0;
  for (const p of phases) {
    const a = Math.max(0, idx(wall(t)));
    const b = idx(wall(t + p.durationSec));
    const slice = (xs: number[]) => xs.slice(a, b + 1);
    const metres = rowedMetres(slice(rec.distanceM));
    out.push({
      label: p.label,
      spm: meanOf(slice(rec.spm)),
      paceSec: (() => {
        const m = meanOf(slice(rec.paceSec));
        return m === undefined ? undefined : Math.round(m);
      })(),
      watts: (() => {
        const m = meanOf(slice(rec.watts));
        return m === undefined ? undefined : Math.round(m);
      })(),
      distanceM: metres > 0 ? metres : undefined,
    });
    t += p.durationSec;
  }
  return out;
}

/** The doc's own check: if the last work interval is clearly slower than the first, the start was too fast. */
export function splitConsistency(work: PhaseRower[]): { firstSec: number; lastSec: number; deltaSec: number; verdict: 'even' | 'faded' | 'negative' } | undefined {
  const withPace = work.filter((p) => p.paceSec !== undefined);
  if (withPace.length < 2) return undefined;
  const firstSec = withPace[0].paceSec!;
  const lastSec = withPace[withPace.length - 1].paceSec!;
  const deltaSec = lastSec - firstSec;
  return { firstSec, lastSec, deltaSec, verdict: deltaSec > 3 ? 'faded' : deltaSec < -3 ? 'negative' : 'even' };
}

/* ---------- stroke-rate pacer ---------- */

/** The stroke rate the pacer beats for a phase: the middle of its band, to the half stroke (undefined without one). */
export function pacerSpm(phase: Pick<IntervalPhase, 'spm'>): number | undefined {
  const band = spmBand(phase);
  if (!band) return undefined;
  return Math.round(band[0] + band[1]) / 2;
}

/** One stroke at `spm`: the drive takes about a third of it (0.7–1.0 s), the recovery the rest. */
export function strokeTiming(spm: number): { periodMs: number; driveMs: number } {
  const periodMs = 60_000 / spm;
  return { periodMs, driveMs: Math.min(1000, Math.max(700, periodMs / 3)) };
}

/**
 * Where the pacer is `tMs` after a catch: `x` 0 at the catch, 1 at the finish (eased both ways),
 * whether it is in the drive, and the stroke number (a new one starts at every catch).
 */
export function pacerPosition(tMs: number, spm: number): { x: number; drive: boolean; stroke: number } {
  const { periodMs, driveMs } = strokeTiming(spm);
  const t = Math.max(0, tMs);
  const stroke = Math.floor(t / periodMs);
  const inStroke = t - stroke * periodMs;
  const ease = (u: number) => (1 - Math.cos(Math.PI * Math.min(1, Math.max(0, u)))) / 2;
  if (inStroke < driveMs) return { x: ease(inStroke / driveMs), drive: true, stroke };
  return { x: 1 - ease((inStroke - driveMs) / (periodMs - driveMs)), drive: false, stroke };
}
