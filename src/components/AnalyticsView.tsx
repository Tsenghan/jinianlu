import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  LabelList,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { Download, Image as ImageIcon, Plus, Search, Upload } from 'lucide-react';
import { useArchive } from '../context/ArchiveContext';
import {
  Achievement,
  AchievementCategory,
  CATEGORY_META,
  CATEGORY_ORDER,
  RecordsDrillFilter,
} from '../types/archive';
import {
  isCollectiveHonor,
  isEffectiveLead,
  isLeadContributor,
  sumLeadProjectFunding,
} from '../lib/validation';
import { getQueryParam, onQueryChange, updateQuery } from '../lib/urlState';
import { downloadCsv, exportChartPng } from './analytics/exportUtils';
import { RangeMode, TimeRangeControl } from './analytics/TimeRangeControl';

type DrillInput = Omit<RecordsDrillFilter, 'nonce'>;

interface AnalyticsViewProps {
  onDrillRecords: (filter: DrillInput) => void;
  /** OPTIONAL: CTA in the empty-archive state (录入成果). */
  onOpenCreate?: () => void;
  /** OPTIONAL: CTA in the empty-archive state (导入台账 → workbench / import). */
  onNavigateInvoke?: () => void;
}

type MatrixSortKey =
  | 'total'
  | 'lead'
  | 'projects'
  | 'papers'
  | 'patents'
  | 'honors'
  | 'standards'
  | 'others'
  | 'funding';

const Q_FROM = 'a.yf';
const Q_TO = 'a.yt';
const Q_EXCOL = 'a.excol';
const CURRENT_YEAR = new Date().getFullYear();
const MAX_AXIS_YEARS = 120;

const tooltipStyle = {
  backgroundColor: '#FFFFFF',
  borderColor: '#E2DDD3',
  borderRadius: 0,
  fontSize: 12,
};
const axisTick = { fill: '#57534E', fontSize: 12, fontFamily: 'IBM Plex Mono' };

interface RangeState {
  yf: number | null;
  yt: number | null;
  excol: boolean;
}

function parseYear(v: string | null): number | null {
  if (!v) return null;
  const n = Number(v);
  return Number.isInteger(n) && n >= 1950 && n <= 2100 ? n : null;
}

function readRange(): RangeState {
  return {
    yf: parseYear(getQueryParam(Q_FROM)),
    yt: parseYear(getQueryParam(Q_TO)),
    excol: getQueryParam(Q_EXCOL) === '1',
  };
}

function fmtWan(v: number): string {
  return v.toFixed(1).replace(/\.0$/, '');
}

type YearRow = {
  year: number;
  funding: number;
  fundingLabel: string;
  total: number;
  _labelAnchor: number;
} & Record<AchievementCategory, number>;

export function AnalyticsView({ onDrillRecords, onOpenCreate, onNavigateInvoke }: AnalyticsViewProps) {
  const { visibleAchievements, members, activeMember, achievements, setPerspective, pushToast } =
    useArchive();

  const [range, setRange] = useState<RangeState>(() => readRange());
  useEffect(() => onQueryChange(() => setRange(readRange())), []);

  const [matrixSortKey, setMatrixSortKey] = useState<MatrixSortKey>('total');
  const [matrixSortAsc, setMatrixSortAsc] = useState(false);
  const [memberFilterText, setMemberFilterText] = useState('');
  const [showYearTable, setShowYearTable] = useState(false);

  const annualRef = useRef<HTMLDivElement>(null);
  const pieRef = useRef<HTMLDivElement>(null);
  const fundingRef = useRef<HTMLDivElement>(null);
  const lastSegmentClick = useRef(0);

  const memberId = activeMember?.id || null;
  const excludeCollective = range.excol;

  // Effective bounds (swap if user typed them reversed).
  const lo = range.yf != null && range.yt != null ? Math.min(range.yf, range.yt) : range.yf;
  const hi = range.yf != null && range.yt != null ? Math.max(range.yf, range.yt) : range.yt;
  const rangeActive = lo != null || hi != null;

  const mode: RangeMode = !rangeActive
    ? 'all'
    : range.yt == null && range.yf === CURRENT_YEAR - 2
    ? 'r3'
    : range.yt == null && range.yf === CURRENT_YEAR - 4
    ? 'r5'
    : 'custom';

  const rangeLabel = !rangeActive
    ? '全部年份'
    : mode === 'r3'
    ? `近3年（${lo} 年起）`
    : mode === 'r5'
    ? `近5年（${lo} 年起）`
    : lo != null && hi != null
    ? lo === hi
      ? `${lo} 年`
      : `${lo}—${hi} 年`
    : lo != null
    ? `${lo} 年起`
    : `截至 ${hi} 年`;

  const setYears = (yf: number | null, yt: number | null) => updateQuery({ [Q_FROM]: yf, [Q_TO]: yt });
  const setExcol = (v: boolean) => updateQuery({ [Q_EXCOL]: v ? '1' : null });
  const clearRange = () => updateQuery({ [Q_FROM]: null, [Q_TO]: null });

  const inRange = (a: Achievement) => (lo == null || a.year >= lo) && (hi == null || a.year <= hi);
  const passes = (a: Achievement) => inRange(a) && (!excludeCollective || !isCollectiveHonor(a));

  /** Context attached to every drill-down so the ledger shows exactly what the chart counted. */
  const drillCtx = useMemo<DrillInput>(() => {
    const c: DrillInput = {};
    if (lo != null) c.yearFrom = lo;
    if (hi != null) c.yearTo = hi;
    if (excludeCollective) c.excludeCollective = true;
    return c;
  }, [lo, hi, excludeCollective]);
  const drill = (extra: DrillInput) => onDrillRecords({ ...drillCtx, ...extra });

  const hasCollective = useMemo(() => achievements.some((a) => isCollectiveHonor(a)), [achievements]);

  const dataYearBounds = useMemo(() => {
    const years = visibleAchievements.map((a) => a.year);
    if (years.length === 0) return { min: CURRENT_YEAR, max: CURRENT_YEAR };
    return { min: Math.min(...years), max: Math.max(...years) };
  }, [visibleAchievements]);

  // eslint-disable-next-line react-hooks/exhaustive-deps
  const statsAchievements = useMemo(() => visibleAchievements.filter(passes), [visibleAchievements, lo, hi, excludeCollective]);
  // Team-wide matrix (internal members only) – independent of the perspective, same range filters.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const matrixAchievements = useMemo(() => achievements.filter(passes), [achievements, lo, hi, excludeCollective]);

  const annualTrendData = useMemo<YearRow[]>(() => {
    if (statsAchievements.length === 0) return [];
    const years = statsAchievements.map((a) => a.year);
    const dataMin = Math.min(...years);
    const dataMax = Math.max(...years);
    let start = lo ?? dataMin;
    let end = hi ?? (lo != null ? Math.max(dataMax, Math.min(CURRENT_YEAR, 2100)) : dataMax);
    if (end < start) [start, end] = [end, start];
    if (end - start > MAX_AXIS_YEARS) start = end - MAX_AXIS_YEARS;

    const map = new Map<number, YearRow>();
    for (let y = start; y <= end; y++) {
      map.set(y, {
        year: y,
        project: 0,
        paper: 0,
        patent: 0,
        honor: 0,
        standard: 0,
        other: 0,
        funding: 0,
        fundingLabel: '',
        total: 0,
        _labelAnchor: 0,
      });
    }
    for (const a of statsAchievements) {
      const entry = map.get(a.year);
      if (!entry) continue;
      entry[a.category] += 1;
      entry.total += 1;
      // Strict Lead-Only Funding Accounting: only projects led by the perspective member / any in-archive member.
      if (a.category === 'project' && isEffectiveLead(a, memberId)) entry.funding += a.funding || 0;
    }
    return Array.from(map.values()).map((row) => {
      const funding = Math.round(row.funding * 10) / 10;
      return { ...row, funding, fundingLabel: funding > 0 ? String(funding) : '' };
    });
  }, [statsAchievements, memberId, lo, hi]);

  const totalLeadFunding = useMemo(
    () => sumLeadProjectFunding(statsAchievements, memberId),
    [statsAchievements, memberId]
  );

  const categoryBreakdown = useMemo(
    () =>
      CATEGORY_ORDER.map((cat) => ({
        category: cat,
        name: CATEGORY_META[cat].label,
        value: statsAchievements.filter((a) => a.category === cat).length,
        color: CATEGORY_META[cat].color,
      })).filter((d) => d.value > 0),
    [statsAchievements]
  );

  const roleSplit = useMemo(() => {
    const lead = statsAchievements.filter((a) => isEffectiveLead(a, memberId)).length;
    return { lead, participate: Math.max(0, statsAchievements.length - lead) };
  }, [statsAchievements, memberId]);

  const statusDistribution = useMemo(() => {
    const counts = new Map<string, { count: number; cats: Set<AchievementCategory> }>();
    for (const a of statsAchievements) {
      const key = (a.status || '').trim() || '未标注';
      const entry = counts.get(key) || { count: 0, cats: new Set<AchievementCategory>() };
      entry.count += 1;
      entry.cats.add(a.category);
      counts.set(key, entry);
    }
    return Array.from(counts.entries())
      .map(([status, v]) => ({
        status,
        count: v.count,
        category: v.cats.size === 1 ? Array.from(v.cats)[0] : undefined,
        catLabels: Array.from(v.cats).map((c) => CATEGORY_META[c].shortLabel),
      }))
      .sort((a, b) => b.count - a.count);
  }, [statsAchievements]);

  const memberMatrix = useMemo(() => {
    const q = memberFilterText.trim().toLowerCase();
    const rows = members
      .filter((m) =>
        q
          ? [m.name, m.title, m.affiliation, ...(m.aliases || [])].join(' ').toLowerCase().includes(q)
          : true
      )
      .map((m) => {
        // memberIds = internal members only → external authors are never counted.
        const owned = matrixAchievements.filter((a) => a.memberIds.includes(m.id));
        const count = (cat: AchievementCategory) => owned.filter((a) => a.category === cat).length;
        return {
          member: m,
          total: owned.length,
          lead: owned.filter((a) => isLeadContributor(a, m.id)).length,
          projects: count('project'),
          leadProjectsCount: owned.filter((a) => a.category === 'project' && isLeadContributor(a, m.id)).length,
          papers: count('paper'),
          patents: count('patent'),
          honors: count('honor'),
          standards: count('standard'),
          others: count('other'),
          // Per-person funding strictly sums only projects led by this member
          funding: sumLeadProjectFunding(owned, m.id),
        };
      });

    return rows.sort((a, b) => {
      const diff = a[matrixSortKey] - b[matrixSortKey];
      if (diff !== 0) return matrixSortAsc ? diff : -diff;
      if (b.total !== a.total) return b.total - a.total;
      return a.member.name.localeCompare(b.member.name, 'zh-CN');
    });
  }, [members, matrixAchievements, matrixSortKey, matrixSortAsc, memberFilterText]);

  const maxMemberTotal = useMemo(() => Math.max(1, ...memberMatrix.map((r) => r.total)), [memberMatrix]);

  const handleSortHeader = (key: MatrixSortKey) => {
    if (matrixSortKey === key) setMatrixSortAsc((prev) => !prev);
    else {
      setMatrixSortKey(key);
      setMatrixSortAsc(false);
    }
  };

  /* ------------------------------ Exports ------------------------------ */
  const perspectiveName = activeMember ? activeMember.name : '全部成员';
  const rangeTag = `${!rangeActive ? '全部年份' : `${lo ?? ''}-${hi ?? ''}`}${
    excludeCollective ? '_不含集体荣誉' : ''
  }`;

  const exportMatrixCsv = () => {
    downloadCsv(`成员归属统计_${rangeTag}.csv`, [
      ['成员', '职称', '单位', '总计', '牵头', '项目', '其中牵头项目', '论文', '专利', '荣誉', '标准与软著', '其他', '牵头经费(万元)'],
      ...memberMatrix.map((r) => [
        r.member.name,
        r.member.title,
        r.member.affiliation,
        r.total,
        r.lead,
        r.projects,
        r.leadProjectsCount,
        r.papers,
        r.patents,
        r.honors,
        r.standards,
        r.others,
        fmtWan(r.funding),
      ]),
    ]);
  };

  const exportYearCsv = () => {
    downloadCsv(`年度产出_${perspectiveName}_${rangeTag}.csv`, [
      ['年份', ...CATEGORY_ORDER.map((c) => CATEGORY_META[c].label), '合计', '牵头项目经费(万元)'],
      ...annualTrendData.map((row) => [
        row.year,
        ...CATEGORY_ORDER.map((c) => row[c]),
        row.total,
        fmtWan(row.funding),
      ]),
    ]);
  };

  const exportPng = async (ref: React.RefObject<HTMLDivElement | null>, name: string) => {
    const result = await exportChartPng(
      ref.current,
      `${name}_${perspectiveName}_${rangeTag}`,
      `${name} · ${perspectiveName} · ${rangeLabel}`
    );
    if (result === 'svg') pushToast('PNG 生成失败，已改为下载 SVG 矢量图', 'info');
    else if (result === 'none') pushToast('未找到可导出的图表', 'error');
  };

  /* ---------------------------- Empty states ---------------------------- */
  if (achievements.length === 0) {
    return (
      <div className="bg-white border border-[#E2DDD3] p-12 text-center space-y-4">
        <p className="font-editorial text-xl text-[#1C1917]">暂无统计数据</p>
        <p className="text-sm text-[#57534E]">
          档案室还没有任何成果。录入成果或导入已有台账（JSON / BibTeX / CSV）后，这里会自动生成年度产出、类别构成与成员统计。
        </p>
        {(onOpenCreate || onNavigateInvoke) && (
          <div className="pt-2 flex flex-wrap items-center justify-center gap-3">
            {onOpenCreate && (
              <button
                type="button"
                onClick={onOpenCreate}
                className="inline-flex items-center gap-1.5 h-9 px-4 text-sm font-medium bg-[#1C1917] text-[#F8F6F1] hover:bg-[#292524] transition-colors cursor-pointer"
              >
                <Plus className="w-4 h-4" aria-hidden="true" />
                录入成果
              </button>
            )}
            {onNavigateInvoke && (
              <button
                type="button"
                onClick={onNavigateInvoke}
                className="inline-flex items-center gap-1.5 h-9 px-4 text-sm font-medium border border-[#E2DDD3] text-[#1C1917] hover:bg-[#EFECE5] transition-colors cursor-pointer"
              >
                <Upload className="w-4 h-4" aria-hidden="true" />
                导入台账
              </button>
            )}
          </div>
        )}
      </div>
    );
  }

  const smallBtn =
    'inline-flex items-center gap-1 h-7 px-2 text-[11px] font-medium border border-[#E2DDD3] text-[#57534E] hover:text-[#1C1917] hover:bg-[#F8F6F1] transition-colors cursor-pointer whitespace-nowrap';

  const annualSummary =
    annualTrendData.length > 0
      ? `年度产出堆叠柱状图，${annualTrendData[0].year} 至 ${annualTrendData[annualTrendData.length - 1].year} 年：` +
        annualTrendData.map((r) => `${r.year} 年 ${r.total} 项`).join('，')
      : '无数据';
  const pieSummary =
    `类别构成环形图：` + categoryBreakdown.map((c) => `${c.name} ${c.value} 项`).join('，');
  const fundingSummary =
    `牵头项目立项经费柱状图，合计 ${fmtWan(totalLeadFunding)} 万元：` +
    annualTrendData
      .filter((r) => r.funding > 0)
      .map((r) => `${r.year} 年 ${r.funding} 万元`)
      .join('，');

  const sortHeader = (key: MatrixSortKey, label: string, extraClass = 'px-3') => {
    const active = matrixSortKey === key;
    return (
      <th
        scope="col"
        aria-sort={active ? (matrixSortAsc ? 'ascending' : 'descending') : 'none'}
        className={`py-2.5 ${extraClass} font-medium text-right whitespace-nowrap`}
      >
        <button
          type="button"
          onClick={() => handleSortHeader(key)}
          className={`hover:text-[#1C1917] cursor-pointer ${active ? 'text-[#1C1917]' : ''}`}
        >
          {label}
          <span aria-hidden="true">{active ? (matrixSortAsc ? ' ↑' : ' ↓') : ''}</span>
        </button>
      </th>
    );
  };

  const countCell = (
    value: number,
    memberName: string,
    filter: DrillInput,
    label: string,
    className = 'text-[#57534E]',
    suffix?: React.ReactNode
  ) => (
    <td className={`py-2.5 px-3 text-right tabular-num ${className}`}>
      {value > 0 ? (
        <button
          type="button"
          onClick={() => drill(filter)}
          aria-label={`查看 ${memberName} 的${label} ${value} 项`}
          className="hover:text-[#1E3A5F] hover:underline underline-offset-2 cursor-pointer"
        >
          {value}
        </button>
      ) : (
        <span className="text-[#D6D0C4]">0</span>
      )}
      {suffix}
    </td>
  );

  const noData = statsAchievements.length === 0;

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#E2DDD3] pb-4">
        <div className="flex flex-wrap items-baseline gap-3">
          <h1 className="font-editorial text-3xl font-semibold text-[#1C1917]">统计</h1>
          <span className="text-xs text-[#78716C] tabular-num">
            {perspectiveName} · {rangeLabel} · {statsAchievements.length} 项成果 · 牵头经费{' '}
            {fmtWan(totalLeadFunding)} 万元
            {excludeCollective ? ' · 不含集体荣誉' : ''}
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <TimeRangeControl
            mode={mode}
            yearFrom={lo}
            yearTo={hi}
            dataMinYear={dataYearBounds.min}
            dataMaxYear={dataYearBounds.max}
            currentYear={CURRENT_YEAR}
            onChange={setYears}
          />
          {(hasCollective || excludeCollective) && (
            <button
              type="button"
              aria-pressed={excludeCollective}
              onClick={() => setExcol(!excludeCollective)}
              className={`h-8 px-3 inline-flex items-center text-xs font-medium border transition-colors cursor-pointer ${
                excludeCollective
                  ? 'bg-[#1F4E3D] text-white border-[#1F4E3D]'
                  : 'bg-white text-[#57534E] border-[#E2DDD3] hover:text-[#1C1917]'
              }`}
            >
              排除集体荣誉
            </button>
          )}
        </div>
      </div>

      {noData ? (
        <div className="bg-white border border-[#E2DDD3] p-10 text-center space-y-3" role="status">
          <p className="font-editorial text-xl text-[#1C1917]">当前视角 / 时间范围无数据</p>
          <p className="text-sm text-[#57534E]">
            {activeMember ? `${activeMember.name} 的个人视角` : '全部成员'}在「{rangeLabel}」内没有符合条件的成果
            {excludeCollective ? '（已排除集体荣誉）' : ''}。
          </p>
          <div className="pt-1 flex flex-wrap items-center justify-center gap-2.5">
            {activeMember && (
              <button
                type="button"
                onClick={() => setPerspective('all')}
                className="h-9 px-4 text-sm font-medium bg-[#1C1917] text-[#F8F6F1] hover:bg-[#292524] transition-colors cursor-pointer"
              >
                切回全员
              </button>
            )}
            {rangeActive && (
              <button
                type="button"
                onClick={clearRange}
                className="h-9 px-4 text-sm font-medium border border-[#E2DDD3] text-[#1C1917] hover:bg-[#EFECE5] transition-colors cursor-pointer"
              >
                清除时间范围
              </button>
            )}
            {excludeCollective && (
              <button
                type="button"
                onClick={() => setExcol(false)}
                className="h-9 px-4 text-sm font-medium border border-[#E2DDD3] text-[#1C1917] hover:bg-[#EFECE5] transition-colors cursor-pointer"
              >
                包含集体荣誉
              </button>
            )}
          </div>
        </div>
      ) : (
        <>
          {/* Primary Row: Annual Stacked Output + Category Donut */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
            <section
              className="lg:col-span-8 bg-white border border-[#E2DDD3] p-6 flex flex-col gap-5"
              aria-labelledby="annual-title"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 shrink-0">
                <h2 id="annual-title" className="font-editorial text-lg font-semibold text-[#1C1917]">
                  年度产出
                </h2>
                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setShowYearTable((v) => !v)}
                    aria-expanded={showYearTable}
                    aria-controls="annual-data-table"
                    className={smallBtn}
                  >
                    {showYearTable ? '隐藏数据表' : '数据表'}
                  </button>
                  <button type="button" onClick={exportYearCsv} className={smallBtn} aria-label="导出年度分类统计 CSV">
                    <Download className="w-3 h-3" aria-hidden="true" />
                    导出 CSV
                  </button>
                  <button
                    type="button"
                    onClick={() => void exportPng(annualRef, '年度产出')}
                    className={smallBtn}
                    aria-label="导出「年度产出」图表为 PNG"
                  >
                    <ImageIcon className="w-3 h-3" aria-hidden="true" />
                    导出 PNG
                  </button>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-x-3.5 gap-y-1 text-xs text-[#57534E]">
                {CATEGORY_ORDER.map((cat) => {
                  const count = categoryBreakdown.find((c) => c.category === cat)?.value || 0;
                  return (
                    <button
                      key={cat}
                      type="button"
                      onClick={() => drill({ category: cat })}
                      className="inline-flex items-center gap-1.5 hover:text-[#1C1917] cursor-pointer"
                    >
                      <span
                        className="w-2.5 h-2.5 inline-block"
                        style={{ backgroundColor: CATEGORY_META[cat].color }}
                        aria-hidden="true"
                      />
                      {CATEGORY_META[cat].shortLabel}
                      <span className="tabular-num text-[#78716C]">{count}</span>
                    </button>
                  );
                })}
              </div>

              <div ref={annualRef} className="flex-1 min-h-[288px] w-full" role="img" aria-label={annualSummary}>
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart
                    data={annualTrendData}
                    margin={{ top: 22, right: 12, left: -16, bottom: 0 }}
                    onClick={(state) => {
                      if (Date.now() - lastSegmentClick.current < 400) return;
                      if (state && state.activeLabel != null) {
                        const yr = Number(state.activeLabel);
                        if (Number.isFinite(yr)) drill({ year: yr });
                      }
                    }}
                  >
                    <CartesianGrid strokeDasharray="2 3" stroke="#E8E3D9" vertical={false} />
                    <XAxis
                      dataKey="year"
                      tick={axisTick}
                      axisLine={{ stroke: '#E2DDD3' }}
                      tickLine={false}
                      interval="preserveStartEnd"
                    />
                    <YAxis
                      allowDecimals={false}
                      tick={{ ...axisTick, fill: '#78716C' }}
                      axisLine={false}
                      tickLine={false}
                    />
                    <Tooltip cursor={{ fill: '#F8F6F1' }} contentStyle={tooltipStyle} />
                    {CATEGORY_ORDER.map((cat) => (
                      <Bar
                        key={cat}
                        dataKey={cat}
                        name={CATEGORY_META[cat].label}
                        stackId="a"
                        fill={CATEGORY_META[cat].color}
                        maxBarSize={40}
                        className="cursor-pointer"
                        onClick={(data, index, event) => {
                          event?.stopPropagation?.();
                          lastSegmentClick.current = Date.now();
                          const row = (data?.payload as YearRow | undefined) || annualTrendData[index];
                          if (row) drill({ year: row.year, category: cat });
                        }}
                      />
                    ))}
                    <Bar
                      dataKey="_labelAnchor"
                      stackId="a"
                      fill="transparent"
                      isAnimationActive={false}
                      maxBarSize={40}
                      legendType="none"
                      tooltipType="none"
                    >
                      <LabelList
                        dataKey="total"
                        position="top"
                        offset={6}
                        formatter={(v: unknown) => (Number(v) > 0 ? String(v) : '')}
                        style={{ fill: '#1C1917', fontSize: 11, fontWeight: 500, fontFamily: 'IBM Plex Mono' }}
                      />
                    </Bar>
                  </BarChart>
                </ResponsiveContainer>
              </div>

              <div id="annual-data-table" className={showYearTable ? 'overflow-x-auto' : 'sr-only'}>
                <table className="w-full text-xs border-collapse">
                  <caption className="sr-only">年度产出分类统计（{rangeLabel}）</caption>
                  <thead>
                    <tr className="border-b border-[#E2DDD3] text-[#78716C]">
                      <th scope="col" className="py-1.5 pr-3 text-left font-medium">
                        年份
                      </th>
                      {CATEGORY_ORDER.map((c) => (
                        <th key={c} scope="col" className="py-1.5 px-2 text-right font-medium whitespace-nowrap">
                          {CATEGORY_META[c].shortLabel}
                        </th>
                      ))}
                      <th scope="col" className="py-1.5 pl-2 text-right font-medium">
                        合计
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#EFECE5] tabular-num">
                    {annualTrendData.map((row) => (
                      <tr key={row.year}>
                        <th scope="row" className="py-1.5 pr-3 text-left font-medium text-[#1C1917]">
                          {row.year}
                        </th>
                        {CATEGORY_ORDER.map((c) => (
                          <td key={c} className="py-1.5 px-2 text-right text-[#57534E]">
                            {row[c] > 0 ? (
                              <button
                                type="button"
                                onClick={() => drill({ year: row.year, category: c })}
                                className="hover:text-[#1E3A5F] hover:underline cursor-pointer"
                                aria-label={`${row.year} 年${CATEGORY_META[c].label} ${row[c]} 项`}
                              >
                                {row[c]}
                              </button>
                            ) : (
                              <span className="text-[#D6D0C4]">0</span>
                            )}
                          </td>
                        ))}
                        <td className="py-1.5 pl-2 text-right font-medium text-[#1C1917]">
                          {row.total > 0 ? (
                            <button
                              type="button"
                              onClick={() => drill({ year: row.year })}
                              className="hover:text-[#1E3A5F] hover:underline cursor-pointer"
                              aria-label={`${row.year} 年全部 ${row.total} 项`}
                            >
                              {row.total}
                            </button>
                          ) : (
                            <span className="text-[#D6D0C4]">0</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>

            <section
              className="lg:col-span-4 bg-white border border-[#E2DDD3] p-6 flex flex-col justify-between gap-4"
              aria-labelledby="pie-title"
            >
              <div className="flex items-center justify-between gap-2">
                <h2 id="pie-title" className="font-editorial text-lg font-semibold text-[#1C1917]">
                  类别构成
                </h2>
                <button
                  type="button"
                  onClick={() => void exportPng(pieRef, '类别构成')}
                  className={smallBtn}
                  aria-label="导出「类别构成」图表为 PNG"
                >
                  <ImageIcon className="w-3 h-3" aria-hidden="true" />
                  导出 PNG
                </button>
              </div>

              <div ref={pieRef} className="h-44 w-full" role="img" aria-label={pieSummary}>
                <ResponsiveContainer width="100%" height="100%">
                  <PieChart>
                    <Pie
                      data={categoryBreakdown}
                      dataKey="value"
                      nameKey="name"
                      cx="50%"
                      cy="50%"
                      innerRadius={45}
                      outerRadius={72}
                      paddingAngle={2}
                      onClick={(_, index) => {
                        const entry = categoryBreakdown[index];
                        if (entry?.category) drill({ category: entry.category });
                      }}
                      className="cursor-pointer"
                    >
                      {categoryBreakdown.map((entry) => (
                        <Cell key={entry.category} fill={entry.color} className="cursor-pointer" />
                      ))}
                    </Pie>
                    <Tooltip contentStyle={tooltipStyle} />
                  </PieChart>
                </ResponsiveContainer>
              </div>

              <div className="divide-y divide-[#EFECE5] border-t border-[#E2DDD3]">
                {categoryBreakdown.map((item) => {
                  const pct =
                    statsAchievements.length > 0 ? Math.round((item.value / statsAchievements.length) * 100) : 0;
                  return (
                    <button
                      key={item.category}
                      type="button"
                      onClick={() => drill({ category: item.category })}
                      className="w-full py-1.5 px-1 -mx-1 flex items-center justify-between text-xs hover:bg-[#F8F6F1] transition-colors cursor-pointer"
                    >
                      <span className="inline-flex items-center gap-2 text-[#44403C]">
                        <span
                          className="w-2.5 h-2.5 inline-block"
                          style={{ backgroundColor: item.color }}
                          aria-hidden="true"
                        />
                        {item.name}
                      </span>
                      <span className="tabular-num text-[#1C1917]">
                        {item.value} ({pct}%)
                      </span>
                    </button>
                  );
                })}
              </div>
            </section>
          </div>

          {/* Secondary Row: Lead-Only Project Funding + Role & Status */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
            <section
              className="lg:col-span-7 bg-white border border-[#E2DDD3] p-6 flex flex-col gap-5 lg:h-[360px]"
              aria-labelledby="funding-title"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 shrink-0">
                <h2 id="funding-title" className="font-editorial text-lg font-semibold text-[#1C1917]">
                  牵头项目立项经费（万元）
                </h2>
                <div className="flex items-center gap-2">
                  <span className="tabular-num text-xs font-medium text-[#1E3A5F]">
                    合计 {fmtWan(totalLeadFunding)} 万元
                  </span>
                  <button
                    type="button"
                    onClick={() => void exportPng(fundingRef, '牵头项目经费')}
                    className={smallBtn}
                    aria-label="导出「牵头项目立项经费」图表为 PNG"
                  >
                    <ImageIcon className="w-3 h-3" aria-hidden="true" />
                    导出 PNG
                  </button>
                </div>
              </div>

              <div ref={fundingRef} className="flex-1 min-h-[220px] w-full" role="img" aria-label={fundingSummary}>
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart
                    data={annualTrendData}
                    margin={{ top: 22, right: 12, left: -12, bottom: 0 }}
                    onClick={(state) => {
                      if (state && state.activeLabel != null) {
                        const yr = Number(state.activeLabel);
                        if (Number.isFinite(yr)) drill({ year: yr, category: 'project', roleMode: 'lead' });
                      }
                    }}
                  >
                    <CartesianGrid strokeDasharray="2 3" stroke="#E8E3D9" vertical={false} />
                    <XAxis
                      dataKey="year"
                      tick={axisTick}
                      axisLine={{ stroke: '#E2DDD3' }}
                      tickLine={false}
                      interval="preserveStartEnd"
                    />
                    <YAxis tick={{ ...axisTick, fill: '#78716C' }} axisLine={false} tickLine={false} />
                    <Tooltip
                      formatter={(v) => [`${v ?? 0} 万元`, '牵头立项经费']}
                      contentStyle={tooltipStyle}
                    />
                    <Bar dataKey="funding" name="牵头立项经费" fill="#1E3A5F" maxBarSize={36} className="cursor-pointer">
                      <LabelList
                        dataKey="fundingLabel"
                        position="top"
                        offset={6}
                        style={{ fill: '#1E3A5F', fontSize: 11, fontFamily: 'IBM Plex Mono' }}
                      />
                    </Bar>
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </section>

            <section
              className="lg:col-span-5 bg-white border border-[#E2DDD3] p-6 flex flex-col gap-4 lg:h-[360px]"
              aria-labelledby="role-title"
            >
              <div className="space-y-2.5 shrink-0">
                <h2 id="role-title" className="font-editorial text-lg font-semibold text-[#1C1917]">
                  {activeMember ? `${activeMember.name} · 角色与状态` : '角色与状态分布'}
                </h2>
                <div className="grid grid-cols-2 border border-[#E2DDD3] divide-x divide-[#E2DDD3]">
                  <button
                    type="button"
                    onClick={() => drill({ roleMode: 'lead' })}
                    className="p-3 text-left hover:bg-[#F8F6F1] transition-colors cursor-pointer"
                  >
                    <p className="text-xs text-[#78716C]">{activeMember ? '本人牵头 / 一作' : '本库成员牵头'}</p>
                    <p className="tabular-num text-2xl font-medium text-[#1E3A5F] mt-0.5">{roleSplit.lead}</p>
                  </button>
                  <button
                    type="button"
                    onClick={() => drill({ roleMode: 'participate' })}
                    className="p-3 text-left hover:bg-[#F8F6F1] transition-colors cursor-pointer"
                  >
                    <p className="text-xs text-[#78716C]">参与协作</p>
                    <p className="tabular-num text-2xl font-medium text-[#8C6239] mt-0.5">{roleSplit.participate}</p>
                  </button>
                </div>
              </div>

              <ul
                className="space-y-2 pt-3 border-t border-[#E2DDD3] flex-1 min-h-0 overflow-y-auto pr-1"
                aria-label="状态分布"
              >
                {statusDistribution.map((row) => {
                  const pct =
                    statsAchievements.length > 0 ? Math.round((row.count / statsAchievements.length) * 100) : 0;
                  const unlabeled = row.status === '未标注';
                  const inner = (
                    <>
                      <div className="flex items-center justify-between text-xs gap-2">
                        <span className="text-[#1C1917] truncate">
                          {row.status}
                          <span className="ml-1.5 text-[11px] text-[#78716C]">{row.catLabels.join(' / ')}</span>
                        </span>
                        <span className="tabular-num text-[#78716C] shrink-0">
                          {row.count} · {pct}%
                        </span>
                      </div>
                      <div className="h-1.5 bg-[#EFECE5] overflow-hidden" aria-hidden="true">
                        <div className="h-full bg-[#1E3A5F]" style={{ width: `${Math.max(4, pct)}%` }} />
                      </div>
                    </>
                  );
                  return (
                    <li key={row.status}>
                      {unlabeled ? (
                        <div className="w-full space-y-1 py-1 px-1.5 -mx-1.5" title="未标注状态的记录无法按状态筛选">
                          {inner}
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() =>
                            drill({ statusFilter: row.status, ...(row.category ? { category: row.category } : {}) })
                          }
                          className="w-full text-left space-y-1 py-1 px-1.5 -mx-1.5 hover:bg-[#F8F6F1] transition-colors cursor-pointer block"
                        >
                          {inner}
                        </button>
                      )}
                    </li>
                  );
                })}
              </ul>
            </section>
          </div>
        </>
      )}

      {/* Sortable Member Attribution Matrix (internal members only; strict lead-only funding) */}
      {members.length > 0 && matrixAchievements.length > 0 && (
        <section className="bg-white border border-[#E2DDD3] p-6 space-y-4" aria-labelledby="matrix-title">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-baseline gap-2">
              <h2 id="matrix-title" className="font-editorial text-lg font-semibold text-[#1C1917]">
                成员归属统计
              </h2>
              <span className="text-xs text-[#78716C]">
                全体在册成员 · {rangeLabel} · 外部作者不计入 · 点击数字查看对应成果
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {members.length > 6 && (
                <div className="relative w-52">
                  <label htmlFor="matrix-member-filter" className="sr-only">
                    筛选成员
                  </label>
                  <Search
                    className="w-3.5 h-3.5 text-[#78716C] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none"
                    aria-hidden="true"
                  />
                  <input
                    id="matrix-member-filter"
                    type="text"
                    value={memberFilterText}
                    onChange={(e) => setMemberFilterText(e.target.value)}
                    placeholder="筛选成员姓名 / 别名..."
                    className="w-full h-8 pl-8 pr-2.5 text-xs bg-[#F8F6F1] border border-[#E2DDD3] text-[#1C1917] focus:outline-none focus:border-[#1E3A5F] focus:bg-white"
                  />
                </div>
              )}
              <button type="button" onClick={exportMatrixCsv} className={smallBtn} aria-label="导出成员归属统计 CSV">
                <Download className="w-3 h-3" aria-hidden="true" />
                导出 CSV
              </button>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-[#E2DDD3] text-xs text-[#78716C]">
                  <th
                    scope="col"
                    className="py-2.5 pr-4 font-medium sticky left-0 z-10 bg-white shadow-[1px_0_0_#EFECE5]"
                  >
                    成员
                  </th>
                  {sortHeader('total', '总计')}
                  {sortHeader('lead', '牵头')}
                  {sortHeader('projects', '项目')}
                  {sortHeader('papers', '论文')}
                  {sortHeader('patents', '专利')}
                  {sortHeader('honors', '荣誉')}
                  {sortHeader('standards', '标准与软著')}
                  {sortHeader('others', '其他')}
                  {sortHeader('funding', '牵头经费(万)')}
                  <th scope="col" className="py-2.5 pl-3 font-medium text-right whitespace-nowrap">
                    <span className="sr-only">操作</span>
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#EFECE5] text-sm">
                {memberMatrix.map((row) => {
                  const isCurrent = activeMember?.id === row.member.id;
                  const barPct = Math.round((row.total / maxMemberTotal) * 100);
                  const mid = row.member.id;
                  const name = row.member.name;
                  const rowBg = isCurrent ? 'bg-[#EEF1F5]' : 'bg-white group-hover:bg-[#FBF9F5]';
                  return (
                    <tr key={mid} className={`group transition-colors ${rowBg}`}>
                      <th
                        scope="row"
                        className={`py-2.5 pr-4 whitespace-nowrap text-left font-normal sticky left-0 z-10 shadow-[1px_0_0_#EFECE5] ${rowBg}`}
                      >
                        <div className="flex items-center gap-2">
                          <span className="font-medium text-[#1C1917]">{name}</span>
                          {isCurrent && <span className="text-[11px] text-[#1E3A5F] font-medium">当前视角</span>}
                        </div>
                      </th>
                      <td className="py-2.5 px-3 text-right tabular-num font-medium text-[#1C1917]">
                        <div className="inline-flex items-center justify-end gap-2 min-w-[68px]">
                          <div className="w-10 h-1 bg-[#EFECE5] hidden sm:block overflow-hidden" aria-hidden="true">
                            <div className="h-full bg-[#1C1917]" style={{ width: `${barPct}%` }} />
                          </div>
                          {row.total > 0 ? (
                            <button
                              type="button"
                              onClick={() => drill({ memberId: mid })}
                              aria-label={`查看 ${name} 的全部成果 ${row.total} 项`}
                              className="hover:text-[#1E3A5F] hover:underline underline-offset-2 cursor-pointer"
                            >
                              {row.total}
                            </button>
                          ) : (
                            <span className="text-[#D6D0C4]">0</span>
                          )}
                        </div>
                      </td>
                      {countCell(
                        row.lead,
                        name,
                        { memberId: mid, roleMode: 'lead' },
                        '牵头成果',
                        'text-[#8C6239] font-medium'
                      )}
                      {countCell(
                        row.projects,
                        name,
                        { memberId: mid, category: 'project' },
                        '项目',
                        'text-[#57534E]',
                        row.leadProjectsCount > 0 && row.leadProjectsCount < row.projects ? (
                          <span className="text-[11px] text-[#78716C]">({row.leadProjectsCount}牵头)</span>
                        ) : null
                      )}
                      {countCell(row.papers, name, { memberId: mid, category: 'paper' }, '论文')}
                      {countCell(row.patents, name, { memberId: mid, category: 'patent' }, '专利')}
                      {countCell(row.honors, name, { memberId: mid, category: 'honor' }, '荣誉')}
                      {countCell(row.standards, name, { memberId: mid, category: 'standard' }, '标准与软著')}
                      {countCell(row.others, name, { memberId: mid, category: 'other' }, '其他成果')}
                      <td className="py-2.5 px-3 text-right tabular-num font-medium text-[#1E3A5F]">
                        {row.funding > 0 ? (
                          <button
                            type="button"
                            onClick={() => drill({ memberId: mid, category: 'project', roleMode: 'lead' })}
                            aria-label={`查看 ${name} 牵头的项目，经费 ${fmtWan(row.funding)} 万元`}
                            className="hover:underline underline-offset-2 cursor-pointer"
                          >
                            {fmtWan(row.funding)}
                          </button>
                        ) : (
                          <span className="text-[#D6D0C4]">0</span>
                        )}
                      </td>
                      <td className="py-2.5 pl-3 text-right whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => setPerspective(isCurrent ? 'all' : mid)}
                          aria-pressed={isCurrent}
                          aria-label={isCurrent ? '退出个人视角，切回全员' : `切换到 ${name} 的个人视角`}
                          className="h-6 px-2 text-[11px] font-medium border border-[#E2DDD3] text-[#1E3A5F] hover:bg-white hover:border-[#1E3A5F]/40 transition-colors cursor-pointer"
                        >
                          {isCurrent ? '切回全员' : '切换视角'}
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  );
}
