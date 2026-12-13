import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowUpRight,
  ChevronLeft,
  ChevronRight,
  Copy,
  CopyPlus,
  Download,
  ExternalLink,
  Eye,
  FileText,
  Image as ImageIcon,
  Paperclip,
  Pencil,
  Star,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { useArchive } from '../context/ArchiveContext';
import {
  Achievement,
  AchievementAttachment,
  BLUEPRINT_LIMITS,
  CATEGORY_META,
} from '../types/archive';
import { getAttachmentFileUrl } from '../lib/repository';
import { formatBibTeX, formatGBT7714 } from '../lib/textExporter';
import {
  getIncompleteReasons,
  isCollectiveHonor,
  isEffectiveLead,
  isExternalContributor,
} from '../lib/validation';
import { useDialogA11y } from '../lib/useDialog';
import { formatBytes, inferAttachmentLabel } from './AchievementFormDrawer';
import { ComboSelect } from './ComboSelect';

interface AchievementDetailDrawerProps {
  achievement: Achievement | null;
  navigationList?: Achievement[];
  onNavigate?: (ach: Achievement) => void;
  onClose: () => void;
  onEdit: (ach: Achievement) => void;
  onCreateFromTemplate?: (template: Achievement) => void;
  /** Optional: drill the records list by a tag. The drawer does NOT close itself; the caller decides. */
  onDrillTag?: (tag: string) => void;
}

const ALLOWED_EXTENSIONS = [
  'pdf',
  'png',
  'jpg',
  'jpeg',
  'webp',
  'doc',
  'docx',
  'xls',
  'xlsx',
  'ppt',
  'pptx',
  'zip',
];
const ACCEPT_ATTR = ALLOWED_EXTENSIONS.map((ext) => `.${ext}`).join(',');
const MAX_UPLOAD_BYTES = BLUEPRINT_LIMITS.ATTACHMENT_SIZE_MAX || 25 * 1024 * 1024;

const EXTERNAL_TOOLTIP = '外部作者：仅记录署名，不计入统计';
const NO_MEMBER_WARNING =
  '未关联档案成员：该条成果不会出现在任何成员视角中，编辑时请至少关联一位成员';

interface UploadTask {
  key: string;
  name: string;
  progress: number;
  status: 'uploading' | 'failed';
}

/** Returns the bare DOI (10.xxxx/...) if the value looks like one, else null. */
function extractDoi(raw: string | undefined | null): string | null {
  if (!raw) return null;
  const trimmed = raw
    .trim()
    .replace(/^https?:\/\/(dx\.)?doi\.org\//i, '')
    .replace(/^doi:\s*/i, '');
  return /^10\.\d{4,9}\/\S+$/i.test(trimmed) ? trimmed : null;
}

function fileExtension(name: string): string {
  const idx = name.lastIndexOf('.');
  return idx >= 0 ? name.slice(idx + 1).toLowerCase() : '';
}

export function AchievementDetailDrawer({
  achievement,
  navigationList,
  onNavigate,
  onClose,
  onEdit,
  onCreateFromTemplate,
  onDrillTag,
}: AchievementDetailDrawerProps) {
  const {
    activeMember,
    setPerspective,
    toggleFeaturedForMember,
    removeAchievement,
    uploadAttachment,
    deleteAttachment,
    pushToast,
    syncing,
  } = useArchive();
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [confirmRemoveAttId, setConfirmRemoveAttId] = useState<string | null>(null);
  const [previewAttachment, setPreviewAttachment] = useState<AchievementAttachment | null>(null);
  const [quickLabel, setQuickLabel] = useState('');
  const [uploads, setUploads] = useState<UploadTask[]>([]);
  const [dragOver, setDragOver] = useState(false);
  const quickFileInputRef = useRef<HTMLInputElement | null>(null);
  const dialogRef = useRef<HTMLElement | null>(null);
  const dragDepthRef = useRef(0);

  useDialogA11y(dialogRef, Boolean(achievement));

  const navList = navigationList && navigationList.length > 0 ? navigationList : [];
  const currentIndex = achievement ? navList.findIndex((a) => a.id === achievement.id) : -1;
  const prevAch = currentIndex > 0 ? navList[currentIndex - 1] : null;
  const nextAch =
    currentIndex >= 0 && currentIndex < navList.length - 1 ? navList[currentIndex + 1] : null;

  useEffect(() => {
    setConfirmDelete(false);
    setConfirmRemoveAttId(null);
    setPreviewAttachment(null);
    setQuickLabel('');
    setDragOver(false);
    dragDepthRef.current = 0;
    // Finished/failed upload rows belong to the previous record; in-flight ones keep running.
    setUploads((prev) => prev.filter((u) => u.status === 'uploading'));
  }, [achievement?.id]);

  useEffect(() => {
    if (!achievement) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      const target = e.target as HTMLElement | null;
      const isEditable =
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable);

      if (e.key === 'Escape') {
        e.preventDefault();
        // Inline confirmations are dismissed first, without closing the drawer.
        if (confirmRemoveAttId) {
          setConfirmRemoveAttId(null);
        } else if (confirmDelete) {
          setConfirmDelete(false);
        } else if (previewAttachment) {
          setPreviewAttachment(null);
        } else {
          onClose();
        }
        return;
      }

      if (isEditable) return;

      if (e.key === 'ArrowLeft' && prevAch && onNavigate) {
        e.preventDefault();
        onNavigate(prevAch);
      } else if (e.key === 'ArrowRight' && nextAch && onNavigate) {
        e.preventDefault();
        onNavigate(nextAch);
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [
    achievement,
    previewAttachment,
    confirmDelete,
    confirmRemoveAttId,
    prevAch,
    nextAch,
    onNavigate,
    onClose,
  ]);

  if (!achievement) return null;

  const meta = CATEGORY_META[achievement.category];
  const isPinned = activeMember
    ? achievement.featuredByMemberIds.includes(activeMember.id)
    : false;
  const noLinkedMember = (achievement.memberIds || []).length === 0;
  const incompleteReasons = getIncompleteReasons(achievement, activeMember?.id || null).filter(
    (r) => r !== '未关联档案成员'
  );
  const collective = isCollectiveHonor(achievement);
  const isLead = isEffectiveLead(achievement, activeMember?.id || null);
  const attachments = achievement.attachments || [];
  const sortedContributors = [...achievement.contributors].sort((a, b) => a.rank - b.rank);
  const externalCount = sortedContributors.filter((c) => isExternalContributor(c)).length;
  const codeDoi = extractDoi(achievement.code);
  const attachmentsFull = attachments.length >= BLUEPRINT_LIMITS.ACHIEVEMENT_ATTACHMENTS_MAX;
  const titleId = `achievement-detail-title-${achievement.id}`;

  const detailEntries = meta.detailFields
    .map((spec) => ({
      key: spec.key,
      label: spec.label,
      value: achievement.detail?.[spec.key] || '',
    }))
    .filter((entry) => entry.value.trim().length > 0);

  const copyText = async (text: string, okMessage: string) => {
    try {
      await navigator.clipboard.writeText(text);
      pushToast(okMessage, 'success');
    } catch {
      pushToast('复制失败', 'error');
    }
  };

  const copyCitation = async (mode: 'gbt' | 'bib') => {
    const text =
      mode === 'gbt'
        ? formatGBT7714([achievement], activeMember?.id || null)
        : formatBibTeX([achievement]);
    await copyText(text, mode === 'gbt' ? '已复制 GB/T 7714' : '已复制 BibTeX');
  };

  const handleQuickUpload = async (files: FileList | File[] | null) => {
    const picked = files ? Array.from(files) : [];
    if (quickFileInputRef.current) {
      quickFileInputRef.current.value = '';
    }
    if (picked.length === 0) return;

    const rejected: string[] = [];
    const accepted: File[] = [];
    for (const file of picked) {
      if (!ALLOWED_EXTENSIONS.includes(fileExtension(file.name))) {
        rejected.push(`「${file.name}」格式不支持`);
      } else if (file.size > MAX_UPLOAD_BYTES) {
        rejected.push(`「${file.name}」超过 ${formatBytes(MAX_UPLOAD_BYTES)}`);
      } else if (file.size === 0) {
        rejected.push(`「${file.name}」为空文件`);
      } else {
        accepted.push(file);
      }
    }
    if (rejected.length > 0) {
      pushToast(
        `已跳过 ${rejected.length} 个文件：${rejected.slice(0, 3).join('；')}${
          rejected.length > 3 ? ' 等' : ''
        }（支持 ${ALLOWED_EXTENSIONS.join(' / ')}，单个 ≤ ${formatBytes(MAX_UPLOAD_BYTES)}）`,
        'error'
      );
    }
    if (accepted.length === 0) return;

    const inFlight = uploads.filter((u) => u.status === 'uploading').length;
    const remaining =
      BLUEPRINT_LIMITS.ACHIEVEMENT_ATTACHMENTS_MAX - attachments.length - inFlight;
    if (remaining <= 0) {
      pushToast(`最多上传 ${BLUEPRINT_LIMITS.ACHIEVEMENT_ATTACHMENTS_MAX} 份证明材料`, 'error');
      return;
    }
    if (accepted.length > remaining) {
      pushToast(
        `最多上传 ${BLUEPRINT_LIMITS.ACHIEVEMENT_ATTACHMENTS_MAX} 份证明材料，仅上传前 ${remaining} 个`,
        'info'
      );
    }
    const list = accepted.slice(0, remaining);
    const achievementId = achievement.id;
    const category = achievement.category;
    const labelOverride = quickLabel.trim();

    const tasks: UploadTask[] = list.map((file, idx) => ({
      key: `up_${Date.now()}_${idx}_${Math.random().toString(36).slice(2, 6)}`,
      name: file.name,
      progress: 0,
      status: 'uploading',
    }));
    setUploads((prev) => [...prev, ...tasks]);

    for (let i = 0; i < list.length; i += 1) {
      const file = list[i];
      const key = tasks[i].key;
      const labelToUse = labelOverride || inferAttachmentLabel(file.name, category);
      const result = await uploadAttachment(file, labelToUse, achievementId, (fraction) => {
        setUploads((prev) =>
          prev.map((u) => (u.key === key ? { ...u, progress: Math.max(0, Math.min(1, fraction)) } : u))
        );
      });
      setUploads((prev) =>
        result
          ? prev.filter((u) => u.key !== key)
          : prev.map((u) => (u.key === key ? { ...u, status: 'failed' } : u))
      );
    }
  };

  const handleRemoveAttachment = async (att: AchievementAttachment) => {
    if (previewAttachment?.id === att.id) {
      setPreviewAttachment(null);
    }
    const ok = await deleteAttachment(att.id);
    if (ok) setConfirmRemoveAttId(null);
  };

  const handleDelete = async () => {
    setDeleting(true);
    try {
      const ok = await removeAchievement(achievement.id);
      if (ok) {
        setPreviewAttachment(null);
        setConfirmDelete(false);
        onClose();
      }
    } finally {
      setDeleting(false);
    }
  };

  const canInlinePreview = (att: AchievementAttachment) =>
    att.mimeType === 'application/pdf' || att.mimeType.startsWith('image/');

  const hasFiles = (e: React.DragEvent) => Array.from(e.dataTransfer?.types || []).includes('Files');

  // Drops anywhere in the drawer must never make the browser navigate away to the file.
  const blockStrayDrop = (e: React.DragEvent) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    if (e.type === 'dragover') e.dataTransfer.dropEffect = 'none';
  };

  const onZoneDragEnter = (e: React.DragEvent) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    e.stopPropagation();
    dragDepthRef.current += 1;
    setDragOver(true);
  };
  const onZoneDragOver = (e: React.DragEvent) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = attachmentsFull ? 'none' : 'copy';
  };
  const onZoneDragLeave = (e: React.DragEvent) => {
    if (!hasFiles(e)) return;
    e.stopPropagation();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) setDragOver(false);
  };
  const onZoneDrop = (e: React.DragEvent) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    e.stopPropagation();
    dragDepthRef.current = 0;
    setDragOver(false);
    void handleQuickUpload(e.dataTransfer.files);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-[#1C1917]/35 backdrop-blur-[1px]"
      onDragOver={blockStrayDrop}
      onDrop={blockStrayDrop}
    >
      <div className="absolute inset-0" onClick={onClose} aria-hidden="true" />
      <aside
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        className="relative z-10 w-full max-w-2xl bg-[#F8F6F1] border-l border-[#E2DDD3] h-full flex flex-col focus:outline-none"
      >
        {/* Pinned Top Bar with Prev/Next Continuous Review */}
        <div className="h-14 shrink-0 bg-white border-b border-[#E2DDD3] px-6 lg:px-8 flex items-center justify-between gap-3">
          <div className="text-xs text-[#78716C] flex items-center gap-2 min-w-0">
            <span className="font-editorial text-lg font-semibold text-[#1C1917] shrink-0">
              {meta.label}
            </span>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {currentIndex >= 0 && navList.length > 1 && onNavigate && (
              <div
                className="inline-flex items-center h-8 border border-[#E2DDD3] bg-[#F8F6F1] text-xs"
                title="支持键盘 ← / → 连续审阅"
              >
                <button
                  type="button"
                  disabled={!prevAch}
                  onClick={() => prevAch && onNavigate(prevAch)}
                  aria-label="上一条成果"
                  className="h-full px-2.5 text-[#57534E] hover:text-[#1C1917] hover:bg-[#EFECE5] disabled:opacity-30 disabled:hover:bg-transparent transition-colors cursor-pointer inline-flex items-center gap-0.5"
                >
                  <ChevronLeft className="w-3.5 h-3.5" />
                  上一条
                </button>
                <span
                  className="h-full px-2.5 inline-flex items-center border-x border-[#E2DDD3] bg-white tabular-num text-[#78716C]"
                  aria-label={`第 ${currentIndex + 1} 条，共 ${navList.length} 条`}
                >
                  {currentIndex + 1} / {navList.length}
                </span>
                <button
                  type="button"
                  disabled={!nextAch}
                  onClick={() => nextAch && onNavigate(nextAch)}
                  aria-label="下一条成果"
                  className="h-full px-2.5 text-[#57534E] hover:text-[#1C1917] hover:bg-[#EFECE5] disabled:opacity-30 disabled:hover:bg-transparent transition-colors cursor-pointer inline-flex items-center gap-0.5"
                >
                  下一条
                  <ChevronRight className="w-3.5 h-3.5" />
                </button>
              </div>
            )}

            <button
              type="button"
              onClick={onClose}
              aria-label="关闭详情（Esc）"
              title="关闭（Esc）"
              className="p-1.5 text-[#57534E] hover:text-[#1C1917] transition-colors cursor-pointer"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-6 lg:p-8 space-y-6">
          {/* Title */}
          <div className="space-y-2">
            <h2
              id={titleId}
              className="font-editorial text-2xl font-semibold text-[#1C1917] leading-snug"
            >
              {achievement.title}
            </h2>
            <div className="flex flex-wrap items-center gap-2 text-xs text-[#57534E]">
              <span className="tabular-num">
                {achievement.date}
                {achievement.category === 'project' && achievement.detail?.end_date
                  ? ` ~ ${achievement.detail.end_date}`
                  : ''}
              </span>
              {achievement.level && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>{achievement.level}</span>
                </>
              )}
              {collective && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="text-[#1F4E3D] font-medium">集体荣誉</span>
                </>
              )}
              <span aria-hidden="true">·</span>
              <span>{achievement.status}</span>
              <span aria-hidden="true">·</span>
              <span className={isLead ? 'text-[#1E3A5F] font-medium' : 'text-[#78716C]'}>
                {activeMember
                  ? isLead
                    ? `${activeMember.name}牵头`
                    : `${activeMember.name}参与`
                  : isLead
                    ? '在册成员牵头'
                    : '参与 / 合作成果'}
              </span>
            </div>
            {noLinkedMember && (
              <p
                role="note"
                className="flex items-start gap-1.5 text-xs text-[#991B1B] bg-[#FEF2F2] border border-[#FECACA] px-3 py-2 mt-1"
              >
                <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-px" aria-hidden="true" />
                <span>{NO_MEMBER_WARNING}</span>
              </p>
            )}
            {incompleteReasons.length > 0 && (
              <p className="text-xs text-[#8C6239] pt-1">
                待补字段：{incompleteReasons.join('、')}
              </p>
            )}
          </div>

          {/* Quick Actions */}
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void copyCitation('gbt')}
              className="inline-flex items-center gap-1.5 h-8 px-3 text-xs font-medium bg-[#1C1917] text-[#F8F6F1] hover:bg-[#292524] transition-colors cursor-pointer"
            >
              <Copy className="w-3.5 h-3.5" aria-hidden="true" />
              GB/T 7714
            </button>
            <button
              type="button"
              onClick={() => void copyCitation('bib')}
              className="inline-flex items-center gap-1.5 h-8 px-3 text-xs font-medium bg-white border border-[#E2DDD3] text-[#1C1917] hover:bg-[#EFECE5] transition-colors cursor-pointer"
            >
              BibTeX
            </button>
            {activeMember && (
              <button
                type="button"
                disabled={syncing}
                aria-pressed={isPinned}
                onClick={() => void toggleFeaturedForMember(achievement.id, activeMember.id)}
                className="inline-flex items-center gap-1.5 h-8 px-3 text-xs font-medium bg-white border border-[#E2DDD3] text-[#1C1917] hover:bg-[#EFECE5] transition-colors cursor-pointer disabled:opacity-50"
              >
                <Star
                  aria-hidden="true"
                  className={`w-3.5 h-3.5 ${
                    isPinned ? 'fill-[#8C6239] text-[#8C6239]' : 'text-[#78716C]'
                  }`}
                />
                {isPinned ? '已设代表作' : '设为代表作'}
              </button>
            )}
          </div>

          {/* Definition List */}
          <dl className="bg-white border border-[#E2DDD3] divide-y divide-[#EFECE5]">
            <div className="px-5 py-3 grid grid-cols-3 gap-4 text-sm">
              <dt className="text-xs text-[#78716C]">{meta.dateLabel}</dt>
              <dd className="col-span-2 tabular-num text-[#1C1917]">{achievement.date}</dd>
            </div>
            {meta.hasLevel && achievement.level && (
              <div className="px-5 py-3 grid grid-cols-3 gap-4 text-sm">
                <dt className="text-xs text-[#78716C]">{meta.levelLabel}</dt>
                <dd className="col-span-2 text-[#1C1917]">{achievement.level}</dd>
              </div>
            )}
            <div className="px-5 py-3 grid grid-cols-3 gap-4 text-sm">
              <dt className="text-xs text-[#78716C]">{meta.orgLabel}</dt>
              <dd className="col-span-2 text-[#1C1917]">{achievement.organization || '—'}</dd>
            </div>
            <div className="px-5 py-3 grid grid-cols-3 gap-4 text-sm">
              <dt className="text-xs text-[#78716C]">{meta.codeLabel}</dt>
              <dd className="col-span-2 tabular-num text-[#1C1917] flex flex-wrap items-center gap-2 min-w-0">
                {achievement.code ? (
                  <>
                    {codeDoi ? (
                      <a
                        href={`https://doi.org/${codeDoi}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        title="在 doi.org 打开"
                        className="inline-flex items-center gap-1 text-[#1E3A5F] hover:underline break-all"
                      >
                        {achievement.code}
                        <ExternalLink className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                      </a>
                    ) : (
                      <span className="break-all">{achievement.code}</span>
                    )}
                    <button
                      type="button"
                      onClick={() =>
                        void copyText(achievement.code, `已复制${meta.codeLabel}`)
                      }
                      aria-label={`复制${meta.codeLabel}`}
                      title={`复制${meta.codeLabel}`}
                      className="h-6 w-6 inline-flex items-center justify-center text-[#78716C] hover:text-[#1C1917] hover:bg-[#EFECE5] transition-colors cursor-pointer"
                    >
                      <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                    </button>
                  </>
                ) : (
                  '—'
                )}
              </dd>
            </div>
            {achievement.category === 'project' && (
              <div className="px-5 py-3 grid grid-cols-3 gap-4 text-sm">
                <dt className="text-xs text-[#78716C]">
                  {meta.fundingLabel || '合同 / 立项经费'}
                </dt>
                <dd className="col-span-2 tabular-num text-[#1E3A5F] font-medium flex flex-wrap items-center gap-2">
                  <span>{achievement.funding > 0 ? `${achievement.funding} 万元` : '—'}</span>
                  {achievement.funding > 0 && !isLead && (
                    <span className="text-[11px] font-normal text-[#78716C]">（参与）</span>
                  )}
                </dd>
              </div>
            )}
            {detailEntries.map((entry) => {
              const entryDoi = /doi/i.test(entry.key) ? extractDoi(entry.value) : null;
              return (
                <div key={entry.key} className="px-5 py-3 grid grid-cols-3 gap-4 text-sm">
                  <dt className="text-xs text-[#78716C]">{entry.label}</dt>
                  <dd className="col-span-2 tabular-num text-[#1C1917] break-words">
                    {entryDoi ? (
                      <a
                        href={`https://doi.org/${entryDoi}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 text-[#1E3A5F] hover:underline break-all"
                      >
                        {entry.value}
                        <ExternalLink className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                      </a>
                    ) : (
                      entry.value
                    )}
                  </dd>
                </div>
              );
            })}
            {achievement.tags.length > 0 && (
              <div className="px-5 py-3 grid grid-cols-3 gap-4 text-sm">
                <dt className="text-xs text-[#78716C]">标签</dt>
                <dd className="col-span-2 flex flex-wrap gap-1.5">
                  {achievement.tags.map((tag) =>
                    onDrillTag ? (
                      <button
                        key={tag}
                        type="button"
                        onClick={() => onDrillTag(tag)}
                        aria-label={`查看所有标签为「${tag}」的成果`}
                        title={`查看所有标签为「${tag}」的成果`}
                        className="inline-flex items-center h-6 px-2 text-xs border border-[#E2DDD3] bg-[#F8F6F1] text-[#57534E] hover:text-[#1E3A5F] hover:border-[#1E3A5F]/50 hover:bg-white transition-colors cursor-pointer"
                      >
                        #{tag}
                      </button>
                    ) : (
                      <span
                        key={tag}
                        className="inline-flex items-center h-6 px-2 text-xs border border-[#E2DDD3] bg-[#F8F6F1] text-[#57534E]"
                      >
                        #{tag}
                      </span>
                    )
                  )}
                </dd>
              </div>
            )}
            {achievement.url && /^https?:\/\//i.test(achievement.url) && (
              <div className="px-5 py-3 grid grid-cols-3 gap-4 text-sm">
                <dt className="text-xs text-[#78716C]">原文 / 公示链接</dt>
                <dd className="col-span-2">
                  <a
                    href={achievement.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 text-[#1E3A5F] hover:underline break-all"
                  >
                    {achievement.url}
                    <ExternalLink className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  </a>
                </dd>
              </div>
            )}
          </dl>

          {/* Proof Materials / Attachments Section (also a drop zone) */}
          <section
            aria-labelledby={`${titleId}-attachments`}
            onDragEnter={onZoneDragEnter}
            onDragOver={onZoneDragOver}
            onDragLeave={onZoneDragLeave}
            onDrop={onZoneDrop}
            className={`relative space-y-2.5 transition-colors ${
              dragOver ? 'outline-2 outline-dashed outline-offset-4 outline-[#1E3A5F]' : ''
            }`}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3
                id={`${titleId}-attachments`}
                className="font-editorial text-base font-semibold text-[#1C1917] inline-flex items-center gap-1.5"
              >
                <Paperclip className="w-4 h-4 text-[#1E3A5F]" aria-hidden="true" />
                证明材料 ({attachments.length})
              </h3>

              <div className="flex items-center gap-2">
                <ComboSelect
                  value={quickLabel}
                  maxLength={BLUEPRINT_LIMITS.ATTACHMENT_LABEL_MAX}
                  options={meta.attachmentLabels}
                  onChange={setQuickLabel}
                  placeholder={meta.attachmentLabels[0] || '材料类型'}
                  ariaLabel="快速上传材料类型（留空则按文件名自动识别）"
                  className="w-36"
                  inputClassName="w-full h-8 px-2.5 text-xs bg-white border border-[#E2DDD3] text-[#1C1917] focus:outline-none focus:border-[#1E3A5F]"
                />
                <button
                  type="button"
                  disabled={attachmentsFull}
                  onClick={() => quickFileInputRef.current?.click()}
                  className="inline-flex items-center gap-1 h-8 px-3 text-xs font-medium bg-[#1C1917] text-[#F8F6F1] hover:bg-[#292524] transition-colors cursor-pointer disabled:opacity-40"
                >
                  <Upload className="w-3.5 h-3.5" aria-hidden="true" />
                  上传材料
                </button>
                <input
                  ref={quickFileInputRef}
                  type="file"
                  multiple
                  accept={ACCEPT_ATTR}
                  aria-label="选择要上传的证明材料"
                  onChange={(e) => void handleQuickUpload(e.target.files)}
                  className="hidden"
                />
              </div>
            </div>

            <p className="text-[11px] text-[#78716C]">
              可将文件直接拖到此区域上传 · 支持 PDF / 图片 / Office / ZIP，单个 ≤{' '}
              {formatBytes(MAX_UPLOAD_BYTES)} · 最多 {BLUEPRINT_LIMITS.ACHIEVEMENT_ATTACHMENTS_MAX}{' '}
              份
            </p>

            {uploads.length > 0 && (
              <ul className="bg-white border border-[#E2DDD3] divide-y divide-[#EFECE5]" aria-live="polite">
                {uploads.map((u) => (
                  <li key={u.key} className="px-4 py-2.5 space-y-1.5">
                    <div className="flex items-center justify-between gap-3 text-xs">
                      <span className="truncate text-[#1C1917]" title={u.name}>
                        {u.name}
                      </span>
                      {u.status === 'uploading' ? (
                        <span className="tabular-num text-[#57534E] shrink-0">
                          {Math.round(u.progress * 100)}%
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1.5 shrink-0">
                          <span className="text-[#991B1B]">上传失败</span>
                          <button
                            type="button"
                            onClick={() => setUploads((prev) => prev.filter((x) => x.key !== u.key))}
                            aria-label={`移除失败记录：${u.name}`}
                            className="h-5 w-5 inline-flex items-center justify-center text-[#78716C] hover:text-[#1C1917] cursor-pointer"
                          >
                            <X className="w-3 h-3" aria-hidden="true" />
                          </button>
                        </span>
                      )}
                    </div>
                    <div
                      className="h-1 bg-[#EFECE5]"
                      role="progressbar"
                      aria-label={`上传进度：${u.name}`}
                      aria-valuemin={0}
                      aria-valuemax={100}
                      aria-valuenow={Math.round(u.progress * 100)}
                    >
                      <div
                        className={`h-full transition-[width] duration-150 ${
                          u.status === 'failed' ? 'bg-[#991B1B]' : 'bg-[#1E3A5F]'
                        }`}
                        style={{ width: `${Math.round(u.progress * 100)}%` }}
                      />
                    </div>
                  </li>
                ))}
              </ul>
            )}

            {attachments.length === 0 ? (
              <div
                className={`border border-dashed px-5 py-6 text-xs text-center transition-colors ${
                  dragOver
                    ? 'bg-[#EEF2F7] border-[#1E3A5F] text-[#1E3A5F]'
                    : 'bg-white border-[#D6D0C4] text-[#78716C]'
                }`}
              >
                {dragOver ? '松开鼠标即可上传' : '暂无证明材料，可点击「上传材料」或将文件拖到此处'}
              </div>
            ) : (
              <div className="bg-white border border-[#E2DDD3] divide-y divide-[#EFECE5]">
                {attachments.map((att) => {
                  const isImage = att.mimeType.startsWith('image/');
                  const previewable = canInlinePreview(att);
                  const isPreviewOpen = previewAttachment?.id === att.id;
                  const confirmingRemove = confirmRemoveAttId === att.id;
                  return (
                    <div key={att.id} className="divide-y divide-[#EFECE5]">
                      <div className="px-4 py-3 flex flex-wrap items-center justify-between gap-3">
                        <div className="flex items-center gap-2.5 min-w-0 flex-1">
                          {isImage ? (
                            <ImageIcon className="w-4 h-4 text-[#8C6239] shrink-0" aria-hidden="true" />
                          ) : (
                            <FileText className="w-4 h-4 text-[#1E3A5F] shrink-0" aria-hidden="true" />
                          )}
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-2">
                              <span className="text-xs font-medium text-[#1E3A5F] shrink-0">
                                {att.label}
                              </span>
                              <span aria-hidden="true" className="text-[#D6D0C4] text-xs">
                                ·
                              </span>
                              <span
                                className="text-sm font-medium text-[#1C1917] truncate"
                                title={att.name}
                              >
                                {att.name}
                              </span>
                            </div>
                            <p className="text-[11px] text-[#78716C] tabular-num mt-0.5">
                              {formatBytes(att.size)} · {att.uploadedAt.slice(0, 10)}
                            </p>
                          </div>
                        </div>

                        {confirmingRemove ? (
                          <div className="flex items-center gap-1.5 shrink-0 text-xs" role="group" aria-label="确认移除附件">
                            <span className="text-[#991B1B]">确认移除？</span>
                            <button
                              type="button"
                              disabled={syncing}
                              onClick={() => void handleRemoveAttachment(att)}
                              className="h-7 px-2.5 inline-flex items-center bg-[#991B1B] text-white cursor-pointer disabled:opacity-50"
                            >
                              确认
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmRemoveAttId(null)}
                              className="h-7 px-2.5 inline-flex items-center border border-[#E2DDD3] text-[#57534E] bg-white cursor-pointer"
                            >
                              取消
                            </button>
                          </div>
                        ) : (
                          <div className="flex items-center gap-1.5 shrink-0">
                            {previewable && (
                              <button
                                type="button"
                                aria-pressed={isPreviewOpen}
                                aria-expanded={isPreviewOpen}
                                onClick={() =>
                                  setPreviewAttachment(isPreviewOpen ? null : att)
                                }
                                className={`inline-flex items-center gap-1 h-7 px-2.5 text-xs border transition-colors cursor-pointer ${
                                  isPreviewOpen
                                    ? 'bg-[#1E3A5F] text-white border-[#1E3A5F]'
                                    : 'bg-white text-[#1C1917] border-[#E2DDD3] hover:bg-[#EFECE5]'
                                }`}
                              >
                                <Eye className="w-3.5 h-3.5" aria-hidden="true" />
                                {isPreviewOpen ? '收起' : '预览'}
                              </button>
                            )}
                            <a
                              href={getAttachmentFileUrl(att.id, true)}
                              download={att.name}
                              className="inline-flex items-center gap-1 h-7 px-2.5 text-xs bg-white border border-[#E2DDD3] text-[#1C1917] hover:bg-[#EFECE5] transition-colors"
                            >
                              <Download className="w-3.5 h-3.5" aria-hidden="true" />
                              下载
                            </a>
                            <button
                              type="button"
                              disabled={syncing}
                              onClick={() => setConfirmRemoveAttId(att.id)}
                              aria-label={`移除附件：${att.name}`}
                              title="移除附件"
                              className="h-7 w-7 inline-flex items-center justify-center text-[#78716C] hover:text-[#991B1B] transition-colors cursor-pointer disabled:opacity-50"
                            >
                              <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                            </button>
                          </div>
                        )}
                      </div>

                      {isPreviewOpen && (
                        <div className="p-3 bg-[#F8F6F1]">
                          {isImage ? (
                            <img
                              src={getAttachmentFileUrl(att.id, false)}
                              alt={att.name}
                              className="max-h-96 w-auto mx-auto border border-[#E2DDD3] bg-white object-contain"
                            />
                          ) : (
                            <iframe
                              src={getAttachmentFileUrl(att.id, false)}
                              title={att.name}
                              className="w-full h-[460px] border border-[#E2DDD3] bg-white"
                            />
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}

            {dragOver && attachments.length > 0 && (
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-0 bg-[#EEF2F7]/80 border border-dashed border-[#1E3A5F] flex items-center justify-center text-xs font-medium text-[#1E3A5F]"
              >
                {attachmentsFull
                  ? `已达 ${BLUEPRINT_LIMITS.ACHIEVEMENT_ATTACHMENTS_MAX} 份上限`
                  : '松开鼠标即可上传'}
              </div>
            )}
          </section>

          {/* Contributors */}
          <div className="space-y-2.5">
            <h3 className="font-editorial text-base font-semibold text-[#1C1917] flex flex-wrap items-baseline gap-2">
              <span>
                {collective ? '在册集体成员' : '完成人'} ({sortedContributors.length})
              </span>
              {externalCount > 0 && (
                <span className="font-sans text-[11px] font-normal text-[#78716C]">
                  其中外部作者 {externalCount} 人（仅记录署名，不计入统计）
                </span>
              )}
            </h3>

            {sortedContributors.length === 0 ? (
              <div className="bg-white border border-[#E2DDD3] px-5 py-4 text-xs text-[#78716C]">
                暂无完成人
              </div>
            ) : (
              <ul className="bg-white border border-[#E2DDD3] divide-y divide-[#EFECE5]">
                {sortedContributors.map((c, idx) => {
                  const external = isExternalContributor(c);
                  const isActive = !external && activeMember?.id === c.memberId;
                  const rankLabel = !collective ? (
                    <span className="tabular-num text-xs text-[#78716C] w-6 shrink-0 text-right">
                      {c.rank}.
                    </span>
                  ) : null;
                  const roleBlock = (
                    <span className="flex items-center gap-1.5 shrink-0 text-xs">
                      {c.role && (
                        <span className={external ? 'text-[#78716C]' : 'text-[#8C6239] font-medium'}>
                          {c.role}
                        </span>
                      )}
                      {c.isCorresponding && (
                        <span
                          className="inline-flex items-center px-1 text-[10px] leading-4 border border-[#8C6239]/40 text-[#8C6239]"
                          title="通讯作者"
                        >
                          通讯
                        </span>
                      )}
                    </span>
                  );

                  if (external) {
                    return (
                      <li
                        key={`ext-${idx}-${c.name}`}
                        className="px-5 py-3 flex items-center justify-between gap-3"
                        title={EXTERNAL_TOOLTIP}
                      >
                        <div className="flex items-center gap-3 min-w-0">
                          {rankLabel}
                          <span className="text-sm text-[#78716C] truncate">{c.name}</span>
                          <span
                            className="inline-flex items-center px-1 text-[10px] leading-4 border border-[#D6D0C4] text-[#78716C] shrink-0"
                          >
                            外部
                            <span className="sr-only">作者：仅记录署名，不计入统计</span>
                          </span>
                        </div>
                        {roleBlock}
                      </li>
                    );
                  }

                  if (isActive) {
                    return (
                      <li
                        key={`mem-${c.memberId}-${idx}`}
                        className="px-5 py-3 flex items-center justify-between gap-3 bg-[#1E3A5F]/[0.04]"
                      >
                        <div className="flex items-center gap-3 min-w-0">
                          {rankLabel}
                          <span className="text-sm font-medium text-[#1C1917] truncate">{c.name}</span>
                          <span className="text-xs text-[#1E3A5F] shrink-0">当前视角</span>
                        </div>
                        {roleBlock}
                      </li>
                    );
                  }

                  const switchLabel = `切换到 ${c.name} 的个人视角`;
                  return (
                    <li key={`mem-${c.memberId}-${idx}`}>
                      <button
                        type="button"
                        onClick={() => {
                          setPerspective(c.memberId);
                          onClose();
                        }}
                        aria-label={`${c.name}${c.role ? `（${c.role}）` : ''}：${switchLabel}`}
                        title={switchLabel}
                        className="group w-full px-5 py-3 flex items-center justify-between gap-3 text-left hover:bg-[#FBF9F5] transition-colors cursor-pointer"
                      >
                        <span className="flex items-center gap-3 min-w-0">
                          {rankLabel}
                          <span className="text-sm font-medium text-[#1C1917] truncate group-hover:text-[#1E3A5F]">
                            {c.name}
                          </span>
                          <span className="inline-flex items-center gap-0.5 text-[11px] text-[#A8A29E] group-hover:text-[#1E3A5F] shrink-0">
                            <ArrowUpRight className="w-3.5 h-3.5" aria-hidden="true" />
                            <span className="hidden sm:inline opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100 transition-opacity">
                              个人视角
                            </span>
                          </span>
                        </span>
                        {roleBlock}
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>

          {achievement.summary && (
            <div className="space-y-1.5">
              <h3 className="font-editorial text-base font-semibold text-[#1C1917]">备注</h3>
              <p className="text-sm leading-relaxed text-[#44403C] whitespace-pre-wrap">
                {achievement.summary}
              </p>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="shrink-0 border-t border-[#E2DDD3] bg-white px-6 lg:px-8 py-3.5 flex flex-wrap items-center justify-between gap-3">
          {!confirmDelete ? (
            <button
              type="button"
              onClick={() => setConfirmDelete(true)}
              className="inline-flex items-center gap-1.5 text-xs text-[#991B1B] hover:underline cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
              移至回收站（可撤销）
            </button>
          ) : (
            <div className="flex flex-wrap items-center gap-2 text-xs" role="group" aria-label="确认移至回收站">
              <span className="text-[#991B1B]">移至回收站？30 天内可在「档案室设置 → 回收站」恢复</span>
              <button
                type="button"
                disabled={deleting}
                onClick={() => void handleDelete()}
                className="h-7 px-2.5 inline-flex items-center bg-[#991B1B] text-white cursor-pointer disabled:opacity-50"
              >
                {deleting ? '处理中…' : '确认'}
              </button>
              <button
                type="button"
                onClick={() => setConfirmDelete(false)}
                className="h-7 px-2.5 inline-flex items-center border border-[#E2DDD3] text-[#57534E] cursor-pointer"
              >
                取消
              </button>
            </div>
          )}

          <div className="flex items-center gap-2">
            {onCreateFromTemplate && (
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onCreateFromTemplate(achievement);
                }}
                title="复用当前类别、完成人、来源机构与标签快速新建下一条"
                className="inline-flex items-center gap-1.5 h-9 px-3.5 text-xs font-medium border border-[#E2DDD3] bg-[#F8F6F1] text-[#1C1917] hover:bg-[#EFECE5] transition-colors cursor-pointer"
              >
                <CopyPlus className="w-3.5 h-3.5 text-[#8C6239]" aria-hidden="true" />
                以此为模板新建
              </button>
            )}

            <button
              type="button"
              onClick={() => {
                onClose();
                onEdit(achievement);
              }}
              className="inline-flex items-center gap-1.5 h-9 px-4 text-xs font-medium bg-[#1E3A5F] text-white hover:bg-[#162C49] transition-colors cursor-pointer"
            >
              <Pencil className="w-3.5 h-3.5" aria-hidden="true" />
              编辑
            </button>
          </div>
        </div>
      </aside>
    </div>
  );
}
