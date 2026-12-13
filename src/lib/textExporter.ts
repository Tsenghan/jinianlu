import {
  Achievement,
  ArchiveSnapshotV1,
  ArchiveWorkspace,
  CATEGORY_META,
  CATEGORY_ORDER,
  Contributor,
  MemberProfile,
} from '../types/archive';
import { convertExternalArchiveJson, isExternalArchiveFormat } from './externalImport';
import {
  hasAnyLeadContributor,
  internalContributors,
  isCollectiveHonor,
  isLeadContributor,
  sanitizeAchievementInput,
  sanitizeMemberInput,
  sumLeadProjectFunding,
} from './validation';

/* ============================================================================
 * Export options
 * ========================================================================== */

export type CitationNumbering = 'continuous' | 'per-group';
export type CitationOrder = 'date_desc' | 'date_asc' | 'category' | 'level';

export interface ExportOptions {
  /** GB/T 7714: list the first N authors then "等 / et al."; 0 = list everybody. Default 3. */
  authorLimit?: number;
  /** Continuous numbering across sections, or restart at 1 in every section. Default continuous. */
  numbering?: CitationNumbering;
  /** Ordering of entries. Default date_desc. */
  order?: CitationOrder;
}

export const DEFAULT_EXPORT_OPTIONS: Required<ExportOptions> = {
  authorLimit: 3,
  numbering: 'continuous',
  order: 'date_desc',
};

function resolveOptions(options?: ExportOptions): Required<ExportOptions> {
  const limit = options?.authorLimit;
  return {
    authorLimit:
      typeof limit === 'number' && Number.isFinite(limit) && limit >= 0
        ? Math.floor(limit)
        : DEFAULT_EXPORT_OPTIONS.authorLimit,
    numbering: options?.numbering === 'per-group' ? 'per-group' : 'continuous',
    order:
      options?.order === 'date_asc' || options?.order === 'category' || options?.order === 'level'
        ? options.order
        : 'date_desc',
  };
}

/* ============================================================================
 * Small helpers
 * ========================================================================== */

const CJK_RE = /[\u3400-\u9fff\uf900-\ufaff]/;
const CN_NUMERALS = ['一', '二', '三', '四', '五', '六', '七', '八', '九', '十', '十一', '十二'];

function orderedContributors(a: Achievement): Contributor[] {
  return [...(a.contributors || [])].sort((x, y) => x.rank - y.rank);
}

/** Removes a trailing full stop so we never print "Lin Z.. Title". */
function stripEndDot(s: string): string {
  return s.replace(/[.。\s]+$/, '');
}

function formatNumber(n: number): string {
  return String(Math.round(n * 100) / 100);
}

function formatAuthorsInline(a: Achievement, limit = 0): string {
  const list = orderedContributors(a);
  if (list.length === 0) return '佚名';
  const names = list.map((c) => (c.isCorresponding ? `${c.name}*` : c.name));
  if (limit > 0 && names.length > limit) {
    const shown = names.slice(0, limit);
    const latin = shown.every((n) => !CJK_RE.test(n));
    return `${shown.join(', ')}, ${latin ? 'et al.' : '等'}`;
  }
  return names.join(', ');
}

function getPerspectiveContributor(a: Achievement, memberId?: string | null): Contributor | null {
  if (!memberId) return null;
  return a.contributors.find((c) => c.memberId && c.memberId === memberId) || null;
}

function getPerspectiveRole(a: Achievement, memberId?: string | null): string {
  const match = getPerspectiveContributor(a, memberId);
  if (!match) return '';
  return match.isCorresponding && !match.role.includes('通讯') ? `${match.role} / 通讯` : match.role;
}

function formatDetailSummaryParts(a: Achievement): string[] {
  const detail = a.detail || {};
  const specs = CATEGORY_META[a.category]?.detailFields || [];
  const parts: string[] = [];
  if (isCollectiveHonor(a)) {
    parts.push('归属：集体荣誉');
  }
  for (const spec of specs) {
    const val = detail[spec.key];
    if (val && val.trim()) {
      parts.push(`${spec.label}：${val.trim()}`);
    }
  }
  return parts;
}

/** Parses "16(4): 1024-1038", "16(4):1024-1038", "16(4)", "16: 12-20", "第16卷第4期" ... */
export function parseVolumeIssue(raw?: string): {
  volume: string;
  issue: string;
  pages: string;
  rest: string;
} {
  const empty = { volume: '', issue: '', pages: '', rest: '' };
  const s = (raw || '')
    .trim()
    .replace(/：/g, ':')
    .replace(/（/g, '(')
    .replace(/）/g, ')')
    .replace(/，/g, ',')
    .replace(/[–—~～]/g, '-');
  if (!s) return empty;

  let m = s.match(/^(?:vol\.?\s*)?([^():,\s]*)\s*\(\s*(?:no\.?\s*)?([^)]+?)\s*\)\s*(?:[:,]\s*(?:pp?\.?\s*)?(.+))?$/i);
  if (m) return { volume: m[1] || '', issue: m[2] || '', pages: (m[3] || '').trim(), rest: '' };

  m = s.match(/^第?\s*(\d+)\s*卷\s*(?:,?\s*第?\s*(\d+)\s*期)?\s*(?:[:,]?\s*(?:第\s*)?([\d-]+)\s*页?)?$/);
  if (m) return { volume: m[1] || '', issue: m[2] || '', pages: m[3] || '', rest: '' };

  m = s.match(/^(?:vol\.?\s*)?([\w.-]+?)\s*[:,]\s*(?:pp?\.?\s*)?([\w.-]+)$/i);
  if (m) return { volume: m[1], issue: '', pages: m[2], rest: '' };

  if (/^(?:pp?\.?\s*)?[A-Za-z]?\d+\s*-\s*[A-Za-z]?\d+$/i.test(s)) {
    return { volume: '', issue: '', pages: s.replace(/^pp?\.?\s*/i, '').replace(/\s+/g, ''), rest: '' };
  }
  if (/^[\w.-]+$/.test(s)) return { volume: s, issue: '', pages: '', rest: '' };
  return { ...empty, rest: s };
}

function extractDoi(a: Achievement): string {
  for (const c of [a.code, a.url]) {
    const m = (c || '').match(/10\.\d{4,9}\/[^\s]+/);
    if (m) return m[0].replace(/[.,;]+$/, '');
  }
  return '';
}

function onlineUrl(a: Achievement): string {
  if (a.url) return a.url;
  const doi = extractDoi(a);
  if (doi) return `https://doi.org/${doi}`;
  const arxiv = (a.code || '').match(/^(?:arxiv:)?\s*(\d{4}\.\d{4,5}(?:v\d+)?)$/i);
  if (arxiv) return `https://arxiv.org/abs/${arxiv[1]}`;
  return '';
}

const PATENT_COUNTRY: Array<[RegExp, string]> = [
  [/^(CN|ZL)/i, '中国'],
  [/^US/i, '美国'],
  [/^EP/i, '欧洲'],
  [/^(WO|PCT)/i, '世界知识产权组织'],
  [/^JP/i, '日本'],
  [/^KR/i, '韩国'],
  [/^DE/i, '德国'],
  [/^GB/i, '英国'],
  [/^FR/i, '法国'],
  [/^\d{8,}/, '中国'],
];

export function patentCountry(number: string): string {
  const n = (number || '').trim();
  for (const [re, name] of PATENT_COUNTRY) {
    if (re.test(n)) return name;
  }
  return '';
}

/* ============================================================================
 * Entry classification
 * ========================================================================== */

type EntryKind =
  | 'journal'
  | 'conference'
  | 'preprint'
  | 'patent'
  | 'standard'
  | 'book'
  | 'report'
  | 'online'
  | 'software'
  | 'project'
  | 'honor'
  | 'other_item';

const REFERENCE_KINDS = new Set<EntryKind>([
  'journal',
  'conference',
  'preprint',
  'patent',
  'standard',
  'book',
  'report',
  'online',
]);

export function isConferencePaper(a: Achievement): boolean {
  if (a.category !== 'paper') return false;
  const pt = a.detail?.paper_type || '';
  if (/会议/.test(pt)) return true;
  if (pt && pt !== '会议论文' && /期刊|综述|短文|快报|预印本/.test(pt)) return false;
  return (
    /conference|proceedings|symposium|workshop|会议|\bconf\b/i.test(a.organization || '') ||
    /会议/.test(a.level || '')
  );
}

function isPreprint(a: Achievement): boolean {
  if (a.category !== 'paper') return false;
  return (
    /预印本/.test(a.detail?.paper_type || '') ||
    /arxiv|biorxiv|medrxiv|chemrxiv|ssrn|preprint|预印本/i.test(a.organization || '')
  );
}

export function isSoftwareCopyright(a: Achievement): boolean {
  if (a.category !== 'standard') return false;
  return (
    /软件著作权|软著|著作权/.test(a.level || '') ||
    /\d{4}\s*SR\s*\d+/i.test(a.code || '') ||
    (!a.level && /软件|系统\s*V?\d/i.test(a.title) && /版权|著作权/.test(a.organization || ''))
  );
}

function isBook(a: Achievement): boolean {
  if (a.category !== 'other') return false;
  return (
    /专著|编著|译著|教材/.test(a.level || '') ||
    /^(isbn[:：\s]*)?(97[89][-\s]?)?[\d-\s]{9,}[\dXx]$/i.test((a.code || '').trim())
  );
}

function classifyEntry(a: Achievement): EntryKind {
  switch (a.category) {
    case 'paper':
      if (isPreprint(a)) return 'preprint';
      return isConferencePaper(a) ? 'conference' : 'journal';
    case 'patent':
      return 'patent';
    case 'standard':
      return isSoftwareCopyright(a) ? 'software' : 'standard';
    case 'project':
      return 'project';
    case 'honor':
      return 'honor';
    default:
      if (isBook(a)) return 'book';
      if (/报告/.test(a.level || '')) return 'report';
      if (/开源|数据集/.test(a.level || '') && onlineUrl(a)) return 'online';
      return 'other_item';
  }
}

/* ============================================================================
 * Ordering
 * ========================================================================== */

const LEVEL_RULES: Array<[RegExp, number]> = [
  [/国际级|国际标准|ISO|IEC/i, 0],
  [/国家级|国家标准|\(GB\)|SCI 一区|JCR Q1|CCF-A|中文卓越|特等奖/i, 1],
  [/省部级|行业标准|SCI 二区|JCR Q2|CCF-B|SSCI|A&HCI|学术专著/i, 2],
  [/市厅|地方标准|团体标准|SCI 三区|JCR Q3|CCF-C|CSSCI|CSCD|EI|行业协会|学会/i, 3],
  [/SCI 四区|JCR Q4|中文核心|科技核心|企业标准|教材|编著|译著/i, 4],
  [/校级|院所|单位级|横向|企业自研/i, 5],
];

export function levelRank(a: Achievement): number {
  if (a.category === 'patent') {
    const t = a.detail?.patent_type || '';
    if (/发明|PCT|海外/.test(t)) return 1;
    if (/实用新型/.test(t)) return 3;
    if (/外观/.test(t)) return 4;
    return 5;
  }
  const level = a.level || '';
  for (const [re, rank] of LEVEL_RULES) {
    if (re.test(level)) return rank;
  }
  return 6;
}

function compareDate(a: Achievement, b: Achievement): number {
  return (a.date || String(a.year)).localeCompare(b.date || String(b.year)) || a.year - b.year;
}

function sortEntries(items: Achievement[], order: CitationOrder): Achievement[] {
  const list = [...items];
  if (order === 'date_asc') return list.sort(compareDate);
  if (order === 'level') {
    return list.sort((a, b) => levelRank(a) - levelRank(b) || compareDate(b, a));
  }
  return list.sort((a, b) => compareDate(b, a));
}

/* ============================================================================
 * 1. GB/T 7714-2015
 * ========================================================================== */

function journalCitation(a: Achievement, authors: string): string {
  const vi = parseVolumeIssue(a.detail?.volume_issue);
  let pub = `${a.organization || '（刊名待补）'}, ${a.year}`;
  if (vi.volume) pub += `, ${vi.volume}`;
  if (vi.issue) pub += `(${vi.issue})`;
  if (vi.pages) pub += `: ${vi.pages}`;
  if (vi.rest) pub += `, ${vi.rest}`;
  const doi = extractDoi(a);
  let s = `${stripEndDot(authors)}. ${stripEndDot(a.title)}[J]. ${pub}.`;
  if (doi) s += ` DOI:${doi}.`;
  if (/已录用|审稿中/.test(a.status)) s += `（${a.status}）`;
  return s;
}

function conferenceCitation(a: Achievement, authors: string): string {
  const vi = parseVolumeIssue(a.detail?.volume_issue);
  const pages = vi.pages || vi.rest;
  const doi = extractDoi(a);
  let s = `${stripEndDot(authors)}. ${stripEndDot(a.title)}[C]//${stripEndDot(
    a.organization || '（会议名待补）'
  )}. ${a.year}${pages ? `: ${pages}` : ''}.`;
  if (doi) s += ` DOI:${doi}.`;
  if (/已录用|审稿中/.test(a.status)) s += `（${a.status}）`;
  return s;
}

function onlineCitation(a: Achievement, authors: string, tag: string): string {
  const url = onlineUrl(a);
  const doi = extractDoi(a);
  const venue = a.organization ? `${stripEndDot(a.organization)}, ` : '';
  let s = `${stripEndDot(authors)}. ${stripEndDot(a.title)}[${tag}]. ${venue}${a.date || a.year}.`;
  if (url) s += ` ${url}.`;
  if (doi && !url.includes(doi)) s += ` DOI:${doi}.`;
  return s;
}

function patentCitation(a: Achievement, authors: string): string {
  const d = a.detail || {};
  const number = (a.code || d.apply_no || '').trim();
  const country = patentCountry(number || d.apply_no || '');
  const granted = Boolean(d.grant_date) || /授权|转化/.test(a.status);
  const pDate = (granted ? d.grant_date || a.date : a.date) || String(a.year);
  const numPart = number ? `: ${country ? `${country}, ` : ''}${number}` : '';
  return `${stripEndDot(authors)}. ${stripEndDot(a.title)}${numPart}[P]. ${pDate}.`;
}

function standardCitation(a: Achievement, authors: string): string {
  const code = a.code ? `: ${a.code}` : '';
  const pub = a.organization ? `${stripEndDot(a.organization)}, ` : '';
  return `${stripEndDot(authors)}. ${stripEndDot(a.title)}${code}[S]. ${pub}${a.year}.`;
}

function bookCitation(a: Achievement, authors: string, tag: 'M' | 'R'): string {
  const pub = a.organization ? `${stripEndDot(a.organization)}, ` : '';
  return `${stripEndDot(authors)}. ${stripEndDot(a.title)}[${tag}]. ${pub}${a.year}.`;
}

function softwareItem(a: Achievement, authors: string): string {
  const holder = a.organization || authors;
  let s = `${stripEndDot(holder)}. ${stripEndDot(a.title)}`;
  s += a.code ? `: ${a.code}.` : '.';
  s += ` ${a.date || a.year}.`;
  if (a.organization && a.contributors.length > 0) s += ` 开发人：${authors}.`;
  return s;
}

function formatYearMonth(date: string): string {
  if (!date) return '';
  return date.slice(0, 7).replace('-', '.');
}

function projectItem(a: Achievement, memberId: string | null): string {
  const d = a.detail || {};
  const start = formatYearMonth(a.date);
  const end = formatYearMonth(d.end_date || '');
  const span = start && end ? `${start}—${end}` : start ? `${start} 起` : '';
  let roleText = '';
  const own = getPerspectiveContributor(a, memberId);
  if (memberId && own) {
    const lead = isLeadContributor(a, memberId) || /主持|负责人/.test(own.role);
    const generic = own.role === '主持' || own.role === '参与';
    roleText = `本人${lead ? '主持' : '参与'}${own.role && !generic ? `（${own.role}）` : ''}`;
  } else {
    const leader =
      orderedContributors(a).find((c) => /主持|负责人/.test(c.role)) || orderedContributors(a)[0];
    roleText = leader ? `负责人：${leader.name}` : '';
  }
  const parts = [
    a.title,
    d.source || '',
    a.code ? `项目编号 ${a.code}` : '',
    a.organization,
    span,
    a.funding > 0 ? `经费 ${formatNumber(a.funding)} 万元` : '',
    roleText,
    a.status,
  ].filter((p) => p && String(p).trim());
  return `${parts.join('，')}。`;
}

function honorItem(a: Achievement, memberId: string | null, authorLimit: number): string {
  const d = a.detail || {};
  const grade = [a.level, d.award_grade].filter(Boolean).join('·');
  const head = `${a.title}${grade ? `（${grade}）` : ''}`;
  let rankText = '';
  if (isCollectiveHonor(a)) {
    const role = getPerspectiveRole(a, memberId);
    rankText = `集体奖：${d.collective_name || '获奖集体'}${role ? `，本人为${role}` : ''}`;
  } else if (memberId && getPerspectiveContributor(a, memberId)) {
    if (d.rank) {
      rankText = `排名 ${d.rank}`;
    } else {
      const list = orderedContributors(a);
      const pos = list.findIndex((c) => c.memberId === memberId) + 1;
      rankText = list.length > 1 ? `排名 ${pos}/${list.length}` : '独立获奖';
    }
  } else {
    rankText = a.contributors.length > 0 ? `完成人：${formatAuthorsInline(a, authorLimit)}` : '';
    if (d.rank) rankText += `${rankText ? '，' : ''}排名 ${d.rank}`;
  }
  const parts = [
    head,
    d.award_project && d.award_project !== a.title ? `获奖项目：${d.award_project}` : '',
    a.organization,
    String(a.year),
    rankText,
  ].filter(Boolean);
  return `${parts.join('，')}。`;
}

function otherItem(a: Achievement, memberId: string | null, authorLimit: number): string {
  const d = a.detail || {};
  const role = getPerspectiveRole(a, memberId);
  const parts = [
    `${a.title}${a.level ? `（${a.level}）` : ''}`,
    a.organization,
    a.date || String(a.year),
    a.code,
    d.work_scale,
    role ? `本人：${role}` : a.contributors.length > 0 ? `完成人：${formatAuthorsInline(a, authorLimit)}` : '',
    a.status,
  ].filter(Boolean);
  return `${parts.join('，')}。`;
}

function formatEntry(a: Achievement, kind: EntryKind, memberId: string | null, limit: number): string {
  const authors = formatAuthorsInline(a, limit);
  switch (kind) {
    case 'journal':
      return journalCitation(a, authors);
    case 'conference':
      return conferenceCitation(a, authors);
    case 'preprint':
      return onlineCitation(a, authors, 'EB/OL');
    case 'online':
      return onlineCitation(a, authors, 'EB/OL');
    case 'patent':
      return patentCitation(a, authors);
    case 'standard':
      return standardCitation(a, authors);
    case 'book':
      return bookCitation(a, authors, 'M');
    case 'report':
      return bookCitation(a, authors, 'R');
    case 'software':
      return softwareItem(a, authors);
    case 'project':
      return projectItem(a, memberId);
    case 'honor':
      return honorItem(a, memberId, limit);
    default:
      return otherItem(a, memberId, limit);
  }
}

interface CitationSection {
  title: string;
  style: 'ref' | 'list';
  entries: Array<{ a: Achievement; kind: EntryKind }>;
}

function buildCitationSections(achievements: Achievement[], order: CitationOrder): CitationSection[] {
  const classified = achievements.map((a) => ({ a, kind: classifyEntry(a) }));
  const pick = (kinds: EntryKind[]) => {
    const set = new Set(kinds);
    const items = classified.filter((e) => set.has(e.kind));
    const sorted = sortEntries(
      items.map((e) => e.a),
      order === 'category' ? 'date_desc' : order
    );
    const kindById = new Map(items.map((e) => [e.a.id, e.kind] as const));
    return sorted.map((a) => ({ a, kind: kindById.get(a.id) as EntryKind }));
  };

  const sections: CitationSection[] =
    order === 'category'
      ? [
          { title: '承担项目（申报书格式）', style: 'list', entries: pick(['project']) },
          { title: '学术论文', style: 'ref', entries: pick(['journal', 'conference', 'preprint']) },
          { title: '专利', style: 'ref', entries: pick(['patent']) },
          { title: '荣誉奖励', style: 'list', entries: pick(['honor']) },
          { title: '标准', style: 'ref', entries: pick(['standard']) },
          { title: '软件著作权', style: 'list', entries: pick(['software']) },
          { title: '专著、报告与网络文献', style: 'ref', entries: pick(['book', 'report', 'online']) },
          { title: '其他成果', style: 'list', entries: pick(['other_item']) },
        ]
      : [
          {
            title: '论文、专利、标准与著作（GB/T 7714—2015 著录格式）',
            style: 'ref',
            entries: pick(Array.from(REFERENCE_KINDS)),
          },
          { title: '承担项目（申报书格式）', style: 'list', entries: pick(['project']) },
          { title: '荣誉奖励', style: 'list', entries: pick(['honor']) },
          { title: '软件著作权', style: 'list', entries: pick(['software']) },
          { title: '其他成果', style: 'list', entries: pick(['other_item']) },
        ];

  return sections.filter((s) => s.entries.length > 0);
}

/**
 * GB/T 7714-2015 citation list. References (论文/专利/标准/著作/报告) use the standard
 * description; projects, honors, software copyrights and miscellaneous outputs are not references
 * and are emitted as separate "申报书" style lists.
 */
export function formatGBT7714(
  achievements: Achievement[],
  activeMemberId?: string | null,
  options?: ExportOptions
): string {
  if (achievements.length === 0) return '（未选择任何成果条目）';
  const opts = resolveOptions(options);
  const memberId = activeMemberId || null;
  const sections = buildCitationSections(achievements, opts.order);
  const showHeadings = sections.length > 1;

  const lines: string[] = [];
  let counter = 0;
  sections.forEach((section, sIdx) => {
    if (opts.numbering === 'per-group') counter = 0;
    if (showHeadings) {
      if (lines.length > 0) lines.push('');
      lines.push(`${CN_NUMERALS[sIdx] || String(sIdx + 1)}、${section.title}`);
    }
    for (const { a, kind } of section.entries) {
      counter += 1;
      const text = formatEntry(a, kind, memberId, opts.authorLimit);
      lines.push(section.style === 'ref' ? `[${counter}] ${text}` : `${counter}. ${text}`);
    }
  });
  return lines.join('\n');
}

/* ============================================================================
 * 2. CV / Title Review structured Markdown list
 * ========================================================================== */
export function formatResumeMarkdown(
  achievements: Achievement[],
  activeMember: MemberProfile | null,
  options?: ExportOptions
): string {
  if (achievements.length === 0) return '（未选择任何成果条目）';
  const opts = resolveOptions(options);
  const authorLimit = options?.authorLimit === undefined ? 0 : opts.authorLimit;

  const lines: string[] = [];
  if (activeMember) {
    lines.push(`# ${activeMember.name} · 个人主要成果清单`);
    const metaParts = [activeMember.title, activeMember.affiliation].filter(Boolean);
    if (metaParts.length > 0) lines.push(`> ${metaParts.join(' · ')}`);
    lines.push('');
  } else {
    lines.push('# 团队统一成果清单');
    lines.push('');
  }

  let counter = 0;
  for (const cat of CATEGORY_ORDER) {
    const items = sortEntries(
      achievements.filter((a) => a.category === cat),
      opts.order === 'category' ? 'date_desc' : opts.order
    );
    if (items.length === 0) continue;
    if (opts.numbering === 'per-group') counter = 0;

    lines.push(`## ${CATEGORY_META[cat].label}（共 ${items.length} 项）`);
    lines.push('');

    items.forEach((a) => {
      counter += 1;
      const role = activeMember ? getPerspectiveRole(a, activeMember.id) : '';
      const d = a.detail || {};
      const collective = isCollectiveHonor(a);
      const keyExtras = [
        collective ? '集体荣誉' : '',
        collective && d.collective_name ? `获奖集体：${d.collective_name}` : '',
        d.paper_type,
        d.volume_issue,
        d.impact_factor ? `IF ${d.impact_factor}` : '',
        d.patent_type,
        d.award_grade,
        d.work_scale,
      ].filter(Boolean);

      const dateSpan =
        a.category === 'project' && d.end_date ? `${a.date} ~ ${d.end_date}` : a.date || String(a.year);

      const details = [
        dateSpan,
        a.level,
        ...keyExtras,
        a.organization,
        a.code,
        a.category === 'project' && a.funding > 0 ? `经费 ${formatNumber(a.funding)} 万元` : '',
        role
          ? collective
            ? `本人身份：${role}`
            : `本人角色：${role}`
          : collective
            ? `在册成员：${internalContributors(a).length} 人`
            : `参与人员：${formatAuthorsInline(a, authorLimit)}`,
        a.status,
      ].filter(Boolean);

      lines.push(`${counter}. **${a.title}**`);
      lines.push(`   ${details.join(' · ')}`);
    });
    lines.push('');
  }

  return lines.join('\n').trim();
}

/* ============================================================================
 * 3. Annual Review / Self-Evaluation narrative paragraph
 * ========================================================================== */
export function formatAnnualReviewNarrative(
  achievements: Achievement[],
  activeMember: MemberProfile | null
): string {
  if (achievements.length === 0) return '（未选择任何成果条目）';

  const years = achievements.map((a) => a.year);
  const minY = Math.min(...years);
  const maxY = Math.max(...years);
  const periodText = minY === maxY ? `${maxY} 年度` : `${minY}—${maxY} 年期间`;
  const subject = activeMember ? `${activeMember.name}（${activeMember.title || '成员'}）` : '本团队';

  const projects = achievements.filter((a) => a.category === 'project');
  const papers = achievements.filter((a) => a.category === 'paper');
  const patents = achievements.filter((a) => a.category === 'patent');
  const honors = achievements.filter((a) => a.category === 'honor');
  const standards = achievements.filter((a) => a.category === 'standard');
  const others = achievements.filter((a) => a.category === 'other');

  const leadFunding = sumLeadProjectFunding(projects, activeMember?.id || null);
  const leadProjects = activeMember
    ? projects.filter((p) => isLeadContributor(p, activeMember.id))
    : projects.filter((p) => hasAnyLeadContributor(p));
  const leadPapers = activeMember
    ? papers.filter((p) => isLeadContributor(p, activeMember.id))
    : papers.filter((p) => hasAnyLeadContributor(p));
  const grantedPatents = patents.filter((p) => p.status.includes('授权') || p.status.includes('转化'));

  const parts: string[] = [];
  parts.push(
    `${periodText}，${subject}围绕核心研究与工程方向持续推进，累计取得各类成果 ${achievements.length} 项。`
  );

  if (projects.length > 0) {
    const fundText =
      leadFunding > 0 ? `，主持/牵头项目立项经费合计 ${leadFunding.toFixed(1).replace(/\.0$/, '')} 万元` : '';
    const leadText =
      leadProjects.length > 0
        ? `（其中主持/牵头 ${leadProjects.length} 项${
            projects.length > leadProjects.length ? `、参与 ${projects.length - leadProjects.length} 项` : ''
          }）`
        : '';
    const sampleSource = leadProjects.length > 0 ? leadProjects : projects;
    const sample = sampleSource
      .slice(0, 2)
      .map((p) => `“${p.title}”`)
      .join('、');
    parts.push(
      `在项目承担方面，共承担及参与科研与工程项目 ${projects.length} 项${leadText}${fundText}，代表性项目包括${sample}等。`
    );
  }

  if (papers.length > 0) {
    const leadText = activeMember ? `，其中以第一作者或通讯作者身份发表 ${leadPapers.length} 篇` : '';
    const sample = papers
      .slice(0, 2)
      .map((p) => `《${p.title}》（${p.organization || p.level || p.year}）`)
      .join('、');
    parts.push(`在学术论文方面，累计发表/录用论文 ${papers.length} 篇${leadText}，代表作包括${sample}。`);
  }

  if (patents.length > 0) {
    const authText = grantedPatents.length > 0 ? `（其中已授权/转化 ${grantedPatents.length} 项）` : '';
    parts.push(`在知识产权方面，累计申请及获授专利 ${patents.length} 项${authText}。`);
  }

  if (honors.length > 0) {
    const personalHonors = honors.filter((h) => !isCollectiveHonor(h));
    const collectiveHonors = honors.filter((h) => isCollectiveHonor(h));
    const sentences: string[] = [];
    if (personalHonors.length > 0) {
      const sample = personalHonors
        .slice(0, 2)
        .map((h) => `${h.title}${h.level ? `（${h.level}）` : ''}`)
        .join('、');
      sentences.push(`共获署名荣誉奖励 ${personalHonors.length} 项，包括${sample}`);
    }
    if (collectiveHonors.length > 0) {
      const cSample = collectiveHonors
        .slice(0, 2)
        .map((h) => `${h.title}${h.level ? `（${h.level}）` : ''}`)
        .join('、');
      sentences.push(`所在团队获${cSample}等集体荣誉 ${collectiveHonors.length} 项`);
    }
    parts.push(`在荣誉奖励方面，${sentences.join('；')}。`);
  }

  if (standards.length > 0) {
    const software = standards.filter((s) => isSoftwareCopyright(s)).length;
    const std = standards.length - software;
    const bits = [std > 0 ? `牵头或参与制修订标准 ${std} 项` : '', software > 0 ? `登记软件著作权 ${software} 项` : '']
      .filter(Boolean)
      .join('，');
    parts.push(`在标准与软著方面，${bits}。`);
  }

  if (others.length > 0) {
    parts.push(`此外，还完成了专著及学术报告等其他产出 ${others.length} 项。`);
  }

  return parts.join('\n\n');
}

/* ============================================================================
 * 4. BibTeX
 * ========================================================================== */

function bibEscape(raw: string): string {
  return String(raw ?? '').replace(/[\\{}&%$#_]/g, (ch) => (ch === '\\' ? '\\textbackslash{}' : `\\${ch}`));
}

function bibVerbatim(raw: string): string {
  return String(raw ?? '').replace(/[{}]/g, '');
}

function asciiFold(s: string): string {
  return s.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}

const TITLE_STOPWORDS = new Set([
  'a', 'an', 'the', 'on', 'of', 'for', 'in', 'to', 'and', 'with', 'by', 'from', 'at', 'via',
  'towards', 'toward', 'is', 'are', 'its', 'into', 'using', 'based',
]);

function bibKeyBase(a: Achievement): string {
  const fallback = `ach${a.year}${a.id.replace(/[^a-zA-Z0-9]/g, '').slice(-6)}`;
  const first = (orderedContributors(a)[0]?.name || '').trim();
  if (!first || CJK_RE.test(first)) return fallback;
  let family: string;
  if (first.includes(',')) {
    family = first.split(',')[0];
  } else {
    const parts = first.split(/\s+/).filter(Boolean);
    // "Lin Z." / "Lin ZY" (family first + initials) vs "Zhiyuan Lin" (given first)
    const last = parts[parts.length - 1] || '';
    family = parts.length > 1 && /^([A-Z]\.?-?){1,3}$/.test(last) ? parts[0] : last;
  }
  family = asciiFold(family).replace(/[^A-Za-z]/g, '').toLowerCase();
  if (!family) return fallback;
  const words = asciiFold(a.title).match(/[A-Za-z][A-Za-z0-9]*/g) || [];
  const word = (words.find((w) => !TITLE_STOPWORDS.has(w.toLowerCase())) || '').toLowerCase();
  return `${family}${a.year}${word}`;
}

const BIB_MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

function bibMonth(date: string): string {
  const m = (date || '').match(/^\d{4}-(\d{2})/);
  if (!m) return '';
  const idx = Number(m[1]) - 1;
  return BIB_MONTHS[idx] || '';
}

export function formatBibTeX(achievements: Achievement[]): string {
  if (achievements.length === 0) return '% 未选择任何成果条目';

  const bases = achievements.map(bibKeyBase);
  const counts = new Map<string, number>();
  bases.forEach((b) => counts.set(b, (counts.get(b) || 0) + 1));
  const seen = new Map<string, number>();
  const keys = bases.map((b) => {
    if ((counts.get(b) || 0) <= 1) return b;
    const n = seen.get(b) || 0;
    seen.set(b, n + 1);
    let suffix = '';
    let x = n;
    do {
      suffix = String.fromCharCode(97 + (x % 26)) + suffix;
      x = Math.floor(x / 26) - 1;
    } while (x >= 0);
    return `${b}${suffix}`;
  });

  return achievements
    .map((a, idx) => {
      const key = keys[idx];
      const kind = classifyEntry(a);
      const d = a.detail || {};
      const authorList = orderedContributors(a)
        .map((c) => bibEscape(c.name))
        .join(' and ');
      const author = isCollectiveHonor(a)
        ? `{${bibEscape(d.collective_name || 'Collective Team')}}`
        : authorList || 'Anonymous';
      const doi = extractDoi(a);
      const month = bibMonth(a.date);
      const vi = parseVolumeIssue(d.volume_issue);
      const field = (name: string, value: string | undefined | null, verbatim = false) =>
        value && String(value).trim()
          ? `  ${name} = {${verbatim ? bibVerbatim(String(value)) : bibEscape(String(value))}},`
          : null;
      const common = [`  author = {${author}},`, field('title', a.title)];
      const tail = [
        `  year = {${a.year}},`,
        month ? `  month = ${month},` : null,
        field('doi', doi, true),
        field('url', a.url, true),
      ];

      let type = 'misc';
      let body: Array<string | null> = [];
      switch (kind) {
        case 'journal':
          type = 'article';
          body = [
            field('journal', a.organization || 'Unknown Journal'),
            field('volume', vi.volume),
            field('number', vi.issue),
            field('pages', vi.pages ? vi.pages.replace(/-+/g, '--') : vi.rest),
            field('issn', d.issn),
            /已录用|审稿中/.test(a.status) ? field('note', a.status) : null,
          ];
          break;
        case 'conference':
          type = 'inproceedings';
          body = [
            field('booktitle', a.organization || 'Unknown Conference'),
            field('pages', vi.pages ? vi.pages.replace(/-+/g, '--') : vi.rest),
            /已录用|审稿中/.test(a.status) ? field('note', a.status) : null,
          ];
          break;
        case 'preprint':
        case 'online':
          type = 'misc';
          body = [
            field('howpublished', a.organization || CATEGORY_META[a.category].label),
            !a.url ? field('url', onlineUrl(a), true) : null,
            field('note', kind === 'preprint' ? 'Preprint' : a.level),
          ];
          break;
        case 'patent': {
          type = 'misc';
          const number = a.code || d.apply_no || '';
          const country = patentCountry(number);
          const noteBits = [d.patent_type || '专利', a.status, d.apply_no && d.apply_no !== number ? `申请号 ${d.apply_no}` : '', d.grant_date ? `授权公告日 ${d.grant_date}` : '']
            .filter(Boolean)
            .join(', ');
          body = [
            field('number', number),
            field('howpublished', [country ? `${country}专利` : '专利', a.organization].filter(Boolean).join(', ')),
            field('note', noteBits),
          ];
          break;
        }
        case 'standard':
          body = [
            field('number', a.code),
            field('organization', a.organization),
            field('howpublished', a.level || '标准'),
            field('note', a.status),
          ];
          break;
        case 'software':
          body = [
            field('number', a.code),
            field('organization', a.organization),
            field('howpublished', '计算机软件著作权登记'),
            field('note', a.status),
          ];
          break;
        case 'book':
          type = 'book';
          body = [
            field('publisher', a.organization),
            field('isbn', a.code),
            field('note', a.level && !/专著/.test(a.level) ? a.level : ''),
          ];
          break;
        case 'report':
          type = 'techreport';
          body = [field('institution', a.organization || 'Unknown'), field('number', a.code), field('type', a.level)];
          break;
        default:
          body = [
            field(
              'howpublished',
              `${CATEGORY_META[a.category].label}${isCollectiveHonor(a) ? '（集体）' : ''}${
                a.organization ? ` - ${a.organization}` : ''
              }`
            ),
            field('note', [a.level, d.award_grade, a.code, a.status].filter(Boolean).join(', ')),
          ];
      }

      return [`@${type}{${key},`, ...common, ...body, ...tail, '}'].filter(Boolean).join('\n');
    })
    .join('\n\n');
}

/* ============================================================================
 * 5. Excel-safe UTF-8 CSV (with BOM)
 * ========================================================================== */
export function formatCSV(achievements: Achievement[], activeMemberId?: string | null): string {
  const esc = (v: unknown) => {
    const s = String(v ?? '');
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };

  const headers = [
    '编号ID',
    '类别',
    '成果标题',
    '日期',
    '年份',
    '级别/分区',
    '期刊/资助/发证机构',
    '编号/DOI/专利号',
    '状态',
    '经费(万元)',
    '全部作者(含外部)',
    '档案成员',
    '外部作者',
    '全部贡献者与角色',
    activeMemberId ? '当前成员角色' : '第一贡献者',
    '专有属性',
    '证明材料附件',
    '主题标签',
    '摘要说明',
    '链接',
  ];

  const rows = achievements.map((a) => {
    const ordered = orderedContributors(a);
    const contribStr = ordered
      .map(
        (c) =>
          `${c.rank}.${c.name}(${c.role}${c.isCorresponding ? '/通讯' : ''}${c.memberId ? '' : '/外部'})`
      )
      .join('; ');
    const focusRole = activeMemberId ? getPerspectiveRole(a, activeMemberId) : ordered[0]?.name || '';
    const detailStr = formatDetailSummaryParts(a).join('; ');
    const attStr = (a.attachments || []).map((att) => `[${att.label}] ${att.name}`).join('; ');
    return [
      a.id,
      CATEGORY_META[a.category].label,
      a.title,
      a.date,
      a.year,
      a.level,
      a.organization,
      a.code,
      a.status,
      a.funding,
      ordered.map((c) => c.name).join('; '),
      ordered.filter((c) => c.memberId).map((c) => c.name).join('; '),
      ordered.filter((c) => !c.memberId).map((c) => c.name).join('; '),
      contribStr,
      focusRole,
      detailStr,
      attStr,
      a.tags.join('; '),
      a.summary,
      a.url,
    ]
      .map(esc)
      .join(',');
  });

  return '\uFEFF' + [headers.map(esc).join(','), ...rows].join('\r\n');
}

/* ============================================================================
 * 6. Full Markdown monograph
 * ========================================================================== */
export function formatArchiveMarkdownBook(
  workspace: ArchiveWorkspace,
  members: MemberProfile[],
  achievements: Achievement[]
): string {
  const lines: string[] = [
    `# ${workspace.name}`,
    '',
    workspace.description ? `> ${workspace.description}` : '',
    `> 导出时间：${new Date().toLocaleString('zh-CN')} · 共收录 ${members.length} 位成员、${achievements.length} 项成果`,
    '',
    '---',
    '',
    '## 一、成员名录',
    '',
  ];

  members.forEach((m, idx) => {
    const count = achievements.filter((a) => a.memberIds.includes(m.id)).length;
    lines.push(`### ${idx + 1}. ${m.name}（${m.title || '成员'}）`);
    lines.push(`- 单位：${m.affiliation || '未填写'}`);
    if (m.aliases && m.aliases.length > 0) lines.push(`- 别名 / 署名：${m.aliases.join('、')}`);
    if (m.researchAreas.length > 0) lines.push(`- 研究方向：${m.researchAreas.join('、')}`);
    lines.push(`- 关联成果：${count} 项`);
    if (m.bio) lines.push(`- 简介：${m.bio}`);
    lines.push('');
  });

  lines.push('---', '', '## 二、成果编年总录', '');

  const years = Array.from(new Set(achievements.map((a) => a.year))).sort((a, b) => b - a);
  for (const year of years) {
    const yearItems = achievements.filter((a) => a.year === year);
    lines.push(`### ${year} 年（${yearItems.length} 项）`, '');
    for (const a of yearItems) {
      const contribs = orderedContributors(a)
        .map((c) =>
          c.memberId
            ? `${c.name}（${c.role}${c.isCorresponding ? '·通讯' : ''}）`
            : `${c.name}（外部${c.role ? `·${c.role}` : ''}${c.isCorresponding ? '·通讯' : ''}）`
        )
        .join('、');
      lines.push(`- **[${CATEGORY_META[a.category].shortLabel}] ${a.title}**`);
      lines.push(
        `  - 日期：${a.date} · 级别：${a.level || '—'} · 机构：${a.organization || '—'} · 状态：${a.status}`
      );
      if (a.code) lines.push(`  - 编号/DOI：\`${a.code}\``);
      if (a.funding > 0) lines.push(`  - 项目经费：${a.funding} 万元`);
      const detailParts = formatDetailSummaryParts(a);
      if (detailParts.length > 0) lines.push(`  - 专有信息：${detailParts.join(' · ')}`);
      if (a.attachments && a.attachments.length > 0) {
        lines.push(`  - 证明材料：${a.attachments.map((att) => `${att.label}（${att.name}）`).join('、')}`);
      }
      lines.push(`  - 完成人：${contribs || '—'}`);
      if (a.summary) lines.push(`  - 备注：${a.summary}`);
      lines.push('');
    }
  }

  return lines.join('\n');
}

/* ============================================================================
 * 7. Portable JSON snapshot (v1.0.0)
 * ========================================================================== */
export function formatPortableJSON(
  workspace: ArchiveWorkspace,
  members: MemberProfile[],
  achievements: Achievement[]
): string {
  const snapshot: ArchiveSnapshotV1 = {
    schemaVersion: '1.0.0',
    exportedAt: new Date().toISOString(),
    source: 'jinianlu-web',
    workspace: {
      name: workspace.name,
      description: workspace.description,
    },
    members: members.map((m) => ({
      id: m.id,
      name: m.name,
      title: m.title,
      affiliation: m.affiliation,
      email: m.email,
      researchAreas: m.researchAreas,
      bio: m.bio,
      aliases: m.aliases || [],
      createdAt: m.createdAt,
      updatedAt: m.updatedAt,
    })),
    achievements: achievements.map((a) => ({
      id: a.id,
      category: a.category,
      title: a.title,
      date: a.date,
      year: a.year,
      level: a.level,
      organization: a.organization,
      code: a.code,
      status: a.status,
      funding: a.funding,
      summary: a.summary,
      url: a.url,
      tags: a.tags,
      detail: a.detail || {},
      attachments: a.attachments || [],
      contributors: a.contributors,
      memberIds: a.memberIds,
      featuredByMemberIds: a.featuredByMemberIds,
      createdAt: a.createdAt,
      updatedAt: a.updatedAt,
    })),
  };

  return JSON.stringify(snapshot, null, 2);
}

/* ============================================================================
 * 8. Self-hosted SQL migration (PostgreSQL & SQLite)
 * ========================================================================== */
export function formatSelfHostSQL(
  workspace: ArchiveWorkspace,
  members: MemberProfile[],
  achievements: Achievement[],
  dialect: 'postgresql' | 'sqlite'
): string {
  const sqlStr = (val: string) => `'${String(val ?? '').replace(/'/g, "''")}'`;
  const jsonType = dialect === 'postgresql' ? 'JSONB' : 'TEXT';
  const boolVal = (b: boolean) => (dialect === 'postgresql' ? (b ? 'TRUE' : 'FALSE') : b ? '1' : '0');
  const boolType = dialect === 'postgresql' ? 'BOOLEAN' : 'INTEGER';

  const lines: string[] = [
    `-- ============================================================================`,
    `-- 纪年录 (Jinianlu) 自部署数据库迁移脚本 (${dialect.toUpperCase()})`,
    `-- 档案室：${workspace.name}`,
    `-- 导出时间：${new Date().toISOString()}`,
    `-- 说明：achievement_contributors.member_id 为 NULL 表示外部作者（仅记录署名，不计入统计）`,
    `-- ============================================================================`,
    ``,
    `BEGIN;`,
    ``,
    `CREATE TABLE IF NOT EXISTS members (`,
    `  id VARCHAR(128) PRIMARY KEY,`,
    `  name VARCHAR(80) NOT NULL,`,
    `  title VARCHAR(100) NOT NULL DEFAULT '',`,
    `  affiliation VARCHAR(160) NOT NULL DEFAULT '',`,
    `  email VARCHAR(160) NOT NULL DEFAULT '',`,
    `  research_areas ${jsonType} NOT NULL DEFAULT '[]',`,
    `  aliases ${jsonType} NOT NULL DEFAULT '[]',`,
    `  bio TEXT NOT NULL DEFAULT '',`,
    `  created_at VARCHAR(40) NOT NULL,`,
    `  updated_at VARCHAR(40) NOT NULL`,
    `);`,
    ``,
    `CREATE TABLE IF NOT EXISTS achievements (`,
    `  id VARCHAR(128) PRIMARY KEY,`,
    `  category VARCHAR(20) NOT NULL,`,
    `  title VARCHAR(240) NOT NULL,`,
    `  date_str VARCHAR(20) NOT NULL,`,
    `  year INTEGER NOT NULL,`,
    `  level VARCHAR(80) NOT NULL DEFAULT '',`,
    `  organization VARCHAR(180) NOT NULL DEFAULT '',`,
    `  code VARCHAR(120) NOT NULL DEFAULT '',`,
    `  status VARCHAR(40) NOT NULL DEFAULT '',`,
    `  funding NUMERIC(12, 2) NOT NULL DEFAULT 0,`,
    `  summary TEXT NOT NULL DEFAULT '',`,
    `  url VARCHAR(500) NOT NULL DEFAULT '',`,
    `  tags ${jsonType} NOT NULL DEFAULT '[]',`,
    `  detail ${jsonType} NOT NULL DEFAULT '{}',`,
    `  created_at VARCHAR(40) NOT NULL,`,
    `  updated_at VARCHAR(40) NOT NULL`,
    `);`,
    ``,
    `CREATE TABLE IF NOT EXISTS achievement_contributors (`,
    `  achievement_id VARCHAR(128) NOT NULL REFERENCES achievements(id) ON DELETE CASCADE,`,
    `  rank_order INTEGER NOT NULL,`,
    `  member_id VARCHAR(128) NULL REFERENCES members(id) ON DELETE SET NULL,`,
    `  contributor_name VARCHAR(80) NOT NULL,`,
    `  role VARCHAR(60) NOT NULL,`,
    `  is_corresponding ${boolType} NOT NULL DEFAULT ${boolVal(false)},`,
    `  is_featured ${boolType} NOT NULL DEFAULT ${boolVal(false)},`,
    `  PRIMARY KEY (achievement_id, rank_order)`,
    `);`,
    ``,
    `-- 1. 写入成员档案 (${members.length} 条)`,
  ];

  for (const m of members) {
    lines.push(
      `INSERT INTO members (id, name, title, affiliation, email, research_areas, aliases, bio, created_at, updated_at) VALUES (${sqlStr(
        m.id
      )}, ${sqlStr(m.name)}, ${sqlStr(m.title)}, ${sqlStr(m.affiliation)}, ${sqlStr(m.email)}, ${sqlStr(
        JSON.stringify(m.researchAreas || [])
      )}, ${sqlStr(JSON.stringify(m.aliases || []))}, ${sqlStr(m.bio)}, ${sqlStr(m.createdAt)}, ${sqlStr(
        m.updatedAt
      )}) ON CONFLICT (id) DO NOTHING;`
    );
  }

  lines.push(``, `-- 2. 写入成果资产 (${achievements.length} 条)`);
  for (const a of achievements) {
    lines.push(
      `INSERT INTO achievements (id, category, title, date_str, year, level, organization, code, status, funding, summary, url, tags, detail, created_at, updated_at) VALUES (${sqlStr(
        a.id
      )}, ${sqlStr(a.category)}, ${sqlStr(a.title)}, ${sqlStr(a.date)}, ${Math.round(a.year)}, ${sqlStr(
        a.level
      )}, ${sqlStr(a.organization)}, ${sqlStr(a.code)}, ${sqlStr(a.status)}, ${Number(
        a.funding || 0
      )}, ${sqlStr(a.summary)}, ${sqlStr(a.url)}, ${sqlStr(JSON.stringify(a.tags))}, ${sqlStr(
        JSON.stringify(a.detail || {})
      )}, ${sqlStr(a.createdAt)}, ${sqlStr(a.updatedAt)}) ON CONFLICT (id) DO NOTHING;`
    );
  }

  lines.push(``, `-- 3. 写入完整作者署名（含外部作者，member_id 为 NULL）`);
  const validMemberIds = new Set(members.map((m) => m.id));
  for (const a of achievements) {
    orderedContributors(a).forEach((c, idx) => {
      const internal = Boolean(c.memberId) && validMemberIds.has(c.memberId);
      const isFeat = internal && a.featuredByMemberIds.includes(c.memberId);
      lines.push(
        `INSERT INTO achievement_contributors (achievement_id, rank_order, member_id, contributor_name, role, is_corresponding, is_featured) VALUES (${sqlStr(
          a.id
        )}, ${idx + 1}, ${internal ? sqlStr(c.memberId) : 'NULL'}, ${sqlStr(c.name)}, ${sqlStr(
          c.role
        )}, ${boolVal(c.isCorresponding)}, ${boolVal(isFeat)}) ON CONFLICT (achievement_id, rank_order) DO NOTHING;`
      );
    });
  }

  lines.push(``, `COMMIT;`, ``);
  return lines.join('\n');
}

/**
 * Parse and strictly validate an uploaded JSON snapshot before importing.
 * (Kept for compatibility; the UI now uses the server-side preview/commit flow.)
 */
export function parsePortableJSON(
  rawText: string,
  archiveId: string,
  actorUid: string
):
  | {
      ok: true;
      workspaceName?: string;
      workspaceDesc?: string;
      primaryMemberId?: string;
      members: MemberProfile[];
      achievements: Achievement[];
    }
  | { ok: false; error: string } {
  try {
    const parsed = JSON.parse(rawText) as unknown;
    if (!parsed || typeof parsed !== 'object') {
      return { ok: false, error: 'JSON 文件格式无效。' };
    }

    if (isExternalArchiveFormat(parsed)) {
      const converted = convertExternalArchiveJson(parsed, archiveId, actorUid);
      return {
        ok: true,
        workspaceName: converted.workspaceName,
        workspaceDesc: converted.workspaceDescription,
        primaryMemberId: converted.primaryMemberId,
        members: converted.members,
        achievements: converted.achievements,
      };
    }

    const snap = parsed as Partial<ArchiveSnapshotV1>;
    if (!Array.isArray(snap.members) || !Array.isArray(snap.achievements)) {
      return { ok: false, error: '数据包缺少 members 或 achievements 列表。' };
    }

    const members: MemberProfile[] = [];
    for (const rawMem of snap.members) {
      const res = sanitizeMemberInput(rawMem, archiveId, actorUid);
      if (res.valid) members.push(res.data);
    }

    const achievements: Achievement[] = [];
    for (const rawAch of snap.achievements) {
      const res = sanitizeAchievementInput(rawAch, archiveId, actorUid);
      if (res.valid) achievements.push(res.data);
    }

    return {
      ok: true,
      workspaceName: snap.workspace?.name,
      workspaceDesc: snap.workspace?.description,
      members,
      achievements,
    };
  } catch {
    return { ok: false, error: '无法解析 JSON 文本，请检查文件是否完整。' };
  }
}

export function triggerTextDownload(filename: string, content: string, mimeType = 'text/plain;charset=utf-8'): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/* ============================================================================
 * Name highlighting (whole author tokens, name + aliases)
 * ========================================================================== */

function escapeHtml(raw: string): string {
  return raw.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function escapeRegExp(raw: string): string {
  return raw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export type HighlightTarget =
  | string
  | string[]
  | Pick<MemberProfile, 'name' | 'aliases'>
  | null
  | undefined;

/** Normalises a highlight target (member, name or list of names) to a unique, longest-first list. */
export function highlightNamesOf(target: HighlightTarget): string[] {
  let raw: string[] = [];
  if (!target) raw = [];
  else if (typeof target === 'string') raw = [target];
  else if (Array.isArray(target)) raw = target;
  else raw = [target.name, ...(target.aliases || [])];
  const uniq = Array.from(new Set(raw.map((n) => (n || '').trim()).filter((n) => n.length > 0)));
  return uniq.sort((a, b) => b.length - a.length);
}

function buildNameRegex(names: string[]): RegExp | null {
  if (names.length === 0) return null;
  const alternatives = names.map((name) => {
    const startsLatin = /^[A-Za-z\u00c0-\u024f]/.test(name);
    const endsLatin = /[A-Za-z\u00c0-\u024f0-9]$/.test(name);
    // A name must be a whole token: never part of a longer CJK name ("林致远" ≠ "林致远航") and
    // never a fragment of a multi-word latin name ("Lin" ≠ "Lin Zhiyuan").
    const before = startsLatin ? '(?<![\\p{L}\\p{N}]|[\\p{L}][ \\-])' : '(?<![\\p{L}\\p{N}])';
    const after = endsLatin
      ? '(?![\\p{L}\\p{N}]|[ \\-][\\p{L}])'
      : /[.]$/.test(name)
        ? ''
        : '(?![\\p{L}\\p{N}])';
    return `${before}${escapeRegExp(name)}\\*?${after}`;
  });
  try {
    return new RegExp(`(?:${alternatives.join('|')})`, 'gu');
  } catch {
    return null;
  }
}

export interface HighlightSegment {
  text: string;
  emphasized: boolean;
}

/** Splits text into plain / emphasized segments (emphasized = a whole-token match of the names). */
export function splitHighlightSegments(text: string, target: HighlightTarget): HighlightSegment[] {
  const re = buildNameRegex(highlightNamesOf(target));
  if (!re || !text) return [{ text, emphasized: false }];
  const segments: HighlightSegment[] = [];
  let last = 0;
  for (const m of text.matchAll(re)) {
    const start = m.index ?? 0;
    if (start > last) segments.push({ text: text.slice(last, start), emphasized: false });
    segments.push({ text: m[0], emphasized: true });
    last = start + m[0].length;
  }
  if (last < text.length) segments.push({ text: text.slice(last), emphasized: false });
  return segments.length > 0 ? segments : [{ text, emphasized: false }];
}

const FONT_STYLE =
  "font-family:'Times New Roman',SimSun,'宋体','Songti SC',serif;mso-ascii-font-family:'Times New Roman';mso-hansi-font-family:'Times New Roman';mso-fareast-font-family:宋体;";

function renderInlineHtml(line: string, target: HighlightTarget): string {
  // **bold** markdown chunks first, then name highlighting inside each chunk
  const chunks = line.split(/(\*\*[^*]+?\*\*)/g).filter((c) => c.length > 0);
  return chunks
    .map((chunk) => {
      const bold = /^\*\*[^*]+?\*\*$/.test(chunk);
      const content = bold ? chunk.slice(2, -2) : chunk;
      const inner = splitHighlightSegments(content, target)
        .map((seg) =>
          seg.emphasized
            ? `<b style="font-weight:bold;text-decoration:underline;">${escapeHtml(seg.text)}</b>`
            : escapeHtml(seg.text)
        )
        .join('');
      return bold ? `<b>${inner}</b>` : inner;
    })
    .join('');
}

function renderHtmlLine(line: string, target: HighlightTarget): string {
  const base = `margin:0 0 4pt 0;line-height:1.65;${FONT_STYLE}font-size:10.5pt;color:#000000;`;
  if (!line.trim()) return `<p style="${base}">&nbsp;</p>`;
  const heading = line.match(/^(#{1,3})\s+(.*)$/);
  if (heading) {
    const size = heading[1].length === 1 ? '15pt' : heading[1].length === 2 ? '12pt' : '10.5pt';
    return `<p style="${base}margin-top:8pt;font-size:${size};font-weight:bold;">${renderInlineHtml(
      heading[2],
      target
    )}</p>`;
  }
  if (/^[一二三四五六七八九十]+、/.test(line)) {
    return `<p style="${base}margin-top:8pt;font-weight:bold;font-size:12pt;">${renderInlineHtml(line, target)}</p>`;
  }
  if (line.startsWith('> ')) {
    return `<p style="${base}color:#444444;">${renderInlineHtml(line.slice(2), target)}</p>`;
  }
  if (/^(\[\d+\]|\d+\.)\s/.test(line)) {
    // numbered paragraph with hanging indent
    return `<p style="${base}margin-left:2em;text-indent:-2em;">${renderInlineHtml(line, target)}</p>`;
  }
  if (/^\s{2,}\S/.test(line)) {
    return `<p style="${base}margin-left:2em;">${renderInlineHtml(line.trim(), target)}</p>`;
  }
  return `<p style="${base}">${renderInlineHtml(line, target)}</p>`;
}

/**
 * Decorates plain text with bold/underline Markdown or Word-ready rich HTML so users can paste
 * citations directly into Word/WPS/Feishu with their own name bolded. `highlight` accepts a member
 * (name + aliases), a name, or a list of names; matching is done on whole author tokens only.
 */
export function buildHighlightedExport(
  plainText: string,
  highlight?: HighlightTarget
): { markdownText: string; htmlText: string } {
  const markdownText = splitHighlightSegments(plainText, highlight)
    .map((seg) => (seg.emphasized ? `**${seg.text}**` : seg.text))
    .join('');
  const htmlLines = plainText.split('\n').map((line) => renderHtmlLine(line, highlight));
  const htmlText = `<div>${htmlLines.join('')}</div>`;
  return { markdownText, htmlText };
}

/** Wraps rich HTML into an HTML-based Word document (.doc) that Word / WPS open directly. */
export function buildWordDocument(htmlBody: string, title: string): string {
  return [
    '\ufeff<html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:w="urn:schemas-microsoft-com:office:word" xmlns="http://www.w3.org/TR/REC-html40">',
    '<head><meta charset="utf-8"><meta http-equiv="Content-Type" content="text/html; charset=utf-8">',
    `<title>${escapeHtml(title)}</title>`,
    '<!--[if gte mso 9]><xml><w:WordDocument><w:View>Print</w:View><w:Zoom>100</w:Zoom><w:DoNotOptimizeForBrowser/></w:WordDocument></xml><![endif]-->',
    `<style>@page WordSection1{size:21cm 29.7cm;margin:2.54cm 3.18cm 2.54cm 3.18cm;}div.WordSection1{page:WordSection1;}body{${FONT_STYLE}font-size:10.5pt;}p{margin:0 0 4pt 0;}</style>`,
    '</head><body><div class="WordSection1">',
    htmlBody,
    '</div></body></html>',
  ].join('');
}
