import {
  Achievement,
  AchievementAttachment,
  ArchiveWorkspace,
  MemberProfile,
  TrashEntry,
} from '../types/archive';
import { sanitizeAttachments, sanitizeDetailMap } from './validation';

/**
 * Unified Server-Backed Repository (Express + local data/archive-store.json + data/attachments/).
 * Frontend UI and external AI Agents share this single source of truth via /api/v1/*.
 */

/** Error thrown for non-2xx responses; carries HTTP status and optional machine-readable code. */
export class ApiError extends Error {
  status: number;
  code?: string;
  payload?: unknown;
  constructor(message: string, status: number, code?: string, payload?: unknown) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.payload = payload;
  }
}

export interface BulkPatch {
  status?: string;
  level?: string;
  addTags?: string[];
  removeTags?: string[];
}

export interface ImportPreview {
  membersNew: number;
  membersUpdated: number;
  achievementsNew: number;
  achievementsUpdated: number;
  /** Incoming items that look like an existing record (same DOI / code / normalised title+year). */
  duplicates: Array<{ incomingTitle: string; existingId: string; existingTitle: string; reason: string }>;
  externalAuthors: number;
  linkedAuthors: number;
  workspaceName?: string;
}

export interface ImportOptions {
  replaceExisting: boolean;
  /** Apply workspace name/description from the file (default false). */
  renameWorkspace?: boolean;
  /** Skip incoming items detected as duplicates of existing records (default true). */
  skipDuplicates?: boolean;
}

export interface MemberImpact {
  affected: number;
  orphaned: number;
}

export interface BackupInfo {
  name: string;
  size: number;
  createdAt: string;
  reason: string;
}

const REQUEST_TIMEOUT_MS = 30000;
export const CLIENT_HEADER = { 'X-Jinianlu-Client': 'web' } as const;

async function parseError(res: Response, fallback: string): Promise<ApiError> {
  let msg = fallback;
  let code: string | undefined;
  let payload: unknown;
  const text = await res.text().catch(() => '');
  try {
    const body = JSON.parse(text) as { error?: string; message?: string; code?: string };
    msg = body.error || body.message || msg;
    code = body.code;
    payload = body;
  } catch {
    if (res.status === 413) msg = '提交的数据过大，超出服务端限制';
    else if (res.status === 401) msg = '会话已过期，请重新输入访问口令';
  }
  if (res.status === 401) code = code || 'UNAUTHORIZED';
  return new ApiError(msg, res.status, code, payload);
}

export function getAttachmentFileUrl(attachmentId: string, forceDownload = false): string {
  const base = `/api/v1/attachments/${encodeURIComponent(attachmentId)}/file`;
  return forceDownload ? `${base}?download=1` : base;
}

function normalizeAchievement(a: Achievement): Achievement {
  return {
    ...a,
    detail: sanitizeDetailMap(a.detail),
    attachments: sanitizeAttachments(a.attachments),
  };
}

function normalizeMember(m: MemberProfile): MemberProfile {
  return { ...m, aliases: Array.isArray(m.aliases) ? m.aliases : [] };
}

export class HttpApiArchiveRepository {
  /** Called whenever any request returns 401 so the UI can fall back to the token gate. */
  onUnauthorized: (() => void) | null = null;
  /** Highest archive revision seen in any response (X-Archive-Revision header). */
  lastRevision = 0;

  noteRevision(raw: string | null | undefined): void {
    const rev = Number(raw);
    if (Number.isFinite(rev) && rev > this.lastRevision) this.lastRevision = rev;
  }

  private async request<T>(path: string, init?: RequestInit, timeoutMs = REQUEST_TIMEOUT_MS): Promise<T> {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), timeoutMs);
    let res: Response;
    try {
      res = await fetch(`/api/v1${path}`, {
        ...init,
        signal: controller.signal,
        headers: {
          'Content-Type': 'application/json',
          ...CLIENT_HEADER,
          ...(init?.headers || {}),
        },
      });
    } catch (err) {
      if ((err as Error)?.name === 'AbortError') {
        throw new ApiError('请求超时，请检查网络或服务状态后重试', 0, 'TIMEOUT');
      }
      throw new ApiError('无法连接数据服务，请检查服务是否已启动', 0, 'NETWORK');
    } finally {
      window.clearTimeout(timer);
    }
    if (!res.ok) {
      const err = await parseError(res, `服务请求失败 (HTTP ${res.status})`);
      if (res.status === 401 && !path.startsWith('/auth/')) this.onUnauthorized?.();
      throw err;
    }
    this.noteRevision(res.headers.get('X-Archive-Revision'));
    return (await res.json()) as T;
  }

  getAuthStatus(): Promise<{ authRequired: boolean; authenticated: boolean }> {
    return this.request('/auth/status');
  }

  async loginWithToken(token: string): Promise<void> {
    await this.request('/auth/login', { method: 'POST', body: JSON.stringify({ token }) });
  }

  async logoutSession(): Promise<void> {
    await this.request('/auth/logout', { method: 'POST' });
  }

  getRevision(): Promise<{ rev: number }> {
    return this.request('/revision');
  }

  ensureWorkspace(): Promise<ArchiveWorkspace> {
    return this.request<ArchiveWorkspace>('/workspace');
  }

  updateWorkspace(name: string, description: string): Promise<ArchiveWorkspace> {
    return this.request('/workspace', { method: 'PUT', body: JSON.stringify({ name, description }) });
  }

  async listMembers(): Promise<MemberProfile[]> {
    const data = await this.request<{ members: MemberProfile[] }>('/members');
    return (data.members || []).map(normalizeMember);
  }

  async saveMember(member: MemberProfile, isNew: boolean): Promise<MemberProfile> {
    const saved = isNew
      ? await this.request<MemberProfile>('/members', { method: 'POST', body: JSON.stringify(member) })
      : await this.request<MemberProfile>(`/members/${encodeURIComponent(member.id)}`, {
          method: 'PUT',
          body: JSON.stringify(member),
        });
    return normalizeMember(saved);
  }

  /** Impact of removing a member (no changes are made). */
  getMemberRemovalImpact(memberId: string): Promise<MemberImpact> {
    return this.request(`/members/${encodeURIComponent(memberId)}?dryRun=1`, { method: 'DELETE' });
  }

  /** Removes the member profile; their author entries are kept as external authors. */
  deleteMember(memberId: string): Promise<MemberImpact & { ok: true }> {
    return this.request(`/members/${encodeURIComponent(memberId)}`, { method: 'DELETE' });
  }

  mergeMember(sourceId: string, targetId: string): Promise<{ ok: true; affected: number; member: MemberProfile }> {
    return this.request(`/members/${encodeURIComponent(sourceId)}/merge`, {
      method: 'POST',
      body: JSON.stringify({ targetId }),
    });
  }

  /** Loads ALL achievements, paging through the API (no silent truncation). */
  async listAchievements(): Promise<Achievement[]> {
    const pageSize = 2000;
    const all: Achievement[] = [];
    let offset = 0;
    for (let guard = 0; guard < 500; guard++) {
      const data = await this.request<{ achievements: Achievement[]; total: number }>(
        `/achievements?limit=${pageSize}&offset=${offset}`
      );
      const batch = data.achievements || [];
      all.push(...batch);
      offset += batch.length;
      if (batch.length === 0 || offset >= (data.total || 0)) break;
    }
    return all.map(normalizeAchievement);
  }

  async createAchievement(achievement: Achievement): Promise<{ achievement: Achievement; createdMembers: MemberProfile[] }> {
    const res = await this.request<{ achievement: Achievement; createdMembers?: MemberProfile[] }>('/achievements', {
      method: 'POST',
      body: JSON.stringify(achievement),
    });
    return {
      achievement: normalizeAchievement(res.achievement),
      createdMembers: (res.createdMembers || []).map(normalizeMember),
    };
  }

  /**
   * Updates an achievement. `expectedUpdatedAt` enables optimistic concurrency: the server answers
   * 409 (ApiError.code === 'CONFLICT') when someone else saved the record in the meantime.
   */
  async updateAchievement(achievement: Achievement, expectedUpdatedAt?: string): Promise<Achievement> {
    const res = await this.request<Achievement>(`/achievements/${encodeURIComponent(achievement.id)}`, {
      method: 'PUT',
      body: JSON.stringify({ ...achievement, expectedUpdatedAt }),
    });
    return normalizeAchievement(res);
  }

  async setFeatured(achievementId: string, memberId: string, featured: boolean): Promise<Achievement> {
    const res = await this.request<Achievement>(`/achievements/${encodeURIComponent(achievementId)}/featured`, {
      method: 'PATCH',
      body: JSON.stringify({ memberId, featured }),
    });
    return normalizeAchievement(res);
  }

  /** Moves the achievement to the recycle bin (attachments are kept until purged). */
  async deleteAchievement(achievementId: string): Promise<void> {
    await this.request(`/achievements/${encodeURIComponent(achievementId)}`, { method: 'DELETE' });
  }

  async restoreAchievement(achievementId: string): Promise<Achievement> {
    const res = await this.request<{ achievement: Achievement }>(
      `/achievements/${encodeURIComponent(achievementId)}/restore`,
      { method: 'POST' }
    );
    return normalizeAchievement(res.achievement);
  }

  async bulkUpdate(ids: string[], patch: BulkPatch): Promise<Achievement[]> {
    const res = await this.request<{ achievements: Achievement[] }>('/achievements/bulk', {
      method: 'POST',
      body: JSON.stringify({ action: 'update', ids, patch }),
    });
    return (res.achievements || []).map(normalizeAchievement);
  }

  async bulkDelete(ids: string[]): Promise<string[]> {
    const res = await this.request<{ deletedIds: string[] }>('/achievements/bulk', {
      method: 'POST',
      body: JSON.stringify({ action: 'delete', ids }),
    });
    return res.deletedIds || [];
  }

  async listTrash(): Promise<TrashEntry[]> {
    const res = await this.request<{ items: TrashEntry[] }>('/trash');
    return (res.items || []).map((t) => ({ ...t, achievement: normalizeAchievement(t.achievement) }));
  }

  async purgeTrash(achievementId?: string): Promise<void> {
    await this.request(achievementId ? `/trash/${encodeURIComponent(achievementId)}` : '/trash', {
      method: 'DELETE',
    });
  }

  listBackups(): Promise<{ items: BackupInfo[] }> {
    return this.request('/backups');
  }

  createBackup(): Promise<{ backup: BackupInfo }> {
    return this.request('/backups', { method: 'POST' });
  }

  restoreBackup(name: string): Promise<{ ok: true }> {
    return this.request(`/backups/${encodeURIComponent(name)}/restore`, { method: 'POST' });
  }

  /**
   * Uploads a file. Uses XHR so callers can render real upload progress (0-1).
   */
  uploadAttachment(
    file: File,
    label: string,
    achievementId?: string,
    onProgress?: (fraction: number) => void
  ): Promise<{ attachment: AchievementAttachment; achievement?: Achievement }> {
    const params = new URLSearchParams({ filename: file.name, label: label || '证明材料' });
    if (achievementId) params.set('achievementId', achievementId);

    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', `/api/v1/attachments/upload?${params.toString()}`);
      xhr.setRequestHeader(
        'Content-Type',
        file.type && file.type !== 'application/json' ? file.type : 'application/octet-stream'
      );
      xhr.setRequestHeader('X-Jinianlu-Client', 'web');
      xhr.timeout = 10 * 60 * 1000;
      xhr.upload.onprogress = (e) => {
        if (e.lengthComputable && onProgress) onProgress(e.loaded / e.total);
      };
      xhr.onload = () => {
        this.noteRevision(xhr.getResponseHeader('X-Archive-Revision'));
        let body: Record<string, unknown> = {};
        try {
          body = JSON.parse(xhr.responseText || '{}');
        } catch {
          // ignore
        }
        if (xhr.status >= 200 && xhr.status < 300) {
          const out = body as { attachment: AchievementAttachment; achievement?: Achievement };
          resolve({
            attachment: out.attachment,
            achievement: out.achievement ? normalizeAchievement(out.achievement) : undefined,
          });
          return;
        }
        if (xhr.status === 401) this.onUnauthorized?.();
        const msg =
          (typeof body.error === 'string' && body.error) ||
          (xhr.status === 413 ? '单个附件大小不能超过 25 MB' : `上传失败 (HTTP ${xhr.status})`);
        reject(new ApiError(msg, xhr.status));
      };
      xhr.onerror = () => reject(new ApiError('上传失败：网络错误', 0, 'NETWORK'));
      xhr.ontimeout = () => reject(new ApiError('上传超时', 0, 'TIMEOUT'));
      xhr.send(file);
    });
  }

  updateAttachmentLabel(
    attachmentId: string,
    label: string
  ): Promise<{ attachment: AchievementAttachment; achievement?: Achievement | null }> {
    return this.request(`/attachments/${encodeURIComponent(attachmentId)}`, {
      method: 'PATCH',
      body: JSON.stringify({ label }),
    });
  }

  deleteAttachment(attachmentId: string): Promise<{ achievement?: Achievement | null }> {
    return this.request(`/attachments/${encodeURIComponent(attachmentId)}`, { method: 'DELETE' });
  }

  /** Sends a raw import payload (snapshot or external format). With dryRun, nothing is written. */
  importPayload(
    payload: Record<string, unknown>,
    options: ImportOptions & { dryRun?: boolean }
  ): Promise<ImportPreview & { ok: boolean; primaryMemberId?: string }> {
    return this.request(
      '/import',
      { method: 'POST', body: JSON.stringify({ ...payload, ...options }) },
      120000
    );
  }

  async clearAll(): Promise<void> {
    await this.request('/reset', { method: 'POST', body: JSON.stringify({ confirm: 'CLEAR' }) });
  }

  resetToDemoData(): Promise<{ membersCount: number; achievementsCount: number }> {
    return this.request('/demo-reset', { method: 'POST', body: JSON.stringify({ confirm: 'RESET' }) });
  }

  async downloadAttachmentsBundle(achievementIds: string[], zipFilename?: string): Promise<void> {
    const res = await fetch('/api/v1/attachments/bundle', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...CLIENT_HEADER },
      body: JSON.stringify({ achievementIds }),
    });
    if (!res.ok) {
      throw await parseError(res, `打包下载失败 (HTTP ${res.status})`);
    }
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = zipFilename || `纪年录_证明材料合集_${new Date().toISOString().slice(0, 10)}.zip`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  }
}

export const apiRepository = new HttpApiArchiveRepository();
