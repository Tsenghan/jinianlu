import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Lock, Plus, Search, UserCheck, Users, X } from 'lucide-react';
import { ArchiveProvider, useArchive } from './context/ArchiveContext';
import { ErrorBoundary } from './components/ErrorBoundary';
import { OverviewView } from './components/OverviewView';
import { RecordsView } from './components/RecordsView';
import { AnalyticsView } from './components/AnalyticsView';
import { InvokeAndMigrateView, WorkbenchTab } from './components/InvokeAndMigrateView';
import { AchievementDetailDrawer } from './components/AchievementDetailDrawer';
import { AchievementFormDrawer } from './components/AchievementFormDrawer';
import { MemberDirectoryDrawer } from './components/MemberDirectoryDrawer';
import { PerspectiveSelector } from './components/PerspectiveSelector';
import { getQueryParam, onQueryChange, updateQuery } from './lib/urlState';
import {
  Achievement,
  AchievementCategory,
  RecordsDrillFilter,
  ViewTab,
} from './types/archive';

const VALID_TABS: ViewTab[] = ['overview', 'records', 'analytics', 'invoke'];
const VALID_SUB_TABS: WorkbenchTab[] = ['invoke', 'api', 'migrate'];

function readTabFromUrl(): ViewTab {
  const raw = getQueryParam('tab');
  return raw && VALID_TABS.includes(raw as ViewTab) ? (raw as ViewTab) : 'overview';
}

function readSubTabFromUrl(): WorkbenchTab {
  const raw = getQueryParam('sub');
  return raw && VALID_SUB_TABS.includes(raw as WorkbenchTab) ? (raw as WorkbenchTab) : 'invoke';
}

function AccessTokenGate() {
  const { loginWithToken, syncing, toasts, dismissToast } = useArchive();
  const [tokenInput, setTokenInput] = useState('');

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!tokenInput.trim()) return;
    const ok = await loginWithToken(tokenInput.trim());
    if (ok) setTokenInput('');
  };

  return (
    <div className="min-h-screen bg-[#F8F6F1] text-[#1C1917] border-t-[3px] border-t-[#1C1917] flex items-center justify-center px-5">
      <form
        onSubmit={(e) => void handleSubmit(e)}
        className="w-full max-w-md bg-white border border-[#E2DDD3] p-8 space-y-5"
      >
        <div className="space-y-1.5">
          <div className="inline-flex items-center gap-2 text-xs font-medium text-[#57534E]">
            <Lock className="w-3.5 h-3.5 text-[#1E3A5F]" aria-hidden="true" />
            <span>访问受保护</span>
          </div>
          <h1 className="font-editorial text-2xl font-semibold text-[#1C1917]">纪年录</h1>
          <p className="text-xs text-[#78716C] leading-relaxed">
            此实例已启用 <code className="font-mono text-[#1C1917]">JINIANLU_API_TOKEN</code> 访问保护，请输入部署口令以进入档案室。
          </p>
        </div>

        <div className="space-y-1.5">
          <label htmlFor="access-token-input" className="block text-xs font-medium text-[#57534E]">
            访问口令
          </label>
          <input
            id="access-token-input"
            type="password"
            required
            autoFocus
            value={tokenInput}
            onChange={(e) => setTokenInput(e.target.value)}
            placeholder="输入 JINIANLU_API_TOKEN"
            className="w-full h-10 px-3 text-sm bg-[#F8F6F1] border border-[#E2DDD3] focus:outline-none focus:border-[#1E3A5F] focus:bg-white"
          />
        </div>

        <button
          type="submit"
          disabled={syncing || !tokenInput.trim()}
          className="w-full h-10 px-4 inline-flex items-center justify-center text-sm font-medium bg-[#1C1917] text-[#F8F6F1] hover:bg-[#292524] transition-colors cursor-pointer disabled:opacity-50"
        >
          {syncing ? '验证中…' : '进入档案室'}
        </button>
      </form>

      {toasts.length > 0 && (
        <div className="fixed bottom-6 right-6 z-50 flex flex-col gap-2 max-w-sm">
          {toasts.map((t) => (
            <div
              key={t.id}
              className="px-4 py-2.5 text-xs shadow-sm border bg-[#FEF2F2] border-[#FECACA] text-[#991B1B] flex items-center justify-between gap-3"
            >
              <span>{t.text}</span>
              <button
                type="button"
                onClick={() => dismissToast(t.id)}
                aria-label="关闭提示"
                className="opacity-70 hover:opacity-100 cursor-pointer shrink-0"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function ArchiveShell() {
  const {
    members,
    achievements,
    visibleAchievements,
    perspective,
    setPerspective,
    activeMember,
    loading,
    authRequired,
    authenticated,
    logoutSession,
    errorBanner,
    toasts,
    dismissToast,
  } = useArchive();

  const [activeTab, setActiveTab] = useState<ViewTab>(() => readTabFromUrl());
  const [invokeSubTab, setInvokeSubTab] = useState<WorkbenchTab>(() => readSubTabFromUrl());
  const [recordsDrillFilter, setRecordsDrillFilter] = useState<RecordsDrillFilter | null>(null);
  const [invokePreselectedIds, setInvokePreselectedIds] = useState<string[] | null>(null);

  const [selectedAchievementId, setSelectedAchievementId] = useState<string | null>(() => getQueryParam('id'));
  const [detailContextIds, setDetailContextIds] = useState<string[]>([]);
  const selectedAchievement = selectedAchievementId
    ? achievements.find((a) => a.id === selectedAchievementId) || null
    : null;

  const detailNavigationList = useMemo(() => {
    if (detailContextIds.length === 0) return visibleAchievements;
    const byId = new Map(achievements.map((a) => [a.id, a]));
    const resolved = detailContextIds
      .map((id) => byId.get(id))
      .filter((item): item is Achievement => Boolean(item));
    return resolved.length > 0 ? resolved : visibleAchievements;
  }, [detailContextIds, achievements, visibleAchievements]);

  const [formOpen, setFormOpen] = useState(false);
  const [editingAchievementId, setEditingAchievementId] = useState<string | null>(null);
  const [templateAchievement, setTemplateAchievement] = useState<Achievement | null>(null);
  const editingAchievement = editingAchievementId
    ? achievements.find((a) => a.id === editingAchievementId) || null
    : null;
  const [presetCategory, setPresetCategory] = useState<AchievementCategory | undefined>(undefined);
  const [membersDrawerOpen, setMembersDrawerOpen] = useState(false);

  // Restore perspective from ?member= once members are loaded
  const appliedInitialMemberRef = useRef(false);
  useEffect(() => {
    if (loading || appliedInitialMemberRef.current) return;
    appliedInitialMemberRef.current = true;
    const raw = getQueryParam('member');
    if (raw && members.some((m) => m.id === raw)) {
      setPerspective(raw);
    }
  }, [loading, members, setPerspective]);

  // Keep URL synced when perspective changes
  useEffect(() => {
    if (!appliedInitialMemberRef.current) return;
    updateQuery({ member: perspective === 'all' ? null : perspective });
  }, [perspective]);

  // Sync browser Back/Forward with tab, sub, id, member
  useEffect(() => {
    return onQueryChange(() => {
      setActiveTab(readTabFromUrl());
      setInvokeSubTab(readSubTabFromUrl());
      setSelectedAchievementId(getQueryParam('id'));
      const m = getQueryParam('member');
      if (!m) {
        setPerspective('all');
      } else if (members.some((item) => item.id === m)) {
        setPerspective(m);
      }
    });
  }, [members, setPerspective]);

  const navigateTab = useCallback((nextTab: ViewTab, sub?: WorkbenchTab) => {
    setActiveTab(nextTab);
    if (nextTab === 'invoke' && sub) {
      setInvokeSubTab(sub);
    }
    updateQuery(
      {
        tab: nextTab === 'overview' ? null : nextTab,
        sub: nextTab === 'invoke' && sub && sub !== 'invoke' ? sub : null,
      },
      { push: true }
    );
  }, []);

  const openCreateForm = (cat?: AchievementCategory) => {
    setEditingAchievementId(null);
    setTemplateAchievement(null);
    setPresetCategory(cat);
    setFormOpen(true);
  };

  const openEditForm = (ach: Achievement) => {
    setEditingAchievementId(ach.id);
    setTemplateAchievement(null);
    setPresetCategory(ach.category);
    setFormOpen(true);
  };

  const openTemplateCreateForm = (template: Achievement) => {
    setEditingAchievementId(null);
    setTemplateAchievement(template);
    setPresetCategory(template.category);
    setFormOpen(true);
  };

  const handleSelectAchievement = useCallback(
    (ach: Achievement, contextList?: Achievement[]) => {
      setSelectedAchievementId(ach.id);
      setDetailContextIds((contextList || visibleAchievements).map((item) => item.id));
      updateQuery({ id: ach.id }, { push: true });
    },
    [visibleAchievements]
  );

  const handleCloseDetail = useCallback(() => {
    setSelectedAchievementId(null);
    updateQuery({ id: null }, { push: true });
  }, []);

  const handleNavigateDetail = useCallback((next: Achievement) => {
    setSelectedAchievementId(next.id);
    updateQuery({ id: next.id });
  }, []);

  const handleDrillRecords = useCallback((filter?: Omit<RecordsDrillFilter, 'nonce'>) => {
    setRecordsDrillFilter((prev) => ({
      ...(filter || {}),
      nonce: (prev?.nonce || 0) + 1,
    }));
    setActiveTab('records');
    updateQuery({ tab: 'records' }, { push: true });
  }, []);

  const handleDrillTag = useCallback(
    (tag: string) => {
      setSelectedAchievementId(null);
      updateQuery({ id: null });
      handleDrillRecords({ tag });
    },
    [handleDrillRecords]
  );

  const handleSendToInvoke = useCallback((achievementIds: string[]) => {
    setInvokePreselectedIds(achievementIds);
    setInvokeSubTab('invoke');
    setActiveTab('invoke');
    updateQuery({ tab: 'invoke', sub: null }, { push: true });
  }, []);

  const handleOpenImport = useCallback(() => {
    navigateTab('invoke', 'migrate');
  }, [navigateTab]);

  // Global Cmd+K / Ctrl+K shortcut: jump to Records search WITHOUT clearing existing filters
  useEffect(() => {
    const handleGlobalKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setSelectedAchievementId(null);
        setMembersDrawerOpen(false);
        updateQuery({ id: null });
        handleDrillRecords({ focusSearch: true });
      }
    };
    window.addEventListener('keydown', handleGlobalKeyDown);
    return () => window.removeEventListener('keydown', handleGlobalKeyDown);
  }, [handleDrillRecords]);

  const navItems: Array<{ id: ViewTab; label: string }> = [
    { id: 'overview', label: '总览' },
    { id: 'records', label: '成果档案' },
    { id: 'analytics', label: '统计' },
    { id: 'invoke', label: '调用与接口' },
  ];

  if (authRequired && !authenticated) {
    return <AccessTokenGate />;
  }

  return (
    <div className="min-h-screen bg-[#F8F6F1] text-[#1C1917] flex flex-col">
      {/* Editorial Masthead Top Rule (3px Ink) + Strict 3-Zone Top Bar */}
      <header className="sticky top-0 z-30 bg-[#F8F6F1]/95 backdrop-blur-xs border-t-[3px] border-t-[#1C1917] border-b border-b-[#E2DDD3]">
        <div className="max-w-[1200px] mx-auto px-5 sm:px-8 h-16 flex items-center justify-between gap-8">
          <button
            type="button"
            onClick={() => navigateTab('overview')}
            className="font-editorial text-xl font-semibold tracking-tight text-[#1C1917] whitespace-nowrap shrink-0 cursor-pointer"
          >
            纪年录
          </button>

          <nav
            role="tablist"
            aria-label="主导航"
            className="flex items-center gap-5 sm:gap-7 overflow-x-auto no-scrollbar"
          >
            {navItems.map((item) => {
              const active = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => navigateTab(item.id, item.id === 'invoke' ? 'invoke' : undefined)}
                  className={`py-1 text-sm font-medium transition-colors whitespace-nowrap shrink-0 border-b cursor-pointer ${
                    active
                      ? 'text-[#1C1917] border-[#1C1917]'
                      : 'text-[#57534E] border-transparent hover:text-[#1C1917] hover:border-[#D6D0C4]'
                  }`}
                >
                  {item.label}
                </button>
              );
            })}
          </nav>

          <button
            type="button"
            onClick={() => openCreateForm()}
            className="inline-flex items-center gap-1.5 h-9 px-4 text-xs sm:text-sm font-medium bg-[#1C1917] text-[#F8F6F1] hover:bg-[#292524] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Plus className="w-4 h-4" aria-hidden="true" />
            录入成果
          </button>
        </div>
      </header>

      {/* Operational Utility Ribbon */}
      <div className="border-b border-[#E2DDD3] bg-[#EFECE5]/65">
        <div className="max-w-[1200px] mx-auto px-5 sm:px-8 min-h-11 py-1.5 flex flex-wrap items-center justify-between gap-3 text-xs">
          <div className="flex flex-wrap items-center gap-3">
            <PerspectiveSelector
              perspective={perspective}
              onSelect={setPerspective}
              members={members}
              achievements={achievements}
            />

            <span aria-hidden="true" className="text-[#D6D0C4] hidden sm:inline">
              /
            </span>

            <button
              type="button"
              onClick={() => setMembersDrawerOpen(true)}
              className="inline-flex items-center gap-1.5 h-7 text-[#57534E] hover:text-[#1C1917] transition-colors whitespace-nowrap cursor-pointer"
            >
              <Users className="w-3.5 h-3.5" aria-hidden="true" />
              成员名录（{members.length}）
            </button>
          </div>

          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => handleDrillRecords({ focusSearch: true })}
              title="快速检索（Ctrl+K / ⌘K，保留当前筛选）"
              className="inline-flex items-center gap-1.5 h-7 text-[#57534E] hover:text-[#1C1917] transition-colors whitespace-nowrap cursor-pointer"
            >
              <Search className="w-3.5 h-3.5" aria-hidden="true" />
              <span>检索</span>
              <kbd className="hidden sm:inline-flex items-center h-5 px-1.5 text-[10px] font-mono bg-white border border-[#E2DDD3] text-[#78716C]">
                ⌘K
              </kbd>
            </button>

            {authRequired && (
              <>
                <span aria-hidden="true" className="text-[#D6D0C4]">
                  /
                </span>
                <button
                  type="button"
                  onClick={() => void logoutSession()}
                  title="锁定并退出当前会话"
                  className="inline-flex items-center gap-1 h-7 text-[#57534E] hover:text-[#1C1917] transition-colors whitespace-nowrap cursor-pointer"
                >
                  <Lock className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>锁定</span>
                </button>
              </>
            )}
          </div>
        </div>
      </div>

      {/* Persistent single-member perspective banner so users never forget they are filtered */}
      {activeMember && (
        <div className="border-b border-[#CBD5E1] bg-[#EEF2F7] text-[#1E3A5F]">
          <div className="max-w-[1200px] mx-auto px-5 sm:px-8 py-2 flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="inline-flex items-center gap-2">
              <UserCheck className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              <span>
                当前为个人视角：仅显示与 <strong className="font-semibold">{activeMember.name}</strong> 相关的{' '}
                {visibleAchievements.length} 项成果（共 {achievements.length} 项）
              </span>
            </div>
            <button
              type="button"
              onClick={() => setPerspective('all')}
              className="inline-flex items-center gap-1 px-2.5 py-0.5 font-medium bg-white border border-[#CBD5E1] text-[#1E3A5F] hover:bg-[#1E3A5F] hover:text-white transition-colors cursor-pointer"
            >
              切回全员
            </button>
          </div>
        </div>
      )}

      {/* Main Content */}
      <main className="flex-1 max-w-[1200px] w-full mx-auto px-5 sm:px-8 py-10">
        {errorBanner && (
          <div className="mb-8 bg-[#FEF2F2] border border-[#FECACA] px-5 py-3 text-sm text-[#991B1B]">
            {errorBanner}
          </div>
        )}

        {activeTab === 'overview' && (
          <OverviewView
            onSelectAchievement={handleSelectAchievement}
            onOpenCreate={() => openCreateForm()}
            onOpenMembers={() => setMembersDrawerOpen(true)}
            onDrillRecords={handleDrillRecords}
            onNavigateInvoke={handleOpenImport}
          />
        )}

        {activeTab === 'records' && (
          <RecordsView
            drillFilter={recordsDrillFilter}
            onSelectAchievement={handleSelectAchievement}
            onOpenCreate={(cat) => openCreateForm(cat)}
            onSendToInvoke={handleSendToInvoke}
            onOpenImport={handleOpenImport}
          />
        )}

        {activeTab === 'analytics' && (
          <AnalyticsView
            onDrillRecords={handleDrillRecords}
            onOpenCreate={() => openCreateForm()}
            onNavigateInvoke={handleOpenImport}
          />
        )}

        {activeTab === 'invoke' && (
          <InvokeAndMigrateView
            initialSubTab={invokeSubTab}
            preselectedIds={invokePreselectedIds}
            onClearPreselected={() => setInvokePreselectedIds(null)}
          />
        )}
      </main>

      {/* Drawers */}
      <AchievementDetailDrawer
        achievement={selectedAchievement}
        navigationList={detailNavigationList}
        onNavigate={handleNavigateDetail}
        onClose={handleCloseDetail}
        onEdit={(ach) => openEditForm(ach)}
        onCreateFromTemplate={(tpl) => openTemplateCreateForm(tpl)}
        onDrillTag={handleDrillTag}
      />

      <AchievementFormDrawer
        open={formOpen}
        editing={editingAchievement}
        template={templateAchievement}
        presetCategory={presetCategory}
        onClose={() => setFormOpen(false)}
      />

      <MemberDirectoryDrawer
        open={membersDrawerOpen}
        onClose={() => setMembersDrawerOpen(false)}
      />

      {/* Toasts (with optional action buttons like 撤销 / 载入最新) */}
      {toasts.length > 0 && (
        <div
          aria-live="polite"
          className="fixed bottom-6 right-6 z-50 flex flex-col gap-2 max-w-md"
        >
          {toasts.map((t) => (
            <div
              key={t.id}
              className={`px-4 py-2.5 text-xs shadow-sm border flex items-center justify-between gap-3 ${
                t.tone === 'error'
                  ? 'bg-[#FEF2F2] border-[#FECACA] text-[#991B1B]'
                  : t.tone === 'success'
                    ? 'bg-[#1C1917] border-[#1C1917] text-[#F8F6F1]'
                    : 'bg-white border-[#E2DDD3] text-[#1C1917]'
              }`}
            >
              <span className="leading-relaxed">{t.text}</span>
              <div className="flex items-center gap-2 shrink-0">
                {t.action && (
                  <button
                    type="button"
                    onClick={() => {
                      const fn = t.action!.onAction;
                      dismissToast(t.id);
                      fn();
                    }}
                    className={`px-2 py-0.5 font-medium underline underline-offset-2 cursor-pointer ${
                      t.tone === 'success'
                        ? 'text-[#FDE68A] hover:text-white'
                        : t.tone === 'error'
                          ? 'text-[#991B1B] hover:text-[#7F1D1D]'
                          : 'text-[#1E3A5F] hover:text-[#1C1917]'
                    }`}
                  >
                    {t.action.label}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => dismissToast(t.id)}
                  aria-label="关闭提示"
                  className="opacity-70 hover:opacity-100 cursor-pointer shrink-0"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <ArchiveProvider>
        <ArchiveShell />
      </ArchiveProvider>
    </ErrorBoundary>
  );
}
