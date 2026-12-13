import React, { useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  Copy,
  FileSpreadsheet,
  FolderArchive,
  Star,
  StarOff,
  Tag,
  Trash2,
  X,
} from 'lucide-react';
import { useArchive } from '../../context/ArchiveContext';
import { Achievement, CATEGORY_META, MemberProfile } from '../../types/archive';
import { apiRepository } from '../../lib/repository';
import { formatCSV, formatGBT7714, triggerTextDownload } from '../../lib/textExporter';
import { useDialogA11y } from '../../lib/useDialog';

type Panel = null | 'status' | 'level' | 'tags';

interface BulkActionBarProps {
  selected: Achievement[];
  hiddenCount: number;
  onDeselectHidden: () => void;
  onClear: () => void;
  onSendToInvoke: (ids: string[]) => void;
  activeMember: MemberProfile | null;
}

function splitTags(raw: string): string[] {
  return Array.from(
    new Set(
      raw
        .split(/[,，、;；\n]/)
        .map((t) => t.trim())
        .filter(Boolean)
    )
  );
}

const barBtn =
  'inline-flex items-center gap-1.5 h-7 px-2.5 text-xs font-medium border border-[#F8F6F1]/30 text-[#F8F6F1] hover:bg-white/10 transition-colors cursor-pointer whitespace-nowrap shrink-0 disabled:opacity-40 disabled:cursor-not-allowed';
const barBtnActive = 'bg-white/15 border-[#F8F6F1]/60';
const panelInput =
  'h-8 px-2.5 text-xs bg-white text-[#1C1917] border border-[#D6D0C4] focus:outline-none focus:border-[#1E3A5F] min-w-0 flex-1 sm:flex-none sm:w-64';
const panelPrimary =
  'h-8 px-3 text-xs font-medium bg-[#F8F6F1] text-[#1C1917] hover:bg-[#E7E5E4] cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed whitespace-nowrap';

export function BulkActionBar({
  selected,
  hiddenCount,
  onDeselectHidden,
  onClear,
  onSendToInvoke,
  activeMember,
}: BulkActionBarProps) {
  const {
    pushToast,
    bulkDeleteAchievements,
    bulkUpdateAchievements,
    bulkSetFeatured,
    achievements,
  } = useArchive();

  const [panel, setPanel] = useState<Panel>(null);
  const [busy, setBusy] = useState(false);
  const [bundlingZip, setBundlingZip] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [statusValue, setStatusValue] = useState('');
  const [levelValue, setLevelValue] = useState('');
  const [tagValue, setTagValue] = useState('');

  const ids = useMemo(() => selected.map((a) => a.id), [selected]);
  const attachmentCount = useMemo(
    () => selected.reduce((s, a) => s + (a.attachments?.length || 0), 0),
    [selected]
  );

  const categories = useMemo(() => Array.from(new Set(selected.map((a) => a.category))), [selected]);
  const statusOptions = useMemo(() => {
    const set = new Set<string>();
    for (const cat of categories) for (const s of CATEGORY_META[cat].statusOptions) set.add(s);
    for (const a of selected) if (a.status) set.add(a.status);
    return Array.from(set);
  }, [categories, selected]);
  const levelOptions = useMemo(() => {
    const set = new Set<string>();
    for (const cat of categories) for (const s of CATEGORY_META[cat].levelOptions) set.add(s);
    for (const a of selected) if (a.level) set.add(a.level);
    return Array.from(set);
  }, [categories, selected]);
  const hasNoLevelCategory = categories.some((c) => !CATEGORY_META[c].hasLevel);

  const selectedTagCounts = useMemo(() => {
    const map = new Map<string, number>();
    for (const a of selected) for (const t of a.tags || []) map.set(t, (map.get(t) || 0) + 1);
    return Array.from(map.entries()).sort((a, b) => b[1] - a[1]);
  }, [selected]);
  const allTags = useMemo(() => {
    const set = new Set<string>();
    for (const a of achievements) for (const t of a.tags || []) set.add(t);
    return Array.from(set).sort((a, b) => a.localeCompare(b, 'zh-CN'));
  }, [achievements]);

  const featuredState = useMemo(() => {
    if (!activeMember) return { toSet: 0, toUnset: 0 };
    let toSet = 0;
    let toUnset = 0;
    for (const a of selected) {
      if (a.featuredByMemberIds.includes(activeMember.id)) toUnset += 1;
      else toSet += 1;
    }
    return { toSet, toUnset };
  }, [selected, activeMember]);

  const togglePanel = (p: Exclude<Panel, null>) => setPanel((cur) => (cur === p ? null : p));

  const run = async (fn: () => Promise<boolean>) => {
    setBusy(true);
    try {
      const ok = await fn();
      if (ok) setPanel(null);
      return ok;
    } finally {
      setBusy(false);
    }
  };

  const applyStatus = () => {
    const v = statusValue.trim();
    if (!v) return;
    void run(() => bulkUpdateAchievements(ids, { status: v })).then((ok) => ok && setStatusValue(''));
  };
  const applyLevel = () => {
    const v = levelValue.trim();
    if (!v) return;
    void run(() => bulkUpdateAchievements(ids, { level: v })).then((ok) => ok && setLevelValue(''));
  };
  const applyTags = (mode: 'add' | 'remove', explicit?: string[]) => {
    const tags = explicit ?? splitTags(tagValue);
    if (tags.length === 0) return;
    void run(() =>
      bulkUpdateAchievements(ids, mode === 'add' ? { addTags: tags } : { removeTags: tags })
    ).then((ok) => ok && !explicit && setTagValue(''));
  };

  const handleFeatured = async (makeFeatured: boolean) => {
    if (!activeMember) return;
    const targets = selected.filter(
      (a) => a.featuredByMemberIds.includes(activeMember.id) !== makeFeatured
    );
    if (targets.length === 0) {
      pushToast(makeFeatured ? '所选成果均已是代表作' : '所选成果均不是代表作', 'info');
      return;
    }
    setBusy(true);
    try {
      await bulkSetFeatured(
        targets.map((a) => a.id),
        activeMember.id,
        makeFeatured
      );
    } finally {
      setBusy(false);
    }
  };

  const handleCopyCitations = async () => {
    try {
      await navigator.clipboard.writeText(formatGBT7714(selected, activeMember?.id ?? null));
      pushToast(`已复制 ${selected.length} 条 GB/T 7714 引用`, 'success');
    } catch {
      pushToast('复制失败，请检查浏览器剪贴板权限', 'error');
    }
  };

  const handleExportCsv = () => {
    // formatCSV already prepends a UTF-8 BOM for Excel.
    const csv = formatCSV(selected, activeMember?.id ?? null);
    const prefix = activeMember ? `${activeMember.name}_` : '纪年录_';
    triggerTextDownload(
      `${prefix}成果台账_${selected.length}项_${new Date().toISOString().slice(0, 10)}.csv`,
      csv,
      'text/csv;charset=utf-8'
    );
    pushToast(`已导出 ${selected.length} 项成果 CSV`, 'success');
  };

  const handleBundle = async () => {
    if (attachmentCount === 0) {
      pushToast('所选成果暂未上传任何证明材料原件', 'info');
      return;
    }
    setBundlingZip(true);
    try {
      const prefix = activeMember ? `${activeMember.name}_` : '纪年录_';
      await apiRepository.downloadAttachmentsBundle(
        ids,
        `${prefix}证明材料合集_${selected.length}项_${new Date().toISOString().slice(0, 10)}.zip`
      );
      pushToast(`已打包下载 ${attachmentCount} 份证明材料`, 'success');
    } catch (err) {
      pushToast(err instanceof Error ? err.message : '打包下载失败', 'error');
    } finally {
      setBundlingZip(false);
    }
  };

  const handleDelete = async () => {
    setBusy(true);
    try {
      const ok = await bulkDeleteAchievements(ids);
      if (ok) {
        setConfirmDelete(false);
        onClear();
      }
    } finally {
      setBusy(false);
    }
  };

  const panelKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      setPanel(null);
    }
  };

  return (
    <>
      <div
        role="region"
        aria-label="批量操作"
        className="fixed inset-x-0 bottom-0 z-30 bg-[#1C1917] text-[#F8F6F1] shadow-[0_-6px_18px_rgba(28,25,23,0.18)] pb-[env(safe-area-inset-bottom)]"
      >
        <div className="max-w-[1200px] mx-auto px-4 sm:px-8 py-2.5 space-y-2">
          {panel && (
            <div
              onKeyDown={panelKeyDown}
              className="border border-[#F8F6F1]/20 bg-[#292524] px-3 py-2.5 text-xs space-y-2"
            >
              {panel === 'status' && (
                <form
                  className="flex flex-wrap items-center gap-2"
                  onSubmit={(e) => {
                    e.preventDefault();
                    applyStatus();
                  }}
                >
                  <label htmlFor="bulk-status-input" className="text-[#D6D0C4] shrink-0">
                    将 {selected.length} 项状态改为
                  </label>
                  <input
                    id="bulk-status-input"
                    list="bulk-status-options"
                    value={statusValue}
                    onChange={(e) => setStatusValue(e.target.value)}
                    placeholder="选择或输入状态"
                    className={panelInput}
                    autoFocus
                  />
                  <datalist id="bulk-status-options">
                    {statusOptions.map((s) => (
                      <option key={s} value={s} />
                    ))}
                  </datalist>
                  <button type="submit" disabled={busy || !statusValue.trim()} className={panelPrimary}>
                    应用
                  </button>
                </form>
              )}
              {panel === 'level' && (
                <form
                  className="flex flex-wrap items-center gap-2"
                  onSubmit={(e) => {
                    e.preventDefault();
                    applyLevel();
                  }}
                >
                  <label htmlFor="bulk-level-input" className="text-[#D6D0C4] shrink-0">
                    将 {selected.length} 项级别 / 分区改为
                  </label>
                  <input
                    id="bulk-level-input"
                    list="bulk-level-options"
                    value={levelValue}
                    onChange={(e) => setLevelValue(e.target.value)}
                    placeholder="选择或输入级别"
                    className={panelInput}
                    autoFocus
                  />
                  <datalist id="bulk-level-options">
                    {levelOptions.map((s) => (
                      <option key={s} value={s} />
                    ))}
                  </datalist>
                  <button type="submit" disabled={busy || !levelValue.trim()} className={panelPrimary}>
                    应用
                  </button>
                  {hasNoLevelCategory && (
                    <span className="text-[#A8A29E] w-full">
                      提示：所选含无级别字段的类别（如专利），这些条目的级别可能不会生效。
                    </span>
                  )}
                </form>
              )}
              {panel === 'tags' && (
                <div className="space-y-2">
                  <form
                    className="flex flex-wrap items-center gap-2"
                    onSubmit={(e) => {
                      e.preventDefault();
                      applyTags('add');
                    }}
                  >
                    <label htmlFor="bulk-tag-input" className="text-[#D6D0C4] shrink-0">
                      标签（多个用逗号分隔）
                    </label>
                    <input
                      id="bulk-tag-input"
                      list="bulk-tag-options"
                      value={tagValue}
                      onChange={(e) => setTagValue(e.target.value)}
                      placeholder="如：重点、年度考核"
                      className={panelInput}
                      autoFocus
                    />
                    <datalist id="bulk-tag-options">
                      {allTags.map((t) => (
                        <option key={t} value={t} />
                      ))}
                    </datalist>
                    <button
                      type="submit"
                      disabled={busy || splitTags(tagValue).length === 0}
                      className={panelPrimary}
                    >
                      添加
                    </button>
                    <button
                      type="button"
                      disabled={busy || splitTags(tagValue).length === 0}
                      onClick={() => applyTags('remove')}
                      className="h-8 px-3 text-xs font-medium border border-[#F8F6F1]/35 text-[#F8F6F1] hover:bg-white/10 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                    >
                      移除
                    </button>
                  </form>
                  {selectedTagCounts.length > 0 && (
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-[#A8A29E]">所选已有标签（点击移除）：</span>
                      {selectedTagCounts.slice(0, 16).map(([t, n]) => (
                        <button
                          key={t}
                          type="button"
                          disabled={busy}
                          onClick={() => applyTags('remove', [t])}
                          aria-label={`从所选成果中移除标签 ${t}`}
                          className="inline-flex items-center gap-1 px-1.5 py-0.5 border border-[#F8F6F1]/25 text-[#E7E5E4] hover:border-[#F8F6F1]/70 cursor-pointer disabled:opacity-40"
                        >
                          {t}
                          <span className="tabular-num text-[#A8A29E]">{n}</span>
                          <X className="w-3 h-3" aria-hidden="true" />
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
              <span className="tabular-num font-medium">已选 {selected.length} 项</span>
              <span className="text-[#A8A29E] tabular-num">证明材料 {attachmentCount} 份</span>
              {hiddenCount > 0 && (
                <span className="text-[#FDE68A] tabular-num">
                  其中 {hiddenCount} 项不在当前筛选结果中
                  <button
                    type="button"
                    onClick={onDeselectHidden}
                    className="ml-1.5 underline underline-offset-2 hover:text-white cursor-pointer"
                  >
                    取消选择这些项
                  </button>
                </span>
              )}
            </div>

            <div className="flex items-center gap-1.5 overflow-x-auto -mx-1 px-1 pb-0.5">
              <button
                type="button"
                onClick={() => onSendToInvoke(ids)}
                className="inline-flex items-center gap-1.5 h-7 px-3 text-xs font-medium bg-[#F8F6F1] text-[#1C1917] hover:bg-[#E7E5E4] transition-colors cursor-pointer whitespace-nowrap shrink-0"
              >
                送入文本调用
                <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
              <button type="button" onClick={() => void handleCopyCitations()} className={barBtn}>
                <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                复制引用
              </button>
              <button type="button" onClick={handleExportCsv} className={barBtn}>
                <FileSpreadsheet className="w-3.5 h-3.5" aria-hidden="true" />
                导出 CSV
              </button>
              <button
                type="button"
                disabled={bundlingZip || attachmentCount === 0}
                onClick={() => void handleBundle()}
                title={attachmentCount === 0 ? '所选成果尚未上传附件' : '将所选成果的证明材料打包为 ZIP 下载'}
                className={barBtn}
              >
                <FolderArchive className="w-3.5 h-3.5" aria-hidden="true" />
                {bundlingZip ? '打包中...' : `ZIP (${attachmentCount})`}
              </button>
              <button
                type="button"
                disabled={busy}
                aria-expanded={panel === 'status'}
                onClick={() => togglePanel('status')}
                className={`${barBtn} ${panel === 'status' ? barBtnActive : ''}`}
              >
                改状态
              </button>
              <button
                type="button"
                disabled={busy}
                aria-expanded={panel === 'level'}
                onClick={() => togglePanel('level')}
                className={`${barBtn} ${panel === 'level' ? barBtnActive : ''}`}
              >
                改级别
              </button>
              <button
                type="button"
                disabled={busy}
                aria-expanded={panel === 'tags'}
                onClick={() => togglePanel('tags')}
                className={`${barBtn} ${panel === 'tags' ? barBtnActive : ''}`}
              >
                <Tag className="w-3.5 h-3.5" aria-hidden="true" />
                标签
              </button>
              {activeMember && (
                <>
                  <button
                    type="button"
                    disabled={busy || featuredState.toSet === 0}
                    onClick={() => void handleFeatured(true)}
                    title={`将所选成果设为 ${activeMember.name} 的代表作`}
                    className={barBtn}
                  >
                    <Star className="w-3.5 h-3.5" aria-hidden="true" />
                    设为代表作{featuredState.toSet > 0 ? ` (${featuredState.toSet})` : ''}
                  </button>
                  <button
                    type="button"
                    disabled={busy || featuredState.toUnset === 0}
                    onClick={() => void handleFeatured(false)}
                    className={barBtn}
                  >
                    <StarOff className="w-3.5 h-3.5" aria-hidden="true" />
                    取消代表作{featuredState.toUnset > 0 ? ` (${featuredState.toUnset})` : ''}
                  </button>
                </>
              )}
              <button
                type="button"
                disabled={busy}
                onClick={() => setConfirmDelete(true)}
                className={`${barBtn} border-[#F87171]/50 text-[#FCA5A5] hover:bg-[#7F1D1D]/40`}
              >
                <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                删除
              </button>
              <button
                type="button"
                onClick={onClear}
                title="取消选择（Esc）"
                className="h-7 px-2 inline-flex items-center text-xs text-[#D6D0C4] hover:text-white cursor-pointer whitespace-nowrap shrink-0"
              >
                取消选择
              </button>
            </div>
          </div>
        </div>
      </div>

      {confirmDelete && (
        <ConfirmDeleteDialog
          items={selected}
          busy={busy}
          onCancel={() => setConfirmDelete(false)}
          onConfirm={() => void handleDelete()}
        />
      )}
    </>
  );
}

function ConfirmDeleteDialog({
  items,
  busy,
  onCancel,
  onConfirm,
}: {
  items: Achievement[];
  busy: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useDialogA11y(ref, true);
  const preview = items.slice(0, 5);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#1C1917]/45 p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !busy) onCancel();
      }}
    >
      <div
        ref={ref}
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="bulk-delete-title"
        aria-describedby="bulk-delete-desc"
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.stopPropagation();
            if (!busy) onCancel();
          }
        }}
        className="w-full max-w-md bg-[#F8F6F1] border border-[#E2DDD3] shadow-xl p-5 space-y-4 text-[#1C1917]"
      >
        <h2 id="bulk-delete-title" className="font-editorial text-xl font-semibold">
          删除 {items.length} 项成果？
        </h2>
        <div id="bulk-delete-desc" className="space-y-2 text-xs text-[#57534E]">
          <p>所选成果将移入回收站，操作后可通过提示中的「撤销」或回收站恢复。</p>
          <ul className="list-disc pl-5 space-y-0.5">
            {preview.map((a) => (
              <li key={a.id} className="truncate">
                {a.title}
              </li>
            ))}
            {items.length > preview.length && (
              <li className="list-none text-[#78716C]">…… 另有 {items.length - preview.length} 项</li>
            )}
          </ul>
        </div>
        <div className="flex justify-end gap-2">
          <button
            type="button"
            data-autofocus
            onClick={onCancel}
            disabled={busy}
            className="h-9 px-4 text-xs font-medium border border-[#E2DDD3] bg-white hover:bg-[#EFECE5] cursor-pointer disabled:opacity-40"
          >
            取消
          </button>
          <button
            type="button"
            onClick={onConfirm}
            disabled={busy}
            className="h-9 px-4 text-xs font-medium bg-[#8F3D2E] text-white hover:bg-[#7A3326] cursor-pointer disabled:opacity-40"
          >
            {busy ? '删除中...' : `确认删除 ${items.length} 项`}
          </button>
        </div>
      </div>
    </div>
  );
}
