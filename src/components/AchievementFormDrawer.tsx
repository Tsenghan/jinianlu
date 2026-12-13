import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  CopyPlus,
  Download,
  FileText,
  GripVertical,
  Link2,
  Loader2,
  Paperclip,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Sparkles,
  Trash2,
  Upload,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import { useArchive } from '../context/ArchiveContext';
import {
  Achievement,
  AchievementAttachment,
  AchievementCategory,
  AchievementDetailMap,
  BLUEPRINT_LIMITS,
  CATEGORY_META,
  CATEGORY_ORDER,
  Contributor,
  MemberProfile,
} from '../types/archive';
import { getAttachmentFileUrl } from '../lib/repository';
import {
  isCollectiveHonor,
  isExternalContributor,
  parseFlexibleDate,
} from '../lib/validation';
import { findMemberByName, memberNameKeys, personNameKey } from '../lib/dataHygiene';
import { splitAuthorNames } from '../lib/externalImport';
import { DuplicateCandidate, findDuplicateCandidates } from '../lib/duplicates';
import {
  DoiLookupError,
  DoiWork,
  doiUrl,
  extractDoi,
  looksLikeDoi,
  lookupDoi,
} from '../lib/doiLookup';
import { useDialogA11y } from '../lib/useDialog';
import { ComboSelect } from './ComboSelect';

interface AchievementFormDrawerProps {
  open: boolean;
  editing: Achievement | null;
  template?: Achievement | null;
  presetCategory?: AchievementCategory;
  onClose: () => void;
}

const ALLOWED_ATTACHMENT_EXTS = new Set([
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
]);

interface UploadQueueItem {
  id: string;
  file: File;
  name: string;
  progress: number;
  status: 'uploading' | 'error';
  error?: string;
}

interface FieldErrors {
  title?: string;
  date?: string;
  contributors?: string;
}

type PickerOption =
  | { kind: 'member'; member: MemberProfile }
  | { kind: 'external'; name: string }
  | { kind: 'create'; name: string };

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function inferAttachmentLabel(filename: string, category: AchievementCategory): string {
  const lower = filename.toLowerCase();
  if (/合同|任务书|协议/.test(lower)) return '立项合同 / 任务书';
  if (/验收|结题/.test(lower)) return '结题 / 验收证书';
  if (/检索|收录|查新/.test(lower)) return 'SCI / EI 检索报告';
  if (/录用/.test(lower)) return '录用通知';
  if (/受理/.test(lower)) return '受理通知书';
  if (/软著|著作权/.test(lower)) return '软著登记证书';
  if (/证书|奖状|奖牌/.test(lower)) {
    if (category === 'patent') return '专利证书';
    if (category === 'honor') return '获奖证书';
    return '证书扫描件';
  }
  if (/批文|通知|决定|红头/.test(lower)) {
    return category === 'honor' ? '表彰决定 / 红头文件' : '立项批文';
  }
  return CATEGORY_META[category].attachmentLabels[0] || '证明材料';
}

function getCurrentYearMonth(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
}

function getFileExtension(filename: string): string {
  const dot = filename.lastIndexOf('.');
  if (dot < 0 || dot === filename.length - 1) return '';
  return filename.slice(dot + 1).toLowerCase();
}

function filterDetailForCategory(
  detail: AchievementDetailMap,
  category: AchievementCategory
): AchievementDetailMap {
  const allowedKeys = new Set<string>(CATEGORY_META[category].detailFields.map((f) => f.key));
  if (category === 'honor') {
    allowedKeys.add('honor_scope');
  }
  const next: AchievementDetailMap = {};
  for (const [k, v] of Object.entries(detail)) {
    if (allowedKeys.has(k) && v && v.trim()) {
      next[k] = v;
    }
  }
  return next;
}

export function AchievementFormDrawer({
  open,
  editing,
  template,
  presetCategory,
  onClose,
}: AchievementFormDrawerProps) {
  const {
    members,
    achievements,
    activeMember,
    saveAchievementDetailed,
    saveMember,
    uploadAttachment,
    deleteAttachment,
    refreshData,
    pushToast,
    syncing,
  } = useArchive();

  const uid = useId();
  const headingId = `${uid}-heading`;
  const titleInputId = `${uid}-title`;
  const dateInputId = `${uid}-date`;
  const orgInputId = `${uid}-org`;
  const codeInputId = `${uid}-code`;
  const fundingInputId = `${uid}-funding`;
  const urlInputId = `${uid}-url`;
  const summaryInputId = `${uid}-summary`;
  const tagsInputId = `${uid}-tags`;
  const titleErrId = `${uid}-title-err`;
  const dateErrId = `${uid}-date-err`;
  const contribErrId = `${uid}-contrib-err`;

  const drawerRef = useRef<HTMLElement | null>(null);
  const titleInputRef = useRef<HTMLInputElement | null>(null);
  const dateInputRef = useRef<HTMLInputElement | null>(null);
  const contributorsBoxRef = useRef<HTMLDivElement | null>(null);
  const memberInputRef = useRef<HTMLInputElement | null>(null);
  const conflictBannerRef = useRef<HTMLDivElement | null>(null);

  useDialogA11y(drawerRef, open);

  const [category, setCategory] = useState<AchievementCategory>('paper');
  const [title, setTitle] = useState('');
  const [date, setDate] = useState('');
  const [level, setLevel] = useState('');
  const [organization, setOrganization] = useState('');
  const [code, setCode] = useState('');
  const [status, setStatus] = useState('');
  const [funding, setFunding] = useState('0');
  const [summary, setSummary] = useState('');
  const [url, setUrl] = useState('');
  const [tags, setTags] = useState<string[]>([]);
  const [tagInput, setTagInput] = useState('');
  const [tagError, setTagError] = useState<string | null>(null);
  const [detail, setDetail] = useState<AchievementDetailMap>({});
  const [attachments, setAttachments] = useState<AchievementAttachment[]>([]);
  const [contributors, setContributors] = useState<Contributor[]>([]);

  // Category switch inline confirm (create mode)
  const [pendingCategorySwitch, setPendingCategorySwitch] = useState<AchievementCategory | null>(
    null
  );

  // Quick-create member
  const [showQuickMember, setShowQuickMember] = useState(false);
  const [quickMemberName, setQuickMemberName] = useState('');
  const [quickMemberTitle, setQuickMemberTitle] = useState('');

  // Batch paste authors
  const [showBatchPaste, setShowBatchPaste] = useState(false);
  const [batchPasteText, setBatchPasteText] = useState('');

  // Instant-search contributor picker state
  const [memberQuery, setMemberQuery] = useState('');
  const [memberPickerOpen, setMemberPickerOpen] = useState(false);
  const [memberPickerIdx, setMemberPickerIdx] = useState(0);
  const memberPickerRef = useRef<HTMLDivElement | null>(null);

  // Contributor drag-and-drop reorder state
  const [draggedContribIdx, setDraggedContribIdx] = useState<number | null>(null);
  const [dragOverContribIdx, setDragOverContribIdx] = useState<number | null>(null);

  // Attachments upload state
  const [dragActive, setDragActive] = useState(false);
  const [uploadQueue, setUploadQueue] = useState<UploadQueueItem[]>([]);
  const [attachmentNotice, setAttachmentNotice] = useState<string | null>(null);

  // Validation, conflict & duplicate state
  const [formError, setFormError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [conflictError, setConflictError] = useState<string | null>(null);
  const [refreshingConflict, setRefreshingConflict] = useState(false);
  const [duplicateCandidates, setDuplicateCandidates] = useState<DuplicateCandidate[]>([]);
  const [duplicateAcknowledged, setDuplicateAcknowledged] = useState(false);

  // DOI lookup state
  const [doiLoading, setDoiLoading] = useState(false);
  const [doiError, setDoiError] = useState<string | null>(null);
  const [doiResult, setDoiResult] = useState<DoiWork | null>(null);
  const [doiSummary, setDoiSummary] = useState<string | null>(null);
  const [doiHasSkippedFields, setDoiHasSkippedFields] = useState(false);
  const doiAbortRef = useRef<AbortController | null>(null);

  const [isDirty, setIsDirty] = useState(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  // Track newly uploaded attachment IDs during this drawer session so we clean up uncommitted files on cancel
  const newlyStagedIdsRef = useRef<Set<string>>(new Set());
  // Guard initialization so inline member creation (`members` update) never wipes unsaved form draft
  const initSessionRef = useRef<string | null>(null);
  // Reload form from refreshed achievement after conflict refresh
  const reloadAfterRefreshRef = useRef<string | null>(null);

  const uploadingFiles = uploadQueue.some((item) => item.status === 'uploading');

  const hydrateFromAchievement = (ach: Achievement) => {
    setCategory(ach.category);
    setTitle(ach.title);
    setDate(ach.date);
    setLevel(ach.level);
    setOrganization(ach.organization);
    setCode(ach.code);
    setStatus(ach.status);
    setFunding(String(ach.funding || 0));
    setSummary(ach.summary);
    setUrl(ach.url);
    setTags([...(ach.tags || [])]);
    setTagInput('');
    setTagError(null);
    setDetail({ ...(ach.detail || {}) });
    setAttachments([...(ach.attachments || [])]);
    setContributors(ach.contributors.map((c, idx) => ({ ...c, rank: idx + 1 })));
  };

  useEffect(() => {
    if (!open) {
      initSessionRef.current = null;
      reloadAfterRefreshRef.current = null;
      doiAbortRef.current?.abort();
      doiAbortRef.current = null;
      return;
    }

    const sessionKey = editing
      ? `edit:${editing.id}`
      : template
        ? `tpl:${template.id}`
        : `create:${presetCategory || 'paper'}`;
    if (initSessionRef.current === sessionKey) {
      return;
    }
    initSessionRef.current = sessionKey;

    setFormError(null);
    setFieldErrors({});
    setConflictError(null);
    setDuplicateCandidates([]);
    setDuplicateAcknowledged(false);
    setPendingCategorySwitch(null);
    setShowQuickMember(false);
    setQuickMemberName('');
    setQuickMemberTitle('');
    setShowBatchPaste(false);
    setBatchPasteText('');
    setMemberQuery('');
    setMemberPickerOpen(false);
    setMemberPickerIdx(0);
    setDraggedContribIdx(null);
    setDragOverContribIdx(null);
    setDragActive(false);
    setUploadQueue([]);
    setAttachmentNotice(null);
    setDoiLoading(false);
    setDoiError(null);
    setDoiResult(null);
    setDoiSummary(null);
    setDoiHasSkippedFields(false);
    setIsDirty(false);
    setConfirmDiscard(false);
    newlyStagedIdsRef.current.clear();

    if (editing) {
      hydrateFromAchievement(editing);
    } else if (template) {
      const nextDetail: AchievementDetailMap = { ...(template.detail || {}) };
      delete nextDetail.apply_no;
      delete nextDetail.volume_issue;
      if (!isCollectiveHonor(template)) {
        delete nextDetail.rank;
      }
      setCategory(template.category);
      setTitle('');
      setDate(getCurrentYearMonth());
      setLevel(template.level);
      setOrganization(template.organization);
      setCode('');
      setStatus(template.status);
      setFunding(String(template.funding || 0));
      setSummary('');
      setUrl('');
      setTags([...(template.tags || [])]);
      setTagInput('');
      setTagError(null);
      setDetail(nextDetail);
      setAttachments([]);
      setContributors(
        template.contributors.map((c, idx) => ({
          ...c,
          rank: idx + 1,
        }))
      );
    } else {
      const cat = presetCategory || 'paper';
      setCategory(cat);
      setTitle('');
      setDate(getCurrentYearMonth());
      setLevel('');
      setOrganization('');
      setCode('');
      setStatus(CATEGORY_META[cat].statusOptions[0]);
      setFunding('0');
      setSummary('');
      setUrl('');
      setTags([]);
      setTagInput('');
      setTagError(null);
      setDetail({});
      setAttachments([]);

      const initialMember = activeMember || members[0] || null;
      if (initialMember) {
        setContributors([
          {
            memberId: initialMember.id,
            name: initialMember.name,
            role: CATEGORY_META[cat].rolePresets[0],
            rank: 1,
            isCorresponding: false,
          },
        ]);
      } else {
        setContributors([]);
      }
    }
  }, [open, editing, template, presetCategory, activeMember, members]);

  // If user clicked "刷新最新数据" after a conflict, re-hydrate from refreshed achievements
  useEffect(() => {
    const targetId = reloadAfterRefreshRef.current;
    if (!open || !targetId) return;
    const fresh = achievements.find((a) => a.id === targetId);
    if (fresh) {
      reloadAfterRefreshRef.current = null;
      hydrateFromAchievement(fresh);
      setConflictError(null);
      setFormError(null);
      setFieldErrors({});
      setIsDirty(false);
      setConfirmDiscard(false);
    }
  }, [achievements, open]);

  // Warn before page unload when form is open and dirty
  useEffect(() => {
    if (!open || (!isDirty && newlyStagedIdsRef.current.size === 0)) return;
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, [open, isDirty]);

  useEffect(() => {
    if (!memberPickerOpen) return;
    const handleOutside = (e: MouseEvent) => {
      if (memberPickerRef.current && !memberPickerRef.current.contains(e.target as Node)) {
        setMemberPickerOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    return () => document.removeEventListener('mousedown', handleOutside);
  }, [memberPickerOpen]);

  const handleCancelClose = () => {
    doiAbortRef.current?.abort();
    const uncommittedIds = Array.from(newlyStagedIdsRef.current);
    newlyStagedIdsRef.current.clear();
    setConfirmDiscard(false);
    setIsDirty(false);
    if (uncommittedIds.length > 0) {
      void Promise.allSettled(uncommittedIds.map((id) => deleteAttachment(id)));
    }
    onClose();
  };

  const requestClose = () => {
    if (isDirty || newlyStagedIdsRef.current.size > 0) {
      setConfirmDiscard(true);
      return;
    }
    handleCancelClose();
  };

  // Precompute member collaboration frequency so frequent teammates appear first in instant picker
  const memberCountMap = useMemo(() => {
    const map = new Map<string, number>();
    for (const a of achievements) {
      for (const id of a.memberIds) {
        map.set(id, (map.get(id) || 0) + 1);
      }
    }
    return map;
  }, [achievements]);

  // Precompute existing tags across all achievements sorted by frequency
  const existingTagsSorted = useMemo(() => {
    const freq = new Map<string, number>();
    for (const a of achievements) {
      for (const t of a.tags || []) {
        const trimmed = t.trim();
        if (trimmed) freq.set(trimmed, (freq.get(trimmed) || 0) + 1);
      }
    }
    return Array.from(freq.entries())
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'zh-CN'))
      .map(([tag]) => tag);
  }, [achievements]);

  const tagSuggestions = useMemo(() => {
    const q = tagInput.trim().toLowerCase();
    const chosen = new Set(tags.map((t) => t.toLowerCase()));
    return existingTagsSorted
      .filter((t) => !chosen.has(t.toLowerCase()) && (!q || t.toLowerCase().includes(q)))
      .slice(0, 8);
  }, [existingTagsSorted, tags, tagInput]);

  // Batch paste authors preview
  const batchPastePreview = useMemo(() => {
    const names = splitAuthorNames(batchPasteText);
    if (names.length === 0) {
      return { items: [] as Array<{ member: MemberProfile | null; name: string }>, matched: 0, external: 0, skippedDuplicate: 0, skippedLimit: 0 };
    }
    const existingMemberIds = new Set(
      contributors.filter((c) => !isExternalContributor(c)).map((c) => c.memberId)
    );
    const existingNameKeys = new Set(
      contributors.map((c) => personNameKey(c.name)).filter(Boolean)
    );
    const items: Array<{ member: MemberProfile | null; name: string }> = [];
    let matched = 0;
    let external = 0;
    let skippedDuplicate = 0;
    let skippedLimit = 0;
    let slotsLeft = Math.max(0, BLUEPRINT_LIMITS.ACHIEVEMENT_CONTRIBUTORS_MAX - contributors.length);

    for (const rawName of names) {
      const m = findMemberByName(members, rawName) as MemberProfile | null;
      const key = personNameKey(m ? m.name : rawName);
      if (m && existingMemberIds.has(m.id)) {
        skippedDuplicate += 1;
        continue;
      }
      if (!m && key && existingNameKeys.has(key)) {
        skippedDuplicate += 1;
        continue;
      }
      if (slotsLeft <= 0) {
        skippedLimit += 1;
        continue;
      }
      slotsLeft -= 1;
      if (m) {
        existingMemberIds.add(m.id);
        const mk = personNameKey(m.name);
        if (mk) existingNameKeys.add(mk);
        matched += 1;
        items.push({ member: m, name: m.name });
      } else {
        if (key) existingNameKeys.add(key);
        external += 1;
        items.push({ member: null, name: rawName });
      }
    }
    return { items, matched, external, skippedDuplicate, skippedLimit };
  }, [batchPasteText, contributors, members]);

  // Ref-backed submit trigger for keyboard shortcuts (Ctrl/Cmd+Enter, Ctrl/Cmd+S)
  const submitTriggerRef = useRef<() => void>(() => {});

  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      if ((e.ctrlKey || e.metaKey) && (e.key === 'Enter' || e.key.toLowerCase() === 's')) {
        e.preventDefault();
        if (!syncing && !uploadingFiles) {
          submitTriggerRef.current();
        }
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        if (memberPickerOpen) {
          setMemberPickerOpen(false);
          return;
        }
        if (pendingCategorySwitch) {
          setPendingCategorySwitch(null);
          return;
        }
        if (isDirty || newlyStagedIdsRef.current.size > 0) {
          setConfirmDiscard(true);
        } else {
          handleCancelClose();
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  });

  if (!open) return null;

  const meta = CATEGORY_META[category];

  const markDirty = () => {
    setIsDirty(true);
    if (confirmDiscard) setConfirmDiscard(false);
  };

  const nonEmptyDetailCount = Object.values(detail).filter((v) => v && v.trim()).length;

  const applyCategorySwitch = (nextCat: AchievementCategory) => {
    markDirty();
    const prevMeta = CATEGORY_META[category];
    const nextMeta = CATEGORY_META[nextCat];
    setCategory(nextCat);
    setPendingCategorySwitch(null);

    if (!nextMeta.hasLevel) {
      setLevel('');
    } else if (
      level &&
      prevMeta.levelOptions.includes(level) &&
      !nextMeta.levelOptions.includes(level)
    ) {
      setLevel('');
    }

    if (!editing) {
      setStatus(nextMeta.statusOptions[0]);
      setDetail({});
      if (contributors.length === 1) {
        setContributors([
          {
            ...contributors[0],
            role: nextMeta.rolePresets[0],
          },
        ]);
      }
    }
  };

  const handleCategorySwitch = (nextCat: AchievementCategory) => {
    if (nextCat === category) return;
    if (!editing && nonEmptyDetailCount > 0) {
      setPendingCategorySwitch(nextCat);
      return;
    }
    applyCategorySwitch(nextCat);
  };

  const updateDetailField = (key: keyof AchievementDetailMap, value: string) => {
    markDirty();
    setDetail((prev) => {
      const next = { ...prev };
      if (!value.trim()) {
        delete next[key];
      } else {
        next[key] = value;
      }
      return next;
    });
  };

  const isCollective =
    category === 'honor' &&
    (detail.honor_scope === '集体' ||
      Boolean(detail.collective_name) ||
      (editing ? isCollectiveHonor(editing) && detail.honor_scope !== '个人' : false));

  const handleToggleHonorScope = (collectiveMode: boolean) => {
    markDirty();
    setDetail((prev) => {
      const next = { ...prev };
      if (collectiveMode) {
        next.honor_scope = '集体';
        delete next.rank;
      } else {
        delete next.honor_scope;
        delete next.collective_name;
      }
      return next;
    });
    if (collectiveMode) {
      setContributors((prev) =>
        prev.map((c) => ({
          ...c,
          role: /集体负责人|集体成员/.test(c.role) ? c.role : '集体成员',
        }))
      );
    } else if (contributors.length === 1 && /集体/.test(contributors[0].role)) {
      setContributors([{ ...contributors[0], role: CATEGORY_META.honor.rolePresets[0] }]);
    }
  };

  const defaultRoleForIndex = (rank1Based: number): string => {
    if (isCollective) return '集体成员';
    return meta.rolePresets[Math.min(rank1Based - 1, meta.rolePresets.length - 1)] || '参与人';
  };

  const checkContributorLimit = (): boolean => {
    if (contributors.length >= BLUEPRINT_LIMITS.ACHIEVEMENT_CONTRIBUTORS_MAX) {
      pushToast(
        `单条成果最多记录 ${BLUEPRINT_LIMITS.ACHIEVEMENT_CONTRIBUTORS_MAX} 位完成人`,
        'error'
      );
      return false;
    }
    return true;
  };

  const appendMemberContributor = (member: MemberProfile) => {
    if (contributors.some((c) => c.memberId === member.id)) {
      pushToast(`成员「${member.name}」已在完成人列表中`, 'info');
      return;
    }
    if (!checkContributorLimit()) return;
    markDirty();
    setFieldErrors((prev) => (prev.contributors ? { ...prev, contributors: undefined } : prev));
    const nextRank = contributors.length + 1;
    setContributors((prev) => [
      ...prev,
      {
        memberId: member.id,
        name: member.name,
        role: defaultRoleForIndex(nextRank),
        rank: nextRank,
        isCorresponding: false,
      },
    ]);
    setMemberQuery('');
    setMemberPickerIdx(0);
  };

  const appendExternalContributor = (rawName: string) => {
    const cleanName = rawName.trim().slice(0, BLUEPRINT_LIMITS.MEMBER_NAME_MAX);
    if (!cleanName) return;
    const key = personNameKey(cleanName);
    if (key && contributors.some((c) => personNameKey(c.name) === key)) {
      pushToast(`「${cleanName}」已在完成人列表中`, 'info');
      return;
    }
    if (!checkContributorLimit()) return;
    markDirty();
    const nextRank = contributors.length + 1;
    setContributors((prev) => [
      ...prev,
      {
        memberId: '',
        name: cleanName,
        role: defaultRoleForIndex(nextRank),
        rank: nextRank,
        isCorresponding: false,
      },
    ]);
    setMemberQuery('');
    setMemberPickerIdx(0);
    setMemberPickerOpen(false);
  };

  const handleApplyBatchPaste = () => {
    if (batchPastePreview.items.length === 0) return;
    markDirty();
    const startRank = contributors.length;
    const additions: Contributor[] = batchPastePreview.items.map((item, i) => ({
      memberId: item.member ? item.member.id : '',
      name: item.name,
      role: defaultRoleForIndex(startRank + i + 1),
      rank: startRank + i + 1,
      isCorresponding: false,
    }));
    setContributors((prev) => [...prev, ...additions]);
    if (batchPastePreview.matched > 0) {
      setFieldErrors((prev) => (prev.contributors ? { ...prev, contributors: undefined } : prev));
    }
    if (batchPastePreview.skippedLimit > 0) {
      pushToast(
        `已达到 ${BLUEPRINT_LIMITS.ACHIEVEMENT_CONTRIBUTORS_MAX} 人上限，跳过 ${batchPastePreview.skippedLimit} 人`,
        'info'
      );
    }
    setBatchPasteText('');
    setShowBatchPaste(false);
  };

  const handleBatchAddCoreMembers = () => {
    const existingIds = new Set(contributors.map((c) => c.memberId).filter(Boolean));
    const preferredAffil = activeMember?.affiliation?.trim();
    const candidates = preferredAffil
      ? members.filter((m) => m.affiliation?.trim() === preferredAffil)
      : members;
    const pool = [...(candidates.length >= 3 ? candidates : members)]
      .sort((a, b) => (memberCountMap.get(b.id) || 0) - (memberCountMap.get(a.id) || 0))
      .slice(0, 8);
    const additions: Contributor[] = [];
    let rankCounter = contributors.length;
    let hitLimit = false;
    for (const m of pool) {
      if (existingIds.has(m.id)) continue;
      if (rankCounter >= BLUEPRINT_LIMITS.ACHIEVEMENT_CONTRIBUTORS_MAX) {
        hitLimit = true;
        break;
      }
      rankCounter += 1;
      existingIds.add(m.id);
      additions.push({
        memberId: m.id,
        name: m.name,
        role: '集体成员',
        rank: rankCounter,
        isCorresponding: false,
      });
    }
    if (additions.length > 0) {
      markDirty();
      setFieldErrors((prev) => (prev.contributors ? { ...prev, contributors: undefined } : prev));
      setContributors((prev) => [...prev, ...additions]);
    }
    if (hitLimit) {
      pushToast(
        `单条成果最多记录 ${BLUEPRINT_LIMITS.ACHIEVEMENT_CONTRIBUTORS_MAX} 位完成人`,
        'error'
      );
    }
  };

  const handleQuickCreateMember = async (directName?: string) => {
    const targetName = (directName ?? quickMemberName).trim();
    if (!targetName) return;
    if (!checkContributorLimit()) return;
    const created = await saveMember({
      name: targetName,
      title: directName ? '' : quickMemberTitle.trim(),
    });
    if (created) {
      appendMemberContributor(created);
      setQuickMemberName('');
      setQuickMemberTitle('');
      setShowQuickMember(false);
      setMemberQuery('');
      setMemberPickerOpen(false);
    }
  };

  const reorderContributors = (fromIdx: number, toIdx: number) => {
    if (fromIdx === toIdx || fromIdx < 0 || toIdx < 0) return;
    if (fromIdx >= contributors.length || toIdx >= contributors.length) return;
    markDirty();
    setContributors((prev) => {
      const next = [...prev];
      const [moved] = next.splice(fromIdx, 1);
      next.splice(toIdx, 0, moved);
      return next.map((c, i) => ({ ...c, rank: i + 1 }));
    });
  };

  const moveContributor = (idx: number, dir: -1 | 1) => {
    reorderContributors(idx, idx + dir);
  };

  const updateContributor = (idx: number, patch: Partial<Contributor>) => {
    markDirty();
    setContributors((prev) => prev.map((c, i) => (i === idx ? { ...c, ...patch } : c)));
  };

  const convertContributorToExternal = (idx: number) => {
    markDirty();
    setContributors((prev) => prev.map((c, i) => (i === idx ? { ...c, memberId: '' } : c)));
  };

  const linkExternalToMember = (idx: number, memberId: string) => {
    if (!memberId) return;
    const target = members.find((m) => m.id === memberId);
    if (!target) return;
    if (contributors.some((c, i) => i !== idx && c.memberId === target.id)) {
      pushToast(`成员「${target.name}」已在完成人列表中`, 'info');
      return;
    }
    markDirty();
    setFieldErrors((prev) => (prev.contributors ? { ...prev, contributors: undefined } : prev));
    setContributors((prev) =>
      prev.map((c, i) => (i === idx ? { ...c, memberId: target.id, name: target.name } : c))
    );
  };

  const removeContributor = (idx: number) => {
    markDirty();
    setContributors((prev) =>
      prev.filter((_, i) => i !== idx).map((c, i) => ({ ...c, rank: i + 1 }))
    );
  };

  // Duplicate check helper
  const runDuplicateCheck = (overrides?: {
    title?: string;
    code?: string;
    category?: AchievementCategory;
    date?: string;
  }): DuplicateCandidate[] => {
    const checkTitle = overrides?.title ?? title;
    const checkCode = overrides?.code ?? code;
    const checkCat = overrides?.category ?? category;
    const checkDate = overrides?.date ?? date;
    if (!checkTitle.trim() && !checkCode.trim()) {
      setDuplicateCandidates([]);
      return [];
    }
    const candidates = findDuplicateCandidates(
      {
        category: checkCat,
        title: checkTitle,
        code: checkCode,
        date: checkDate,
        detail,
      },
      achievements,
      editing?.id
    );
    setDuplicateCandidates(candidates);
    return candidates;
  };

  // DOI lookup & apply
  const applyDoiWork = (work: DoiWork, overwrite: boolean) => {
    const filled: string[] = [];
    let skipped = false;

    const cleanDoi = work.doi;
    if (cleanDoi && code.trim() !== cleanDoi) {
      setCode(cleanDoi);
    }

    if (work.title) {
      if (overwrite || !title.trim()) {
        setTitle(work.title);
        setFieldErrors((prev) => (prev.title ? { ...prev, title: undefined } : prev));
        filled.push('标题');
      } else if (title.trim() !== work.title) {
        skipped = true;
      }
    }

    if (work.containerTitle) {
      if (overwrite || !organization.trim()) {
        setOrganization(work.containerTitle);
        filled.push('期刊/会议');
      } else if (organization.trim() !== work.containerTitle) {
        skipped = true;
      }
    }

    if (work.date) {
      if (overwrite || !date.trim()) {
        setDate(work.date);
        setFieldErrors((prev) => (prev.date ? { ...prev, date: undefined } : prev));
        filled.push('日期');
      } else if (date.trim() !== work.date) {
        skipped = true;
      }
    }

    const nextUrl = work.url || doiUrl(work.doi);
    if (nextUrl) {
      if (overwrite || !url.trim()) {
        setUrl(nextUrl);
        filled.push('原文链接');
      } else if (url.trim() !== nextUrl) {
        skipped = true;
      }
    }

    const detailPatch: AchievementDetailMap = { ...detail };
    let detailChanged = false;
    const applyDetail = (key: string, val: string, label: string) => {
      if (!val) return;
      if (overwrite || !detailPatch[key]?.trim()) {
        detailPatch[key] = val;
        detailChanged = true;
        filled.push(label);
      } else if (detailPatch[key].trim() !== val) {
        skipped = true;
      }
    };
    applyDetail('volume_issue', work.volumeIssue, '卷期页码');
    applyDetail('issn', work.issn, 'ISSN');
    applyDetail('paper_type', work.paperType, '论文类型');
    if (detailChanged) {
      setDetail(detailPatch);
    }

    if (work.authors.length > 0) {
      if (overwrite || contributors.length === 0) {
        const mapped: Contributor[] = [];
        const seenIds = new Set<string>();
        const seenNames = new Set<string>();
        for (const rawAuthor of work.authors) {
          if (mapped.length >= BLUEPRINT_LIMITS.ACHIEVEMENT_CONTRIBUTORS_MAX) break;
          const m = findMemberByName(members, rawAuthor) as MemberProfile | null;
          const nameKey = personNameKey(m ? m.name : rawAuthor);
          if (m && seenIds.has(m.id)) continue;
          if (!m && nameKey && seenNames.has(nameKey)) continue;
          if (m) seenIds.add(m.id);
          if (nameKey) seenNames.add(nameKey);
          const rank = mapped.length + 1;
          mapped.push({
            memberId: m ? m.id : '',
            name: m ? m.name : rawAuthor,
            role: defaultRoleForIndex(rank),
            rank,
            isCorresponding: false,
          });
        }
        if (mapped.length > 0) {
          const matchedCount = mapped.filter((c) => !isExternalContributor(c)).length;
          const extCount = mapped.length - matchedCount;
          setContributors(mapped);
          if (matchedCount > 0) {
            setFieldErrors((prev) =>
              prev.contributors ? { ...prev, contributors: undefined } : prev
            );
          }
          filled.push(`作者（关联 ${matchedCount} 成员，${extCount} 外部）`);
        }
      } else {
        skipped = true;
      }
    }

    if (filled.length > 0) {
      markDirty();
      setDoiSummary(`${overwrite ? '已覆盖补全' : '已补全'}：${filled.join('、')}`);
    } else {
      setDoiSummary('所有可补全字段均已有值，未覆盖。');
    }
    setDoiHasSkippedFields(skipped && !overwrite);

    // Re-check duplicates with newly filled title/code
    runDuplicateCheck({
      title: work.title && (overwrite || !title.trim()) ? work.title : title,
      code: cleanDoi || code,
      date: work.date && (overwrite || !date.trim()) ? work.date : date,
    });
  };

  const handleLookupDoi = async () => {
    if (doiLoading) return;
    doiAbortRef.current?.abort();
    const controller = new AbortController();
    doiAbortRef.current = controller;
    setDoiLoading(true);
    setDoiError(null);
    setDoiSummary(null);
    setDoiHasSkippedFields(false);
    try {
      const work = await lookupDoi(code, { signal: controller.signal });
      setDoiResult(work);
      applyDoiWork(work, false);
    } catch (err) {
      if (err instanceof DoiLookupError && err.kind === 'aborted') return;
      setDoiError(err instanceof Error ? err.message : 'DOI 查询失败，请手动填写');
    } finally {
      setDoiLoading(false);
    }
  };

  // Tags chip handlers
  const addTagsFromString = (raw: string) => {
    const pieces = raw
      .split(/[,，、;；\n]/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (pieces.length === 0) return;

    const existingLower = new Set(tags.map((t) => t.toLowerCase()));
    const next = [...tags];
    let hitLimit = false;
    let added = false;

    for (const piece of pieces) {
      const cleaned = piece.slice(0, 40);
      if (!cleaned || existingLower.has(cleaned.toLowerCase())) continue;
      if (next.length >= BLUEPRINT_LIMITS.ACHIEVEMENT_TAGS_MAX) {
        hitLimit = true;
        break;
      }
      existingLower.add(cleaned.toLowerCase());
      next.push(cleaned);
      added = true;
    }

    if (added) {
      markDirty();
      setTags(next);
    }
    if (hitLimit) {
      setTagError(`最多添加 ${BLUEPRINT_LIMITS.ACHIEVEMENT_TAGS_MAX} 个标签`);
    } else {
      setTagError(null);
      setTagInput('');
    }
  };

  const removeTagAt = (idx: number) => {
    markDirty();
    setTags((prev) => prev.filter((_, i) => i !== idx));
    setTagError(null);
  };

  // Attachment upload with pre-checks, progress bar, and retry
  const uploadSingleQueueItem = async (itemId: string, file: File) => {
    setUploadQueue((prev) =>
      prev.map((q) =>
        q.id === itemId ? { ...q, status: 'uploading', progress: 0, error: undefined } : q
      )
    );
    const autoLabel = inferAttachmentLabel(file.name, category);
    const att = await uploadAttachment(file, autoLabel, undefined, (fraction) => {
      setUploadQueue((prev) =>
        prev.map((q) => (q.id === itemId ? { ...q, progress: Math.max(0, Math.min(1, fraction)) } : q))
      );
    });
    if (att) {
      newlyStagedIdsRef.current.add(att.id);
      markDirty();
      setAttachments((prev) => [...prev, att]);
      setUploadQueue((prev) => prev.filter((q) => q.id !== itemId));
    } else {
      setUploadQueue((prev) =>
        prev.map((q) =>
          q.id === itemId ? { ...q, status: 'error', error: '上传失败，请检查网络或文件后重试' } : q
        )
      );
    }
  };

  const handleFilesSelected = async (fileList: FileList | File[]) => {
    const files = Array.from(fileList);
    if (files.length === 0) return;

    const notices: string[] = [];
    const validFiles: File[] = [];

    for (const file of files) {
      const ext = getFileExtension(file.name);
      if (!ext || !ALLOWED_ATTACHMENT_EXTS.has(ext)) {
        notices.push(`「${file.name}」格式不支持（仅支持 PDF、图片、Office 文档及 ZIP）`);
        continue;
      }
      if (file.size > BLUEPRINT_LIMITS.ATTACHMENT_SIZE_MAX) {
        notices.push(`「${file.name}」超过 25MB 限制（${formatBytes(file.size)}）`);
        continue;
      }
      validFiles.push(file);
    }

    const inFlightCount = uploadQueue.filter((q) => q.status === 'uploading').length;
    const remainingSlots = Math.max(
      0,
      BLUEPRINT_LIMITS.ACHIEVEMENT_ATTACHMENTS_MAX - attachments.length - inFlightCount
    );

    let toUpload = validFiles;
    if (validFiles.length > remainingSlots) {
      const skipped = validFiles.slice(remainingSlots);
      toUpload = validFiles.slice(0, remainingSlots);
      notices.push(
        `超出 ${BLUEPRINT_LIMITS.ACHIEVEMENT_ATTACHMENTS_MAX} 份上限，已跳过：${skipped
          .map((f) => f.name)
          .join('、')}`
      );
    }

    setAttachmentNotice(notices.length > 0 ? notices.join('；') : null);

    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
    if (toUpload.length === 0) return;

    const newItems: UploadQueueItem[] = toUpload.map((file, i) => ({
      id: `up_${Date.now()}_${i}_${Math.random().toString(36).slice(2, 7)}`,
      file,
      name: file.name,
      progress: 0,
      status: 'uploading',
    }));
    setUploadQueue((prev) => [...prev, ...newItems]);

    for (const item of newItems) {
      await uploadSingleQueueItem(item.id, item.file);
    }
  };

  const handleUpdateAttachmentRowLabel = (attId: string, nextLabel: string) => {
    markDirty();
    setAttachments((prev) =>
      prev.map((att) => (att.id === attId ? { ...att, label: nextLabel } : att))
    );
  };

  const handleRemoveAttachmentRow = async (attId: string) => {
    markDirty();
    setAttachments((prev) => prev.filter((att) => att.id !== attId));
    if (newlyStagedIdsRef.current.has(attId)) {
      newlyStagedIdsRef.current.delete(attId);
      await deleteAttachment(attId);
    }
  };

  const handleDateBlur = () => {
    const trimmed = date.trim();
    if (!trimmed) {
      setFieldErrors((prev) => ({
        ...prev,
        date: `请填写${meta.dateLabel}`,
      }));
      return;
    }
    const parsed = parseFlexibleDate(trimmed);
    if (!parsed.valid) {
      setFieldErrors((prev) => ({
        ...prev,
        date: `无效的${meta.dateLabel}（如 2025、2025-06 或 2025-06-01）`,
      }));
      return;
    }
    if (parsed.date !== date) {
      setDate(parsed.date);
    }
    setFieldErrors((prev) => (prev.date ? { ...prev, date: undefined } : prev));
  };

  const focusFirstInvalid = (errors: FieldErrors) => {
    if (errors.title) {
      titleInputRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      titleInputRef.current?.focus();
    } else if (errors.contributors) {
      contributorsBoxRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      memberInputRef.current?.focus();
    } else if (errors.date) {
      dateInputRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      dateInputRef.current?.focus();
    }
  };

  const hasInternalMember = contributors.some((c) => !isExternalContributor(c));

  const performSave = async (bypassDuplicatePrompt = false) => {
    setFormError(null);
    setConflictError(null);

    const nextFieldErrors: FieldErrors = {};
    if (!title.trim()) {
      nextFieldErrors.title = '请填写成果标题';
    }
    if (!hasInternalMember) {
      nextFieldErrors.contributors = '至少需要一位档案成员；外部作者只记录署名';
    }
    const parsedDate = parseFlexibleDate(date);
    if (!parsedDate.valid) {
      nextFieldErrors.date = `请填写有效的${meta.dateLabel}（如 2025、2025-06 或 2025-06-01）`;
    } else if (parsedDate.date !== date) {
      setDate(parsedDate.date);
    }

    if (Object.keys(nextFieldErrors).length > 0) {
      setFieldErrors(nextFieldErrors);
      setFormError('请先修正标红的必填项后再保存');
      focusFirstInvalid(nextFieldErrors);
      return;
    }
    setFieldErrors({});

    // Check if there is un-committed tag text in input
    let finalTags = [...tags];
    if (tagInput.trim()) {
      const extra = tagInput
        .split(/[,，、;；]/)
        .map((s) => s.trim())
        .filter(Boolean);
      const existingLower = new Set(finalTags.map((t) => t.toLowerCase()));
      for (const piece of extra) {
        if (existingLower.has(piece.toLowerCase())) continue;
        if (finalTags.length >= BLUEPRINT_LIMITS.ACHIEVEMENT_TAGS_MAX) {
          setTagError(`最多添加 ${BLUEPRINT_LIMITS.ACHIEVEMENT_TAGS_MAX} 个标签`);
          setFormError(`标签数量超过上限（最多 ${BLUEPRINT_LIMITS.ACHIEVEMENT_TAGS_MAX} 个）`);
          return;
        }
        existingLower.add(piece.toLowerCase());
        finalTags.push(piece);
      }
      setTags(finalTags);
      setTagInput('');
    }

    // Duplicate detection before save (non-blocking: warn once, allow "仍然保存")
    if (!bypassDuplicatePrompt && !duplicateAcknowledged) {
      const dups = runDuplicateCheck({ date: parsedDate.valid ? parsedDate.date : date });
      if (dups.length > 0) {
        setDuplicateAcknowledged(true);
        setFormError(`发现 ${dups.length} 条疑似重复记录，请确认后点击「仍然保存」`);
        return;
      }
    }

    const sanitizedDetail = editing ? filterDetailForCategory(detail, category) : detail;
    const result = await saveAchievementDetailed(
      {
        category,
        title,
        date: parsedDate.valid ? parsedDate.date : date,
        level: meta.hasLevel ? level : '',
        organization,
        code,
        status,
        funding: category === 'project' ? Number(funding || 0) : 0,
        summary,
        url,
        tags: finalTags,
        detail: sanitizedDetail,
        attachments,
        contributors: contributors.map((c, idx) => ({ ...c, rank: idx + 1 })),
        ...(editing ? { updatedAt: editing.updatedAt } : {}),
      },
      editing?.id
    );

    if (result.ok) {
      newlyStagedIdsRef.current.clear();
      setIsDirty(false);
      setConfirmDiscard(false);
      onClose();
      return;
    }

    if (result.code === 'CONFLICT') {
      setConflictError(
        result.error ||
          '此成果在您编辑期间已被他人修改。刷新将丢失当前未保存的修改，建议先复制您改动的内容后再刷新。'
      );
      window.requestAnimationFrame(() => {
        conflictBannerRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      });
      return;
    }

    setFormError(result.error || '保存失败，请检查表单内容');
  };

  submitTriggerRef.current = () => {
    void performSave(false);
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void performSave(false);
  };

  const handleRefreshAfterConflict = async () => {
    if (!editing) {
      setRefreshingConflict(true);
      try {
        await refreshData();
        setConflictError(null);
      } finally {
        setRefreshingConflict(false);
      }
      return;
    }
    setRefreshingConflict(true);
    reloadAfterRefreshRef.current = editing.id;
    try {
      await refreshData();
    } finally {
      setRefreshingConflict(false);
    }
  };

  // Member picker candidates: matching members (name / aliases / title / affiliation) first,
  // followed by external author & quick-create options when no member matches.
  const availableMembersToAdd = members
    .filter((m) => !contributors.some((c) => c.memberId === m.id))
    .sort((a, b) => (memberCountMap.get(b.id) || 0) - (memberCountMap.get(a.id) || 0));

  const trimmedMemberQuery = memberQuery.trim();
  const queryKey = personNameKey(trimmedMemberQuery);
  const queryLower = trimmedMemberQuery.toLowerCase();

  const filteredAvailableMembers = trimmedMemberQuery
    ? availableMembersToAdd
        .filter((m) => {
          if (queryKey && memberNameKeys(m).some((k) => k.includes(queryKey))) return true;
          const hay = `${m.name} ${(m.aliases || []).join(' ')} ${m.title} ${m.affiliation}`.toLowerCase();
          return hay.includes(queryLower);
        })
        .sort((a, b) => {
          const aExact = queryKey && memberNameKeys(a).includes(queryKey) ? 1 : 0;
          const bExact = queryKey && memberNameKeys(b).includes(queryKey) ? 1 : 0;
          if (aExact !== bExact) return bExact - aExact;
          return (memberCountMap.get(b.id) || 0) - (memberCountMap.get(a.id) || 0);
        })
    : availableMembersToAdd;

  const exactExistingMember = trimmedMemberQuery
    ? (findMemberByName(members, trimmedMemberQuery) as MemberProfile | null)
    : null;

  const pickerOptions: PickerOption[] = [
    ...filteredAvailableMembers.map((member) => ({ kind: 'member' as const, member })),
    ...(trimmedMemberQuery.length > 0 && !exactExistingMember
      ? [
          { kind: 'external' as const, name: trimmedMemberQuery },
          { kind: 'create' as const, name: trimmedMemberQuery },
        ]
      : []),
  ];

  const activePickerIdx =
    pickerOptions.length === 0 ? -1 : Math.min(Math.max(0, memberPickerIdx), pickerOptions.length - 1);

  const executePickerOption = (opt: PickerOption) => {
    if (opt.kind === 'member') {
      appendMemberContributor(opt.member);
    } else if (opt.kind === 'external') {
      appendExternalContributor(opt.name);
    } else {
      void handleQuickCreateMember(opt.name);
    }
  };

  const extractedDoi = category === 'paper' ? extractDoi(code) : null;
  const fieldErrorSummary =
    fieldErrors.title || fieldErrors.contributors || fieldErrors.date || formError;

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-[#1C1917]/35 backdrop-blur-[1px]"
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes('Files')) {
          e.preventDefault();
        }
      }}
      onDrop={(e) => {
        if (e.dataTransfer.types.includes('Files')) {
          e.preventDefault();
        }
      }}
    >
      <div className="absolute inset-0" onClick={requestClose} aria-hidden="true" />
      <aside
        ref={drawerRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={headingId}
        tabIndex={-1}
        className="relative z-10 w-full max-w-2xl bg-[#F8F6F1] border-l border-[#E2DDD3] h-full flex flex-col focus:outline-none"
      >
        <div className="h-14 shrink-0 bg-white border-b border-[#E2DDD3] px-6 lg:px-8 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <h2 id={headingId} className="font-editorial text-xl font-semibold text-[#1C1917]">
              {editing ? '编辑成果' : template ? '基于模板录入成果' : '录入成果'}
            </h2>
            {isDirty && (
              <span className="text-[11px] text-[#8C6239] bg-[#F8F6F1] border border-[#E2DDD3] px-2 py-0.5">
                未保存
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={requestClose}
            aria-label="关闭表单"
            className="p-1.5 text-[#57534E] hover:text-[#1C1917] cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Unsaved Changes Confirmation Banner */}
        {confirmDiscard && (
          <div className="shrink-0 bg-[#FFFBEB] border-b border-[#FDE68A] px-6 lg:px-8 py-2.5 flex flex-wrap items-center justify-between gap-3 text-xs">
            <span className="inline-flex items-center gap-1.5 text-[#92400E] font-medium">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              当前表单有未保存的修改，确定放弃并关闭吗？
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setConfirmDiscard(false)}
                className="h-7 px-3 inline-flex items-center bg-white border border-[#E2DDD3] text-[#1C1917] hover:bg-[#EFECE5] cursor-pointer"
              >
                继续编辑
              </button>
              <button
                type="button"
                onClick={handleCancelClose}
                className="h-7 px-3 inline-flex items-center bg-[#991B1B] text-white hover:bg-[#7F1D1D] cursor-pointer"
              >
                放弃并关闭
              </button>
            </div>
          </div>
        )}

        <form
          noValidate
          onSubmit={handleSubmit}
          onKeyDown={(e) => {
            // Block accidental plain Enter submission from inputs
            if (e.key === 'Enter' && !e.ctrlKey && !e.metaKey) {
              const target = e.target as HTMLElement | null;
              if (target && target.tagName === 'INPUT') {
                e.preventDefault();
              }
            }
          }}
          className="flex-1 min-h-0 flex flex-col"
        >
          <div className="flex-1 overflow-y-auto p-6 lg:p-8 space-y-5">
            {!editing && template && (
              <div className="bg-white border border-[#E2DDD3] px-4 py-2 text-xs text-[#57534E] flex items-center gap-2">
                <CopyPlus className="w-3.5 h-3.5 text-[#8C6239] shrink-0" />
                <span className="truncate">
                  模板：<strong className="text-[#1C1917] font-medium">{template.title}</strong>
                </span>
              </div>
            )}

            {/* Conflict Banner */}
            {conflictError && (
              <div
                ref={conflictBannerRef}
                role="alert"
                className="bg-[#FEF2F2] border border-[#DC2626] px-4 py-3 text-xs text-[#991B1B] space-y-2"
              >
                <div className="flex items-start gap-2">
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-[#DC2626]" />
                  <div className="space-y-1">
                    <p className="font-semibold">保存冲突：此成果已被他人修改</p>
                    <p className="text-[#7F1D1D] leading-relaxed">
                      {conflictError} 刷新将覆盖当前未保存的修改，建议先复制您改动的内容后再刷新。
                    </p>
                  </div>
                </div>
                <div className="flex items-center gap-2 pl-6">
                  <button
                    type="button"
                    disabled={refreshingConflict}
                    onClick={() => void handleRefreshAfterConflict()}
                    className="h-7 px-3 inline-flex items-center gap-1.5 bg-[#991B1B] text-white hover:bg-[#7F1D1D] cursor-pointer disabled:opacity-50"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${refreshingConflict ? 'animate-spin' : ''}`} />
                    {refreshingConflict ? '刷新中...' : '刷新最新数据（丢弃当前修改）'}
                  </button>
                </div>
              </div>
            )}

            {formError && !conflictError && (
              <div
                role="alert"
                className="bg-[#FEF2F2] border border-[#FECACA] px-4 py-2.5 text-xs text-[#991B1B]"
              >
                {formError}
              </div>
            )}

            {/* Non-blocking Duplicate Warning Panel */}
            {duplicateCandidates.length > 0 && (
              <div
                role="status"
                className="bg-[#FFFBEB] border border-[#F59E0B] px-4 py-3 text-xs space-y-2"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 font-semibold text-[#92400E]">
                    <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                    检测到 {duplicateCandidates.length} 条疑似重复记录
                  </span>
                  <button
                    type="button"
                    disabled={syncing || uploadingFiles}
                    onClick={() => void performSave(true)}
                    className="h-6 px-2.5 inline-flex items-center text-[11px] font-medium bg-[#92400E] text-white hover:bg-[#78350F] cursor-pointer disabled:opacity-50"
                  >
                    仍然保存
                  </button>
                </div>
                <ul className="space-y-1 text-[#78350F] border-t border-[#FDE68A] pt-2">
                  {duplicateCandidates.map((cand) => (
                    <li
                      key={cand.achievement.id}
                      className="flex items-baseline justify-between gap-2"
                    >
                      <span className="truncate font-medium text-[#1C1917]">
                        {cand.achievement.title}
                      </span>
                      <span className="shrink-0 text-[11px] text-[#92400E] tabular-num">
                        {cand.achievement.year || cand.achievement.date} · {cand.reason}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {/* Category */}
            <div className="space-y-1.5">
              <label className="block text-xs font-medium text-[#57534E]">类别</label>
              <div className="flex flex-wrap gap-1 p-1 bg-[#EFECE5]" role="tablist" aria-label="成果类别">
                {CATEGORY_ORDER.map((cat) => (
                  <button
                    key={cat}
                    type="button"
                    role="tab"
                    aria-selected={category === cat}
                    onClick={() => handleCategorySwitch(cat)}
                    className={`px-3 py-1.5 text-xs font-medium transition-colors cursor-pointer ${
                      category === cat
                        ? 'bg-white text-[#1C1917] shadow-xs'
                        : 'text-[#57534E] hover:text-[#1C1917]'
                    }`}
                  >
                    {CATEGORY_META[cat].label}
                  </button>
                ))}
              </div>

              {pendingCategorySwitch && (
                <div className="bg-[#FFFBEB] border border-[#FDE68A] px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="text-[#92400E]">
                    切换类别将清空 {nonEmptyDetailCount} 个补充字段，确定切换到「
                    {CATEGORY_META[pendingCategorySwitch].label}」吗？
                  </span>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => setPendingCategorySwitch(null)}
                      className="h-6 px-2.5 bg-white border border-[#E2DDD3] text-[#1C1917] hover:bg-[#EFECE5] cursor-pointer"
                    >
                      取消
                    </button>
                    <button
                      type="button"
                      onClick={() => applyCategorySwitch(pendingCategorySwitch)}
                      className="h-6 px-2.5 bg-[#92400E] text-white hover:bg-[#78350F] cursor-pointer"
                    >
                      确认切换
                    </button>
                  </div>
                </div>
              )}
            </div>

            {category === 'honor' && (
              <div className="space-y-1.5">
                <label className="block text-xs font-medium text-[#57534E]">归属方式</label>
                <div className="inline-flex gap-1 p-1 bg-[#EFECE5]">
                  <button
                    type="button"
                    aria-pressed={!isCollective}
                    onClick={() => handleToggleHonorScope(false)}
                    className={`px-3 py-1.5 text-xs font-medium transition-colors cursor-pointer ${
                      !isCollective
                        ? 'bg-white text-[#1C1917] shadow-xs'
                        : 'text-[#57534E] hover:text-[#1C1917]'
                    }`}
                  >
                    个人 / 署名
                  </button>
                  <button
                    type="button"
                    aria-pressed={isCollective}
                    onClick={() => handleToggleHonorScope(true)}
                    className={`px-3 py-1.5 text-xs font-medium transition-colors cursor-pointer ${
                      isCollective
                        ? 'bg-white text-[#1C1917] shadow-xs'
                        : 'text-[#57534E] hover:text-[#1C1917]'
                    }`}
                  >
                    集体荣誉
                  </button>
                </div>
              </div>
            )}

            {/* Title */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-xs">
                <label htmlFor={titleInputId} className="font-medium text-[#57534E]">
                  标题 *
                </label>
                <span className="tabular-num text-[#78716C]">
                  {title.length}/{BLUEPRINT_LIMITS.ACHIEVEMENT_TITLE_MAX}
                </span>
              </div>
              <input
                ref={titleInputRef}
                id={titleInputId}
                type="text"
                required
                data-autofocus={!editing ? '' : undefined}
                aria-invalid={Boolean(fieldErrors.title) || undefined}
                aria-describedby={fieldErrors.title ? titleErrId : undefined}
                maxLength={BLUEPRINT_LIMITS.ACHIEVEMENT_TITLE_MAX}
                value={title}
                onChange={(e) => {
                  markDirty();
                  setTitle(e.target.value);
                  setDuplicateAcknowledged(false);
                  if (fieldErrors.title) {
                    setFieldErrors((prev) => ({ ...prev, title: undefined }));
                  }
                }}
                onBlur={() => {
                  runDuplicateCheck();
                }}
                placeholder={meta.titlePlaceholder}
                className={`w-full h-10 px-3.5 text-sm bg-white border text-[#1C1917] focus:outline-none focus:border-[#1E3A5F] ${
                  fieldErrors.title ? 'border-[#B91C1C]' : 'border-[#E2DDD3]'
                }`}
              />
              {fieldErrors.title && (
                <p id={titleErrId} className="text-xs text-[#991B1B]">
                  {fieldErrors.title}
                </p>
              )}
            </div>

            {/* Contributors — Instant-Search Picker + External Authors + Batch Paste + DnD */}
            <div
              ref={contributorsBoxRef}
              aria-describedby={fieldErrors.contributors ? contribErrId : undefined}
              className={`bg-white border p-4 space-y-3 ${
                fieldErrors.contributors ? 'border-[#B91C1C]' : 'border-[#E2DDD3]'
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs font-semibold text-[#1C1917]">
                  {isCollective ? '在册集体成员 *' : '完成人 / 顺位 *'}{' '}
                  <span className="font-normal text-[#78716C] tabular-num">
                    ({contributors.length}/{BLUEPRINT_LIMITS.ACHIEVEMENT_CONTRIBUTORS_MAX})
                  </span>
                </p>
                <div className="flex flex-wrap items-center gap-3">
                  {isCollective && availableMembersToAdd.length > 0 && (
                    <button
                      type="button"
                      onClick={handleBatchAddCoreMembers}
                      className="text-xs font-medium text-[#8C6239] hover:underline whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      一键添加常用组员
                    </button>
                  )}
                  <button
                    type="button"
                    aria-expanded={showBatchPaste}
                    onClick={() => setShowBatchPaste((v) => !v)}
                    className="inline-flex items-center gap-1 text-xs font-medium text-[#57534E] hover:text-[#1E3A5F] hover:underline whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <Users className="w-3.5 h-3.5" />
                    批量粘贴作者
                  </button>
                  <button
                    type="button"
                    aria-expanded={showQuickMember}
                    onClick={() => setShowQuickMember((v) => !v)}
                    className="inline-flex items-center gap-1 text-xs font-medium text-[#1E3A5F] hover:underline whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <UserPlus className="w-3.5 h-3.5" />
                    新建成员
                  </button>
                </div>
              </div>

              {/* Batch Paste Authors Panel */}
              {showBatchPaste && (
                <div className="bg-[#F8F6F1] border border-[#E2DDD3] p-3 space-y-2">
                  <textarea
                    rows={2}
                    value={batchPasteText}
                    onChange={(e) => setBatchPasteText(e.target.value)}
                    placeholder="粘贴完整作者名单，支持逗号、顿号、分号或 and 分隔，如：张三, 李四、王五；Zhiyuan Lin and Qinghe Su"
                    className="w-full px-2.5 py-1.5 text-xs bg-white border border-[#E2DDD3] text-[#1C1917] focus:outline-none focus:border-[#1E3A5F]"
                  />
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <span className="text-[#57534E]">
                      {batchPasteText.trim() ? (
                        <>
                          将关联{' '}
                          <strong className="text-[#1E3A5F]">{batchPastePreview.matched}</strong>{' '}
                          位成员，新增{' '}
                          <strong className="text-[#78716C]">{batchPastePreview.external}</strong>{' '}
                          位外部作者
                          {batchPastePreview.skippedDuplicate > 0 &&
                            `（跳过 ${batchPastePreview.skippedDuplicate} 位已有）`}
                          {batchPastePreview.skippedLimit > 0 &&
                            `（超出上限跳过 ${batchPastePreview.skippedLimit} 位）`}
                        </>
                      ) : (
                        '已建档成员自动关联，未匹配姓名作为外部作者保留顺位'
                      )}
                    </span>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => {
                          setBatchPasteText('');
                          setShowBatchPaste(false);
                        }}
                        className="h-7 px-2.5 bg-white border border-[#E2DDD3] text-[#57534E] hover:text-[#1C1917] cursor-pointer"
                      >
                        取消
                      </button>
                      <button
                        type="button"
                        disabled={batchPastePreview.items.length === 0}
                        onClick={handleApplyBatchPaste}
                        className="h-7 px-3 bg-[#1E3A5F] text-white hover:bg-[#162C49] cursor-pointer disabled:opacity-40"
                      >
                        添加到列表
                      </button>
                    </div>
                  </div>
                </div>
              )}

              {/* Quick Create Member Panel */}
              {showQuickMember && (
                <div className="bg-[#F8F6F1] border border-[#E2DDD3] p-3 flex flex-wrap items-center gap-2">
                  <input
                    type="text"
                    value={quickMemberName}
                    onChange={(e) => setQuickMemberName(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.ctrlKey && !e.metaKey) {
                        e.preventDefault();
                        e.stopPropagation();
                        if (!syncing && quickMemberName.trim()) {
                          void handleQuickCreateMember();
                        }
                      }
                    }}
                    placeholder="姓名"
                    maxLength={BLUEPRINT_LIMITS.MEMBER_NAME_MAX}
                    className="flex-1 min-w-[120px] h-8 px-2.5 text-xs bg-white border border-[#E2DDD3] focus:outline-none focus:border-[#1E3A5F]"
                  />
                  <input
                    type="text"
                    value={quickMemberTitle}
                    onChange={(e) => setQuickMemberTitle(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.ctrlKey && !e.metaKey) {
                        e.preventDefault();
                        e.stopPropagation();
                        if (!syncing && quickMemberName.trim()) {
                          void handleQuickCreateMember();
                        }
                      }
                    }}
                    placeholder="头衔（选填）"
                    maxLength={BLUEPRINT_LIMITS.MEMBER_TITLE_MAX}
                    className="flex-1 min-w-[120px] h-8 px-2.5 text-xs bg-white border border-[#E2DDD3] focus:outline-none focus:border-[#1E3A5F]"
                  />
                  <button
                    type="button"
                    disabled={syncing || !quickMemberName.trim()}
                    onClick={() => void handleQuickCreateMember()}
                    className="h-8 px-3 inline-flex items-center text-xs font-medium bg-[#1E3A5F] text-white cursor-pointer disabled:opacity-40"
                  >
                    建档并加入
                  </button>
                </div>
              )}

              {/* Instant Search & Click-to-Add Member / External Author Input */}
              <div ref={memberPickerRef} className="relative">
                <div className="relative flex items-center">
                  <Search className="w-3.5 h-3.5 text-[#78716C] absolute left-3 pointer-events-none" />
                  <input
                    ref={memberInputRef}
                    type="text"
                    value={memberQuery}
                    role="combobox"
                    aria-expanded={memberPickerOpen}
                    aria-autocomplete="list"
                    aria-label="搜索成员或添加外部作者"
                    onFocus={() => setMemberPickerOpen(true)}
                    onChange={(e) => {
                      setMemberQuery(e.target.value);
                      setMemberPickerOpen(true);
                      setMemberPickerIdx(0);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Escape' && memberPickerOpen) {
                        e.preventDefault();
                        e.stopPropagation();
                        setMemberPickerOpen(false);
                        return;
                      }
                      if (e.key === 'ArrowDown') {
                        e.preventDefault();
                        if (!memberPickerOpen) {
                          setMemberPickerOpen(true);
                          setMemberPickerIdx(0);
                        } else if (pickerOptions.length > 0) {
                          setMemberPickerIdx((prev) => (prev + 1) % pickerOptions.length);
                        }
                        return;
                      }
                      if (e.key === 'ArrowUp') {
                        e.preventDefault();
                        if (!memberPickerOpen) {
                          setMemberPickerOpen(true);
                          setMemberPickerIdx(Math.max(0, pickerOptions.length - 1));
                        } else if (pickerOptions.length > 0) {
                          setMemberPickerIdx(
                            (prev) => (prev - 1 + pickerOptions.length) % pickerOptions.length
                          );
                        }
                        return;
                      }
                      if (e.key === 'Enter' && !e.ctrlKey && !e.metaKey) {
                        e.preventDefault();
                        e.stopPropagation();
                        if (activePickerIdx >= 0 && activePickerIdx < pickerOptions.length) {
                          executePickerOption(pickerOptions[activePickerIdx]);
                        }
                      }
                    }}
                    placeholder="搜索成员姓名/别名，或输入外部作者姓名..."
                    className="w-full h-8 pl-8 pr-8 text-xs bg-[#F8F6F1] border border-[#E2DDD3] text-[#1C1917] focus:outline-none focus:border-[#1E3A5F] focus:bg-white"
                  />
                  {memberQuery && (
                    <button
                      type="button"
                      onClick={() => {
                        setMemberQuery('');
                        setMemberPickerIdx(0);
                      }}
                      aria-label="清空成员搜索"
                      className="absolute right-2.5 text-[#78716C] hover:text-[#1C1917] cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>

                {memberPickerOpen &&
                  (pickerOptions.length > 0 ||
                    (trimmedMemberQuery.length > 0 && Boolean(exactExistingMember))) && (
                    <div
                      role="listbox"
                      aria-label="成员与外部作者候选"
                      className="absolute left-0 right-0 z-30 mt-1 max-h-60 overflow-y-auto bg-white border border-[#1C1917] shadow-md divide-y divide-[#EFECE5]"
                    >
                      {pickerOptions.map((opt, idx) => {
                        const isHighlighted = idx === activePickerIdx;
                        if (opt.kind === 'member') {
                          const m = opt.member;
                          const collabCount = memberCountMap.get(m.id) || 0;
                          return (
                            <button
                              key={`m:${m.id}`}
                              type="button"
                              role="option"
                              aria-selected={isHighlighted}
                              onMouseEnter={() => setMemberPickerIdx(idx)}
                              onMouseDown={(e) => {
                                e.preventDefault();
                                executePickerOption(opt);
                              }}
                              className={`w-full px-3 py-2 text-left text-xs flex items-center justify-between gap-2 cursor-pointer ${
                                isHighlighted
                                  ? 'bg-[#E8EDF3] outline outline-1 -outline-offset-1 outline-[#1E3A5F]/40'
                                  : 'hover:bg-[#F8F6F1]'
                              }`}
                            >
                              <div className="flex items-center gap-2 min-w-0">
                                <Plus className="w-3.5 h-3.5 text-[#1E3A5F] shrink-0" />
                                <span className="font-medium text-[#1C1917]">{m.name}</span>
                                {m.aliases && m.aliases.length > 0 && (
                                  <span className="text-[11px] text-[#78716C] truncate">
                                    ({m.aliases[0]})
                                  </span>
                                )}
                                {m.title && (
                                  <span className="text-[#78716C] truncate">· {m.title}</span>
                                )}
                              </div>
                              <span className="text-[11px] text-[#78716C] tabular-num shrink-0">
                                {collabCount} 项
                              </span>
                            </button>
                          );
                        }
                        if (opt.kind === 'external') {
                          return (
                            <button
                              key={`ext:${opt.name}`}
                              type="button"
                              role="option"
                              aria-selected={isHighlighted}
                              onMouseEnter={() => setMemberPickerIdx(idx)}
                              onMouseDown={(e) => {
                                e.preventDefault();
                                executePickerOption(opt);
                              }}
                              className={`w-full px-3 py-2 text-left text-xs flex items-center justify-between gap-2 cursor-pointer ${
                                isHighlighted
                                  ? 'bg-[#E8EDF3] text-[#1C1917] outline outline-1 -outline-offset-1 outline-[#1E3A5F]/40'
                                  : 'bg-[#FAF9F6] hover:bg-[#EFECE5] text-[#57534E]'
                              }`}
                            >
                              <span className="inline-flex items-center gap-1.5 min-w-0">
                                <Plus className="w-3.5 h-3.5 text-[#78716C] shrink-0" />
                                <span className="truncate">
                                  作为外部作者添加「
                                  <strong className="font-medium text-[#1C1917]">{opt.name}</strong>
                                  」（仅记录署名）
                                </span>
                              </span>
                              <span className="text-[10px] px-1 py-0.5 border border-[#D6D0C4] text-[#78716C] shrink-0">
                                外部
                              </span>
                            </button>
                          );
                        }
                        return (
                          <button
                            key={`create:${opt.name}`}
                            type="button"
                            role="option"
                            aria-selected={isHighlighted}
                            disabled={syncing}
                            onMouseEnter={() => setMemberPickerIdx(idx)}
                            onMouseDown={(e) => {
                              e.preventDefault();
                              executePickerOption(opt);
                            }}
                            className={`w-full px-3 py-2 text-left text-xs font-medium flex items-center gap-1.5 cursor-pointer ${
                              isHighlighted
                                ? 'bg-[#E8EDF3] text-[#1E3A5F] outline outline-1 -outline-offset-1 outline-[#1E3A5F]/40'
                                : 'bg-[#F8F6F1] hover:bg-[#EFECE5] text-[#1E3A5F]'
                            }`}
                          >
                            <UserPlus className="w-3.5 h-3.5 shrink-0" />
                            建档为成员「{opt.name}」并加入
                          </button>
                        );
                      })}

                      {pickerOptions.length === 0 && exactExistingMember && (
                        <div className="px-3 py-2 text-xs text-[#78716C]">
                          成员「{exactExistingMember.name}」已在完成人列表中
                        </div>
                      )}
                    </div>
                  )}
              </div>

              {!hasInternalMember && (
                <p
                  id={contribErrId}
                  className={`text-xs py-0.5 ${
                    fieldErrors.contributors ? 'text-[#991B1B] font-medium' : 'text-[#8C6239]'
                  }`}
                >
                  至少需要一位档案成员；外部作者只记录署名
                </p>
              )}

              {contributors.length > 0 && (
                <div className="divide-y divide-[#EFECE5] border-t border-[#EFECE5]">
                  {contributors.map((c, idx) => {
                    const isExt = isExternalContributor(c);
                    const isDragging = draggedContribIdx === idx;
                    const isDropTarget =
                      dragOverContribIdx === idx &&
                      draggedContribIdx !== null &&
                      draggedContribIdx !== idx;
                    const dropBorderClass = isDropTarget
                      ? draggedContribIdx! > idx
                        ? 'border-t-2 border-t-[#1E3A5F] bg-[#F0F4F8]/60'
                        : 'border-b-2 border-b-[#1E3A5F] bg-[#F0F4F8]/60'
                      : '';
                    return (
                      <div
                        key={c.memberId ? `m:${c.memberId}` : `ext:${idx}:${c.name}`}
                        draggable={!isCollective}
                        onDragStart={(e) => {
                          if (isCollective) return;
                          setDraggedContribIdx(idx);
                          e.dataTransfer.effectAllowed = 'move';
                          e.dataTransfer.setData('text/plain', String(idx));
                        }}
                        onDragOver={(e) => {
                          if (isCollective || draggedContribIdx === null) return;
                          e.preventDefault();
                          e.stopPropagation();
                          e.dataTransfer.dropEffect = 'move';
                          if (dragOverContribIdx !== idx) setDragOverContribIdx(idx);
                        }}
                        onDrop={(e) => {
                          if (isCollective || draggedContribIdx === null) return;
                          e.preventDefault();
                          e.stopPropagation();
                          reorderContributors(draggedContribIdx, idx);
                          setDraggedContribIdx(null);
                          setDragOverContribIdx(null);
                        }}
                        onDragEnd={() => {
                          setDraggedContribIdx(null);
                          setDragOverContribIdx(null);
                        }}
                        className={`py-2 flex flex-wrap items-center justify-between gap-2 transition-colors ${
                          isDragging ? 'opacity-45' : ''
                        } ${dropBorderClass}`}
                      >
                        <div className="flex items-center gap-1.5 min-w-[115px]">
                          {!isCollective && (
                            <span
                              className="text-[#A8A29E] hover:text-[#57534E] cursor-grab active:cursor-grabbing shrink-0"
                              title="拖拽调整顺位"
                              aria-hidden="true"
                            >
                              <GripVertical className="w-3.5 h-3.5" />
                            </span>
                          )}
                          {!isCollective && (
                            <span className="tabular-num text-xs text-[#78716C] w-5 shrink-0">
                              {String(idx + 1).padStart(2, '0')}
                            </span>
                          )}
                          {isExt ? (
                            <span
                              className="inline-flex items-center gap-1.5"
                              title="外部作者：仅记录署名，不计入统计"
                            >
                              <span className="text-sm font-medium text-[#78716C]">{c.name}</span>
                              <span className="text-[10px] leading-none px-1 py-0.5 border border-[#D6D0C4] text-[#78716C] bg-[#F8F6F1]">
                                外部
                              </span>
                            </span>
                          ) : (
                            <span className="text-sm font-medium text-[#1C1917]">{c.name}</span>
                          )}
                        </div>

                        <div className="flex flex-wrap items-center gap-2 flex-1 justify-end">
                          {isExt ? (
                            availableMembersToAdd.length > 0 && (
                              <select
                                value=""
                                aria-label={`将外部作者 ${c.name} 关联到档案成员`}
                                onChange={(e) => linkExternalToMember(idx, e.target.value)}
                                className="h-7 px-1.5 text-[11px] bg-[#F8F6F1] border border-[#E2DDD3] text-[#57534E] hover:border-[#1E3A5F] focus:outline-none focus:border-[#1E3A5F] max-w-[112px] cursor-pointer"
                              >
                                <option value="">关联成员...</option>
                                {availableMembersToAdd.map((m) => (
                                  <option key={m.id} value={m.id}>
                                    {m.name}
                                  </option>
                                ))}
                              </select>
                            )
                          ) : (
                            <button
                              type="button"
                              onClick={() => convertContributorToExternal(idx)}
                              title="转为外部作者（仅保留署名，不计入成员统计）"
                              className="h-7 px-1.5 text-[11px] bg-[#F8F6F1] border border-[#E2DDD3] text-[#78716C] hover:text-[#1C1917] hover:border-[#A8A29E] cursor-pointer whitespace-nowrap"
                            >
                              转为外部
                            </button>
                          )}

                          <ComboSelect
                            value={c.role}
                            maxLength={BLUEPRINT_LIMITS.CONTRIBUTOR_ROLE_MAX}
                            options={meta.rolePresets}
                            onChange={(val) => updateContributor(idx, { role: val })}
                            placeholder="角色"
                            ariaLabel={`${c.name}角色`}
                            className="w-32"
                            inputClassName="w-full h-7 px-2.5 text-xs bg-[#F8F6F1] border border-[#E2DDD3] text-[#1C1917] focus:outline-none focus:border-[#1E3A5F] focus:bg-white"
                          />

                          {category === 'paper' && (
                            <label className="inline-flex items-center gap-1 text-xs text-[#57534E] cursor-pointer whitespace-nowrap">
                              <input
                                type="checkbox"
                                checked={c.isCorresponding}
                                onChange={(e) =>
                                  updateContributor(idx, { isCorresponding: e.target.checked })
                                }
                                className="accent-[#1E3A5F]"
                              />
                              通讯
                            </label>
                          )}

                          <div className="flex items-center gap-0.5">
                            {!isCollective && (
                              <>
                                <button
                                  type="button"
                                  onClick={() => moveContributor(idx, -1)}
                                  disabled={idx === 0}
                                  aria-label={`上移 ${c.name}`}
                                  className="p-1 text-[#78716C] hover:text-[#1C1917] disabled:opacity-30 cursor-pointer"
                                >
                                  <ArrowUp className="w-3.5 h-3.5" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => moveContributor(idx, 1)}
                                  disabled={idx === contributors.length - 1}
                                  aria-label={`下移 ${c.name}`}
                                  className="p-1 text-[#78716C] hover:text-[#1C1917] disabled:opacity-30 cursor-pointer"
                                >
                                  <ArrowDown className="w-3.5 h-3.5" />
                                </button>
                              </>
                            )}
                            <button
                              type="button"
                              onClick={() => removeContributor(idx)}
                              aria-label={`移除 ${c.name}`}
                              className="p-1 text-[#78716C] hover:text-[#991B1B] cursor-pointer"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Core Metadata */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-1">
                <label htmlFor={dateInputId} className="block text-xs font-medium text-[#57534E]">
                  {meta.dateLabel} *
                </label>
                <input
                  ref={dateInputRef}
                  id={dateInputId}
                  type="text"
                  required
                  aria-invalid={Boolean(fieldErrors.date) || undefined}
                  aria-describedby={fieldErrors.date ? dateErrId : undefined}
                  value={date}
                  maxLength={BLUEPRINT_LIMITS.ACHIEVEMENT_DATE_MAX}
                  onChange={(e) => {
                    markDirty();
                    setDate(e.target.value);
                    if (fieldErrors.date) {
                      setFieldErrors((prev) => ({ ...prev, date: undefined }));
                    }
                  }}
                  onBlur={handleDateBlur}
                  placeholder={meta.datePlaceholder}
                  className={`w-full h-9 px-3 text-sm tabular-num bg-white border focus:outline-none focus:border-[#1E3A5F] ${
                    fieldErrors.date ? 'border-[#B91C1C]' : 'border-[#E2DDD3]'
                  }`}
                />
                {fieldErrors.date && (
                  <p id={dateErrId} className="text-xs text-[#991B1B]">
                    {fieldErrors.date}
                  </p>
                )}
              </div>

              <div className="space-y-1">
                <label className="block text-xs font-medium text-[#57534E]">状态</label>
                <ComboSelect
                  value={status}
                  maxLength={BLUEPRINT_LIMITS.ACHIEVEMENT_STATUS_MAX}
                  options={meta.statusOptions}
                  onChange={(val) => {
                    markDirty();
                    setStatus(val);
                  }}
                  ariaLabel="成果状态"
                  inputClassName="w-full h-9 px-3 text-sm bg-white border border-[#E2DDD3] text-[#1C1917] focus:outline-none focus:border-[#1E3A5F]"
                />
              </div>

              {meta.hasLevel && (
                <div className="space-y-1">
                  <label className="block text-xs font-medium text-[#57534E]">
                    {meta.levelLabel}
                  </label>
                  <ComboSelect
                    value={level}
                    maxLength={BLUEPRINT_LIMITS.ACHIEVEMENT_LEVEL_MAX}
                    options={meta.levelOptions}
                    onChange={(val) => {
                      markDirty();
                      setLevel(val);
                    }}
                    placeholder={meta.levelPlaceholder}
                    ariaLabel={meta.levelLabel}
                    inputClassName="w-full h-9 px-3 text-sm bg-white border border-[#E2DDD3] text-[#1C1917] focus:outline-none focus:border-[#1E3A5F]"
                  />
                </div>
              )}

              <div className="space-y-1">
                <label htmlFor={orgInputId} className="block text-xs font-medium text-[#57534E]">
                  {meta.orgLabel}
                </label>
                <input
                  id={orgInputId}
                  type="text"
                  value={organization}
                  maxLength={BLUEPRINT_LIMITS.ACHIEVEMENT_ORG_MAX}
                  onChange={(e) => {
                    markDirty();
                    setOrganization(e.target.value);
                  }}
                  placeholder={meta.orgPlaceholder}
                  className="w-full h-9 px-3 text-sm bg-white border border-[#E2DDD3] focus:outline-none focus:border-[#1E3A5F]"
                />
              </div>

              <div className="space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <label htmlFor={codeInputId} className="block text-xs font-medium text-[#57534E]">
                    {meta.codeLabel}
                  </label>
                  {category === 'paper' && looksLikeDoi(code) && (
                    <button
                      type="button"
                      disabled={doiLoading}
                      onClick={() => void handleLookupDoi()}
                      className="inline-flex items-center gap-1 text-[11px] font-medium text-[#1E3A5F] hover:underline cursor-pointer disabled:opacity-50"
                    >
                      {doiLoading ? (
                        <Loader2 className="w-3 h-3 animate-spin" />
                      ) : (
                        <Sparkles className="w-3 h-3" />
                      )}
                      {doiLoading ? '查询中...' : '从 DOI 补全'}
                    </button>
                  )}
                </div>
                <input
                  id={codeInputId}
                  type="text"
                  value={code}
                  maxLength={BLUEPRINT_LIMITS.ACHIEVEMENT_CODE_MAX}
                  onChange={(e) => {
                    markDirty();
                    setCode(e.target.value);
                    setDuplicateAcknowledged(false);
                    setDoiError(null);
                  }}
                  onBlur={() => {
                    runDuplicateCheck();
                  }}
                  placeholder={meta.codePlaceholder}
                  className="w-full h-9 px-3 text-sm tabular-num bg-white border border-[#E2DDD3] focus:outline-none focus:border-[#1E3A5F]"
                />
                {doiError && <p className="text-[11px] text-[#991B1B]">{doiError}</p>}
                {doiSummary && (
                  <div className="bg-[#F0F4F8] border border-[#CBD5E1] px-2.5 py-1.5 text-[11px] text-[#1E3A5F] flex flex-wrap items-center justify-between gap-2">
                    <span>{doiSummary}</span>
                    {doiResult && doiHasSkippedFields && (
                      <button
                        type="button"
                        onClick={() => applyDoiWork(doiResult, true)}
                        className="font-medium underline hover:text-[#162C49] cursor-pointer shrink-0"
                      >
                        覆盖已有字段
                      </button>
                    )}
                  </div>
                )}
              </div>

              {category === 'project' && (
                <div className="space-y-1">
                  <label
                    htmlFor={fundingInputId}
                    className="block text-xs font-medium text-[#57534E]"
                  >
                    {meta.fundingLabel || '合同 / 立项经费（万元）'}
                  </label>
                  <input
                    id={fundingInputId}
                    type="number"
                    min={0}
                    max={BLUEPRINT_LIMITS.FUNDING_MAX}
                    step="0.1"
                    value={funding}
                    onChange={(e) => {
                      markDirty();
                      setFunding(e.target.value);
                    }}
                    className="w-full h-9 px-3 text-sm tabular-num bg-white border border-[#E2DDD3] focus:outline-none focus:border-[#1E3A5F]"
                  />
                </div>
              )}
            </div>

            {/* Category-Specific Structured Detail Fields */}
            {meta.detailFields.length > 0 && (
              <div className="bg-white border border-[#E2DDD3] p-4 space-y-3">
                <p className="text-xs font-semibold text-[#1C1917]">{meta.shortLabel}补充字段</p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                  {meta.detailFields
                    .filter((field) => {
                      if (category === 'honor') {
                        if (isCollective && field.key === 'rank') return false;
                        if (!isCollective && field.key === 'collective_name') return false;
                      }
                      return true;
                    })
                    .map((field) => {
                      const val = detail[field.key] || '';
                      const fieldId = `${uid}-detail-${field.key}`;
                      return (
                        <div key={field.key} className="space-y-1">
                          <label htmlFor={fieldId} className="block text-xs text-[#57534E]">
                            {field.label}
                          </label>
                          {field.options && field.options.length > 0 ? (
                            <ComboSelect
                              id={fieldId}
                              value={val}
                              maxLength={BLUEPRINT_LIMITS.ACHIEVEMENT_DETAIL_VAL_MAX}
                              options={field.options}
                              onChange={(nextVal) => updateDetailField(field.key, nextVal)}
                              placeholder={field.placeholder || ''}
                              ariaLabel={field.label}
                              inputClassName="w-full h-9 px-3 text-sm bg-[#F8F6F1] border border-[#E2DDD3] text-[#1C1917] focus:outline-none focus:border-[#1E3A5F] focus:bg-white"
                            />
                          ) : (
                            <input
                              id={fieldId}
                              type="text"
                              value={val}
                              maxLength={BLUEPRINT_LIMITS.ACHIEVEMENT_DETAIL_VAL_MAX}
                              onChange={(e) => updateDetailField(field.key, e.target.value)}
                              placeholder={field.placeholder || ''}
                              className="w-full h-9 px-3 text-sm bg-[#F8F6F1] border border-[#E2DDD3] focus:outline-none focus:border-[#1E3A5F] focus:bg-white"
                            />
                          )}
                        </div>
                      );
                    })}
                </div>
              </div>
            )}

            {/* Proof Materials / Attachments Upload */}
            <div className="bg-white border border-[#E2DDD3] p-4 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  <Paperclip className="w-3.5 h-3.5 text-[#1E3A5F]" />
                  <p className="text-xs font-semibold text-[#1C1917]">证明材料 / 附件</p>
                  <span className="text-xs text-[#78716C] tabular-num">
                    ({attachments.length}/{BLUEPRINT_LIMITS.ACHIEVEMENT_ATTACHMENTS_MAX})
                  </span>
                </div>
                <button
                  type="button"
                  disabled={
                    uploadingFiles ||
                    attachments.length >= BLUEPRINT_LIMITS.ACHIEVEMENT_ATTACHMENTS_MAX
                  }
                  onClick={() => fileInputRef.current?.click()}
                  className="inline-flex items-center gap-1 text-xs font-medium text-[#1E3A5F] hover:underline cursor-pointer disabled:opacity-40"
                >
                  <Upload className="w-3.5 h-3.5" />
                  {uploadingFiles ? '上传中...' : '选择文件'}
                </button>
                <input
                  ref={fileInputRef}
                  type="file"
                  multiple
                  accept=".pdf,.png,.jpg,.jpeg,.webp,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.zip"
                  onChange={(e) => {
                    if (e.target.files) void handleFilesSelected(e.target.files);
                  }}
                  className="hidden"
                />
              </div>

              <div
                onDragOver={(e) => {
                  if (!e.dataTransfer.types.includes('Files')) return;
                  e.preventDefault();
                  e.stopPropagation();
                  setDragActive(true);
                }}
                onDragLeave={() => setDragActive(false)}
                onDrop={(e) => {
                  if (!e.dataTransfer.types.includes('Files')) return;
                  e.preventDefault();
                  e.stopPropagation();
                  setDragActive(false);
                  if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
                    void handleFilesSelected(e.dataTransfer.files);
                  }
                }}
                onClick={() => fileInputRef.current?.click()}
                className={`border border-dashed px-4 py-3 text-center text-xs transition-colors cursor-pointer ${
                  dragActive
                    ? 'border-[#1E3A5F] bg-[#F0F4F8] text-[#1E3A5F]'
                    : 'border-[#D6D0C4] bg-[#F8F6F1] text-[#57534E] hover:border-[#1E3A5F]'
                }`}
              >
                点击或拖拽上传文件（≤ 25MB，支持 PDF / 图片 / Office / ZIP）
              </div>

              {attachmentNotice && (
                <div className="bg-[#FFFBEB] border border-[#FDE68A] px-3 py-2 text-xs text-[#92400E] flex items-start justify-between gap-2">
                  <span>{attachmentNotice}</span>
                  <button
                    type="button"
                    aria-label="关闭附件提示"
                    onClick={() => setAttachmentNotice(null)}
                    className="text-[#92400E] hover:text-[#78350F] cursor-pointer shrink-0"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}

              {/* Per-file upload progress & failed retry rows */}
              {uploadQueue.length > 0 && (
                <div className="space-y-2 border-t border-[#EFECE5] pt-2">
                  {uploadQueue.map((item) => (
                    <div
                      key={item.id}
                      className="bg-[#F8F6F1] border border-[#E2DDD3] px-3 py-2 text-xs space-y-1.5"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate font-medium text-[#1C1917]">{item.name}</span>
                        {item.status === 'uploading' ? (
                          <span className="tabular-num text-[#1E3A5F] shrink-0">
                            {Math.round(item.progress * 100)}%
                          </span>
                        ) : (
                          <div className="flex items-center gap-2 shrink-0">
                            <button
                              type="button"
                              onClick={() => void uploadSingleQueueItem(item.id, item.file)}
                              className="inline-flex items-center gap-1 text-[#1E3A5F] hover:underline font-medium cursor-pointer"
                            >
                              <RotateCcw className="w-3 h-3" />
                              重试
                            </button>
                            <button
                              type="button"
                              aria-label={`移除失败项 ${item.name}`}
                              onClick={() =>
                                setUploadQueue((prev) => prev.filter((q) => q.id !== item.id))
                              }
                              className="text-[#78716C] hover:text-[#991B1B] cursor-pointer"
                            >
                              <X className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        )}
                      </div>
                      {item.status === 'uploading' ? (
                        <div className="h-1.5 w-full bg-[#E2DDD3] overflow-hidden">
                          <div
                            className="h-full bg-[#1E3A5F] transition-all duration-150"
                            style={{ width: `${Math.max(5, Math.round(item.progress * 100))}%` }}
                          />
                        </div>
                      ) : (
                        <p className="text-[11px] text-[#991B1B]">{item.error || '上传失败'}</p>
                      )}
                    </div>
                  ))}
                </div>
              )}

              {attachments.length > 0 && (
                <div className="divide-y divide-[#EFECE5] border-t border-[#EFECE5]">
                  {attachments.map((att) => {
                    const isImage = att.mimeType.startsWith('image/');
                    return (
                      <div
                        key={att.id}
                        className="py-2 flex flex-wrap items-center justify-between gap-2 text-xs"
                      >
                        <div className="flex items-center gap-2 min-w-0 flex-1">
                          {isImage ? (
                            <a
                              href={getAttachmentFileUrl(att.id, false)}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="shrink-0 block w-8 h-8 border border-[#E2DDD3] bg-[#F8F6F1] overflow-hidden flex items-center justify-center"
                              title="查看原图"
                            >
                              <img
                                src={getAttachmentFileUrl(att.id, false)}
                                alt={att.name}
                                className="w-full h-full object-cover"
                              />
                            </a>
                          ) : (
                            <FileText className="w-4 h-4 text-[#1E3A5F] shrink-0" />
                          )}
                          <a
                            href={getAttachmentFileUrl(att.id, false)}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="text-[#1C1917] font-medium hover:text-[#1E3A5F] hover:underline truncate"
                            title={att.name}
                          >
                            {att.name}
                          </a>
                          <span className="text-[#78716C] tabular-num shrink-0">
                            {formatBytes(att.size)}
                          </span>
                        </div>

                        <div className="flex items-center gap-1.5 shrink-0">
                          <ComboSelect
                            value={att.label}
                            maxLength={BLUEPRINT_LIMITS.ATTACHMENT_LABEL_MAX}
                            options={meta.attachmentLabels}
                            onChange={(val) => handleUpdateAttachmentRowLabel(att.id, val)}
                            placeholder="材料类型"
                            ariaLabel="材料类型"
                            className="w-36"
                            inputClassName="w-full h-7 px-2 text-xs bg-[#F8F6F1] border border-[#E2DDD3] text-[#1C1917] focus:outline-none focus:border-[#1E3A5F] focus:bg-white"
                          />
                          <a
                            href={getAttachmentFileUrl(att.id, true)}
                            download={att.name}
                            aria-label="下载附件"
                            title="下载原件"
                            className="p-1 text-[#57534E] hover:text-[#1E3A5F]"
                          >
                            <Download className="w-3.5 h-3.5" />
                          </a>
                          <button
                            type="button"
                            onClick={() => void handleRemoveAttachmentRow(att.id)}
                            aria-label="移除附件"
                            title="移除"
                            className="p-1 text-[#78716C] hover:text-[#991B1B] cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Tags Chip Input & URL */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-xs">
                  <label htmlFor={tagsInputId} className="font-medium text-[#57534E]">
                    标签
                  </label>
                  <span
                    className={`tabular-num ${
                      tags.length >= BLUEPRINT_LIMITS.ACHIEVEMENT_TAGS_MAX
                        ? 'text-[#8C6239] font-medium'
                        : 'text-[#78716C]'
                    }`}
                  >
                    {tags.length} / {BLUEPRINT_LIMITS.ACHIEVEMENT_TAGS_MAX}
                  </span>
                </div>
                <div className="min-h-9 px-2 py-1 bg-white border border-[#E2DDD3] focus-within:border-[#1E3A5F] flex flex-wrap items-center gap-1.5">
                  {tags.map((tag, idx) => (
                    <span
                      key={`${tag}-${idx}`}
                      className="inline-flex items-center gap-1 px-2 py-0.5 text-xs bg-[#F8F6F1] border border-[#E2DDD3] text-[#1C1917]"
                    >
                      <span>{tag}</span>
                      <button
                        type="button"
                        onClick={() => removeTagAt(idx)}
                        aria-label={`移除标签 ${tag}`}
                        className="text-[#78716C] hover:text-[#991B1B] cursor-pointer"
                      >
                        <X className="w-3 h-3" />
                      </button>
                    </span>
                  ))}
                  <input
                    id={tagsInputId}
                    type="text"
                    value={tagInput}
                    onChange={(e) => {
                      const val = e.target.value;
                      if (/[,，、;；]/.test(val)) {
                        addTagsFromString(val);
                      } else {
                        setTagInput(val);
                        if (tagError) setTagError(null);
                      }
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.ctrlKey && !e.metaKey) {
                        e.preventDefault();
                        e.stopPropagation();
                        if (tagInput.trim()) addTagsFromString(tagInput);
                      } else if (e.key === 'Backspace' && !tagInput && tags.length > 0) {
                        e.preventDefault();
                        removeTagAt(tags.length - 1);
                      }
                    }}
                    onBlur={() => {
                      if (tagInput.trim()) addTagsFromString(tagInput);
                    }}
                    placeholder={
                      tags.length >= BLUEPRINT_LIMITS.ACHIEVEMENT_TAGS_MAX
                        ? '已达上限'
                        : '输入标签后按回车或逗号'
                    }
                    className="flex-1 min-w-[100px] h-6 px-1 text-xs bg-transparent text-[#1C1917] focus:outline-none"
                  />
                </div>
                {tagError && <p className="text-[11px] text-[#991B1B]">{tagError}</p>}
                {tagSuggestions.length > 0 &&
                  tags.length < BLUEPRINT_LIMITS.ACHIEVEMENT_TAGS_MAX && (
                    <div className="flex flex-wrap items-center gap-1 pt-0.5">
                      <span className="text-[11px] text-[#78716C]">常用：</span>
                      {tagSuggestions.map((sug) => (
                        <button
                          key={sug}
                          type="button"
                          onClick={() => addTagsFromString(sug)}
                          className="px-1.5 py-0.5 text-[11px] bg-[#EFECE5] text-[#57534E] hover:bg-[#E2DDD3] hover:text-[#1C1917] cursor-pointer"
                        >
                          + {sug}
                        </button>
                      ))}
                    </div>
                  )}
              </div>

              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2 text-xs">
                  <label htmlFor={urlInputId} className="font-medium text-[#57534E]">
                    原文 / 公示链接
                  </label>
                  {extractedDoi && !url.trim() && (
                    <button
                      type="button"
                      onClick={() => {
                        markDirty();
                        setUrl(doiUrl(extractedDoi));
                      }}
                      className="inline-flex items-center gap-1 text-[11px] font-medium text-[#1E3A5F] hover:underline cursor-pointer"
                    >
                      <Link2 className="w-3 h-3" />
                      填入 DOI 链接
                    </button>
                  )}
                </div>
                <input
                  id={urlInputId}
                  type="text"
                  value={url}
                  maxLength={BLUEPRINT_LIMITS.ACHIEVEMENT_URL_MAX}
                  onChange={(e) => {
                    markDirty();
                    setUrl(e.target.value);
                  }}
                  placeholder="https://..."
                  className="w-full h-9 px-3 text-sm bg-white border border-[#E2DDD3] focus:outline-none focus:border-[#1E3A5F]"
                />
              </div>
            </div>

            {/* Summary */}
            <div className="space-y-1">
              <div className="flex items-center justify-between text-xs">
                <label htmlFor={summaryInputId} className="font-medium text-[#57534E]">
                  备注 / 摘要
                </label>
                <span className="tabular-num text-[#78716C]">
                  {summary.length}/{BLUEPRINT_LIMITS.ACHIEVEMENT_SUMMARY_MAX}
                </span>
              </div>
              <textarea
                id={summaryInputId}
                rows={3}
                maxLength={BLUEPRINT_LIMITS.ACHIEVEMENT_SUMMARY_MAX}
                value={summary}
                onChange={(e) => {
                  markDirty();
                  setSummary(e.target.value);
                }}
                className="w-full px-3 py-2 text-sm leading-relaxed bg-white border border-[#E2DDD3] focus:outline-none focus:border-[#1E3A5F]"
              />
            </div>
          </div>

          {/* Pinned Submit Footer */}
          <div className="shrink-0 border-t border-[#E2DDD3] bg-white px-6 lg:px-8 py-3.5 flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0 flex-1">
              {fieldErrorSummary && (
                <p className="text-xs text-[#991B1B] truncate" title={fieldErrorSummary}>
                  {fieldErrorSummary}
                </p>
              )}
            </div>
            <div className="flex items-center gap-3 shrink-0">
              <button
                type="button"
                onClick={requestClose}
                className="h-9 px-4 inline-flex items-center text-xs font-medium border border-[#E2DDD3] text-[#57534E] hover:text-[#1C1917] cursor-pointer"
              >
                取消
              </button>
              <button
                type="submit"
                disabled={syncing || uploadingFiles}
                className="h-9 px-5 inline-flex items-center text-xs font-medium bg-[#1C1917] text-[#F8F6F1] hover:bg-[#292524] transition-colors cursor-pointer disabled:opacity-50"
              >
                {syncing ? '保存中...' : duplicateAcknowledged && duplicateCandidates.length > 0 ? '仍然保存' : '保存'}
              </button>
            </div>
          </div>
        </form>
      </aside>
    </div>
  );
}
