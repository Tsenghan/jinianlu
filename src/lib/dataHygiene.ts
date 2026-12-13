import { Achievement, Contributor, MemberProfile } from '../types/archive';
import { normalizePersonName } from './externalImport';
import {
  harmonizeCategoryFields,
  isExternalContributor,
  normalizeDateAndYear,
  sanitizeAttachments,
} from './validation';

export function canonicalizeMemberName(rawName: string): string {
  return normalizePersonName(rawName) || rawName.trim();
}

/** Loose comparison key for person names: strips brackets / punctuation / spaces, lower-cases. */
export function personNameKey(rawName: string): string {
  return canonicalizeMemberName(rawName)
    .toLowerCase()
    .replace(/[\s.\u00b7\u2027\u30fb\-_,]+/g, '');
}

/** All keys under which a member can be recognised (name + aliases). */
export function memberNameKeys(member: Pick<MemberProfile, 'name' | 'aliases'>): string[] {
  const keys = new Set<string>();
  const main = personNameKey(member.name);
  if (main) keys.add(main);
  for (const alias of member.aliases || []) {
    const k = personNameKey(alias);
    if (k) keys.add(k);
  }
  return Array.from(keys);
}

/**
 * Finds the archive member matching a printed author name (exact canonical name or alias).
 * Returns null when no member matches - callers should then keep the person as an external author.
 */
export function findMemberByName(
  members: Array<Pick<MemberProfile, 'id' | 'name' | 'aliases'>>,
  rawName: string
): (typeof members)[number] | null {
  const key = personNameKey(rawName);
  if (!key) return null;
  for (const m of members) {
    if (memberNameKeys(m).includes(key)) return m;
  }
  return null;
}

function isGenericRole(role: string): boolean {
  const r = role.trim();
  return !r || r === '参与人' || r === '参与完成人' || r === '主要完成人';
}

function detailMapsEqual(a: Record<string, string>, b: Record<string, string>): boolean {
  const aKeys = Object.keys(a);
  const bKeys = Object.keys(b);
  if (aKeys.length !== bKeys.length) return false;
  for (const k of aKeys) {
    if (a[k] !== b[k]) return false;
  }
  return true;
}

export interface DuplicateRepairReport {
  changed: boolean;
  members: MemberProfile[];
  achievements: Achievement[];
  updatedMembers: MemberProfile[];
  deletedMemberIds: string[];
  updatedAchievements: Achievement[];
  /** Always 0 since v1.2: same-name members are no longer auto-merged (use manual merge). */
  duplicateMembersMerged: number;
  duplicateContributorsRemoved: number;
  /** Contributors pointing to a member that no longer exists, converted to external authors. */
  danglingContributorsDetached: number;
}

/**
 * Normalises a single achievement's contributor list:
 * - contributors referencing unknown members become external authors (name kept, rank kept);
 * - duplicate contributors (same member id or same name) are collapsed;
 * - ranks are renumbered 1..n in their existing order; memberIds = internal members only.
 */
export function normalizeAchievementContributors(
  ach: Achievement,
  knownMemberIds: Set<string>,
  memberNameById?: Map<string, string>
): { contributors: Contributor[]; memberIds: string[]; featured: string[]; removed: number; detached: number } {
  const deduped: Contributor[] = [];
  const byIdIndex = new Map<string, number>();
  const byNameIndex = new Map<string, number>();
  let removed = 0;
  let detached = 0;

  for (const rawC of ach.contributors || []) {
    let memberId = rawC.memberId || '';
    if (memberId && !knownMemberIds.has(memberId)) {
      memberId = '';
      detached += 1;
    }
    const name =
      (memberId && memberNameById?.get(memberId)) || canonicalizeMemberName(rawC.name || '') || rawC.name;
    if (!name) continue;
    const nameKey = personNameKey(name);

    const existingIdx =
      memberId && byIdIndex.has(memberId)
        ? byIdIndex.get(memberId)!
        : nameKey && byNameIndex.has(nameKey)
          ? byNameIndex.get(nameKey)!
          : -1;

    if (existingIdx >= 0) {
      const prev = deduped[existingIdx];
      const betterRole =
        isGenericRole(prev.role) && !isGenericRole(rawC.role) ? rawC.role : prev.role;
      deduped[existingIdx] = {
        ...prev,
        memberId: prev.memberId || memberId,
        role: betterRole,
        isCorresponding: Boolean(prev.isCorresponding || rawC.isCorresponding),
      };
      if (memberId) byIdIndex.set(memberId, existingIdx);
      removed += 1;
      continue;
    }

    const insertIdx = deduped.length;
    deduped.push({
      memberId,
      name,
      role: rawC.role,
      rank: insertIdx + 1,
      isCorresponding: Boolean(rawC.isCorresponding),
    });
    if (memberId) byIdIndex.set(memberId, insertIdx);
    if (nameKey) byNameIndex.set(nameKey, insertIdx);
  }

  const contributors = deduped.map((c, idx) => ({ ...c, rank: idx + 1 }));
  const memberIds = Array.from(
    new Set(contributors.filter((c) => !isExternalContributor(c)).map((c) => c.memberId))
  );
  const featured = Array.from(new Set(ach.featuredByMemberIds || [])).filter((id) =>
    memberIds.includes(id)
  );
  return { contributors, memberIds, featured, removed, detached };
}

function arraysEqual(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

function contributorsEqual(a: Contributor[], b: Contributor[]): boolean {
  if (a.length !== b.length) return false;
  return a.every(
    (c, i) =>
      c.memberId === b[i].memberId &&
      c.name === b[i].name &&
      c.role === b[i].role &&
      c.rank === b[i].rank &&
      Boolean(c.isCorresponding) === Boolean(b[i].isCorresponding)
  );
}

/**
 * Deterministic data hygiene pass. Since v1.2 it NEVER merges or deletes members on its own
 * (Chinese homonyms are common; merging must be an explicit user action). It only:
 * - backfills missing member fields (aliases);
 * - detaches contributors referencing deleted members into external authors;
 * - collapses duplicate contributors inside one achievement;
 * - harmonises legacy category detail keys / dates / attachments.
 */
export function repairArchiveDuplicates(
  members: MemberProfile[],
  achievements: Achievement[],
  actorUid: string
): DuplicateRepairReport {
  const now = new Date().toISOString();
  const updatedMembers: MemberProfile[] = [];

  const repairedMembers = members.map((m) => {
    if (Array.isArray(m.aliases)) return m;
    const next = { ...m, aliases: [] as string[] };
    updatedMembers.push(next);
    return next;
  });

  const knownIds = new Set(repairedMembers.map((m) => m.id));
  const nameById = new Map(repairedMembers.map((m) => [m.id, m.name]));

  const updatedAchievements: Achievement[] = [];
  let duplicateContributorsRemoved = 0;
  let danglingContributorsDetached = 0;

  const repairedAchievements = achievements.map((ach) => {
    const norm = normalizeAchievementContributors(ach, knownIds, nameById);
    duplicateContributorsRemoved += norm.removed;
    danglingContributorsDetached += norm.detached;

    let achChanged =
      !contributorsEqual(norm.contributors, ach.contributors || []) ||
      !arraysEqual(norm.memberIds, ach.memberIds || []) ||
      !arraysEqual(norm.featured, ach.featuredByMemberIds || []);

    const oldDetail = (ach.detail && typeof ach.detail === 'object' ? ach.detail : {}) as Record<
      string,
      string
    >;
    const harmonized = harmonizeCategoryFields({
      category: ach.category,
      title: ach.title,
      date: ach.date,
      level: ach.level,
      code: ach.code,
      summary: ach.summary,
      rawDetail: oldDetail,
    });
    const { date: nextDate, year: nextYear } = normalizeDateAndYear(harmonized.date, ach.year);

    if (
      nextDate !== ach.date ||
      nextYear !== ach.year ||
      harmonized.level !== ach.level ||
      harmonized.code !== ach.code ||
      harmonized.summary !== ach.summary ||
      !detailMapsEqual(oldDetail, harmonized.detail)
    ) {
      achChanged = true;
    }

    const nextAttachments = sanitizeAttachments(ach.attachments);
    if (!Array.isArray(ach.attachments)) {
      achChanged = true;
    }

    if (!achChanged) return ach;

    const repaired: Achievement = {
      ...ach,
      date: nextDate,
      year: nextYear,
      level: harmonized.level,
      code: harmonized.code,
      summary: harmonized.summary,
      detail: harmonized.detail,
      attachments: nextAttachments,
      contributors: norm.contributors,
      memberIds: norm.memberIds,
      featuredByMemberIds: norm.featured,
      updatedByUid: actorUid,
      updatedAt: now,
    };
    updatedAchievements.push(repaired);
    return repaired;
  });

  const changed = updatedMembers.length > 0 || updatedAchievements.length > 0;

  return {
    changed,
    members: repairedMembers,
    achievements: repairedAchievements,
    updatedMembers,
    deletedMemberIds: [],
    updatedAchievements,
    duplicateMembersMerged: 0,
    duplicateContributorsRemoved,
    danglingContributorsDetached,
  };
}

/**
 * Explicit, user-initiated merge: folds `sourceId` into `targetId`.
 * Profile fields of the target win; empty target fields are filled from the source;
 * source name + aliases become aliases of the target. All contributor references are re-pointed.
 */
export function mergeMembersInto(
  members: MemberProfile[],
  achievements: Achievement[],
  sourceId: string,
  targetId: string,
  actorUid: string
): { members: MemberProfile[]; achievements: Achievement[]; affected: number } | null {
  const source = members.find((m) => m.id === sourceId);
  const target = members.find((m) => m.id === targetId);
  if (!source || !target || source.id === target.id) return null;
  const now = new Date().toISOString();

  const aliasSet = new Set<string>([...(target.aliases || []), source.name, ...(source.aliases || [])]);
  aliasSet.delete(target.name);
  const areas = new Set<string>([...(target.researchAreas || []), ...(source.researchAreas || [])]);

  const merged: MemberProfile = {
    ...target,
    title: target.title || source.title,
    affiliation: target.affiliation || source.affiliation,
    email: target.email || source.email,
    bio: target.bio || source.bio,
    researchAreas: Array.from(areas).slice(0, 8),
    aliases: Array.from(aliasSet).slice(0, 8),
    updatedByUid: actorUid,
    updatedAt: now,
  };

  const nextMembers = members.filter((m) => m.id !== sourceId).map((m) => (m.id === targetId ? merged : m));
  const knownIds = new Set(nextMembers.map((m) => m.id));
  const nameById = new Map(nextMembers.map((m) => [m.id, m.name]));
  let affected = 0;

  const nextAchievements = achievements.map((a) => {
    const touches =
      a.memberIds.includes(sourceId) ||
      a.contributors.some((c) => c.memberId === sourceId) ||
      a.featuredByMemberIds.includes(sourceId);
    if (!touches) return a;
    affected += 1;
    const repointed: Achievement = {
      ...a,
      contributors: a.contributors.map((c) =>
        c.memberId === sourceId ? { ...c, memberId: targetId, name: merged.name } : c
      ),
      featuredByMemberIds: a.featuredByMemberIds.map((id) => (id === sourceId ? targetId : id)),
    };
    const norm = normalizeAchievementContributors(repointed, knownIds, nameById);
    return {
      ...repointed,
      contributors: norm.contributors,
      memberIds: norm.memberIds,
      featuredByMemberIds: norm.featured,
      updatedByUid: actorUid,
      updatedAt: now,
    };
  });

  return { members: nextMembers, achievements: nextAchievements, affected };
}

/**
 * Removes a member profile WITHOUT altering author lists: every contributor entry of that member
 * keeps its name, role and rank but becomes an external author (memberId = '').
 * Achievements whose only archive member is the removed one are reported as `orphaned`
 * (they stay in the archive and remain visible in the "all members" view).
 */
export function detachMemberToExternal(
  members: MemberProfile[],
  achievements: Achievement[],
  memberId: string,
  actorUid: string
): { members: MemberProfile[]; achievements: Achievement[]; affected: number; orphaned: number } {
  const now = new Date().toISOString();
  let affected = 0;
  let orphaned = 0;
  const nextAchievements = achievements.map((a) => {
    const touches =
      a.memberIds.includes(memberId) ||
      a.contributors.some((c) => c.memberId === memberId) ||
      a.featuredByMemberIds.includes(memberId);
    if (!touches) return a;
    affected += 1;
    const contributors = a.contributors.map((c) =>
      c.memberId === memberId ? { ...c, memberId: '' } : c
    );
    const memberIds = a.memberIds.filter((id) => id !== memberId);
    if (memberIds.length === 0) orphaned += 1;
    return {
      ...a,
      contributors,
      memberIds,
      featuredByMemberIds: a.featuredByMemberIds.filter((id) => id !== memberId),
      updatedByUid: actorUid,
      updatedAt: now,
    };
  });
  return {
    members: members.filter((m) => m.id !== memberId),
    achievements: nextAchievements,
    affected,
    orphaned,
  };
}
