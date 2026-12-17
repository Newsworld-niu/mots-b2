import { useState } from "react";
import { parseTotal } from "../store/daily";

type Props = {
  value: number | null;
  onChange: (n: number) => void;
  onUnlimited?: () => void;
  onPendingChange?: (pending: boolean) => void;
  presets: number[];
  min?: number;
  max: number;
  unit?: string;
  label: string;
};

/** Keep the raw draft until the learner confirms it. A new stored value invalidates the draft. */
export function CountPicker(props: Props) {
  return <Picker key={String(props.value)} {...props} />;
}

function Picker({ value, onChange, onUnlimited, onPendingChange, presets, min = 1, max, unit = "", label }: Props) {
  const custom = value !== null && !presets.includes(value);
  const [draft, setDraft] = useState<string>();
  const text = draft ?? (custom ? String(value) : "");
  const parsed = parseTotal(text, max);
  const bad = draft !== undefined && (parsed === undefined || parsed < min);
  const choose = (n: number | null) => {
    setDraft(undefined);
    onPendingChange?.(false);
    if (n === null) onUnlimited?.();
    else onChange(n);
  };
  const apply = () => {
    if (!bad && parsed !== undefined) choose(parsed);
  };
  return (
    <div className="count-picker" role="group" aria-label={label}>
      <div className="segmented">
        {(onUnlimited ? [null, ...presets] : presets).map(n => (
          <button key={String(n)} type="button" className={value === n && draft === undefined ? "is-on" : ""}
            aria-pressed={value === n && draft === undefined} onClick={() => choose(n)}>
            {n === null ? "不限" : n + unit}
          </button>
        ))}
      </div>
      <label className={`count-custom ${custom || draft !== undefined ? "is-on" : ""} ${bad ? "is-bad" : ""}`}>
        <span>自定</span>
        <input type="text" inputMode="numeric" value={text} placeholder="…" aria-invalid={bad}
          onChange={e => { setDraft(e.target.value); onPendingChange?.(true); }}
          onKeyDown={e => { if (e.key === "Enter") { e.preventDefault(); apply(); } }}
          aria-label={`${label}（${min}–${max}）`} />
      </label>
      {draft !== undefined && <button type="button" className="btn btn-ghost btn-sm" disabled={bad} onClick={apply}>确定</button>}
      {bad && <small role="alert" className="count-note">填 {min}–{max} 之间的整数</small>}
    </div>
  );
}
