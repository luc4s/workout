# Notes for working on this repo

## Backward compatibility is mandatory

The app is in use: training logs live in IndexedDB on the owner's tablet, plus exported JSON
backups. Every change must keep that data working with **no migration step**:

- Data shapes (`SessionRecord`, `SetRecord`, `Settings`, `RunnerState`, `Suggestion`, `LastTime`):
  only add **optional** fields. Never rename, remove or change the meaning of an existing one.
- Identifiers stored in data never change or disappear: slot keys (`A.pullup`, `B.pushup`, …),
  variation ids, `ExerciseId`s, template / variant ids, step ids (`<slot>#<n>`, `rp:<slot>#<n>`).
  New ones may be added. A variant that is retired gets `hidden: true` (the old rowing `4x4`,
  `8x1`, `steady`) and keeps its blocks, so stored sessions and a saved runner still resolve.
- Dexie schema stays at `version(1)` unless an index is truly needed; if so, add a new version with
  an `upgrade()` and never drop stores.
- Backup files: keep `version: 1` accepted by `validateBackup` forever. A new format needs a new
  version number **and** an importer for the old one.
- A session in progress is saved in `kv['runner']` and resumed after an app update — new reducer
  actions and UI must cope with a runner state written by the previous release.
- `src/logic/logic.test.ts` has a `V1_BACKUP` fixture. It must keep importing and producing plans;
  never edit it to make a change pass — fix the change instead.

## 3D animations

- Poses live in `src/anim3d/exercises/*.ts`; `public/anims/*.glb` is generated (`npm run anims`)
  and gitignored. Base new poses on a reference (photo / written technique) and cite it in the
  spec's `references`; `src/anim3d/REFERENCES.md` is regenerated from them — commit it.
- Clip names (`main`, `fault:<id>`) and node names (`m_<bone>_<n>`, `p_<prop>`) are read by the
  viewer; no `.` or `:` in node names (three.js bindings).

## Coach

- The rule layer (`src/logic/coach.ts`, `progression.ts`, `schedule.ts`) is the source of truth.
  Claude output is **advisory**: it only ever becomes a `CoachSuggestion` that the user accepts with
  a tap (`src/coach/apply.ts`), never a silent change to targets, loads, flags or settings.
- Every Claude call must degrade to rules-only (no key, offline, error, refusal, bad JSON) and must
  never block logging a set or finishing a session. `callCoach` never throws.
- kv rows `coach` / `coach:*` hold the API key, caches and usage: never exported in backups and
  preserved on import (`isCoachKey` in `db.ts`). Never log or send the key anywhere but the API.
- Fable 5.1 requests: no `thinking` parameter, no assistant prefill, no forced `tool_choice`; check
  `stop_reason === 'refusal'` before reading content. Structured output via
  `output_config.format` with closed schemas (`additionalProperties: false`, every property
  required); keep the `sanitize*` guards in `src/coach/schema.ts` in sync with any schema change.
- *Notes for the coach* (`Settings.coachNotes`, optional, backed up) only reach Claude (as
  `athlete.notes`); the rule layer never reads free text.
- Today never calls Claude by itself: the brief is only asked with the *Ask the coach* button (the
  cache only re-shows today's last answer). Saving a note does not call Claude either.
- The rest-screen note (`.coach-note`) stays within two lines plus one button at 960 × 600.
- New `RunnerState.coach` / `SessionRecord.coach` fields are optional; a runner saved without them
  must still resume.

## Heart rate

- Strap data lives in optional fields only (`SessionRecord.hr`, `SetRecord.hr`, HR profile fields on
  `Settings`); sessions without a strap must render exactly as before.
- `src/hr/ble.ts` (strap) and `src/rower/ble.ts` (rowing console) are the only places that touch
  `navigator.bluetooth`; everything else goes through the `strap` / `rower` singletons and their
  recorders, so tests and headless checks can fake them. A known device is only reused after checking
  it has the expected service (the origin knows both the strap and the console).
- Reconnecting without a tap: `autoConnect(name)` watches the remembered device's advertisements
  (`watchKnownDevice` in `src/hr/ble.ts`, shared with the rower) and connects when it appears —
  never a blind `gatt.connect()` to a device that may be asleep, except where the browser cannot
  watch. `rememberDevices()` (`src/hr/remember.ts`) saves the name of whatever connects, wherever it
  was paired. The console is only looked for on rowing screens (holding it would block other apps).
- Readings the strap flags as "no skin contact" are not heart rate: `isPlausibleSample` keeps them out
  of the recording, the live state and the readiness check.
- Profile fields that feed estimates (sex, birth year, body weight, resting HR) show as unset until
  stored — never display a default as if it were saved. `saveProfile` saves and backfills calories.
- Raw ECG (`Settings.ecgRecord`, default off) lives in its own database `workout-ecg` (`src/db/ecg.ts`):
  never in `SessionRecord`, the JSON backup or anything sent to Claude. It goes when its session goes. No
  failure of it may affect heart rate, logging or finishing a session (`src/hr/ecg.ts`).
- An ECG stream that is started must be stopped (an H10 left streaming drains its battery): keep the stop
  on session end, `disconnect()` and `pagehide`, the retries, and the `ecg-streaming` flag
  that stops a leftover one (with the Web Lock of the same name, so a second window never stops a live one).
- HR maths stays in `src/hr/metrics.ts` as pure functions with tests; formulas and their limits are
  documented in the README (*Heart rate*) — keep the UI wording honest about estimates.

## Rowing

- The four workouts in `src/data/program.ts` follow the owner's *seances-rameur* spec to the second;
  `IntervalPhase` targets (`spm`, `hrPct`, `rpe`, `paceOffset2k`, `hrLagSec`) are optional so the
  hidden legacy variants and old runners still render. `src/logic/rowing.ts` is the only place that
  turns them into text / bpm; keep it pure and tested.
- `ZONE_BOUNDS` in `src/hr/metrics.ts` is the workouts' zone table and is used app-wide; changing it
  changes new summaries only (stored `zonesSec` are not recomputed).
- Rowing game (`src/logic/rowgame.ts`): pure and computed from the recordings, never from runner
  state, so a reload resumes it. `SessionRecord.rowing.game` is optional and frozen at finish; badge
  ids are stable (never rename or remove one). Cue decisions stay in the pure `cuesBetween`; playback
  is a no-op until a tap unlocks audio. Full screen and audio both need a user gesture: request them
  in the tap handler before anything is awaited.
- Game rules are versioned (`RowGame.v`, `GAME_VERSION`). A change to how seconds are judged or
  scored is a new version: stored games keep their score, `bestsOf` only compares games of the same
  version, and `ghostFor` rescores older ones from their recordings. `GAME_RULES`, `statusLine` and
  the result card must say what the code does — update them with any rule change. Smoothing, slack
  and the settle time live in `rowing.ts` (`SPM_*`, `PACE_*`, `smoothedRower`) and `SETTLE_SEC`.
- Shown percentages round down (`blockResult`) so they never reach a medal threshold the block missed.
- The pacer (`Pacer.tsx`) only reads `pacerPosition` (pure, in `rowing.ts`); its click is the `beat`
  cue, behind the optional `Settings.rowingPacerBeat`.
- Rowing machine: `src/rower/ble.ts` is the only place that touches the FTMS service; recordings live
  in the optional `SessionRecord.rower` (plus `Settings.rowerName` / `rowerAutoStart`), sessions
  without a console render as before. The scan tool only reads; it never stores or sends anything.

## Force plan

- `src/data/force.ts` shares slot keys (`A.pullup`, `B.row`…) with the original program but not rep
  ranges: resolve a logged slot with `prescriptionFor(slot, variantId)` and a running one with
  `rxInSession(state, slot)`; `PRESCRIPTIONS` keeps the original definition. Force variants carry
  `plan: 'force'` and never appear in `visibleVariants`.
- The two programs never feed each other's progression: Force history is read from the logs
  (`exposuresOf`), never from `settings.variations` / `loads`, and never writes them; original-program
  history excludes Force sessions. The only link is the first Force session's starting setting.
- Order of the decisions in `planMovement` is the spec's: too hard, incomplete, two successes, room to
  spare. Unknown stays unknown (no RIR inferred, no zero for a missing field).
- `composeForce` never exceeds `WEEKLY_SETS` and nothing crosses Monday. The written sessions are used
  while a week has a single length.
- A running session stores its own `prescriptions` and `force` block, so later rule changes don't
  alter it. All new fields are optional.
- Force wording never asks to go closer to failure, hurry, add sets or catch up; `setFeedback`,
  `sessionReview` and the system prompt follow that.

## Checks

```sh
npm test          # logic tests, incl. the old-backup fixture
npm run build     # type-check + build
```

UI changes to the in-session screens must still fit 960 × 600 without scrolling (see README,
*Layout constraint*).
