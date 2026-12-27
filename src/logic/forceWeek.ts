/**
 * The Force week: which format, on which days, what is done, and what a 30 or 45 min session should hold now.
 * Weeks run Monday to Sunday in local time and nothing is carried from one to the next.
 */
import {
  FORCE_FORMATS,
  FORCE_PAIR1_REST,
  FORCE_PAIR_REST,
  FORCE_SINGLE_REST,
  isForceVariant,
  forceLengthOf,
  MOVEMENT_NAMES,
  MOVEMENTS,
  movementOf,
  WEEKLY_SETS,
  type ForceFormat,
  type ForceLength,
  type ForceTemplate,
  type Movement,
} from '../data/force';
import type { ForceWeek, SessionRecord, SetRecord, Settings } from '../db/db';
import { isIncompleteSet } from './force';
import { weekStart } from './schedule';

export const DAY_NAMES = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
export const DAY_SHORT = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

/** Local midnight `n` days later (daylight-saving safe). */
export function addDays(ts: number, n: number): number {
  const d = new Date(ts);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + n).getTime();
}

/** Whole local days from `a` to `b`. */
export function daysBetween(a: number, b: number): number {
  const day = (ts: number) => {
    const d = new Date(ts);
    return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86400000;
  };
  return Math.round(day(b) - day(a));
}

export function weekKey(ts: number): string {
  const d = new Date(weekStart(ts));
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

type Weeks = Pick<Settings, 'forceWeeks'>;

/** The plan of a week: its own, else the format and days of the latest one before it, else 3 × 30. */
export function resolveWeek(settings: Weeks, ts: number): ForceWeek {
  const weeks = settings.forceWeeks ?? {};
  const key = weekKey(ts);
  if (weeks[key]) return weeks[key];
  const before = Object.keys(weeks).filter((k) => k < key).sort().pop();
  if (before) return { format: weeks[before].format, days: [...weeks[before].days] };
  return { format: '3x30', days: [...FORCE_FORMATS['3x30'].days] };
}

const isStrength = (s: SessionRecord) => s.templateId !== 'row';

/** Strength sessions of the week, oldest first; `ended` leaves out the one in progress. */
export function strengthInWeek(sessions: SessionRecord[], ts: number, ended = true): SessionRecord[] {
  const ws = weekStart(ts);
  return sessions.filter((s) => isStrength(s) && (!ended || s.endedAt) && weekStart(s.startedAt) === ws).sort((a, b) => a.startedAt - b.startedAt);
}

/* ---------- planning ---------- */

export interface WeekChange {
  forceWeeks: Record<string, ForceWeek>;
  /** Monday of the week the choice applies to. */
  effective: number;
  /** The week had already started: the new format waits for the next one. */
  deferred: boolean;
}

/**
 * Plan a week. A new format only replaces the strength sessions of a week that has not started; once one is in
 * progress or logged it applies to the following week. Moving days is always allowed. Logs and rowing are untouched.
 */
export function planWeek(settings: Weeks, sessions: SessionRecord[], ts: number, next: { format: ForceFormat; days: number[] }): WeekChange {
  const current = resolveWeek(settings, ts);
  const deferred = next.format !== current.format && strengthInWeek(sessions, ts, false).length > 0;
  const effective = deferred ? addDays(weekStart(ts), 7) : weekStart(ts);
  const target = resolveWeek(settings, effective);
  const week: ForceWeek = { ...(target.format === next.format ? target : { reduced: target.reduced }), format: next.format, days: [...next.days] };
  if (!week.reduced) delete week.reduced;
  return { forceWeeks: { ...settings.forceWeeks, [weekKey(effective)]: week }, effective, deferred };
}

/** Change one thing about a week (skip a session, make it a reduced week). */
export function patchWeek(settings: Weeks, ts: number, patch: Partial<ForceWeek>): Record<string, ForceWeek> {
  return { ...settings.forceWeeks, [weekKey(ts)]: { ...resolveWeek(settings, ts), ...patch } };
}

export interface WeekEntry {
  index: number;
  template: ForceTemplate;
  length: ForceLength;
  /** Weekday, Monday = 0. */
  day: number;
  at: number;
  status: 'done' | 'skipped' | 'planned';
  /** The logged session, when done. */
  session?: SessionRecord;
}

export interface ForceWeekView {
  start: number;
  week: ForceWeek;
  entries: WeekEntry[];
  /** Strength sessions done this week, oldest first. */
  done: SessionRecord[];
  sets: Record<Movement, number>;
  remaining: Record<Movement, number>;
  doneSets: number;
  budget: number;
  leftSets: number;
}

/** Movements of the original program that train the same pattern, for mixed weeks. */
const EQUIVALENT: Record<string, Movement> = { pushup: 'dip', pistol: 'bss', hlr: 'rollout' };

/** Working sets of a session per movement. Eased-off sessions count as their normal share: there is nothing to make up. */
export function sessionSets(session: SessionRecord, sets: SetRecord[]): Record<Movement, number> {
  const out = Object.fromEntries(MOVEMENTS.map((m) => [m, 0])) as Record<Movement, number>;
  for (const s of sets) {
    if (s.sessionId !== session.id || isIncompleteSet(s) || s.reps < 1) continue;
    const m = movementOf(s.slot) ?? EQUIVALENT[s.slot.split('.')[1]];
    if (m) out[m]++;
  }
  for (const m of MOVEMENTS) {
    const eased = session.flags.deload || (m === 'rdl' && session.force?.rdlIntro);
    if (out[m] && eased) out[m] = Math.max(out[m], shareOf(m, isForceVariant(session.variantId) ? forceLengthOf(session.variantId) : 30));
  }
  return out;
}

/** Sets of a movement in one session: 2, one for the ab wheel, three pull-up sets in a 45. */
function shareOf(m: Movement, length: ForceLength): number {
  return m === 'rollout' ? 1 : m === 'pullup' && length === 45 ? 3 : 2;
}

export function weekView(settings: Weeks, sessions: SessionRecord[], sets: SetRecord[], ts: number): ForceWeekView {
  const start = weekStart(ts);
  const week = resolveWeek(settings, ts);
  const def = FORCE_FORMATS[week.format];
  const done = strengthInWeek(sessions, ts);
  const entries = def.sessions.map((template, index): WeekEntry => {
    const session = done.find((s) => s.templateId === template);
    const day = week.days[index] ?? def.days[index];
    return { index, template, length: def.length, day, at: addDays(start, day), status: session ? 'done' : week.skipped?.includes(index) ? 'skipped' : 'planned', session };
  });
  const total = Object.fromEntries(MOVEMENTS.map((m) => [m, 0])) as Record<Movement, number>;
  for (const s of done) {
    const own = sessionSets(s, sets);
    for (const m of MOVEMENTS) total[m] += own[m];
  }
  const remaining = Object.fromEntries(MOVEMENTS.map((m) => [m, Math.max(0, WEEKLY_SETS[m] - total[m])])) as Record<Movement, number>;
  const budget = MOVEMENTS.reduce((a, m) => a + WEEKLY_SETS[m], 0);
  const leftSets = MOVEMENTS.reduce((a, m) => a + remaining[m], 0);
  return { start, week, entries, done, sets: total, remaining, budget, leftSets, doneSets: budget - leftSets };
}

/** The next planned session of the week, in day order. */
export function nextEntry(view: ForceWeekView): WeekEntry | undefined {
  return view.entries.filter((e) => e.status === 'planned').sort((a, b) => a.day - b.day || a.index - b.index)[0];
}

/** The template a session logged now goes under: the next planned one, else one not used this week. */
export function templateForNow(view: ForceWeekView): ForceTemplate {
  const next = nextEntry(view);
  if (next) return next.template;
  const used = view.done.map((s) => s.templateId);
  return (['micro', 'B', 'A'] as ForceTemplate[]).find((t) => !used.includes(t)) ?? 'micro';
}

/**
 * The variant for a session of `length` minutes: the full written one as long as every strength session this week
 * was a full one of the same length, else the adaptive one built from what is left.
 */
export function forceVariantFor(view: ForceWeekView, template: ForceTemplate, length: ForceLength): string {
  const written = FORCE_FORMATS[length === 45 ? '2x45' : '3x30'].sessions.includes(template);
  const pure = view.done.every((s) => s.variantId === `force${length}-balanced` && s.templateId !== template);
  return `force${length}-${written && pure ? 'balanced' : 'adaptive'}`;
}

/* ---------- spacing ---------- */

export interface DayConflict {
  index: number;
  message: string;
  /** The closest free day that leaves a day without strength on both sides. */
  suggestDay?: number;
}

/** Planned sessions with no free day before or after them, looking across the neighbouring weeks. */
export function dayConflicts(settings: Weeks, sessions: SessionRecord[], ts: number, now: number, week: ForceWeek = resolveWeek(settings, ts)): DayConflict[] {
  const start = weekStart(ts);
  const occupied = (at: number, w: ForceWeek): { day: number; index?: number; done: boolean }[] => {
    const ws = weekStart(at);
    const offset = daysBetween(start, ws);
    const done = strengthInWeek(sessions, at, false);
    const pending = FORCE_FORMATS[w.format].sessions
      .map((t, index) => ({ t, index, day: w.days[index] }))
      .filter((e) => !w.skipped?.includes(e.index) && !done.some((s) => s.templateId === e.t) && addDays(ws, e.day) >= addDays(now, 0));
    return [...done.map((s) => ({ day: daysBetween(start, s.startedAt), done: true })), ...pending.map((e) => ({ day: offset + e.day, index: offset === 0 ? e.index : undefined, done: false }))];
  };
  const prev = addDays(start, -7);
  const next = addDays(start, 7);
  const all = [...occupied(prev, resolveWeek(settings, prev)), ...occupied(start, week), ...occupied(next, resolveWeek({ forceWeeks: { ...settings.forceWeeks, [weekKey(start)]: week } }, next))];
  const today = daysBetween(start, now);
  const name = (d: number) => (d < 0 ? `last ${DAY_NAMES[d + 7]}` : d > 6 ? `next ${DAY_NAMES[d - 7]}` : DAY_NAMES[d]);
  const out: DayConflict[] = [];
  for (const e of all) {
    if (e.index === undefined) continue;
    const others = all.filter((o) => o !== e);
    // Reported once per pair, on the later one, unless its neighbour cannot move.
    const clash = others.find((o) => Math.abs(o.day - e.day) < 2 && (o.done || o.index === undefined || o.day < e.day || (o.day === e.day && o.index < e.index!)));
    if (!clash) continue;
    const free = [0, 1, 2, 3, 4, 5, 6].filter((d) => d >= today && others.every((o) => Math.abs(o.day - d) >= 2)).sort((a, b) => Math.abs(a - e.day) - Math.abs(b - e.day));
    out.push({
      index: e.index,
      message: clash.day === e.day ? `Two strength sessions on ${name(e.day)}.` : `${name(e.day)} is right next to the session on ${name(clash.day)}: keep a day without strength between them.`,
      suggestDay: free[0],
    });
  }
  return out;
}

/* ---------- the adaptive session ---------- */

export interface ComposedBlock {
  title: string;
  restSec: number;
  items: { movement: Movement; sets: number }[];
}

export interface Composition {
  blocks: ComposedBlock[];
  /** Plain reasons, shown before the session and kept with it. */
  why: string[];
  sets: number;
}

const MAX_SETS: Record<ForceLength, number> = { 30: 10, 45: 14 };

/** "dips, rows and the ab wheel" */
function listText(items: string[]): string {
  return items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

/**
 * Build a session from what is left of the week's sets. Priority goes to the movement with the largest share of its
 * weekly sets still to do, then to the one done latest (so most tired) in the last session. The structure stays that of the
 * written sessions: a push with the pull-ups first, then a leg movement paired with an upper-body one.
 * Never more than the weekly count, never more than the usual sets per movement in one session.
 */
export function composeForce(view: ForceWeekView, sets: SetRecord[], length: ForceLength): Composition {
  const last = view.done[view.done.length - 1];
  const order: Movement[] = [];
  if (last) {
    for (const s of sets.filter((x) => x.sessionId === last.id).sort((a, b) => a.completedAt - b.completedAt)) {
      const m = movementOf(s.slot) ?? EQUIVALENT[s.slot.split('.')[1]];
      if (m && !order.includes(m)) order.push(m);
    }
  }
  const late = (m: Movement) => (order.includes(m) ? order.indexOf(m) : order.length + MOVEMENTS.length);
  const quota = (m: Movement) => Math.min(view.remaining[m], shareOf(m, length));
  const need = (m: Movement) => view.remaining[m] / WEEKLY_SETS[m];
  const ranked = (ms: Movement[]) => ms.filter((m) => quota(m) > 0).sort((a, b) => need(b) - need(a) || late(b) - late(a));

  const [push1, push2] = ranked(['dip', 'pike']);
  const [leg1, leg2] = ranked(['bss', 'rdl']);
  const pull: Movement[] = quota('pullup') ? ['pullup'] : [];
  // Fresh pike push-ups lead a 30, as in the written midweek session.
  const first: Movement[] = push1 === 'pike' && length === 30 ? ['pike', ...pull] : [...pull, ...(push1 ? [push1] : [])];
  let groups: Movement[][];
  if (length === 30) {
    const upper = ranked(['row', ...(push2 ? [push2] : [])]);
    const partner = leg1 ? upper[0] : undefined;
    const rest = ranked(MOVEMENTS.filter((m) => !first.includes(m) && m !== leg1 && m !== partner));
    groups = [first, [leg1, partner].filter((m): m is Movement => !!m)];
    let room = MAX_SETS[30] - groups.flat().reduce((a, m) => a + quota(m), 0);
    // Without a leg movement left there is room for a pair; otherwise one more movement.
    for (const m of leg1 ? rest.slice(0, 1) : rest.slice(0, 3)) {
      if (quota(m) > room) continue;
      groups.push([m]);
      room -= quota(m);
    }
  } else {
    const row: Movement[] = quota('row') ? ['row'] : [];
    const partner2 = row[0] ?? push2;
    const partner3 = row.length ? push2 : undefined;
    groups = [first, [leg1, partner2].filter((m): m is Movement => !!m), [leg2, partner3].filter((m): m is Movement => !!m), quota('rollout') ? ['rollout'] : []];
  }
  groups = groups.filter((g) => g.length);
  // Two movements left on their own share a block, so the rests are not wasted (never two leg movements; the wheel stays last).
  const [head, ...tail] = groups;
  const singles = tail.filter((g) => g.length === 1 && g[0] !== 'rollout').slice(0, 2);
  if (singles.length === 2 && !singles.every(([m]) => m === 'bss' || m === 'rdl')) {
    groups = [head, [singles[0][0], singles[1][0]], ...tail.filter((g) => !singles.includes(g))];
  }

  const blocks = groups.map((g, i): ComposedBlock => {
    // The movement with the extra set comes first and finishes alone.
    const items = g.map((movement) => ({ movement, sets: quota(movement) })).sort((a, b) => b.sets - a.sets);
    const heavy = items.some((x) => x.movement === 'pullup') || (i === 0 && items.some((x) => x.movement === 'dip' || x.movement === 'pike'));
    return { title: `Block ${i + 1}`, restSec: heavy ? FORCE_PAIR1_REST : items.length === 1 ? FORCE_SINGLE_REST : FORCE_PAIR_REST, items };
  });
  const planned = blocks.flatMap((b) => b.items);
  const total = planned.reduce((a, x) => a + x.sets, 0);

  const why: string[] = [];
  if (view.done.length) {
    const parts = view.done.map((s) => `${isForceVariant(s.variantId) ? `${forceLengthOf(s.variantId)} min` : 'original session'} on ${DAY_NAMES[(new Date(s.startedAt).getDay() + 6) % 7]}`);
    why.push(`${view.doneSets} of the week's ${view.budget} sets are done (${listText(parts)}).`);
  }
  const lower = (m: Movement) => (m === 'rdl' || m === 'bss' ? MOVEMENT_NAMES[m] : MOVEMENT_NAMES[m].toLowerCase());
  const missed = planned.filter((x) => last && !order.includes(x.movement)).map((x) => lower(x.movement));
  if (missed.length) why.push(`Not done last time, so in today: ${listText(missed)}.`);
  if (push1 && push2 && order.includes(push1) && order.includes(push2)) why.push(`${MOVEMENT_NAMES[push1]} get the fresh spot this time: ${lower(push2)} had it last time.`);
  const over = MOVEMENTS.filter((m) => order.length && view.remaining[m] === 0);
  if (over.length) why.push(`Weekly sets already done: ${listText(over.map(lower))}.`);
  const left = MOVEMENTS.map((m) => ({ m, n: view.remaining[m] - (planned.find((x) => x.movement === m)?.sets ?? 0) })).filter((x) => x.n > 0);
  if (left.length && planned.length) why.push(`Left for later this week: ${left.map((x) => `${lower(x.m)} ${x.n}`).join(', ')}.`);
  if (total > 0 && total < (length === 30 ? 8 : 12)) why.push(`Only ${total} ${total === 1 ? 'set is' : 'sets are'} left this week, so it is shorter than ${length} min.`);
  return { blocks, why, sets: total };
}
