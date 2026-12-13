import React from 'react';
import { Achievement, CATEGORY_META, Contributor, MemberProfile } from '../../types/archive';

export type Highlighter = (text: string | null | undefined) => React.ReactNode;

/** Splits a raw query into lower-cased whitespace-separated tokens (AND semantics). */
export function tokenizeQuery(raw: string): string[] {
  return Array.from(
    new Set(
      raw
        .trim()
        .toLowerCase()
        .split(/\s+/)
        .filter(Boolean)
    )
  );
}

function escapeRegExp(raw: string): string {
  return raw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Returns a function wrapping every token occurrence in a <mark>. */
export function buildHighlighter(tokens: string[]): Highlighter {
  if (tokens.length === 0) return (text) => text ?? '';
  const pattern = [...tokens]
    .sort((a, b) => b.length - a.length)
    .map(escapeRegExp)
    .join('|');
  const re = new RegExp(`(${pattern})`, 'gi');
  return (text) => {
    if (!text) return text ?? '';
    const parts = text.split(re);
    if (parts.length === 1) return text;
    return parts.map((part, i) =>
      i % 2 === 1 ? (
        <mark key={i} className="bg-[#FDF3C7] text-inherit">
          {part}
        </mark>
      ) : (
        part
      )
    );
  };
}

/** Joins text parts with a separator, highlighting each part. */
export function joinHighlighted(
  parts: Array<string | null | undefined>,
  hl: Highlighter,
  sep = ' · '
): React.ReactNode {
  const clean = parts.filter((p): p is string => Boolean(p));
  return clean.map((p, i) => (
    <React.Fragment key={`${i}_${p}`}>
      {i > 0 ? sep : ''}
      {hl(p)}
    </React.Fragment>
  ));
}

/** Lower-cased search haystack of every searchable field of an achievement. */
export function buildHaystack(
  item: Achievement,
  membersById: Map<string, MemberProfile>
): string {
  const parts: string[] = [
    item.title,
    item.organization,
    item.code,
    item.level,
    item.status,
    item.summary,
    CATEGORY_META[item.category]?.label || '',
    ...Object.values(item.detail || {}),
    ...(item.tags || []),
  ];
  for (const att of item.attachments || []) {
    parts.push(att.name, att.label);
  }
  for (const c of item.contributors || []) {
    parts.push(c.name, c.role);
    if (c.memberId) {
      const m = membersById.get(c.memberId);
      if (m) parts.push(m.name, ...(m.aliases || []));
    }
  }
  return parts.filter(Boolean).join('\n').toLowerCase();
}

export function haystackMatches(haystack: string, tokens: string[]): boolean {
  for (const t of tokens) {
    if (!haystack.includes(t)) return false;
  }
  return true;
}

const EXTERNAL_TOOLTIP = '外部作者：仅记录署名，不计入统计';

function roleSuffix(c: Contributor): string {
  return `${c.role}${c.isCorresponding && !c.role.includes('通讯') ? '/通讯' : ''}`;
}

/**
 * Author line: internal contributors in normal ink (active member emphasised with role),
 * external authors muted with tooltip.
 */
export function AuthorLine({
  contributors,
  activeMemberId,
  hl,
  max,
  showActiveRole = true,
}: {
  contributors: Contributor[];
  activeMemberId: string | null;
  hl: Highlighter;
  /** Show at most N names, then "等 N 人". */
  max?: number;
  /** Append "（角色）" after the active member's name. */
  showActiveRole?: boolean;
}) {
  const shown = max ? contributors.slice(0, max) : contributors;
  const rest = contributors.length - shown.length;
  return (
    <>
      {shown.map((c, idx) => {
        const external = !c.memberId;
        const isActive = Boolean(activeMemberId) && c.memberId === activeMemberId;
        return (
          <React.Fragment key={`${c.memberId || 'ext'}_${c.rank}_${idx}`}>
            {idx > 0 && <span className="text-[#A8A29E]">、</span>}
            {external ? (
              <span className="text-[#78716C]" title={EXTERNAL_TOOLTIP}>
                {hl(c.name)}
              </span>
            ) : isActive ? (
              <span className="text-[#1C1917] font-medium">
                {hl(c.name)}
                {showActiveRole ? `（${roleSuffix(c)}）` : ''}
              </span>
            ) : (
              <span className="text-[#1C1917]">{hl(c.name)}</span>
            )}
          </React.Fragment>
        );
      })}
      {rest > 0 && <span className="text-[#78716C]"> 等 {contributors.length} 人</span>}
    </>
  );
}

export { EXTERNAL_TOOLTIP, roleSuffix };
