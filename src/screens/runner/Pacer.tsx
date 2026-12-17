import { useEffect, useRef } from 'react';
import { sound } from '../../audio/cues';
import { pacerPosition } from '../../logic/rowing';

/**
 * Stroke-rate pacer: a marker sliding catch → finish (the drive, about a third of the stroke) and back
 * (the recovery) at the target rate, so you can row in time with it. Stroke 0 starts at `anchorMs`
 * (the start of the block), so it is the same after a reload. Optional click at every catch.
 */
export function Pacer(props: { spm: number; anchorMs: number; running: boolean; beat: boolean; onToggleBeat: () => void; liveSpm?: number }) {
  const { spm, anchorMs, running, beat, onToggleBeat, liveSpm } = props;
  const marker = useRef<HTMLSpanElement>(null);
  const track = useRef<HTMLDivElement>(null);
  const beatRef = useRef(beat);
  beatRef.current = beat;

  useEffect(() => {
    const m = marker.current;
    const tr = track.current;
    if (!m || !tr) return;
    if (!running) {
      m.style.left = '0%';
      tr.classList.remove('drive');
      return;
    }
    let raf = 0;
    let lastStroke = -1;
    const frame = () => {
      const p = pacerPosition(Date.now() - anchorMs, spm);
      m.style.left = `${(p.x * 82).toFixed(2)}%`;
      tr.classList.toggle('drive', p.drive);
      if (p.stroke !== lastStroke) {
        if (lastStroke >= 0 && beatRef.current) sound.play('beat');
        lastStroke = p.stroke;
      }
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }, [spm, anchorMs, running]);

  return (
    <div className="pacer">
      <div className="pacer-k num">
        Pacer <b>{spm}</b>
        {liveSpm !== undefined && <span className="faint"> · you {Math.round(liveSpm)}</span>}
      </div>
      <div className="pacer-track" ref={track} aria-hidden>
        <span className="pacer-end">catch</span>
        <span className="pacer-end finish">finish</span>
        <span className="pacer-marker" ref={marker} />
      </div>
      <button type="button" className={`pacer-beat${beat ? ' on' : ''}`} onClick={onToggleBeat} aria-label={beat ? 'Turn the pacer click off' : 'Click at every catch'} aria-pressed={beat}>
        {beat ? '♪ on' : '♪ off'}
      </button>
    </div>
  );
}
