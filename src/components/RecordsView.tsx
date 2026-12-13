import React, {
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  ArrowDownUp,
  ChevronDown,
  ChevronUp,
  ChevronsUpDown,
  CheckSquare,
  Copy,
  LayoutGrid,
  List,
  Paperclip,
  Plus,
  Search,
  SlidersHorizontal,
  Square,
  Star,
  Table2,
  Upload,
  X,
} from 'lucide-react';
import { useArchive } from '../context/ArchiveContext';
import {
  Achievement,
  AchievementCategory,
  AttachmentFilterMode,
  CATEGORY_META,
  CATEGORY_ORDER,
  Contributor,
  RecordsDrillFilter,
} from '../types/archive';
import { formatGBT7714 } from '../lib/textExporter';
import { updateQuery } from '../lib/urlState';
import { clickableProps } from '../lib/useDialog';
import {
  getIncompleteReasons,
  internalContributors,
  isCollectiveHonor,
  isEffectiveLead,
} from '../lib/validation';
import {
  DEFAULT_FILTERS,
  LayoutMode,
  RecordsFilters,
  SORT_DEFAULT_DIR,
  SORT_KEY_LABEL,
  SORT_PRESETS,
  SortKey,
  SortState,
  drillHasFilterFields,
  filtersFromDrill,
  parseImpactFactor,
  readRecordsUrlState,
  recordsUrlPatch,
} from './records/recordsState';
import {
  AuthorLine,
  EXTERNAL_TOOLTIP,
  buildHaystack,
  buildHighlighter,
  haystackMatches,
  joinHighlighted,
  roleSuffix,
  tokenizeQuery,
} from './records/recordsText';
import { BulkActionBar } from './records/BulkActionBar';

interface RecordsViewProps {
  drillFilter: RecordsDrillFilter | null;
  onSelectAchievement: (ach: Achievement, contextList: Achievement[]) => void;
  onOpenCreate: (presetCategory?: AchievementCategory) => void;
  onSendToInvoke: (achievementIds: string[]) => void;
  /** Optional: opens the import / migration workbench (shown in the empty-library state). */
  onOpenImport?: () => void;
}

/**
 * Module-level so a remount (tab switch) never re-applies a drill request that was already
 * consumed; only a NEW nonce from the parent triggers a drill.
 */
let lastAppliedNonce: number | null = null;

const PAGE_SIZE = 60;

type FilterDim =
  | 'ids'
  | 'category'
  | 'year'
  | 'role'
  | 'attachment'
  | 'incomplete'
  | 'collective'
  | 'status'
  | 'level'
  | 'tag'
  | 'member'
  | 'featured'
  | 'query';

/** Perspective-dependent data derived once per (achievements, perspective) change. */
interface Derived {
  reasons: string[];
  isLead: boolean;
  isCollective: boolean;
  isFeatured: boolean;
  attCount: number;
  impact: number | null;
  perspectiveContrib?: Contributor;
  /** Rank used for "角色/排名" sorting (perspective member, or best internal rank). */
  roleRank: number;
  internalIds: string[];
}

function getInlineDetailBits(item: Achievement, isCollective: boolean): string[] {
  const d = item.detail || {};
  const bits: string[] = [];
  if (item.category === 'paper') {
    if (d.volume_issue) bits.push(d.volume_issue);
    if (d.impact_factor) bits.push(`IF ${d.impact_factor}`);
  } else if (item.category === 'patent') {
    if (d.patent_type) bits.push(d.patent_type);
  } else if (item.category === 'honor') {
    if (d.award_grade) bits.push(d.award_grade);
    if (isCollective) {
      bits.push(d.collective_name ? `集体荣誉 · ${d.collective_name}` : '集体荣誉');
    } else if (d.rank) {
      bits.push(`排名 ${d.rank}`);
    }
  } else if (item.category === 'other') {
    if (d.work_scale) bits.push(d.work_scale);
  }
  return bits;
}

function bump<K>(map: Map<K, number>, key: K) {
  map.set(key, (map.get(key) || 0) + 1);
}

function sortedEntries(map: Map<string, number>, keep: string): Array<[string, number]> {
  const list = Array.from(map.entries());
  if (keep && !map.has(keep)) list.push([keep, 0]);
  return list.sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'zh-CN'));
}

const selectCls =
  'h-8 px-2 text-xs bg-white border border-[#E2DDD3] text-[#1C1917] focus:outline-none focus:border-[#1E3A5F] tabular-num cursor-pointer max-w-[200px]';

function toggleCls(active: boolean, activeTone: string) {
  return `h-8 px-2.5 inline-flex items-center gap-1 text-xs font-medium border transition-colors whitespace-nowrap shrink-0 cursor-pointer tabular-num ${
    active ? activeTone : 'bg-white text-[#57534E] border-[#E2DDD3] hover:text-[#1C1917]'
  }`;
}

const chipCls =
  'inline-flex items-center gap-1 bg-white border border-[#D6D0C4] px-2 py-0.5 hover:border-[#1C1917] cursor-pointer';

export function RecordsView({
  drillFilter,
  onSelectAchievement,
  onOpenCreate,
  onSendToInvoke,
  onOpenImport,
}: RecordsViewProps) {
  const {
    achievements,
    visibleAchievements,
    members,
    activeMember,
    setPerspective,
    toggleFeaturedForMember,
    pushToast,
    loading,
  } = useArchive();

  // ---- State (initialised from the URL `r.*` keys so tab switches / reloads keep it) ----
  const initialRef = useRef<ReturnType<typeof readRecordsUrlState> | null>(null);
  if (initialRef.current === null) initialRef.current = readRecordsUrlState();
  const init = initialRef.current;

  const [filters, setFilters] = useState<RecordsFilters>(init.filters);
  const [queryText, setQueryText] = useState(init.query);
  const [sort, setSort] = useState<SortState>(init.sort);
  const [layoutMode, setLayoutMode] = useState<LayoutMode>(init.layout);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [renderLimit, setRenderLimit] = useState(PAGE_SIZE);
  const [showMobileFilters, setShowMobileFilters] = useState(false);

  const searchInputRef = useRef<HTMLInputElement>(null);
  const sentinelRef = useRef<HTMLDivElement>(null);
  const anchorIdRef = useRef<string | null>(null);

  const deferredQuery = useDeferredValue(queryText);
  const tokens = useMemo(() => tokenizeQuery(deferredQuery), [deferredQuery]);
  const hl = useMemo(() => buildHighlighter(tokens), [tokens]);

  const patchFilters = useCallback((patch: Partial<RecordsFilters>) => {
    setFilters((prev) => ({ ...prev, ...patch }));
  }, []);

  const memberId = activeMember?.id ?? null;

  // ---- Drill-down contract: each nonce applied exactly once ----
  useEffect(() => {
    if (!drillFilter || drillFilter.nonce === lastAppliedNonce) return;
    lastAppliedNonce = drillFilter.nonce;
    const focusSearch = () => {
      window.setTimeout(() => {
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
      }, 30);
    };
    if (drillFilter.focusSearch && !drillHasFilterFields(drillFilter)) {
      focusSearch();
      return;
    }
    setFilters(filtersFromDrill(drillFilter));
    setQueryText('');
    if (drillFilter.focusSearch) focusSearch();
  }, [drillFilter]);

  // ---- Persist to URL (replaceState) ----
  useEffect(() => {
    updateQuery(recordsUrlPatch({ filters, query: deferredQuery, sort, layout: layoutMode }));
  }, [filters, deferredQuery, sort, layoutMode]);

  // ---- Reset incremental rendering when the result definition changes ----
  useEffect(() => {
    setRenderLimit(PAGE_SIZE);
  }, [filters, tokens, sort, layoutMode, memberId]);

  // ---- Prune selections of achievements that no longer exist (deleted / purged) ----
  useEffect(() => {
    if (loading) return;
    const validSet = new Set(achievements.map((a) => a.id));
    setSelectedIds((prev) => {
      let changed = false;
      const next = new Set<string>();
      for (const id of prev) {
        if (validSet.has(id)) next.add(id);
        else changed = true;
      }
      return changed ? next : prev;
    });
  }, [achievements, loading]);

  // ---- Precomputed per-achievement data ----
  const membersById = useMemo(() => new Map(members.map((m) => [m.id, m])), [members]);

  /**
   * Base list. Explicit `ids` (drill) and an explicit member filter take priority over the global
   * perspective: they are resolved against ALL achievements (e.g. records not linked to any member
   * are still reachable from a member perspective).
   */
  const perspectiveOverridden = filters.ids.length > 0 || Boolean(filters.memberId);
  const baseList = useMemo(() => {
    if (filters.ids.length > 0) {
      const set = new Set(filters.ids);
      return achievements.filter((a) => set.has(a.id));
    }
    if (filters.memberId) return achievements;
    return visibleAchievements;
  }, [achievements, visibleAchievements, filters.ids, filters.memberId]);

  /** Member whose role/lead/featured semantics apply (member filter > perspective). */
  const focusMemberId =
    filters.memberId && membersById.has(filters.memberId) ? filters.memberId : memberId;
  const focusMember = focusMemberId ? membersById.get(focusMemberId) ?? null : null;
  const focusIsSelf = Boolean(activeMember) && focusMemberId === memberId;

  const haystacks = useMemo(() => {
    const map = new Map<string, string>();
    for (const a of achievements) map.set(a.id, buildHaystack(a, membersById));
    return map;
  }, [achievements, membersById]);

  const derived = useMemo(() => {
    const map = new Map<string, Derived>();
    for (const item of baseList) {
      const internal = internalContributors(item);
      const perspectiveContrib = focusMemberId
        ? item.contributors.find((c) => c.memberId === focusMemberId)
        : undefined;
      const ranks = internal.map((c) => c.rank).filter((r) => Number.isFinite(r) && r > 0);
      const roleRank = focusMemberId
        ? perspectiveContrib?.rank || Number.POSITIVE_INFINITY
        : ranks.length > 0
          ? Math.min(...ranks)
          : Number.POSITIVE_INFINITY;
      map.set(item.id, {
        reasons: getIncompleteReasons(item, focusMemberId),
        isLead: isEffectiveLead(item, focusMemberId),
        isCollective: isCollectiveHonor(item),
        isFeatured: focusMemberId
          ? item.featuredByMemberIds.includes(focusMemberId)
          : item.featuredByMemberIds.length > 0,
        attCount: item.attachments?.length || 0,
        impact: parseImpactFactor(item.detail?.impact_factor),
        perspectiveContrib,
        roleRank,
        internalIds: Array.from(
          new Set([...(item.memberIds || []), ...internal.map((c) => c.memberId)])
        ),
      });
    }
    return map;
  }, [baseList, focusMemberId]);

  const idsSet = useMemo(() => new Set(filters.ids), [filters.ids]);

  // ---- Faceted filtering: each item is evaluated once; an item failing exactly one dimension
  // still counts towards that dimension's facet options. ----
  const { facets, matched } = useMemo(() => {
    const f = filters;
    const byCategory: Record<string, number> = { all: 0 };
    for (const cat of CATEGORY_ORDER) byCategory[cat] = 0;
    let roleAll = 0;
    let roleLead = 0;
    let roleParticipate = 0;
    let attAll = 0;
    let attWith = 0;
    let attWithout = 0;
    let incomplete = 0;
    let collective = 0;
    let featured = 0;
    const years = new Map<number, number>();
    const statuses = new Map<string, number>();
    const levels = new Map<string, number>();
    const tags = new Map<string, number>();
    const memberCounts = new Map<string, number>();
    const matchedList: Achievement[] = [];

    for (const item of baseList) {
      const d = derived.get(item.id);
      if (!d) continue;
      const fails: FilterDim[] = [];
      if (idsSet.size > 0 && !idsSet.has(item.id)) fails.push('ids');
      if (f.category !== 'all' && item.category !== f.category) fails.push('category');
      if (
        (f.year !== 'all' && item.year !== f.year) ||
        (f.yearFrom != null && item.year < f.yearFrom) ||
        (f.yearTo != null && item.year > f.yearTo)
      ) {
        fails.push('year');
      }
      if ((f.roleMode === 'lead' && !d.isLead) || (f.roleMode === 'participate' && d.isLead)) {
        fails.push('role');
      }
      if (
        (f.attachment === 'with' && d.attCount === 0) ||
        (f.attachment === 'without' && d.attCount > 0)
      ) {
        fails.push('attachment');
      }
      if (f.incompleteOnly && d.reasons.length === 0) fails.push('incomplete');
      if (f.excludeCollective && d.isCollective) fails.push('collective');
      if (f.status && item.status !== f.status) fails.push('status');
      if (f.level && item.level !== f.level) fails.push('level');
      if (f.tag && !(item.tags || []).includes(f.tag)) fails.push('tag');
      if (f.memberId && !d.internalIds.includes(f.memberId)) fails.push('member');
      if (f.featuredOnly && !d.isFeatured) fails.push('featured');
      if (fails.length > 1) continue;
      if (tokens.length > 0 && !haystackMatches(haystacks.get(item.id) ?? '', tokens)) {
        fails.push('query');
      }
      if (fails.length > 1) continue;

      const pass = fails.length === 0;
      const only = fails[0];
      const ok = (dim: FilterDim) => pass || only === dim;

      if (pass) matchedList.push(item);
      if (ok('category')) {
        byCategory.all += 1;
        byCategory[item.category] += 1;
      }
      if (ok('year')) bump(years, item.year);
      if (ok('role')) {
        roleAll += 1;
        if (d.isLead) roleLead += 1;
        else roleParticipate += 1;
      }
      if (ok('attachment')) {
        attAll += 1;
        if (d.attCount > 0) attWith += 1;
        else attWithout += 1;
      }
      if (ok('incomplete') && d.reasons.length > 0) incomplete += 1;
      if (ok('collective') && d.isCollective) collective += 1;
      if (ok('featured') && d.isFeatured) featured += 1;
      if (ok('status') && item.status) bump(statuses, item.status);
      if (ok('level') && item.level) bump(levels, item.level);
      if (ok('tag')) for (const t of item.tags || []) bump(tags, t);
      if (ok('member')) for (const id of d.internalIds) bump(memberCounts, id);
    }

    return {
      matched: matchedList,
      facets: {
        byCategory,
        roleAll,
        roleLead,
        roleParticipate,
        attAll,
        attWith,
        attWithout,
        incomplete,
        collective,
        featured,
        years,
        statuses,
        levels,
        tags,
        memberCounts,
      },
    };
  }, [baseList, derived, filters, idsSet, tokens, haystacks]);

  const sorted = useMemo(() => {
    const mul = sort.dir === 'asc' ? 1 : -1;
    const tie = (a: Achievement, b: Achievement) =>
      b.date.localeCompare(a.date) || a.title.localeCompare(b.title, 'zh-CN');
    const fundVal = (a: Achievement) => (a.category === 'project' ? a.funding || 0 : -1);
    return [...matched].sort((a, b) => {
      const da = derived.get(a.id);
      const db = derived.get(b.id);
      if (!da || !db) return 0;
      let r = 0;
      switch (sort.key) {
        case 'date':
          r = a.date.localeCompare(b.date);
          break;
        case 'title':
          r = a.title.localeCompare(b.title, 'zh-CN');
          break;
        case 'category':
          r = CATEGORY_ORDER.indexOf(a.category) - CATEGORY_ORDER.indexOf(b.category);
          break;
        case 'level':
        case 'status': {
          const va = a[sort.key] || '';
          const vb = b[sort.key] || '';
          if (!va !== !vb) return va ? -1 : 1; // empty values always last
          r = va.localeCompare(vb, 'zh-CN');
          break;
        }
        case 'role': {
          const fa = Number.isFinite(da.roleRank);
          const fb = Number.isFinite(db.roleRank);
          if (fa !== fb) return fa ? -1 : 1;
          r = Number(db.isLead) - Number(da.isLead) || (fa ? da.roleRank - db.roleRank : 0);
          break;
        }
        case 'funding':
          r = fundVal(a) - fundVal(b);
          break;
        case 'attachments':
          r = da.attCount - db.attCount;
          break;
        case 'impact': {
          if (da.impact == null || db.impact == null) {
            if (da.impact == null && db.impact == null) break;
            return da.impact == null ? 1 : -1; // no IF always last
          }
          r = da.impact - db.impact;
          break;
        }
        case 'lead':
          r = Number(da.isLead) - Number(db.isLead);
          break;
      }
      return r * mul || tie(a, b);
    });
  }, [matched, sort, derived]);

  const sortedIdSet = useMemo(() => new Set(sorted.map((a) => a.id)), [sorted]);
  const rendered = useMemo(() => sorted.slice(0, renderLimit), [sorted, renderLimit]);
  const remaining = Math.max(0, sorted.length - renderLimit);

  // ---- Incremental rendering auto-load ----
  useEffect(() => {
    if (remaining <= 0) return;
    const el = sentinelRef.current;
    if (!el || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) setRenderLimit((l) => l + PAGE_SIZE);
      },
      { rootMargin: '600px 0px' }
    );
    io.observe(el);
    return () => io.disconnect();
  }, [remaining, renderLimit, layoutMode]);

  // ---- Options for dropdowns ----
  const availableYears = useMemo(() => {
    const set = new Set(visibleAchievements.map((a) => a.year));
    if (filters.year !== 'all') set.add(filters.year);
    return Array.from(set).sort((a, b) => b - a);
  }, [visibleAchievements, filters.year]);

  const statusOptions = useMemo(
    () => sortedEntries(facets.statuses, filters.status),
    [facets.statuses, filters.status]
  );
  const levelOptions = useMemo(
    () => sortedEntries(facets.levels, filters.level),
    [facets.levels, filters.level]
  );
  const tagOptions = useMemo(
    () => sortedEntries(facets.tags, filters.tag),
    [facets.tags, filters.tag]
  );
  const memberOptions = useMemo(() => {
    return members
      .filter((m) => m.id !== memberId)
      .map((m) => ({ member: m, count: facets.memberCounts.get(m.id) || 0 }))
      .filter((o) => o.count > 0 || o.member.id === filters.memberId)
      .sort((a, b) => b.count - a.count || a.member.name.localeCompare(b.member.name, 'zh-CN'));
  }, [members, memberId, facets.memberCounts, filters.memberId]);

  const currentYear = new Date().getFullYear();

  // ---- Active filter bookkeeping ----
  const secondaryActiveCount =
    (filters.roleMode !== 'all' ? 1 : 0) +
    (filters.year !== 'all' ? 1 : 0) +
    (filters.yearFrom != null || filters.yearTo != null ? 1 : 0) +
    (filters.attachment !== 'all' ? 1 : 0) +
    (filters.incompleteOnly ? 1 : 0) +
    (filters.excludeCollective ? 1 : 0) +
    (filters.status ? 1 : 0) +
    (filters.level ? 1 : 0) +
    (filters.tag ? 1 : 0) +
    (filters.memberId ? 1 : 0) +
    (filters.featuredOnly ? 1 : 0);

  const hasActiveFilters =
    secondaryActiveCount > 0 ||
    filters.category !== 'all' ||
    filters.ids.length > 0 ||
    Boolean(queryText.trim());

  const resetAllFilters = () => {
    setFilters(DEFAULT_FILTERS);
    setQueryText('');
  };

  // ---- Sorting ----
  const toggleSort = (key: SortKey) => {
    setSort((prev) =>
      prev.key === key
        ? { key, dir: prev.dir === 'asc' ? 'desc' : 'asc' }
        : { key, dir: SORT_DEFAULT_DIR[key] }
    );
  };
  const sortValue = `${sort.key}_${sort.dir}`;
  const sortIsPreset = SORT_PRESETS.some((p) => p.value === sortValue);

  // ---- Selection ----
  const allFilteredSelected = sorted.length > 0 && sorted.every((item) => selectedIds.has(item.id));
  const someFilteredSelected = !allFilteredSelected && sorted.some((item) => selectedIds.has(item.id));

  const toggleSelectAllFiltered = () => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (allFilteredSelected) for (const item of sorted) next.delete(item.id);
      else for (const item of sorted) next.add(item.id);
      return next;
    });
  };

  const handleCheckboxClick = (e: React.MouseEvent<HTMLInputElement>, id: string) => {
    e.stopPropagation();
    const willSelect = !selectedIds.has(id);
    const anchor = anchorIdRef.current;
    if (e.shiftKey && anchor && anchor !== id) {
      const ids = sorted.map((a) => a.id);
      const i = ids.indexOf(anchor);
      const j = ids.indexOf(id);
      if (i >= 0 && j >= 0) {
        const range = ids.slice(Math.min(i, j), Math.max(i, j) + 1);
        setSelectedIds((prev) => {
          const next = new Set(prev);
          for (const rid of range) {
            if (willSelect) next.add(rid);
            else next.delete(rid);
          }
          return next;
        });
        anchorIdRef.current = id;
        return;
      }
    }
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (willSelect) next.add(id);
      else next.delete(id);
      return next;
    });
    anchorIdRef.current = id;
  };

  const clearSelection = useCallback(() => {
    setSelectedIds(new Set());
    anchorIdRef.current = null;
  }, []);

  // Esc clears the selection (unless typing in a field or a modal dialog is open).
  const hasSelection = selectedIds.size > 0;
  useEffect(() => {
    if (!hasSelection) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      if (document.querySelector('[aria-modal="true"]')) return;
      const t = e.target;
      if (t instanceof HTMLInputElement && t.type !== 'checkbox') return;
      if (t instanceof HTMLTextAreaElement || t instanceof HTMLSelectElement) return;
      if (t instanceof HTMLElement && t.isContentEditable) return;
      clearSelection();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [hasSelection, clearSelection]);

  const selectedAchievements = useMemo(() => {
    if (selectedIds.size === 0) return [];
    // Preserve current sort order when exporting/invoking; hidden selections go last.
    const inFiltered = sorted.filter((a) => selectedIds.has(a.id));
    const extras = visibleAchievements.filter(
      (a) => selectedIds.has(a.id) && !sortedIdSet.has(a.id)
    );
    return [...inFiltered, ...extras];
  }, [selectedIds, sorted, sortedIdSet, visibleAchievements]);

  const hiddenSelectedIds = useMemo(
    () => selectedAchievements.filter((a) => !sortedIdSet.has(a.id)).map((a) => a.id),
    [selectedAchievements, sortedIdSet]
  );

  const deselectHidden = () => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      for (const id of hiddenSelectedIds) next.delete(id);
      return next;
    });
  };

  // ---- Row actions ----
  const openItem = (item: Achievement) => onSelectAchievement(item, sorted);

  const handleQuickCopy = async (e: React.MouseEvent, item: Achievement) => {
    e.stopPropagation();
    const citation = formatGBT7714([item], memberId);
    try {
      await navigator.clipboard.writeText(citation);
      pushToast('已复制引用', 'success');
    } catch {
      pushToast('复制失败', 'error');
    }
  };

  const handleTogglePin = (e: React.MouseEvent, item: Achievement) => {
    e.stopPropagation();
    if (!activeMember) {
      pushToast('请先切换至具体成员视角再设代表作', 'info');
      return;
    }
    void toggleFeaturedForMember(item.id, activeMember.id);
  };

  const renderCheckbox = (item: Achievement, sizeCls = 'w-4 h-4') => (
    <input
      type="checkbox"
      checked={selectedIds.has(item.id)}
      onChange={() => undefined}
      onClick={(e) => handleCheckboxClick(e, item.id)}
      onMouseDown={(e) => {
        if (e.shiftKey) e.preventDefault(); // avoid text selection on shift-click
      }}
      aria-label={`选择「${item.title}」`}
      title="勾选（按住 Shift 可连续多选）"
      className={`${sizeCls} shrink-0 accent-[#1E3A5F] cursor-pointer`}
    />
  );

  const renderPinButton = (item: Achievement, isPinned: boolean) => (
    <button
      type="button"
      onClick={(e) => handleTogglePin(e, item)}
      aria-label={isPinned ? '取消代表作' : '设为代表作'}
      aria-pressed={isPinned}
      title={isPinned ? '取消代表作' : '设为代表作'}
      className="p-1.5 text-[#78716C] hover:text-[#8C6239] transition-colors cursor-pointer"
    >
      <Star
        className={`w-4 h-4 ${isPinned ? 'fill-[#8C6239] text-[#8C6239]' : ''}`}
        aria-hidden="true"
      />
    </button>
  );

  if (loading) {
    return (
      <div className="space-y-3 animate-pulse" aria-busy="true" aria-label="正在加载成果档案">
        {[1, 2, 3, 4, 5].map((i) => (
          <div key={i} className="h-20 bg-[#EFECE5]" />
        ))}
      </div>
    );
  }

  const memberName = (id: string) => membersById.get(id)?.name || '未知成员';

  // ---- Table helpers ----
  const renderSortTh = (key: SortKey, label: React.ReactNode, className: string) => {
    const active = sort.key === key;
    const Icon = !active ? ChevronsUpDown : sort.dir === 'asc' ? ChevronUp : ChevronDown;
    return (
      <th
        scope="col"
        aria-sort={active ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none'}
        className={`py-2.5 px-2.5 font-medium whitespace-nowrap ${className}`}
      >
        <button
          type="button"
          onClick={() => toggleSort(key)}
          className={`inline-flex items-center gap-0.5 hover:text-[#1C1917] cursor-pointer ${
            active ? 'text-[#1C1917]' : ''
          }`}
        >
          {label}
          <Icon className={`w-3 h-3 ${active ? '' : 'opacity-50'}`} aria-hidden="true" />
        </button>
      </th>
    );
  };

  const loadMore =
    remaining > 0 ? (
      <div className="flex flex-col items-center gap-2 pt-1">
        <div ref={sentinelRef} aria-hidden="true" className="h-px w-full" />
        <button
          type="button"
          onClick={() => setRenderLimit((l) => l + PAGE_SIZE)}
          className="h-9 px-4 inline-flex items-center text-xs font-medium border border-[#E2DDD3] bg-white text-[#1C1917] hover:bg-[#EFECE5] transition-colors cursor-pointer tabular-num"
        >
          加载更多（剩余 {remaining}）
        </button>
      </div>
    ) : null;

  // ---- Results ----
  let results: React.ReactNode;
  if (achievements.length === 0) {
    results = (
      <div className="bg-white border border-[#E2DDD3] p-12 text-center space-y-4">
        <p className="font-editorial text-xl text-[#1C1917]">成果库还是空的</p>
        <p className="text-xs text-[#78716C]">录入第一条成果，或从既有档案文件导入。</p>
        <div className="flex flex-wrap items-center justify-center gap-3">
          <button
            type="button"
            onClick={() => onOpenCreate()}
            className="inline-flex items-center gap-1.5 h-9 px-4 text-xs font-medium bg-[#1C1917] text-[#F8F6F1] hover:bg-[#292524] transition-colors cursor-pointer"
          >
            <Plus className="w-4 h-4" aria-hidden="true" />
            录入成果
          </button>
          {onOpenImport && (
            <button
              type="button"
              onClick={onOpenImport}
              className="inline-flex items-center gap-1.5 h-9 px-4 text-xs font-medium border border-[#E2DDD3] text-[#1C1917] hover:bg-[#EFECE5] transition-colors cursor-pointer"
            >
              <Upload className="w-4 h-4" aria-hidden="true" />
              导入档案
            </button>
          )}
        </div>
      </div>
    );
  } else if (visibleAchievements.length === 0 && activeMember) {
    results = (
      <div className="bg-white border border-[#E2DDD3] p-12 text-center space-y-4">
        <p className="font-editorial text-xl text-[#1C1917]">
          {activeMember.name} 名下暂无成果
        </p>
        <p className="text-xs text-[#78716C]">当前为成员视角，仅显示该成员署名的成果。</p>
        <div className="flex flex-wrap items-center justify-center gap-3">
          <button
            type="button"
            onClick={() => setPerspective('all')}
            className="h-9 px-4 inline-flex items-center text-xs font-medium border border-[#E2DDD3] text-[#1C1917] hover:bg-[#EFECE5] transition-colors cursor-pointer"
          >
            切回全员视角
          </button>
          <button
            type="button"
            onClick={() => onOpenCreate()}
            className="inline-flex items-center gap-1.5 h-9 px-4 text-xs font-medium bg-[#1C1917] text-[#F8F6F1] hover:bg-[#292524] transition-colors cursor-pointer"
          >
            <Plus className="w-4 h-4" aria-hidden="true" />
            录入成果
          </button>
        </div>
      </div>
    );
  } else if (sorted.length === 0) {
    results = (
      <div className="bg-white border border-[#E2DDD3] p-12 text-center space-y-4">
        <p className="font-editorial text-xl text-[#1C1917]">当前筛选无结果</p>
        <p className="text-xs text-[#78716C]">
          共 {visibleAchievements.length} 项成果，均不满足当前筛选条件。
        </p>
        <div className="flex flex-wrap items-center justify-center gap-3">
          <button
            type="button"
            onClick={resetAllFilters}
            className="h-9 px-4 inline-flex items-center text-xs font-medium bg-[#1C1917] text-[#F8F6F1] hover:bg-[#292524] transition-colors cursor-pointer"
          >
            重置筛选
          </button>
          <button
            type="button"
            onClick={() =>
              onOpenCreate(filters.category === 'all' ? undefined : filters.category)
            }
            className="inline-flex items-center gap-1.5 h-9 px-4 text-xs font-medium border border-[#E2DDD3] text-[#1C1917] hover:bg-[#EFECE5] transition-colors cursor-pointer"
          >
            <Plus className="w-4 h-4" aria-hidden="true" />
            录入成果
          </button>
        </div>
      </div>
    );
  } else if (layoutMode === 'table') {
    results = (
      <div className="bg-white border border-[#E2DDD3] overflow-x-auto">
        <table className="w-full text-left border-collapse text-xs">
          <caption className="sr-only">成果台账（点击表头排序）</caption>
          <thead>
            <tr className="border-b border-[#E2DDD3] bg-[#FBF9F5] text-[#78716C]">
              <th scope="col" className="py-2.5 pl-4 pr-2 w-9">
                <input
                  type="checkbox"
                  checked={allFilteredSelected}
                  ref={(el) => {
                    if (el) el.indeterminate = someFilteredSelected;
                  }}
                  onChange={toggleSelectAllFiltered}
                  aria-label="全选或取消全选当前筛选结果"
                  className="w-3.5 h-3.5 accent-[#1E3A5F] cursor-pointer"
                />
              </th>
              {renderSortTh('date', '日期', '')}
              {renderSortTh('category', '类别', '')}
              {renderSortTh('title', '成果标题', 'min-w-[240px]')}
              {renderSortTh('level', '级别 / 期刊 / 机构', 'min-w-[160px]')}
              {renderSortTh('role', activeMember ? '本人角色' : '第一完成人', '')}
              {renderSortTh('funding', '经费(万)', 'text-right')}
              {renderSortTh('attachments', '材料', 'text-center')}
              {renderSortTh('status', '状态', 'text-right pr-4')}
            </tr>
          </thead>
          <tbody className="divide-y divide-[#EFECE5]">
            {rendered.map((item) => {
              const d = derived.get(item.id);
              if (!d) return null;
              const isSelected = selectedIds.has(item.id);
              const firstContrib = item.contributors[0];
              const rowActivate = clickableProps(() => openItem(item));
              return (
                <tr
                  key={item.id}
                  tabIndex={0}
                  onClick={rowActivate.onClick}
                  onKeyDown={rowActivate.onKeyDown}
                  className={`transition-colors cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#1E3A5F] ${
                    isSelected ? 'bg-[#1E3A5F]/6' : 'hover:bg-[#FBF9F5]'
                  }`}
                >
                  <td className="py-2.5 pl-4 pr-2" onClick={(e) => e.stopPropagation()}>
                    {renderCheckbox(item, 'w-3.5 h-3.5')}
                  </td>
                  <td className="py-2.5 px-2.5 tabular-num text-[#57534E] whitespace-nowrap">
                    {item.date}
                  </td>
                  <td className="py-2.5 px-2.5 font-medium text-[#1E3A5F] whitespace-nowrap">
                    {CATEGORY_META[item.category].shortLabel}
                  </td>
                  <td className="py-2.5 px-2.5">
                    <div className="font-medium text-[#1C1917] text-[13px] leading-snug line-clamp-1">
                      {d.isFeatured && activeMember && (
                        <Star
                          className="inline w-3 h-3 mr-1 -mt-0.5 fill-[#8C6239] text-[#8C6239]"
                          aria-label="代表作"
                        />
                      )}
                      {hl(item.title)}
                    </div>
                    {d.reasons.length > 0 && (
                      <span className="text-[11px] text-[#8C6239]">
                        待补：{d.reasons.join('、')}
                      </span>
                    )}
                  </td>
                  <td className="py-2.5 px-2.5 text-[#57534E] max-w-[210px] truncate">
                    {item.level || item.organization
                      ? joinHighlighted([item.level, item.organization], hl)
                      : '—'}
                  </td>
                  <td className="py-2.5 px-2.5 whitespace-nowrap">
                    {activeMember ? (
                      <span className={d.isLead ? 'text-[#8C6239] font-medium' : 'text-[#57534E]'}>
                        {d.perspectiveContrib ? roleSuffix(d.perspectiveContrib) : '参与'}
                      </span>
                    ) : firstContrib ? (
                      <span>
                        <span
                          className={firstContrib.memberId ? 'text-[#1C1917]' : 'text-[#78716C]'}
                          title={firstContrib.memberId ? undefined : EXTERNAL_TOOLTIP}
                        >
                          {hl(firstContrib.name)}
                        </span>
                        {item.contributors.length > 1 && (
                          <span className="text-[#78716C]"> 等{item.contributors.length}人</span>
                        )}
                      </span>
                    ) : (
                      <span className="text-[#D6D0C4]">—</span>
                    )}
                  </td>
                  <td className="py-2.5 px-2.5 text-right tabular-num whitespace-nowrap">
                    {item.category === 'project' && item.funding > 0 ? (
                      <span
                        className={d.isLead ? 'text-[#1E3A5F] font-medium' : 'text-[#78716C]'}
                        title={d.isLead ? '牵头项目经费' : '参与项目总经费（不计入牵头经费统计）'}
                      >
                        {item.funding}
                        {!d.isLead ? '*' : ''}
                      </span>
                    ) : (
                      <span className="text-[#D6D0C4]">—</span>
                    )}
                  </td>
                  <td className="py-2.5 px-2.5 text-center tabular-num whitespace-nowrap">
                    {d.attCount > 0 ? (
                      <span
                        className="inline-flex items-center gap-0.5 text-[#1F4E3D] font-medium"
                        aria-label={`${d.attCount} 份证明材料`}
                      >
                        <Paperclip className="w-3 h-3" aria-hidden="true" />
                        {d.attCount}
                      </span>
                    ) : (
                      <span className="text-[#D6D0C4]">—</span>
                    )}
                  </td>
                  <td className="py-2.5 pl-2.5 pr-4 text-right text-[#57534E] whitespace-nowrap">
                    {hl(item.status)}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    );
  } else if (layoutMode === 'list') {
    results = (
      <div className="bg-white border border-[#E2DDD3] divide-y divide-[#E2DDD3]">
        {rendered.map((item) => {
          const d = derived.get(item.id);
          if (!d) return null;
          const isSelected = selectedIds.has(item.id);
          const isPinned = Boolean(activeMember) && d.isFeatured;
          const detailBits = getInlineDetailBits(item, d.isCollective);
          return (
            <article
              key={item.id}
              {...clickableProps(() => openItem(item), `查看成果：${item.title}`)}
              className={`p-5 transition-colors cursor-pointer flex items-start gap-3.5 focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#1E3A5F] ${
                isSelected ? 'bg-[#1E3A5F]/6' : 'hover:bg-[#FBF9F5]'
              }`}
            >
              <div className="mt-1" onClick={(e) => e.stopPropagation()}>
                {renderCheckbox(item)}
              </div>

              <div className="flex-1 min-w-0 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                <div className="space-y-1.5 min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2 text-xs text-[#78716C]">
                    <span className="font-medium text-[#1E3A5F]">
                      {CATEGORY_META[item.category].shortLabel}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span className="tabular-num">
                      {item.date}
                      {item.category === 'project' && item.detail?.end_date
                        ? ` ~ ${item.detail.end_date}`
                        : ''}
                    </span>
                    {item.level && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span>{hl(item.level)}</span>
                      </>
                    )}
                    {detailBits.map((bit) => (
                      <React.Fragment key={bit}>
                        <span aria-hidden="true">·</span>
                        <span className="tabular-num">{hl(bit)}</span>
                      </React.Fragment>
                    ))}
                    {item.status && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span>{hl(item.status)}</span>
                      </>
                    )}
                    {item.category === 'project' && item.funding > 0 && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span
                          className={`tabular-num ${
                            d.isLead ? 'text-[#1E3A5F] font-medium' : 'text-[#78716C]'
                          }`}
                        >
                          {item.funding} 万元{!d.isLead ? '（参与）' : ''}
                        </span>
                      </>
                    )}
                    {d.attCount > 0 && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span
                          className="inline-flex items-center gap-1 text-[#1F4E3D] tabular-num font-medium"
                          aria-label={`${d.attCount} 份证明材料`}
                        >
                          <Paperclip className="w-3 h-3" aria-hidden="true" />
                          {d.attCount}
                        </span>
                      </>
                    )}
                    {d.reasons.length > 0 && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span title={d.reasons.join('、')} className="text-[#8C6239] font-medium">
                          待补全：{d.reasons[0]}
                          {d.reasons.length > 1 ? ` 等${d.reasons.length}项` : ''}
                        </span>
                      </>
                    )}
                  </div>

                  <h2 className="font-editorial text-lg font-semibold text-[#1C1917] leading-snug">
                    {hl(item.title)}
                  </h2>

                  <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-[#57534E]">
                    <span>
                      <AuthorLine
                        contributors={item.contributors}
                        activeMemberId={memberId}
                        hl={hl}
                      />
                    </span>
                    {item.organization && (
                      <>
                        <span aria-hidden="true" className="text-[#D6D0C4]">
                          /
                        </span>
                        <span>{hl(item.organization)}</span>
                      </>
                    )}
                    {item.code && (
                      <>
                        <span aria-hidden="true" className="text-[#D6D0C4]">
                          /
                        </span>
                        <span className="tabular-num text-[#78716C]">{hl(item.code)}</span>
                      </>
                    )}
                  </div>
                </div>

                <div className="flex items-center justify-between lg:justify-end gap-3 shrink-0 pt-2 lg:pt-0 border-t lg:border-t-0 border-[#EFECE5]">
                  {d.perspectiveContrib && (
                    <span
                      className={`text-xs font-medium whitespace-nowrap ${
                        d.isLead ? 'text-[#8C6239]' : 'text-[#78716C]'
                      }`}
                    >
                      {d.perspectiveContrib.role}
                    </span>
                  )}

                  <div className="flex items-center gap-1">
                    {activeMember && renderPinButton(item, isPinned)}
                    <button
                      type="button"
                      onClick={(e) => void handleQuickCopy(e, item)}
                      aria-label="复制 GB/T 7714 引用"
                      title="复制引用"
                      className="inline-flex items-center gap-1 px-2.5 py-1 text-xs text-[#57534E] hover:text-[#1C1917] hover:bg-[#EFECE5] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                      引用
                    </button>
                  </div>
                </div>
              </div>
            </article>
          );
        })}
      </div>
    );
  } else {
    results = (
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5 items-stretch">
        {rendered.map((item) => {
          const d = derived.get(item.id);
          if (!d) return null;
          const isSelected = selectedIds.has(item.id);
          const isPinned = Boolean(activeMember) && d.isFeatured;
          return (
            <article
              key={item.id}
              {...clickableProps(() => openItem(item), `查看成果：${item.title}`)}
              className={`h-full bg-white border p-5 transition-colors cursor-pointer flex flex-col justify-between gap-4 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#1E3A5F] ${
                isSelected
                  ? 'border-[#1E3A5F] bg-[#1E3A5F]/4'
                  : 'border-[#E2DDD3] hover:border-[#1C1917]/40'
              }`}
            >
              <div className="space-y-2.5">
                <div className="flex items-center justify-between text-xs text-[#78716C]">
                  <div className="flex items-center gap-2">
                    <span className="inline-flex" onClick={(e) => e.stopPropagation()}>
                      {renderCheckbox(item, 'w-3.5 h-3.5')}
                    </span>
                    <span className="font-medium text-[#1E3A5F]">
                      {CATEGORY_META[item.category].shortLabel}
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    {d.attCount > 0 && (
                      <span
                        className="inline-flex items-center gap-0.5 text-[#1F4E3D] tabular-num font-medium"
                        aria-label={`${d.attCount} 份证明材料`}
                      >
                        <Paperclip className="w-3 h-3" aria-hidden="true" />
                        {d.attCount}
                      </span>
                    )}
                    <span className="tabular-num">{item.date}</span>
                  </div>
                </div>
                <h2 className="font-editorial text-lg font-semibold text-[#1C1917] leading-snug">
                  {hl(item.title)}
                </h2>
                <p className="text-xs text-[#57534E]">
                  {joinHighlighted([item.level, item.organization, item.status], hl)}
                </p>
                {d.reasons.length > 0 && (
                  <p className="text-xs text-[#8C6239]">待补全：{d.reasons.join('、')}</p>
                )}
              </div>

              <div className="pt-3 border-t border-[#EFECE5] flex items-center justify-between gap-2 text-xs">
                <span className="text-[#57534E] truncate min-w-0">
                  <AuthorLine
                    contributors={item.contributors}
                    activeMemberId={memberId}
                    hl={hl}
                    max={4}
                    showActiveRole={false}
                  />
                </span>
                <div className="flex items-center gap-0.5 shrink-0">
                  {d.perspectiveContrib ? (
                    <span
                      className={`font-medium whitespace-nowrap mr-1 ${
                        d.isLead ? 'text-[#8C6239]' : 'text-[#78716C]'
                      }`}
                    >
                      {d.perspectiveContrib.role}
                    </span>
                  ) : (
                    <span className="text-[#78716C] tabular-num whitespace-nowrap mr-1">
                      {item.contributors.length} 人
                    </span>
                  )}
                  {activeMember && renderPinButton(item, isPinned)}
                  <button
                    type="button"
                    onClick={(e) => void handleQuickCopy(e, item)}
                    aria-label="复制 GB/T 7714 引用"
                    title="复制引用"
                    className="p-1.5 text-[#78716C] hover:text-[#1C1917] transition-colors cursor-pointer"
                  >
                    <Copy className="w-4 h-4" aria-hidden="true" />
                  </button>
                </div>
              </div>
            </article>
          );
        })}
      </div>
    );
  }

  const showResultsList =
    achievements.length > 0 && visibleAchievements.length > 0 && sorted.length > 0;

  const layoutButtons: Array<{
    mode: LayoutMode;
    label: string;
    short: string;
    title: string;
    Icon: typeof List;
  }> = [
    { mode: 'list', label: '列表视图', short: '列表', title: '年鉴列表视图', Icon: List },
    { mode: 'table', label: '表格视图', short: '台账表', title: '紧凑台账表格视图', Icon: Table2 },
    { mode: 'grid', label: '卡片视图', short: '卡片', title: '卡片视图', Icon: LayoutGrid },
  ];

  return (
    <div className={`space-y-5 ${selectedAchievements.length > 0 ? 'pb-40 sm:pb-28' : ''}`}>
      {/* Header + Sort + Layout Switcher */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 border-b border-[#E2DDD3] pb-4">
        <div className="flex flex-wrap items-baseline gap-3">
          <h1 className="font-editorial text-3xl font-semibold text-[#1C1917]">成果档案</h1>
          <span className="text-xs text-[#78716C] tabular-num" aria-live="polite">
            {activeMember ? activeMember.name : '全部成员'} ·{' '}
            {sorted.length === visibleAchievements.length
              ? `${visibleAchievements.length} 项成果`
              : `${sorted.length} / ${visibleAchievements.length} 项成果`}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 self-start sm:self-auto">
          <div className="inline-flex items-center gap-1.5 bg-white border border-[#E2DDD3] h-8 px-2.5">
            <ArrowDownUp className="w-3.5 h-3.5 text-[#78716C] shrink-0" aria-hidden="true" />
            <select
              value={sortValue}
              onChange={(e) => {
                const [key, dir] = e.target.value.split('_') as [SortKey, 'asc' | 'desc'];
                setSort({ key, dir });
              }}
              aria-label="排序方式"
              className="h-full text-xs text-[#1C1917] bg-transparent focus:outline-none cursor-pointer"
            >
              {!sortIsPreset && (
                <option value={sortValue}>
                  {SORT_KEY_LABEL[sort.key]} {sort.dir === 'asc' ? '↑' : '↓'}
                </option>
              )}
              {SORT_PRESETS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>

          <div
            className="inline-flex items-center border border-[#E2DDD3] bg-white h-8 p-0.5"
            role="group"
            aria-label="视图布局"
          >
            {layoutButtons.map(({ mode, label, short, title, Icon }) => (
              <button
                key={mode}
                type="button"
                onClick={() => setLayoutMode(mode)}
                title={title}
                aria-label={label}
                aria-pressed={layoutMode === mode}
                className={`h-full px-2.5 text-xs inline-flex items-center gap-1 transition-colors cursor-pointer ${
                  layoutMode === mode
                    ? 'bg-[#1C1917] text-white'
                    : 'text-[#57534E] hover:text-[#1C1917]'
                }`}
              >
                <Icon className="w-3.5 h-3.5" aria-hidden="true" />
                <span className="hidden sm:inline">{short}</span>
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Filter Toolbar */}
      <div className="space-y-3">
        {/* Row 1: Category Tabs + Search Box */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div
            className="flex flex-wrap items-center gap-1 p-1 bg-[#EFECE5]"
            role="tablist"
            aria-label="成果类别"
          >
            {(['all', ...CATEGORY_ORDER] as Array<'all' | AchievementCategory>).map((cat) => {
              const selected = filters.category === cat;
              return (
                <button
                  key={cat}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  aria-controls="records-results"
                  tabIndex={selected ? 0 : -1}
                  onClick={() => patchFilters({ category: cat })}
                  onKeyDown={(e) => {
                    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
                    e.preventDefault();
                    const order: Array<'all' | AchievementCategory> = ['all', ...CATEGORY_ORDER];
                    const idx = order.indexOf(cat);
                    const next =
                      order[(idx + (e.key === 'ArrowRight' ? 1 : -1) + order.length) % order.length];
                    patchFilters({ category: next });
                    const parent = e.currentTarget.parentElement;
                    window.setTimeout(() => {
                      parent
                        ?.querySelector<HTMLButtonElement>(`[data-cat="${next}"]`)
                        ?.focus();
                    }, 0);
                  }}
                  data-cat={cat}
                  className={`h-7 px-3 inline-flex items-center text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    selected
                      ? 'bg-white text-[#1C1917] shadow-xs'
                      : 'text-[#57534E] hover:text-[#1C1917]'
                  }`}
                >
                  {cat === 'all' ? '全部' : CATEGORY_META[cat].shortLabel}
                  <span className="tabular-num opacity-75 ml-1">{facets.byCategory[cat]}</span>
                </button>
              );
            })}
          </div>

          <div className="relative flex-1 min-w-[220px] max-w-sm">
            <Search
              className="w-4 h-4 text-[#78716C] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
              aria-hidden="true"
            />
            <input
              ref={searchInputRef}
              type="search"
              value={queryText}
              onChange={(e) => setQueryText(e.target.value)}
              placeholder="检索标题、期刊、编号、作者、标签（空格分隔多个词）"
              aria-label="检索成果"
              className="w-full h-9 pl-9 pr-8 text-xs bg-white border border-[#E2DDD3] text-[#1C1917] placeholder:text-[#A8A29E] focus:outline-none focus:border-[#1E3A5F] [&::-webkit-search-cancel-button]:hidden"
            />
            {queryText && (
              <button
                type="button"
                onClick={() => {
                  setQueryText('');
                  searchInputRef.current?.focus();
                }}
                aria-label="清空搜索词"
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[#78716C] hover:text-[#1C1917] cursor-pointer"
              >
                <X className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
            )}
          </div>
        </div>

        {/* Row 2: select-all + secondary filters (collapsible on mobile) */}
        <div className="flex flex-wrap items-start gap-2">
          {sorted.length > 0 && (
            <button
              type="button"
              onClick={toggleSelectAllFiltered}
              aria-pressed={allFilteredSelected}
              className="inline-flex items-center gap-1.5 h-8 px-2.5 text-xs bg-white border border-[#E2DDD3] text-[#57534E] hover:text-[#1C1917] transition-colors cursor-pointer"
            >
              {allFilteredSelected ? (
                <CheckSquare className="w-3.5 h-3.5 text-[#1E3A5F]" aria-hidden="true" />
              ) : (
                <Square className="w-3.5 h-3.5 text-[#78716C]" aria-hidden="true" />
              )}
              <span>全选列表</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => setShowMobileFilters((v) => !v)}
            aria-expanded={showMobileFilters}
            aria-controls="records-filter-panel"
            className={`sm:hidden ${toggleCls(
              secondaryActiveCount > 0,
              'bg-[#1E3A5F] text-white border-[#1E3A5F]'
            )}`}
          >
            <SlidersHorizontal className="w-3.5 h-3.5" aria-hidden="true" />
            筛选{secondaryActiveCount > 0 ? ` (${secondaryActiveCount})` : ''}
            {showMobileFilters ? (
              <ChevronUp className="w-3 h-3" aria-hidden="true" />
            ) : (
              <ChevronDown className="w-3 h-3" aria-hidden="true" />
            )}
          </button>

          <div
            id="records-filter-panel"
            className={`${
              showMobileFilters ? 'flex' : 'hidden'
            } sm:flex w-full sm:w-auto sm:flex-1 flex-wrap items-center gap-2`}
          >
            {/* Role segmented control */}
            <div
              className="inline-flex items-center h-8 p-0.5 bg-[#EFECE5] border border-[#E2DDD3] text-xs max-w-full overflow-x-auto"
              role="group"
              aria-label="按角色筛选"
            >
              {(
                [
                  ['all', `全部角色 (${facets.roleAll})`, 'bg-white text-[#1C1917] font-medium shadow-2xs'],
                  [
                    'lead',
                    `${activeMember ? '本人牵头' : '本库牵头'} (${facets.roleLead})`,
                    'bg-[#1E3A5F] text-white font-medium',
                  ],
                  [
                    'participate',
                    `${activeMember ? '本人参与' : '仅参与'} (${facets.roleParticipate})`,
                    'bg-[#1C1917] text-white font-medium',
                  ],
                ] as const
              ).map(([mode, label, activeTone]) => (
                <button
                  key={mode}
                  type="button"
                  aria-pressed={filters.roleMode === mode}
                  onClick={() =>
                    patchFilters({
                      roleMode: mode !== 'all' && filters.roleMode === mode ? 'all' : mode,
                    })
                  }
                  className={`h-full px-2.5 inline-flex items-center transition-colors whitespace-nowrap cursor-pointer tabular-num ${
                    filters.roleMode === mode ? activeTone : 'text-[#57534E] hover:text-[#1C1917]'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            <button
              type="button"
              aria-pressed={filters.featuredOnly}
              onClick={() => patchFilters({ featuredOnly: !filters.featuredOnly })}
              title={
                activeMember
                  ? `仅显示 ${activeMember.name} 的代表作`
                  : '仅显示被任一成员设为代表作的成果'
              }
              className={toggleCls(filters.featuredOnly, 'bg-[#8C6239] text-white border-[#8C6239]')}
            >
              <Star
                className={`w-3.5 h-3.5 ${filters.featuredOnly ? 'fill-white' : ''}`}
                aria-hidden="true"
              />
              仅代表作 ({facets.featured})
            </button>

            <button
              type="button"
              aria-pressed={filters.incompleteOnly}
              onClick={() => patchFilters({ incompleteOnly: !filters.incompleteOnly })}
              className={toggleCls(filters.incompleteOnly, 'bg-[#8C6239] text-white border-[#8C6239]')}
            >
              待补字段 ({facets.incomplete})
            </button>

            {(facets.collective > 0 || filters.excludeCollective) && (
              <button
                type="button"
                aria-pressed={filters.excludeCollective}
                onClick={() => patchFilters({ excludeCollective: !filters.excludeCollective })}
                className={toggleCls(
                  filters.excludeCollective,
                  'bg-[#1F4E3D] text-white border-[#1F4E3D]'
                )}
              >
                排除集体 ({facets.collective})
              </button>
            )}

            <select
              value={filters.attachment}
              onChange={(e) => patchFilters({ attachment: e.target.value as AttachmentFilterMode })}
              aria-label="按证明材料筛选"
              className={selectCls}
            >
              <option value="all">证明材料 ({facets.attAll})</option>
              <option value="with">已附材料 ({facets.attWith})</option>
              <option value="without">缺证明材料 ({facets.attWithout})</option>
            </select>

            {/* Year & range */}
            <div className="inline-flex flex-wrap items-center gap-1" role="group" aria-label="时间范围">
              <select
                value={filters.year}
                onChange={(e) => {
                  const v = e.target.value === 'all' ? 'all' : Number(e.target.value);
                  patchFilters(
                    v === 'all' ? { year: 'all' } : { year: v, yearFrom: null, yearTo: null }
                  );
                }}
                aria-label="按年份筛选"
                className={selectCls}
              >
                <option value="all">全部年份</option>
                {availableYears.map((y) => (
                  <option key={y} value={y}>
                    {y} 年 ({facets.years.get(y) || 0})
                  </option>
                ))}
              </select>
              <select
                value={filters.yearFrom ?? ''}
                onChange={(e) =>
                  patchFilters({
                    yearFrom: e.target.value ? Number(e.target.value) : null,
                    year: 'all',
                  })
                }
                aria-label="起始年份"
                className={selectCls}
              >
                <option value="">起始年</option>
                {availableYears.map((y) => (
                  <option key={y} value={y}>
                    {y} 起
                  </option>
                ))}
              </select>
              <span className="text-[#A8A29E] text-xs" aria-hidden="true">
                –
              </span>
              <select
                value={filters.yearTo ?? ''}
                onChange={(e) =>
                  patchFilters({
                    yearTo: e.target.value ? Number(e.target.value) : null,
                    year: 'all',
                  })
                }
                aria-label="截止年份"
                className={selectCls}
              >
                <option value="">截止年</option>
                {availableYears.map((y) => (
                  <option key={y} value={y}>
                    至 {y}
                  </option>
                ))}
              </select>
              {[3, 5].map((n) => {
                const from = currentYear - (n - 1);
                const active = filters.yearFrom === from && filters.yearTo == null;
                return (
                  <button
                    key={n}
                    type="button"
                    aria-pressed={active}
                    onClick={() =>
                      patchFilters(
                        active
                          ? { yearFrom: null, yearTo: null }
                          : { yearFrom: from, yearTo: null, year: 'all' }
                      )
                    }
                    title={`${from} 年至今`}
                    className={toggleCls(active, 'bg-[#1E3A5F] text-white border-[#1E3A5F]')}
                  >
                    近{n}年
                  </button>
                );
              })}
            </div>

            {(statusOptions.length > 0 || filters.status) && (
              <select
                value={filters.status}
                onChange={(e) => patchFilters({ status: e.target.value })}
                aria-label="按状态筛选"
                className={selectCls}
              >
                <option value="">全部状态</option>
                {statusOptions.map(([s, n]) => (
                  <option key={s} value={s}>
                    {s} ({n})
                  </option>
                ))}
              </select>
            )}

            {(levelOptions.length > 0 || filters.level) && (
              <select
                value={filters.level}
                onChange={(e) => patchFilters({ level: e.target.value })}
                aria-label="按级别或收录分区筛选"
                className={selectCls}
              >
                <option value="">级别 / 收录分区</option>
                {levelOptions.map(([s, n]) => (
                  <option key={s} value={s}>
                    {s} ({n})
                  </option>
                ))}
              </select>
            )}

            {(tagOptions.length > 0 || filters.tag) && (
              <select
                value={filters.tag}
                onChange={(e) => patchFilters({ tag: e.target.value })}
                aria-label="按标签筛选"
                className={selectCls}
              >
                <option value="">全部标签</option>
                {tagOptions.map(([s, n]) => (
                  <option key={s} value={s}>
                    #{s} ({n})
                  </option>
                ))}
              </select>
            )}

            {(memberOptions.length > 0 || filters.memberId) && (
              <select
                value={filters.memberId}
                onChange={(e) => patchFilters({ memberId: e.target.value })}
                aria-label={activeMember ? '按合作成员筛选' : '按成员筛选'}
                className={selectCls}
              >
                <option value="">{activeMember ? '合作成员' : '全部成员'}</option>
                {memberOptions.map(({ member, count }) => (
                  <option key={member.id} value={member.id}>
                    {member.name} ({count})
                  </option>
                ))}
              </select>
            )}
          </div>
        </div>

        {/* Active Filter Summary Breadcrumb */}
        {hasActiveFilters && (
          <div className="flex flex-wrap items-center justify-between gap-2 bg-[#EFECE5]/65 border border-[#E2DDD3] px-3.5 py-2 text-xs">
            <div className="flex flex-wrap items-center gap-2 text-[#57534E]">
              <span>当前筛选：</span>
              {filters.ids.length > 0 && (
                <button
                  type="button"
                  onClick={() => patchFilters({ ids: [], idsLabel: '' })}
                  aria-label="移除指定条目筛选"
                  className={`${chipCls} text-[#1E3A5F] tabular-num`}
                >
                  {filters.idsLabel || '指定条目'} · {filters.ids.length} 项
                  <X className="w-3 h-3" aria-hidden="true" />
                </button>
              )}
              {filters.category !== 'all' && (
                <button
                  type="button"
                  onClick={() => patchFilters({ category: 'all' })}
                  className={`${chipCls} text-[#1C1917]`}
                >
                  类别：{CATEGORY_META[filters.category].shortLabel}
                  <X className="w-3 h-3" aria-hidden="true" />
                </button>
              )}
              {filters.year !== 'all' && (
                <button
                  type="button"
                  onClick={() => patchFilters({ year: 'all' })}
                  className={`${chipCls} text-[#1C1917] tabular-num`}
                >
                  年份：{filters.year}
                  <X className="w-3 h-3" aria-hidden="true" />
                </button>
              )}
              {(filters.yearFrom != null || filters.yearTo != null) && (
                <button
                  type="button"
                  onClick={() => patchFilters({ yearFrom: null, yearTo: null })}
                  className={`${chipCls} text-[#1C1917] tabular-num`}
                >
                  时间：{filters.yearFrom ?? '不限'} – {filters.yearTo ?? '至今'}
                  <X className="w-3 h-3" aria-hidden="true" />
                </button>
              )}
              {filters.roleMode !== 'all' && (
                <button
                  type="button"
                  onClick={() => patchFilters({ roleMode: 'all' })}
                  className={`${chipCls} text-[#1E3A5F]`}
                >
                  角色：{filters.roleMode === 'lead' ? '仅牵头' : '仅参与'}
                  <X className="w-3 h-3" aria-hidden="true" />
                </button>
              )}
              {filters.memberId && (
                <button
                  type="button"
                  onClick={() => patchFilters({ memberId: '' })}
                  className={`${chipCls} text-[#1C1917]`}
                >
                  成员：{memberName(filters.memberId)}
                  <X className="w-3 h-3" aria-hidden="true" />
                </button>
              )}
              {filters.featuredOnly && (
                <button
                  type="button"
                  onClick={() => patchFilters({ featuredOnly: false })}
                  className={`${chipCls} text-[#8C6239]`}
                >
                  仅代表作
                  <X className="w-3 h-3" aria-hidden="true" />
                </button>
              )}
              {filters.attachment !== 'all' && (
                <button
                  type="button"
                  onClick={() => patchFilters({ attachment: 'all' })}
                  className={`${chipCls} text-[#1C1917]`}
                >
                  {filters.attachment === 'with' ? '已附证明材料' : '缺证明材料'}
                  <X className="w-3 h-3" aria-hidden="true" />
                </button>
              )}
              {filters.incompleteOnly && (
                <button
                  type="button"
                  onClick={() => patchFilters({ incompleteOnly: false })}
                  className={`${chipCls} text-[#8C6239]`}
                >
                  待补字段
                  <X className="w-3 h-3" aria-hidden="true" />
                </button>
              )}
              {filters.excludeCollective && (
                <button
                  type="button"
                  onClick={() => patchFilters({ excludeCollective: false })}
                  className={`${chipCls} text-[#1F4E3D]`}
                >
                  已排除集体荣誉
                  <X className="w-3 h-3" aria-hidden="true" />
                </button>
              )}
              {filters.status && (
                <button
                  type="button"
                  onClick={() => patchFilters({ status: '' })}
                  className={`${chipCls} text-[#1C1917]`}
                >
                  状态：{filters.status}
                  <X className="w-3 h-3" aria-hidden="true" />
                </button>
              )}
              {filters.level && (
                <button
                  type="button"
                  onClick={() => patchFilters({ level: '' })}
                  className={`${chipCls} text-[#1C1917]`}
                >
                  级别：{filters.level}
                  <X className="w-3 h-3" aria-hidden="true" />
                </button>
              )}
              {filters.tag && (
                <button
                  type="button"
                  onClick={() => patchFilters({ tag: '' })}
                  className={`${chipCls} text-[#1C1917]`}
                >
                  标签：#{filters.tag}
                  <X className="w-3 h-3" aria-hidden="true" />
                </button>
              )}
              {queryText.trim() && (
                <button
                  type="button"
                  onClick={() => setQueryText('')}
                  className={`${chipCls} text-[#1C1917]`}
                >
                  关键词：“{queryText.trim()}”
                  <X className="w-3 h-3" aria-hidden="true" />
                </button>
              )}
            </div>

            <button
              type="button"
              onClick={resetAllFilters}
              className="text-[#1E3A5F] hover:underline font-medium shrink-0 cursor-pointer"
            >
              清空全部筛选
            </button>
          </div>
        )}
      </div>

      {/* Results */}
      <div id="records-results" aria-label="成果列表">
        {results}
      </div>
      {showResultsList && loadMore}

      {/* Bulk action bar (fixed to the viewport bottom on all screen sizes) */}
      {selectedAchievements.length > 0 && (
        <BulkActionBar
          selected={selectedAchievements}
          hiddenCount={hiddenSelectedIds.length}
          onDeselectHidden={deselectHidden}
          onClear={clearSelection}
          onSendToInvoke={onSendToInvoke}
          activeMember={activeMember}
        />
      )}
    </div>
  );
}
