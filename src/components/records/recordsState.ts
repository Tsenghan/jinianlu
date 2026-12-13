import {
  AchievementCategory,
  AttachmentFilterMode,
  CATEGORY_ORDER,
  RecordsDrillFilter,
  RoleFilterMode,
} from '../../types/archive';
import { getQueryParam } from '../../lib/urlState';

/** All filter dimensions owned by RecordsView (search text, sort & layout are kept separately). */
export interface RecordsFilters {
  category: 'all' | AchievementCategory;
  year: number | 'all';
  yearFrom: number | null;
  yearTo: number | null;
  roleMode: RoleFilterMode;
  attachment: AttachmentFilterMode;
  incompleteOnly: boolean;
  excludeCollective: boolean;
  status: string;
  memberId: string;
  tag: string;
  level: string;
  featuredOnly: boolean;
  /** Explicit id list from a drill-down ("指定条目"). Empty = no restriction. */
  ids: string[];
  idsLabel: string;
}

export const DEFAULT_FILTERS: RecordsFilters = {
  category: 'all',
  year: 'all',
  yearFrom: null,
  yearTo: null,
  roleMode: 'all',
  attachment: 'all',
  incompleteOnly: false,
  excludeCollective: false,
  status: '',
  memberId: '',
  tag: '',
  level: '',
  featuredOnly: false,
  ids: [],
  idsLabel: '',
};

export type SortKey =
  | 'date'
  | 'title'
  | 'category'
  | 'level'
  | 'status'
  | 'role'
  | 'funding'
  | 'attachments'
  | 'impact'
  | 'lead';
export type SortDir = 'asc' | 'desc';
export interface SortState {
  key: SortKey;
  dir: SortDir;
}

export const SORT_DEFAULT_DIR: Record<SortKey, SortDir> = {
  date: 'desc',
  title: 'asc',
  category: 'asc',
  level: 'asc',
  status: 'asc',
  role: 'asc',
  funding: 'desc',
  attachments: 'desc',
  impact: 'desc',
  lead: 'desc',
};

export const SORT_KEY_LABEL: Record<SortKey, string> = {
  date: '日期',
  title: '标题',
  category: '类别',
  level: '级别',
  status: '状态',
  role: '角色 / 排名',
  funding: '经费',
  attachments: '证明材料数',
  impact: '影响因子',
  lead: '牵头',
};

export const SORT_PRESETS: Array<{ value: string; label: string }> = [
  { value: 'date_desc', label: '时间最新 ↓' },
  { value: 'date_asc', label: '时间最早 ↑' },
  { value: 'lead_desc', label: '牵头优先' },
  { value: 'funding_desc', label: '经费从高到低 ↓' },
  { value: 'attachments_desc', label: '证明材料数 ↓' },
  { value: 'impact_desc', label: '影响因子 ↓' },
  { value: 'title_asc', label: '标题 A→Z' },
];

export const DEFAULT_SORT: SortState = { key: 'date', dir: 'desc' };

export type LayoutMode = 'list' | 'table' | 'grid';

const SORT_KEYS = Object.keys(SORT_DEFAULT_DIR) as SortKey[];

function parseYear(raw: string | null): number | null {
  if (!raw) return null;
  const n = Number(raw);
  return Number.isInteger(n) && n >= 1900 && n <= 2200 ? n : null;
}

export interface RecordsUrlState {
  filters: RecordsFilters;
  query: string;
  sort: SortState;
  layout: LayoutMode;
}

/** Reads every `r.*` key from the current URL (invalid values fall back to defaults). */
export function readRecordsUrlState(): RecordsUrlState {
  const cat = getQueryParam('r.cat');
  const role = getQueryParam('r.role');
  const att = getQueryParam('r.att');
  const sortKey = getQueryParam('r.sort');
  const dir = getQueryParam('r.dir');
  const layout = getQueryParam('r.layout');
  const key: SortKey = SORT_KEYS.includes(sortKey as SortKey) ? (sortKey as SortKey) : 'date';
  const idsRaw = getQueryParam('r.ids');

  return {
    filters: {
      category: CATEGORY_ORDER.includes(cat as AchievementCategory)
        ? (cat as AchievementCategory)
        : 'all',
      year: parseYear(getQueryParam('r.year')) ?? 'all',
      yearFrom: parseYear(getQueryParam('r.yf')),
      yearTo: parseYear(getQueryParam('r.yt')),
      roleMode: role === 'lead' || role === 'participate' ? role : 'all',
      attachment: att === 'with' || att === 'without' ? att : 'all',
      incompleteOnly: getQueryParam('r.inc') === '1',
      excludeCollective: getQueryParam('r.excol') === '1',
      status: getQueryParam('r.status') || '',
      memberId: getQueryParam('r.member') || '',
      tag: getQueryParam('r.tag') || '',
      level: getQueryParam('r.level') || '',
      featuredOnly: getQueryParam('r.feat') === '1',
      ids: idsRaw ? idsRaw.split(',').filter(Boolean) : [],
      idsLabel: idsRaw ? getQueryParam('r.idsl') || '' : '',
    },
    query: getQueryParam('r.q') || '',
    sort: { key, dir: dir === 'asc' || dir === 'desc' ? dir : SORT_DEFAULT_DIR[key] },
    layout: layout === 'table' || layout === 'grid' ? layout : 'list',
  };
}

/** Builds an updateQuery() patch; keys at default values are removed (null). */
export function recordsUrlPatch(
  state: RecordsUrlState
): Record<string, string | number | null> {
  const f = state.filters;
  return {
    'r.cat': f.category === 'all' ? null : f.category,
    'r.year': f.year === 'all' ? null : f.year,
    'r.yf': f.yearFrom,
    'r.yt': f.yearTo,
    'r.role': f.roleMode === 'all' ? null : f.roleMode,
    'r.att': f.attachment === 'all' ? null : f.attachment,
    'r.inc': f.incompleteOnly ? '1' : null,
    'r.excol': f.excludeCollective ? '1' : null,
    'r.status': f.status || null,
    'r.member': f.memberId || null,
    'r.tag': f.tag || null,
    'r.level': f.level || null,
    'r.feat': f.featuredOnly ? '1' : null,
    'r.ids': f.ids.length > 0 ? f.ids.join(',') : null,
    'r.idsl': f.ids.length > 0 && f.idsLabel ? f.idsLabel : null,
    'r.q': state.query.trim() ? state.query.trim() : null,
    'r.sort': state.sort.key === 'date' ? null : state.sort.key,
    'r.dir': state.sort.dir === SORT_DEFAULT_DIR[state.sort.key] ? null : state.sort.dir,
    'r.layout': state.layout === 'list' ? null : state.layout,
  };
}

/** True when the drill request specifies at least one non-default filter field. */
export function drillHasFilterFields(d: RecordsDrillFilter): boolean {
  return Boolean(
    (d.category && d.category !== 'all') ||
      (d.year !== undefined && d.year !== 'all') ||
      (d.roleMode && d.roleMode !== 'all') ||
      d.incompleteOnly ||
      (d.attachmentFilter && d.attachmentFilter !== 'all') ||
      d.statusFilter ||
      d.excludeCollective ||
      d.memberId ||
      d.tag ||
      d.level ||
      d.yearFrom != null ||
      d.yearTo != null ||
      (d.ids && d.ids.length > 0)
  );
}

/** Drill fields applied over a clean default state. */
export function filtersFromDrill(d: RecordsDrillFilter): RecordsFilters {
  const ids = (d.ids || []).filter(Boolean);
  return {
    ...DEFAULT_FILTERS,
    category: d.category ?? 'all',
    year: d.year ?? 'all',
    yearFrom: d.yearFrom ?? null,
    yearTo: d.yearTo ?? null,
    roleMode: d.roleMode ?? 'all',
    attachment: d.attachmentFilter ?? 'all',
    incompleteOnly: Boolean(d.incompleteOnly),
    excludeCollective: Boolean(d.excludeCollective),
    status: d.statusFilter ?? '',
    memberId: d.memberId ?? '',
    tag: d.tag ?? '',
    level: d.level ?? '',
    ids,
    idsLabel: ids.length > 0 ? d.idsLabel ?? '' : '',
  };
}

export function parseImpactFactor(raw: string | undefined): number | null {
  if (!raw) return null;
  const m = String(raw).match(/[0-9]+(?:\.[0-9]+)?/);
  if (!m) return null;
  const n = Number(m[0]);
  return Number.isFinite(n) ? n : null;
}
