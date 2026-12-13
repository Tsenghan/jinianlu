import {
  Achievement,
  AchievementAttachment,
  AchievementCategory,
  AchievementDetailMap,
  ALLOWED_DETAIL_KEYS,
  BLUEPRINT_LIMITS,
  CATEGORY_ORDER,
  Contributor,
  MemberProfile,
} from '../types/archive';

export function generateSafeId(prefix: string): string {
  const randomPart =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().replace(/-/g, '').slice(0, 12)
      : Math.random().toString(36).slice(2, 14);
  const raw = `${prefix}_${Date.now().toString(36)}_${randomPart}`;
  return sanitizeId(raw);
}

export function sanitizeId(id: string): string {
  const cleaned = id.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, BLUEPRINT_LIMITS.ID_MAX);
  return cleaned.length > 0 ? cleaned : `id_${Date.now().toString(36)}`;
}

export function isValidId(id: string): boolean {
  return (
    typeof id === 'string' &&
    id.length >= 1 &&
    id.length <= BLUEPRINT_LIMITS.ID_MAX &&
    BLUEPRINT_LIMITS.ID_PATTERN.test(id)
  );
}

export function clampString(val: unknown, maxLen: number): string {
  if (typeof val !== 'string') return '';
  return val.trim().slice(0, maxLen);
}

export function parseFlexibleDate(
  rawInput: string
): { valid: true; date: string; year: number } | { valid: false } {
  const cleaned = clampString(rawInput, 32)
    .replace(/年/g, '-')
    .replace(/月/g, '-')
    .replace(/日/g, '')
    .replace(/[./]/g, '-')
    .replace(/-+$/g, '')
    .trim();

  if (!cleaned) return { valid: false };

  const match = cleaned.match(/^(\d{4})(?:-(\d{1,2})(?:-(\d{1,2}))?)?$/);
  if (!match) return { valid: false };

  const year = parseInt(match[1], 10);
  if (
    !Number.isFinite(year) ||
    year < BLUEPRINT_LIMITS.YEAR_MIN ||
    year > BLUEPRINT_LIMITS.YEAR_MAX
  ) {
    return { valid: false };
  }

  if (!match[2]) {
    return { valid: true, date: String(year), year };
  }

  const month = parseInt(match[2], 10);
  if (!Number.isFinite(month) || month < 1 || month > 12) {
    return { valid: false };
  }
  const mm = String(month).padStart(2, '0');

  if (!match[3]) {
    return { valid: true, date: `${year}-${mm}`, year };
  }

  const day = parseInt(match[3], 10);
  if (!Number.isFinite(day) || day < 1 || day > 31) {
    return { valid: false };
  }
  const checkDate = new Date(Date.UTC(year, month - 1, day));
  if (
    checkDate.getUTCFullYear() !== year ||
    checkDate.getUTCMonth() !== month - 1 ||
    checkDate.getUTCDate() !== day
  ) {
    return { valid: false };
  }
  const dd = String(day).padStart(2, '0');
  return { valid: true, date: `${year}-${mm}-${dd}`, year };
}

export function normalizeDateAndYear(
  dateInput: string,
  yearInput?: number
): { date: string; year: number } {
  const parsed = parseFlexibleDate(dateInput);
  if (parsed.valid) {
    return { date: parsed.date, year: parsed.year };
  }

  const fallbackYear = new Date().getFullYear();
  const candidateYear =
    typeof yearInput === 'number' && Number.isFinite(yearInput)
      ? Math.round(yearInput)
      : fallbackYear;
  const boundedYear = Math.min(
    BLUEPRINT_LIMITS.YEAR_MAX,
    Math.max(BLUEPRINT_LIMITS.YEAR_MIN, candidateYear)
  );
  return { date: String(boundedYear), year: boundedYear };
}

export function sanitizeStringList(list: unknown, maxItems: number, maxItemLen = 128): string[] {
  if (!Array.isArray(list)) return [];
  const unique = new Set<string>();
  const result: string[] = [];
  for (const item of list) {
    if (typeof item !== 'string') continue;
    const cleaned = item.trim().slice(0, maxItemLen);
    if (cleaned && !unique.has(cleaned)) {
      unique.add(cleaned);
      result.push(cleaned);
      if (result.length >= maxItems) break;
    }
  }
  return result;
}

export function sanitizeDetailMap(raw: unknown): AchievementDetailMap {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const result: AchievementDetailMap = {};
  let count = 0;
  for (const [key, val] of Object.entries(raw as Record<string, unknown>)) {
    if (!ALLOWED_DETAIL_KEYS.has(key)) continue;
    if (val === null || val === undefined) continue;
    const strVal = String(val).trim().slice(0, BLUEPRINT_LIMITS.ACHIEVEMENT_DETAIL_VAL_MAX);
    if (!strVal) continue;
    result[key] = strVal;
    count += 1;
    if (count >= BLUEPRINT_LIMITS.ACHIEVEMENT_DETAIL_MAX_KEYS) break;
  }
  return result;
}

export function sanitizeAttachments(raw: unknown): AchievementAttachment[] {
  if (!Array.isArray(raw)) return [];
  const seenIds = new Set<string>();
  const result: AchievementAttachment[] = [];

  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Partial<AchievementAttachment>;
    const id = sanitizeId(String(obj.id || ''));
    const storedName = clampString(obj.storedName, 160);
    if (!id || seenIds.has(id)) continue;
    if (!BLUEPRINT_LIMITS.STORED_FILE_PATTERN.test(storedName)) continue;

    const name = clampString(obj.name, BLUEPRINT_LIMITS.ATTACHMENT_NAME_MAX) || storedName;
    const label = clampString(obj.label, BLUEPRINT_LIMITS.ATTACHMENT_LABEL_MAX) || '证明材料';
    const mimeType = clampString(obj.mimeType, 100) || 'application/octet-stream';
    const rawSize = typeof obj.size === 'number' ? obj.size : Number(obj.size || 0);
    const size =
      Number.isFinite(rawSize) && rawSize >= 0
        ? Math.min(BLUEPRINT_LIMITS.ATTACHMENT_SIZE_MAX, Math.round(rawSize))
        : 0;
    const uploadedAt = clampString(obj.uploadedAt, 40) || new Date().toISOString();

    seenIds.add(id);
    result.push({
      id,
      name,
      label,
      storedName,
      mimeType,
      size,
      uploadedAt,
    });
    if (result.length >= BLUEPRINT_LIMITS.ACHIEVEMENT_ATTACHMENTS_MAX) break;
  }

  return result;
}

/**
 * Harmonizes legacy/duplicate detail keys (such as start_date, apply_date, award_date,
 * publish_date, index/partition, grant_no, standard_type, subtype) into canonical fields
 * so neither UI forms nor Agent API inputs suffer from ambiguous or duplicate fields.
 */
export function harmonizeCategoryFields(input: {
  category: AchievementCategory;
  title: string;
  date: string;
  level: string;
  code: string;
  summary: string;
  rawDetail: Record<string, unknown>;
}): {
  date: string;
  level: string;
  code: string;
  summary: string;
  detail: AchievementDetailMap;
} {
  const { category, title } = input;
  let date = input.date;
  let level = input.level;
  let code = input.code;
  let summary = input.summary;
  const raw = { ...input.rawDetail };

  const promoteDate = (legacyKey: string) => {
    const val = typeof raw[legacyKey] === 'string' ? raw[legacyKey].trim() : '';
    if (val) {
      const parsedLegacy = parseFlexibleDate(val);
      const parsedCurrent = parseFlexibleDate(date);
      if (parsedLegacy.valid) {
        if (!parsedCurrent.valid || parsedLegacy.date.length > parsedCurrent.date.length) {
          date = parsedLegacy.date;
        }
      }
    }
    delete raw[legacyKey];
  };

  if (category === 'project') {
    promoteDate('start_date');
  } else if (category === 'paper') {
    const idxStr = typeof raw.index === 'string' ? raw.index.trim() : '';
    const partStr = typeof raw.partition === 'string' ? raw.partition.trim() : '';
    if (!level && (idxStr || partStr)) {
      level = [idxStr, partStr].filter(Boolean).join(' · ');
    }
    delete raw.index;
    delete raw.partition;
  } else if (category === 'patent') {
    promoteDate('apply_date');
    level = '';
    const grantNo = typeof raw.grant_no === 'string' ? raw.grant_no.trim() : '';
    if (grantNo && !code) {
      code = grantNo;
    }
    delete raw.grant_no;

    // Rescue misplaced application numbers in legacy transfer or summary text
    const transferStr = typeof raw.transfer === 'string' ? raw.transfer.trim() : '';
    if (transferStr && /申请号/.test(transferStr)) {
      const m = transferStr.match(/申请号[:：\s]*([A-Za-z0-9.]+)/);
      if (m && !raw.apply_no) {
        raw.apply_no = m[1];
      }
      const remainder = transferStr
        .replace(/申请号[:：\s]*[A-Za-z0-9.]+\s*[，,、;；]?\s*/, '')
        .trim();
      if (
        remainder &&
        !summary.includes(remainder) &&
        !(remainder.includes('审查意见') && summary.includes('审查意见'))
      ) {
        summary = summary ? `${summary}；${remainder}` : remainder;
      }
      delete raw.transfer;
    }
    if (!raw.apply_no && summary) {
      const m = summary.match(/申请号[:：\s]*([A-Za-z0-9.]+)/);
      if (m) {
        raw.apply_no = m[1];
      }
    }
  } else if (category === 'honor') {
    promoteDate('award_date');
    const grade = typeof raw.award_grade === 'string' ? raw.award_grade.trim() : '';
    if (grade === '其他') {
      delete raw.award_grade;
    } else if (grade && level.endsWith(` · ${grade}`)) {
      level = level.slice(0, -` · ${grade}`.length).trim();
    }
  } else if (category === 'standard') {
    promoteDate('publish_date');
    const stdType = typeof raw.standard_type === 'string' ? raw.standard_type.trim() : '';
    if (stdType && !level) {
      level = stdType;
    }
    delete raw.standard_type;
  } else if (category === 'other') {
    const sub = typeof raw.subtype === 'string' ? raw.subtype.trim() : '';
    if (sub && sub !== '其他' && (!level || level === '其他')) {
      level = sub;
    }
    if (sub === '其他' && /产业发展报告|发展报告/.test(title) && (level === '省部级' || !level)) {
      level = '行业 / 产业报告';
    }
    delete raw.subtype;
  }

  return {
    date,
    level,
    code,
    summary,
    detail: sanitizeDetailMap(raw),
  };
}

export function isExternalContributor(c: Pick<Contributor, 'memberId'>): boolean {
  return !c.memberId;
}

/** Contributors that reference an archive member (external authors excluded). */
export function internalContributors(achievement: Pick<Achievement, 'contributors'>): Contributor[] {
  return (achievement.contributors || []).filter((c) => !isExternalContributor(c));
}

export function sanitizeContributors(contributors: unknown): Contributor[] {
  if (!Array.isArray(contributors)) return [];
  const seenIds = new Set<string>();
  const seenNameIdx = new Map<string, number>();
  const result: Contributor[] = [];

  for (let i = 0; i < contributors.length; i++) {
    const c = contributors[i] as Partial<Contributor> | null | undefined;
    if (!c || typeof c !== 'object') continue;
    const rawMemberId = typeof c.memberId === 'string' ? c.memberId.trim() : '';
    // Empty memberId => external author (kept for a complete author list, never counted).
    const memberId = rawMemberId ? sanitizeId(rawMemberId) : '';
    const name = clampString(c.name, BLUEPRINT_LIMITS.MEMBER_NAME_MAX);
    const role = clampString(c.role, BLUEPRINT_LIMITS.CONTRIBUTOR_ROLE_MAX) || '参与人';
    if (!name) continue;
    if (memberId && seenIds.has(memberId)) continue;

    const normNameKey = name.replace(/[（(].*?[)）]/g, '').trim().toLowerCase();
    if (normNameKey && seenNameIdx.has(normNameKey)) {
      const existingIdx = seenNameIdx.get(normNameKey)!;
      const prev = result[existingIdx];
      // Same name twice: prefer the internal (member-linked) entry, merge corresponding flag.
      result[existingIdx] = {
        ...prev,
        memberId: prev.memberId || memberId,
        isCorresponding: prev.isCorresponding || Boolean(c.isCorresponding),
      };
      if (memberId) seenIds.add(memberId);
      continue;
    }

    if (memberId) seenIds.add(memberId);
    if (normNameKey) seenNameIdx.set(normNameKey, result.length);

    const rawRank =
      typeof c.rank === 'number' && Number.isFinite(c.rank) ? Math.round(c.rank) : result.length + 1;
    const rank = Math.min(100, Math.max(1, rawRank));

    result.push({
      memberId,
      name,
      role,
      rank,
      isCorresponding: Boolean(c.isCorresponding),
    });

    if (result.length >= BLUEPRINT_LIMITS.ACHIEVEMENT_CONTRIBUTORS_MAX) break;
  }

  return result.sort((a, b) => a.rank - b.rank).map((c, idx) => ({ ...c, rank: idx + 1 }));
}

export function sanitizeMemberInput(
  input: Partial<MemberProfile>,
  archiveId: string,
  actorUid: string,
  existing?: MemberProfile
): { valid: true; data: MemberProfile } | { valid: false; error: string } {
  const name = clampString(input.name, BLUEPRINT_LIMITS.MEMBER_NAME_MAX);
  if (!name) {
    return { valid: false, error: '请填写成员姓名' };
  }

  const now = new Date().toISOString();
  const id = existing ? existing.id : sanitizeId(input.id || generateSafeId('mem'));

  const data: MemberProfile = {
    id,
    archiveId: sanitizeId(archiveId),
    name,
    title: clampString(input.title, BLUEPRINT_LIMITS.MEMBER_TITLE_MAX),
    affiliation: clampString(input.affiliation, BLUEPRINT_LIMITS.MEMBER_AFFILIATION_MAX),
    email: clampString(input.email, BLUEPRINT_LIMITS.MEMBER_EMAIL_MAX),
    researchAreas: sanitizeStringList(input.researchAreas, BLUEPRINT_LIMITS.RESEARCH_AREAS_MAX, 50),
    bio: clampString(input.bio, BLUEPRINT_LIMITS.MEMBER_BIO_MAX),
    aliases: sanitizeStringList(
      input.aliases ?? existing?.aliases ?? [],
      BLUEPRINT_LIMITS.MEMBER_ALIASES_MAX,
      BLUEPRINT_LIMITS.MEMBER_NAME_MAX
    ).filter((alias) => alias !== name),
    createdByUid: existing ? existing.createdByUid : sanitizeId(actorUid),
    updatedByUid: sanitizeId(actorUid),
    createdAt: existing ? existing.createdAt : now,
    updatedAt: now,
  };

  return { valid: true, data };
}

export function sanitizeAchievementInput(
  input: Partial<Achievement>,
  archiveId: string,
  actorUid: string,
  existing?: Achievement
): { valid: true; data: Achievement } | { valid: false; error: string } {
  const title = clampString(input.title, BLUEPRINT_LIMITS.ACHIEVEMENT_TITLE_MAX);
  if (!title) {
    return { valid: false, error: '请填写成果标题' };
  }

  const category: AchievementCategory = CATEGORY_ORDER.includes(input.category as AchievementCategory)
    ? (input.category as AchievementCategory)
    : 'paper';

  const rawDetailObj =
    input.detail && typeof input.detail === 'object' && !Array.isArray(input.detail)
      ? (input.detail as Record<string, unknown>)
      : {};

  const harmonized = harmonizeCategoryFields({
    category,
    title,
    date: String(input.date || ''),
    level: clampString(input.level, BLUEPRINT_LIMITS.ACHIEVEMENT_LEVEL_MAX),
    code: clampString(input.code, BLUEPRINT_LIMITS.ACHIEVEMENT_CODE_MAX),
    summary: clampString(input.summary, BLUEPRINT_LIMITS.ACHIEVEMENT_SUMMARY_MAX),
    rawDetail: rawDetailObj,
  });

  const { date, year } = normalizeDateAndYear(harmonized.date, input.year);

  const rawFunding = typeof input.funding === 'number' ? input.funding : Number(input.funding || 0);
  const funding =
    category === 'project' && Number.isFinite(rawFunding) && rawFunding >= 0
      ? Math.min(BLUEPRINT_LIMITS.FUNDING_MAX, Math.round(rawFunding * 100) / 100)
      : 0;

  const contributors = sanitizeContributors(input.contributors);
  if (contributors.length === 0) {
    return { valid: false, error: '请至少填写一位作者 / 完成人' };
  }
  if (!contributors.some((c) => !isExternalContributor(c))) {
    return {
      valid: false,
      error: '请至少关联一位档案成员（外部作者只记录姓名，不计入统计）',
    };
  }

  const memberIds = sanitizeStringList(
    contributors.filter((c) => !isExternalContributor(c)).map((c) => c.memberId),
    BLUEPRINT_LIMITS.ACHIEVEMENT_CONTRIBUTORS_MAX,
    BLUEPRINT_LIMITS.ID_MAX
  );

  const featuredByMemberIds = sanitizeStringList(
    input.featuredByMemberIds ?? existing?.featuredByMemberIds ?? [],
    BLUEPRINT_LIMITS.ACHIEVEMENT_CONTRIBUTORS_MAX,
    BLUEPRINT_LIMITS.ID_MAX
  ).filter((id) => memberIds.includes(id));

  const attachments = sanitizeAttachments(input.attachments ?? existing?.attachments ?? []);

  const rawUrl = clampString(input.url, BLUEPRINT_LIMITS.ACHIEVEMENT_URL_MAX);
  let safeUrl = '';
  if (rawUrl) {
    if (rawUrl.startsWith('http://') || rawUrl.startsWith('https://')) {
      safeUrl = rawUrl;
    } else if (!/^[a-zA-Z]+:/.test(rawUrl)) {
      safeUrl = `https://${rawUrl}`;
    }
  }

  const now = new Date().toISOString();
  const id = existing ? existing.id : sanitizeId(input.id || generateSafeId('ach'));

  const level =
    category === 'patent'
      ? ''
      : clampString(harmonized.level, BLUEPRINT_LIMITS.ACHIEVEMENT_LEVEL_MAX);

  const data: Achievement = {
    id,
    archiveId: sanitizeId(archiveId),
    category,
    title,
    date,
    year,
    level,
    organization: clampString(input.organization, BLUEPRINT_LIMITS.ACHIEVEMENT_ORG_MAX),
    code: clampString(harmonized.code, BLUEPRINT_LIMITS.ACHIEVEMENT_CODE_MAX),
    status: clampString(input.status, BLUEPRINT_LIMITS.ACHIEVEMENT_STATUS_MAX) || '已完成',
    funding,
    summary: clampString(harmonized.summary, BLUEPRINT_LIMITS.ACHIEVEMENT_SUMMARY_MAX),
    url: safeUrl.slice(0, BLUEPRINT_LIMITS.ACHIEVEMENT_URL_MAX),
    tags: sanitizeStringList(input.tags, BLUEPRINT_LIMITS.ACHIEVEMENT_TAGS_MAX, 40),
    detail: harmonized.detail,
    attachments,
    contributors,
    memberIds,
    featuredByMemberIds,
    createdByUid: existing ? existing.createdByUid : sanitizeId(actorUid),
    updatedByUid: sanitizeId(actorUid),
    createdAt: existing ? existing.createdAt : now,
    updatedAt: now,
  };

  return { valid: true, data };
}

export function isCollectiveHonor(achievement: Achievement): boolean {
  if (achievement.category !== 'honor') return false;
  return (
    achievement.detail?.honor_scope === '集体' ||
    Boolean(achievement.detail?.collective_name) ||
    (achievement.contributors.length > 0 &&
      achievement.contributors.every((c) => /集体成员|集体负责人/.test(c.role)))
  );
}

export function isLeadContributor(achievement: Achievement, memberId: string): boolean {
  if (!memberId) return false; // external authors are never counted
  if (isCollectiveHonor(achievement)) return false;
  const c = achievement.contributors.find((item) => item.memberId === memberId);
  if (!c) return false;
  if (
    c.isCorresponding ||
    /第一|共同一作|主持|负责人|主编|独立获奖|排名第一|个人获奖|通讯|著作权人/.test(c.role)
  ) {
    return true;
  }
  if (
    /参与|骨干|排名第三|第二|第三|副主编|参编|主要发明人|主要完成人|主要起草人|参与起草人|主要开发人|参与完成人|第[2-9]|集体成员/.test(
      c.role
    )
  ) {
    return false;
  }
  return c.rank === 1 && achievement.contributors.length > 1;
}

/**
 * True if at least one contributor recorded in the archive is a lead contributor on this achievement.
 */
export function hasAnyLeadContributor(achievement: Achievement): boolean {
  if (isCollectiveHonor(achievement)) return false;
  return internalContributors(achievement).some((c) => isLeadContributor(achievement, c.memberId));
}

/**
 * Unified lead check: checks specific member when memberId is provided,
 * or checks whether any archive member leads the achievement in all-members view.
 */
export function isEffectiveLead(achievement: Achievement, memberId?: string | null): boolean {
  if (memberId && memberId !== 'all') {
    return isLeadContributor(achievement, memberId);
  }
  return hasAnyLeadContributor(achievement);
}

/**
 * Project funding accounting rule: ONLY count funding for projects where the target member
 * (or at least one in-archive member when viewing 'all') is a lead/PI contributor.
 */
export function sumLeadProjectFunding(
  achievements: Achievement[],
  memberId?: string | null
): number {
  const sum = achievements.reduce((acc, item) => {
    if (item.category !== 'project') return acc;
    if (!isEffectiveLead(item, memberId)) return acc;
    return acc + (item.funding || 0);
  }, 0);
  return Math.round(sum * 100) / 100;
}

/**
 * Returns missing/incomplete field hints for ledger data hygiene checks.
 * When memberId is provided, role/rank checks are evaluated specifically for that member.
 */
export function getIncompleteReasons(a: Achievement, memberId?: string | null): string[] {
  const reasons: string[] = [];
  if ((a.memberIds || []).length === 0) {
    reasons.push('未关联档案成员');
  }
  if (
    a.tags.some((t) => /待补/.test(t)) ||
    /待补|信息待补充/.test(a.summary)
  ) {
    reasons.push('含待补充备注');
  }
  if (a.category === 'honor') {
    if (!a.organization || a.organization === '待补充') reasons.push('缺授奖单位');
    if (!isCollectiveHonor(a) && !a.detail.rank) {
      const targetContrib =
        memberId && memberId !== 'all'
          ? a.contributors.find((c) => c.memberId === memberId)
          : internalContributors(a)[0];
      const roleStr = targetContrib?.role || '';
      const hasExplicitRank =
        /独立|排名第一|排名第二|第一|第二/.test(roleStr) ||
        (/第三/.test(roleStr) && !/及以后/.test(roleStr));
      if (!hasExplicitRank && /参与|待补/.test(roleStr)) {
        reasons.push('缺具体排名');
      }
    }
  }
  if (a.category === 'project') {
    if (!a.detail.end_date && a.status !== '申报中') reasons.push('缺结题/截止日期');
  }
  if (a.category === 'paper') {
    if (!a.organization) reasons.push('缺期刊/会议名');
  }
  if (a.category === 'patent') {
    if (!a.code && !a.detail.apply_no) reasons.push('缺专利号/申请号');
  }
  if (a.category === 'standard') {
    if (!a.code) reasons.push('缺标准号/登记号');
  }
  return reasons;
}
