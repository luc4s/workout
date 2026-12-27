/**
 * Raw ECG recordings, in a database of their own: about 1 MB per hour, never read by the training
 * screens and never part of the JSON backup. The main database stays as it is.
 */
import Dexie, { type Table } from 'dexie';

/** An uninterrupted run of samples, evenly spaced between `startedAt` and `endedAt`. */
export interface EcgChunk {
  id?: number;
  sessionId: number;
  /** Time of the first / last sample, epoch ms (strap clock, anchored to the tablet's when the stream starts). */
  startedAt: number;
  endedAt: number;
  /** µV. 16 bits hold a normal ECG; a chunk with a larger value is kept in 32 so nothing is clipped. */
  uv: Int16Array | Int32Array;
}

class EcgDb extends Dexie {
  chunks!: Table<EcgChunk, number>;
  constructor() {
    super('workout-ecg');
    this.version(1).stores({ chunks: '++id, sessionId' });
  }
}

export const ecgDb = new EcgDb();

/** In time order. */
export async function ecgOf(sessionId: number): Promise<EcgChunk[]> {
  return (await ecgDb.chunks.where('sessionId').equals(sessionId).toArray()).sort((a, b) => a.startedAt - b.startedAt);
}

export async function deleteEcg(sessionId: number): Promise<void> {
  await ecgDb.chunks.where('sessionId').equals(sessionId).delete();
}

/** After an import: drop recordings that no longer belong to a session (same id, same time). */
export async function pruneEcg(sessions: { id?: number; startedAt: number; endedAt?: number }[]): Promise<void> {
  const byId = new Map(sessions.map((s) => [s.id, s]));
  const slack = 60_000;
  await ecgDb.chunks
    .filter((c) => {
      const s = byId.get(c.sessionId);
      return !s || c.startedAt < s.startedAt - slack || c.startedAt > (s.endedAt ?? Infinity) + slack;
    })
    .delete();
}
