import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { setupPath } from '../../coach/apply';
import { askBrief } from '../../coach/ask';
import { modelLabel } from '../../coach/client';
import type { Brief } from '../../coach/schema';
import { coachNotesKey, getCachedBrief, localDate, setCachedBrief, useCoachConfig } from '../../coach/store';
import { Chips, Note } from '../../components/controls';
import { isForceVariant, type ForceLength } from '../../data/force';
import { getTemplate, getVariant, sessionName, targetMinOf, visibleVariants } from '../../data/program';
import type { CoachStored, SessionRecord, SetRecord, Settings } from '../../db/db';
import { recommendSession, sessionOverview, type HrContext, type SessionOverview } from '../../logic/coach';
import { weeklyLoad } from '../../hr/metrics';
import { weekStart } from '../../logic/schedule';
import { localDate as localDateOf } from '../../coach/store';
import { prepareSession } from '../../logic/session';
import { CoachNotes } from './CoachNotes';
import { CoachThinking, ModelFooter, SuggestionList } from './parts';

const READINESS = {
  go: { label: 'Ready to go', cls: 'good' },
  caution: { label: 'Take care', cls: 'warn' },
  rest: { label: 'Rest day', cls: '' },
} as const;

export function CoachCard(props: { sessions: SessionRecord[]; sets: SetRecord[]; settings: Settings; busy: boolean }) {
  const { sessions, sets, settings, busy } = props;
  const navigate = useNavigate();
  const cfg = useCoachConfig();
  const now = Date.now();
  const hrCtx = useMemo((): HrContext => {
    const latest = sessions.filter((s) => s.hr?.readiness).sort((a, b) => b.hr!.readiness!.at - a.hr!.readiness!.at)[0]?.hr?.readiness;
    const ws = weekStart(now);
    const withLoad = sessions.filter((s) => s.endedAt && s.hr?.summary?.trimp !== undefined).map((s) => ({ startedAt: s.startedAt, trimp: s.hr!.summary!.trimp }));
    const load = withLoad.length ? weeklyLoad(withLoad, [ws - 7 * 24 * 3600 * 1000, ws]) : undefined;
    return { readiness: latest, load: load ? { week: load.trimp[1], prevWeek: load.trimp[0], monotony: load.monotony } : undefined };
  }, [sessions]); // eslint-disable-line react-hooks/exhaustive-deps
  /** Force: minutes picked here instead of the planned ones; the session adapts. */
  const [length, setLength] = useState<ForceLength>();
  const rec = useMemo(() => recommendSession(sessions, sets, settings, now, hrCtx, length), [sessions, sets, settings, hrCtx, length]); // eslint-disable-line react-hooks/exhaustive-deps
  const template = getTemplate(rec.templateId);
  const force = isForceVariant(rec.variantId);
  const variantId = rec.variantId ?? visibleVariants(template)[0].id;
  const flags = { badDay: false, deload: !!rec.flags.deload, finisher: rec.flags.finisher ?? true };
  const prepKey = `${rec.templateId}:${variantId}:${flags.deload}:${flags.finisher}`;
  const [overview, setOverview] = useState<{ key: string; data: SessionOverview; adapted?: string[] }>();
  const [brief, setBrief] = useState<CoachStored<Brief>>();
  const [briefState, setBriefState] = useState<'idle' | 'loading' | 'error'>('idle');
  const [briefError, setBriefError] = useState<string>();
  const [briefNotesKey, setBriefNotesKey] = useState<string>();
  const [askedAt, setAskedAt] = useState(0);
  const latest = useRef({ rec, sessions, sets, settings });
  latest.current = { rec, sessions, sets, settings };

  // Prebake the plan for the recommended session (targets, weights, duration).
  useEffect(() => {
    let cancelled = false;
    prepareSession({ templateId: rec.templateId, variantId, flags }).then((p) => {
      if (!cancelled) setOverview({ key: prepKey, data: sessionOverview(p), adapted: p.force?.why });
    });
    return () => {
      cancelled = true;
    };
  }, [prepKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const ready = overview?.key === prepKey ? overview.data : undefined;
  const adapted = overview?.key === prepKey ? overview.adapted : undefined;
  const canAsk = !!cfg?.apiKey && cfg.brief;
  const notesKey = coachNotesKey(settings.coachNotes);

  // The brief is only ever asked for with the "Ask the coach" button. On load, today's last answer
  // (same day, same recommended session) is shown from the cache — that never calls the API.
  useEffect(() => {
    let live = true;
    setBrief(undefined);
    getCachedBrief<Brief>().then((cached) => {
      if (live && cached && cached.date === localDate(Date.now()) && cached.templateId === rec.templateId) {
        setBrief(cached.brief);
        setBriefNotesKey(cached.notesKey ?? '');
      }
    });
    return () => {
      live = false;
    };
  }, [rec.templateId]);

  const briefAbort = useRef<AbortController>();
  useEffect(() => () => briefAbort.current?.abort(), []);

  const askCoach = async () => {
    briefAbort.current?.abort();
    const ac = new AbortController();
    briefAbort.current = ac;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      setBriefState('error');
      setBriefError('offline — the coach needs a connection.');
      return;
    }
    setBriefState('loading');
    setAskedAt(Date.now());
    const l = latest.current;
    const asked = { date: localDate(Date.now()), templateId: l.rec.templateId, notesKey };
    const r = await askBrief({
      rec: l.rec,
      overview: ready,
      sessions: l.sessions,
      sets: l.sets,
      settings: l.settings,
      now: Date.now(),
      signal: ac.signal,
      hr: hrCtx.readiness || hrCtx.load ? { readiness: hrCtx.readiness ? { at: localDateOf(hrCtx.readiness.at), score: hrCtx.readiness.score, reason: hrCtx.readiness.reason } : undefined, load: hrCtx.load } : undefined,
    });
    if (ac.signal.aborted) return;
    if (r.ok) {
      const stored = { data: r.data, model: r.model, at: r.at, fallback: r.fallback };
      setBrief(stored);
      setBriefNotesKey(asked.notesKey);
      setBriefState('idle');
      await setCachedBrief({ ...asked, brief: stored });
    } else {
      setBriefState('error');
      setBriefError(r.message);
    }
  };

  const cancelAsk = () => {
    briefAbort.current?.abort();
    setBriefState('idle');
  };

  const readiness = brief?.data.readiness ?? rec.readiness;
  const suggestions = [...rec.suggestions, ...(brief?.data.suggestions ?? [])];
  const variant = getVariant(template, variantId);
  const interval = variant.blocks.find((b) => b.kind === 'interval');

  return (
    <div className="card stack coach-card">
      <div className="row between wrap">
        <div className="section-title">Coach · up next</div>
        <span className={`badge ${READINESS[readiness].cls}`}>{READINESS[readiness].label}</span>
      </div>
      <div className="stack tight">
        <h2 style={{ fontSize: 23 }}>
          {force ? sessionName(template.id, variantId) : `${template.name}${visibleVariants(template).length > 1 ? ` · ${variant.name}` : ''}`}
        </h2>
        <div className="muted">
          {force ? `${ready ? `${ready.rows.reduce((a, r) => a + r.sets, 0)} sets` : ' '}` : template.subtitle}
          {ready && template.id !== 'row' ? ` · est. ${ready.estMin} min` : template.id === 'row' ? ` · ${targetMinOf(template, variantId)} min` : ''}
          {flags.deload ? (force ? ' · reduced week' : ' · deload') : ''}
        </div>
      </div>
      {rec.force && force && (
        <Chips
          options={[
            { id: '30', label: '30 min' },
            { id: '45', label: '45 min' },
          ]}
          value={String(rec.force.length) as '30' | '45'}
          onChange={(v) => setLength(Number(v) as ForceLength)}
        />
      )}
      <div className="faint">{rec.reason}</div>
      {adapted && adapted.length > 0 && (
        <div className="stack tight">
          <div className="section-title">Adapted to your week</div>
          <ul className="bullets muted" style={{ fontSize: 14 }}>
            {adapted.map((w) => (
              <li key={w}>{w}</li>
            ))}
          </ul>
        </div>
      )}
      {rec.force && !force && rec.force.view.leftSets > 0 && rec.force.view.done.length > 0 && (
        <button type="button" className="btn small" style={{ alignSelf: 'flex-start' }} onClick={() => setLength(30)}>
          Do a 30 min with what is left
        </button>
      )}
      {rec.why.filter((w) => w !== rec.reason).length > 0 && (
        <ul className="bullets muted" style={{ fontSize: 14 }}>
          {rec.why
            .filter((w) => w !== rec.reason)
            .map((w) => (
              <li key={w}>{w}</li>
            ))}
        </ul>
      )}
      {rec.warnings.map((w) => (
        <Note key={w} kind="warn">
          {w}
        </Note>
      ))}

      <CoachNotes notes={settings.coachNotes} hasKey={!!cfg?.apiKey} />

      {canAsk ? (
        <div className="coach-ask stack tight">
          <div className="row wrap" style={{ gap: 10, alignItems: 'center' }}>
            {briefState === 'loading' ? (
              <>
                <CoachThinking since={askedAt} />
                <button type="button" className="btn small ghost" onClick={cancelAsk}>
                  Cancel
                </button>
              </>
            ) : (
              <button type="button" className="btn primary" onClick={askCoach} disabled={!ready}>
                {brief ? 'Ask the coach again' : 'Ask the coach'}
              </button>
            )}
            {briefState === 'idle' && brief && briefNotesKey !== undefined && briefNotesKey !== notesKey && <span className="coach-src">Your notes changed since this answer.</span>}
            {briefState === 'idle' && !brief && <span className="coach-src">Only when you tap: sends this plan, your recent sessions and your notes to Claude.</span>}
          </div>
          {briefState === 'error' && (
            <Note kind="warn">
              The coach didn&apos;t answer: {briefError}
            </Note>
          )}
        </div>
      ) : (
        cfg &&
        (!cfg.apiKey ? (
          <div className="coach-src">Rule-based coach. Add an API key in Settings → Coach to ask Claude.</div>
        ) : (
          <div className="coach-src">Asking Claude on Today is off (Settings → Coach).</div>
        ))
      )}

      {brief && (
        <div className={`coach-brief stack tight${briefState === 'loading' ? ' stale' : ''}`}>
          <div className="headline">{brief.data.headline}</div>
          <div style={{ fontSize: 15 }}>{brief.data.summary}</div>
          {brief.data.focus.length > 0 && (
            <ul className="bullets" style={{ fontSize: 14 }}>
              {brief.data.focus.map((f) => (
                <li key={f}>{f}</li>
              ))}
            </ul>
          )}
          <ModelFooter model={brief.model} fallback={brief.fallback} at={brief.at} />
        </div>
      )}

      {ready && ready.rows.length > 0 && (
        <div className="stack tight">
          <div className="section-title">Targets today</div>
          <div className="list targets">
            {ready.rows.map((r) => (
              <div key={r.slot} className="row between wrap">
                <div style={{ flex: 1, minWidth: 160 }}>
                  <div style={{ fontWeight: 650 }}>{r.name}</div>
                  {(r.variationName || r.prChance) && (
                    <div className="faint" style={{ fontSize: 13 }}>
                      {r.variationName}
                      {r.prChance ? `${r.variationName ? ' · ' : ''}PR at ${r.prChance}` : ''}
                    </div>
                  )}
                </div>
                <div className="row" style={{ gap: 6 }}>
                  <span className="badge num">
                    {r.sets} × {r.restPause ? 'max' : r.target.join(' · ')}
                    {r.perSide ? ' /leg' : ''}
                  </span>
                  <span className="badge">{r.rir} RIR</span>
                  {r.loadKg !== undefined && <span className="badge accent">+{r.loadKg} kg</span>}
                </div>
              </div>
            ))}
          </div>
          {(ready.changes.length > 0 || ready.weights.length > 0) && (
            <div className="muted" style={{ fontSize: 14 }}>
              {ready.changes.length > 0 && <div>Changes: {ready.changes.join(' · ')}</div>}
              {ready.weights.length > 0 && <div>Weights to prepare: {ready.weights.map((w) => `${w.name} +${w.kg} kg`).join(' · ')}</div>}
            </div>
          )}
        </div>
      )}
      {interval && interval.kind === 'interval' && (
        <div className="muted" style={{ fontSize: 14 }}>
          {interval.phases.length} phases · {Math.round(interval.phases.reduce((a, p) => a + p.durationSec, 0) / 60)} min · {variant.description}
        </div>
      )}

      <SuggestionList
        suggestions={suggestions}
        scope="home"
        ctx={{ settings, templateId: rec.templateId, variantId: rec.variantId }}
        source={(s) => (rec.suggestions.includes(s) ? 'rules' : brief ? modelLabel(brief.model, brief.fallback) : undefined)}
      />

      <button
        className="btn primary huge block"
        onClick={() => navigate(setupPath(rec.templateId, rec.variantId), { state: { flags: rec.flags, variantId: rec.variantId } })}
        disabled={busy}
      >
        Set up session
      </button>
    </div>
  );
}
