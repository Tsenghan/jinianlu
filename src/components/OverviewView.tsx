import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Check,
  ChevronDown,
  ChevronRight,
  Clock,
  Paperclip,
  Plus,
  Star,
  Upload,
  Users,
} from 'lucide-react';
import { useArchive } from '../context/ArchiveContext';
import {
  Achievement,
  AchievementCategory,
  CATEGORY_META,
  RecordsDrillFilter,
} from '../types/archive';
import {
  getIncompleteReasons,
  isCollectiveHonor,
  isEffectiveLead,
  isLeadContributor,
  sumLeadProjectFunding,
} from '../lib/validation';
import { clickableProps } from '../lib/useDialog';
import { AuthorNames } from './analytics/AuthorNames';

type DrillInput = Omit<RecordsDrillFilter, 'nonce'>;

interface OverviewViewProps {
  onSelectAchievement: (ach: Achievement, contextList?: Achievement[]) => void;
  onOpenCreate: () => void;
  onOpenMembers: () => void;
  onDrillRecords: (filter?: DrillInput) => void;
  onNavigateInvoke: () => void;
}

/** Categories where a proof document (证明材料) is normally expected. 'other' is optional. */
const PROOF_EXPECTED: AchievementCategory[] = ['project', 'paper', 'patent', 'honor', 'standard'];
const ACTIVE_PROJECT_STATUSES = new Set(['在研', '延期']);
const DAY_MS = 86400000;
const RECENT_YEARS_DEFAULT = 3;

function parseDeadline(raw: string | undefined): Date | null {
  if (!raw) return null;
  const m = raw.trim().match(/^(\d{4})(?:\s*[-./年]\s*(\d{1,2}))?(?:\s*[-./月]\s*(\d{1,2}))?/);
  if (!m) return null;
  const y = Number(m[1]);
  const mo = m[2] ? Number(m[2]) : 0;
  const d = m[3] ? Number(m[3]) : 0;
  if (!Number.isFinite(y)) return null;
  if (mo >= 1 && mo <= 12 && d >= 1 && d <= 31) return new Date(y, mo - 1, d);
  if (mo >= 1 && mo <= 12) return new Date(y, mo, 0); // last day of that month
  return new Date(y, 11, 31); // year only → end of year
}

/** Date strings are YYYY / YYYY-MM / YYYY-MM-DD; lexicographic compare is chronological. */
function compareDateDesc(a: Achievement, b: Achievement): number {
  const d = (b.date || String(b.year)).localeCompare(a.date || String(a.year));
  if (d !== 0) return d;
  return (b.updatedAt || '').localeCompare(a.updatedAt || '');
}

function fmtFunding(v: number): string {
  return v.toFixed(1).replace(/\.0$/, '');
}

export function OverviewView({
  onSelectAchievement,
  onOpenCreate,
  onOpenMembers,
  onDrillRecords,
  onNavigateInvoke,
}: OverviewViewProps) {
  const {
    workspace,
    members,
    achievements,
    activeMember,
    visibleAchievements,
    setPerspective,
    loading,
    loadDemoArchiveData,
  } = useArchive();

  // Stable "today" for the lifetime of this view (avoids re-computing on every live refresh).
  const todayStart = useMemo(() => {
    const now = new Date();
    return new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  }, []);

  const chronicleByYear = useMemo(() => {
    const groups = new Map<number, Achievement[]>();
    for (const item of visibleAchievements) {
      const list = groups.get(item.year) || [];
      list.push(item);
      groups.set(item.year, list);
    }
    return Array.from(groups.entries())
      .sort((a, b) => b[0] - a[0])
      .map(([year, items]) => [year, [...items].sort(compareDateDesc)] as [number, Achievement[]]);
  }, [visibleAchievements]);

  // Year expansion: initialise once (recent 3 years), afterwards only ADD newly appearing recent
  // years. Never collapse what the user expanded just because data refreshed.
  const [expandedYears, setExpandedYears] = useState<Set<number>>(new Set());
  const knownYearsRef = useRef<Set<number> | null>(null);

  useEffect(() => {
    const years = chronicleByYear.map(([y]) => y);
    if (years.length === 0) return;
    const recent = years.slice(0, RECENT_YEARS_DEFAULT);
    if (knownYearsRef.current === null) {
      knownYearsRef.current = new Set(years);
      setExpandedYears(new Set(recent));
      return;
    }
    const known = knownYearsRef.current;
    const fresh = years.filter((y) => !known.has(y));
    if (fresh.length === 0) return;
    fresh.forEach((y) => known.add(y));
    const toOpen = fresh.filter((y) => recent.includes(y));
    if (toOpen.length === 0) return;
    setExpandedYears((prev) => {
      const next = new Set(prev);
      toOpen.forEach((y) => next.add(y));
      return next;
    });
  }, [chronicleByYear]);

  const stats = useMemo(() => {
    const memberId = activeMember?.id || null;
    const total = visibleAchievements.length;
    const paperItems = visibleAchievements.filter((a) => a.category === 'paper');
    const patentItems = visibleAchievements.filter((a) => a.category === 'patent');
    const honorItems = visibleAchievements.filter((a) => a.category === 'honor');
    const standardItems = visibleAchievements.filter((a) => a.category === 'standard');
    const collectiveHonors = honorItems.filter((a) => isCollectiveHonor(a)).length;

    const projects = visibleAchievements.filter((a) => a.category === 'project');
    const leadProjects = projects.filter((p) => isEffectiveLead(p, memberId));
    const leadFunding = sumLeadProjectFunding(projects, memberId);

    const leadCount = visibleAchievements.filter((a) => isEffectiveLead(a, memberId)).length;
    const participateCount = Math.max(0, total - leadCount);

    const incompleteCount = visibleAchievements.filter(
      (a) => getIncompleteReasons(a, memberId).length > 0
    ).length;
    const withAttCount = visibleAchievements.filter((a) => (a.attachments?.length || 0) > 0).length;
    const missingProof = visibleAchievements
      .filter((a) => PROOF_EXPECTED.includes(a.category) && (a.attachments?.length || 0) === 0)
      .sort(compareDateDesc);
    const totalAttFiles = visibleAchievements.reduce((s, a) => s + (a.attachments?.length || 0), 0);

    const years = visibleAchievements.map((a) => a.year);
    const minY = years.length ? Math.min(...years) : 0;
    const maxY = years.length ? Math.max(...years) : 0;
    const spanText = years.length > 0 ? (minY === maxY ? `${maxY}` : `${minY} — ${maxY}`) : '—';

    return {
      total,
      paperItems,
      patentItems,
      honorItems,
      standardItems,
      collectiveHonors,
      projectCount: projects.length,
      leadProjectCount: leadProjects.length,
      leadFunding,
      leadCount,
      participateCount,
      incompleteCount,
      withAttCount,
      missingProof,
      totalAttFiles,
      spanText,
    };
  }, [visibleAchievements, activeMember]);

  /** Actionable 待办 sets. */
  const todo = useMemo(() => {
    const dueSoon: Array<{ item: Achievement; daysLeft: number }> = [];
    const overdue: Array<{ item: Achievement; daysLeft: number }> = [];
    for (const a of visibleAchievements) {
      if (a.category !== 'project' || !ACTIVE_PROJECT_STATUSES.has((a.status || '').trim())) continue;
      const end = parseDeadline(a.detail?.end_date);
      if (!end) continue;
      const daysLeft = Math.round((end.getTime() - todayStart) / DAY_MS);
      if (daysLeft < 0) overdue.push({ item: a, daysLeft });
      else if (daysLeft <= 30) dueSoon.push({ item: a, daysLeft });
    }
    dueSoon.sort((x, y) => x.daysLeft - y.daysLeft);
    overdue.sort((x, y) => x.daysLeft - y.daysLeft);

    const recentCutoff = todayStart - 7 * DAY_MS;
    const recent = visibleAchievements
      .filter((a) => {
        const t = Date.parse(a.updatedAt || a.createdAt || '');
        return Number.isFinite(t) && t >= recentCutoff;
      })
      .sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''));
    const recentCreated = recent.filter((a) => {
      const t = Date.parse(a.createdAt || '');
      return Number.isFinite(t) && t >= recentCutoff;
    }).length;

    // Records without any internal member are invisible in member perspectives, so check the whole archive.
    const unlinked = achievements.filter((a) => (a.memberIds?.length || 0) === 0).sort(compareDateDesc);

    return { dueSoon, overdue, recent, recentCreated, unlinked };
  }, [visibleAchievements, achievements, todayStart]);

  const rankedCoreMembers = useMemo(() => {
    return members
      .map((m) => {
        // memberIds contains internal members only → external authors are never counted.
        const memberWorks = achievements.filter((a) => a.memberIds.includes(m.id));
        const leadWorks = memberWorks.filter((a) => isLeadContributor(a, m.id));
        const leadFunding = sumLeadProjectFunding(memberWorks, m.id);
        return { member: m, total: memberWorks.length, lead: leadWorks.length, leadFunding };
      })
      .sort((a, b) => {
        if (b.total !== a.total) return b.total - a.total;
        if (b.lead !== a.lead) return b.lead - a.lead;
        return a.member.name.localeCompare(b.member.name, 'zh-CN');
      })
      .slice(0, 6);
  }, [members, achievements]);

  const featuredWorks = useMemo(() => {
    const sorted = [...visibleAchievements].sort(compareDateDesc);
    if (activeMember) {
      const pinned = sorted.filter((a) => a.featuredByMemberIds.includes(activeMember.id));
      if (pinned.length > 0) return pinned.slice(0, 4);
      const leads = sorted.filter((a) => isLeadContributor(a, activeMember.id));
      return (leads.length > 0 ? leads : sorted).slice(0, 4);
    }
    const anyPinned = sorted.filter((a) => a.featuredByMemberIds.length > 0);
    return anyPinned.length > 0 ? anyPinned.slice(0, 4) : sorted.slice(0, 4);
  }, [visibleAchievements, activeMember]);

  /** Opens an exact set: single item → detail drawer; several → ledger restricted to those ids. */
  const openSet = (items: Achievement[], label: string, fallback?: DrillInput) => {
    if (items.length === 0) {
      if (fallback) onDrillRecords(fallback);
      return;
    }
    if (items.length === 1) {
      onSelectAchievement(items[0], items);
      return;
    }
    onDrillRecords({ ids: items.map((a) => a.id), idsLabel: label });
  };

  const comboDrill = (
    a: { cat: AchievementCategory; items: Achievement[] },
    b: { cat: AchievementCategory; items: Achievement[] },
    label: string
  ) => {
    if (a.items.length === 0 && b.items.length > 0) return onDrillRecords({ category: b.cat });
    if (b.items.length === 0) return onDrillRecords({ category: a.cat });
    onDrillRecords({ ids: [...a.items, ...b.items].map((x) => x.id), idsLabel: label });
  };

  const toggleYear = (year: number) => {
    setExpandedYears((prev) => {
      const next = new Set(prev);
      if (next.has(year)) next.delete(year);
      else next.add(year);
      return next;
    });
  };

  const jumpToYear = (year: number) => {
    setExpandedYears((prev) => {
      const next = new Set(prev);
      next.add(year);
      return next;
    });
    window.setTimeout(() => {
      const el = document.getElementById(`chronicle-year-${year}`);
      el?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 20);
  };

  const allYearsExpanded =
    chronicleByYear.length > 0 && chronicleByYear.every(([y]) => expandedYears.has(y));

  if (loading) {
    return (
      <div className="space-y-8 animate-pulse" aria-busy="true" aria-label="正在加载总览">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <div className="lg:col-span-8 h-52 bg-[#EFECE5]" />
          <div className="lg:col-span-4 h-52 bg-[#EFECE5]" />
        </div>
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-6">
          {[1, 2, 3, 4].map((i) => (
            <div key={i} className="h-24 bg-[#EFECE5]" />
          ))}
        </div>
      </div>
    );
  }

  const isBrandNew = achievements.length === 0 && visibleAchievements.length === 0;
  const memberEmpty = !!activeMember && visibleAchievements.length === 0 && !isBrandNew;
  const hasData = visibleAchievements.length > 0;

  const primaryBtn =
    'inline-flex items-center gap-1.5 h-9 px-4 text-xs sm:text-sm font-medium bg-[#1C1917] text-[#F8F6F1] hover:bg-[#292524] transition-colors whitespace-nowrap shrink-0 cursor-pointer';
  const secondaryBtn =
    'inline-flex items-center gap-1.5 h-9 px-4 text-xs sm:text-sm font-medium border border-[#E2DDD3] bg-[#F8F6F1] text-[#1C1917] hover:bg-[#EFECE5] transition-colors whitespace-nowrap shrink-0 cursor-pointer';

  /* ------------------------------ Masthead ------------------------------ */
  const masthead = (
    <div
      className={`${
        hasData ? 'lg:col-span-8' : 'lg:col-span-12'
      } flex flex-col justify-between bg-white border border-[#E2DDD3] p-6 sm:p-8`}
    >
      <div className="space-y-3">
        <div className="flex flex-wrap items-center gap-2 text-xs text-[#78716C] tabular-num">
          <span>{stats.spanText}</span>
          <span aria-hidden="true">·</span>
          <span>
            {activeMember
              ? `${stats.total} 项（牵头 ${stats.leadCount}）`
              : `${members.length} 人 · ${stats.total} 项`}
          </span>
          {activeMember && (
            <>
              <span aria-hidden="true">·</span>
              <span className="text-[#1E3A5F]">个人视角</span>
              <button
                type="button"
                onClick={() => setPerspective('all')}
                className="text-[#1E3A5F] underline-offset-2 hover:underline cursor-pointer"
              >
                切回全员
              </button>
            </>
          )}
        </div>

        {activeMember ? (
          <div className="space-y-2">
            <h1 className="font-editorial text-3xl lg:text-4xl font-semibold text-[#1C1917] leading-tight">
              {activeMember.name}
            </h1>
            {(activeMember.title || activeMember.affiliation) && (
              <p className="text-sm text-[#57534E]">
                {[activeMember.title, activeMember.affiliation].filter(Boolean).join(' · ')}
              </p>
            )}
            {activeMember.researchAreas.length > 0 && (
              <p className="text-xs text-[#78716C] pt-0.5">{activeMember.researchAreas.join(' / ')}</p>
            )}
          </div>
        ) : (
          <div className="space-y-2">
            <h1 className="font-editorial text-3xl lg:text-4xl font-semibold text-[#1C1917] leading-tight">
              {workspace?.name || '纪年录'}
            </h1>
            {workspace?.description && <p className="text-sm text-[#57534E]">{workspace.description}</p>}
          </div>
        )}
      </div>

      {hasData && (
        <div className="pt-5 mt-5 border-t border-[#E2DDD3] flex flex-wrap items-center gap-2.5">
          <button type="button" onClick={onOpenCreate} className={primaryBtn}>
            <Plus className="w-4 h-4" aria-hidden="true" />
            录入成果
          </button>
          <button type="button" onClick={() => onDrillRecords()} className={secondaryBtn}>
            浏览台账
          </button>
          <button
            type="button"
            onClick={onNavigateInvoke}
            className="inline-flex items-center gap-1.5 h-9 px-4 text-xs sm:text-sm font-medium border border-[#1C1917]/25 text-[#1C1917] hover:bg-[#EFECE5] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            文本调用
            <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
          </button>
        </div>
      )}
    </div>
  );

  /* ---------------------------- Empty states ---------------------------- */
  if (isBrandNew) {
    const wsNamed = !!workspace?.name && workspace.name.trim() !== '' && workspace.name !== '纪年录';
    const steps: Array<{
      key: string;
      title: string;
      desc: string;
      done: boolean;
      actions: Array<{ label: string; onClick: () => void; primary?: boolean; icon?: React.ReactNode }>;
    }> = [
      {
        key: 'name',
        title: '设置档案室名称',
        desc: '为团队档案室命名并填写简介，便于导出与分享时识别。',
        done: wsNamed,
        actions: [{ label: '去设置', onClick: onOpenMembers }],
      },
      {
        key: 'members',
        title: '添加团队成员',
        desc: '建立成员名录（可登记英文名 / 别名），成果才能按人统计与切换个人视角。',
        done: members.length > 0,
        actions: [
          { label: '添加成员', onClick: onOpenMembers, icon: <Users className="w-3.5 h-3.5" aria-hidden="true" /> },
        ],
      },
      {
        key: 'first',
        title: '录入第一条成果，或导入已有台账',
        desc: '可手动录入；也可导入已有台账（支持 JSON 档案快照、BibTeX、CSV）。',
        done: false,
        actions: [
          {
            label: '录入成果',
            onClick: onOpenCreate,
            primary: true,
            icon: <Plus className="w-3.5 h-3.5" aria-hidden="true" />,
          },
          {
            label: '导入台账（JSON / BibTeX / CSV）',
            onClick: onNavigateInvoke,
            icon: <Upload className="w-3.5 h-3.5" aria-hidden="true" />,
          },
        ],
      },
    ];
    return (
      <div className="space-y-8">
        <section className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">{masthead}</section>
        <section
          aria-labelledby="onboarding-title"
          className="bg-white border border-[#E2DDD3] p-6 sm:p-8 space-y-6"
        >
          <div className="space-y-1.5">
            <h2 id="onboarding-title" className="font-editorial text-2xl font-semibold text-[#1C1917]">
              开始建立档案
            </h2>
            <p className="text-sm text-[#57534E]">档案室还是空的。按以下三步完成初始化：</p>
          </div>
          <ol className="divide-y divide-[#EFECE5] border-y border-[#E2DDD3]">
            {steps.map((s, idx) => (
              <li key={s.key} className="py-4 flex flex-col sm:flex-row sm:items-center gap-3 sm:gap-6">
                <div className="flex items-start gap-3 flex-1 min-w-0">
                  <span
                    className={`w-7 h-7 shrink-0 inline-flex items-center justify-center text-sm tabular-num border ${
                      s.done
                        ? 'bg-[#1F4E3D] border-[#1F4E3D] text-white'
                        : 'bg-[#F8F6F1] border-[#E2DDD3] text-[#1C1917]'
                    }`}
                    aria-hidden="true"
                  >
                    {s.done ? <Check className="w-4 h-4" /> : idx + 1}
                  </span>
                  <div className="space-y-0.5 min-w-0">
                    <p className="text-sm font-medium text-[#1C1917]">
                      {['①', '②', '③'][idx]} {s.title}
                      {s.done && <span className="ml-2 text-xs text-[#1F4E3D] font-normal">已完成</span>}
                    </p>
                    <p className="text-xs text-[#78716C]">{s.desc}</p>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2 sm:justify-end">
                  {s.actions.map((act) => (
                    <button
                      key={act.label}
                      type="button"
                      onClick={act.onClick}
                      className={
                        act.primary
                          ? 'inline-flex items-center gap-1.5 h-8 px-3.5 text-xs font-medium bg-[#1C1917] text-[#F8F6F1] hover:bg-[#292524] transition-colors cursor-pointer'
                          : 'inline-flex items-center gap-1.5 h-8 px-3.5 text-xs font-medium border border-[#E2DDD3] text-[#1C1917] hover:bg-[#EFECE5] transition-colors cursor-pointer'
                      }
                    >
                      {act.icon}
                      {act.label}
                    </button>
                  ))}
                </div>
              </li>
            ))}
          </ol>
          <p className="text-xs text-[#78716C]">
            只是想先看看效果？
            <button
              type="button"
              onClick={() => {
                void loadDemoArchiveData();
              }}
              className="ml-1 text-[#1E3A5F] hover:underline cursor-pointer"
            >
              载入示例数据
            </button>
            （之后可在数据管理中清空）
          </p>
        </section>
      </div>
    );
  }

  if (memberEmpty && activeMember) {
    return (
      <div className="space-y-8">
        <section className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">{masthead}</section>
        <section className="bg-white border border-[#E2DDD3] p-10 text-center space-y-4" role="status">
          <h2 className="font-editorial text-2xl font-semibold text-[#1C1917]">
            {activeMember.name} 暂无成果
          </h2>
          <p className="text-sm text-[#57534E]">
            档案中还没有关联到 {activeMember.name} 的成果记录（外部作者署名不计入）。
          </p>
          <div className="pt-2 flex flex-wrap items-center justify-center gap-3">
            <button
              type="button"
              onClick={() => setPerspective('all')}
              className="inline-flex items-center gap-1.5 h-10 px-5 text-sm font-medium bg-[#1C1917] text-[#F8F6F1] hover:bg-[#292524] transition-colors cursor-pointer"
            >
              切回全员
            </button>
            <button
              type="button"
              onClick={onOpenCreate}
              className="inline-flex items-center gap-1.5 h-10 px-5 text-sm font-medium border border-[#E2DDD3] text-[#1C1917] hover:bg-[#EFECE5] transition-colors cursor-pointer"
            >
              <Plus className="w-4 h-4" aria-hidden="true" />
              录入成果
            </button>
          </div>
        </section>
      </div>
    );
  }

  /* --------------------------- 待办 card rows --------------------------- */
  const rowBtn =
    'w-full px-5 py-3 flex items-center justify-between gap-3 text-xs text-left hover:bg-[#FBF9F5] transition-colors cursor-pointer';

  const renderDeadlineList = (
    list: Array<{ item: Achievement; daysLeft: number }>,
    kind: 'due' | 'overdue'
  ) => {
    if (list.length === 0) return null;
    const all = list.map((x) => x.item);
    return (
      <ul className="px-5 pb-3 -mt-1 space-y-1">
        {list.slice(0, 3).map(({ item, daysLeft }) => (
          <li key={item.id}>
            <button
              type="button"
              onClick={() => onSelectAchievement(item, all)}
              className="w-full flex items-baseline justify-between gap-2 text-left text-xs py-0.5 hover:text-[#1E3A5F] cursor-pointer group"
            >
              <span className="truncate text-[#44403C] group-hover:text-[#1E3A5F] group-hover:underline">
                {item.title}
              </span>
              <span
                className={`tabular-num shrink-0 ${
                  kind === 'overdue' ? 'text-[#8F3D2E]' : daysLeft <= 7 ? 'text-[#8C6239]' : 'text-[#78716C]'
                }`}
              >
                {kind === 'overdue'
                  ? `逾期 ${-daysLeft} 天`
                  : daysLeft === 0
                  ? '今天到期'
                  : `剩 ${daysLeft} 天`}
              </span>
            </button>
          </li>
        ))}
        {list.length > 3 && (
          <li className="text-[11px] text-[#78716C] tabular-num">另有 {list.length - 3} 项…</li>
        )}
      </ul>
    );
  };

  const missingProofCats = new Set(stats.missingProof.map((a) => a.category));
  const missingProofFallback: DrillInput = {
    attachmentFilter: 'without',
    ...(missingProofCats.size === 1 ? { category: Array.from(missingProofCats)[0] } : {}),
  };

  return (
    <div className="space-y-10">
      {/* Compact Editorial Masthead + Archival Readiness / 待办 Card */}
      <section className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
        {masthead}

        <aside
          className="lg:col-span-4 border border-[#E2DDD3] bg-white flex flex-col"
          aria-labelledby="todo-card-title"
        >
          <div className="px-5 h-12 border-b border-[#E2DDD3] bg-[#FBF9F5] flex items-center justify-between shrink-0">
            <h2 id="todo-card-title" className="font-editorial text-base font-semibold text-[#1C1917]">
              档案核查 / 待办
            </h2>
          </div>

          <div className="divide-y divide-[#EFECE5] flex-1 flex flex-col">
            {todo.overdue.length > 0 && (
              <div>
                <button
                  type="button"
                  onClick={() =>
                    openSet(
                      todo.overdue.map((x) => x.item),
                      '已过截止仍在研的项目'
                    )
                  }
                  className={rowBtn}
                >
                  <span className="text-[#8F3D2E] inline-flex items-center gap-1.5">
                    <AlertTriangle className="w-3.5 h-3.5" aria-hidden="true" />
                    已过截止日期仍为在研
                  </span>
                  <span className="tabular-num font-medium text-[#8F3D2E]">{todo.overdue.length} 项 →</span>
                </button>
                {renderDeadlineList(todo.overdue, 'overdue')}
              </div>
            )}

            <div>
              <button
                type="button"
                onClick={() =>
                  openSet(
                    todo.dueSoon.map((x) => x.item),
                    '30 天内到期的在研项目'
                  )
                }
                disabled={todo.dueSoon.length === 0}
                className={`${rowBtn} disabled:cursor-default disabled:hover:bg-transparent`}
              >
                <span className="text-[#57534E] inline-flex items-center gap-1.5">
                  <Clock className="w-3.5 h-3.5 text-[#8C6239]" aria-hidden="true" />
                  30 天内到期的在研项目
                </span>
                <span
                  className={`tabular-num font-medium ${
                    todo.dueSoon.length > 0 ? 'text-[#8C6239]' : 'text-[#1F4E3D]'
                  }`}
                >
                  {todo.dueSoon.length > 0 ? `${todo.dueSoon.length} 项 →` : '暂无'}
                </span>
              </button>
              {renderDeadlineList(todo.dueSoon, 'due')}
            </div>

            <button
              type="button"
              onClick={() => onDrillRecords({ incompleteOnly: true })}
              className={rowBtn}
            >
              <span className="text-[#57534E]">待补全字段记录</span>
              <span
                className={`tabular-num font-medium ${
                  stats.incompleteCount > 0 ? 'text-[#8C6239]' : 'text-[#1F4E3D]'
                }`}
              >
                {stats.incompleteCount > 0 ? `${stats.incompleteCount} 项 →` : '已全部完善'}
              </span>
            </button>

            {todo.unlinked.length > 0 && (
              <button
                type="button"
                onClick={() => openSet(todo.unlinked, '未关联档案成员的记录')}
                className={rowBtn}
                title="这些记录只有外部作者，未关联任何档案成员，不会出现在任何成员的统计中"
              >
                <span className="text-[#57534E]">未关联档案成员</span>
                <span className="tabular-num font-medium text-[#8C6239]">{todo.unlinked.length} 项 →</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => openSet(stats.missingProof, '缺证明材料（不含其他成果）', missingProofFallback)}
              className={rowBtn}
            >
              <span className="text-[#57534E]">
                缺证明材料<span className="text-[#78716C]">（不含其他成果）</span>
              </span>
              <span
                className={`tabular-num font-medium ${
                  stats.missingProof.length > 0 ? 'text-[#1E3A5F]' : 'text-[#1F4E3D]'
                }`}
              >
                {stats.missingProof.length > 0 ? `${stats.missingProof.length} 项 →` : '已齐备'}
              </span>
            </button>

            <button
              type="button"
              onClick={() => onDrillRecords({ attachmentFilter: 'with' })}
              className={rowBtn}
            >
              <span className="text-[#57534E] inline-flex items-center gap-1.5">
                <Paperclip className="w-3.5 h-3.5 text-[#1F4E3D]" aria-hidden="true" />
                已归档证明材料
              </span>
              <span className="tabular-num font-medium text-[#1C1917]">
                {stats.withAttCount} 项 ({stats.totalAttFiles} 份) →
              </span>
            </button>

            <button
              type="button"
              onClick={() => openSet(todo.recent, '最近 7 天新增 / 修改')}
              disabled={todo.recent.length === 0}
              className={`${rowBtn} disabled:cursor-default disabled:hover:bg-transparent`}
            >
              <span className="text-[#57534E]">最近 7 天新增 / 修改</span>
              <span className="tabular-num font-medium text-[#1C1917]">
                {todo.recent.length > 0
                  ? `${todo.recent.length} 项${todo.recentCreated > 0 ? `（新增 ${todo.recentCreated}）` : ''} →`
                  : '无变动'}
              </span>
            </button>
          </div>
        </aside>
      </section>

      {/* 4-Column Interactive KPI Strip (Strict Lead-Only Funding Accounting) */}
      <section className="grid grid-cols-2 lg:grid-cols-4 border border-[#E2DDD3] bg-white" aria-label="关键指标">
        <div className="p-5 sm:p-6 border-b lg:border-b-0 border-r border-[#E2DDD3] flex flex-col justify-between gap-1.5">
          <p className="text-xs text-[#78716C]">成果总数</p>
          <button
            type="button"
            onClick={() => onDrillRecords({ category: 'all' })}
            className="tabular-num text-3xl font-medium text-[#1C1917] hover:text-[#1E3A5F] transition-colors text-left block cursor-pointer"
            aria-label={`成果总数 ${stats.total} 项，查看台账`}
          >
            {stats.total}
            <span className="text-xs font-sans text-[#78716C] ml-1.5">项</span>
          </button>
          <div className="text-xs text-[#57534E] tabular-num flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => onDrillRecords({ roleMode: 'lead' })}
              className="text-[#8C6239] hover:underline cursor-pointer"
            >
              {activeMember ? `本人牵头 ${stats.leadCount}` : `本库牵头 ${stats.leadCount}`}
            </button>
            <span aria-hidden="true">·</span>
            <button
              type="button"
              onClick={() => onDrillRecords({ roleMode: 'participate' })}
              className="hover:underline cursor-pointer"
            >
              参与 {stats.participateCount}
            </button>
          </div>
        </div>

        <div className="p-5 sm:p-6 border-b lg:border-b-0 lg:border-r border-[#E2DDD3] flex flex-col justify-between gap-1.5">
          <p className="text-xs text-[#78716C]">牵头项目经费</p>
          <button
            type="button"
            onClick={() => onDrillRecords({ category: 'project', roleMode: 'lead' })}
            className="tabular-num text-3xl font-medium text-[#1E3A5F] hover:opacity-80 transition-opacity text-left block cursor-pointer"
            aria-label={`牵头项目经费 ${fmtFunding(stats.leadFunding)} 万元，查看牵头项目`}
          >
            {fmtFunding(stats.leadFunding)}
            <span className="text-xs font-sans text-[#78716C] ml-1.5">万元</span>
          </button>
          <p className="text-xs text-[#57534E] tabular-num">
            牵头 {stats.leadProjectCount} 项
            {stats.projectCount > stats.leadProjectCount
              ? ` · 另参与 ${stats.projectCount - stats.leadProjectCount} 项`
              : ''}
          </p>
        </div>

        <div className="p-5 sm:p-6 border-r border-[#E2DDD3] flex flex-col justify-between gap-1.5">
          <p className="text-xs text-[#78716C]">论文与专利</p>
          <button
            type="button"
            onClick={() =>
              comboDrill(
                { cat: 'paper', items: stats.paperItems },
                { cat: 'patent', items: stats.patentItems },
                '论文与专利'
              )
            }
            className="tabular-num text-3xl font-medium text-[#8C6239] hover:opacity-80 transition-opacity text-left block cursor-pointer"
            aria-label={`论文与专利 ${stats.paperItems.length + stats.patentItems.length} 项，查看台账`}
          >
            {stats.paperItems.length + stats.patentItems.length}
            <span className="text-xs font-sans text-[#78716C] ml-1.5">项</span>
          </button>
          <div className="text-xs text-[#57534E] tabular-num flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => onDrillRecords({ category: 'paper' })}
              className="hover:text-[#1E3A5F] hover:underline cursor-pointer"
            >
              论文 {stats.paperItems.length}
            </button>
            <span aria-hidden="true">·</span>
            <button
              type="button"
              onClick={() => onDrillRecords({ category: 'patent' })}
              className="hover:text-[#1E3A5F] hover:underline cursor-pointer"
            >
              专利 {stats.patentItems.length}
            </button>
          </div>
        </div>

        <div className="p-5 sm:p-6 flex flex-col justify-between gap-1.5">
          <p className="text-xs text-[#78716C]">荣誉与标准</p>
          <button
            type="button"
            onClick={() =>
              comboDrill(
                { cat: 'honor', items: stats.honorItems },
                { cat: 'standard', items: stats.standardItems },
                '荣誉与标准'
              )
            }
            className="tabular-num text-3xl font-medium text-[#1F4E3D] hover:opacity-80 transition-opacity text-left block cursor-pointer"
            aria-label={`荣誉与标准 ${stats.honorItems.length + stats.standardItems.length} 项，查看台账`}
          >
            {stats.honorItems.length + stats.standardItems.length}
            <span className="text-xs font-sans text-[#78716C] ml-1.5">项</span>
          </button>
          <div className="text-xs text-[#57534E] tabular-num flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => onDrillRecords({ category: 'honor' })}
              className="hover:text-[#1E3A5F] hover:underline cursor-pointer"
            >
              荣誉 {stats.honorItems.length}
              {stats.collectiveHonors > 0 ? `（含集体 ${stats.collectiveHonors}）` : ''}
            </button>
            <span aria-hidden="true">·</span>
            <button
              type="button"
              onClick={() => onDrillRecords({ category: 'standard' })}
              className="hover:text-[#1E3A5F] hover:underline cursor-pointer"
            >
              标准 {stats.standardItems.length}
            </button>
          </div>
        </div>
      </section>

      {/* Core Members Ranked by Output */}
      {rankedCoreMembers.length > 0 && (
        <section className="space-y-4" aria-labelledby="core-members-title">
          <div className="flex items-baseline justify-between border-b border-[#E2DDD3] pb-2.5">
            <h2 id="core-members-title" className="font-editorial text-xl font-semibold text-[#1C1917]">
              核心成员
            </h2>
            <button
              type="button"
              onClick={onOpenMembers}
              className="text-xs font-medium text-[#1E3A5F] hover:underline whitespace-nowrap shrink-0 cursor-pointer tabular-num"
            >
              名录管理（共 {members.length} 人）→
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5 items-stretch">
            {rankedCoreMembers.map(({ member: m, total, lead, leadFunding }) => {
              const isActive = activeMember?.id === m.id;
              return (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => setPerspective(isActive ? 'all' : m.id)}
                  aria-pressed={isActive}
                  className={`h-full flex flex-col justify-between text-left p-4 border transition-colors cursor-pointer group ${
                    isActive
                      ? 'bg-[#1C1917] text-[#F8F6F1] border-[#1C1917]'
                      : 'bg-white text-[#1C1917] border-[#E2DDD3] hover:border-[#1C1917]/40'
                  }`}
                >
                  <div className="flex items-baseline justify-between gap-2 w-full">
                    <span className="font-editorial text-lg font-semibold">{m.name}</span>
                    <span className={`tabular-num text-xs ${isActive ? 'text-[#D6D0C4]' : 'text-[#78716C]'}`}>
                      {total} 项 · 牵头 {lead}
                    </span>
                  </div>
                  <div
                    className={`text-xs mt-2 flex items-center justify-between gap-2 w-full ${
                      isActive ? 'text-[#D6D0C4]' : 'text-[#57534E]'
                    }`}
                  >
                    <span className="truncate">
                      {[m.title, m.affiliation].filter(Boolean).join(' · ') || '在册成员'}
                    </span>
                    {leadFunding > 0 && (
                      <span className="tabular-num shrink-0">{fmtFunding(leadFunding)} 万</span>
                    )}
                  </div>
                  <span
                    className={`mt-3 pt-2 border-t w-full text-[11px] font-medium inline-flex items-center gap-1 ${
                      isActive
                        ? 'border-white/15 text-[#F8F6F1]'
                        : 'border-[#EFECE5] text-[#1E3A5F] group-hover:underline'
                    }`}
                  >
                    {isActive ? '退出个人视角（切回全员）' : `查看 ${m.name} 的个人视角`}
                    <ArrowRight className="w-3 h-3" aria-hidden="true" />
                  </span>
                </button>
              );
            })}
          </div>
        </section>
      )}

      {/* Featured Works */}
      <section className="space-y-4" aria-labelledby="featured-title">
        <div className="flex items-baseline justify-between border-b border-[#E2DDD3] pb-2.5">
          <h2 id="featured-title" className="font-editorial text-xl font-semibold text-[#1C1917]">
            {activeMember ? `${activeMember.name} · 代表性成果` : '代表性成果'}
          </h2>
          <button
            type="button"
            onClick={() => onDrillRecords({ category: 'all' })}
            className="text-xs font-medium text-[#1E3A5F] hover:underline whitespace-nowrap shrink-0 cursor-pointer tabular-num"
          >
            全部 {visibleAchievements.length} 项 →
          </button>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-5 items-stretch">
          {featuredWorks.map((item) => {
            const perspectiveContrib = activeMember
              ? item.contributors.find((c) => c.memberId === activeMember.id)
              : null;
            return (
              <article
                key={item.id}
                {...clickableProps(() => onSelectAchievement(item, featuredWorks), `查看成果：${item.title}`)}
                className="h-full group bg-white border border-[#E2DDD3] p-5 hover:border-[#1C1917]/40 focus-visible:outline-2 focus-visible:outline-[#1E3A5F] transition-colors cursor-pointer flex flex-col justify-between gap-3"
              >
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center gap-2 text-xs text-[#78716C]">
                    <span className="font-medium text-[#1E3A5F]">{CATEGORY_META[item.category].label}</span>
                    <span aria-hidden="true">·</span>
                    <span className="tabular-num">{item.date}</span>
                    {item.level && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span>{item.level}</span>
                      </>
                    )}
                    {perspectiveContrib && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="text-[#8C6239] font-medium">{perspectiveContrib.role}</span>
                      </>
                    )}
                  </div>

                  <h3 className="font-editorial text-lg font-semibold text-[#1C1917] leading-snug group-hover:text-[#1E3A5F] transition-colors">
                    {item.title}
                  </h3>
                </div>

                <div className="pt-3 border-t border-[#EFECE5] flex items-center justify-between text-xs text-[#57534E] gap-3">
                  <AuthorNames
                    contributors={item.contributors}
                    highlightMemberId={activeMember?.id}
                    className="truncate"
                  />
                  <span className="inline-flex items-center gap-1 whitespace-nowrap shrink-0 text-[#57534E]">
                    {activeMember && item.featuredByMemberIds.includes(activeMember.id) && (
                      <Star className="w-3.5 h-3.5 fill-[#8C6239] text-[#8C6239]" aria-label="已设为代表作" />
                    )}
                    {item.organization || item.status}
                  </span>
                </div>
              </article>
            );
          })}
        </div>
      </section>

      {/* Collapsible Annual Chronicle with Year Anchor Strip */}
      <section className="space-y-4" aria-labelledby="chronicle-title">
        <div className="flex flex-wrap items-baseline justify-between gap-3 border-b border-[#E2DDD3] pb-2.5">
          <div className="flex items-baseline gap-3">
            <h2 id="chronicle-title" className="font-editorial text-xl font-semibold text-[#1C1917]">
              编年纪事
            </h2>
            <span className="text-xs text-[#78716C] tabular-num">共 {chronicleByYear.length} 个年度</span>
          </div>

          {chronicleByYear.length > 1 && (
            <button
              type="button"
              onClick={() => {
                if (allYearsExpanded) {
                  setExpandedYears(new Set(chronicleByYear.slice(0, RECENT_YEARS_DEFAULT).map(([y]) => y)));
                } else {
                  setExpandedYears(new Set(chronicleByYear.map(([y]) => y)));
                }
              }}
              className="text-xs font-medium text-[#1E3A5F] hover:underline cursor-pointer"
            >
              {allYearsExpanded ? '收起早期年份' : '展开全部年份'}
            </button>
          )}
        </div>

        {chronicleByYear.length > 1 && (
          <nav className="flex flex-wrap items-center gap-1.5" aria-label="年份快速跳转">
            {chronicleByYear.map(([year, items]) => {
              const isOpen = expandedYears.has(year);
              return (
                <button
                  key={year}
                  type="button"
                  onClick={() => jumpToYear(year)}
                  aria-label={`跳转到 ${year} 年（${items.length} 项）`}
                  className={`px-2.5 py-1 text-xs tabular-num border transition-colors cursor-pointer ${
                    isOpen
                      ? 'bg-white border-[#1C1917]/30 text-[#1C1917] font-medium'
                      : 'bg-[#EFECE5]/60 border-transparent text-[#78716C] hover:text-[#1C1917]'
                  }`}
                >
                  {year} <span className="opacity-65">({items.length})</span>
                </button>
              );
            })}
          </nav>
        )}

        <div className="space-y-4">
          {chronicleByYear.map(([year, items]) => {
            const isOpen = expandedYears.has(year);
            const panelId = `chronicle-year-panel-${year}`;
            return (
              <div key={year} id={`chronicle-year-${year}`} className="bg-white border border-[#E2DDD3] scroll-mt-24">
                <div className="px-5 py-3 flex items-center justify-between gap-3 bg-[#FBF9F5] border-b border-[#EFECE5]">
                  <button
                    type="button"
                    onClick={() => toggleYear(year)}
                    aria-expanded={isOpen}
                    aria-controls={panelId}
                    className="inline-flex items-center gap-2 text-left cursor-pointer"
                  >
                    {isOpen ? (
                      <ChevronDown className="w-4 h-4 text-[#78716C]" aria-hidden="true" />
                    ) : (
                      <ChevronRight className="w-4 h-4 text-[#78716C]" aria-hidden="true" />
                    )}
                    <span className="tabular-num text-lg font-semibold text-[#1C1917]">{year} 年</span>
                    <span className="tabular-num text-xs text-[#78716C]">· {items.length} 项成果</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => onDrillRecords({ year })}
                    className="text-xs text-[#1E3A5F] hover:underline tabular-num cursor-pointer"
                  >
                    在档案页筛选 {year} →
                  </button>
                </div>

                {isOpen && (
                  <div id={panelId} className="divide-y divide-[#EFECE5] px-5">
                    {items.map((item) => {
                      const roleObj = activeMember
                        ? item.contributors.find((c) => c.memberId === activeMember.id)
                        : null;
                      return (
                        <div
                          key={item.id}
                          {...clickableProps(() => onSelectAchievement(item, items), `查看成果：${item.title}`)}
                          className="py-3 flex flex-col sm:flex-row sm:items-baseline justify-between gap-2 hover:bg-[#F8F6F1]/70 focus-visible:outline-2 focus-visible:outline-[#1E3A5F] px-2 -mx-2 transition-colors cursor-pointer"
                        >
                          <div className="space-y-0.5 min-w-0">
                            <p className="text-sm font-medium text-[#1C1917] leading-snug">{item.title}</p>
                            <div className="flex flex-wrap items-center gap-2 text-xs text-[#78716C]">
                              <span className="text-[#1E3A5F] font-medium">
                                {CATEGORY_META[item.category].shortLabel}
                              </span>
                              <span aria-hidden="true">·</span>
                              <span>{item.organization || item.level || item.status}</span>
                              <span aria-hidden="true">·</span>
                              <AuthorNames
                                contributors={item.contributors}
                                highlightMemberId={activeMember?.id}
                                className="text-[#57534E]"
                              />
                              {roleObj && (
                                <>
                                  <span aria-hidden="true">·</span>
                                  <span className="text-[#8C6239] font-medium">{roleObj.role}</span>
                                </>
                              )}
                            </div>
                          </div>
                          <span className="tabular-num text-xs text-[#78716C] whitespace-nowrap shrink-0">
                            {item.date}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </section>
    </div>
  );
}
