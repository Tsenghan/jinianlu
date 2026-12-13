/**
 * Minimal, dependency-free RFC-4180 CSV parser that converts tabular achievement data
 * into the EXTERNAL ledger JSON format accepted by the server import endpoint.
 */
import type {
  ExternalLedgerItem,
  ExternalLedgerPayload,
  LedgerConversionResult,
} from './bibtexImport';

export type { ExternalLedgerItem, ExternalLedgerPayload, LedgerConversionResult };

/**
 * Parses RFC-4180 CSV text (strips UTF-8 BOM, supports quoted fields with embedded
 * commas, CRLF/LF newlines, and escaped double quotes `""`).
 */
export function parseCSV(text: string): string[][] {
  const src = (text || '').replace(/^\uFEFF/, '');
  if (!src.trim()) return [];

  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  let i = 0;
  const n = src.length;

  while (i < n) {
    const ch = src[i];
    if (inQuotes) {
      if (ch === '"') {
        if (i + 1 < n && src[i + 1] === '"') {
          field += '"';
          i += 2;
        } else {
          inQuotes = false;
          i += 1;
        }
      } else {
        field += ch;
        i += 1;
      }
    } else if (ch === '"' && field.length === 0) {
      inQuotes = true;
      i += 1;
    } else if (ch === ',') {
      row.push(field);
      field = '';
      i += 1;
    } else if (ch === '\r' || ch === '\n') {
      row.push(field);
      field = '';
      if (row.some((cell) => cell.trim() !== '')) {
        rows.push(row);
      }
      row = [];
      if (ch === '\r' && i + 1 < n && src[i + 1] === '\n') {
        i += 2;
      } else {
        i += 1;
      }
    } else {
      field += ch;
      i += 1;
    }
  }

  // Final field/row
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    if (row.some((cell) => cell.trim() !== '')) {
      rows.push(row);
    }
  }

  return rows;
}

type MappedField =
  | 'title'
  | 'category'
  | 'year'
  | 'occurred_on'
  | 'org'
  | 'code'
  | 'authors'
  | 'level'
  | 'status'
  | 'amount'
  | 'abstract'
  | 'tags'
  | 'detail.volume_issue'
  | 'detail.impact_factor'
  | 'detail.issn';

function normalizeHeader(raw: string): string {
  return raw
    .replace(/^\uFEFF/, '')
    .trim()
    .toLowerCase()
    .replace(/（/g, '(')
    .replace(/）/g, ')')
    .replace(/：/g, ':')
    .replace(/\s+/g, '');
}

const HEADER_ALIASES: Record<MappedField, string[]> = {
  title: ['标题', '题名', '名称', '成果名称', '成果标题', 'title'],
  category: ['类别', '分类', '成果类别', 'category'],
  year: ['年份', 'year'],
  occurred_on: ['日期', '时间', '发表日期', '立项日期', '申请日期', '获奖日期', 'date', 'occurred_on'],
  org: [
    '期刊',
    '会议',
    '期刊/会议',
    '期刊或会议',
    '期刊/资助/发证机构',
    '单位',
    '机构',
    '下达单位',
    '授奖单位',
    '出版社',
    'journal',
    'venue',
    'org',
    'organization',
  ],
  code: ['doi', '编号', '专利号', '项目编号', '标准号', 'isbn', '编号/doi/专利号', 'code'],
  authors: ['作者', '完成人', '发明人', '参与人', '全部作者', '全部作者(含外部)', 'authors', 'contributors'],
  level: ['级别', '分区', '收录分区', '收录与分区', '级别/分区', '奖励级别', '项目级别', 'level'],
  status: ['状态', 'status'],
  amount: ['经费', '经费(万)', '经费(万元)', 'funding', 'amount'],
  abstract: ['摘要', '简介', '备注', '说明', '摘要说明', 'summary', 'abstract'],
  tags: ['标签', '关键词', '主题标签', 'tags', 'keywords'],
  'detail.volume_issue': ['卷期', '卷(期):页码', 'volume_issue'],
  'detail.impact_factor': ['影响因子', 'if', 'impact_factor'],
  'detail.issn': ['issn'],
};

const JOURNAL_HEADERS = new Set(['期刊', '会议', '期刊/会议', '期刊或会议', 'journal', 'venue']);

const HEADER_LOOKUP = new Map<string, MappedField>();
for (const [field, aliases] of Object.entries(HEADER_ALIASES) as Array<[MappedField, string[]]>) {
  for (const alias of aliases) {
    HEADER_LOOKUP.set(normalizeHeader(alias), field);
  }
}

function mapCategory(raw: string): string | null {
  const s = raw.trim().toLowerCase();
  if (!s) return null;
  if (['project', '承担项目', '项目', '科研项目', '工程项目'].includes(s) || /项目/.test(s)) {
    return 'project';
  }
  if (['paper', 'article', '学术论文', '论文', '期刊论文', '会议论文'].includes(s) || /论文/.test(s)) {
    return 'paper';
  }
  if (['patent', '专利', '发明专利', '知识产权'].includes(s) || /专利/.test(s)) {
    return 'patent';
  }
  if (['honor', 'award', '荣誉奖励', '荣誉', '奖励', '获奖'].includes(s) || /荣誉|奖励|获奖/.test(s)) {
    return 'honor';
  }
  if (
    ['standard', 'software', '标准与软著', '标准', '软著', '软件著作权'].includes(s) ||
    /标准|软著|著作权/.test(s)
  ) {
    return 'standard';
  }
  if (['other', '其他成果', '其他', '专著', '报告'].includes(s) || /其他/.test(s)) {
    return 'other';
  }
  return null;
}

function parseYearFromStrings(yearRaw: string, dateRaw: string): number | undefined {
  const ym = yearRaw.match(/\b(19\d{2}|20\d{2}|21\d{2})\b/);
  if (ym) return Number(ym[1]);
  const dm = dateRaw.match(/\b(19\d{2}|20\d{2}|21\d{2})\b/);
  if (dm) return Number(dm[1]);
  return undefined;
}

function normalizeDate(dateRaw: string): string | undefined {
  const s = dateRaw.trim();
  if (!s) return undefined;
  const m = s.match(/^(\d{4})[-/.年](\d{1,2})(?:[-/.月](\d{1,2}))?/);
  if (m) {
    const parts = [m[1], m[2].padStart(2, '0')];
    if (m[3]) parts.push(m[3].padStart(2, '0'));
    return parts.join('-');
  }
  const y = s.match(/^(\d{4})$/);
  if (y) return y[1];
  return s;
}

function parseAmount(raw: string): number | undefined {
  const cleaned = raw.replace(/[,，\s万元人民币￥$]/g, '');
  if (!cleaned) return undefined;
  const num = Number(cleaned);
  return Number.isFinite(num) && num >= 0 ? num : undefined;
}

function stripEmpty(item: ExternalLedgerItem): ExternalLedgerItem {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(item)) {
    if (v === undefined || v === '' || (Array.isArray(v) && v.length === 0)) continue;
    if (k === 'detail' && v && typeof v === 'object') {
      const d = Object.fromEntries(
        Object.entries(v as Record<string, string>).filter(([, val]) => val && val.trim())
      );
      if (Object.keys(d).length > 0) out.detail = d;
      continue;
    }
    out[k] = v;
  }
  return out as unknown as ExternalLedgerItem;
}

export function csvToExternalLedger(text: string, sourceName = ''): LedgerConversionResult {
  const rows = parseCSV(text);
  const warnings: string[] = [];
  const achievements: ExternalLedgerItem[] = [];
  let skipped = 0;

  if (rows.length < 2) {
    warnings.push('CSV 内容缺少表头或数据行（至少需要 1 行表头和 1 行数据）');
    return {
      payload: {
        _meta: {
          source: `CSV 导入${sourceName ? ` · ${sourceName}` : ''}`,
          count: 0,
          exported_at: new Date().toISOString(),
        },
        achievements: [],
      },
      count: 0,
      skipped: 0,
      warnings,
    };
  }

  const headerRow = rows[0];
  const colIndex = new Map<MappedField, number>();
  let orgHeaderIsJournal = false;

  headerRow.forEach((rawCol, idx) => {
    const norm = normalizeHeader(rawCol);
    const mapped = HEADER_LOOKUP.get(norm);
    if (mapped && !colIndex.has(mapped)) {
      colIndex.set(mapped, idx);
      if (mapped === 'org' && JOURNAL_HEADERS.has(norm)) {
        orgHeaderIsJournal = true;
      }
    }
  });

  if (!colIndex.has('title')) {
    warnings.push('未识别到标题列（支持表头：标题 / 题名 / 名称 / 成果名称 / title）');
    return {
      payload: {
        _meta: {
          source: `CSV 导入${sourceName ? ` · ${sourceName}` : ''}`,
          count: 0,
          exported_at: new Date().toISOString(),
        },
        achievements: [],
      },
      count: 0,
      skipped: rows.length - 1,
      warnings,
    };
  }

  const getCell = (row: string[], field: MappedField): string => {
    const idx = colIndex.get(field);
    if (idx === undefined || idx >= row.length) return '';
    return (row[idx] || '').trim();
  };

  for (let r = 1; r < rows.length; r += 1) {
    const row = rows[r];
    const title = getCell(row, 'title');
    if (!title) {
      skipped += 1;
      continue;
    }

    const rawCategory = getCell(row, 'category');
    const org = getCell(row, 'org');
    const code = getCell(row, 'code');
    const yearRaw = getCell(row, 'year');
    const dateRaw = getCell(row, 'occurred_on');
    const authors = getCell(row, 'authors');
    const level = getCell(row, 'level');
    const status = getCell(row, 'status');
    const amountRaw = getCell(row, 'amount');
    const abstract = getCell(row, 'abstract');
    const tagsRaw = getCell(row, 'tags');
    const volumeIssue = getCell(row, 'detail.volume_issue');
    const impactFactor = getCell(row, 'detail.impact_factor');
    const issn = getCell(row, 'detail.issn');

    const hasDoi = /10\.\d{4,9}\/[^\s]+/.test(code);
    const hasJournalSignal =
      hasDoi || Boolean(issn || volumeIssue || impactFactor) || (orgHeaderIsJournal && Boolean(org));
    const category = mapCategory(rawCategory) || (hasJournalSignal ? 'paper' : 'other');

    const year = parseYearFromStrings(yearRaw, dateRaw);
    const occurred_on = normalizeDate(dateRaw) || (year ? String(year) : undefined);
    const amount = parseAmount(amountRaw);
    const tags = tagsRaw
      ? tagsRaw
          .split(/[,;，；、]/)
          .map((t) => t.trim())
          .filter(Boolean)
          .slice(0, 12)
      : undefined;

    if (!year) {
      warnings.push(`第 ${r + 1} 行「${title.slice(0, 28)}」缺少年份`);
    }

    const detail: Record<string, string> = {};
    if (volumeIssue) detail.volume_issue = volumeIssue;
    if (impactFactor) detail.impact_factor = impactFactor;
    if (issn) detail.issn = issn;

    const item: ExternalLedgerItem = {
      category,
      title,
      year,
      occurred_on,
      org: org || undefined,
      code: code || undefined,
      authors: authors || undefined,
      level: level || undefined,
      status: status || undefined,
      amount,
      abstract: abstract || undefined,
      tags,
      detail: Object.keys(detail).length > 0 ? detail : undefined,
    };

    achievements.push(stripEmpty(item));
  }

  return {
    payload: {
      _meta: {
        source: `CSV 导入${sourceName ? ` · ${sourceName}` : ''}`,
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

/** Heuristic: does the text look like a CSV table? */
export function looksLikeCSV(text: string): boolean {
  const trimmed = (text || '').replace(/^\uFEFF/, '').trim();
  if (!trimmed) return false;
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) return false;
  if (/^@\s*[a-z]+\s*[{(]/i.test(trimmed)) return false;
  if (!trimmed.includes(',')) return false;

  const rows = parseCSV(trimmed);
  if (rows.length < 2) return false;
  const header = rows[0];
  if (header.length < 2) return false;

  const matchedHeaders = header.filter((h) => HEADER_LOOKUP.has(normalizeHeader(h))).length;
  if (matchedHeaders >= 1) return true;
  return rows[1].length === header.length && header.length >= 3;
}
