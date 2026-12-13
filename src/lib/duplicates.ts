import { Achievement, CATEGORY_META } from '../types/archive';
import { normalizeDoi } from './doiLookup';

export interface DuplicateCandidate {
  achievement: Achievement;
  reason: string;
}

/** Title comparison key: lower-case, all whitespace / punctuation / symbols removed. */
export function normalizeTitleKey(raw: string): string {
  return (raw || '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]+/gu, '');
}

/** Identifier comparison key (codes, patent / application numbers): alphanumerics only, upper-case. */
export function normalizeCodeKey(raw: string): string {
  return (raw || '')
    .normalize('NFKC')
    .toUpperCase()
    .replace(/[^0-9A-Z\u3400-\u9fff]+/g, '');
}

function bigrams(text: string): Map<string, number> {
  const map = new Map<string, number>();
  const chars = Array.from(text);
  for (let i = 0; i < chars.length - 1; i++) {
    const gram = chars[i] + chars[i + 1];
    map.set(gram, (map.get(gram) || 0) + 1);
  }
  return map;
}

/** Sørensen–Dice coefficient over character bigrams (0..1). */
export function diceSimilarity(a: string, b: string): number {
  if (!a || !b) return 0;
  if (a === b) return 1;
  const ga = bigrams(a);
  const gb = bigrams(b);
  let totalA = 0;
  let totalB = 0;
  ga.forEach((n) => (totalA += n));
  gb.forEach((n) => (totalB += n));
  if (totalA + totalB === 0) return 0;
  let overlap = 0;
  ga.forEach((n, gram) => {
    const m = gb.get(gram);
    if (m) overlap += Math.min(n, m);
  });
  return (2 * overlap) / (totalA + totalB);
}

function yearOf(input: Partial<Achievement>): number | null {
  if (typeof input.year === 'number' && Number.isFinite(input.year) && input.year > 0) return input.year;
  const m = String(input.date || '').match(/(\d{4})/);
  return m ? Number(m[1]) : null;
}

function identifierKeys(a: Partial<Achievement>): Array<{ key: string; label: string }> {
  const out: Array<{ key: string; label: string }> = [];
  const category = a.category && CATEGORY_META[a.category] ? a.category : 'other';
  const code = String(a.code || '');
  if (code && !normalizeDoi(code)) {
    const key = normalizeCodeKey(code);
    if (key.length >= 4) out.push({ key, label: CATEGORY_META[category].codeLabel || '编号' });
  }
  const applyNo = String(a.detail?.apply_no || '');
  if (applyNo) {
    const key = normalizeCodeKey(applyNo);
    if (key.length >= 4) out.push({ key, label: '申请号' });
  }
  return out;
}

/**
 * Finds existing achievements that look like the same record as `input`:
 * - same DOI (case-insensitive, https://doi.org/ prefix ignored);
 * - same code / patent number / application number (punctuation & spaces ignored);
 * - same category and normalized title equal, or bigram Dice >= 0.9 with year within ±1.
 * Results are ordered by strength (DOI > identifier > equal title > similar title).
 */
export function findDuplicateCandidates(
  input: Partial<Achievement>,
  all: Achievement[],
  excludeId?: string
): DuplicateCandidate[] {
  const doi = normalizeDoi(String(input.code || ''));
  const ids = identifierKeys(input);
  const titleKey = normalizeTitleKey(String(input.title || ''));
  const year = yearOf(input);

  const scored: Array<DuplicateCandidate & { score: number }> = [];

  for (const a of all) {
    if (!a || a.id === excludeId) continue;

    if (doi && normalizeDoi(a.code || '') === doi) {
      scored.push({ achievement: a, reason: `DOI 相同（${doi}）`, score: 4 });
      continue;
    }

    if (ids.length > 0) {
      const theirs = identifierKeys(a);
      const hit = ids.find((mine) => theirs.some((t) => t.key === mine.key));
      if (hit) {
        scored.push({ achievement: a, reason: `${hit.label}相同`, score: 3 });
        continue;
      }
    }

    if (titleKey.length >= 2 && (!input.category || a.category === input.category)) {
      const otherKey = normalizeTitleKey(a.title);
      if (!otherKey) continue;
      if (otherKey === titleKey) {
        scored.push({ achievement: a, reason: '标题相同', score: 2 });
        continue;
      }
      if (titleKey.length >= 6 && otherKey.length >= 6) {
        const lenRatio = Math.min(titleKey.length, otherKey.length) / Math.max(titleKey.length, otherKey.length);
        if (lenRatio < 0.8) continue; // Dice >= 0.9 is impossible with very different lengths
        const theirYear = typeof a.year === 'number' ? a.year : yearOf(a);
        if (year !== null && theirYear !== null && Math.abs(year - theirYear) > 1) continue;
        const sim = diceSimilarity(titleKey, otherKey);
        if (sim >= 0.9) {
          scored.push({
            achievement: a,
            reason: `标题高度相似（${Math.round(sim * 100)}%）`,
            score: 1 + sim / 10,
          });
        }
      }
    }
  }

  return scored
    .sort((x, y) => y.score - x.score)
    .slice(0, 8)
    .map(({ achievement, reason }) => ({ achievement, reason }));
}
