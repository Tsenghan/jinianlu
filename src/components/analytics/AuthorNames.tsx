import React from 'react';
import { Contributor } from '../../types/archive';

const EXTERNAL_TIP = '外部作者：仅记录署名，不计入统计';

interface AuthorNamesProps {
  contributors: Contributor[];
  /** Internal member to emphasise (current perspective). Never matches external authors. */
  highlightMemberId?: string | null;
  className?: string;
  /** Hide the "外部" tag (still muted) – for very compact lines. */
  compact?: boolean;
}

/**
 * Renders an ordered author list. External authors (memberId === '') are shown muted with a small
 * bordered "外部" tag and a tooltip; they are never highlighted or clickable.
 */
export function AuthorNames({ contributors, highlightMemberId, className, compact }: AuthorNamesProps) {
  const ordered = [...contributors].sort((a, b) => (a.rank || 0) - (b.rank || 0));
  if (ordered.length === 0) return <span className={className}>未录入署名</span>;
  return (
    <span className={className}>
      {ordered.map((c, idx) => {
        const external = !c.memberId;
        const highlighted = !external && !!highlightMemberId && c.memberId === highlightMemberId;
        return (
          <React.Fragment key={`${c.memberId || 'ext'}-${c.rank}-${idx}`}>
            {idx > 0 && <span aria-hidden="true">、</span>}
            {external ? (
              <span className="text-[#78716C]" title={EXTERNAL_TIP}>
                {c.name}
                {!compact && (
                  <span className="ml-0.5 align-middle inline-block px-0.5 leading-[14px] text-[10px] border border-[#D6D0C4] text-[#78716C]">
                    外部
                  </span>
                )}
                <span className="sr-only">（外部作者，不计入统计）</span>
              </span>
            ) : (
              <span className={highlighted ? 'text-[#1C1917] font-semibold' : undefined}>{c.name}</span>
            )}
          </React.Fragment>
        );
      })}
    </span>
  );
}
