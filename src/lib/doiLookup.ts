/**
 * DOI helpers + Crossref lookup (https://api.crossref.org/works/{doi}, CORS-enabled).
 * Pure browser code: no storage, no new dependencies. Offline / timeout safe.
 */

const DOI_PATTERN = /(10\.\d{4,9}\/[^\s"'<>]+)/i;

/** Extracts a bare DOI from raw input ("https://doi.org/10.1/x", "doi: 10.1/x", "10.1/x"). */
export function extractDoi(raw: string): string | null {
  const text = (raw || '').trim();
  if (!text) return null;
  let decoded = text;
  try {
    decoded = decodeURIComponent(text);
  } catch {
    decoded = text;
  }
  const match = decoded.match(DOI_PATTERN);
  if (!match) return null;
  return match[1].replace(/[.,;:)\]}>]+$/, '');
}

export function looksLikeDoi(raw: string): boolean {
  return extractDoi(raw) !== null;
}

/** Lower-cased bare DOI used for comparisons ('' when the input is not a DOI). */
export function normalizeDoi(raw: string): string {
  const doi = extractDoi(raw);
  return doi ? doi.toLowerCase() : '';
}

export function doiUrl(doi: string): string {
  return `https://doi.org/${doi}`;
}

export interface DoiWork {
  doi: string;
  title: string;
  /** Journal / proceedings name (container-title). */
  containerTitle: string;
  /** YYYY, YYYY-MM or YYYY-MM-DD. */
  date: string;
  /** e.g. "16(4): 1024-1038". */
  volumeIssue: string;
  issn: string;
  /** Mapped to the paper_type options (期刊论文 / 国际会议论文 / 预印本 ...), '' when unknown. */
  paperType: string;
  url: string;
  /** Author names in printed order. */
  authors: string[];
}

export type DoiLookupErrorKind = 'invalid' | 'offline' | 'timeout' | 'not_found' | 'network' | 'parse' | 'aborted';

export class DoiLookupError extends Error {
  kind: DoiLookupErrorKind;
  constructor(kind: DoiLookupErrorKind, message: string) {
    super(message);
    this.kind = kind;
    this.name = 'DoiLookupError';
  }
}

const CJK = /[\u3400-\u9fff\uf900-\ufaff]/;

function cleanText(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

function firstText(raw: unknown): string {
  if (Array.isArray(raw)) {
    for (const item of raw) {
      const t = cleanText(item);
      if (t) return t;
    }
    return '';
  }
  return cleanText(raw);
}

function formatDateParts(raw: unknown): string {
  if (!raw || typeof raw !== 'object') return '';
  const parts = (raw as { 'date-parts'?: unknown })['date-parts'];
  if (!Array.isArray(parts) || !Array.isArray(parts[0])) return '';
  const [y, m, d] = parts[0] as unknown[];
  const year = Number(y);
  if (!Number.isFinite(year) || year < 1000) return '';
  const month = Number(m);
  if (!Number.isFinite(month) || month < 1 || month > 12) return String(year);
  const mm = String(month).padStart(2, '0');
  const day = Number(d);
  if (!Number.isFinite(day) || day < 1 || day > 31) return `${year}-${mm}`;
  return `${year}-${mm}-${String(day).padStart(2, '0')}`;
}

export function formatCrossrefAuthor(author: { given?: unknown; family?: unknown; name?: unknown }): string {
  const given = cleanText(author.given);
  const family = cleanText(author.family);
  if (!given && !family) return cleanText(author.name);
  if (CJK.test(given) || CJK.test(family)) return `${family}${given}`.replace(/\s+/g, '');
  return `${given} ${family}`.trim();
}

function mapPaperType(type: string): string {
  switch (type) {
    case 'journal-article':
      return '期刊论文';
    case 'proceedings-article':
      return '国际会议论文';
    case 'posted-content':
      return '预印本';
    default:
      return '';
  }
}

export function mapCrossrefMessage(doi: string, msg: Record<string, unknown>): DoiWork {
  const volume = cleanText(msg.volume);
  const issue = cleanText(msg.issue);
  const page = cleanText(msg.page) || cleanText(msg['article-number']);
  let volumeIssue = volume;
  if (issue) volumeIssue += `(${issue})`;
  if (page) volumeIssue = volumeIssue ? `${volumeIssue}: ${page}` : page;

  const date =
    formatDateParts(msg.issued) ||
    formatDateParts(msg['published-print']) ||
    formatDateParts(msg['published-online']) ||
    formatDateParts(msg.published) ||
    formatDateParts(msg.created);

  let containerTitle = firstText(msg['container-title']);
  if (!containerTitle) {
    const event = msg.event as { name?: unknown } | undefined;
    containerTitle = cleanText(event?.name);
  }

  const authorsRaw = Array.isArray(msg.author) ? (msg.author as Array<Record<string, unknown>>) : [];
  const ordered = [...authorsRaw].sort((a, b) => {
    // Crossref lists "first" before "additional"; keep the original order otherwise.
    const sa = a.sequence === 'first' ? 0 : 1;
    const sb = b.sequence === 'first' ? 0 : 1;
    return sa - sb;
  });
  const authors = ordered.map((a) => formatCrossrefAuthor(a)).filter(Boolean);

  const urlRaw = cleanText(msg.URL);
  return {
    doi,
    title: firstText(msg.title),
    containerTitle,
    date,
    volumeIssue,
    issn: firstText(msg.ISSN),
    paperType: mapPaperType(cleanText(msg.type)),
    url: /^https?:\/\//i.test(urlRaw) ? urlRaw : doiUrl(doi),
    authors,
  };
}

/**
 * Fetches DOI metadata from Crossref. Throws DoiLookupError with a user-facing (Chinese) message.
 * A 10s timeout is enforced with AbortController; an external signal can cancel early.
 */
export async function lookupDoi(
  rawDoi: string,
  options: { signal?: AbortSignal; timeoutMs?: number } = {}
): Promise<DoiWork> {
  const doi = extractDoi(rawDoi);
  if (!doi) throw new DoiLookupError('invalid', '不是有效的 DOI（应形如 10.1038/s41467-025-00001-x）');
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    throw new DoiLookupError('offline', '当前处于离线状态，无法查询 DOI；可稍后重试或手动填写');
  }

  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, options.timeoutMs ?? 10000);
  const onExternalAbort = () => controller.abort();
  if (options.signal) {
    if (options.signal.aborted) controller.abort();
    else options.signal.addEventListener('abort', onExternalAbort, { once: true });
  }

  const path = doi.split('/').map(encodeURIComponent).join('/');
  try {
    let res: Response;
    try {
      res = await fetch(`https://api.crossref.org/works/${path}`, {
        signal: controller.signal,
        headers: { Accept: 'application/json' },
      });
    } catch {
      if (timedOut) throw new DoiLookupError('timeout', '查询 Crossref 超时（10 秒），请检查网络后重试');
      if (options.signal?.aborted) throw new DoiLookupError('aborted', '已取消 DOI 查询');
      throw new DoiLookupError('network', '无法连接 Crossref（网络不可用或被拦截），可手动填写');
    }
    if (res.status === 404) throw new DoiLookupError('not_found', `Crossref 中未找到 DOI「${doi}」，请核对是否输入正确`);
    if (!res.ok) throw new DoiLookupError('network', `Crossref 返回错误（HTTP ${res.status}），请稍后重试`);
    let body: unknown;
    try {
      body = await res.json();
    } catch {
      throw new DoiLookupError('parse', 'Crossref 返回的数据无法解析');
    }
    const message = (body as { message?: unknown })?.message;
    if (!message || typeof message !== 'object') {
      throw new DoiLookupError('parse', 'Crossref 返回的数据格式不正确');
    }
    return mapCrossrefMessage(doi, message as Record<string, unknown>);
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener('abort', onExternalAbort);
  }
}
