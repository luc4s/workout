import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { exportBackup, importBackup } from '../db/backup';
import { db, deleteSession, saveSettings } from '../db/db';
import { deleteEcg, ecgDb, ecgOf } from '../db/ecg';
import { strap, type EcgFrame } from './ble';
import { ecgCsv, ecgFile, ecgRecorder, ecgStats, EcgTimeline } from './ecg';
import { ECG_START, parseControl, parseEcg, PMD_CONTROL, PMD_DATA, PMD_SERVICE } from './pmd';

const DT = 1000 / 130;

/** An ECG packet as the strap sends it: type, ns timestamp of the last sample, frame type, 24-bit samples. */
function packet(lastMs: number, uv: number[]): DataView {
  const d = new DataView(new ArrayBuffer(10 + uv.length * 3));
  d.setBigUint64(1, BigInt(Math.round(lastMs * 1e6)), true);
  uv.forEach((v, i) => {
    d.setInt16(10 + i * 3, v & 0xffff, true);
    d.setInt8(12 + i * 3, v >> 16);
  });
  return d;
}

/** A strap with heart rate and (optionally refused or missing) PMD. `running` survives disconnections, like the H10. */
function fakeH10(pmd: 'ok' | 'blocked' | 'missing' = 'ok') {
  const log: string[] = [];
  const h = { running: false, clock: 5_000_000, pmd, fail: 0, silent: 0 };
  const char = () => {
    const c = Object.assign(new EventTarget(), { value: undefined as DataView | undefined, startNotifications: async () => c, readValue: async () => new DataView(new Uint8Array([80]).buffer) });
    return c;
  };
  let control = char();
  let data = char();
  const emit = (c: ReturnType<typeof char>, v: DataView) => {
    c.value = v;
    c.dispatchEvent(new Event('characteristicvaluechanged'));
  };
  const write = async (b: Uint8Array) => {
    const op = b[0];
    log.push(op === 2 ? 'start' : 'stop');
    if (h.fail && h.fail--) throw Object.assign(new Error('GATT operation already in progress.'), { name: 'NetworkError' });
    if (h.silent && h.silent--) return;
    const status = op === 2 ? (h.running ? 6 : 0) : h.running ? 0 : 6;
    h.running = op === 2;
    queueMicrotask(() => emit(control, new DataView(new Uint8Array([0xf0, op, 0, status, 0]).buffer)));
  };
  const gatt = {
    connected: false,
    connect: async () => {
      gatt.connected = true;
      control = Object.assign(char(), { writeValueWithResponse: write });
      data = char();
      return gatt;
    },
    getPrimaryService: async (s: unknown) => {
      if (s === PMD_SERVICE && h.pmd !== 'ok') throw Object.assign(new Error('x'), { name: h.pmd === 'blocked' ? 'SecurityError' : 'NotFoundError' });
      return { getCharacteristic: async (c: unknown) => (c === PMD_CONTROL ? control : c === PMD_DATA ? data : char()) };
    },
    disconnect: () => {
      gatt.connected = false;
    },
  };
  const dev = Object.assign(new EventTarget(), { name: 'Polar H10 1234', gatt });
  return {
    dev,
    log,
    h,
    /** `n` samples, one every 1/130 s. */
    send: (n: number, value = 100) => {
      h.clock += n * DT;
      emit(data, packet(h.clock, Array.from({ length: n }, (_, i) => value + i)));
    },
    drop: () => {
      gatt.connected = false;
      dev.dispatchEvent(new Event('gattserverdisconnected'));
    },
  };
}

/** Web Locks as seen by one window; `other` is held by another one. */
function fakeLocks(other: { held: boolean }) {
  return { request: async (_: string, __: unknown, fn: (l: unknown) => unknown) => fn(other.held ? null : {}) };
}

function install(dev: unknown, locks?: unknown) {
  Object.defineProperty(globalThis, 'navigator', { value: { locks, bluetooth: { getDevices: async () => [dev], requestDevice: async () => dev } }, configurable: true });
}
const flush = async () => {
  for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
};
const store = new Map<string, string>();

beforeEach(async () => {
  store.clear();
  Object.defineProperty(globalThis, 'localStorage', {
    value: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v), removeItem: (k: string) => store.delete(k) },
    configurable: true,
  });
  await Promise.all([db.sessions.clear(), db.sets.clear(), db.kv.clear(), ecgDb.chunks.clear()]);
});
afterEach(async () => {
  await ecgRecorder.stop();
  await strap.disconnect();
  strap._reset();
});

describe('PMD protocol', () => {
  it('sends the documented start request', () => {
    expect([...ECG_START]).toEqual([0x02, 0x00, 0x00, 0x01, 0x82, 0x00, 0x01, 0x01, 0x0e, 0x00]);
  });
  it('reads 24-bit signed samples and the timestamp', () => {
    const uv = [0, 1, -1, 1500, -1500, 32768, -40000, 8388607, -8388608];
    const p = parseEcg(packet(834_000_000_000.25, uv))!;
    expect(p.uv).toEqual(uv);
    expect(p.sensorMs).toBeCloseTo(834_000_000_000.25, 2);
  });
  it('ignores packets that are not raw ECG', () => {
    const acc = packet(1, [1, 2]);
    acc.setUint8(0, 2);
    expect(parseEcg(acc)).toBeUndefined();
    const other = packet(1, [1, 2]);
    other.setUint8(9, 0x80);
    expect(parseEcg(other)).toBeUndefined();
    expect(parseControl(new DataView(new Uint8Array([0xf0, 2, 0, 10]).buffer))).toEqual({ op: 2, status: 10 });
    expect(parseControl(new DataView(new Uint8Array([0x0f, 2, 0, 0]).buffer))).toBeUndefined();
  });
});

describe('time line', () => {
  const frame = (lastMs: number, n: number, at: number, first = false): EcgFrame => ({ sensorMs: lastMs, uv: Array(n).fill(1), at, first });
  it('joins packets that follow on, also across a save', () => {
    const t = new EcgTimeline();
    t.add(frame(1000, 73, 50_000, true));
    t.add(frame(1000 + 73 * DT, 73, 50_600));
    const a = t.take();
    expect(a).toHaveLength(1);
    expect(a[0].uv).toHaveLength(146);
    expect(a[0].endedAt).toBeCloseTo(50_000 + 73 * DT, 3);
    t.add(frame(1000 + 146 * DT, 73, 51_100));
    const b = t.take();
    expect(b[0].startedAt - a[0].endedAt).toBeCloseTo(DT, 3);
  });
  it('a lost packet opens a gap; a changed strap clock does not move the time', () => {
    const t = new EcgTimeline();
    t.add(frame(1000, 73, 50_000, true));
    t.add(frame(1000 + 146 * DT, 73, 50_000 + 146 * DT));
    t.add(frame(9_000_000, 73, 52_000));
    const r = t.take();
    expect(r).toHaveLength(3);
    expect(r[1].startedAt - r[0].endedAt).toBeCloseTo(74 * DT, 3);
    expect(r[2].endedAt).toBe(52_000);
  });
});

describe('export', () => {
  it('is gzipped CSV that unpacks to exactly the same text', async () => {
    const uv = Int16Array.from({ length: 13_000 }, (_, i) => Math.round(900 * Math.sin(i / 20)));
    const chunks = [{ sessionId: 1, startedAt: 1_798_409_077_878, endedAt: 1_798_409_077_878 + (uv.length - 1) * DT, uv }];
    const csv = ecgCsv(chunks).join('');
    const { blob, ext } = await ecgFile(chunks);
    expect(ext).toBe('csv.gz');
    expect(blob.size).toBeLessThan(csv.length / 3);
    const back = await new Response(blob.stream().pipeThrough(new DecompressionStream('gzip'))).text();
    expect(back).toBe(csv);
  });
});

describe('restarted stream', () => {
  it('never steps back in time', () => {
    const t = new EcgTimeline();
    t.add({ sensorMs: 1000, uv: Array(73).fill(1), at: 50_000, first: true });
    t.add({ sensorMs: 1100, uv: Array(73).fill(1), at: 50_100, first: true });
    const [a, b] = t.take();
    expect(b.startedAt - a.endedAt).toBeCloseTo(DT, 3);
  });
});

describe('recording', () => {
  const session = (id: number, startedAt = Date.now()) => ({ id, templateId: 'A', variantId: 'x', startedAt, flags: {} }) as never;

  it('records a session when the setting is on, and stops the strap at the end', async () => {
    const h10 = fakeH10();
    install(h10.dev);
    strap._reset();
    await saveSettings({ ecgRecord: true });
    await strap.connect();
    await flush();
    expect(strap.state.ecg).toBe('ready');
    expect(h10.log).toEqual([]);
    await db.sessions.add(session(1));
    await ecgRecorder.start(1);
    await flush();
    expect(strap.state.ecg).toBe('starting');
    h10.send(73);
    h10.send(73, 40_000);
    expect(strap.state.ecg).toBe('on');
    await ecgRecorder.stop();
    await flush();
    expect(h10.log).toEqual(['start', 'stop']);
    expect(h10.h.running).toBe(false);
    expect(store.size).toBe(0);
    const chunks = await ecgOf(1);
    expect(ecgStats(chunks)).toMatchObject({ samples: 146, gaps: 0 });
    expect(chunks[0].uv[73]).toBe(40_000); // over 16 bits: kept as it is
    const lines = ecgCsv(chunks).join('').trim().split('\n');
    expect(lines).toHaveLength(147);
    expect(lines[0]).toBe('epoch_ms,seconds,ecg_uV');
    expect(lines[1]).toMatch(/^\d{13}\.\d,0\.0000,100$/);
  });

  it('does nothing when the setting is off', async () => {
    const h10 = fakeH10();
    install(h10.dev);
    strap._reset();
    await strap.connect();
    await ecgRecorder.start(1);
    await flush();
    expect(ecgRecorder.sessionId).toBeUndefined();
    expect(h10.log).toEqual([]);
  });

  it('a strap without the permission or without ECG still gives heart rate', async () => {
    for (const [pmd, ecg] of [['blocked', 'blocked'], ['missing', 'unsupported']] as const) {
      const h10 = fakeH10(pmd);
      install(h10.dev);
      strap._reset();
      await strap.connect();
      await strap.setEcg(true);
      await flush();
      expect(strap.state.status).toBe('on');
      expect(strap.state.ecg).toBe(ecg);
      expect(h10.log).toEqual([]);
    }
  });

  it('pairing again gives access and starts the stream that was waiting', async () => {
    const h10 = fakeH10('blocked');
    install(h10.dev);
    strap._reset();
    await strap.connect();
    await strap.setEcg(true);
    h10.h.pmd = 'ok';
    await strap.pairAgain();
    await flush();
    expect(strap.state.status).toBe('on');
    expect(h10.log).toEqual(['start']);
  });

  it('restarts a stream left running, and stops one nobody wants', async () => {
    const h10 = fakeH10();
    h10.h.running = true;
    store.set('ecg-streaming', '1');
    install(h10.dev);
    strap._reset();
    await strap.connect();
    await flush();
    expect(h10.log).toEqual(['stop']);
    expect(store.size).toBe(0);
    h10.h.running = true;
    await strap.setEcg(true);
    expect(h10.log).toEqual(['stop', 'start', 'stop', 'start']);
    await strap.disconnect();
    expect(h10.h.running).toBe(false);
    expect(strap.state.status).toBe('off');
  });

  it('tries a failed start again, and a failed stop', async () => {
    const h10 = fakeH10();
    install(h10.dev);
    strap._reset();
    await strap.connect();
    await flush();
    vi.useFakeTimers();
    try {
      h10.h.fail = 1;
      await strap.setEcg(true);
      expect(strap.state).toMatchObject({ status: 'on', ecg: 'error', ecgError: 'could not start: GATT operation already in progress' });
      await vi.advanceTimersByTimeAsync(3100);
      expect(h10.h.running).toBe(true);
      h10.send(73);
      expect(strap.state.ecg).toBe('on');
      h10.h.fail = 1;
      await strap.setEcg(false);
      expect(h10.h.running).toBe(true);
      expect(store.size).toBe(1);
      expect(strap.state.ecgError).toMatch(/^could not be stopped yet/);
      await vi.advanceTimersByTimeAsync(3100);
      expect(h10.h.running).toBe(false);
      expect(strap.state.ecg).toBe('ready');
      expect(store.size).toBe(0);
      // Gives up after a while instead of asking for ever.
      h10.h.fail = 100;
      await strap.setEcg(true);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(100 - h10.h.fail).toBe(6);
      h10.h.fail = 0;
      // No answer at all counts as a failure too.
      h10.h.silent = 1;
      void strap.setEcg(true);
      await vi.advanceTimersByTimeAsync(8200);
      expect(h10.h.running).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('leaves a stream alone while another window records it', async () => {
    const h10 = fakeH10();
    const other = { held: true };
    h10.h.running = true;
    store.set('ecg-streaming', '1');
    install(h10.dev, fakeLocks(other));
    strap._reset();
    await strap.connect();
    await flush();
    expect(h10.log).toEqual([]);
    await strap.setEcg(true);
    expect(strap.state.ecgError).toMatch(/another window/);
    expect(h10.log).toEqual([]);
    other.held = false; // that window was closed without stopping it
    await strap.setEcg(false);
    expect(h10.log).toEqual(['stop']);
    expect(store.size).toBe(0);
  });

  it('starts again after the strap was lost, with a gap', async () => {
    const h10 = fakeH10();
    install(h10.dev);
    strap._reset();
    await saveSettings({ ecgRecord: true });
    await strap.connect();
    await ecgRecorder.start(1);
    await flush();
    h10.send(73);
    h10.drop();
    expect(strap.state.ecg).toBeUndefined();
    await new Promise((r) => setTimeout(r, 1100));
    await flush();
    expect(strap.state.status).toBe('on');
    h10.send(73);
    await ecgRecorder.stop();
    expect(ecgStats(await ecgOf(1))).toMatchObject({ samples: 146, gaps: 1 });
  });

  it('goes with its session, stays out of the backup, and survives an import that keeps the session', async () => {
    const now = Date.now();
    await db.sessions.bulkAdd([session(1, now), session(2, now)]);
    const chunk = (sessionId: number, startedAt = now) => ({ sessionId, startedAt, endedAt: startedAt + 10, uv: new Int16Array([1, 2]) });
    await ecgDb.chunks.bulkAdd([chunk(1), chunk(2), chunk(3), chunk(1, now - 86_400_000)]);
    const backup = JSON.parse(JSON.stringify(await exportBackup()));
    expect(Object.keys(backup).sort()).toEqual(['app', 'exportedAt', 'kv', 'sessions', 'sets', 'version']);
    await importBackup(backup);
    expect((await ecgDb.chunks.toArray()).map((c) => c.sessionId).sort()).toEqual([1, 2]);
    await deleteSession(1);
    expect(await ecgOf(1)).toEqual([]);
    expect(await ecgOf(2)).toHaveLength(1);
    await deleteEcg(2);
    expect(await ecgDb.chunks.count()).toBe(0);
  });
});
