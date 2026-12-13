import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  CheckSquare,
  GitMerge,
  Pencil,
  Plus,
  Search,
  Settings2,
  Trash2,
  UserMinus,
  Users,
  X,
} from 'lucide-react';
import { useArchive } from '../context/ArchiveContext';
import { MemberImpact } from '../lib/repository';
import { useDialogA11y } from '../lib/useDialog';
import { isLeadContributor } from '../lib/validation';
import { Achievement, BLUEPRINT_LIMITS, MemberProfile } from '../types/archive';
import { ArchiveMaintenancePanel } from './ArchiveMaintenancePanel';

interface MemberDirectoryDrawerProps {
  open: boolean;
  onClose: () => void;
}

type SortMode = 'count' | 'name' | 'recent';
type BatchFilter = 'all' | 'never-lead' | 'low-count';

interface RemovalState {
  memberId: string;
  loading: boolean;
  impact: MemberImpact | null;
  mode: 'confirm' | 'merge';
  mergeTargetId: string;
}

interface MemberStats {
  count: number;
  leadOrFirst: number;
  /** achievement ids where this member is the ONLY internal member */
  soleIds: Set<string>;
}

const ALIAS_SPLIT = /[;；，、\n]+/;
const AREAS_SPLIT = /[,，、;；]/;
const MAX_ALIASES = BLUEPRINT_LIMITS.MEMBER_ALIASES_MAX || 8;

const INPUT_CLASS =
  'w-full h-9 px-3 text-sm bg-[#F8F6F1] border border-[#E2DDD3] focus:outline-none focus:border-[#1E3A5F] focus:bg-white';

/** Internal member ids touching an achievement (memberIds ∪ contributor memberIds). */
function memberIdsOf(a: Achievement): Set<string> {
  const ids = new Set<string>(a.memberIds || []);
  for (const c of a.contributors) if (c.memberId) ids.add(c.memberId);
  return ids;
}

function involves(a: Achievement, memberId: string): boolean {
  return a.memberIds.includes(memberId) || a.contributors.some((c) => c.memberId === memberId);
}

function uniqueAliases(list: string[], mainName: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const main = mainName.trim().toLowerCase();
  for (const raw of list) {
    const v = raw.trim().slice(0, BLUEPRINT_LIMITS.MEMBER_NAME_MAX);
    if (!v) continue;
    const key = v.toLowerCase();
    if (key === main || seen.has(key)) continue;
    seen.add(key);
    out.push(v);
  }
  return out.slice(0, MAX_ALIASES);
}

export function MemberDirectoryDrawer({ open, onClose }: MemberDirectoryDrawerProps) {
  const {
    workspace,
    members,
    achievements,
    activeMember,
    setPerspective,
    saveMember,
    getMemberRemovalImpact,
    removeMember,
    mergeMembers,
    convertMembersToExternal,
    updateWorkspaceInfo,
    clearAllArchiveData,
    loadDemoArchiveData,
    syncing,
  } = useArchive();

  const dialogRef = useRef<HTMLElement | null>(null);
  useDialogA11y(dialogRef, open);

  const [tab, setTab] = useState<'members' | 'settings'>('members');
  const [editingMember, setEditingMember] = useState<MemberProfile | null>(null);
  const [creating, setCreating] = useState(false);

  const [name, setName] = useState('');
  const [title, setTitle] = useState('');
  const [affiliation, setAffiliation] = useState('');
  const [email, setEmail] = useState('');
  const [areasText, setAreasText] = useState('');
  const [bio, setBio] = useState('');
  const [aliases, setAliases] = useState<string[]>([]);
  const [aliasDraft, setAliasDraft] = useState('');
  const [formBaseline, setFormBaseline] = useState('');
  /** Action to run once the user confirms discarding unsaved member-form changes. */
  const [pendingDiscard, setPendingDiscard] = useState<{ run: () => void; label: string } | null>(
    null
  );

  const [query, setQuery] = useState('');
  const [sortMode, setSortMode] = useState<SortMode>('count');

  const [removal, setRemoval] = useState<RemovalState | null>(null);
  const [removalBusy, setRemovalBusy] = useState(false);

  const [batchMode, setBatchMode] = useState(false);
  const [batchFilter, setBatchFilter] = useState<BatchFilter>('all');
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [confirmBatch, setConfirmBatch] = useState(false);
  const [batchBusy, setBatchBusy] = useState(false);

  const [wsName, setWsName] = useState(workspace?.name || '');
  const [wsDesc, setWsDesc] = useState(workspace?.description || '');
  const [confirmAction, setConfirmAction] = useState<'clear' | 'demo' | null>(null);

  const formOpen = creating || Boolean(editingMember);

  const formSnapshot = JSON.stringify({
    name: name.trim(),
    title: title.trim(),
    affiliation: affiliation.trim(),
    email: email.trim(),
    areasText: areasText.trim(),
    bio: bio.trim(),
    aliases,
    aliasDraft: aliasDraft.trim(),
  });
  const formDirty = formOpen && formSnapshot !== formBaseline;

  useEffect(() => {
    if (workspace) {
      setWsName(workspace.name);
      setWsDesc(workspace.description);
    }
  }, [workspace?.name, workspace?.description]); // eslint-disable-line react-hooks/exhaustive-deps

  // Reset transient UI state whenever the drawer closes.
  useEffect(() => {
    if (open) return;
    setCreating(false);
    setEditingMember(null);
    setPendingDiscard(null);
    setRemoval(null);
    setConfirmAction(null);
    setBatchMode(false);
    setSelectedIds(new Set());
    setConfirmBatch(false);
  }, [open]);

  /** Runs `action` immediately, or asks to discard unsaved member-form changes first. */
  const guardDirty = useCallback(
    (action: () => void, label = '关闭') => {
      if (formDirty) {
        setPendingDiscard({ run: action, label });
      } else {
        action();
      }
    },
    [formDirty]
  );

  const requestClose = useCallback(() => guardDirty(onClose, '关闭'), [guardDirty, onClose]);

  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.key !== 'Escape') return;
      e.preventDefault();
      // Inline confirmations are cancelled one at a time; the drawer only closes when none is open.
      if (pendingDiscard) {
        setPendingDiscard(null);
      } else if (removal) {
        setRemoval(null);
      } else if (confirmBatch) {
        setConfirmBatch(false);
      } else if (confirmAction) {
        setConfirmAction(null);
      } else {
        requestClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open, pendingDiscard, removal, confirmBatch, confirmAction, requestClose]);

  const statsById = useMemo(() => {
    const map = new Map<string, MemberStats>();
    const get = (id: string) => {
      let s = map.get(id);
      if (!s) {
        s = { count: 0, leadOrFirst: 0, soleIds: new Set() };
        map.set(id, s);
      }
      return s;
    };
    for (const a of achievements) {
      const ids = memberIdsOf(a);
      for (const id of ids) {
        const s = get(id);
        s.count += 1;
        const contributor = a.contributors.find((c) => c.memberId === id);
        if (isLeadContributor(a, id) || contributor?.rank === 1) s.leadOrFirst += 1;
        if (ids.size === 1) s.soleIds.add(a.id);
      }
    }
    return map;
  }, [achievements]);

  const statsOf = (id: string): MemberStats =>
    statsById.get(id) || { count: 0, leadOrFirst: 0, soleIds: new Set() };

  const visibleMembers = useMemo(() => {
    const q = query.trim().toLowerCase();
    let list = members.filter((m) => {
      if (!q) return true;
      return [m.name, ...(m.aliases || []), m.title, m.affiliation, m.email]
        .join(' ')
        .toLowerCase()
        .includes(q);
    });
    if (batchMode) {
      if (batchFilter === 'never-lead') {
        list = list.filter((m) => (statsById.get(m.id)?.leadOrFirst || 0) === 0);
      } else if (batchFilter === 'low-count') {
        list = list.filter((m) => (statsById.get(m.id)?.count || 0) <= 1);
      }
    }
    const sorted = [...list];
    sorted.sort((a, b) => {
      if (sortMode === 'name') return a.name.localeCompare(b.name, 'zh-CN');
      if (sortMode === 'recent') return (b.createdAt || '').localeCompare(a.createdAt || '');
      const diff = (statsById.get(b.id)?.count || 0) - (statsById.get(a.id)?.count || 0);
      return diff !== 0 ? diff : a.name.localeCompare(b.name, 'zh-CN');
    });
    return sorted;
  }, [members, query, sortMode, batchMode, batchFilter, statsById]);

  // Selection survives live data refreshes; ids that no longer exist are just ignored.
  const effectiveSelected = useMemo(
    () => members.filter((m) => selectedIds.has(m.id)).map((m) => m.id),
    [members, selectedIds]
  );

  const batchImpact = useMemo(() => {
    if (effectiveSelected.length === 0) return { affected: 0, orphaned: 0 };
    const sel = new Set(effectiveSelected);
    let affected = 0;
    let orphaned = 0;
    for (const a of achievements) {
      const ids = memberIdsOf(a);
      let touched = false;
      let remaining = 0;
      for (const id of ids) {
        if (sel.has(id)) touched = true;
        else remaining += 1;
      }
      if (touched) {
        affected += 1;
        if (remaining === 0) orphaned += 1;
      }
    }
    return { affected, orphaned };
  }, [effectiveSelected, achievements]);

  if (!open) return null;

  // ---------- member form ----------
  const fillForm = (m: MemberProfile | null) => {
    const next = {
      name: m?.name || '',
      title: m?.title || '',
      affiliation: m?.affiliation || '',
      email: m?.email || '',
      areasText: m ? m.researchAreas.join(', ') : '',
      bio: m?.bio || '',
      aliases: m ? [...(m.aliases || [])] : [],
      aliasDraft: '',
    };
    setName(next.name);
    setTitle(next.title);
    setAffiliation(next.affiliation);
    setEmail(next.email);
    setAreasText(next.areasText);
    setBio(next.bio);
    setAliases(next.aliases);
    setAliasDraft('');
    setFormBaseline(
      JSON.stringify({
        name: next.name.trim(),
        title: next.title.trim(),
        affiliation: next.affiliation.trim(),
        email: next.email.trim(),
        areasText: next.areasText.trim(),
        bio: next.bio.trim(),
        aliases: next.aliases,
        aliasDraft: '',
      })
    );
  };

  const startCreate = () =>
    guardDirty(() => {
      setEditingMember(null);
      setCreating(true);
      setRemoval(null);
      fillForm(null);
    }, '新建成员');

  const startEdit = (m: MemberProfile) =>
    guardDirty(() => {
      setCreating(false);
      setEditingMember(m);
      setRemoval(null);
      fillForm(m);
    }, `编辑「${m.name}」`);

  const closeMemberForm = () => {
    setCreating(false);
    setEditingMember(null);
    setPendingDiscard(null);
  };

  const cancelMemberForm = () => guardDirty(closeMemberForm, '取消编辑');

  const commitAliasDraft = (raw = aliasDraft) => {
    const parts = raw.split(ALIAS_SPLIT).map((s) => s.trim()).filter(Boolean);
    if (parts.length === 0) {
      setAliasDraft('');
      return;
    }
    setAliases((prev) => uniqueAliases([...prev, ...parts], name));
    setAliasDraft('');
  };

  const handleAliasKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter' || e.key === ';' || e.key === '；' || e.key === '，' || e.key === '、') {
      e.preventDefault();
      commitAliasDraft();
    } else if (e.key === 'Backspace' && !aliasDraft && aliases.length > 0) {
      e.preventDefault();
      setAliases((prev) => prev.slice(0, -1));
    }
  };

  const handleSaveMember = async (e: React.FormEvent) => {
    e.preventDefault();
    const areas = areasText
      .split(AREAS_SPLIT)
      .map((s) => s.trim())
      .filter(Boolean)
      .slice(0, BLUEPRINT_LIMITS.RESEARCH_AREAS_MAX);
    const draftParts = aliasDraft.split(ALIAS_SPLIT).map((s) => s.trim()).filter(Boolean);
    const finalAliases = uniqueAliases([...aliases, ...draftParts], name);

    const saved = await saveMember(
      { name, title, affiliation, email, researchAreas: areas, bio, aliases: finalAliases },
      editingMember?.id
    );
    if (saved) {
      closeMemberForm();
    }
  };

  // ---------- removal / merge ----------
  const localImpact = (memberId: string): MemberImpact => {
    let affected = 0;
    let orphaned = 0;
    for (const a of achievements) {
      if (!involves(a, memberId)) continue;
      affected += 1;
      const ids = memberIdsOf(a);
      ids.delete(memberId);
      if (ids.size === 0) orphaned += 1;
    }
    return { affected, orphaned };
  };

  const startRemoval = async (m: MemberProfile) => {
    setRemoval({ memberId: m.id, loading: true, impact: null, mode: 'confirm', mergeTargetId: '' });
    const impact = await getMemberRemovalImpact(m.id);
    setRemoval((prev) =>
      prev && prev.memberId === m.id
        ? { ...prev, loading: false, impact: impact || localImpact(m.id) }
        : prev
    );
  };

  const confirmConvertSingle = async () => {
    if (!removal) return;
    const id = removal.memberId;
    setRemovalBusy(true);
    try {
      const ok = await removeMember(id);
      if (ok) {
        setRemoval(null);
        if (editingMember?.id === id) closeMemberForm();
        setSelectedIds((prev) => {
          if (!prev.has(id)) return prev;
          const next = new Set(prev);
          next.delete(id);
          return next;
        });
      }
    } finally {
      setRemovalBusy(false);
    }
  };

  const confirmMerge = async () => {
    if (!removal || !removal.mergeTargetId) return;
    const sourceId = removal.memberId;
    setRemovalBusy(true);
    try {
      const ok = await mergeMembers(sourceId, removal.mergeTargetId);
      if (ok) {
        setRemoval(null);
        if (editingMember?.id === sourceId) closeMemberForm();
      }
    } finally {
      setRemovalBusy(false);
    }
  };

  // ---------- batch convert ----------
  const toggleSelected = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const allVisibleSelected =
    visibleMembers.length > 0 && visibleMembers.every((m) => selectedIds.has(m.id));

  const toggleSelectAllVisible = () => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (allVisibleSelected) visibleMembers.forEach((m) => next.delete(m.id));
      else visibleMembers.forEach((m) => next.add(m.id));
      return next;
    });
  };

  const exitBatchMode = () => {
    setBatchMode(false);
    setSelectedIds(new Set());
    setConfirmBatch(false);
    setBatchFilter('all');
  };

  const runBatchConvert = async () => {
    const ids = effectiveSelected;
    if (ids.length === 0) return;
    setBatchBusy(true);
    try {
      const done = await convertMembersToExternal(ids);
      if (done > 0) {
        setConfirmBatch(false);
        setSelectedIds(new Set());
        if (editingMember && ids.includes(editingMember.id)) closeMemberForm();
      }
    } finally {
      setBatchBusy(false);
    }
  };

  const removalMember = removal ? members.find((m) => m.id === removal.memberId) || null : null;
  const mergeTarget =
    removal && removal.mergeTargetId
      ? members.find((m) => m.id === removal.mergeTargetId) || null
      : null;

  const renderRemovalPanel = (m: MemberProfile) => {
    if (!removal || removal.memberId !== m.id) return null;
    const impact = removal.impact;
    const panelId = `member-removal-${m.id}`;
    return (
      <div
        id={panelId}
        role="group"
        aria-label={`移除成员「${m.name}」`}
        className="mt-3 border border-[#FECACA] bg-[#FEF8F8] p-3.5 space-y-3 text-xs"
      >
        {removal.loading || !impact ? (
          <p className="text-[#57534E]">正在统计影响范围…</p>
        ) : removal.mode === 'confirm' ? (
          <>
            <p className="text-[#1C1917] leading-relaxed">
              将移除「{m.name}」的成员档案。其在 <b className="tabular-num">{impact.affected}</b>{' '}
              项成果中的署名、排名与角色将保留为外部作者，不再计入统计。
              {impact.orphaned > 0 && (
                <span className="text-[#991B1B]">
                  （其中 <b className="tabular-num">{impact.orphaned}</b> 项成果将没有任何档案成员）
                </span>
              )}
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={removalBusy || syncing}
                onClick={() => void confirmConvertSingle()}
                className="h-7 px-2.5 inline-flex items-center gap-1 bg-[#991B1B] text-white font-medium cursor-pointer disabled:opacity-50"
              >
                <UserMinus className="w-3.5 h-3.5" aria-hidden="true" />
                转为外部作者
              </button>
              <button
                type="button"
                disabled={removalBusy || members.length < 2}
                onClick={() =>
                  setRemoval((prev) => (prev ? { ...prev, mode: 'merge', mergeTargetId: '' } : prev))
                }
                title={members.length < 2 ? '没有其他成员可合并' : undefined}
                className="h-7 px-2.5 inline-flex items-center gap-1 bg-white border border-[#E2DDD3] text-[#1E3A5F] cursor-pointer disabled:opacity-50"
              >
                <GitMerge className="w-3.5 h-3.5" aria-hidden="true" />
                合并到其他成员…
              </button>
              <button
                type="button"
                onClick={() => setRemoval(null)}
                className="h-7 px-2.5 inline-flex items-center bg-white border border-[#E2DDD3] text-[#57534E] cursor-pointer"
              >
                取消
              </button>
            </div>
          </>
        ) : (
          <>
            <div className="space-y-1">
              <label htmlFor={`${panelId}-target`} className="block text-[#57534E]">
                将「{m.name}」合并到：
              </label>
              <select
                id={`${panelId}-target`}
                value={removal.mergeTargetId}
                data-autofocus
                onChange={(e) =>
                  setRemoval((prev) => (prev ? { ...prev, mergeTargetId: e.target.value } : prev))
                }
                className="w-full h-8 px-2 text-sm bg-white border border-[#E2DDD3] focus:outline-none focus:border-[#1E3A5F]"
              >
                <option value="">请选择目标成员…</option>
                {[...members]
                  .filter((o) => o.id !== m.id)
                  .sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'))
                  .map((o) => (
                    <option key={o.id} value={o.id}>
                      {o.name}
                      {o.title ? ` · ${o.title}` : ''}
                      {` （${statsOf(o.id).count} 项）`}
                    </option>
                  ))}
              </select>
            </div>
            <p className="text-[#1C1917] leading-relaxed">
              {mergeTarget ? (
                <>
                  合并后「{m.name}」将成为「{mergeTarget.name}」的别名，其全部{' '}
                  <b className="tabular-num">{impact.affected}</b> 项成果的署名转到「{mergeTarget.name}
                  」名下（排名与角色不变），「{m.name}」的成员档案将被删除。此操作不可自动撤销，但操作前的数据可在「档案室设置 → 备份与恢复」找回。
                </>
              ) : (
                <>选择目标成员后，被合并者的姓名会成为目标的别名，其全部成果移到目标名下。</>
              )}
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={!removal.mergeTargetId || removalBusy || syncing}
                onClick={() => void confirmMerge()}
                className="h-7 px-2.5 inline-flex items-center gap-1 bg-[#1E3A5F] text-white font-medium cursor-pointer disabled:opacity-50"
              >
                <GitMerge className="w-3.5 h-3.5" aria-hidden="true" />
                确认合并
              </button>
              <button
                type="button"
                onClick={() =>
                  setRemoval((prev) => (prev ? { ...prev, mode: 'confirm', mergeTargetId: '' } : prev))
                }
                className="h-7 px-2.5 inline-flex items-center bg-white border border-[#E2DDD3] text-[#57534E] cursor-pointer"
              >
                返回
              </button>
              <button
                type="button"
                onClick={() => setRemoval(null)}
                className="h-7 px-2.5 inline-flex items-center bg-white border border-[#E2DDD3] text-[#57534E] cursor-pointer"
              >
                取消
              </button>
            </div>
          </>
        )}
      </div>
    );
  };

  const tabButtonClass = (active: boolean) =>
    `pb-2.5 border-b-2 transition-colors cursor-pointer inline-flex items-center gap-1.5 ${
      active
        ? 'border-[#1C1917] text-[#1C1917]'
        : 'border-transparent text-[#78716C] hover:text-[#1C1917]'
    }`;

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-[#1C1917]/35 backdrop-blur-[1px]">
      <div className="absolute inset-0" onClick={requestClose} aria-hidden="true" />
      <aside
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="member-directory-title"
        tabIndex={-1}
        className="relative z-10 w-full max-w-2xl bg-[#F8F6F1] border-l border-[#E2DDD3] h-full flex flex-col focus:outline-none"
      >
        <div className="h-14 shrink-0 bg-white border-b border-[#E2DDD3] px-6 lg:px-8 flex items-center justify-between">
          <h2 id="member-directory-title" className="font-editorial text-xl font-semibold text-[#1C1917]">
            成员与设置
          </h2>
          <button
            type="button"
            onClick={requestClose}
            aria-label="关闭成员与设置（Esc）"
            title="关闭（Esc）"
            className="p-1.5 text-[#57534E] hover:text-[#1C1917] cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {pendingDiscard && (
          <div
            role="alertdialog"
            aria-label="放弃未保存的修改"
            className="shrink-0 px-6 lg:px-8 py-2.5 bg-[#FFF7ED] border-b border-[#FED7AA] flex flex-wrap items-center justify-between gap-2 text-xs"
          >
            <span className="text-[#9A3412]">
              成员表单有未保存的修改，{pendingDiscard.label}将丢失这些修改。
            </span>
            <span className="flex items-center gap-2">
              <button
                type="button"
                data-autofocus
                onClick={() => setPendingDiscard(null)}
                className="h-7 px-2.5 inline-flex items-center bg-white border border-[#E2DDD3] text-[#1C1917] cursor-pointer"
              >
                继续编辑
              </button>
              <button
                type="button"
                onClick={() => {
                  const action = pendingDiscard.run;
                  setPendingDiscard(null);
                  setCreating(false);
                  setEditingMember(null);
                  action();
                }}
                className="h-7 px-2.5 inline-flex items-center bg-[#9A3412] text-white cursor-pointer"
              >
                放弃修改
              </button>
            </span>
          </div>
        )}

        <div
          role="tablist"
          aria-label="成员与设置"
          className="shrink-0 px-6 lg:px-8 pt-3 bg-white border-b border-[#E2DDD3] flex items-center gap-6 text-xs font-medium"
        >
          <button
            type="button"
            role="tab"
            id="member-tab-members"
            aria-selected={tab === 'members'}
            aria-controls="member-tabpanel"
            onClick={() => setTab('members')}
            className={tabButtonClass(tab === 'members')}
          >
            <Users className="w-3.5 h-3.5" aria-hidden="true" />
            成员 ({members.length})
          </button>
          <button
            type="button"
            role="tab"
            id="member-tab-settings"
            aria-selected={tab === 'settings'}
            aria-controls="member-tabpanel"
            onClick={() => setTab('settings')}
            className={tabButtonClass(tab === 'settings')}
          >
            <Settings2 className="w-3.5 h-3.5" aria-hidden="true" />
            档案室设置
          </button>
        </div>

        <div
          id="member-tabpanel"
          role="tabpanel"
          aria-labelledby={tab === 'members' ? 'member-tab-members' : 'member-tab-settings'}
          className="flex-1 overflow-y-auto p-6 lg:p-8 space-y-5"
        >
          {tab === 'members' ? (
            <>
              {formOpen && (
                <form
                  onSubmit={(e) => void handleSaveMember(e)}
                  className="bg-white border border-[#E2DDD3] p-5 space-y-4"
                  aria-labelledby="member-form-title"
                >
                  <div className="flex items-center justify-between">
                    <h3
                      id="member-form-title"
                      className="font-editorial text-base font-semibold text-[#1C1917] inline-flex items-center gap-2"
                    >
                      {editingMember ? `编辑：${editingMember.name}` : '新建成员'}
                      {formDirty && (
                        <span className="font-sans text-[11px] font-normal text-[#8C6239]">· 未保存</span>
                      )}
                    </h3>
                    <button
                      type="button"
                      onClick={cancelMemberForm}
                      className="text-xs text-[#78716C] hover:text-[#1C1917] cursor-pointer"
                    >
                      取消
                    </button>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                    <div className="space-y-1">
                      <label htmlFor="member-form-name" className="block text-xs text-[#57534E]">
                        姓名 *
                      </label>
                      <input
                        id="member-form-name"
                        type="text"
                        required
                        data-autofocus
                        maxLength={BLUEPRINT_LIMITS.MEMBER_NAME_MAX}
                        value={name}
                        onChange={(e) => setName(e.target.value)}
                        className={INPUT_CLASS}
                      />
                    </div>
                    <div className="space-y-1">
                      <label htmlFor="member-form-title-input" className="block text-xs text-[#57534E]">
                        职称 / 头衔
                      </label>
                      <input
                        id="member-form-title-input"
                        type="text"
                        maxLength={BLUEPRINT_LIMITS.MEMBER_TITLE_MAX}
                        value={title}
                        onChange={(e) => setTitle(e.target.value)}
                        className={INPUT_CLASS}
                      />
                    </div>
                    <div className="space-y-1">
                      <label htmlFor="member-form-affiliation" className="block text-xs text-[#57534E]">
                        单位 / 课题组
                      </label>
                      <input
                        id="member-form-affiliation"
                        type="text"
                        maxLength={BLUEPRINT_LIMITS.MEMBER_AFFILIATION_MAX}
                        value={affiliation}
                        onChange={(e) => setAffiliation(e.target.value)}
                        className={INPUT_CLASS}
                      />
                    </div>
                    <div className="space-y-1">
                      <label htmlFor="member-form-email" className="block text-xs text-[#57534E]">
                        邮箱
                      </label>
                      <input
                        id="member-form-email"
                        type="email"
                        maxLength={BLUEPRINT_LIMITS.MEMBER_EMAIL_MAX}
                        value={email}
                        onChange={(e) => setEmail(e.target.value)}
                        className={INPUT_CLASS}
                      />
                    </div>
                  </div>

                  <div className="space-y-1">
                    <label htmlFor="member-form-aliases" className="block text-xs text-[#57534E]">
                      别名 / 英文署名
                      <span className="ml-1 text-[#A8A29E] tabular-num">
                        （{aliases.length}/{MAX_ALIASES}）
                      </span>
                    </label>
                    <div
                      className="min-h-9 px-2 py-1 flex flex-wrap items-center gap-1.5 bg-[#F8F6F1] border border-[#E2DDD3] focus-within:border-[#1E3A5F] focus-within:bg-white"
                      onClick={() => document.getElementById('member-form-aliases')?.focus()}
                    >
                      {aliases.map((alias) => (
                        <span
                          key={alias}
                          className="inline-flex items-center gap-1 h-6 pl-2 pr-1 text-xs bg-white border border-[#E2DDD3] text-[#1C1917]"
                        >
                          {alias}
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setAliases((prev) => prev.filter((a) => a !== alias));
                            }}
                            aria-label={`删除别名 ${alias}`}
                            className="h-4 w-4 inline-flex items-center justify-center text-[#78716C] hover:text-[#991B1B] cursor-pointer"
                          >
                            <X className="w-3 h-3" aria-hidden="true" />
                          </button>
                        </span>
                      ))}
                      <input
                        id="member-form-aliases"
                        type="text"
                        value={aliasDraft}
                        disabled={aliases.length >= MAX_ALIASES}
                        maxLength={BLUEPRINT_LIMITS.MEMBER_NAME_MAX * 2}
                        onChange={(e) => {
                          const v = e.target.value;
                          if (ALIAS_SPLIT.test(v)) commitAliasDraft(v);
                          else setAliasDraft(v);
                        }}
                        onKeyDown={handleAliasKeyDown}
                        onBlur={() => aliasDraft.trim() && commitAliasDraft()}
                        aria-describedby="member-form-aliases-hint"
                        placeholder={
                          aliases.length >= MAX_ALIASES
                            ? `最多 ${MAX_ALIASES} 个`
                            : aliases.length === 0
                              ? '如 Lin Z.，按回车添加'
                              : '继续添加…'
                        }
                        className="flex-1 min-w-[8rem] h-7 px-1 text-sm bg-transparent focus:outline-none placeholder:text-[#A8A29E] disabled:cursor-not-allowed"
                      />
                    </div>
                    <p id="member-form-aliases-hint" className="text-[11px] text-[#78716C] leading-relaxed">
                      用于导入匹配与引用加粗，如 Lin Z.、Zhiyuan Lin。按回车或分号添加；英文逗号会保留在名字里（如
                      “Lin, Z.”）。
                    </p>
                  </div>

                  <div className="space-y-1">
                    <label htmlFor="member-form-areas" className="block text-xs text-[#57534E]">
                      研究方向（逗号分隔）
                    </label>
                    <input
                      id="member-form-areas"
                      type="text"
                      value={areasText}
                      onChange={(e) => setAreasText(e.target.value)}
                      className={INPUT_CLASS}
                    />
                  </div>

                  <div className="space-y-1">
                    <label htmlFor="member-form-bio" className="block text-xs text-[#57534E]">
                      简介
                    </label>
                    <textarea
                      id="member-form-bio"
                      rows={2}
                      maxLength={BLUEPRINT_LIMITS.MEMBER_BIO_MAX}
                      value={bio}
                      onChange={(e) => setBio(e.target.value)}
                      className="w-full px-3 py-2 text-sm bg-[#F8F6F1] border border-[#E2DDD3] focus:outline-none focus:border-[#1E3A5F] focus:bg-white"
                    />
                  </div>

                  <div className="flex justify-end gap-2 pt-1">
                    <button
                      type="button"
                      onClick={cancelMemberForm}
                      className="h-8 px-4 inline-flex items-center text-xs border border-[#E2DDD3] text-[#57534E] hover:text-[#1C1917] cursor-pointer"
                    >
                      取消
                    </button>
                    <button
                      type="submit"
                      disabled={syncing}
                      className="h-8 px-4 inline-flex items-center text-xs font-medium bg-[#1E3A5F] text-white hover:bg-[#162C49] cursor-pointer disabled:opacity-50"
                    >
                      保存
                    </button>
                  </div>
                </form>
              )}

              {/* Toolbar: search / sort / create / batch */}
              <div className="flex flex-wrap items-center gap-2">
                <div className="relative flex-1 min-w-[12rem]">
                  <Search
                    className="w-3.5 h-3.5 text-[#78716C] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none"
                    aria-hidden="true"
                  />
                  <label htmlFor="member-search" className="sr-only">
                    搜索成员
                  </label>
                  <input
                    id="member-search"
                    type="search"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder="搜索姓名、别名、职称、单位…"
                    className="w-full h-8 pl-8 pr-2.5 text-xs bg-white border border-[#E2DDD3] text-[#1C1917] placeholder:text-[#A8A29E] focus:outline-none focus:border-[#1E3A5F]"
                  />
                </div>
                <label htmlFor="member-sort" className="sr-only">
                  排序方式
                </label>
                <select
                  id="member-sort"
                  value={sortMode}
                  onChange={(e) => setSortMode(e.target.value as SortMode)}
                  className="h-8 px-2 text-xs bg-white border border-[#E2DDD3] text-[#1C1917] focus:outline-none focus:border-[#1E3A5F] cursor-pointer"
                >
                  <option value="count">按成果数</option>
                  <option value="name">按姓名</option>
                  <option value="recent">按最近新增</option>
                </select>
                {!batchMode ? (
                  <>
                    <button
                      type="button"
                      onClick={() => {
                        setRemoval(null);
                        setBatchMode(true);
                      }}
                      disabled={members.length === 0}
                      className="inline-flex items-center gap-1.5 h-8 px-3 text-xs font-medium border border-[#E2DDD3] bg-white text-[#57534E] hover:text-[#1C1917] hover:bg-[#EFECE5] whitespace-nowrap cursor-pointer disabled:opacity-50"
                    >
                      <CheckSquare className="w-3.5 h-3.5" aria-hidden="true" />
                      批量转为外部作者
                    </button>
                    {!formOpen && (
                      <button
                        type="button"
                        onClick={startCreate}
                        className="inline-flex items-center gap-1.5 h-8 px-3.5 text-xs font-medium bg-[#1C1917] text-[#F8F6F1] hover:bg-[#292524] whitespace-nowrap cursor-pointer"
                      >
                        <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                        新建成员
                      </button>
                    )}
                  </>
                ) : (
                  <button
                    type="button"
                    onClick={exitBatchMode}
                    className="inline-flex items-center gap-1.5 h-8 px-3 text-xs font-medium border border-[#1C1917] bg-white text-[#1C1917] whitespace-nowrap cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" aria-hidden="true" />
                    退出批量模式
                  </button>
                )}
              </div>

              {batchMode && (
                <div className="bg-white border border-[#1E3A5F]/30 p-4 space-y-3 text-xs">
                  <p className="text-[#1C1917] leading-relaxed">
                    <b>外部作者只保留姓名与署名顺序，不建档、不统计。</b>
                    适合清理旧版本自动为合作者创建的成员档案：转换后，这些人在成果中的署名、排名与角色原样保留，但不再出现在成员名录、视角和任何统计中。
                  </p>
                  <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="快速筛选">
                    <span className="text-[#78716C] mr-1">仅显示：</span>
                    {(
                      [
                        ['all', '全部'],
                        ['never-lead', '从未作为牵头 / 第一完成人'],
                        ['low-count', '成果数 ≤ 1'],
                      ] as Array<[BatchFilter, string]>
                    ).map(([key, label]) => (
                      <button
                        key={key}
                        type="button"
                        aria-pressed={batchFilter === key}
                        onClick={() => setBatchFilter(key)}
                        className={`h-7 px-2.5 inline-flex items-center border transition-colors cursor-pointer ${
                          batchFilter === key
                            ? 'bg-[#1E3A5F] border-[#1E3A5F] text-white'
                            : 'bg-white border-[#E2DDD3] text-[#57534E] hover:bg-[#EFECE5]'
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-[#EFECE5]">
                    <label className="inline-flex items-center gap-2 pt-2 cursor-pointer text-[#57534E]">
                      <input
                        type="checkbox"
                        checked={allVisibleSelected}
                        onChange={toggleSelectAllVisible}
                        disabled={visibleMembers.length === 0}
                        className="accent-[#1E3A5F]"
                      />
                      全选当前列表（{visibleMembers.length}）
                    </label>
                    <span className="pt-2 tabular-num text-[#1C1917]">已选 {effectiveSelected.length} 位</span>
                  </div>
                  {confirmBatch ? (
                    <div
                      role="group"
                      aria-label="确认批量转为外部作者"
                      className="border border-[#FECACA] bg-[#FEF8F8] p-3 space-y-2.5"
                    >
                      <p className="text-[#1C1917] leading-relaxed">
                        将 <b className="tabular-num">{effectiveSelected.length}</b> 位成员转为外部作者，涉及{' '}
                        <b className="tabular-num">{batchImpact.affected}</b> 项成果；署名、排名与角色保留，成员档案删除且不再计入统计。
                        {batchImpact.orphaned > 0 && (
                          <span className="text-[#991B1B]">
                            （其中 <b className="tabular-num">{batchImpact.orphaned}</b> 项成果将没有任何档案成员）
                          </span>
                        )}
                      </p>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          disabled={batchBusy || syncing || effectiveSelected.length === 0}
                          onClick={() => void runBatchConvert()}
                          className="h-7 px-2.5 inline-flex items-center gap-1 bg-[#991B1B] text-white font-medium cursor-pointer disabled:opacity-50"
                        >
                          <UserMinus className="w-3.5 h-3.5" aria-hidden="true" />
                          {batchBusy ? '处理中…' : '确认转换'}
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmBatch(false)}
                          className="h-7 px-2.5 inline-flex items-center bg-white border border-[#E2DDD3] text-[#57534E] cursor-pointer"
                        >
                          取消
                        </button>
                      </div>
                    </div>
                  ) : (
                    <button
                      type="button"
                      disabled={effectiveSelected.length === 0 || syncing}
                      onClick={() => setConfirmBatch(true)}
                      className="h-8 px-3 inline-flex items-center gap-1.5 bg-[#991B1B] text-white font-medium cursor-pointer disabled:opacity-40"
                    >
                      <UserMinus className="w-3.5 h-3.5" aria-hidden="true" />
                      将所选 {effectiveSelected.length} 位转为外部作者…
                    </button>
                  )}
                </div>
              )}

              {members.length === 0 ? (
                <div className="bg-white border border-[#E2DDD3] p-8 text-center text-sm text-[#78716C]">
                  暂无成员
                </div>
              ) : visibleMembers.length === 0 ? (
                <div className="bg-white border border-[#E2DDD3] p-8 text-center text-sm text-[#78716C]">
                  没有符合条件的成员
                </div>
              ) : (
                <ul className="bg-white border border-[#E2DDD3] divide-y divide-[#EFECE5]" aria-label="成员列表">
                  {visibleMembers.map((m) => {
                    const stats = statsOf(m.id);
                    const isCurrent = activeMember?.id === m.id;
                    const selected = selectedIds.has(m.id);
                    const checkboxId = `member-select-${m.id}`;
                    return (
                      <li
                        key={m.id}
                        className={`p-4 ${batchMode && selected ? 'bg-[#1E3A5F]/[0.04]' : ''} ${
                          removal?.memberId === m.id ? 'bg-[#FFFCFA]' : ''
                        }`}
                      >
                        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                          <div className="flex items-start gap-3 min-w-0">
                            {batchMode && (
                              <input
                                id={checkboxId}
                                type="checkbox"
                                checked={selected}
                                onChange={() => toggleSelected(m.id)}
                                className="mt-1.5 accent-[#1E3A5F] cursor-pointer"
                                aria-label={`选择 ${m.name}`}
                              />
                            )}
                            <div className="space-y-0.5 min-w-0">
                              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                                {batchMode ? (
                                  <label
                                    htmlFor={checkboxId}
                                    className="font-editorial text-base font-semibold text-[#1C1917] cursor-pointer"
                                  >
                                    {m.name}
                                  </label>
                                ) : (
                                  <span className="font-editorial text-base font-semibold text-[#1C1917]">
                                    {m.name}
                                  </span>
                                )}
                                <span className="tabular-num text-xs text-[#78716C]">{stats.count} 项</span>
                                {stats.leadOrFirst > 0 && (
                                  <span className="tabular-num text-[11px] text-[#8C6239]">
                                    牵头/第一 {stats.leadOrFirst}
                                  </span>
                                )}
                                {isCurrent && <span className="text-[11px] text-[#1E3A5F]">当前视角</span>}
                              </div>
                              {m.aliases && m.aliases.length > 0 && (
                                <p className="text-[11px] text-[#78716C] truncate" title={m.aliases.join('；')}>
                                  别名：{m.aliases.join('；')}
                                </p>
                              )}
                              <p className="text-xs text-[#57534E] truncate">
                                {[m.title, m.affiliation, m.email].filter(Boolean).join(' · ') || '—'}
                              </p>
                            </div>
                          </div>

                          {!batchMode && (
                            <div className="flex items-center gap-2 shrink-0">
                              <button
                                type="button"
                                aria-pressed={isCurrent}
                                onClick={() =>
                                  guardDirty(() => {
                                    setPerspective(isCurrent ? 'all' : m.id);
                                    onClose();
                                  }, '切换视角')
                                }
                                aria-label={isCurrent ? `退出 ${m.name} 的个人视角` : `切换到 ${m.name} 的个人视角`}
                                title={isCurrent ? '再次点击切回全部成员' : `切换到 ${m.name} 的个人视角`}
                                className={`h-7 px-3 inline-flex items-center gap-1 text-xs font-medium transition-colors cursor-pointer ${
                                  isCurrent
                                    ? 'bg-[#1C1917] text-white'
                                    : 'border border-[#E2DDD3] text-[#1E3A5F] hover:bg-[#EFECE5]'
                                }`}
                              >
                                {isCurrent ? '当前' : '切换'}
                                {!isCurrent && <ArrowRight className="w-3 h-3" aria-hidden="true" />}
                              </button>
                              <button
                                type="button"
                                onClick={() => startEdit(m)}
                                aria-label={`编辑 ${m.name}`}
                                title="编辑"
                                className="h-7 w-7 inline-flex items-center justify-center text-[#57534E] hover:text-[#1C1917] cursor-pointer"
                              >
                                <Pencil className="w-3.5 h-3.5" aria-hidden="true" />
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  removal?.memberId === m.id ? setRemoval(null) : void startRemoval(m)
                                }
                                aria-label={`移除 ${m.name}（转为外部作者或合并）`}
                                aria-expanded={removal?.memberId === m.id}
                                title="移除 / 合并"
                                className="h-7 w-7 inline-flex items-center justify-center text-[#78716C] hover:text-[#991B1B] cursor-pointer"
                              >
                                <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                              </button>
                            </div>
                          )}
                        </div>
                        {renderRemovalPanel(m)}
                      </li>
                    );
                  })}
                </ul>
              )}
              {removal && !removalMember && (
                <p className="text-xs text-[#78716C]">该成员已不存在（可能已在其他页面被移除）。</p>
              )}
            </>
          ) : (
            <div className="space-y-5">
              <div className="bg-white border border-[#E2DDD3] p-5 space-y-3.5">
                <h3 className="font-editorial text-base font-semibold text-[#1C1917]">档案室信息</h3>
                <div className="space-y-3">
                  <div className="space-y-1">
                    <label htmlFor="workspace-name" className="block text-xs text-[#57534E]">
                      名称
                    </label>
                    <input
                      id="workspace-name"
                      type="text"
                      value={wsName}
                      maxLength={BLUEPRINT_LIMITS.ARCHIVE_NAME_MAX}
                      onChange={(e) => setWsName(e.target.value)}
                      className={INPUT_CLASS}
                    />
                  </div>
                  <div className="space-y-1">
                    <label htmlFor="workspace-desc" className="block text-xs text-[#57534E]">
                      副标题 / 单位
                    </label>
                    <input
                      id="workspace-desc"
                      type="text"
                      value={wsDesc}
                      maxLength={BLUEPRINT_LIMITS.ARCHIVE_DESC_MAX}
                      onChange={(e) => setWsDesc(e.target.value)}
                      className={INPUT_CLASS}
                    />
                  </div>
                  <button
                    type="button"
                    disabled={
                      syncing ||
                      (wsName === (workspace?.name || '') && wsDesc === (workspace?.description || ''))
                    }
                    onClick={() => void updateWorkspaceInfo(wsName, wsDesc)}
                    className="h-8 px-4 inline-flex items-center text-xs font-medium bg-[#1C1917] text-white hover:bg-[#292524] cursor-pointer disabled:opacity-50"
                  >
                    保存
                  </button>
                </div>
              </div>

              <div className="bg-white border border-[#E2DDD3] p-5 space-y-3.5">
                <h3 className="font-editorial text-base font-semibold text-[#1C1917]">数据初始化</h3>
                <p className="text-xs text-[#57534E] leading-relaxed">
                  首次部署体验后，可一键清空当前数据以从空白档案室开始录入；也可随时重新载入内置通用演示数据。两项操作执行前都会自动生成备份，可在下方「备份与恢复」中找回。
                </p>

                <div className="flex flex-wrap items-center gap-2.5 pt-1">
                  {confirmAction === 'clear' ? (
                    <div
                      role="group"
                      aria-label="确认清空全部数据"
                      className="inline-flex flex-wrap items-center gap-2 bg-[#FEF2F2] border border-[#FECACA] px-3 py-1.5 text-xs"
                    >
                      <span className="text-[#991B1B] font-medium">
                        确认清空全部成员、成果与附件？（清空前会自动备份）
                      </span>
                      <button
                        type="button"
                        disabled={syncing}
                        onClick={() => {
                          void clearAllArchiveData().then((ok) => {
                            if (ok) setConfirmAction(null);
                          });
                        }}
                        className="h-7 px-2.5 inline-flex items-center bg-[#991B1B] text-white font-medium cursor-pointer disabled:opacity-50"
                      >
                        确认清空
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmAction(null)}
                        className="h-7 px-2.5 inline-flex items-center bg-white border border-[#E2DDD3] text-[#57534E] cursor-pointer"
                      >
                        取消
                      </button>
                    </div>
                  ) : confirmAction === 'demo' ? (
                    <div
                      role="group"
                      aria-label="确认载入演示数据"
                      className="inline-flex flex-wrap items-center gap-2 bg-[#F8F6F1] border border-[#E2DDD3] px-3 py-1.5 text-xs"
                    >
                      <span className="text-[#1C1917] font-medium">
                        确认用演示数据覆盖当前档案？（覆盖前会自动备份）
                      </span>
                      <button
                        type="button"
                        disabled={syncing}
                        onClick={() => {
                          void loadDemoArchiveData().then((ok) => {
                            if (ok) setConfirmAction(null);
                          });
                        }}
                        className="h-7 px-2.5 inline-flex items-center bg-[#1E3A5F] text-white font-medium cursor-pointer disabled:opacity-50"
                      >
                        确认载入
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmAction(null)}
                        className="h-7 px-2.5 inline-flex items-center bg-white border border-[#E2DDD3] text-[#57534E] cursor-pointer"
                      >
                        取消
                      </button>
                    </div>
                  ) : (
                    <>
                      <button
                        type="button"
                        disabled={syncing}
                        onClick={() => setConfirmAction('clear')}
                        className="h-8 px-3.5 inline-flex items-center text-xs font-medium border border-[#FECACA] text-[#991B1B] hover:bg-[#FEF2F2] transition-colors cursor-pointer disabled:opacity-50"
                      >
                        清空全部数据（初始化空白库）
                      </button>
                      <button
                        type="button"
                        disabled={syncing}
                        onClick={() => setConfirmAction('demo')}
                        className="h-8 px-3.5 inline-flex items-center text-xs font-medium border border-[#E2DDD3] text-[#1C1917] hover:bg-[#F8F6F1] transition-colors cursor-pointer disabled:opacity-50"
                      >
                        载入通用演示数据
                      </button>
                    </>
                  )}
                </div>
              </div>

              <ArchiveMaintenancePanel />
            </div>
          )}
        </div>
      </aside>
    </div>
  );
}
