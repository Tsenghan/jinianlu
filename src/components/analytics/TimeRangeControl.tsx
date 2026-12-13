import React, { useEffect, useState } from 'react';

export type RangeMode = 'all' | 'r3' | 'r5' | 'custom';

interface TimeRangeControlProps {
  mode: RangeMode;
  yearFrom: number | null;
  yearTo: number | null;
  /** Data bounds used to prefill the custom range. */
  dataMinYear: number;
  dataMaxYear: number;
  currentYear: number;
  onChange: (yf: number | null, yt: number | null) => void;
}

const YEAR_MIN = 1950;
const YEAR_MAX = 2100;

function validYear(raw: string): number | null {
  if (!/^\d{4}$/.test(raw.trim())) return null;
  const n = Number(raw.trim());
  return n >= YEAR_MIN && n <= YEAR_MAX ? n : null;
}

const segBase =
  'h-8 px-3 text-xs font-medium transition-colors cursor-pointer border-r border-[#E2DDD3] last:border-r-0';

/** Segmented 全部 / 近3年 / 近5年 / 自定义 selector with from–to year inputs. */
export function TimeRangeControl({
  mode,
  yearFrom,
  yearTo,
  dataMinYear,
  dataMaxYear,
  currentYear,
  onChange,
}: TimeRangeControlProps) {
  const [customOpen, setCustomOpen] = useState(mode === 'custom');
  const [draftFrom, setDraftFrom] = useState(yearFrom != null ? String(yearFrom) : '');
  const [draftTo, setDraftTo] = useState(yearTo != null ? String(yearTo) : '');

  // Keep drafts in sync with URL state (back/forward, preset clicks, "清除时间范围").
  useEffect(() => {
    setDraftFrom(yearFrom != null ? String(yearFrom) : '');
    setDraftTo(yearTo != null ? String(yearTo) : '');
    if (mode === 'custom') setCustomOpen(true);
  }, [yearFrom, yearTo, mode]);

  const showCustom = customOpen || mode === 'custom';

  const options: Array<{ key: RangeMode; label: string }> = [
    { key: 'all', label: '全部' },
    { key: 'r3', label: '近3年' },
    { key: 'r5', label: '近5年' },
    { key: 'custom', label: '自定义' },
  ];

  const select = (key: RangeMode) => {
    if (key === 'custom') {
      setCustomOpen(true);
      if (mode !== 'custom') {
        const lo = Math.min(dataMinYear, dataMaxYear);
        const hi = Math.max(dataMinYear, dataMaxYear);
        onChange(lo, hi);
      }
      return;
    }
    setCustomOpen(false);
    if (key === 'all') onChange(null, null);
    else if (key === 'r3') onChange(currentYear - 2, null);
    else onChange(currentYear - 4, null);
  };

  const commitFrom = (raw: string, final: boolean) => {
    setDraftFrom(raw);
    if (raw.trim() === '') {
      if (final) onChange(null, yearTo);
      return;
    }
    const y = validYear(raw);
    if (y != null) onChange(y, yearTo);
    else if (final) setDraftFrom(yearFrom != null ? String(yearFrom) : '');
  };

  const commitTo = (raw: string, final: boolean) => {
    setDraftTo(raw);
    if (raw.trim() === '') {
      if (final) onChange(yearFrom, null);
      return;
    }
    const y = validYear(raw);
    if (y != null) onChange(yearFrom, y);
    else if (final) setDraftTo(yearTo != null ? String(yearTo) : '');
  };

  const activeKey: RangeMode = showCustom ? 'custom' : mode;

  return (
    <div className="flex flex-wrap items-center gap-2">
      <div role="group" aria-label="时间范围" className="inline-flex border border-[#E2DDD3] bg-white">
        {options.map((o) => {
          const active = activeKey === o.key;
          return (
            <button
              key={o.key}
              type="button"
              aria-pressed={active}
              onClick={() => select(o.key)}
              className={`${segBase} ${
                active ? 'bg-[#1C1917] text-[#F8F6F1]' : 'text-[#57534E] hover:text-[#1C1917] hover:bg-[#F8F6F1]'
              }`}
            >
              {o.label}
            </button>
          );
        })}
      </div>
      {showCustom && (
        <div className="inline-flex items-center gap-1.5 text-xs text-[#57534E]">
          <label htmlFor="analytics-year-from" className="sr-only">
            起始年份
          </label>
          <input
            id="analytics-year-from"
            type="number"
            inputMode="numeric"
            min={YEAR_MIN}
            max={YEAR_MAX}
            placeholder="起始年"
            value={draftFrom}
            onChange={(e) => commitFrom(e.target.value, false)}
            onBlur={(e) => commitFrom(e.target.value, true)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') commitFrom((e.target as HTMLInputElement).value, true);
            }}
            className="w-20 h-8 px-2 tabular-num bg-white border border-[#E2DDD3] text-[#1C1917] focus:outline-none focus:border-[#1E3A5F]"
          />
          <span aria-hidden="true">—</span>
          <label htmlFor="analytics-year-to" className="sr-only">
            截止年份
          </label>
          <input
            id="analytics-year-to"
            type="number"
            inputMode="numeric"
            min={YEAR_MIN}
            max={YEAR_MAX}
            placeholder="截止年"
            value={draftTo}
            onChange={(e) => commitTo(e.target.value, false)}
            onBlur={(e) => commitTo(e.target.value, true)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') commitTo((e.target as HTMLInputElement).value, true);
            }}
            className="w-20 h-8 px-2 tabular-num bg-white border border-[#E2DDD3] text-[#1C1917] focus:outline-none focus:border-[#1E3A5F]"
          />
        </div>
      )}
    </div>
  );
}
