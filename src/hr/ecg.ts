/**
 * Records the strap's raw ECG for the running session into its own database (`src/db/ecg.ts`), when
 * the *Record raw ECG* setting is on. Never blocks a session: every failure ends here.
 */
import { getSettings } from '../db/db';
import { deleteEcg, ecgDb, type EcgChunk } from '../db/ecg';
import { strap, type EcgFrame } from './ble';
import { ECG_HZ } from './pmd';

const FLUSH_MS = 10_000;
const DT = 1000 / ECG_HZ;

type Run = { startedAt: number; endedAt: number; uv: number[] };

/**
 * Puts packets on one time line. The strap stamps the last sample of each packet: packets that
 * follow on extend the current run, a lost packet or a new stream starts another one.
 */
export class EcgTimeline {
  private runs: Run[] = [];
  private last?: { sensorMs: number; endedAt: number };
  private offset = 0;

  add(f: EcgFrame): void {
    const n = f.uv.length;
    if (!n) return;
    const step = this.last && !f.first ? f.sensorMs - this.last.sensorMs : NaN;
    const follows = Math.abs(step - n * DT) <= Math.max(3, n / 2) * DT;
    // New stream, or the strap's clock was changed: anchor it to the tablet's clock again.
    if (!follows && (!this.last || f.first || Math.abs(f.at - (f.sensorMs + this.offset)) > 5000)) this.offset = f.at - f.sensorMs;
    const span = (n - 1) * (follows ? step / n : DT);
    // Anchoring again may land a little early: time never steps back.
    if (!follows && this.last) this.offset += Math.max(0, this.last.endedAt + DT - (f.sensorMs + this.offset - span));
    const endedAt = f.sensorMs + this.offset;
    const run = this.runs[this.runs.length - 1];
    if (follows && run) {
      run.uv.push(...f.uv);
      run.endedAt = endedAt;
    } else {
      this.runs.push({ startedAt: endedAt - span, endedAt, uv: [...f.uv] });
    }
    this.last = { sensorMs: f.sensorMs, endedAt };
  }

  /** Hand over what has been collected; the next packet carries on from there. */
  take(): Run[] {
    const out = this.runs;
    this.runs = [];
    return out;
  }
}

const pack = (uv: number[]) => (uv.some((v) => v > 32767 || v < -32768) ? Int32Array.from(uv) : Int16Array.from(uv));

class EcgRecorder {
  sessionId?: number;
  private timeline = new EcgTimeline();
  private unsub?: () => void;
  private timer?: ReturnType<typeof setInterval>;
  /** Chunks not written yet (kept and tried again when a write fails). */
  private pending: EcgChunk[] = [];
  private writing: Promise<void> = Promise.resolve();
  private token = 0;

  /** Start for a session if the setting is on; does nothing when it already runs. */
  async start(sessionId: number): Promise<void> {
    if (this.sessionId === sessionId) return;
    const token = ++this.token;
    try {
      const on = (await getSettings()).ecgRecord;
      if (this.token !== token) return;
      if (this.sessionId !== undefined) await this.stop();
      if (!on) return;
    } catch {
      return;
    }
    this.sessionId = sessionId;
    this.timeline = new EcgTimeline();
    this.unsub = strap.onEcg((f) => this.timeline.add(f));
    this.timer = setInterval(() => void this.flush(), FLUSH_MS);
    if (typeof window !== 'undefined') window.addEventListener('pagehide', this.onHide);
    void strap.setEcg(true);
  }

  private onHide = () => void this.flush();

  flush(): Promise<void> {
    const sessionId = this.sessionId;
    if (sessionId === undefined) return this.writing;
    for (const r of this.timeline.take()) this.pending.push({ sessionId, startedAt: r.startedAt, endedAt: r.endedAt, uv: pack(r.uv) });
    this.writing = this.writing.then(async () => {
      const batch = this.pending;
      if (!batch.length) return;
      this.pending = [];
      try {
        await ecgDb.chunks.bulkAdd(batch);
      } catch {
        this.pending = [...batch, ...this.pending];
      }
    });
    return this.writing;
  }

  /** Stop the stream and save the rest. Resolves once saved; the strap's own reply is not waited for. */
  async stop(): Promise<void> {
    this.token++;
    this.unsub?.();
    this.unsub = undefined;
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    if (typeof window !== 'undefined') window.removeEventListener('pagehide', this.onHide);
    void strap.setEcg(false);
    const saved = this.flush();
    this.sessionId = undefined;
    await saved;
    this.pending = [];
  }

  /** Forget a session's recording, running or stored. */
  async discard(sessionId: number): Promise<void> {
    try {
      if (this.sessionId === sessionId || this.sessionId === undefined) await this.stop();
      await deleteEcg(sessionId);
    } catch {
      /* the session itself is gone either way */
    }
  }
}

export const ecgRecorder = new EcgRecorder();

export interface EcgStats {
  samples: number;
  seconds: number;
  /** Interruptions (strap lost, app closed, lost packets). */
  gaps: number;
  bytes: number;
}

export function ecgStats(chunks: EcgChunk[]): EcgStats {
  let samples = 0;
  let gaps = 0;
  let bytes = 0;
  chunks.forEach((c, i) => {
    samples += c.uv.length;
    bytes += c.uv.byteLength;
    if (i && c.startedAt - chunks[i - 1].endedAt > 3 * DT) gaps++;
  });
  return { samples, seconds: samples / ECG_HZ, gaps, bytes };
}

/** The export: gzipped CSV (about a fifth of the size), or plain CSV where the browser cannot compress. */
export async function ecgFile(chunks: EcgChunk[]): Promise<{ blob: Blob; ext: string }> {
  const csv = new Blob(ecgCsv(chunks), { type: 'text/csv' });
  if (typeof CompressionStream === 'undefined') return { blob: csv, ext: 'csv' };
  const packed = await new Response(csv.stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer();
  return { blob: new Blob([packed], { type: 'application/gzip' }), ext: 'csv.gz' };
}

/** CSV, one line per sample; returned in parts so an hour of ECG is not built as one string. */
export function ecgCsv(chunks: EcgChunk[]): string[] {
  const t0 = chunks[0]?.startedAt ?? 0;
  const parts = ['epoch_ms,seconds,ecg_uV\n'];
  for (const c of chunks) {
    const n = c.uv.length;
    const dt = n > 1 ? (c.endedAt - c.startedAt) / (n - 1) : 0;
    let s = '';
    for (let i = 0; i < n; i++) {
      const t = c.startedAt + i * dt;
      s += `${t.toFixed(1)},${((t - t0) / 1000).toFixed(4)},${c.uv[i]}\n`;
    }
    parts.push(s);
  }
  return parts;
}
