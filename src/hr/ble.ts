import { isPlausibleSample } from './metrics';
import { ECG_START, ECG_STOP, OP_START, OP_STOP, parseControl, parseEcg, PMD_ALREADY, PMD_CONTROL, PMD_DATA, PMD_OK, PMD_SERVICE, pmdError } from './pmd';

/**
 * Web Bluetooth client for a heart-rate strap (Polar H10 or any strap with the standard
 * Heart Rate Service). One connection for the whole app; views subscribe to samples and status.
 * Works in Chrome on Android / desktop; `isBluetoothSupported()` is false elsewhere.
 */

export interface HrSample {
  bpm: number;
  /** RR intervals in ms (may be empty: the strap sends them when it has them). */
  rr: number[];
  /** Sensor-contact flag when the strap reports it. */
  contact?: boolean;
  /** Energy expended (kJ) when the strap reports it. */
  energy?: number;
  at: number;
}

/** Parse a Heart Rate Measurement (0x2A37) value. */
export function parseHeartRate(data: DataView, at = Date.now()): HrSample {
  const flags = data.getUint8(0);
  const wide = (flags & 0x01) !== 0;
  const contactSupported = (flags & 0x04) !== 0;
  const contact = contactSupported ? (flags & 0x02) !== 0 : undefined;
  const hasEnergy = (flags & 0x08) !== 0;
  const hasRr = (flags & 0x10) !== 0;
  let i = 1;
  const bpm = wide ? data.getUint16(i, true) : data.getUint8(i);
  i += wide ? 2 : 1;
  let energy: number | undefined;
  if (hasEnergy) {
    energy = data.getUint16(i, true);
    i += 2;
  }
  const rr: number[] = [];
  if (hasRr) {
    for (; i + 1 < data.byteLength; i += 2) rr.push(Math.round((data.getUint16(i, true) / 1024) * 1000));
  }
  return { bpm, rr, contact, energy, at };
}

/** `waiting`: a remembered strap is not around yet; it connects by itself as soon as it advertises. */
export type StrapStatus = 'unsupported' | 'off' | 'connecting' | 'waiting' | 'on' | 'lost';

export interface StrapState {
  status: StrapStatus;
  deviceName?: string;
  bpm?: number;
  contact?: boolean;
  battery?: number;
  lastAt?: number;
  error?: string;
  /** Raw ECG (Polar H10), known once connected. */
  ecg?: EcgStatus;
  ecgError?: string;
}

/**
 * `blocked`: the strap was paired before the app asked for ECG, so the browser refuses it until it is
 * paired again. `unsupported`: this strap has no ECG stream. `on` only once samples arrive.
 */
export type EcgStatus = 'blocked' | 'unsupported' | 'ready' | 'starting' | 'on' | 'error';

export interface EcgFrame {
  uv: number[];
  /** Strap clock at the last sample, ms. */
  sensorMs: number;
  at: number;
  /** First packet since the stream was started. */
  first: boolean;
}

const PICKER: RequestDeviceOptions = { filters: [{ services: ['heart_rate'] }], optionalServices: ['battery_service', PMD_SERVICE] };

/**
 * Set while an ECG stream may be running on the strap. An H10 left streaming stays awake until its
 * battery is empty (Polar's known issue), so a stream cut by a crash is stopped at the next connection.
 */
const ECG_FLAG = 'ecg-streaming';
const ecgFlag = {
  get: () => {
    try {
      return localStorage.getItem(ECG_FLAG) !== null;
    } catch {
      return false;
    }
  },
  set: (on: boolean) => {
    try {
      if (on) localStorage.setItem(ECG_FLAG, '1');
      else localStorage.removeItem(ECG_FLAG);
    } catch {
      /* no storage */
    }
  },
};

/**
 * Held by the window that streams, so a second window does not take a live stream for a leftover one.
 * The browser releases it when the window closes or crashes.
 */
const ecgLock = {
  release: undefined as (() => void) | undefined,
  /** False when another window has it. */
  take(): Promise<boolean> {
    const locks = typeof navigator === 'undefined' ? undefined : navigator.locks;
    if (this.release || !locks) return Promise.resolve(true);
    return new Promise((resolve) => {
      locks
        .request(ECG_FLAG, { ifAvailable: true }, (lock) => {
          resolve(!!lock);
          return lock ? new Promise<void>((r) => (this.release = r)) : undefined;
        })
        .catch(() => resolve(true));
    });
  },
  drop() {
    this.release?.();
    this.release = undefined;
  },
};

/** A failed ECG start or stop is tried again, this many times and this far apart. */
const ECG_RETRIES = 5;
const ECG_RETRY_MS = 3000;

type SampleListener = (s: HrSample) => void;
type StateListener = (s: StrapState) => void;
type EcgListener = (f: EcgFrame) => void;

export function isBluetoothSupported(): boolean {
  return typeof navigator !== 'undefined' && !!navigator.bluetooth;
}

type KnownBluetooth = Bluetooth & { getDevices?: () => Promise<BluetoothDevice[]> };
type WatchableDevice = BluetoothDevice & { watchAdvertisements?: (o?: { signal?: AbortSignal }) => Promise<void> };

/**
 * What this browser allows for devices paired before: `auto` reconnects without a tap (it lists the
 * devices this site was allowed to use), `tap` needs the Connect button each visit, `none` has no
 * Web Bluetooth at all.
 */
export function reconnectSupport(): 'auto' | 'tap' | 'none' {
  if (!isBluetoothSupported()) return 'none';
  return (navigator.bluetooth as KnownBluetooth).getDevices ? 'auto' : 'tap';
}

/**
 * Wait for a remembered device (by name) to advertise, then hand it to `onSeen` once — Chrome's
 * pattern for reconnecting without a tap: connecting to a device that is asleep just times out.
 * Resolves to a stop function, or undefined when the browser cannot watch for it.
 * Shared by the strap and the rowing console (src/rower/ble.ts).
 */
export async function watchKnownDevice(name: string, onSeen: (d: BluetoothDevice) => void): Promise<(() => void) | undefined> {
  if (!isBluetoothSupported()) return undefined;
  const nav = navigator.bluetooth as KnownBluetooth;
  if (!nav.getDevices) return undefined;
  let d: WatchableDevice | undefined;
  try {
    d = (await nav.getDevices()).find((x) => x.name === name);
  } catch {
    return undefined;
  }
  if (!d || typeof d.watchAdvertisements !== 'function') return undefined;
  const device = d;
  const ac = new AbortController();
  const stop = () => {
    ac.abort();
    device.removeEventListener('advertisementreceived', seen);
  };
  const seen = () => {
    stop();
    onSeen(device);
  };
  device.addEventListener('advertisementreceived', seen);
  try {
    await device.watchAdvertisements!({ signal: ac.signal });
  } catch {
    device.removeEventListener('advertisementreceived', seen);
    return undefined;
  }
  return stop;
}

class Strap {
  state: StrapState = { status: isBluetoothSupported() ? 'off' : 'unsupported' };
  private device?: BluetoothDevice;
  private sampleListeners = new Set<SampleListener>();
  private stateListeners = new Set<StateListener>();
  private wantConnected = false;
  private retryTimer?: ReturnType<typeof setTimeout>;
  private retries = 0;
  private stopWatch?: () => void;
  private ecgListeners = new Set<EcgListener>();
  private wantEcg = false;
  /** Disconnecting: the stream is stopped first, whatever is wanted. */
  private ecgHold = false;
  private ecgActive = false;
  private ecgFirst = false;
  /** This window started a stream and the strap has not confirmed its stop. */
  private ecgOpen = false;
  private ecgTries = 0;
  private ecgRetry?: ReturnType<typeof setTimeout>;
  private ecgQueue: Promise<void> = Promise.resolve();
  private pmd?: { control: BluetoothRemoteGATTCharacteristic; data: BluetoothRemoteGATTCharacteristic };
  private onReply?: (r: { op: number; status: number }) => void;

  onSample(fn: SampleListener): () => void {
    this.sampleListeners.add(fn);
    return () => this.sampleListeners.delete(fn);
  }

  onState(fn: StateListener): () => void {
    this.stateListeners.add(fn);
    fn(this.state);
    return () => this.stateListeners.delete(fn);
  }

  private set(patch: Partial<StrapState>) {
    this.state = { ...this.state, ...patch };
    for (const fn of this.stateListeners) fn(this.state);
  }

  /**
   * Connect: first a strap this origin already knows (no picker), else the system picker
   * (needs a user gesture). `knownName` narrows the known-device lookup.
   */
  async connect(knownName?: string): Promise<void> {
    if (!isBluetoothSupported()) {
      this.set({ status: 'unsupported' });
      return;
    }
    this.stopWatching();
    this.wantConnected = true;
    this.set({ status: 'connecting', error: undefined });
    try {
      let device = await this.knownDevice(knownName);
      if (!device) {
        device = await navigator.bluetooth.requestDevice(PICKER);
      }
      await this.attach(device);
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      this.wantConnected = false;
      this.set({ status: 'off', error: /cancel/i.test(message) ? undefined : message });
    }
  }

  /**
   * Show the picker for a strap that is already known: the only way to be allowed its ECG when it was
   * paired without. Needs a user gesture. Cancelling goes back to the strap as it was.
   */
  async pairAgain(): Promise<void> {
    if (!isBluetoothSupported()) return;
    this.stopWatching();
    const old = this.device;
    this.wantConnected = false;
    this.drop();
    this.set({ status: 'connecting', error: undefined, bpm: undefined });
    let device: BluetoothDevice | undefined;
    try {
      // Straight after the tap, before anything is awaited.
      device = await navigator.bluetooth.requestDevice(PICKER);
    } catch {
      device = old;
    }
    if (!device) {
      this.set({ status: 'off' });
      return;
    }
    this.wantConnected = true;
    try {
      await this.attach(device);
    } catch (e) {
      this.wantConnected = false;
      this.set({ status: 'off', error: e instanceof Error ? e.message : String(e) });
    }
  }

  /**
   * Reconnect to a strap this origin already knows, without the picker (no user gesture needed).
   * Where the browser can, it waits for the strap to advertise (status `waiting`) and connects the
   * moment it is worn; otherwise it tries a direct connection once.
   */
  async autoConnect(knownName?: string): Promise<boolean> {
    const st = this.state.status;
    if (!isBluetoothSupported() || st === 'on' || st === 'connecting' || st === 'waiting') return st === 'on';
    if (!knownName) return false;
    this.set({ status: 'connecting', error: undefined });
    const stop = await watchKnownDevice(knownName, (d) => this.onSeen(d, knownName));
    if (stop) {
      this.stopWatch = stop;
      if (this.state.status === 'connecting') this.set({ status: 'waiting' });
      return false;
    }
    try {
      const device = await this.knownDevice(knownName);
      if (!device) {
        this.set({ status: 'off' });
        return false;
      }
      this.wantConnected = true;
      await this.attach(device);
      return true;
    } catch {
      this.set({ status: 'off' });
      return false;
    }
  }

  /** A remembered strap advertised: connect to it, or keep waiting if that fails. */
  private onSeen = async (device: BluetoothDevice, name: string) => {
    this.stopWatch = undefined;
    if (this.state.status === 'on') return;
    this.wantConnected = true;
    this.set({ status: 'connecting' });
    try {
      await this.attach(device);
    } catch {
      this.wantConnected = false;
      this.set({ status: 'off' });
      void this.autoConnect(name);
    }
  };

  private stopWatching() {
    this.stopWatch?.();
    this.stopWatch = undefined;
  }

  private async knownDevice(name?: string): Promise<BluetoothDevice | undefined> {
    const nav = navigator.bluetooth as KnownBluetooth;
    if (!nav.getDevices) return undefined;
    try {
      const devices = await nav.getDevices();
      const candidates = name ? devices.filter((d) => d.name === name) : devices;
      for (const d of candidates) {
        try {
          const server = await d.gatt?.connect();
          // The origin may also know the rowing console: only a device with the heart-rate service counts.
          await server?.getPrimaryService('heart_rate');
          return d;
        } catch {
          /* out of range or asleep — try the next one / the picker */
        }
      }
    } catch {
      /* getDevices refused */
    }
    return undefined;
  }

  private async attach(device: BluetoothDevice) {
    this.device = device;
    this.ecgHold = false;
    this.resetEcg();
    device.addEventListener('gattserverdisconnected', this.onDisconnected);
    const server = device.gatt!.connected ? device.gatt! : await device.gatt!.connect();
    const hr = await server.getPrimaryService('heart_rate');
    const ch = await hr.getCharacteristic('heart_rate_measurement');
    ch.addEventListener('characteristicvaluechanged', this.onValue);
    await ch.startNotifications();
    this.retries = 0;
    this.set({ status: 'on', deviceName: device.name, error: undefined });
    // One GATT request at a time: the ECG only after the battery.
    void this.readBattery(server)
      .catch(() => undefined)
      .then(() => this.syncEcg());
  }

  /* ---------------- raw ECG ---------------- */

  onEcg(fn: EcgListener): () => void {
    this.ecgListeners.add(fn);
    return () => this.ecgListeners.delete(fn);
  }

  /** Ask for the ECG stream (or stop it); it also starts again after a reconnection. Never throws. */
  setEcg(on: boolean): Promise<void> {
    this.wantEcg = on;
    this.ecgTries = 0;
    return this.syncEcg();
  }

  private resetEcg() {
    this.pmd = undefined;
    this.ecgActive = false;
    this.ecgTries = 0;
    clearTimeout(this.ecgRetry);
    if (this.state.ecg) this.set({ ecg: undefined, ecgError: undefined });
  }

  private syncEcg(): Promise<void> {
    clearTimeout(this.ecgRetry);
    this.ecgQueue = this.ecgQueue.then(async () => {
      try {
        await this.applyEcg();
        this.ecgTries = 0;
      } catch (e) {
        if (!this.device?.gatt?.connected) return;
        const what = this.wantEcg && !this.ecgHold ? 'could not start' : 'could not be stopped yet';
        this.set({ ecg: 'error', ecgError: `${what}: ${(e instanceof Error ? e.message : String(e)).replace(/\.$/, '')}` });
        if (this.ecgTries++ < ECG_RETRIES) this.ecgRetry = setTimeout(() => void this.syncEcg(), ECG_RETRY_MS);
      }
    });
    return this.ecgQueue;
  }

  private async applyEcg() {
    const server = this.device?.gatt;
    if (!server?.connected || this.state.status !== 'on') return;
    if (!this.pmd) {
      if (this.state.ecg === 'blocked' || this.state.ecg === 'unsupported') return;
      let service: BluetoothRemoteGATTService;
      try {
        service = await server.getPrimaryService(PMD_SERVICE);
      } catch (e) {
        const name = (e as { name?: string } | undefined)?.name;
        if (name === 'NetworkError') throw e;
        this.set({ ecg: name === 'SecurityError' ? 'blocked' : 'unsupported' });
        return;
      }
      this.pmd = { control: await service.getCharacteristic(PMD_CONTROL), data: await service.getCharacteristic(PMD_DATA) };
      this.set({ ecg: 'ready', ecgError: undefined });
    }
    const want = this.wantEcg && !this.ecgHold;
    if (want && !this.ecgActive) {
      const { control, data } = this.pmd;
      if (!(await ecgLock.take())) throw new Error('another window of the app is recording it');
      this.set({ ecg: 'starting', ecgError: undefined });
      control.addEventListener('characteristicvaluechanged', this.onControl);
      data.addEventListener('characteristicvaluechanged', this.onEcgData);
      await control.startNotifications();
      await data.startNotifications();
      ecgFlag.set(true);
      this.ecgFirst = true;
      this.ecgOpen = true;
      this.ecgActive = true;
      try {
        let status = await this.command(ECG_START, OP_START);
        if (status === PMD_ALREADY) {
          // Left running by an earlier connection: start it afresh for this one.
          await this.command(ECG_STOP, OP_STOP);
          this.ecgFirst = true;
          status = await this.command(ECG_START, OP_START);
        }
        if (status !== PMD_OK && status !== PMD_ALREADY) throw new Error(pmdError(status));
      } catch (e) {
        // Samples are coming in: only the answer was lost.
        if (this.ecgActive && !this.ecgFirst) return;
        // Whether it runs is not known: the flag stays until a stop is confirmed.
        this.ecgActive = false;
        throw e;
      }
    } else if (!want && (this.ecgOpen || ecgFlag.get())) {
      // Not started here: a leftover, unless another window is recording right now.
      if (!(await ecgLock.take())) return;
      const { control } = this.pmd;
      if (!this.ecgActive) {
        control.addEventListener('characteristicvaluechanged', this.onControl);
        await control.startNotifications();
      }
      this.ecgActive = false;
      const status = await this.command(ECG_STOP, OP_STOP);
      if (status !== PMD_OK && status !== PMD_ALREADY) throw new Error(pmdError(status));
      this.ecgOpen = false;
      ecgFlag.set(false);
      ecgLock.drop();
      this.set({ ecg: 'ready', ecgError: undefined });
    }
  }

  /** Write to the control point and wait for the strap's answer. */
  private async command(bytes: Uint8Array, op: number): Promise<number> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const reply = new Promise<number>((resolve, reject) => {
      timer = setTimeout(() => reject(new Error('The strap did not answer.')), 5000);
      this.onReply = (r) => {
        if (r.op === op) resolve(r.status);
      };
    });
    reply.catch(() => undefined);
    try {
      await this.pmd!.control.writeValueWithResponse(bytes);
      return await reply;
    } finally {
      clearTimeout(timer);
      this.onReply = undefined;
    }
  }

  private onControl = (ev: Event) => {
    const v = (ev.target as BluetoothRemoteGATTCharacteristic).value;
    const r = v && parseControl(v);
    if (r) this.onReply?.(r);
  };

  private onEcgData = (ev: Event) => {
    const v = (ev.target as BluetoothRemoteGATTCharacteristic).value;
    const p = v && parseEcg(v);
    if (!p || !this.ecgActive) return;
    const frame: EcgFrame = { ...p, at: Date.now(), first: this.ecgFirst };
    this.ecgFirst = false;
    if (this.state.ecg !== 'on') this.set({ ecg: 'on', ecgError: undefined });
    for (const fn of this.ecgListeners) fn(frame);
  };

  /**
   * The page is going away: ask the strap to stop, without waiting (nothing can be awaited here). The
   * flag stays, so the next connection makes sure.
   */
  private onPageHide = () => {
    if (!this.ecgOpen || !this.pmd) return;
    this.ecgActive = false;
    this.pmd.control.writeValueWithResponse(ECG_STOP).catch(() => undefined);
  };

  constructor() {
    if (typeof window === 'undefined') return;
    window.addEventListener('pagehide', this.onPageHide);
    window.addEventListener('pageshow', () => void this.syncEcg());
  }

  private async readBattery(server: BluetoothRemoteGATTServer) {
    const svc = await server.getPrimaryService('battery_service');
    const ch = await svc.getCharacteristic('battery_level');
    const v = await ch.readValue();
    this.set({ battery: v.getUint8(0) });
  }

  private onValue = (ev: Event) => {
    const ch = ev.target as BluetoothRemoteGATTCharacteristic;
    if (!ch.value) return;
    const s = parseHeartRate(ch.value);
    this.set({ bpm: isPlausibleSample(s) ? s.bpm : undefined, contact: s.contact, lastAt: s.at });
    for (const fn of this.sampleListeners) fn(s);
  };

  private onDisconnected = () => {
    this.resetEcg();
    if (!this.wantConnected) {
      this.set({ status: 'off', bpm: undefined });
      return;
    }
    this.set({ status: 'lost', bpm: undefined });
    const delay = Math.min(16_000, 1000 * 2 ** this.retries++);
    this.retryTimer = setTimeout(() => this.reconnect(), delay);
  };

  private async reconnect() {
    if (!this.wantConnected || !this.device) return;
    try {
      await this.attach(this.device);
    } catch {
      if (this.retries < 8) this.onDisconnected();
      else this.set({ status: 'lost', error: 'Strap not found — tap to reconnect.' });
    }
  }

  /** Let go of the current device without the reconnection logic noticing. */
  private drop() {
    const d = this.device;
    this.device = undefined;
    this.resetEcg();
    if (!d) return;
    d.removeEventListener('gattserverdisconnected', this.onDisconnected);
    try {
      d.gatt?.disconnect();
    } catch {
      /* already gone */
    }
  }

  async disconnect() {
    this.wantConnected = false;
    this.stopWatching();
    if (this.retryTimer) clearTimeout(this.retryTimer);
    if (this.ecgOpen && this.pmd) {
      this.ecgHold = true;
      await Promise.race([this.syncEcg(), new Promise((r) => setTimeout(r, 3000))]);
      if (this.wantConnected) return; // connected again meanwhile
    }
    this.drop();
    this.set({ status: isBluetoothSupported() ? 'off' : 'unsupported', bpm: undefined, battery: undefined });
  }

  /** Reset for tests. */
  _reset() {
    this.sampleListeners.clear();
    this.stateListeners.clear();
    this.ecgListeners.clear();
    this.wantEcg = false;
    this.ecgHold = false;
    this.ecgActive = false;
    this.ecgOpen = false;
    this.ecgTries = 0;
    clearTimeout(this.ecgRetry);
    ecgLock.drop();
    this.pmd = undefined;
    this.ecgQueue = Promise.resolve();
    this.device = undefined;
    this.wantConnected = false;
    this.state = { status: isBluetoothSupported() ? 'off' : 'unsupported' };
  }
}

export const strap = new Strap();
