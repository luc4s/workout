import { IconCheck } from '../../components/icons';

/** One weight to prepare before the session: tick it off, or change it. */
export function WeightRow(props: {
  name: string;
  kg: number;
  step: number;
  suggested?: number;
  last?: number;
  ready: boolean;
  onReady: () => void;
  onChange: (kg: number) => void;
}) {
  const { name, kg, step, suggested, last, ready, onReady, onChange } = props;
  let hint: string;
  if (last === undefined) hint = 'First time — pick a weight you can move for the whole range';
  else if (kg > last) hint = `Up from ${last} kg last time`;
  else if (kg < last) hint = `Down from ${last} kg last time`;
  else hint = 'Same as last time';
  if (suggested !== undefined && suggested !== kg) hint += ` · suggested ${suggested} kg`;
  const set = (v: number) => onChange(Math.max(0, Math.round(v * 100) / 100));

  return (
    <div className={`weight-row${ready ? ' ready' : ''}`}>
      <button type="button" className="weight-check" onClick={onReady} aria-pressed={ready} aria-label={`${name} weight ready`}>
        {ready && <IconCheck width={20} height={20} />}
      </button>
      <div className="weight-name">
        <div style={{ fontWeight: 650 }}>{name}</div>
        <div className={`weight-hint${last !== undefined && kg > last ? ' up' : ''}`}>{hint}</div>
      </div>
      <div className="weight-picker">
        <button type="button" onClick={() => set(kg - step)} aria-label={`Less weight for ${name}`}>
          −
        </button>
        <div className="weight-value num">
          {kg}
          <small>kg</small>
        </div>
        <button type="button" onClick={() => set(kg + step)} aria-label={`More weight for ${name}`}>
          +
        </button>
      </div>
    </div>
  );
}
