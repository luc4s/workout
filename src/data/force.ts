/**
 * The "Force" program (Programme Force spec): general strength in 90 min a week, as 3 × 30 or 2 × 45 min.
 * Pure data. Its slots share the A / B / M prefixes with the original program, with their own rep ranges:
 * use `prescriptionFor(slot, variantId)` (program.ts), never `PRESCRIPTIONS`, inside a Force session.
 */
import type { Block, PairBlock, Prescription, Range, SessionVariant, TemplateId, Variation } from './types';

export type ForceTemplate = Exclude<TemplateId, 'row'>;
export type ForceLength = 30 | 45;
export type ForceFormat = '3x30' | '2x45';
export type Movement = 'pullup' | 'dip' | 'bss' | 'row' | 'rollout' | 'pike' | 'rdl';

export const MOVEMENTS: Movement[] = ['pullup', 'dip', 'pike', 'bss', 'rdl', 'row', 'rollout'];

/** Weekly working sets per movement, the same in both formats (28 in all). */
export const WEEKLY_SETS: Record<Movement, number> = { pullup: 6, dip: 4, bss: 4, row: 4, rollout: 2, pike: 4, rdl: 4 };

export const MOVEMENT_NAMES: Record<Movement, string> = {
  pullup: 'Pull-ups',
  dip: 'Dips',
  bss: 'Bulgarian split squat',
  row: 'Inverted rows',
  rollout: 'Ab wheel',
  pike: 'Pike push-ups',
  rdl: 'Single-leg RDL',
};

export const FORCE_RIR: Range = { min: 2, max: 3 };
/** Bad day, reduced week and the first two single-leg RDL sessions. */
export const FORCE_EASY_RIR: Range = { min: 3, max: 4 };

export const FORCE_PREFIX: Record<ForceTemplate, string> = { A: 'A', micro: 'M', B: 'B' };

const ROW: Variation[] = [
  { id: 'incline', name: 'Row, high bar (easier angle)' },
  { id: 'flat', name: 'Row, body horizontal' },
  { id: 'feet-elevated', name: 'Feet-elevated row', loadable: true },
];
const ROLLOUT: Variation[] = [
  { id: 'wall-short', name: 'Rollout to wall (short range)' },
  { id: 'wall-long', name: 'Rollout to wall (longer range)' },
  { id: 'full-knees', name: 'Full rollout from knees' },
];
const PIKE: Variation[] = [
  { id: 'floor', name: 'Pike push-up' },
  { id: 'feet-low', name: 'Feet elevated (low box)' },
  { id: 'feet-high', name: 'Feet elevated (high box)' },
];
const RDL: Variation[] = [
  { id: 'supported-bodyweight', name: 'Supported, no load' },
  { id: 'supported-loaded', name: 'Supported, loaded', loadable: true },
  { id: 'free-loaded', name: 'Free-standing, loaded', loadable: true, alt: true },
];
/** Same ids as the original assisted pull-up slot. */
const ASSIST: Variation[] = [
  { id: 'band-heavy', name: 'Heavy band' },
  { id: 'foot-chair', name: 'Foot on chair' },
  { id: 'band-light', name: 'Light band' },
];

type Rx = Omit<Prescription, 'key' | 'sets' | 'rir'>;

const RX: Record<Movement | 'apullup', Rx> = {
  pullup: {
    exerciseId: 'pullup',
    name: 'Pull-up',
    reps: { min: 2, max: 4 },
    loadable: true,
    notes: 'No swing, chin over the bar. Add load as soon as 2–4 reps are solid with 2 in reserve.',
    hint: 'No swing, chin over the bar',
  },
  apullup: {
    exerciseId: 'assisted-pullup',
    name: 'Assisted pull-up',
    reps: { min: 2, max: 4 },
    assisted: true,
    notes: 'Replaces the pull-ups, same number of sets. Keep the help constant and the range full.',
    hint: 'Same help every rep, full range',
    variations: ASSIST,
    defaultVariation: 'band-light',
  },
  dip: {
    exerciseId: 'dip',
    name: 'Dip',
    reps: { min: 3, max: 5 },
    loadable: true,
    notes: 'Stable shoulders, comfortable depth.',
    hint: 'Stable shoulders, comfortable depth',
    variations: [{ id: 'bar', name: 'Parallel-bar dip', loadable: true }],
    defaultVariation: 'bar',
  },
  bss: {
    exerciseId: 'bulgarian-split-squat',
    name: 'Bulgarian split squat',
    reps: { min: 4, max: 6 },
    perSide: true,
    loadable: true,
    notes: 'Total load in kg. Weaker leg first, match the reps, then rest.',
    hint: 'Weaker leg first, match reps',
  },
  row: {
    exerciseId: 'inverted-row',
    name: 'Inverted row',
    reps: { min: 5, max: 8 },
    notes: 'Keep the body in one line.',
    hint: 'Keep the body in one line',
    variations: ROW,
    defaultVariation: 'incline',
  },
  rollout: {
    exerciseId: 'ab-wheel-rollout',
    name: 'Ab-wheel rollout',
    reps: { min: 5, max: 8 },
    notes: 'Stop before the low back arches. First thing to leave out when time is short.',
    hint: 'Stop before the back arches',
    variations: ROLLOUT,
    defaultVariation: 'wall-short',
  },
  pike: {
    exerciseId: 'pike-pushup',
    name: 'Pike push-up',
    reps: { min: 4, max: 6 },
    notes: 'Hips high, head slightly ahead of the hands. After dips, an easier variation is fine.',
    hint: 'Hips high, head ahead of the hands',
    variations: PIKE,
    defaultVariation: 'floor',
  },
  rdl: {
    exerciseId: 'single-leg-rdl',
    name: 'Single-leg RDL',
    reps: { min: 4, max: 6 },
    perSide: true,
    loadable: true,
    notes: 'Per leg, total external load. Push the hip back, soft knee. If grip limits the rows afterwards, load a fitted backpack instead.',
    hint: 'Push the hip back, soft knee',
    variations: RDL,
    defaultVariation: 'supported-loaded',
  },
};

/** The prescription of a movement in a Force session, on that session's slot (e.g. `M.pike`). */
export function forceRx(template: ForceTemplate, id: Movement | 'apullup', sets = 2, over: Partial<Prescription> = {}): Prescription {
  return { key: `${FORCE_PREFIX[template]}.${id}`, sets: { min: sets, max: sets }, rir: FORCE_RIR, ...RX[id], ...over };
}

const FORCE_TEMPLATES: ForceTemplate[] = ['A', 'micro', 'B'];

/** Every Force slot (all movements in all three sessions, plus assisted pull-ups), by key. */
export const FORCE_PRESCRIPTIONS: Record<string, Prescription> = Object.fromEntries(
  FORCE_TEMPLATES.flatMap((t) => [...MOVEMENTS, 'apullup' as const].map((m) => forceRx(t, m, m === 'rollout' ? 1 : 2))).map((p) => [p.key, p]),
);

/** Movement of a Force slot, or undefined ("B.apullup" and "B.pullup" are both pull-ups). */
export function movementOf(slot: string): Movement | undefined {
  const id = slot.split('.')[1];
  if (id === 'apullup') return 'pullup';
  return (MOVEMENTS as string[]).includes(id) ? (id as Movement) : undefined;
}

export const FORCE_PAIR1_REST = 105;
export const FORCE_PAIR_REST = 90;
export const FORCE_SINGLE_REST = 120;

export function forceBlock(title: string, restSec: number, exercises: Prescription[]): PairBlock {
  const sets = Math.max(...exercises.map((p) => p.sets.max));
  return { kind: 'pair', title, rounds: { min: sets, max: sets }, restSec, exercises };
}

/** Warm-up of a Force session (inside the slot, never logged): mobility, the first block, then the day's leg work. */
export function forceWarmup(length: ForceLength, blocks: PairBlock[]): Block {
  const all = blocks.flatMap((b) => b.exercises);
  const list = (ps: Prescription[]) => ps.map((p) => p.name.toLowerCase().replace('rdl', 'RDL').replace('bulgarian', 'Bulgarian')).join(' and ');
  const first = (blocks[0]?.exercises ?? []).filter((p) => !p.perSide);
  const legs = all.filter((p) => p.perSide);
  return {
    kind: 'warmup',
    title: 'Warm-up',
    durationSec: (length === 45 ? 6 : 5) * 60,
    checklist: [
      '~1 min shoulders, wrists and hips',
      ...(first.length ? [`2–3 easy reps: ${list(first)} (assisted if needed)`] : []),
      ...(legs.length ? [`2–3 unloaded reps per side: ${list(legs)}`] : []),
      'Heavy load today? 1–2 in-between reps before that block',
    ],
  };
}

function session(length: ForceLength, blocks: PairBlock[]): Block[] {
  return [forceWarmup(length, blocks), ...blocks];
}

const rx = forceRx;

const A30 = session(30, [
  forceBlock('Block 1', FORCE_PAIR1_REST, [rx('A', 'pullup'), rx('A', 'dip')]),
  forceBlock('Block 2', FORCE_PAIR_REST, [rx('A', 'bss'), rx('A', 'row')]),
  forceBlock('Block 3', FORCE_PAIR_REST, [rx('A', 'rollout', 1)]),
]);
const M30 = session(30, [
  forceBlock('Block 1', FORCE_PAIR1_REST, [rx('micro', 'pike'), rx('micro', 'pullup')]),
  forceBlock('Block 2', FORCE_PAIR_REST, [rx('micro', 'rdl'), rx('micro', 'row')]),
  forceBlock('Block 3', FORCE_PAIR_REST, [rx('micro', 'rollout', 1)]),
]);
const B30 = session(30, [
  forceBlock('Block 1', FORCE_PAIR1_REST, [rx('B', 'pullup'), rx('B', 'dip')]),
  forceBlock('Block 2', FORCE_PAIR_REST, [rx('B', 'rdl'), rx('B', 'pike')]),
  forceBlock('Block 3', FORCE_SINGLE_REST, [rx('B', 'bss')]),
]);
const A45 = session(45, [
  forceBlock('Block 1', FORCE_PAIR1_REST, [rx('A', 'pullup', 3), rx('A', 'dip')]),
  forceBlock('Block 2', FORCE_PAIR_REST, [rx('A', 'bss'), rx('A', 'row')]),
  forceBlock('Block 3', FORCE_PAIR_REST, [rx('A', 'rdl'), rx('A', 'pike')]),
  forceBlock('Block 4', FORCE_PAIR_REST, [rx('A', 'rollout', 1)]),
]);
const B45 = session(45, [
  forceBlock('Block 1', FORCE_PAIR1_REST, [rx('B', 'pullup', 3), rx('B', 'pike')]),
  forceBlock('Block 2', FORCE_PAIR_REST, [rx('B', 'rdl'), rx('B', 'row')]),
  forceBlock('Block 3', FORCE_PAIR_REST, [rx('B', 'bss'), rx('B', 'dip')]),
  forceBlock('Block 4', FORCE_PAIR_REST, [rx('B', 'rollout', 1)]),
]);

const SESSION_NAME: Record<ForceTemplate, string> = { A: 'Force A', micro: 'Force midweek', B: 'Force B' };

/**
 * Force variants of a template. The adaptive ones are composed when they are set up (`composeForce`);
 * the blocks here only stand in when a stored session has to be resolved without its composition.
 */
export function forceVariants(t: ForceTemplate): SessionVariant[] {
  const name = SESSION_NAME[t];
  const blocks30 = { A: A30, micro: M30, B: B30 }[t];
  const blocks45 = { A: A45, micro: A45, B: B45 }[t];
  const out: SessionVariant[] = [
    { id: 'force30-balanced', plan: 'force', name: '30 min', title: `${name} · 30 min`, description: 'Full 30 min session of the 3 × 30 week.', targetMin: 30, blocks: blocks30 },
  ];
  if (t !== 'micro') {
    out.push({ id: 'force45-balanced', plan: 'force', name: '45 min', title: `${name} · 45 min`, description: 'Full 45 min session of the 2 × 45 week.', targetMin: 45, blocks: blocks45 });
  }
  out.push(
    { id: 'force30-adaptive', plan: 'force', name: '30 min, adapted', title: `${name} · adapted 30 min`, description: 'Built from what is left of the week.', targetMin: 30, blocks: blocks30 },
    { id: 'force45-adaptive', plan: 'force', name: '45 min, adapted', title: `${name} · adapted 45 min`, description: 'Built from what is left of the week.', targetMin: 45, blocks: blocks45 },
  );
  return out;
}

export function isForceVariant(variantId?: string): boolean {
  return !!variantId?.startsWith('force');
}

export function isAdaptiveForce(variantId?: string): boolean {
  return isForceVariant(variantId) && !!variantId?.endsWith('-adaptive');
}

export function forceLengthOf(variantId?: string): ForceLength {
  return variantId?.startsWith('force45') ? 45 : 30;
}

/* ---------- week formats ---------- */

export interface ForceFormatDef {
  id: ForceFormat;
  name: string;
  length: ForceLength;
  sessions: ForceTemplate[];
  /** Default weekdays, Monday = 0. */
  days: number[];
}

export const FORCE_FORMATS: Record<ForceFormat, ForceFormatDef> = {
  '3x30': { id: '3x30', name: '3 × 30 min', length: 30, sessions: ['A', 'micro', 'B'], days: [0, 2, 4] },
  '2x45': { id: '2x45', name: '2 × 45 min', length: 45, sessions: ['A', 'B'], days: [0, 3] },
};

/* ---------- reference text ---------- */

export const FORCE_SUMMARY =
  'General strength in 90 min a week: short sets, 2–3 reps always left in reserve. Each week is 3 × 30 or 2 × 45 min, 28 working sets either way. Rowing stays separate.';

export const FORCE_RULES: { title: string; body: string }[] = [
  { title: 'Effort', body: 'Every normal set stops with 2–3 clean reps in reserve (RIR), even below the minimum. No failure, no max tests. A loss of form ends the set.' },
  { title: 'Pairs', body: 'Alternate a then b, resting after every set except the last of the block. An extra set of a is done alone. The rest includes changing stations, and can be extended.' },
  { title: 'Legs', body: 'One set is both legs: weaker side first, match the reps, then rest. Log the lower RIR of the two. A missing leg makes the set incomplete.' },
  { title: 'Tempo', body: 'About two seconds down, a comfortable range you can repeat, and intent on the way up. Never rush to beat the clock.' },
  { title: 'Adding reps', body: 'All sets at 3+ RIR → one more rep on the first set below the top. At 2 RIR, hold.' },
  { title: 'Adding load', body: 'All sets at the top of the range with 2+ RIR, two sessions in a row at the same setting → the smallest step up, back to the bottom of the range. You can keep the weight.' },
  { title: 'Backing off', body: 'A set at 0–1 RIR, broken form or a missed minimum → one rep less next time, or a lighter setting if already at the bottom. Skipped sets and unknown RIR change nothing.' },
  { title: 'Hard day or tired week', body: 'Hard day: 3–4 RIR. When several movements drop over two sessions and you feel run down: a week at one set per movement. Neither counts for or against progression.' },
  { title: 'Mixing lengths', body: 'After any session you can make the next one 30 or 45 min: it is built from what is left of the 28 sets, what you did least or last comes first. The count restarts every Monday; nothing is carried over.' },
  { title: 'Spacing', body: 'Keep at least one day without strength work between sessions, across weeks too, and 48 h between hard rowing and Session A.' },
  { title: 'Review', body: 'Every six weeks, compare the first sets at the same setting and RIR, both formats together. If one movement stalls for three weeks, check rest, setting, range and step size before touching volume.' },
];

export const FORCE_REFERENCES: { title: string; url: string }[] = [
  { title: 'ACSM 2026, strength training recommendations', url: 'https://pubmed.ncbi.nlm.nih.gov/41843416/' },
  { title: 'Robinson et al. 2024, proximity to failure', url: 'https://pubmed.ncbi.nlm.nih.gov/38970765/' },
  { title: 'Robinson et al. 2025, trial in trained men', url: 'https://www.iusca.org/post/the-effect-of-resistance-training-proximity-to-failure-on-muscular-adaptations-and-longitudinal-fati' },
  { title: 'Pelland et al. 2026, volume and frequency', url: 'https://pubmed.ncbi.nlm.nih.gov/41343037/' },
];
