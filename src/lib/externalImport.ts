import {
  Achievement,
  AchievementCategory,
  AchievementDetailMap,
  BLUEPRINT_LIMITS,
  CATEGORY_ORDER,
  Contributor,
  MemberProfile,
} from '../types/archive';
import {
  clampString,
  harmonizeCategoryFields,
  normalizeDateAndYear,
  sanitizeId,
  sanitizeStringList,
} from './validation';

interface ExternalMemberRef {
  member_uid?: string | null;
  member_name?: string;
  role?: string;
  sort_order?: number;
}

interface ExternalAchievementItem {
  category?: string;
  title?: string;
  year?: number | null;
  occurred_on?: string;
  role?: string | null;
  level?: string | null;
  status?: string | null;
  org?: string | null;
  code?: string | null;
  amount?: number | null;
  authors?: string | null;
  abstract?: string | null;
  tags?: string[];
  detail?: Record<string, unknown>;
  achievement_members?: ExternalMemberRef[];
}

export interface ExternalArchivePayload {
  _meta?: {
    owner?: string;
    author?: string;
    organization?: string;
    source?: string;
    exported_at?: string;
    count?: number;
    note?: string;
  };
  achievements?: ExternalAchievementItem[];
}

export function normalizePersonName(raw: string): string {
  const trimmed = raw.trim().replace(/[（(].*?[)）]/g, '').trim();
  if (
    !trimmed ||
    trimmed === '等' ||
    trimmed.toLowerCase() === 'et al.' ||
    trimmed.toLowerCase() === 'et al'
  ) {
    return '';
  }
  return trimmed;
}

export function deterministicMemberId(name: string): string {
  let hash = 5381;
  for (let i = 0; i < name.length; i++) {
    hash = ((hash << 5) + hash + name.charCodeAt(i)) >>> 0;
  }
  return sanitizeId(`mem_${hash.toString(36)}`);
}

function stableHash(input: string): string {
  // Two independent 32-bit hashes (djb2 + FNV-1a) => ~64 bits, good enough to avoid collisions.
  let h1 = 5381;
  let h2 = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    const code = input.charCodeAt(i);
    h1 = ((h1 << 5) + h1 + code) >>> 0;
    h2 = Math.imul(h2 ^ code, 0x01000193) >>> 0;
  }
  return `${h1.toString(36)}${h2.toString(36)}`;
}

/** Content-based id: importing the same item twice updates it, different items never collide. */
export function deterministicAchievementId(category: string, title: string, date: string): string {
  const key = `${category}|${title.replace(/\s+/g, '').toLowerCase()}|${date.slice(0, 4)}`;
  return sanitizeId(`ach_imp_${stableHash(key)}`);
}

/**
 * Splits a printed author string into names. Supports:
 * - 张三, 李四、王五；赵六
 * - Lin Zhiyuan; Su Qinghe
 * - Lin, Zhiyuan and Su, Qinghe   (BibTeX style "Last, First and Last, First")
 */
export function splitAuthorNames(raw: string): string[] {
  const text = (raw || '').trim();
  if (!text) return [];
  let parts: string[];
  if (/\s+and\s+|;|；/i.test(text)) {
    parts = text.split(/\s+and\s+|;|；/i).map((piece) => {
      const p = piece.trim();
      const m = p.match(/^([^,，]+)[,，]\s*([^,，]+)$/);
      // "Lin, Zhiyuan" -> "Zhiyuan Lin" (only for latin names; CJK lists never use this form)
      return m && /^[A-Za-z]/.test(m[1].trim()) ? `${m[2].trim()} ${m[1].trim()}` : p;
    });
  } else {
    parts = text.split(/[,，、]/);
  }
  return parts.map(normalizePersonName).filter(Boolean);
}

function defaultRoleForRank(category: AchievementCategory, rank: number): string {
  if (category === 'patent') {
    if (rank === 1) return '第一发明人';
    if (rank <= 3) return '主要发明人';
    return '参与发明人';
  }
  if (category === 'paper') {
    if (rank === 1) return '第一作者';
    if (rank === 2) return '第二作者';
    return '参与作者';
  }
  if (category === 'project') {
    return rank === 1 ? '主持' : '核心骨干';
  }
  if (category === 'standard') {
    return rank === 1 ? '第一起草人' : '主要起草人';
  }
  if (category === 'honor') {
    return rank === 1 ? '排名第一' : '排名第三及以后';
  }
  return '主要完成人';
}

function inferPrimaryOwnerName(meta?: ExternalArchivePayload['_meta']): string {
  const explicit = normalizePersonName(meta?.owner || meta?.author || '');
  if (explicit) return explicit;

  const source = (meta?.source || '').trim();
  if (!source) return '';

  const stripped = source
    .replace(/\.(docx?|xlsx?|json|csv|pdf|md)$/i, '')
    .replace(/(主要|科研|成果|台账|个人|简历|情况|汇总|导入|导出|年鉴).*$/, '')
    .trim();

  if (/^[\u4e00-\u9fa5]{2,4}$/.test(stripped) && !/(团队|课题组|实验室|部门|公司|学院|年度)/.test(stripped)) {
    return stripped;
  }
  return '';
}

export function isExternalArchiveFormat(obj: unknown): obj is ExternalArchivePayload {
  if (!obj || typeof obj !== 'object') return false;
  const candidate = obj as Record<string, unknown>;
  return (
    Array.isArray(candidate.achievements) &&
    !Array.isArray(candidate.members) &&
    candidate.schemaVersion !== '1.0.0'
  );
}

export function convertExternalArchiveJson(
  payload: ExternalArchivePayload,
  archiveId: string,
  actorUid: string
): {
  workspaceName: string;
  workspaceDescription: string;
  primaryMemberId?: string;
  members: MemberProfile[];
  achievements: Achievement[];
} {
  const safeArchiveId = sanitizeId(archiveId);
  const safeActorUid = sanitizeId(actorUid);
  const now = new Date().toISOString();
  const primaryName = inferPrimaryOwnerName(payload._meta);
  const primaryMemberId = primaryName ? deterministicMemberId(primaryName) : undefined;
  const defaultAffiliation = clampString(
    payload._meta?.organization,
    BLUEPRINT_LIMITS.MEMBER_AFFILIATION_MAX
  );

  const memberMap = new Map<string, MemberProfile>();

  const ensureMember = (rawName: string): MemberProfile => {
    const cleanName = normalizePersonName(rawName) || primaryName || '未署名成员';
    const id = deterministicMemberId(cleanName);
    const existing = memberMap.get(id);
    if (existing) return existing;

    const profile: MemberProfile = {
      id,
      archiveId: safeArchiveId,
      name: cleanName,
      title: '',
      affiliation: defaultAffiliation,
      email: '',
      researchAreas: [],
      bio: '',
      aliases: [],
      createdByUid: safeActorUid,
      updatedByUid: safeActorUid,
      createdAt: now,
      updatedAt: now,
    };
    memberMap.set(id, profile);
    return profile;
  };

  if (primaryName) {
    ensureMember(primaryName);
  }

  const baseItems = Array.isArray(payload.achievements) ? payload.achievements : [];

  // People explicitly listed as `achievement_members` anywhere are treated as archive members;
  // every other printed author is kept as an external author (name only, never counted).
  const knownMemberNames = new Set<string>();
  if (primaryName) knownMemberNames.add(primaryName);
  for (const item of baseItems) {
    for (const m of Array.isArray(item.achievement_members) ? item.achievement_members : []) {
      const n = normalizePersonName(m.member_name || '');
      if (n) knownMemberNames.add(n);
    }
  }

  const achievements: Achievement[] = [];
  const usedIds = new Set<string>();

  baseItems.forEach((item) => {
    const title = clampString(item.title, BLUEPRINT_LIMITS.ACHIEVEMENT_TITLE_MAX);
    if (!title) return;

    const category: AchievementCategory = CATEGORY_ORDER.includes(item.category as AchievementCategory)
      ? (item.category as AchievementCategory)
      : 'other';

    const rawDetail = (item.detail && typeof item.detail === 'object' ? item.detail : {}) as Record<
      string,
      unknown
    >;

    const rawDateCandidate =
      (typeof item.occurred_on === 'string' && item.occurred_on) ||
      (typeof rawDetail.start_date === 'string' && rawDetail.start_date) ||
      (typeof rawDetail.apply_date === 'string' && rawDetail.apply_date) ||
      (typeof rawDetail.award_date === 'string' && rawDetail.award_date) ||
      (typeof rawDetail.publish_date === 'string' && rawDetail.publish_date) ||
      (typeof item.year === 'number' && Number.isFinite(item.year) ? String(item.year) : '');

    const currentYear = new Date().getFullYear();
    const yearMissing = item.year == null && !rawDateCandidate;
    const initialDate = normalizeDateAndYear(
      rawDateCandidate || (yearMissing ? String(currentYear) : String(item.year)),
      typeof item.year === 'number' ? item.year : currentYear
    );

    let initialLevel = '';
    if (category === 'paper') {
      const idxLabel = typeof rawDetail.index === 'string' ? rawDetail.index.trim() : '';
      const partLabel = typeof rawDetail.partition === 'string' ? rawDetail.partition.trim() : '';
      const combined = [idxLabel, partLabel].filter(Boolean).join(' · ');
      initialLevel = combined || (item.level && item.level !== '其他' ? item.level : '');
    } else if (category === 'patent') {
      initialLevel = '';
    } else {
      initialLevel = typeof item.level === 'string' && item.level !== '其他' ? item.level : '';
    }

    const organization = clampString(
      item.org ||
        (typeof rawDetail.journal === 'string' ? rawDetail.journal : '') ||
        (typeof rawDetail.source === 'string' ? rawDetail.source : ''),
      BLUEPRINT_LIMITS.ACHIEVEMENT_ORG_MAX
    );

    const rawCode = typeof item.code === 'string' ? item.code.trim() : '';
    const initialCode = clampString(rawCode, BLUEPRINT_LIMITS.ACHIEVEMENT_CODE_MAX);

    const initialSummary = clampString(
      (typeof item.abstract === 'string' && item.abstract.trim()) ||
        (typeof rawDetail.description === 'string' && rawDetail.description.trim()) ||
        '',
      BLUEPRINT_LIMITS.ACHIEVEMENT_SUMMARY_MAX
    );

    const harmonized = harmonizeCategoryFields({
      category,
      title,
      date: initialDate.date,
      level: initialLevel,
      code: initialCode,
      summary: initialSummary,
      rawDetail,
    });

    const { date, year } = normalizeDateAndYear(harmonized.date, initialDate.year);
    const level = harmonized.level;
    const code = harmonized.code;
    const summary = harmonized.summary;
    const detail: AchievementDetailMap = harmonized.detail;

    const rawTags = Array.isArray(item.tags) ? [...item.tags] : [];
    if (yearMissing && !rawTags.includes('年份待补充')) {
      rawTags.push('年份待补充');
    }
    const tags = sanitizeStringList(rawTags, BLUEPRINT_LIMITS.ACHIEVEMENT_TAGS_MAX, 40);

    const contributors: Contributor[] = [];
    const seenMemberIds = new Set<string>();
    const seenNames = new Set<string>();

    const pushContributor = (
      rawName: string,
      role: string,
      rank: number,
      isCorresponding = false,
      forceMember = false
    ) => {
      const cleanName = normalizePersonName(rawName);
      if (!cleanName || seenNames.has(cleanName)) return;
      const asMember = forceMember || knownMemberNames.has(cleanName);
      const member = asMember ? ensureMember(cleanName) : null;
      if (member && seenMemberIds.has(member.id)) return;
      if (member) seenMemberIds.add(member.id);
      seenNames.add(cleanName);
      contributors.push({
        memberId: member ? member.id : '',
        name: member ? member.name : cleanName,
        role:
          clampString(role, BLUEPRINT_LIMITS.CONTRIBUTOR_ROLE_MAX) ||
          defaultRoleForRank(category, rank),
        rank: Math.min(100, Math.max(1, rank)),
        isCorresponding: isCorresponding || role.includes('通讯'),
      });
    };

    if (Array.isArray(item.achievement_members) && item.achievement_members.length > 0) {
      const sorted = [...item.achievement_members].sort(
        (a, b) => (a.sort_order ?? 99) - (b.sort_order ?? 99)
      );
      sorted.forEach((m, idx) => {
        if (m.member_name) {
          const role = m.role || defaultRoleForRank(category, idx + 1);
          pushContributor(m.member_name, role, idx + 1, role.includes('通讯'), true);
        }
      });
    } else {
      const authorSource =
        (typeof rawDetail.inventors === 'string' && rawDetail.inventors) ||
        (typeof rawDetail.coauthors === 'string' && rawDetail.coauthors) ||
        (typeof item.authors === 'string' && item.authors) ||
        '';

      if (authorSource) {
        const names = splitAuthorNames(authorSource);
        names.forEach((n, idx) => {
          const isPrimaryPerson = Boolean(primaryName && n === primaryName);
          const assignedRole =
            isPrimaryPerson && item.role ? item.role : defaultRoleForRank(category, idx + 1);
          pushContributor(n, assignedRole, idx + 1, assignedRole.includes('通讯'));
        });
      }
    }

    if (primaryName && primaryMemberId && !seenMemberIds.has(primaryMemberId) && !seenNames.has(primaryName)) {
      const numericRank =
        typeof rawDetail.rank === 'string' && /^\d+$/.test(rawDetail.rank.trim())
          ? Number(rawDetail.rank.trim())
          : contributors.length + 1;
      const primaryRole =
        (typeof item.role === 'string' && item.role.trim()) ||
        (category === 'honor' && detail.rank ? `第${detail.rank}完成人` : '') ||
        (category === 'honor' ? '参与完成人' : defaultRoleForRank(category, numericRank));
      pushContributor(primaryName, primaryRole, numericRank, false, true);
    }

    if (contributors.length === 0) {
      pushContributor('未署名成员', item.role || defaultRoleForRank(category, 1), 1, false, true);
    }

    const boundedContributors = contributors
      .slice(0, BLUEPRINT_LIMITS.ACHIEVEMENT_CONTRIBUTORS_MAX)
      .map((c, idx) => ({ ...c, rank: idx + 1 }));

    const memberIds = boundedContributors.filter((c) => c.memberId).map((c) => c.memberId);

    const fundingVal =
      typeof item.amount === 'number' && Number.isFinite(item.amount) && item.amount >= 0
        ? Math.min(BLUEPRINT_LIMITS.FUNDING_MAX, Math.round(item.amount * 100) / 100)
        : 0;

    let achId = deterministicAchievementId(category, title, date);
    let dupIdx = 2;
    while (usedIds.has(achId)) {
      achId = sanitizeId(`${deterministicAchievementId(category, title, date)}_${dupIdx}`);
      dupIdx += 1;
    }
    usedIds.add(achId);

    achievements.push({
      id: achId,
      archiveId: safeArchiveId,
      category,
      title,
      date,
      year,
      level: clampString(level, BLUEPRINT_LIMITS.ACHIEVEMENT_LEVEL_MAX),
      organization,
      code,
      status: clampString(item.status || '已完成', BLUEPRINT_LIMITS.ACHIEVEMENT_STATUS_MAX),
      funding: fundingVal,
      summary,
      url: category === 'paper' && rawCode.startsWith('10.') ? `https://doi.org/${rawCode}` : '',
      tags,
      detail,
      attachments: [],
      contributors: boundedContributors,
      memberIds,
      featuredByMemberIds: [],
      createdByUid: safeActorUid,
      updatedByUid: safeActorUid,
      createdAt: now,
      updatedAt: now,
    });
  });

  const countByMember = new Map<string, number>();
  for (const a of achievements) {
    for (const mid of a.memberIds) {
      countByMember.set(mid, (countByMember.get(mid) || 0) + 1);
    }
  }

  const members = Array.from(memberMap.values()).sort((a, b) => {
    if (primaryMemberId && a.id === primaryMemberId) return -1;
    if (primaryMemberId && b.id === primaryMemberId) return 1;
    return (countByMember.get(b.id) || 0) - (countByMember.get(a.id) || 0);
  });

  achievements.sort((a, b) => b.date.localeCompare(a.date));

  return {
    workspaceName:
      members.length === 1 && primaryName ? `${primaryName} · 科研成果纪年录` : '科研成果纪年录',
    workspaceDescription: defaultAffiliation,
    primaryMemberId,
    members,
    achievements,
  };
}
