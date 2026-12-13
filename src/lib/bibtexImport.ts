/**
 * Minimal, dependency-free BibTeX parser that converts entries into the EXTERNAL ledger JSON
 * format accepted by the server import endpoint (see src/lib/externalImport.ts).
 *
 * Supported: @article / @inproceedings / @conference / @proceedings / @book / @inbook /
 * @incollection / @techreport / @thesis / @misc / @online / @patent / @unpublished,
 * braces or quotes, nested braces, `#` concatenation, @string macros, month macros,
 * "Last, First and ..." author lists, common LaTeX accents and escapes.
 */

export interface BibEntry {
  type: string;
  key: string;
  fields: Record<string, string>;
}

export interface ExternalLedgerItem {
  category: string;
  title: string;
  year?: number;
  occurred_on?: string;
  org?: string;
  code?: string;
  authors?: string;
  level?: string;
  status?: string;
  amount?: number;
  abstract?: string;
  tags?: string[];
  detail?: Record<string, string>;
}

export interface ExternalLedgerPayload {
  _meta: { source: string; count: number; exported_at: string };
  achievements: ExternalLedgerItem[];
}

export interface LedgerConversionResult {
  payload: ExternalLedgerPayload;
  /** Number of entries converted. */
  count: number;
  /** Entries skipped (no title, unsupported type ...). */
  skipped: number;
  warnings: string[];
}

const MONTHS: Record<string, string> = {
  jan: '01', feb: '02', mar: '03', apr: '04', may: '05', jun: '06',
  jul: '07', aug: '08', sep: '09', oct: '10', nov: '11', dec: '12',
};

const FULL_MONTH_RE =
  /^(january|february|march|april|may|june|july|august|september|october|november|december)$/;

/* ---------------------------------------------------------------------------
 * Low-level parser
 * ------------------------------------------------------------------------- */

export function parseBibTeX(text: string): BibEntry[] {
  const src = (text || '').replace(/^\uFEFF/, '');
  const entries: BibEntry[] = [];
  const macros: Record<string, string> = {};
  let i = 0;
  const n = src.length;

  const skipWs = () => {
    while (i < n) {
      if (/\s/.test(src[i])) {
        i += 1;
      } else if (src[i] === '%') {
        while (i < n && src[i] !== '\n') i += 1;
      } else {
        break;
      }
    }
  };

  const readBraced = (): string => {
    // assumes src[i] === '{'
    let depth = 0;
    const start = i + 1;
    while (i < n) {
      const ch = src[i];
      if (ch === '\\') {
        i += 2;
        continue;
      }
      if (ch === '{') depth += 1;
      else if (ch === '}') {
        depth -= 1;
        if (depth === 0) {
          const out = src.slice(start, i);
          i += 1;
          return out;
        }
      }
      i += 1;
    }
    return src.slice(start);
  };

  const readQuoted = (): string => {
    // assumes src[i] === '"'
    i += 1;
    let depth = 0;
    const start = i;
    while (i < n) {
      const ch = src[i];
      if (ch === '\\') {
        i += 2;
        continue;
      }
      if (ch === '{') depth += 1;
      else if (ch === '}') depth -= 1;
      else if (ch === '"' && depth <= 0) {
        const out = src.slice(start, i);
        i += 1;
        return out;
      }
      i += 1;
    }
    return src.slice(start);
  };

  const readValue = (): string => {
    const parts: string[] = [];
    for (;;) {
      skipWs();
      if (src[i] === '{') {
        parts.push(readBraced());
      } else if (src[i] === '"') {
        parts.push(readQuoted());
      } else {
        const m = /^[^\s,#}\)]+/.exec(src.slice(i));
        if (!m) break;
        i += m[0].length;
        const word = m[0];
        const lower = word.toLowerCase();
        if (/^\d+$/.test(word)) parts.push(word);
        else if (macros[lower] !== undefined) parts.push(macros[lower]);
        else if (MONTHS[lower] || FULL_MONTH_RE.test(lower)) parts.push(MONTHS[lower.slice(0, 3)]);
        else parts.push(word);
      }
      skipWs();
      if (src[i] === '#') {
        i += 1;
        continue;
      }
      break;
    }
    return parts.join('');
  };

  while (i < n) {
    const at = src.indexOf('@', i);
    if (at < 0) break;
    i = at + 1;
    const typeMatch = /^[A-Za-z]+/.exec(src.slice(i));
    if (!typeMatch) continue;
    const type = typeMatch[0].toLowerCase();
    i += typeMatch[0].length;
    skipWs();
    const open = src[i];
    if (open !== '{' && open !== '(') continue;
    const close = open === '{' ? '}' : ')';
    i += 1;

    if (type === 'comment') {
      i -= 1;
      if (open === '{') readBraced();
      continue;
    }
    if (type === 'preamble') {
      readValue();
      skipWs();
      if (src[i] === close) i += 1;
      continue;
    }
    if (type === 'string') {
      skipWs();
      const nameM = /^[^\s=]+/.exec(src.slice(i));
      if (nameM) {
        i += nameM[0].length;
        skipWs();
        if (src[i] === '=') {
          i += 1;
          macros[nameM[0].toLowerCase()] = readValue();
        }
      }
      skipWs();
      if (src[i] === close) i += 1;
      continue;
    }

    skipWs();
    const keyM = /^[^,\s]*/.exec(src.slice(i));
    const key = keyM ? keyM[0] : '';
    i += key.length;
    skipWs();
    if (src[i] === ',') i += 1;

    const fields: Record<string, string> = {};
    for (;;) {
      skipWs();
      if (i >= n) break;
      if (src[i] === close) {
        i += 1;
        break;
      }
      if (src[i] === ',') {
        i += 1;
        continue;
      }
      const nameM = /^[A-Za-z0-9_\-:.+]+/.exec(src.slice(i));
      if (!nameM) {
        // malformed: jump to next entry
        const next = src.indexOf('@', i);
        i = next < 0 ? n : next;
        break;
      }
      const name = nameM[0].toLowerCase();
      i += nameM[0].length;
      skipWs();
      if (src[i] !== '=') continue;
      i += 1;
      fields[name] = readValue();
    }
    entries.push({ type, key, fields });
  }
  return entries;
}

/* ---------------------------------------------------------------------------
 * LaTeX cleanup
 * ------------------------------------------------------------------------- */

const ACCENTS: Record<string, string> = {
  '"': '\u0308', "'": '\u0301', '`': '\u0300', '^': '\u0302', '~': '\u0303', '=': '\u0304',
  '.': '\u0307', c: '\u0327', v: '\u030c', u: '\u0306', H: '\u030b', k: '\u0328', r: '\u030a',
};

const SYMBOLS: Record<string, string> = {
  ss: 'ß', o: 'ø', O: 'Ø', ae: 'æ', AE: 'Æ', oe: 'œ', OE: 'Œ', aa: 'å', AA: 'Å', l: 'ł', L: 'Ł', i: 'ı',
};

export function cleanLatex(raw: string): string {
  let s = String(raw || '');
  // accents: \"{o}, {\"o}, \'e, \c{c}, \v c
  s = s.replace(/\\(["'`^~=.])\s*\{?\s*\\?([A-Za-z])\s*\}?/g, (_, acc: string, ch: string) =>
    (ch + (ACCENTS[acc] || '')).normalize('NFC')
  );
  s = s.replace(/\\([cvuHkr])\s*\{\s*([A-Za-z])\s*\}/g, (_, acc: string, ch: string) =>
    (ch + (ACCENTS[acc] || '')).normalize('NFC')
  );
  s = s.replace(/\\(ss|ae|AE|oe|OE|aa|AA|o|O|l|L|i)(?![A-Za-z])\s?/g, (_, sym: string) => SYMBOLS[sym] || sym);
  s = s.replace(/\\([&%$#_{}])/g, '$1');
  s = s.replace(/\\textendash\b|--/g, '-').replace(/\\textemdash\b|---/g, '—');
  s = s.replace(/~/g, ' ');
  // drop formatting commands but keep their argument: \textbf{X} -> X, \emph{X} -> X
  s = s.replace(/\\[A-Za-z]+\*?\s*/g, '');
  s = s.replace(/[{}]/g, '');
  return s.replace(/\s+/g, ' ').trim();
}

/** Splits a BibTeX author field on top-level "and" (braced corporate names stay intact). */
export function splitBibAuthors(raw: string): string[] {
  const names: string[] = [];
  let depth = 0;
  let current = '';
  const s = raw || '';
  for (let k = 0; k < s.length; k += 1) {
    const ch = s[k];
    if (ch === '{') depth += 1;
    if (ch === '}') depth -= 1;
    if (depth === 0 && /\s/.test(ch)) {
      const m = /^\s+and\s+/i.exec(s.slice(k));
      if (m) {
        names.push(current);
        current = '';
        k += m[0].length - 1;
        continue;
      }
    }
    current += ch;
  }
  if (current.trim()) names.push(current);

  return names
    .map((name) => {
      const trimmed = name.trim();
      if (/^\{.*\}$/.test(trimmed)) return cleanLatex(trimmed); // corporate author
      const parts = trimmed.split(',').map((p) => cleanLatex(p)).filter(Boolean);
      if (parts.length === 2) return `${parts[1]} ${parts[0]}`; // Last, First
      if (parts.length >= 3) return `${parts[2]} ${parts[0]} ${parts[1]}`; // Last, Jr, First
      return cleanLatex(trimmed);
    })
    .filter((x) => x && x.toLowerCase() !== 'others');
}

/* ---------------------------------------------------------------------------
 * Conversion to the external ledger format
 * ------------------------------------------------------------------------- */

const CJK = /[\u3400-\u9fff]/;

function buildVolumeIssue(volume: string, number: string, pages: string): string {
  const v = volume.trim();
  const no = number.trim();
  const p = pages.trim().replace(/-+/g, '-');
  let out = v;
  if (no) out += `(${no})`;
  if (p) out += out ? `: ${p}` : p;
  return out;
}

function dateOf(f: Record<string, string>): { year?: number; occurred_on?: string } {
  const rawDate = cleanLatex(f.date || '');
  const dm = rawDate.match(/^(\d{4})(?:-(\d{1,2}))?(?:-(\d{1,2}))?/);
  if (dm) {
    const y = Number(dm[1]);
    const parts = [dm[1]];
    if (dm[2]) parts.push(dm[2].padStart(2, '0'));
    if (dm[2] && dm[3]) parts.push(dm[3].padStart(2, '0'));
    return { year: y, occurred_on: parts.join('-') };
  }
  const ym = cleanLatex(f.year || '').match(/\d{4}/);
  if (!ym) return {};
  const year = Number(ym[0]);
  let month = cleanLatex(f.month || '').toLowerCase();
  if (MONTHS[month.slice(0, 3)]) month = MONTHS[month.slice(0, 3)];
  const mm = /^\d{1,2}$/.test(month) && Number(month) >= 1 && Number(month) <= 12 ? month.padStart(2, '0') : '';
  return { year, occurred_on: mm ? `${year}-${mm}` : String(year) };
}

function convertEntry(entry: BibEntry): ExternalLedgerItem | null {
  const f = entry.fields;
  const get = (k: string) => cleanLatex(f[k] || '');
  const title = get('title');
  if (!title) return null;

  const authorsList = splitBibAuthors(f.author || f.inventor || f.editor || '');
  const authors = authorsList.join('; ');
  const doi = get('doi').replace(/^https?:\/\/(dx\.)?doi\.org\//i, '');
  const { year, occurred_on } = dateOf(f);
  const keywords = get('keywords') || get('keyword');
  const tags = keywords
    ? keywords
        .split(/[,;，；]/)
        .map((t) => t.trim())
        .filter(Boolean)
        .slice(0, 8)
    : undefined;
  const abstract = get('abstract') || get('note') || undefined;
  const base = { title, year, occurred_on, authors: authors || undefined, abstract, tags };

  const type = entry.type;
  if (type === 'article') {
    return {
      ...base,
      category: 'paper',
      org: get('journal') || get('journaltitle'),
      code: doi || undefined,
      status: '已发表',
      detail: {
        paper_type: '期刊论文',
        volume_issue: buildVolumeIssue(get('volume'), get('number') || get('issue'), get('pages')),
        issn: get('issn'),
      },
    };
  }
  if (type === 'inproceedings' || type === 'conference' || type === 'proceedings') {
    const org = get('booktitle') || get('eventtitle') || get('series') || get('publisher');
    return {
      ...base,
      category: 'paper',
      org,
      code: doi || undefined,
      status: '已发表',
      detail: {
        paper_type: CJK.test(org) ? '国内会议论文' : '国际会议论文',
        volume_issue: buildVolumeIssue('', '', get('pages')),
      },
    };
  }
  if (type === 'patent') {
    const number = get('number') || get('patentnumber') || get('id');
    const patentType = get('type');
    return {
      ...base,
      category: 'patent',
      org: get('assignee') || get('holder') || get('organization') || get('institution'),
      code: number || undefined,
      status: '已公开',
      detail: {
        patent_type: /实用新型|utility/i.test(patentType)
          ? '实用新型'
          : /外观|design/i.test(patentType)
            ? '外观设计'
            : /pct|wo/i.test(patentType + number)
              ? 'PCT 国际专利'
              : '发明专利',
      },
    };
  }
  if (type === 'book' || type === 'mvbook') {
    return {
      ...base,
      category: 'other',
      org: get('publisher'),
      code: get('isbn') || doi || undefined,
      level: f.editor && !f.author ? '编著 / 译著' : '学术专著',
      status: '已出版',
    };
  }
  if (type === 'inbook' || type === 'incollection' || type === 'inreference') {
    return {
      ...base,
      category: 'other',
      org: [get('booktitle'), get('publisher')].filter(Boolean).join(' · '),
      code: get('isbn') || doi || undefined,
      level: '编著 / 译著',
      status: '已出版',
    };
  }
  if (type === 'techreport' || type === 'report') {
    return {
      ...base,
      category: 'other',
      org: get('institution') || get('publisher'),
      code: get('number') || doi || undefined,
      level: '行业 / 产业报告',
      status: '已完成',
    };
  }
  if (type === 'standard') {
    return {
      ...base,
      category: 'standard',
      org: get('organization') || get('publisher') || get('institution'),
      code: get('number') || undefined,
      status: '已发布',
    };
  }
  // misc / online / electronic / unpublished / thesis ...
  const howpublished = get('howpublished') || get('publisher') || get('eprinttype') || get('archiveprefix');
  const eprint = get('eprint');
  const isPreprint =
    /arxiv|biorxiv|medrxiv|ssrn|preprint/i.test(`${howpublished} ${get('journal')} ${get('archiveprefix')}`) ||
    /^\d{4}\.\d{4,5}/.test(eprint);
  if (isPreprint) {
    return {
      ...base,
      category: 'paper',
      org: /arxiv/i.test(`${howpublished} ${get('archiveprefix')} ${get('journal')}`) || eprint ? 'arXiv' : howpublished,
      code: doi || (eprint ? `arXiv:${eprint}` : undefined),
      status: '在线发表',
      detail: { paper_type: '预印本' },
    };
  }
  if (type === 'unpublished') {
    return { ...base, category: 'paper', org: howpublished, code: doi || undefined, status: '审稿中' };
  }
  return {
    ...base,
    category: 'other',
    org: howpublished || get('institution') || get('school') || get('organization'),
    code: doi || get('number') || undefined,
    status: '已完成',
  };
}

function stripEmpty(item: ExternalLedgerItem): ExternalLedgerItem {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(item)) {
    if (v === undefined || v === '' || (Array.isArray(v) && v.length === 0)) continue;
    if (k === 'detail' && v && typeof v === 'object') {
      const d = Object.fromEntries(Object.entries(v as Record<string, string>).filter(([, val]) => val));
      if (Object.keys(d).length > 0) out.detail = d;
      continue;
    }
    out[k] = v;
  }
  return out as unknown as ExternalLedgerItem;
}

export function bibtexToExternalLedger(text: string, sourceName = ''): LedgerConversionResult {
  const entries = parseBibTeX(text);
  const warnings: string[] = [];
  const achievements: ExternalLedgerItem[] = [];
  let skipped = 0;
  for (const entry of entries) {
    const item = convertEntry(entry);
    if (!item) {
      skipped += 1;
      continue;
    }
    if (!item.year) warnings.push(`「${item.title.slice(0, 30)}」缺少年份`);
    achievements.push(stripEmpty(item));
  }
  if (entries.length === 0) warnings.push('未识别到任何 BibTeX 条目（应以 @article{...} 等形式开头）');
  return {
    payload: {
      _meta: {
        source: `BibTeX 导入${sourceName ? ` · ${sourceName}` : ''}`,
        count: achievements.length,
        exported_at: new Date().toISOString(),
      },
      achievements,
    },
    count: achievements.length,
    skipped,
    warnings,
  };
}

/** Heuristic: does the text look like BibTeX? */
export function looksLikeBibTeX(text: string): boolean {
  return /@\s*(article|inproceedings|conference|proceedings|book|inbook|incollection|misc|online|patent|techreport|report|phdthesis|mastersthesis|thesis|unpublished|standard|string)\s*[{(]/i.test(
    text || ''
  );
}
