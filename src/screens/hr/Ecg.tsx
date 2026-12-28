import { useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { Note, ToggleRow } from '../../components/controls';
import { formatClock } from '../../hooks/useNow';
import { downloadBlob } from '../../db/backup';
import { saveSettings, type SessionRecord, type Settings } from '../../db/db';
import { ecgOf } from '../../db/ecg';
import { strap } from '../../hr/ble';
import { ecgFile, ecgRecorder, ecgStats } from '../../hr/ecg';
import { recorder } from '../../hr/recorder';
import { useStrap } from '../../hr/useHeartRate';

/** What stands between the strap and an ECG recording, if anything. Only shown when the setting is on. */
export function EcgStatusNote({ settings }: { settings: Partial<Settings> | undefined }) {
  const st = useStrap();
  if (!settings?.ecgRecord || st.status !== 'on') return null;
  if (st.ecg === 'blocked')
    return (
      <div className="row wrap" style={{ alignItems: 'center' }}>
        <span className="muted" style={{ flex: 1, minWidth: 220 }}>
          Raw ECG: this strap was paired without it. Pair it once more to allow it; heart rate works either way.
        </span>
        <button type="button" className="btn small" onClick={() => strap.pairAgain()}>
          Pair again for ECG
        </button>
      </div>
    );
  if (st.ecg === 'unsupported') return <div className="muted">Raw ECG: this strap does not offer it (a Polar H10 does).</div>;
  if (st.ecg === 'error') return <div className="muted">Raw ECG did not start: {st.ecgError} Heart rate is not affected.</div>;
  if (st.ecg === 'ready') return <div className="muted">Raw ECG: ready, it records during sessions.</div>;
  if (st.ecg === 'starting') return <div className="muted">Raw ECG: starting…</div>;
  if (st.ecg === 'on') return <div className="muted">Raw ECG: recording.</div>;
  return null;
}

export function EcgSettings({ settings }: { settings: Settings }) {
  const toggle = async (on: boolean) => {
    await saveSettings({ ecgRecord: on });
    // Takes effect at once when a session is running.
    if (!on) await ecgRecorder.stop();
    else if (recorder.sessionId !== undefined) await ecgRecorder.start(recorder.sessionId);
  };
  return (
    <>
      <ToggleRow
        title="Record raw ECG (Polar H10)"
        description="Saves the strap's electrical signal (130 samples a second) during sessions, about 1 MB per hour. Uses more strap battery. Not in the JSON backup: export it from the session's page in History."
        checked={!!settings.ecgRecord}
        onChange={(v) => void toggle(v)}
      />
      <EcgStatusNote settings={settings} />
    </>
  );
}

/** Session page: how much raw ECG was saved, and its export. Nothing without a recording. */
export function SessionEcgCard({ session }: { session: SessionRecord }) {
  const chunks = useLiveQuery(() => ecgOf(session.id!).catch(() => []), [session.id]);
  const [state, setState] = useState<'idle' | 'busy' | 'failed'>('idle');
  if (!chunks?.length) return null;
  const s = ecgStats(chunks);
  const save = async () => {
    setState('busy');
    try {
      const { blob, ext } = await ecgFile(chunks);
      const d = new Date(session.startedAt);
      const two = (n: number) => String(n).padStart(2, '0');
      const name = `ecg-${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}-${two(d.getHours())}${two(d.getMinutes())}.${ext}`;
      downloadBlob(blob, name);
      setState('idle');
    } catch {
      setState('failed');
    }
  };
  return (
    <div className="card stack tight">
      <div className="row between wrap" style={{ alignItems: 'center' }}>
        <div>
          <div className="section-title">Raw ECG</div>
          <div className="muted num">
            {formatClock(s.seconds)} recorded · {s.gaps === 0 ? 'no gaps' : `${s.gaps} gap${s.gaps > 1 ? 's' : ''}`} · {(s.bytes / 1e6).toFixed(1)} MB
          </div>
        </div>
        <button type="button" className="btn" onClick={() => void save()} disabled={state === 'busy'}>
          {state === 'busy' ? 'Preparing…' : 'Export ECG'}
        </button>
      </div>
      <div className="faint" style={{ fontSize: 13 }}>
        Compressed CSV (.csv.gz), one line per sample, in microvolts. Not part of the JSON backup, and deleted with the session. Single-lead signal, not for diagnosis.
      </div>
      {state === 'failed' && <Note kind="warn">The export failed.</Note>}
    </div>
  );
}
