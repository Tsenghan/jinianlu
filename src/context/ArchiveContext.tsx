import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import {
  Achievement,
  AchievementAttachment,
  ActivePerspective,
  ArchiveWorkspace,
  MemberProfile,
  TrashEntry,
} from '../types/archive';
import {
  ApiError,
  BackupInfo,
  BulkPatch,
  ImportOptions,
  ImportPreview,
  MemberImpact,
  apiRepository,
} from '../lib/repository';
import { sanitizeAchievementInput, sanitizeMemberInput } from '../lib/validation';
import { canonicalizeMemberName } from '../lib/dataHygiene';

export interface ToastAction {
  label: string;
  onAction: () => void;
}

export interface ToastMessage {
  id: string;
  text: string;
  tone: 'success' | 'info' | 'error';
  action?: ToastAction;
}

export type SaveResult<T> =
  | { ok: true; data: T }
  | { ok: false; error: string; code?: 'VALIDATION' | 'CONFLICT' | 'SERVER' };

interface ArchiveContextValue {
  workspace: ArchiveWorkspace | null;
  loading: boolean;
  /** True while at least one write request is in flight. */
  syncing: boolean;
  errorBanner: string | null;

  authRequired: boolean;
  authenticated: boolean;
  loginWithToken: (token: string) => Promise<boolean>;
  logoutSession: () => Promise<void>;

  members: MemberProfile[];
  achievements: Achievement[];

  perspective: ActivePerspective;
  setPerspective: (p: ActivePerspective) => void;
  activeMember: MemberProfile | null;
  visibleAchievements: Achievement[];

  updateWorkspaceInfo: (name: string, description: string) => Promise<void>;

  saveMember: (input: Partial<MemberProfile>, existingId?: string) => Promise<MemberProfile | null>;
  /** How many achievements are touched if the member is removed (nothing is changed). */
  getMemberRemovalImpact: (memberId: string) => Promise<MemberImpact | null>;
  /** Removes the member profile; their author entries stay as external authors (name/rank kept). */
  removeMember: (memberId: string) => Promise<boolean>;
  /** Batch version of removeMember (\"转为外部作者\"). */
  convertMembersToExternal: (memberIds: string[]) => Promise<number>;
  /** Merges `sourceId` into `targetId` (source name becomes an alias of target). */
  mergeMembers: (sourceId: string, targetId: string) => Promise<boolean>;

  saveAchievement: (input: Partial<Achievement>, existingId?: string) => Promise<Achievement | null>;
  /** Same as saveAchievement but returns the error so forms can render it inline. */
  saveAchievementDetailed: (
    input: Partial<Achievement>,
    existingId?: string
  ) => Promise<SaveResult<Achievement>>;
  toggleFeaturedForMember: (achievementId: string, memberId: string) => Promise<void>;
  /** Sets / clears the featured flag for many achievements at once (single toast). */
  bulkSetFeatured: (ids: string[], memberId: string, featured: boolean) => Promise<boolean>;
  /** Moves to recycle bin; shows an \"撤销\" toast. Resolves true on success. */
  removeAchievement: (achievementId: string) => Promise<boolean>;
  restoreAchievement: (achievementId: string) => Promise<boolean>;
  bulkDeleteAchievements: (ids: string[]) => Promise<boolean>;
  bulkUpdateAchievements: (ids: string[], patch: BulkPatch) => Promise<boolean>;
  listTrash: () => Promise<TrashEntry[]>;
  purgeTrash: (achievementId?: string) => Promise<boolean>;

  uploadAttachment: (
    file: File,
    label: string,
    achievementId?: string,
    onProgress?: (fraction: number) => void
  ) => Promise<AchievementAttachment | null>;
  updateAttachmentLabel: (attachmentId: string, label: string) => Promise<boolean>;
  deleteAttachment: (attachmentId: string) => Promise<boolean>;

  clearAllArchiveData: () => Promise<boolean>;
  loadDemoArchiveData: () => Promise<boolean>;
  /** Parses + analyses an import file on the server without writing anything. */
  previewImport: (rawText: string, options: ImportOptions) => Promise<ImportPreview | null>;
  commitImport: (rawText: string, options: ImportOptions) => Promise<boolean>;
  /** @deprecated use commitImport */
  importSnapshotJson: (rawText: string, replaceExisting: boolean) => Promise<boolean>;

  listBackups: () => Promise<BackupInfo[]>;
  createBackup: () => Promise<boolean>;
  restoreBackup: (name: string) => Promise<boolean>;

  refreshData: () => Promise<void>;

  toasts: ToastMessage[];
  pushToast: (text: string, tone?: ToastMessage['tone'], action?: ToastAction) => void;
  dismissToast: (id: string) => void;
}

const ArchiveContext = createContext<ArchiveContextValue | null>(null);
const ARCHIVE_ID = 'local_default';
const ACTOR_UID = 'local_admin';

function sortByDateDesc(list: Achievement[]): Achievement[] {
  return [...list].sort((a, b) => b.date.localeCompare(a.date));
}

function errorMessage(err: unknown, fallback: string): string {
  return err instanceof Error && err.message ? err.message : fallback;
}

function parseJsonPayload(rawText: string): { ok: true; data: Record<string, unknown> } | { ok: false; error: string } {
  try {
    const data = JSON.parse(rawText) as unknown;
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      return { ok: false, error: '导入文件格式不正确：根节点应为 JSON 对象' };
    }
    return { ok: true, data: data as Record<string, unknown> };
  } catch {
    return { ok: false, error: 'JSON 解析失败，请检查文件内容是否完整' };
  }
}

export function ArchiveProvider({ children }: { children: React.ReactNode }) {
  const [workspace, setWorkspace] = useState<ArchiveWorkspace | null>(null);
  const [members, setMembers] = useState<MemberProfile[]>([]);
  const [achievements, setAchievements] = useState<Achievement[]>([]);
  const [perspective, setPerspective] = useState<ActivePerspective>('all');

  const [loading, setLoading] = useState(true);
  const [pendingCount, setPendingCount] = useState(0);
  const [authRequired, setAuthRequired] = useState(false);
  const [authenticated, setAuthenticated] = useState(true);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [toasts, setToasts] = useState<ToastMessage[]>([]);

  const achievementsRef = useRef<Achievement[]>([]);
  achievementsRef.current = achievements;
  const membersRef = useRef<MemberProfile[]>([]);
  membersRef.current = members;

  const syncing = pendingCount > 0;

  const pushToast = useCallback(
    (text: string, tone: ToastMessage['tone'] = 'info', action?: ToastAction) => {
      const id = `t_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      setToasts((prev) => [...prev.slice(-2), { id, text, tone, action }]);
      window.setTimeout(
        () => {
          setToasts((prev) => prev.filter((item) => item.id !== id));
        },
        action ? 8000 : tone === 'error' ? 6000 : 3200
      );
    },
    []
  );

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((item) => item.id !== id));
  }, []);

  /** Wraps a write so the global `syncing` flag is accurate with concurrent requests. */
  const track = useCallback(async <T,>(fn: () => Promise<T>): Promise<T> => {
    setPendingCount((n) => n + 1);
    try {
      return await fn();
    } finally {
      setPendingCount((n) => Math.max(0, n - 1));
    }
  }, []);

  const loadAll = useCallback(async (opts?: { silent?: boolean }) => {
    if (!opts?.silent) {
      setLoading(true);
      setErrorBanner(null);
    }
    try {
      const auth = await apiRepository.getAuthStatus();
      setAuthRequired(auth.authRequired);
      setAuthenticated(auth.authenticated);
      if (auth.authRequired && !auth.authenticated) return;

      const [ws, mems, achs] = await Promise.all([
        apiRepository.ensureWorkspace(),
        apiRepository.listMembers(),
        apiRepository.listAchievements(),
      ]);

      setWorkspace(ws);
      setMembers(mems);
      setAchievements(sortByDateDesc(achs));
      setErrorBanner(null);
      setPerspective((prev) => (prev === 'all' || mems.some((m) => m.id === prev) ? prev : 'all'));
    } catch (err) {
      if (!opts?.silent) setErrorBanner(errorMessage(err, '无法连接本地数据服务，请检查服务是否已启动'));
    } finally {
      if (!opts?.silent) setLoading(false);
    }
  }, []);

  const refreshData = useCallback(() => loadAll(), [loadAll]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  // Session expiry -> fall back to the token gate instead of generic \"save failed\" toasts.
  useEffect(() => {
    apiRepository.onUnauthorized = () => {
      setAuthenticated(false);
      pushToast('会话已过期，请重新输入访问口令', 'error');
    };
    return () => {
      apiRepository.onUnauthorized = null;
    };
  }, [pushToast]);

  // Live updates: changes made in other tabs / by AI agents via the API are pulled in automatically.
  useEffect(() => {
    if (loading || (authRequired && !authenticated)) return;
    let refreshTimer: number | null = null;
    const scheduleRefresh = () => {
      if (refreshTimer) window.clearTimeout(refreshTimer);
      refreshTimer = window.setTimeout(() => void loadAll({ silent: true }), 400);
    };
    const handleRevision = (rev: number) => {
      if (rev > apiRepository.lastRevision) {
        apiRepository.lastRevision = rev;
        scheduleRefresh();
      }
    };

    let source: EventSource | null = null;
    if (typeof EventSource !== 'undefined') {
      source = new EventSource('/api/v1/events');
      source.addEventListener('change', (e) => {
        try {
          handleRevision(Number(JSON.parse((e as MessageEvent).data).rev));
        } catch {
          // ignore malformed events
        }
      });
      source.addEventListener('hello', (e) => {
        try {
          const rev = Number(JSON.parse((e as MessageEvent).data).rev);
          if (apiRepository.lastRevision === 0) apiRepository.lastRevision = rev;
          else handleRevision(rev);
        } catch {
          // ignore
        }
      });
    }

    const onVisible = () => {
      if (document.visibilityState !== 'visible') return;
      apiRepository
        .getRevision()
        .then((r) => handleRevision(r.rev))
        .catch(() => undefined);
    };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', onVisible);

    return () => {
      source?.close();
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', onVisible);
      if (refreshTimer) window.clearTimeout(refreshTimer);
    };
  }, [loading, authRequired, authenticated, loadAll]);

  const activeMember = useMemo(() => {
    if (perspective === 'all') return null;
    return members.find((m) => m.id === perspective) || null;
  }, [perspective, members]);

  const visibleAchievements = useMemo(() => {
    if (!activeMember) return achievements;
    return achievements.filter(
      (a) =>
        a.memberIds.includes(activeMember.id) ||
        a.contributors.some((c) => c.memberId === activeMember.id)
    );
  }, [achievements, activeMember]);

  const upsertAchievements = useCallback((list: Achievement[]) => {
    if (list.length === 0) return;
    const byId = new Map(list.map((a) => [a.id, a]));
    setAchievements((prev) => {
      const seen = new Set<string>();
      const next = prev.map((a) => {
        const repl = byId.get(a.id);
        if (repl) {
          seen.add(a.id);
          return repl;
        }
        return a;
      });
      for (const a of list) if (!seen.has(a.id)) next.push(a);
      return sortByDateDesc(next);
    });
  }, []);

  const updateWorkspaceInfo = useCallback(
    async (name: string, description: string) => {
      await track(async () => {
        try {
          const ws = await apiRepository.updateWorkspace(name, description);
          setWorkspace(ws);
          pushToast('已保存档案室信息', 'success');
        } catch (err) {
          pushToast(errorMessage(err, '保存失败'), 'error');
        }
      });
    },
    [track, pushToast]
  );

  const saveMember = useCallback(
    async (input: Partial<MemberProfile>, existingId?: string): Promise<MemberProfile | null> => {
      const targetArchiveId = workspace?.id || ARCHIVE_ID;
      const existing = existingId ? membersRef.current.find((m) => m.id === existingId) : undefined;
      const sanitized = sanitizeMemberInput(input, targetArchiveId, ACTOR_UID, existing);
      if (!sanitized.valid) {
        pushToast(sanitized.error, 'error');
        return null;
      }

      if (!existing) {
        const targetCanonName = canonicalizeMemberName(sanitized.data.name);
        const duplicateByName = membersRef.current.find(
          (m) => canonicalizeMemberName(m.name) === targetCanonName
        );
        if (duplicateByName) {
          pushToast(`成员「${duplicateByName.name}」已存在，已自动复用`, 'info');
          return duplicateByName;
        }
      }

      return track(async () => {
        try {
          const saved = await apiRepository.saveMember(sanitized.data, !existing);
          setMembers((prev) =>
            prev.some((m) => m.id === saved.id) ? prev.map((m) => (m.id === saved.id ? saved : m)) : [...prev, saved]
          );
          if (existing && existing.name !== saved.name) {
            setAchievements((prev) =>
              prev.map((a) =>
                a.contributors.some((c) => c.memberId === existing.id)
                  ? {
                      ...a,
                      contributors: a.contributors.map((c) =>
                        c.memberId === existing.id ? { ...c, name: saved.name } : c
                      ),
                    }
                  : a
              )
            );
          }
          pushToast(existing ? `已更新「${saved.name}」` : `已新建「${saved.name}」`, 'success');
          return saved;
        } catch (err) {
          pushToast(errorMessage(err, '保存成员失败'), 'error');
          return null;
        }
      });
    },
    [workspace, track, pushToast]
  );

  const getMemberRemovalImpact = useCallback(async (memberId: string) => {
    try {
      return await apiRepository.getMemberRemovalImpact(memberId);
    } catch {
      return null;
    }
  }, []);

  const applyMemberDetachLocally = useCallback((memberId: string) => {
    setMembers((prev) => prev.filter((m) => m.id !== memberId));
    setAchievements((prev) =>
      prev.map((a) => {
        const touches =
          a.memberIds.includes(memberId) ||
          a.contributors.some((c) => c.memberId === memberId) ||
          a.featuredByMemberIds.includes(memberId);
        if (!touches) return a;
        return {
          ...a,
          contributors: a.contributors.map((c) => (c.memberId === memberId ? { ...c, memberId: '' } : c)),
          memberIds: a.memberIds.filter((id) => id !== memberId),
          featuredByMemberIds: a.featuredByMemberIds.filter((id) => id !== memberId),
        };
      })
    );
    setPerspective((p) => (p === memberId ? 'all' : p));
  }, []);

  const removeMember = useCallback(
    async (memberId: string): Promise<boolean> => {
      const target = membersRef.current.find((m) => m.id === memberId);
      return track(async () => {
        try {
          const res = await apiRepository.deleteMember(memberId);
          applyMemberDetachLocally(memberId);
          pushToast(
            `已移除「${target?.name || memberId}」，其 ${res.affected} 项成果中的署名已保留为外部作者`,
            'info'
          );
          return true;
        } catch (err) {
          pushToast(errorMessage(err, '删除成员失败'), 'error');
          return false;
        }
      });
    },
    [track, pushToast, applyMemberDetachLocally]
  );

  const convertMembersToExternal = useCallback(
    async (memberIds: string[]): Promise<number> => {
      return track(async () => {
        let done = 0;
        for (const id of memberIds) {
          try {
            await apiRepository.deleteMember(id);
            applyMemberDetachLocally(id);
            done += 1;
          } catch (err) {
            pushToast(errorMessage(err, '转换失败'), 'error');
            break;
          }
        }
        if (done > 0) pushToast(`已将 ${done} 位成员转为外部作者（署名与排名保留，不再计入统计）`, 'success');
        return done;
      });
    },
    [track, pushToast, applyMemberDetachLocally]
  );

  const mergeMembers = useCallback(
    async (sourceId: string, targetId: string): Promise<boolean> => {
      const source = membersRef.current.find((m) => m.id === sourceId);
      const target = membersRef.current.find((m) => m.id === targetId);
      return track(async () => {
        try {
          const res = await apiRepository.mergeMember(sourceId, targetId);
          setPerspective((p) => (p === sourceId ? targetId : p));
          await loadAll({ silent: true });
          pushToast(
            `已将「${source?.name}」合并到「${target?.name}」，更新 ${res.affected} 项成果`,
            'success'
          );
          return true;
        } catch (err) {
          pushToast(errorMessage(err, '合并失败'), 'error');
          return false;
        }
      });
    },
    [track, pushToast, loadAll]
  );

  const saveAchievementDetailed = useCallback(
    async (input: Partial<Achievement>, existingId?: string): Promise<SaveResult<Achievement>> => {
      const targetArchiveId = workspace?.id || ARCHIVE_ID;
      const existing = existingId ? achievementsRef.current.find((a) => a.id === existingId) : undefined;
      const sanitized = sanitizeAchievementInput(input, targetArchiveId, ACTOR_UID, existing);
      if (!sanitized.valid) {
        return { ok: false, error: sanitized.error, code: 'VALIDATION' };
      }

      return track(async () => {
        try {
          let saved: Achievement;
          if (existing) {
            saved = await apiRepository.updateAchievement(sanitized.data, existing.updatedAt);
          } else {
            const res = await apiRepository.createAchievement(sanitized.data);
            saved = res.achievement;
            if (res.createdMembers.length > 0) {
              setMembers((prev) => [...prev, ...res.createdMembers.filter((m) => !prev.some((p) => p.id === m.id))]);
            }
          }
          upsertAchievements([saved]);
          const linkedCount = saved.memberIds.length;
          const externalCount = saved.contributors.length - saved.contributors.filter((c) => c.memberId).length;
          pushToast(
            `${existing ? '已更新' : '已录入'}（关联 ${linkedCount} 位成员${externalCount ? `，外部作者 ${externalCount} 人` : ''}）`,
            'success'
          );
          return { ok: true, data: saved };
        } catch (err) {
          if (err instanceof ApiError && err.code === 'CONFLICT') {
            return {
              ok: false,
              code: 'CONFLICT',
              error: '这条成果已在其他页面或由 Agent 修改过。请复制你的改动后重新载入最新版本，以免覆盖他人的修改。',
            };
          }
          return { ok: false, code: 'SERVER', error: errorMessage(err, '保存成果失败') };
        }
      });
    },
    [workspace, track, pushToast, upsertAchievements]
  );

  const saveAchievement = useCallback(
    async (input: Partial<Achievement>, existingId?: string): Promise<Achievement | null> => {
      const res = await saveAchievementDetailed(input, existingId);
      if (res.ok) return res.data;
      pushToast(
        res.error,
        'error',
        res.code === 'CONFLICT' ? { label: '载入最新', onAction: () => void loadAll() } : undefined
      );
      return null;
    },
    [saveAchievementDetailed, pushToast, loadAll]
  );

  const toggleFeaturedForMember = useCallback(
    async (achievementId: string, memberId: string) => {
      const existing = achievementsRef.current.find((a) => a.id === achievementId);
      if (!existing) return;
      const willFeature = !existing.featuredByMemberIds.includes(memberId);
      // Optimistic update for instant feedback; rolled back on failure.
      upsertAchievements([
        {
          ...existing,
          featuredByMemberIds: willFeature
            ? [...existing.featuredByMemberIds, memberId]
            : existing.featuredByMemberIds.filter((id) => id !== memberId),
        },
      ]);
      await track(async () => {
        try {
          const saved = await apiRepository.setFeatured(achievementId, memberId, willFeature);
          upsertAchievements([saved]);
          pushToast(willFeature ? '已设为代表作' : '已取消代表作', 'info');
        } catch (err) {
          upsertAchievements([existing]);
          pushToast(errorMessage(err, '操作失败'), 'error');
        }
      });
    },
    [track, pushToast, upsertAchievements]
  );

  const bulkSetFeatured = useCallback(
    async (ids: string[], memberId: string, featured: boolean): Promise<boolean> => {
      const targets = achievementsRef.current.filter(
        (a) =>
          ids.includes(a.id) &&
          a.memberIds.includes(memberId) &&
          a.featuredByMemberIds.includes(memberId) !== featured
      );
      if (targets.length === 0) return true;
      return track(async () => {
        let done = 0;
        for (const a of targets) {
          try {
            const saved = await apiRepository.setFeatured(a.id, memberId, featured);
            upsertAchievements([saved]);
            done += 1;
          } catch (err) {
            pushToast(errorMessage(err, '操作失败'), 'error');
            break;
          }
        }
        if (done > 0) pushToast(`${featured ? '已将' : '已取消'} ${done} 项${featured ? '设为代表作' : '代表作'}`, 'success');
        return done === targets.length;
      });
    },
    [track, pushToast, upsertAchievements]
  );

  const restoreAchievement = useCallback(
    async (achievementId: string): Promise<boolean> => {
      return track(async () => {
        try {
          const restored = await apiRepository.restoreAchievement(achievementId);
          upsertAchievements([restored]);
          pushToast(`已恢复「${restored.title}」`, 'success');
          return true;
        } catch (err) {
          pushToast(errorMessage(err, '恢复失败'), 'error');
          return false;
        }
      });
    },
    [track, pushToast, upsertAchievements]
  );

  const removeAchievement = useCallback(
    async (achievementId: string): Promise<boolean> => {
      const target = achievementsRef.current.find((a) => a.id === achievementId);
      return track(async () => {
        try {
          await apiRepository.deleteAchievement(achievementId);
          setAchievements((prev) => prev.filter((a) => a.id !== achievementId));
          pushToast(`已将「${target?.title || '成果'}」移至回收站`, 'info', {
            label: '撤销',
            onAction: () => void restoreAchievement(achievementId),
          });
          return true;
        } catch (err) {
          pushToast(errorMessage(err, '删除失败'), 'error');
          return false;
        }
      });
    },
    [track, pushToast, restoreAchievement]
  );

  const bulkDeleteAchievements = useCallback(
    async (ids: string[]): Promise<boolean> => {
      if (ids.length === 0) return false;
      return track(async () => {
        try {
          const deleted = await apiRepository.bulkDelete(ids);
          const deletedSet = new Set(deleted);
          setAchievements((prev) => prev.filter((a) => !deletedSet.has(a.id)));
          pushToast(`已将 ${deleted.length} 项成果移至回收站`, 'info', {
            label: '撤销',
            onAction: () => {
              void (async () => {
                for (const id of deleted) {
                  try {
                    const restored = await apiRepository.restoreAchievement(id);
                    upsertAchievements([restored]);
                  } catch {
                    // continue restoring the rest
                  }
                }
                pushToast(`已恢复 ${deleted.length} 项成果`, 'success');
              })();
            },
          });
          return true;
        } catch (err) {
          pushToast(errorMessage(err, '批量删除失败'), 'error');
          return false;
        }
      });
    },
    [track, pushToast, upsertAchievements]
  );

  const bulkUpdateAchievements = useCallback(
    async (ids: string[], patch: BulkPatch): Promise<boolean> => {
      if (ids.length === 0) return false;
      return track(async () => {
        try {
          const updated = await apiRepository.bulkUpdate(ids, patch);
          upsertAchievements(updated);
          pushToast(`已批量更新 ${updated.length} 项成果`, 'success');
          return true;
        } catch (err) {
          pushToast(errorMessage(err, '批量更新失败'), 'error');
          return false;
        }
      });
    },
    [track, pushToast, upsertAchievements]
  );

  const listTrash = useCallback(async (): Promise<TrashEntry[]> => {
    try {
      return await apiRepository.listTrash();
    } catch (err) {
      pushToast(errorMessage(err, '读取回收站失败'), 'error');
      return [];
    }
  }, [pushToast]);

  const purgeTrash = useCallback(
    async (achievementId?: string): Promise<boolean> => {
      return track(async () => {
        try {
          await apiRepository.purgeTrash(achievementId);
          pushToast(achievementId ? '已彻底删除' : '已清空回收站', 'info');
          return true;
        } catch (err) {
          pushToast(errorMessage(err, '操作失败'), 'error');
          return false;
        }
      });
    },
    [track, pushToast]
  );

  const uploadAttachment = useCallback(
    async (
      file: File,
      label: string,
      achievementId?: string,
      onProgress?: (fraction: number) => void
    ): Promise<AchievementAttachment | null> => {
      return track(async () => {
        try {
          const res = await apiRepository.uploadAttachment(file, label, achievementId, onProgress);
          if (res.achievement) upsertAchievements([res.achievement]);
          pushToast(`已上传附件「${res.attachment.name}」`, 'success');
          return res.attachment;
        } catch (err) {
          pushToast(errorMessage(err, '上传附件失败'), 'error');
          return null;
        }
      });
    },
    [track, pushToast, upsertAchievements]
  );

  const updateAttachmentLabel = useCallback(
    async (attachmentId: string, label: string): Promise<boolean> => {
      return track(async () => {
        try {
          const res = await apiRepository.updateAttachmentLabel(attachmentId, label);
          if (res.achievement) upsertAchievements([res.achievement]);
          return true;
        } catch (err) {
          pushToast(errorMessage(err, '更新附件标签失败'), 'error');
          return false;
        }
      });
    },
    [track, pushToast, upsertAchievements]
  );

  const deleteAttachment = useCallback(
    async (attachmentId: string): Promise<boolean> => {
      return track(async () => {
        try {
          const res = await apiRepository.deleteAttachment(attachmentId);
          if (res.achievement) {
            upsertAchievements([res.achievement]);
          } else {
            setAchievements((prev) =>
              prev.map((a) =>
                a.attachments?.some((att) => att.id === attachmentId)
                  ? { ...a, attachments: a.attachments.filter((att) => att.id !== attachmentId) }
                  : a
              )
            );
          }
          pushToast('已移除附件', 'info');
          return true;
        } catch (err) {
          pushToast(errorMessage(err, '删除附件失败'), 'error');
          return false;
        }
      });
    },
    [track, pushToast, upsertAchievements]
  );

  const loginWithToken = useCallback(
    async (token: string): Promise<boolean> => {
      return track(async () => {
        try {
          await apiRepository.loginWithToken(token);
          setAuthenticated(true);
          await loadAll();
          pushToast('访问验证通过', 'success');
          return true;
        } catch (err) {
          pushToast(errorMessage(err, '口令验证失败'), 'error');
          return false;
        }
      });
    },
    [track, loadAll, pushToast]
  );

  const logoutSession = useCallback(async () => {
    await track(async () => {
      try {
        await apiRepository.logoutSession();
      } finally {
        setAuthenticated(false);
        setWorkspace(null);
        setMembers([]);
        setAchievements([]);
        pushToast('已锁定退出当前会话', 'info');
      }
    });
  }, [track, pushToast]);

  const clearAllArchiveData = useCallback(async (): Promise<boolean> => {
    return track(async () => {
      try {
        await apiRepository.clearAll();
        setPerspective('all');
        await loadAll();
        pushToast('已清空全部数据（清空前已自动备份，可在「备份与恢复」中找回）', 'success');
        return true;
      } catch (err) {
        pushToast(errorMessage(err, '清空失败'), 'error');
        return false;
      }
    });
  }, [track, loadAll, pushToast]);

  const loadDemoArchiveData = useCallback(async (): Promise<boolean> => {
    return track(async () => {
      try {
        const res = await apiRepository.resetToDemoData();
        setPerspective('all');
        await loadAll();
        pushToast(`已载入 ${res.achievementsCount} 项演示成果与 ${res.membersCount} 位示例成员（原数据已自动备份）`, 'success');
        return true;
      } catch (err) {
        pushToast(errorMessage(err, '载入演示数据失败'), 'error');
        return false;
      }
    });
  }, [track, loadAll, pushToast]);

  const previewImport = useCallback(
    async (rawText: string, options: ImportOptions): Promise<ImportPreview | null> => {
      const parsed = parseJsonPayload(rawText);
      if (!parsed.ok) {
        pushToast(parsed.error, 'error');
        return null;
      }
      return track(async () => {
        try {
          return await apiRepository.importPayload(parsed.data, { ...options, dryRun: true });
        } catch (err) {
          pushToast(errorMessage(err, '解析导入文件失败'), 'error');
          return null;
        }
      });
    },
    [track, pushToast]
  );

  const commitImport = useCallback(
    async (rawText: string, options: ImportOptions): Promise<boolean> => {
      const parsed = parseJsonPayload(rawText);
      if (!parsed.ok) {
        pushToast(parsed.error, 'error');
        return false;
      }
      return track(async () => {
        try {
          const res = await apiRepository.importPayload(parsed.data, options);
          await loadAll();
          pushToast(
            `导入完成：新增 ${res.achievementsNew} 项、更新 ${res.achievementsUpdated} 项成果；新增 ${res.membersNew} 位成员${
              res.externalAuthors ? `；外部作者 ${res.externalAuthors} 人次` : ''
            }（导入前已自动备份）`,
            'success'
          );
          return true;
        } catch (err) {
          pushToast(errorMessage(err, '导入失败'), 'error');
          return false;
        }
      });
    },
    [track, loadAll, pushToast]
  );

  const importSnapshotJson = useCallback(
    (rawText: string, replaceExisting: boolean) => commitImport(rawText, { replaceExisting }),
    [commitImport]
  );

  const listBackups = useCallback(async (): Promise<BackupInfo[]> => {
    try {
      return (await apiRepository.listBackups()).items || [];
    } catch (err) {
      pushToast(errorMessage(err, '读取备份列表失败'), 'error');
      return [];
    }
  }, [pushToast]);

  const createBackup = useCallback(async (): Promise<boolean> => {
    return track(async () => {
      try {
        await apiRepository.createBackup();
        pushToast('已创建备份快照', 'success');
        return true;
      } catch (err) {
        pushToast(errorMessage(err, '备份失败'), 'error');
        return false;
      }
    });
  }, [track, pushToast]);

  const restoreBackup = useCallback(
    async (name: string): Promise<boolean> => {
      return track(async () => {
        try {
          await apiRepository.restoreBackup(name);
          await loadAll();
          pushToast('已从备份恢复（恢复前的状态也已自动备份）', 'success');
          return true;
        } catch (err) {
          pushToast(errorMessage(err, '恢复失败'), 'error');
          return false;
        }
      });
    },
    [track, loadAll, pushToast]
  );

  const value: ArchiveContextValue = {
    workspace,
    loading,
    syncing,
    errorBanner,
    authRequired,
    authenticated,
    loginWithToken,
    logoutSession,
    members,
    achievements,
    perspective,
    setPerspective,
    activeMember,
    visibleAchievements,
    updateWorkspaceInfo,
    saveMember,
    getMemberRemovalImpact,
    removeMember,
    convertMembersToExternal,
    mergeMembers,
    saveAchievement,
    saveAchievementDetailed,
    toggleFeaturedForMember,
    bulkSetFeatured,
    removeAchievement,
    restoreAchievement,
    bulkDeleteAchievements,
    bulkUpdateAchievements,
    listTrash,
    purgeTrash,
    uploadAttachment,
    updateAttachmentLabel,
    deleteAttachment,
    clearAllArchiveData,
    loadDemoArchiveData,
    previewImport,
    commitImport,
    importSnapshotJson,
    listBackups,
    createBackup,
    restoreBackup,
    refreshData,
    toasts,
    pushToast,
    dismissToast,
  };

  return <ArchiveContext.Provider value={value}>{children}</ArchiveContext.Provider>;
}

export function useArchive(): ArchiveContextValue {
  const ctx = useContext(ArchiveContext);
  if (!ctx) throw new Error('useArchive must be used inside ArchiveProvider');
  return ctx;
}
