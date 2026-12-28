# Workout

Tablet-first PWA for the *Time-Efficient Training Program* (`training-program.pdf`):
guided sessions with timers, set logging, progression suggestions, progress charts and
animated technique guides.

## Features

- **Session runner** — steps through warm-up → sets → rests for Session A, Session B, the
  micro session and rowing. Count-up set timer, rest countdown (±15 s, skip, pulse +
  vibration at zero), interval timer for rowing, pause, jump to any step, resume after a reload.
  Screen stays awake (Wake Lock).
- **Rowing** — four workouts (see *Rowing* below): fat loss 30 (tempo intervals), fat loss 60
  (Z2 endurance), VO2max 30 (4 × 4) and VO2max 60 (4 × 8). Every phase shows its cadence, HR band
  (% of max and bpm), RPE and pace target; with a strap the live HR is judged against the band,
  allowing for the HR lag of hard intervals. The coach picks the workout (hard ones alternate, the
  Z2 session when a hard one is unsafe) and warns when a hard one lands before Session A or would
  be the third of the week.
- **Force plan** — a second strength program (3 × 30 or 2 × 45 min a week) whose sessions adapt to
  what you have already done that week (see *Force plan* below).
- **Weight checklist** — before each session, lists the weight to prepare for every weighted
  exercise (from your last session plus any suggested increase); adjust it with +/− using your
  weight increment (Settings).
- **Logging** — reps (per leg for split squats / pistols), added load and RIR on − / + controls with
  the same button size on every set, plus variation. RIR starts empty and has to be set (no default, so
  the number is yours); the first tap goes to the low (−) or high (+) end of the target.
  Past sessions can be edited in History, including the variation (for one set or all sets of
  that exercise in the session).
- **Variations** — every exercise with options (push-up, pistol / archer squat, row, …) has a
  *Variation* picker on the setup screen and on the set screen; the choice is remembered. Changing
  it mid-session resets that exercise's target to the bottom of the range.
- **Target vs. last time** — every set shows the rep target next to what you did on the same
  set last session, how long ago it was and the load you used, with a strip of last session's
  sets (the one you are on highlighted). The rest screen repeats it for the set coming up.
- **Progression** — implements the program rules: double progression (+2.5 kg or next
  variation at the top of the range), +1 rep on the weakest set, the pull-up roadmap stages,
  bad-day and deload modes, stall detection, schedule warnings (no back-to-back full sessions,
  ~48 h between hard rowing and Session A). "Last time" always shows the session the targets were
  built from; after a roadmap stage change (e.g. 4 × 5 → 3 × 6–8) targets start at the new minimum.
- **Rest-pause finisher (Session B)** — rows or pike push-ups, switchable on the setup screen
  and during the session until the first mini-set is logged. The app suggests one (★): the
  movement that stalled, else the one that ended today's sets with the most reps in reserve,
  else the one not done last time.
- **Coach** — a rule-based coach that works offline, and optionally Claude on top (see *Coach*
  below). On *Today*: which session to do and why, the targets, weights and estimated time of that
  session, and *Notes for the coach* (free text such as "sick most of last week"). Claude is only
  asked on Today when you tap *Ask the coach* (never on load); today's last answer is kept. During a session: a note on every rest (set vs target, RIR, rest taken,
  pace, a cue for the next set) and a bad-day switch when the first sets fall short. After: a
  review (per-exercise verdicts, work / rest / transition time, volume vs last time, RIR
  calibration, PRs) with next-time suggestions. On demand, a Claude analysis of the whole history
  (trend per exercise, adherence, RIR habits, recommendations). Suggestions are accepted with one
  tap; nothing changes otherwise.
- **Heart-rate strap** — pair a Polar H10 (or any Bluetooth strap with the standard heart-rate
  service) from Settings; Chrome on Android or desktop only (Web Bluetooth). Live HR in the runner,
  HR at the end of each set and the drop during the rest, optional HR-guided rest, the HR band of
  every rowing phase, a 60 s readiness check before the warm-up (resting HR + HRV against your own
  baseline, with a one-tap bad-day switch), and per session: HR chart, average / max, time in zones,
  training load (TRIMP), an HR-based calorie estimate, mean recovery, all compared with the previous
  session of the same kind. Progress shows resting HR, HRV, weekly load and recovery trends; the
  coach and Claude get the same numbers. See *Heart rate* below for what the numbers mean.
- **Rowing machine** — connect the rower's console over Bluetooth (standard fitness-machine
  protocol, FTMS) from Settings: live stroke rate, split, power and distance against the phase
  targets in the runner, the timer starts on the first stroke, the recording is kept with the
  session (per-block means against the targets, pace chart, split consistency) and the distance /
  split fields are filled in. A "Scan console" diagnostic lists what a console exposes for the
  case it does not speak FTMS. See *Rower* below.
- **Exercise guides** — setup, execution, cues, common mistakes, regressions/progressions and
  sources for every movement, with a 3D animation (glTF) you can rotate — drag, double-tap to
  reset, Side / Front / ¾ presets — and red-highlighted mistake demos. Every pose is checked
  against public-domain reference photos (see *3D animations* below).
- **Data** — stored on the device (IndexedDB). Export / import JSON from Settings. Updates never
  break existing data or backups (see `CLAUDE.md`).

## Development

Requires Node 22 (`nvm use`).

```sh
npm install
npm run dev        # https://localhost:5173 and https://<lan-ip>:5173
npm test           # logic unit tests
npm run build      # type-check + production build into dist/
npm run preview    # serve dist/ on https://<lan-ip>:4173
```

The dev/preview servers use a self-signed certificate because service workers and the Wake
Lock API need a secure context; accept the certificate warning once on the tablet.
Set `NO_SSL=1` to serve plain HTTP.

## Deploying to GitHub Pages

`.github/workflows/deploy.yml` builds and publishes `dist/` on every push to `main`/`master`
(it runs the tests first). Project pages are served from `/<repo>/`, which the workflow passes
as `BASE_PATH`; locally the base stays `/`.

One-time setup:

```sh
gh auth login
gh repo create workout --public --source=. --remote=origin --push
gh api -X POST repos/:owner/workout/pages -f build_type=workflow   # or: Settings → Pages → Source: GitHub Actions
```

The app then lives at `https://<user>.github.io/workout/`. Pages on private repos needs a paid
plan, hence `--public` (the repo holds no personal data — logs stay on your device).

## Using it on a tablet

Open the deployed URL once and "Add to Home Screen". After that the tablet needs no server at
all: the service worker precaches every asset (~500 KB) and nothing is fetched at runtime, so
the app launches and runs fully offline from its icon. When the tablet is online again it picks
up new versions by itself.

Devices: pair the strap and the rowing console once (Settings, or *Pair* on the setup screen).
After that the app looks for them by itself — the strap at launch, the console when you open a
rowing session — and connects as soon as each one is on (strap worn, console woken), with no
picker. The setup screen's *Devices* card shows where each one is and has a one-tap *Connect* for
when it does not. This relies on Chrome letting the page list the devices it was allowed before
(`navigator.bluetooth.getDevices`) and watch their advertisements; on a Chrome without that, the
card says so and *Connect* is one tap before each session.

Sessions go full screen when they start (Settings → *Full screen during sessions*); the button in
the session bar switches it back and forth, and is needed again after a reload because browsers
only allow full screen from a tap.

Data lives in that browser, for that origin, on that device — clearing site data or moving to a
different URL starts you with an empty log, so export a backup from Settings now and then.

## Layout constraint

The in-session screens must fit the viewport with no scrolling — mid-set you should never have to
scroll to reach "Done set". A tablet in landscape is about 960 × 600 CSS pixels, which is the size
to design against (a Galaxy Tab is 1920 × 1200 at dpr 2).

How the runner holds to that, in `src/screens/runner/runner.css`:

- `.runner-body` fills the viewport, and the work / rest grids are `height: 100%` instead of
  being sized by their content.
- The figure (`.work-anim`, `.next-anim`, `.warm-anim`) is `flex: 1` with `min-height`, so it
  takes the leftover height and shrinks first on a small screen rather than pushing the logging
  panel off the bottom. There the 3D `.stage3d` just fills that box (the camera adapts to any
  aspect ratio); elsewhere, and in portrait, the stage is 4:3 and width-driven.
- Timer rings are capped at `42vh` so the buttons under them stay on screen; the `size` prop of
  `TimerRing` is only the SVG geometry and an upper bound.
- The rest screen is three full-width columns: timer | up next (targets, then the 3D view, which
  absorbs the leftover height) | coach feedback (scrolls inside its card if it ever overflows).
- The rowing screen in progress (`.row-live`) is read from the seat, 1–1.5 m away: phase name,
  a timer ring, and up to four tiles (heart rate, stroke rate, split, effort) that show the live
  reading large with the target under it, or the target itself when no strap / console is
  connected; underneath, a one-line game status, the stroke-rate pacer, a proportional strip of the
  whole workout and the next block. The interval result card covers the tiles (not the ring) for 15 s. Type
  follows the viewport height, and the ring and tile values also follow their own box (container
  units; `--len` is a value's width in em) so ranges like `2:17–2:23` shrink to fit instead of
  clipping. At 960 × 600 with both devices connected: ring 80px, readings 63px, targets and the
  next block 25px, the game status and pacer 18–19px.
- `@media (max-height: 760px) and (orientation: landscape)` tightens the logging panel. The
  case that needs it is the weighted split squat with last session's strip — two rep steppers *plus*
  load and RIR. The button height is one variable for all of them (`--entry-btn-h` on `.entry`).
- Portrait stacks the two columns and goes back to scrolling.

Sizes elsewhere come from the scale in `src/styles/global.css` (15px base, `--tap: 48px`,
`--radius`, `--gap`, `--pad`); prefer changing those over hard-coding px in a screen.

To check a change actually fits, drive a headless Chrome through a session rather than eyeballing
the browser at desktop size — `document.querySelector('.runner-body')` should report
`scrollHeight === clientHeight` on every step at 960 × 600.

## Force plan

General strength in 90 min a week, 2–3 reps in reserve on every normal set. It sits next to the
original program: pick it on Today, or in Settings → *Strength plan*, and switch back any time.
Rowing is unaffected. Data in `src/data/force.ts`, logic in `src/logic/force.ts` (progression) and
`src/logic/forceWeek.ts` (week, spacing, adaptive sessions).

- **Week** (`/week`) — 3 × 30 (Mon A, Wed midweek, Fri B) or 2 × 45 (Mon A, Thu B), editable days,
  sessions can be moved or skipped, up to two weeks ahead. 28 working sets either way. Once a strength session has
  started, a new format applies from the next Monday, and the screen says which date. Sessions
  without a free day between them (across weeks too) get a warning and a suggested day.
- **30 or 45 min, any day** — the length of each session is a tap on Today or on the setup screen.
  As long as the week is all-30 or all-45 you get the sessions as written. As soon as lengths are mixed, the session
  is composed from what is left of the 28 sets: pull-ups first, then the movements with the largest
  share still to do, then those done latest (most tired) or skipped last time. A 45 on Monday
  followed by a 30 gives exactly the written midweek session. Never more than the weekly sets per
  movement, at most 10 sets in a 30 and 14 in a 45. The reasons are listed before you start.
- **Monday resets the count.** Nothing is carried over or caught up. Load and rep progression continue.
- **Sets from the original program** in the same week count for the same pattern (push-ups as dips,
  pistols as split squats, leg raises as ab wheel).
- **Progression** — per movement, shared by both formats, with separate references for a push done
  first or after another push. Two full sessions at the top with 2+ RIR → one smallest step, which
  you can decline. 3+ RIR → one rep. 0–1 RIR, broken form or a missed minimum → one rep less or a
  lighter setting. Skipped sets, an unknown RIR (*RIR unsure*) and a missing leg change nothing. The first
  two single-leg RDL sessions are one easy set per leg.
- **In session** — *Leave out* asks why: not enough time (neutral) or form / fatigue (counts as too
  hard). Pull-ups can switch to assisted for the sets left. No timer between blocks.
- **Six-week review** — Progress compares first sets at the same setting and similar RIR.
- The single-leg RDL has a written guide but **no 3D animation yet** (`NO_ANIMATION` in
  `src/data/exercises.ts`).
- The estimated minutes are paper estimates (rep tempo, timers, a fixed block change), not timings.

## Coach

Two layers. The **rule layer** (`src/logic/coach.ts`) is deterministic, needs no network and is the
source of truth: `recommendSession` (rotation, week coverage, days since a full session, stalls,
deload age), `sessionOverview` (targets / weights / time from `prepareSession`), `setFeedback`
(after every logged set) and `sessionReview` (after the session). The **Claude layer**
(`src/coach/`) sends the rule layer's verdict plus a compact context pack and asks for judgement in
a fixed JSON shape (structured outputs). It is advisory: it may propose a `deload`, `bad-day`,
`drop-sets`, `hold`, `variation`, `load`, `rest`, `skip-finisher` or `switch-session` suggestion;
each maps to something you could tap yourself (setup toggles, runner actions, settings) and is only
applied when you accept it (`src/coach/apply.ts`).

Setup: create an API key at platform.claude.com (a dedicated key with a spending limit), paste it
in Settings → Coach, *Save & test*. The key is stored on the device only — never in backups, and
kept when a backup is imported. Calls go straight from the browser to the Anthropic API (official
SDK, loaded on first use). Model: Claude Fable 5.1 (`effort: low` for rest notes, `high` for brief
and review), falling back once to Claude Opus 5.5 on a rate limit, an overload, a model not enabled
on the key, or a refusal; the model that answered is shown with every note. Without a key, offline
or on any error the rule layer alone is shown and logging is never blocked.

What is sent (`src/coach/context.ts`): the date, your settings (body weight, pull-up max, roadmap
stage, chosen variations and loads, rest scale), the week's coverage, the last 8 completed sessions
compressed per exercise (variation, load, reps, RIR, duration; 4 sessions for a rest note), the rule
layer's verdict, today's logged sets, your session notes for the review, and your *Notes for the
coach* (dated, newest 10 per call, 50 for the analysis; stored in Settings so they are in backups —
the rule layer never reads them). The training analysis
(Today → *Ask Claude to analyse my training*, never automatic) sends every completed session (up to
150) in full — every set with reps (left / right), RIR, load, variation, the target it was run
against, set and rest seconds, clock time, plus session notes, rowing data and the stored review —
and `trainingStats` (score timeline, weekly volume, PRs, set / rest timing and RIR histogram per
exercise; sessions per week, adherence, start-hour and weekday distribution, time use).
Nothing else. Rough cost on Fable 5.1 (thinking tokens are billed as output): ≈ $0.02–0.04 per rest
note, ≈ $0.1–0.2 for a brief or review — about $0.7–1 for a full session — and ≈ $0.2–0.4 for an
analysis; Settings shows the month's usage.

## Heart rate

`src/hr/ble.ts` talks to the strap with Web Bluetooth (Heart Rate Measurement 0x2A37: bpm, sensor
contact, RR intervals; Battery Service for the level). Chrome on Android asks you to pick the strap
once; afterwards it reconnects on its own. Safari / WebKit (iPad) has no Web Bluetooth, so the strap
cannot be used there. Recording only runs while the app is on screen (the runner keeps the screen
awake). `src/hr/recorder.ts` stores one sample per second in `SessionRecord.hr` (so it is backed up)
and per-set HR on `SetRecord.hr`.

What the numbers are (`src/hr/metrics.ts`):
- **Zones**: % of max HR, the rowing workouts' table — Z1 recovery ≤ 64, Z2 endurance 65–75, Z3 tempo
  76–82, Z4 threshold 83–89, Z5 VO2max ≥ 90 (rounded percentage). Max HR is the value in Settings,
  else the age estimate (Tanaka, 208 − 0.7 × age); the highest 5 s mean ever seen while wearing the
  strap replaces the estimate. Sessions summarised before this table was adopted keep the minutes
  computed with the earlier bounds (Z1 50–60 … Z5 90–100).
- **Load**: Banister TRIMP (HR reserve weighting) once a resting HR is known, Edwards zone TRIMP
  before that. Weekly load and monotony (mean / SD of daily load) feed the Today card.
- **Calories**: Keytel 2005 HR formula (needs sex, age, weight). It was fitted on steady cardio, so
  strength sessions read high — treat it as a comparison between sessions, not a number to eat by.
- **Recovery**: bpm dropped in the 60 s after a set (5 s means). Slow recovery against your usual
  shows up in the rest notes and the review.
- **Readiness**: resting HR (lowest 30 s mean) and RMSSD from RR intervals (artifacts > 20 % removed)
  in a 60 s seated check, compared with the baseline of your previous checks (needs three). Low HRV
  or a raised resting HR → caution / run down and a bad-day suggestion. Not a medical tool.

### Raw ECG (Polar H10, off by default)

Settings → *Record raw ECG* saves the strap's electrical signal during sessions: one lead, 130 samples
a second, in microvolts. It is a record, not shown as a trace and never sent to Claude.
- **Protocol**: Polar's own PMD service (`src/hr/pmd.ts`, from Polar's *online measurement*
  specification). A strap paired before this existed has to be paired once more (*Pair again for ECG*),
  because the browser only allows the services asked for at pairing. Other straps have no ECG.
- **Storage**: a separate IndexedDB database, `workout-ecg` (`src/db/ecg.ts`), about 1 MB per hour, saved
  every 10 s. **Not in the JSON backup**: export it per session from History as `.csv.gz`
  (columns `epoch_ms`, `seconds`, `ecg_uV`; roughly 3 MB per hour, 14 once unpacked). It is deleted with its
  session. The stored samples are not compressed: that would only save about 0.4 MB per hour, and would
  slow the last save when the page closes.
- **Time**: samples follow the strap's clock, anchored to the tablet's when the stream starts. Lost packets
  and disconnections are gaps, never filled in.
- **Strap battery**: an H10 whose stream is never stopped stays awake until its battery is empty (Polar's
  known issue). The app stops the stream at the end of a session, on *Disconnect* and when the page
  closes; if it was cut before that, it does so at the next connection. A start or stop that fails is tried
  again a few times. Only one window of the app streams at a time.
- Movement and muscle activity show up in the signal during strength sets. Not for diagnosis.

## Rowing

`src/data/program.ts` encodes the four workouts of *Séances rameur — Perte de gras & VO2max*
(ids `fat-loss-30`, `fat-loss-60`, `vo2max-30`, `vo2max-60`), to the second:

| Workout | Length | Main work | HR | Cadence | RPE | Pace (2k split +) |
|---|---|---|---|---|---|---|
| Fat loss 30 · tempo | 30 min | 4 × 5 min, 1 min easy between | 80–85 % | 22–24 | 6–7 | +12–18 s |
| Fat loss 60 · Z2 | 60 min | 3 × 15 min (last 8 min optionally at 76–80 %) | 65–75 % | 20 / 22 / 20 | 4 | +20–30 s |
| VO2max 30 · 4 × 4 | 30 min | 4 × 4 min, 2 min easy between, after 2 accelerations | 90–95 % | 26–30 | 8–9 | +2–4 s |
| VO2max 60 · 4 × 8 | 60 min | 4 × 8 min, 2 min easy between, after a tempo climb and 3 accelerations | 87–92 % | 26–28 | 8 | +6–10 s |

Every phase carries `spm`, `hrPct`, `rpe`, `paceOffset2k` and, on hard intervals, `hrLagSec` (HR
reaches the band only after ~1:30, so the runner greys the HR verdict until then and the summary
averages each interval after the lag). Pace targets need your 2k split (Settings → *Heart-rate
strap* → *2k pace*); without it the phase shows the offset only. HR and RPE always override pace.

Scheduling (`src/logic/schedule.ts`, `coach.ts`): tempo and VO2max are *hard* days — one, at most
two a week, never the day before Session A; the Z2 session is fine on any day. The coach alternates
VO2max and tempo, offers the 60 min versions on weekends once the 30 min ones are routine, and
falls back to the Z2 session on a deload, a poor readiness check, after two hard ones in the week
or when Session A is next. The previous rowing variants (`4x4`, `8x1`, `steady`) are kept hidden so
old sessions and backups still resolve; they are not offered any more.

### The rowing game

With a strap or the console connected, every second of rowing is judged against the targets of the
block (`src/logic/rowgame.ts`, rules v2):

- **What is judged** — heart rate (not during the HR lag of hard intervals, nor in blocks without an
  HR target), stroke rate and split (only when a 2k pace is set). Stroke rate is a 6 s rolling mean
  with ±1 spm of slack, split a 10 s rolling mean with ±2 s of slack, and neither is judged in the
  first 10 s of a block (settling in after a change of pace).
- **Points** — each judged second earns 10 × the share of its targets that are on × the combo, so
  two targets out of three still score.
- **Combo** — builds only on seconds with *every* target on: ×2 after 30 s, ×3 after 90 s, ×4 after
  3 min. Three seconds in a row with any target off reset it to ×1 (a shorter wobble does not).
- **Medals** — each work interval (the steady blocks of the Z2 workout) earns gold / silver /
  bronze at 90 / 75 / 50 % on target (credited seconds ÷ judged seconds, shown rounded down), and no
  medal when less than half of it could be judged.

The screen explains itself: under the tiles a one-line status says what is off and by how much
(*Split 9 s too slow (2:32 vs 2:17–2:23) — combo lost in 2 s*) or what the next combo level needs;
for 15 s after an interval a result card shows its medal, the % on target per metric, what cost the
most time and how far the next medal was; **?** opens the rules. The summary repeats the per-interval
breakdown (`RowGame.blocks`). Games stored under the first rules (`v: 1`, all three targets at once
on raw readings) keep their score; personal bests only compare games of the same rules version, and
a v1 session used as the ghost is rescored from its recordings.

The score tile races a ghost — your last session of the same workout — in metres when both had the
console, else in points. Short sound cues (Web Audio, no files): 3-2-1 before a block ends, a tone
on the new block, a chime on each combo level and medal, one low tone when the combo breaks (at most
every 15 s); the speaker button mutes them. The summary shows score, medals, the result against the
ghost, new personal bests and badges; Progress shows the weekly streak, totals, bests per workout and
the badge grid. The score is computed from the recordings, so it survives a reload, and frozen into
`SessionRecord.rowing.game` at finish so later changes to the 2k pace or max HR do not rewrite old
scores. It rewards staying in the bands, not going harder.

**Pacer** — blocks with a stroke-rate target show a metronome bar: a marker slides from *catch* to
*finish* (the drive, about a third of the stroke, coloured) and back, at the middle of the band
(22–24 spm → 23), anchored to the start of the block, with your live rate next to it. **♪** adds a
short click at each catch (`Settings.rowingPacerBeat`, off by default; it plays once a tap has
unlocked sound). Follow it with your hands: catch when the marker reaches the left end.

References: Helgerud et al. 2007 (4 × 4 at 90–95 % HRmax for VO2max), Seiler et al. 2013
(4 × 8 ≥ 4 × 4 in recreational athletes).

## Rower

`src/rower/ble.ts` talks to the console with Web Bluetooth through the Fitness Machine Service
(0x1826): it subscribes to Rower Data (0x2AD1: stroke rate in ½ spm, stroke count, total distance,
instantaneous / average pace in s/500 m, power, resistance, energy, HR, elapsed time; every field is
optional and consoles send subsets) and reads the Fitness Machine Feature bits once. `recorder.ts`
keeps one sample per second in `SessionRecord.rower` (spm, pace, watts, cumulative distance; backed
up with the session); `finalizeRower` computes the summary and fills the distance / split fields
the user left empty. `src/logic/rowing.ts` turns the recording into per-block means and verdicts
against the workout targets (cadence span, split band from the 2k pace), plus the split-consistency
check (last work interval more than 3 s/500 m slower than the first = started too fast).

Only the user's console can tell whether it speaks FTMS. Christopeit consoles pair with Kinomap
(WP 1500, WP 5000 / WRT 2000, WRT 1300, Columbia Pro) and reportedly EXR, but the protocol is not
documented and one WP 5000 owner saw no FTMS. Settings → *Rowing machine* → **Scan console** picks
any nearby device and lists the services and characteristics it exposes among a candidate list
(FTMS, cycling power / cadence, heart rate, device information, Nordic UART, Concept2 PM5, common
vendor UUIDs); Web Bluetooth cannot list services outside that list, so an unknown vendor UUID can
still hide. If the report shows no fitness-machine service, that report is the starting point for a
vendor decoder. Pairing works only while the app is on screen; wake the console first.

## Code map

- `src/data/program.ts` — the program encoded from the PDF; `exercises.ts` — technique guides; `rules.ts`
- `src/logic/` — `steps.ts` (session → steps), `runner.ts` (timer state machine), `progression.ts`,
  `schedule.ts`, `session.ts` (DB orchestration), `targets.ts` (rep target / load for a step),
  `coach.ts` (rule-based coach), `rowing.ts` (phase targets, pace, per-phase HR / rower reports),
  `rowgame.ts` (score, combo, medals, ghost, bests, streaks, badges); `src/audio/cues.ts` (sound cues)
- `src/data/force.ts`, `src/logic/force.ts`, `src/logic/forceWeek.ts` — the Force plan (data, progression, week and
  adaptive sessions); `src/screens/force/` — week planner, setup, Today and Progress cards
- `src/rower/` — rowing machine: `ble.ts` (Web Bluetooth FTMS client, Rower Data parser, scan tool),
  `recorder.ts` (1 Hz recording, summary), `useRower.ts`; `src/screens/rower/` — settings card,
  runner badge, summary card
- `src/hr/` — heart-rate strap: `ble.ts` (Web Bluetooth, 0x2A37 parser), `recorder.ts` (1 Hz recording
  into the session, set recovery, session summary), `metrics.ts` (zones, TRIMP, calories, HRV,
  readiness), `useHeartRate.ts`, `pmd.ts` + `ecg.ts` (raw ECG protocol, recorder, CSV); `src/screens/hr/` — strap settings, runner badge, rest HR, readiness
  check, session HR card
- `src/coach/` — the Claude layer: `client.ts` (SDK call, fallback, usage), `schema.ts` (JSON
  schemas + guards), `prompts.ts` (system prompt generated from the program), `context.ts` (what is
  sent), `ask.ts`, `apply.ts` (accepted suggestions → app actions), `store.ts` (key, toggles, usage)
- `src/anim3d/` — 3D animations: `body.ts` (proportions, bones), `pose.ts` / `rig.ts` (poses,
  FK + two-bone IK), `scene.ts` (mannequin, props, baking), `exercises/*.ts` (one pose spec per
  exercise, with its references), `AnimPlayer.tsx` / `stage.ts` (three.js viewer)
- `src/screens/` — UI; `src/screens/runner/` — the in-session views; `src/screens/coach/` — the
  coach cards (Today, Summary, Settings)
- `src/styles/global.css` — design scale and shared components; `src/screens/runner/runner.css`
  — the in-session layout (see *Layout constraint* above)
- `scripts/build-anims.ts` — writes `public/anims/<id>.glb` and `src/anim3d/REFERENCES.md`

## 3D animations

Each exercise is a pose spec in `src/anim3d/exercises/` — keyframes in world coordinates (hands,
feet and trunk placed where the reference photos put them, joints solved with IK), captions and
mistake demos. `npm run anims` bakes them into one `.glb` per exercise (also run automatically
by `npm run dev` / `npm run build`; the output is not committed). The references used for each
movement are listed in `src/anim3d/REFERENCES.md`.

Checking a pose:

- `npx vite-node dev/probe.ts <id> [clip] [t…]` prints joint positions, IK contact errors and the
  lowest body point (floor penetration).
- `npm run dev`, then open `/dev/anim-check.html?id=<id>&t=<seconds>&view=side` (or `&az=<deg>&el=<deg>`
  to match a photo's camera angle) — a single rendered frame for side-by-side comparison.
- `src/anim3d/anim.test.ts` fails if a hand / foot misses its contact by more than 1.2 cm, a body
  part goes through the floor, an elbow or knee leaves its range, or a limb switches between IK
  and FK within a clip.
