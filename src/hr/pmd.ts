/**
 * Polar Measurement Data (PMD) protocol, the part needed for the H10's raw ECG. Pure functions.
 * Source: Polar's "online measurement" specification (polarofficial/polar-ble-sdk,
 * technical_documentation/online_measurement.pdf) and the BleakHeart reader.
 */
export const PMD_SERVICE = 'fb005c80-02e7-f387-1cad-8acd2d8df0c8';
export const PMD_CONTROL = 'fb005c81-02e7-f387-1cad-8acd2d8df0c8';
export const PMD_DATA = 'fb005c82-02e7-f387-1cad-8acd2d8df0c8';

/** The only ECG rate the H10 offers. */
export const ECG_HZ = 130;

const ECG = 0x00;
export const OP_START = 0x02;
export const OP_STOP = 0x03;

/** Start ECG: sample rate 130 Hz (setting 0), resolution 14 bit (setting 1), 16-bit little-endian values. */
export const ECG_START = new Uint8Array([OP_START, ECG, 0x00, 0x01, ECG_HZ, 0x00, 0x01, 0x01, 14, 0x00]);
export const ECG_STOP = new Uint8Array([OP_STOP, ECG]);

export const PMD_OK = 0;
export const PMD_ALREADY = 6;
const ERRORS = [
  'ok',
  'command not supported',
  'measurement type not known',
  'not supported',
  'invalid length',
  'invalid parameter',
  'already in that state',
  'invalid resolution',
  'invalid sample rate',
  'invalid range',
  'connection packets too small (MTU)',
  'invalid number of channels',
  'invalid state',
  'device is charging',
];
export const pmdError = (code: number) => ERRORS[code] ?? `error ${code}`;

/** Reply of the control point (0xF0, op, measurement, status); undefined when it is not about ECG. */
export function parseControl(d: DataView): { op: number; status: number } | undefined {
  if (d.byteLength < 4 || d.getUint8(0) !== 0xf0 || d.getUint8(2) !== ECG) return undefined;
  return { op: d.getUint8(1), status: d.getUint8(3) };
}

/** One ECG packet: samples in µV; `sensorMs` is the strap's clock at the last sample. */
export function parseEcg(d: DataView): { sensorMs: number; uv: number[] } | undefined {
  // Type, 64-bit timestamp (ns), frame type 0, then 24-bit signed values.
  if (d.byteLength < 13 || d.getUint8(0) !== ECG || d.getUint8(9) !== 0) return undefined;
  const sensorMs = (d.getUint32(5, true) * 2 ** 32 + d.getUint32(1, true)) / 1e6;
  const uv: number[] = [];
  for (let i = 10; i + 2 < d.byteLength; i += 3) uv.push(d.getUint16(i, true) | (d.getInt8(i + 2) << 16));
  return { sensorMs, uv };
}
