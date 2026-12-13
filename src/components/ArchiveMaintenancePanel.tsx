import React, { useCallback, useEffect, useState } from 'react';
import { ArchiveRestore, DatabaseBackup, History, RefreshCw, RotateCcw, Trash2 } from 'lucide-react';
import { useArchive } from '../context/ArchiveContext';
import { BackupInfo } from '../lib/repository';
import { CATEGORY_META, TrashEntry } from '../types/archive';

const TRASH_RETENTION_DAYS = 30;

const REASON_LABELS: Record<string, string> = {
  daily: '每日自动',
  manual: '手动',
  'pre-repair': '自动修复前',
  'member-change': '成员变更前',
  'bulk-delete': '批量删除前',
  'purge-trash': '清空回收站前',
  'pre-restore': '恢复前',
  'pre-import': '导入前',
  'pre-import-replace': '覆盖导入前',
  'pre-clear': '清空前',
  'pre-demo': '载入演示前',
};

function reasonLabel(reason: string): string {
  if (!reason) return '备份';
  return REASON_LABELS[reason] || REASON_LABELS[reason.toLowerCase()] || reason;
}

function formatDateTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso || '—';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(
    d.getMinutes()
  )}`;
}

function formatSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '—';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function daysLeft(deletedAt: string): number | null {
  const t = new Date(deletedAt).getTime();
  if (Number.isNaN(t)) return null;
  const elapsed = (Date.now() - t) / 86400000;
  return Math.max(0, Math.ceil(TRASH_RETENTION_DAYS - elapsed));
}

type PendingConfirm =
  | { kind: 'purge-one'; id: string }
  | { kind: 'purge-all' }
  | { kind: 'restore-backup'; name: string }
  | null;

/**
 * Recycle bin + backup/restore management, rendered inside 「档案室设置」.
 * Esc while an inline confirmation is open cancels just that confirmation (captured before the
 * drawer's own Esc handler, which skips events whose default was prevented).
 */
export function ArchiveMaintenancePanel() {
  const {
    listTrash,
    purgeTrash,
    restoreAchievement,
    listBackups,
    createBackup,
    restoreBackup,
    syncing,
  } = useArchive();

  const [trash, setTrash] = useState<TrashEntry[]>([]);
  const [trashLoading, setTrashLoading] = useState(true);
  const [backups, setBackups] = useState<BackupInfo[]>([]);
  const [backupsLoading, setBackupsLoading] = useState(true);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<PendingConfirm>(null);

  const loadTrash = useCallback(async () => {
    setTrashLoading(true);
    try {
      const items = await listTrash();
      setTrash(
        [...items].sort((a, b) => (b.deletedAt || '').localeCompare(a.deletedAt || ''))
      );
    } finally {
      setTrashLoading(false);
    }
  }, [listTrash]);

  const loadBackups = useCallback(async () => {
    setBackupsLoading(true);
    try {
      const items = await listBackups();
      setBackups(
        [...items].sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''))
      );
    } finally {
      setBackupsLoading(false);
    }
  }, [listBackups]);

  useEffect(() => {
    void loadTrash();
    void loadBackups();
    // Load once on mount; explicit refresh buttons handle the rest.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!confirm) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      e.preventDefault();
      setConfirm(null);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [confirm]);

  const run = async (key: string, fn: () => Promise<unknown>) => {
    setBusyKey(key);
    try {
      await fn();
    } finally {
      setBusyKey(null);
    }
  };

  const handleRestoreItem = (id: string) =>
    run(`restore:${id}`, async () => {
      const ok = await restoreAchievement(id);
      if (ok) setTrash((prev) => prev.filter((t) => t.achievement.id !== id));
    });

  const handlePurgeItem = (id: string) =>
    run(`purge:${id}`, async () => {
      const ok = await purgeTrash(id);
      if (ok) {
        setTrash((prev) => prev.filter((t) => t.achievement.id !== id));
        setConfirm(null);
      }
    });

  const handlePurgeAll = () =>
    run('purge-all', async () => {
      const ok = await purgeTrash();
      if (ok) {
        setTrash([]);
        setConfirm(null);
      }
    });

  const handleCreateBackup = () =>
    run('backup', async () => {
      const ok = await createBackup();
      if (ok) await loadBackups();
    });

  const handleRestoreBackup = (name: string) =>
    run(`restore-backup:${name}`, async () => {
      const ok = await restoreBackup(name);
      if (ok) {
        setConfirm(null);
        await Promise.all([loadBackups(), loadTrash()]);
      }
    });

  const smallBtn =
    'h-7 px-2.5 inline-flex items-center gap-1 text-xs border transition-colors cursor-pointer disabled:opacity-50';

  return (
    <div className="space-y-5">
      {/* Recycle bin */}
      <section
        aria-labelledby="maintenance-trash-title"
        className="bg-white border border-[#E2DDD3] p-5 space-y-3.5"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3
            id="maintenance-trash-title"
            className="font-editorial text-base font-semibold text-[#1C1917] inline-flex items-center gap-1.5"
          >
            <Trash2 className="w-4 h-4 text-[#1E3A5F]" aria-hidden="true" />
            回收站 ({trash.length})
          </h3>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void loadTrash()}
              disabled={trashLoading}
              aria-label="刷新回收站"
              title="刷新"
              className="h-7 w-7 inline-flex items-center justify-center text-[#57534E] hover:text-[#1C1917] cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${trashLoading ? 'animate-spin' : ''}`} aria-hidden="true" />
            </button>
            {trash.length > 0 &&
              (confirm?.kind === 'purge-all' ? (
                <div className="inline-flex items-center gap-1.5 text-xs" role="group" aria-label="确认清空回收站">
                  <span className="text-[#991B1B]">清空后无法恢复，确认？</span>
                  <button
                    type="button"
                    disabled={syncing || busyKey === 'purge-all'}
                    onClick={() => void handlePurgeAll()}
                    className={`${smallBtn} bg-[#991B1B] border-[#991B1B] text-white`}
                  >
                    确认清空
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirm(null)}
                    className={`${smallBtn} bg-white border-[#E2DDD3] text-[#57534E]`}
                  >
                    取消
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  disabled={syncing}
                  onClick={() => setConfirm({ kind: 'purge-all' })}
                  className={`${smallBtn} border-[#FECACA] text-[#991B1B] hover:bg-[#FEF2F2]`}
                >
                  清空回收站
                </button>
              ))}
          </div>
        </div>
        <p className="text-xs text-[#57534E] leading-relaxed">
          删除的成果会先移入回收站（连同附件），{TRASH_RETENTION_DAYS} 天后自动彻底清除。恢复后成果回到原位，成员关联与署名不变。
        </p>

        {trashLoading && trash.length === 0 ? (
          <div className="px-4 py-5 text-center text-xs text-[#78716C] border border-[#EFECE5]">读取中…</div>
        ) : trash.length === 0 ? (
          <div className="px-4 py-5 text-center text-xs text-[#78716C] border border-[#EFECE5]">回收站为空</div>
        ) : (
          <ul className="border border-[#EFECE5] divide-y divide-[#EFECE5] max-h-80 overflow-y-auto">
            {trash.map((entry) => {
              const a = entry.achievement;
              const left = daysLeft(entry.deletedAt);
              const confirmingPurge = confirm?.kind === 'purge-one' && confirm.id === a.id;
              return (
                <li key={a.id} className="px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <p className="text-sm text-[#1C1917] truncate" title={a.title}>
                      {a.title || '（无标题）'}
                    </p>
                    <p className="text-[11px] text-[#78716C] tabular-num">
                      {CATEGORY_META[a.category]?.label || a.category} · {a.date} · 删除于{' '}
                      {formatDateTime(entry.deletedAt)}
                      {left !== null && ` · ${left} 天后自动清除`}
                    </p>
                  </div>
                  {confirmingPurge ? (
                    <div className="flex items-center gap-1.5 text-xs shrink-0" role="group" aria-label="确认彻底删除">
                      <span className="text-[#991B1B]">彻底删除后无法恢复？</span>
                      <button
                        type="button"
                        disabled={syncing || busyKey === `purge:${a.id}`}
                        onClick={() => void handlePurgeItem(a.id)}
                        className={`${smallBtn} bg-[#991B1B] border-[#991B1B] text-white`}
                      >
                        确认
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirm(null)}
                        className={`${smallBtn} bg-white border-[#E2DDD3] text-[#57534E]`}
                      >
                        取消
                      </button>
                    </div>
                  ) : (
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        disabled={syncing || busyKey === `restore:${a.id}`}
                        onClick={() => void handleRestoreItem(a.id)}
                        aria-label={`恢复「${a.title}」`}
                        className={`${smallBtn} bg-white border-[#E2DDD3] text-[#1E3A5F] hover:bg-[#EFECE5]`}
                      >
                        <RotateCcw className="w-3 h-3" aria-hidden="true" />
                        恢复
                      </button>
                      <button
                        type="button"
                        disabled={syncing}
                        onClick={() => setConfirm({ kind: 'purge-one', id: a.id })}
                        aria-label={`彻底删除「${a.title}」`}
                        className={`${smallBtn} bg-white border-[#E2DDD3] text-[#991B1B] hover:bg-[#FEF2F2]`}
                      >
                        彻底删除
                      </button>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {/* Backups */}
      <section
        aria-labelledby="maintenance-backup-title"
        className="bg-white border border-[#E2DDD3] p-5 space-y-3.5"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3
            id="maintenance-backup-title"
            className="font-editorial text-base font-semibold text-[#1C1917] inline-flex items-center gap-1.5"
          >
            <DatabaseBackup className="w-4 h-4 text-[#1E3A5F]" aria-hidden="true" />
            备份与恢复 ({backups.length})
          </h3>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void loadBackups()}
              disabled={backupsLoading}
              aria-label="刷新备份列表"
              title="刷新"
              className="h-7 w-7 inline-flex items-center justify-center text-[#57534E] hover:text-[#1C1917] cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${backupsLoading ? 'animate-spin' : ''}`} aria-hidden="true" />
            </button>
            <button
              type="button"
              disabled={syncing || busyKey === 'backup'}
              onClick={() => void handleCreateBackup()}
              className="h-7 px-3 inline-flex items-center gap-1 text-xs font-medium bg-[#1C1917] text-white hover:bg-[#292524] cursor-pointer disabled:opacity-50"
            >
              <History className="w-3.5 h-3.5" aria-hidden="true" />
              {busyKey === 'backup' ? '备份中…' : '立即备份'}
            </button>
          </div>
        </div>
        <p className="text-xs text-[#57534E] leading-relaxed">
          破坏性操作（清空 / 导入 / 载入演示 / 恢复）前会自动备份，保留最近 30 份。恢复某个备份前，当前状态也会先自动备份，因此恢复操作本身可以再撤回。
        </p>

        {backupsLoading && backups.length === 0 ? (
          <div className="px-4 py-5 text-center text-xs text-[#78716C] border border-[#EFECE5]">读取中…</div>
        ) : backups.length === 0 ? (
          <div className="px-4 py-5 text-center text-xs text-[#78716C] border border-[#EFECE5]">
            暂无备份，可点击「立即备份」创建第一份快照
          </div>
        ) : (
          <ul className="border border-[#EFECE5] divide-y divide-[#EFECE5] max-h-80 overflow-y-auto">
            {backups.map((b) => {
              const confirming = confirm?.kind === 'restore-backup' && confirm.name === b.name;
              return (
                <li key={b.name} className="px-3.5 py-2.5 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <p className="text-sm text-[#1C1917] tabular-num">
                        {formatDateTime(b.createdAt)}
                        <span className="ml-2 text-xs text-[#8C6239]">{reasonLabel(b.reason)}</span>
                      </p>
                      <p className="text-[11px] text-[#78716C] tabular-num truncate" title={b.name}>
                        {b.name} · {formatSize(b.size)}
                      </p>
                    </div>
                    {!confirming && (
                      <button
                        type="button"
                        disabled={syncing}
                        onClick={() => setConfirm({ kind: 'restore-backup', name: b.name })}
                        aria-label={`恢复此备份：${formatDateTime(b.createdAt)}`}
                        className={`${smallBtn} bg-white border-[#E2DDD3] text-[#1E3A5F] hover:bg-[#EFECE5] shrink-0`}
                      >
                        <ArchiveRestore className="w-3 h-3" aria-hidden="true" />
                        恢复此备份
                      </button>
                    )}
                  </div>
                  {confirming && (
                    <div
                      className="flex flex-wrap items-center gap-2 bg-[#F8F6F1] border border-[#E2DDD3] px-3 py-2 text-xs"
                      role="group"
                      aria-label="确认恢复备份"
                    >
                      <span className="text-[#1C1917]">
                        将用该备份覆盖当前全部成员与成果。当前状态会先自动备份，确认恢复？
                      </span>
                      <button
                        type="button"
                        disabled={syncing || busyKey === `restore-backup:${b.name}`}
                        onClick={() => void handleRestoreBackup(b.name)}
                        className={`${smallBtn} bg-[#1E3A5F] border-[#1E3A5F] text-white`}
                      >
                        {busyKey === `restore-backup:${b.name}` ? '恢复中…' : '确认恢复'}
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirm(null)}
                        className={`${smallBtn} bg-white border-[#E2DDD3] text-[#57534E]`}
                      >
                        取消
                      </button>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}
