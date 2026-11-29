import { useRef, useState } from "react";
import type { CSSProperties } from "react";

export const MOVIEPILOT_LANGUAGES = [
  ["zh", "中文"],
  ["en", "英语"],
  ["ja", "日语"],
  ["ko", "韩语"],
  ["fr", "法语"],
  ["de", "德语"],
  ["es", "西班牙语"],
  ["it", "意大利语"],
  ["ru", "俄语"],
  ["pt", "葡萄牙语"],
  ["ar", "阿拉伯语"],
  ["hi", "印地语"],
  ["th", "泰语"],
] as const;

export function ExploreCompactRating({
  rating,
  onRating,
}: {
  rating: number | null;
  onRating: (value: number | null) => void;
}) {
  const dragging = useRef(false);
  const [draft, setDraft] = useState<number | null>(null);
  const shown = draft ?? rating ?? 0;
  const id = "explore-compact-rating";
  const commit = (value: number) => {
    dragging.current = false;
    setDraft(null);
    onRating(value === 0 ? null : value);
  };

  return (
    <div className="mf-explore-filter-row">
      <label className="mf-explore-filter-label" htmlFor={id}>
        评分
      </label>
      <div className="mf-explore-rating-capsule">
        <output className={shown > 0 ? "is-active" : undefined} htmlFor={id}>
          <span aria-hidden="true">★</span>
          {shown === 0 ? "全部" : `≥ ${shown}`}
        </output>
        <input
          id={id}
          type="range"
          min="0"
          max="10"
          step="1"
          value={shown}
          style={{ "--rating-fill": `${shown * 10}%` } as CSSProperties}
          aria-label="最低评分"
          aria-valuetext={shown === 0 ? "全部" : `${shown} 分以上`}
          onPointerDown={(event) => {
            dragging.current = true;
            setDraft(event.currentTarget.valueAsNumber);
          }}
          onPointerUp={(event) => commit(event.currentTarget.valueAsNumber)}
          onPointerCancel={() => {
            dragging.current = false;
            setDraft(null);
          }}
          onBlur={(event) => {
            if (dragging.current) commit(event.currentTarget.valueAsNumber);
          }}
          onChange={(event) => {
            const value = event.currentTarget.valueAsNumber;
            if (dragging.current) setDraft(value);
            else commit(value);
          }}
        />
      </div>
    </div>
  );
}
