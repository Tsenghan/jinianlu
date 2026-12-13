import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import express, {
  type NextFunction,
  type Request,
  type RequestHandler,
  type Response,
  type Router,
} from 'express';
import {
  Achievement,
  AchievementAttachment,
  AchievementCategory,
  ArchiveWorkspace,
  BLUEPRINT_LIMITS,
  CATEGORY_META,
  CATEGORY_ORDER,
  Contributor,
  MemberProfile,
  TrashEntry,
} from './src/types/archive';
import {
  convertExternalArchiveJson,
  isExternalArchiveFormat,
  normalizePersonName,
  splitAuthorNames,
} from './src/lib/externalImport';
import {
  clampString,
  generateSafeId,
  getIncompleteReasons,
  hasAnyLeadContributor,
  isCollectiveHonor,
  isEffectiveLead,
  isLeadContributor,
  isValidId,
  sanitizeAchievementInput,
  sanitizeAttachments,
  sanitizeMemberInput,
  sanitizeStringList,
  sumLeadProjectFunding,
} from './src/lib/validation';
import {
  canonicalizeMemberName,
  detachMemberToExternal,
  findMemberByName,
  memberNameKeys,
  mergeMembersInto,
  repairArchiveDuplicates,
} from './src/lib/dataHygiene';
import {
  formatAnnualReviewNarrative,
  formatArchiveMarkdownBook,
  formatBibTeX,
  formatCSV,
  formatGBT7714,
  formatPortableJSON,
  formatResumeMarkdown,
  formatSelfHostSQL,
} from './src/lib/textExporter';

interface ArchiveStoreFile {
  schemaVersion: '1.0.0';
  /** Monotonic change counter; bumped on every write, broadcast to clients (SSE). */
  revision?: number;
  workspace: ArchiveWorkspace;
  members: MemberProfile[];
  achievements: Achievement[];
  /** Soft-deleted achievements (recycle bin). Auto-purged after TRASH_RETENTION_DAYS. */
  trash?: TrashEntry[];
}

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------

const PORT = Number(process.env.PORT) || 3000;
const ARCHIVE_ID = 'local_default';
const SYSTEM_ACTOR = 'local_server';
const DATA_DIR = process.env.DATA_DIR
  ? path.resolve(process.env.DATA_DIR)
  : path.resolve(process.cwd(), 'data');
const STORE_FILE = path.resolve(DATA_DIR, 'archive-store.json');
const ATTACHMENTS_DIR = path.resolve(DATA_DIR, 'attachments');
const BACKUP_DIR = path.resolve(DATA_DIR, 'backups');
const DEMO_SEED_FILE = path.resolve(process.cwd(), 'examples', 'demo-archive.json');
const INIT_EMPTY =
  process.env.JINIANLU_INIT_EMPTY === '1' || process.env.JINIANLU_INIT_EMPTY === 'true';
const ALLOW_DEMO_RESET = process.env.JINIANLU_DISABLE_DEMO_RESET !== '1';

const API_TOKEN = (process.env.JINIANLU_API_TOKEN || '').trim();
const SESSION_COOKIE_NAME = 'jinianlu_session';
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
// Without an access token the instance is only exposed on loopback unless HOST is set explicitly.
const HOST = (process.env.HOST || '').trim() || (API_TOKEN ? '0.0.0.0' : '127.0.0.1');

const BACKUP_KEEP = Math.max(5, Number(process.env.JINIANLU_BACKUP_KEEP) || 30);
const TRASH_RETENTION_DAYS = 30;
const ORPHAN_MIN_AGE_MS = 24 * 60 * 60 * 1000;

const ALLOWED_ATTACHMENT_EXTS: Record<
  string,
  { mime: string; inlineSafe: boolean; compressed: boolean; magic?: number[][] }
> = {
  pdf: { mime: 'application/pdf', inlineSafe: true, compressed: true, magic: [[0x25, 0x50, 0x44, 0x46]] },
  png: { mime: 'image/png', inlineSafe: true, compressed: true, magic: [[0x89, 0x50, 0x4e, 0x47]] },
  jpg: { mime: 'image/jpeg', inlineSafe: true, compressed: true, magic: [[0xff, 0xd8, 0xff]] },
  jpeg: { mime: 'image/jpeg', inlineSafe: true, compressed: true, magic: [[0xff, 0xd8, 0xff]] },
  webp: { mime: 'image/webp', inlineSafe: true, compressed: true, magic: [[0x52, 0x49, 0x46, 0x46]] },
  doc: { mime: 'application/msword', inlineSafe: false, compressed: false, magic: [[0xd0, 0xcf, 0x11, 0xe0]] },
  docx: {
    mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    inlineSafe: false,
    compressed: true,
    magic: [[0x50, 0x4b, 0x03, 0x04]],
  },
  xls: { mime: 'application/vnd.ms-excel', inlineSafe: false, compressed: false, magic: [[0xd0, 0xcf, 0x11, 0xe0]] },
  xlsx: {
    mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    inlineSafe: false,
    compressed: true,
    magic: [[0x50, 0x4b, 0x03, 0x04]],
  },
  ppt: { mime: 'application/vnd.ms-powerpoint', inlineSafe: false, compressed: false, magic: [[0xd0, 0xcf, 0x11, 0xe0]] },
  pptx: {
    mime: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    inlineSafe: false,
    compressed: true,
    magic: [[0x50, 0x4b, 0x03, 0x04]],
  },
  zip: {
    mime: 'application/zip',
    inlineSafe: false,
    compressed: true,
    magic: [[0x50, 0x4b, 0x03, 0x04], [0x50, 0x4b, 0x05, 0x06]],
  },
};

function matchesMagic(buf: Buffer, ext: string): boolean {
  const spec = ALLOWED_ATTACHMENT_EXTS[ext];
  if (!spec?.magic) return true;
  return spec.magic.some((sig) => sig.every((byte, i) => buf[i] === byte));
}

// In-memory index of recently uploaded attachments not yet saved onto an achievement record.
// Lost on restart; such files become orphans and are swept after ORPHAN_MIN_AGE_MS.
const stagedAttachments = new Map<string, AchievementAttachment>();

// ---------------------------------------------------------------------------
// Write lock, store cache, atomic persistence, revisions & live events
// ---------------------------------------------------------------------------

let writeQueue: Promise<unknown> = Promise.resolve();

function withWriteLock<T>(task: () => Promise<T> | T): Promise<T> {
  const next = writeQueue.then(task, task);
  writeQueue = next.then(
    () => undefined,
    () => undefined
  );
  return next;
}

class HttpError extends Error {
  status: number;
  code?: string;
  extra?: Record<string, unknown>;
  constructor(status: number, message: string, code?: string, extra?: Record<string, unknown>) {
    super(message);
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}

function ensureDir(dir: string): void {
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
}

function resolveSafeAttachmentPath(storedName: string): string | null {
  if (!BLUEPRINT_LIMITS.STORED_FILE_PATTERN.test(storedName)) return null;
  const resolved = path.resolve(ATTACHMENTS_DIR, storedName);
  if (!resolved.startsWith(ATTACHMENTS_DIR + path.sep)) return null;
  return resolved;
}

function safeDecodeParam(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  try {
    return decodeURIComponent(raw).trim();
  } catch {
    return raw.trim();
  }
}

/** Reads a JSON file, tolerating a UTF-8 BOM (e.g. after editing in Windows Notepad). */
function readJsonFile(filePath: string): unknown {
  return JSON.parse(fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, ''));
}

function isStoreShape(parsed: unknown): parsed is ArchiveStoreFile {
  const p = parsed as ArchiveStoreFile | null;
  return Boolean(p && p.workspace && Array.isArray(p.members) && Array.isArray(p.achievements));
}

function normalizeLoadedStore(parsed: ArchiveStoreFile): ArchiveStoreFile {
  return {
    ...parsed,
    revision: Number(parsed.revision) || 0,
    members: parsed.members.map((m) => ({ ...m, aliases: Array.isArray(m.aliases) ? m.aliases : [] })),
    achievements: parsed.achievements.map((a) => ({
      ...a,
      detail: a.detail && typeof a.detail === 'object' ? a.detail : {},
      attachments: sanitizeAttachments(a.attachments),
    })),
    trash: Array.isArray(parsed.trash) ? parsed.trash : [],
  };
}

let storeCache: ArchiveStoreFile | null = null;
let storeCacheMtimeMs = 0;

/** Read-only access (cached; transparently reloads if the file was edited externally). */
function getStore(): ArchiveStoreFile {
  if (storeCache) {
    try {
      const mtime = fs.statSync(STORE_FILE).mtimeMs;
      if (mtime !== storeCacheMtimeMs) {
        const parsed = readJsonFile(STORE_FILE);
        if (isStoreShape(parsed)) {
          storeCache = normalizeLoadedStore(parsed);
          storeCacheMtimeMs = mtime;
        } else {
          console.error('[store] external edit produced an invalid store shape; keeping in-memory copy');
        }
      }
    } catch (err) {
      console.error('[store] could not reload externally edited store (keeping in-memory copy):', err);
    }
    return storeCache;
  }
  throw new Error('Store not initialised');
}

/** Mutable deep copy for use inside withWriteLock(). */
function readStore(): ArchiveStoreFile {
  return structuredClone(getStore());
}

function currentRevision(): number {
  return storeCache?.revision || 0;
}

const sseClients = new Set<Response>();

function broadcastChange(rev: number): void {
  const payload = `event: change\ndata: ${JSON.stringify({ rev })}\n\n`;
  for (const client of sseClients) {
    try {
      client.write(payload);
    } catch {
      sseClients.delete(client);
    }
  }
}

function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/** Durable atomic write: tmp file + fsync + rename (with retries for Windows / bind-mount locks). */
function writeFileDurable(target: string, content: string): void {
  ensureDir(path.dirname(target));
  const tmpFile = `${target}.tmp.${process.pid}.${Date.now()}`;
  const fd = fs.openSync(tmpFile, 'w');
  try {
    fs.writeSync(fd, content, null, 'utf8');
    try {
      fs.fsyncSync(fd);
    } catch (syncErr) {
      const code = (syncErr as NodeJS.ErrnoException)?.code;
      // Some FUSE / SMB / network bind mounts do not implement fsync on files
      if (code !== 'EINVAL' && code !== 'ENOTSUP' && code !== 'EROFS') throw syncErr;
    }
  } finally {
    fs.closeSync(fd);
  }
  let lastErr: unknown = null;
  for (let attempt = 0; attempt < 6; attempt++) {
    try {
      fs.renameSync(tmpFile, target);
      lastErr = null;
      break;
    } catch (err) {
      lastErr = err;
      sleepSync(40 * (attempt + 1));
    }
  }
  if (lastErr) {
    try {
      fs.unlinkSync(tmpFile);
    } catch {
      // ignore
    }
    throw lastErr;
  }
}

/** Verifies bind-mounted host data directories exist and are writable at startup. */
function verifyDataDirsWritable(): void {
  const dirs = [DATA_DIR, ATTACHMENTS_DIR, BACKUP_DIR];
  for (const dir of dirs) {
    try {
      ensureDir(dir);
      const probe = path.resolve(dir, `.write-probe.${process.pid}.${Date.now()}`);
      fs.writeFileSync(probe, 'ok', 'utf8');
      fs.unlinkSync(probe);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code || 'UNKNOWN';
      const uid = typeof process.getuid === 'function' ? process.getuid() : 'n/a';
      const gid = typeof process.getgid === 'function' ? process.getgid() : 'n/a';
      console.error(`\n[storage] 挂载的数据目录不可写: ${dir} (${code})`);
      console.error(`[storage] 当前进程 UID=${uid} GID=${gid}。若使用宿主机目录挂载，请确保宿主机目录存在且对容器用户可写：`);
      console.error(`[storage]   chown -R ${uid === 'n/a' ? '1000:1000' : `${uid}:${gid}`} <宿主机数据目录>\n`);
      process.exit(1);
    }
  }
}

function writeStoreAtomic(store: ArchiveStoreFile): void {
  maybeDailyBackup();
  store.revision = Math.max(currentRevision(), Number(store.revision) || 0) + 1;
  writeFileDurable(STORE_FILE, JSON.stringify(store));
  storeCache = store;
  try {
    storeCacheMtimeMs = fs.statSync(STORE_FILE).mtimeMs;
  } catch {
    storeCacheMtimeMs = 0;
  }
  broadcastChange(store.revision);
}

// ---------------------------------------------------------------------------
// Backups
// ---------------------------------------------------------------------------

const BACKUP_NAME_PATTERN = /^archive-store\.[0-9A-Za-z-]+\.[a-z-]{1,24}\.json$/;
let lastDailyBackupDay = '';
const lastBackupAtByReason = new Map<string, number>();

function listBackupFiles(): Array<{ name: string; size: number; createdAt: string; reason: string }> {
  if (!fs.existsSync(BACKUP_DIR)) return [];
  return fs
    .readdirSync(BACKUP_DIR)
    .filter((n) => BACKUP_NAME_PATTERN.test(n))
    .map((name) => {
      const stat = fs.statSync(path.resolve(BACKUP_DIR, name));
      const reason = name.split('.').slice(-2, -1)[0] || 'manual';
      return { name, size: stat.size, createdAt: stat.mtime.toISOString(), reason };
    })
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

function pruneBackups(): void {
  const files = listBackupFiles();
  for (const f of files.slice(BACKUP_KEEP)) {
    try {
      fs.unlinkSync(path.resolve(BACKUP_DIR, f.name));
    } catch (err) {
      console.error('[backup] prune failed:', err);
    }
  }
}

/** Copies the current store file into data/backups. Returns the backup file name or null. */
function createBackup(reason: string, opts?: { throttleMs?: number }): string | null {
  if (!fs.existsSync(STORE_FILE)) return null;
  const now = Date.now();
  if (opts?.throttleMs) {
    const last = lastBackupAtByReason.get(reason) || 0;
    if (now - last < opts.throttleMs) return null;
  }
  ensureDir(BACKUP_DIR);
  const stamp = new Date(now).toISOString().replace(/[:.]/g, '-');
  const safeReason = reason.replace(/[^a-z-]/g, '').slice(0, 24) || 'manual';
  const name = `archive-store.${stamp}.${safeReason}.json`;
  fs.copyFileSync(STORE_FILE, path.resolve(BACKUP_DIR, name));
  lastBackupAtByReason.set(reason, now);
  pruneBackups();
  return name;
}

function maybeDailyBackup(): void {
  const today = new Date().toISOString().slice(0, 10);
  if (lastDailyBackupDay === today) return;
  lastDailyBackupDay = today;
  try {
    createBackup('daily');
  } catch (err) {
    console.error('[backup] daily backup failed:', err);
  }
}

// ---------------------------------------------------------------------------
// Initial store / demo seed / startup load (never overwrites a corrupt file)
// ---------------------------------------------------------------------------

function buildStoreFromDemoSeed(): ArchiveStoreFile | null {
  if (!fs.existsSync(DEMO_SEED_FILE)) return null;
  try {
    const now = new Date().toISOString();
    const raw = readJsonFile(DEMO_SEED_FILE) as Record<string, unknown>;
    const rawMembers = Array.isArray(raw.members) ? raw.members : [];
    const rawAchievements = Array.isArray(raw.achievements) ? raw.achievements : [];
    const members: MemberProfile[] = [];
    const achievements: Achievement[] = [];

    for (const m of rawMembers) {
      const check = sanitizeMemberInput(m as Partial<MemberProfile>, ARCHIVE_ID, SYSTEM_ACTOR);
      if (check.valid) members.push(check.data);
    }
    for (const a of rawAchievements) {
      const check = sanitizeAchievementInput(a as Partial<Achievement>, ARCHIVE_ID, SYSTEM_ACTOR);
      if (check.valid) achievements.push(check.data);
    }
    const repaired = repairArchiveDuplicates(members, achievements, SYSTEM_ACTOR);

    const wsObj =
      raw.workspace && typeof raw.workspace === 'object'
        ? (raw.workspace as Record<string, unknown>)
        : {};

    return {
      schemaVersion: '1.0.0',
      revision: currentRevision(),
      workspace: {
        id: ARCHIVE_ID,
        name: clampString(wsObj.name, 120) || '科研成果纪年录',
        description: clampString(wsObj.description, 500),
        ownerUid: SYSTEM_ACTOR,
        createdAt: now,
        updatedAt: now,
      },
      members: repaired.members,
      achievements: repaired.achievements.sort((a, b) => b.date.localeCompare(a.date)),
      trash: [],
    };
  } catch (err) {
    console.error('Failed to read demo-archive.json:', err);
    return null;
  }
}

function buildEmptyStore(): ArchiveStoreFile {
  const now = new Date().toISOString();
  return {
    schemaVersion: '1.0.0',
    revision: currentRevision(),
    workspace: {
      id: ARCHIVE_ID,
      name: '科研成果纪年录',
      description: '',
      ownerUid: SYSTEM_ACTOR,
      createdAt: now,
      updatedAt: now,
    },
    members: [],
    achievements: [],
    trash: [],
  };
}

function buildInitialStore(): ArchiveStoreFile {
  if (!INIT_EMPTY) {
    const demoStore = buildStoreFromDemoSeed();
    if (demoStore) return demoStore;
  }
  return buildEmptyStore();
}

/**
 * Loads the store at startup.
 * - Missing file  -> first start: create initial store.
 * - Corrupt file  -> NEVER overwrite it. It is preserved as archive-store.corrupt-<ts>.json and the most
 *                    recent valid backup is restored. With no usable backup the server refuses to start.
 */
function initStore(): void {
  ensureDir(DATA_DIR);
  if (!fs.existsSync(STORE_FILE)) {
    const initial = buildInitialStore();
    storeCache = initial;
    writeStoreAtomic(initial);
    return;
  }

  try {
    const parsed = readJsonFile(STORE_FILE);
    if (!isStoreShape(parsed)) throw new Error('unexpected store shape');
    storeCache = normalizeLoadedStore(parsed);
    storeCacheMtimeMs = fs.statSync(STORE_FILE).mtimeMs;
  } catch (err) {
    // Make sure the corrupt file itself never ends up as the "daily" backup.
    lastDailyBackupDay = new Date().toISOString().slice(0, 10);
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const corruptName = `archive-store.corrupt-${stamp}.json`;
    fs.copyFileSync(STORE_FILE, path.resolve(DATA_DIR, corruptName));
    console.error(`\n[store] archive-store.json is unreadable (${(err as Error).message}).`);
    console.error(`[store] The damaged file was preserved as data/${corruptName}.`);

    for (const backup of listBackupFiles()) {
      try {
        const candidate = readJsonFile(path.resolve(BACKUP_DIR, backup.name));
        if (!isStoreShape(candidate)) continue;
        console.error(`[store] Restoring most recent valid backup: data/backups/${backup.name}\n`);
        storeCache = normalizeLoadedStore(candidate);
        writeStoreAtomic(storeCache);
        return;
      } catch {
        // try older backup
      }
    }

    if (process.env.JINIANLU_ALLOW_RESET_ON_CORRUPT === '1') {
      console.error('[store] No valid backup found; JINIANLU_ALLOW_RESET_ON_CORRUPT=1 -> starting with an empty archive.\n');
      storeCache = buildEmptyStore();
      writeStoreAtomic(storeCache);
      return;
    }
    console.error('[store] No valid backup found. Refusing to start to avoid data loss.');
    console.error('[store] Fix data/archive-store.json manually, or set JINIANLU_ALLOW_RESET_ON_CORRUPT=1 to start empty.\n');
    process.exit(1);
  }

  // One-off hygiene pass at startup (not on every read).
  const store = readStore();
  const repaired = repairArchiveDuplicates(store.members, store.achievements, SYSTEM_ACTOR);
  if (repaired.changed) {
    createBackup('pre-repair');
    store.members = repaired.members;
    store.achievements = repaired.achievements;
    writeStoreAtomic(store);
    console.log(
      `[store] hygiene pass: ${repaired.updatedAchievements.length} achievements normalised, ` +
        `${repaired.danglingContributorsDetached} dangling contributors kept as external authors`
    );
  }
}

// ---------------------------------------------------------------------------
// Attachments maintenance (orphans / trash purge)
// ---------------------------------------------------------------------------

function collectReferencedFiles(store: ArchiveStoreFile, into: Set<string>): void {
  for (const ach of store.achievements) for (const att of ach.attachments || []) into.add(att.storedName);
  for (const entry of store.trash || [])
    for (const att of entry.achievement.attachments || []) into.add(att.storedName);
}

/**
 * Removes attachment files that are referenced by neither the live store, its recycle bin, a staged
 * upload, nor ANY retained backup (so restoring a backup never loses files), and are older than 24h.
 */
function sweepOrphanAttachments(): number {
  if (!fs.existsSync(ATTACHMENTS_DIR)) return 0;
  const referenced = new Set<string>();
  collectReferencedFiles(getStore(), referenced);
  for (const staged of stagedAttachments.values()) referenced.add(staged.storedName);
  for (const backup of listBackupFiles()) {
    try {
      const parsed = readJsonFile(path.resolve(BACKUP_DIR, backup.name));
      if (isStoreShape(parsed)) collectReferencedFiles(normalizeLoadedStore(parsed), referenced);
    } catch {
      // unreadable backup -> ignore
    }
  }
  let removed = 0;
  const now = Date.now();
  for (const name of fs.readdirSync(ATTACHMENTS_DIR)) {
    if (!BLUEPRINT_LIMITS.STORED_FILE_PATTERN.test(name) || referenced.has(name)) continue;
    const filePath = resolveSafeAttachmentPath(name);
    if (!filePath) continue;
    try {
      const stat = fs.statSync(filePath);
      if (now - stat.mtimeMs < ORPHAN_MIN_AGE_MS) continue;
      fs.unlinkSync(filePath);
      removed += 1;
    } catch (err) {
      console.error('[attachments] orphan sweep failed for', name, err);
    }
  }
  return removed;
}

async function purgeExpiredTrash(): Promise<void> {
  await withWriteLock(() => {
    const store = readStore();
    const cutoff = Date.now() - TRASH_RETENTION_DAYS * 24 * 60 * 60 * 1000;
    const before = (store.trash || []).length;
    store.trash = (store.trash || []).filter((t) => Date.parse(t.deletedAt) >= cutoff);
    if (store.trash.length !== before) writeStoreAtomic(store);
  });
}

// ---------------------------------------------------------------------------
// Streaming ZIP writer (STORE for already-compressed formats, DEFLATE otherwise)
// ---------------------------------------------------------------------------

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function computeCrc32(buf: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc = CRC32_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function writeChunk(res: Response, chunk: Buffer): Promise<void> {
  return new Promise((resolve, reject) => {
    const ok = res.write(chunk, (err) => (err ? reject(err) : undefined));
    if (ok) resolve();
    else res.once('drain', () => resolve());
  });
}

/** Streams a ZIP to `res`, holding at most one file in memory at a time. */
async function streamZipArchive(
  res: Response,
  entries: Array<{ filename: string; filePath: string; compressed: boolean }>
): Promise<void> {
  const central: Buffer[] = [];
  let offset = 0;
  const now = new Date();
  const dosTime =
    ((now.getHours() & 0x1f) << 11) | ((now.getMinutes() & 0x3f) << 5) | ((now.getSeconds() >> 1) & 0x1f);
  const dosDate =
    (((Math.max(1980, now.getFullYear()) - 1980) & 0x7f) << 9) |
    (((now.getMonth() + 1) & 0x0f) << 5) |
    (now.getDate() & 0x1f);

  for (const entry of entries) {
    const data = await fs.promises.readFile(entry.filePath);
    const nameBuf = Buffer.from(entry.filename, 'utf8');
    const crc = computeCrc32(data);
    let payload = data;
    let method = 0;
    if (!entry.compressed) {
      const deflated = zlib.deflateRawSync(data, { level: 6 });
      if (deflated.length < data.length) {
        payload = deflated;
        method = 8;
      }
    }
    if (offset + 30 + nameBuf.length + payload.length > 0xfffffff0) {
      throw new HttpError(413, '打包内容超过 4GB，请分批下载');
    }

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(dosTime, 10);
    local.writeUInt16LE(dosDate, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(payload.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    await writeChunk(res, local);
    await writeChunk(res, nameBuf);
    await writeChunk(res, payload);

    const header = Buffer.alloc(46);
    header.writeUInt32LE(0x02014b50, 0);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(20, 6);
    header.writeUInt16LE(0x0800, 8);
    header.writeUInt16LE(method, 10);
    header.writeUInt16LE(dosTime, 12);
    header.writeUInt16LE(dosDate, 14);
    header.writeUInt32LE(crc, 16);
    header.writeUInt32LE(payload.length, 20);
    header.writeUInt32LE(data.length, 24);
    header.writeUInt16LE(nameBuf.length, 28);
    header.writeUInt32LE(offset, 42);
    central.push(header, nameBuf);
    offset += 30 + nameBuf.length + payload.length;
  }

  const centralBuf = Buffer.concat(central);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  await writeChunk(res, centralBuf);
  await writeChunk(res, eocd);
  res.end();
}

// ---------------------------------------------------------------------------
// Auth: random, expiring, signed sessions + login rate limiting + CSRF guard
// ---------------------------------------------------------------------------

const revokedSessions = new Map<string, number>(); // sid -> exp

function timingSafeStringMatch(provided: string, expected: string): boolean {
  if (!provided || !expected) return false;
  const a = crypto.createHash('sha256').update(provided, 'utf8').digest();
  const b = crypto.createHash('sha256').update(expected, 'utf8').digest();
  return crypto.timingSafeEqual(a, b) && provided.length === expected.length;
}

function timingSafeBearerMatch(headerVal: string | undefined, expected: string): boolean {
  if (!headerVal || !headerVal.startsWith('Bearer ')) return false;
  return timingSafeStringMatch(headerVal.slice(7).trim(), expected);
}

function signSession(sid: string, exp: number): string {
  return crypto.createHmac('sha256', API_TOKEN).update(`v2.${sid}.${exp}`).digest('hex');
}

function issueSessionValue(): string {
  const sid = crypto.randomBytes(16).toString('hex');
  const exp = Date.now() + SESSION_TTL_MS;
  return `v2.${sid}.${exp}.${signSession(sid, exp)}`;
}

function verifySessionValue(value: string): { sid: string; exp: number } | null {
  const parts = value.split('.');
  if (parts.length !== 4 || parts[0] !== 'v2') return null;
  const [, sid, expStr, sig] = parts;
  const exp = Number(expStr);
  if (!/^[a-f0-9]{32}$/.test(sid) || !Number.isFinite(exp) || exp < Date.now()) return null;
  if (revokedSessions.has(sid)) return null;
  if (!timingSafeStringMatch(sig, signSession(sid, exp))) return null;
  return { sid, exp };
}

function parseCookieHeader(cookieHeader: string | undefined, name: string): string {
  if (!cookieHeader) return '';
  for (const pair of cookieHeader.split(';')) {
    const eqIdx = pair.indexOf('=');
    if (eqIdx <= 0) continue;
    if (pair.slice(0, eqIdx).trim() === name) {
      try {
        return decodeURIComponent(pair.slice(eqIdx + 1).trim());
      } catch {
        return '';
      }
    }
  }
  return '';
}

function isRequestAuthenticated(req: Request): boolean {
  if (!API_TOKEN) return true;
  if (timingSafeBearerMatch(req.headers.authorization, API_TOKEN)) return true;
  const cookieVal = parseCookieHeader(req.headers.cookie, SESSION_COOKIE_NAME);
  return Boolean(cookieVal && verifySessionValue(cookieVal));
}

const loginAttempts = new Map<string, { count: number; resetAt: number }>();
const LOGIN_WINDOW_MS = 5 * 60 * 1000;
const LOGIN_MAX_ATTEMPTS = 10;

function loginRateLimited(ip: string): boolean {
  const now = Date.now();
  const entry = loginAttempts.get(ip);
  if (!entry || entry.resetAt < now) {
    loginAttempts.set(ip, { count: 1, resetAt: now + LOGIN_WINDOW_MS });
    return false;
  }
  entry.count += 1;
  return entry.count > LOGIN_MAX_ATTEMPTS;
}

function authMiddleware(req: Request, res: Response, next: NextFunction): void {
  if (!API_TOKEN) {
    next();
    return;
  }
  if (
    (req.method === 'GET' &&
      (req.path === '/health' || req.path === '/openapi.json' || req.path === '/auth/status')) ||
    (req.method === 'POST' && (req.path === '/auth/login' || req.path === '/auth/logout'))
  ) {
    next();
    return;
  }
  if (!isRequestAuthenticated(req)) {
    res.status(401).json({
      error: 'Unauthorized',
      code: 'UNAUTHORIZED',
      message: '此档案室已启用访问口令保护，请登录或携带 Authorization: Bearer <JINIANLU_API_TOKEN>。',
    });
    return;
  }
  next();
}

/**
 * CSRF / cross-site request guard for state-changing requests.
 * Modern browsers send Sec-Fetch-Site on every request: only same-origin (or user-initiated 'none')
 * writes are accepted. Older browsers fall back to an Origin vs Host check (plus
 * JINIANLU_TRUSTED_ORIGINS for reverse proxies that rewrite Host). Scripts and AI agents (curl, SDKs)
 * send neither header, so they keep working (they are still subject to the API token).
 */
const TRUSTED_ORIGINS = new Set(
  (process.env.JINIANLU_TRUSTED_ORIGINS || '')
    .split(',')
    .map((s) => s.trim().replace(/\/$/, ''))
    .filter(Boolean)
);

function csrfGuard(req: Request, res: Response, next: NextFunction): void {
  if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') {
    next();
    return;
  }
  const reject = (why: string) => {
    res.status(403).json({ error: `已拒绝跨站请求（${why}）`, code: 'CROSS_SITE' });
  };
  const origin = typeof req.headers.origin === 'string' ? req.headers.origin.replace(/\/$/, '') : '';
  if (origin && TRUSTED_ORIGINS.has(origin)) {
    next();
    return;
  }
  const fetchSite = req.headers['sec-fetch-site'];
  if (typeof fetchSite === 'string') {
    if (fetchSite === 'same-origin' || fetchSite === 'none') next();
    else reject(`Sec-Fetch-Site: ${fetchSite}`);
    return;
  }
  if (origin) {
    let originHost = '';
    try {
      originHost = origin === 'null' ? '' : new URL(origin).host;
    } catch {
      originHost = '';
    }
    const fwdHost = req.headers['x-forwarded-host'];
    const hosts = [req.headers.host, ...(typeof fwdHost === 'string' ? fwdHost.split(',') : [])]
      .filter(Boolean)
      .map((h) => String(h).trim());
    if (!originHost || !hosts.includes(originHost)) {
      reject('Origin 与当前站点不一致；反向代理部署可配置 JINIANLU_TRUSTED_ORIGINS');
      return;
    }
  }
  next();
}

// ---------------------------------------------------------------------------
// Query helpers
// ---------------------------------------------------------------------------

function resolveMemberFilter(store: ArchiveStoreFile, memberParam?: string): MemberProfile | null {
  if (!memberParam || memberParam === 'all') return null;
  const trimmed = memberParam.trim();
  if (!trimmed) return null;
  return (
    store.members.find((m) => m.id === trimmed) ||
    (findMemberByName(store.members, trimmed) as MemberProfile | null) ||
    null
  );
}

function filterAchievements(
  store: ArchiveStoreFile,
  query: Record<string, unknown>
): { items: Achievement[]; member: MemberProfile | null } {
  const memberParam = typeof query.member === 'string' ? query.member : undefined;
  const member = resolveMemberFilter(store, memberParam);

  let items = [...store.achievements];

  if (memberParam && memberParam !== 'all') {
    if (!member) return { items: [], member: null };
    items = items.filter(
      (a) => a.memberIds.includes(member.id) || a.contributors.some((c) => c.memberId === member.id)
    );
  }

  const category = typeof query.category === 'string' ? query.category : '';
  if (category && CATEGORY_ORDER.includes(category as AchievementCategory)) {
    items = items.filter((a) => a.category === category);
  }

  const year = query.year ? Number(query.year) : NaN;
  if (Number.isFinite(year)) items = items.filter((a) => a.year === year);
  const yearFrom = query.year_from ? Number(query.year_from) : NaN;
  if (Number.isFinite(yearFrom)) items = items.filter((a) => a.year >= yearFrom);
  const yearTo = query.year_to ? Number(query.year_to) : NaN;
  if (Number.isFinite(yearTo)) items = items.filter((a) => a.year <= yearTo);

  const status = typeof query.status === 'string' ? query.status.trim() : '';
  if (status) items = items.filter((a) => a.status === status || a.status.includes(status));

  const tag = typeof query.tag === 'string' ? query.tag.trim() : '';
  if (tag) items = items.filter((a) => a.tags.includes(tag));

  const featuredFor = typeof query.featured_for === 'string' ? query.featured_for.trim() : '';
  if (featuredFor) {
    const featMember = resolveMemberFilter(store, featuredFor);
    const targetId = featMember ? featMember.id : featuredFor;
    items = items.filter((a) => a.featuredByMemberIds.includes(targetId));
  }

  if (query.lead_only === 'true' || query.lead_only === '1') {
    items = items.filter((a) => isEffectiveLead(a, member?.id || null));
  } else if (query.role_mode === 'participate') {
    items = items.filter((a) => !isEffectiveLead(a, member?.id || null));
  }

  if (query.incomplete_only === 'true' || query.incomplete_only === '1') {
    items = items.filter((a) => getIncompleteReasons(a, member?.id || null).length > 0);
  }
  if (query.exclude_collective === 'true' || query.exclude_collective === '1') {
    items = items.filter((a) => !isCollectiveHonor(a));
  }
  if (query.has_attachments === 'true' || query.has_attachments === '1') {
    items = items.filter((a) => (a.attachments || []).length > 0);
  } else if (query.has_attachments === 'false' || query.has_attachments === '0') {
    items = items.filter((a) => (a.attachments || []).length === 0);
  }

  const q = typeof query.q === 'string' ? query.q.trim().toLowerCase() : '';
  if (q) {
    const tokens = q.split(/\s+/).filter(Boolean);
    const memberById = new Map(store.members.map((m) => [m.id, m]));
    items = items.filter((a) => {
      const haystack = [
        a.title,
        a.organization,
        a.code,
        a.level,
        a.status,
        a.summary,
        Object.values(a.detail || {}).join(' '),
        (a.attachments || []).map((att) => `${att.name} ${att.label}`).join(' '),
        ...a.tags,
        ...a.contributors.map((c) => {
          const aliases = c.memberId ? (memberById.get(c.memberId)?.aliases || []).join(' ') : '';
          return `${c.name} ${c.role} ${aliases}`;
        }),
      ]
        .join(' ')
        .toLowerCase();
      return tokens.every((t) => haystack.includes(t));
    });
  }

  items.sort((a, b) => b.date.localeCompare(a.date));
  return { items, member };
}

function defaultRoleForCategoryRank(category: AchievementCategory, rank: number): string {
  if (category === 'patent') return rank === 1 ? '第一发明人' : rank <= 3 ? '主要发明人' : '参与发明人';
  if (category === 'paper') return rank === 1 ? '第一作者' : rank === 2 ? '第二作者' : '参与作者';
  if (category === 'project') return rank === 1 ? '主持' : '核心骨干';
  if (category === 'standard') return rank === 1 ? '第一起草人' : '主要起草人';
  if (category === 'honor') return rank === 1 ? '排名第一' : '参与完成人';
  return '主要完成人';
}

/**
 * Resolves contributors posted by the UI or agents.
 * - Entries that carry a `memberId` key are respected as given ('' = external author on purpose).
 * - Name-only entries / the `authors` string are matched against members by name or alias;
 *   unmatched names are kept as EXTERNAL authors (no profile, not counted).
 * - `create_members: true` restores the legacy behaviour of auto-creating member profiles.
 */
function resolveContributorsForAgent(
  store: ArchiveStoreFile,
  body: Record<string, unknown>,
  category: AchievementCategory
): { contributors: Contributor[]; createdMembers: MemberProfile[]; provided: boolean } {
  const createdMembers: MemberProfile[] = [];
  const now = new Date().toISOString();
  const createMembers =
    body.create_members === true || body.create_members === 'true' || body.create_members === 1;
  const detailObj =
    body.detail && typeof body.detail === 'object' ? (body.detail as Record<string, unknown>) : {};
  const isCollective =
    category === 'honor' &&
    (detailObj.honor_scope === '集体' ||
      (typeof detailObj.collective_name === 'string' && detailObj.collective_name.trim().length > 0));

  const resolvePerson = (rawName: string): { memberId: string; name: string } | null => {
    const cleanName = canonicalizeMemberName(rawName) || normalizePersonName(rawName) || rawName.trim();
    if (!cleanName) return null;
    const matched = findMemberByName(store.members, cleanName);
    if (matched) return { memberId: matched.id, name: matched.name };
    if (!createMembers) return { memberId: '', name: cleanName };
    const newMember: MemberProfile = {
      id: generateSafeId('mem'),
      archiveId: ARCHIVE_ID,
      name: cleanName,
      title: '',
      affiliation: '',
      email: '',
      researchAreas: [],
      bio: '',
      aliases: [],
      createdByUid: SYSTEM_ACTOR,
      updatedByUid: SYSTEM_ACTOR,
      createdAt: now,
      updatedAt: now,
    };
    store.members.push(newMember);
    createdMembers.push(newMember);
    return { memberId: newMember.id, name: newMember.name };
  };

  const roleFor = (explicit: unknown, rank: number): string =>
    typeof explicit === 'string' && explicit.trim()
      ? explicit.trim()
      : isCollective
        ? '集体成员'
        : defaultRoleForCategoryRank(category, rank);

  if (Array.isArray(body.contributors) && body.contributors.length > 0) {
    const resolved: Contributor[] = [];
    body.contributors.forEach((raw, idx) => {
      if (!raw || typeof raw !== 'object') return;
      const obj = raw as Record<string, unknown>;
      const nameStr = typeof obj.name === 'string' ? obj.name.trim() : '';
      const hasMemberIdKey = Object.prototype.hasOwnProperty.call(obj, 'memberId');
      const explicitId = typeof obj.memberId === 'string' ? obj.memberId.trim() : '';
      let person: { memberId: string; name: string } | null = null;

      if (obj.external === true) {
        person = nameStr ? { memberId: '', name: nameStr } : null;
      } else if (explicitId) {
        const byId = store.members.find((m) => m.id === explicitId);
        person = byId ? { memberId: byId.id, name: byId.name } : nameStr ? { memberId: '', name: nameStr } : null;
      } else if (hasMemberIdKey) {
        person = nameStr ? { memberId: '', name: nameStr } : null; // explicit external
      } else if (nameStr) {
        person = resolvePerson(nameStr);
      }
      if (!person) return;
      const rank = typeof obj.rank === 'number' && obj.rank >= 1 ? Math.round(obj.rank) : idx + 1;
      const role = roleFor(obj.role, rank);
      resolved.push({
        memberId: person.memberId,
        name: person.name,
        role,
        rank,
        isCorresponding: Boolean(obj.isCorresponding) || role.includes('通讯'),
      });
    });
    return { contributors: resolved, createdMembers, provided: true };
  }

  const rawAuthors = body.authors;
  const authorNames: string[] = Array.isArray(rawAuthors)
    ? rawAuthors.map((x) => normalizePersonName(String(x))).filter(Boolean)
    : typeof rawAuthors === 'string'
      ? splitAuthorNames(rawAuthors)
      : [];

  if (authorNames.length > 0) {
    const resolved: Contributor[] = [];
    const rolesMap =
      body.roles && typeof body.roles === 'object' ? (body.roles as Record<string, string>) : {};
    const correspondingSet = new Set(Array.isArray(body.corresponding) ? body.corresponding.map(String) : []);

    authorNames.forEach((name, idx) => {
      const person = resolvePerson(name);
      if (!person) return;
      const role = roleFor(rolesMap[name] || (person.memberId ? rolesMap[person.memberId] : ''), idx + 1);
      resolved.push({
        memberId: person.memberId,
        name: person.name,
        role,
        rank: idx + 1,
        isCorresponding:
          correspondingSet.has(name) ||
          (person.memberId ? correspondingSet.has(person.memberId) : false) ||
          role.includes('通讯'),
      });
    });
    return { contributors: resolved, createdMembers, provided: true };
  }

  return { contributors: [], createdMembers, provided: false };
}

const NO_MEMBER_HINT =
  '（作者姓名均未匹配到档案成员。可先创建成员或为成员设置别名；Agent 也可在请求中加入 "create_members": true 自动建档）';

/**
 * Server-side attachment trust: only accept attachments that already belong to this record or were
 * just uploaded (staged). Metadata (size / mime / storedName) always comes from the server's copy.
 */
function reconcileAttachments(
  incoming: AchievementAttachment[],
  existing: AchievementAttachment[]
): AchievementAttachment[] {
  const existingById = new Map(existing.map((a) => [a.id, a]));
  const result: AchievementAttachment[] = [];
  for (const att of incoming) {
    const trusted = existingById.get(att.id) || stagedAttachments.get(att.id);
    if (!trusted) continue;
    result.push({ ...trusted, label: att.label || trusted.label, name: att.name || trusted.name });
  }
  return result;
}

// ---------------------------------------------------------------------------
// Duplicate detection (import)
// ---------------------------------------------------------------------------

function normalizeCode(raw: string): string {
  return (raw || '')
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\/(dx\.)?doi\.org\//, '')
    .replace(/^doi:\s*/, '')
    .replace(/[\s-]/g, '');
}

function normalizeTitle(raw: string): string {
  return (raw || '').toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '');
}

function buildDuplicateIndex(list: Achievement[]) {
  const byCode = new Map<string, Achievement>();
  const byTitleYear = new Map<string, Achievement>();
  for (const a of list) {
    const code = normalizeCode(a.code);
    if (code.length >= 5) byCode.set(code, a);
    const applyNo = normalizeCode(a.detail?.apply_no || '');
    if (applyNo.length >= 5) byCode.set(applyNo, a);
    const t = normalizeTitle(a.title);
    if (t) byTitleYear.set(`${t}|${a.year}`, a);
  }
  return {
    find(a: Achievement): { existing: Achievement; reason: string } | null {
      const code = normalizeCode(a.code);
      if (code.length >= 5 && byCode.has(code)) {
        return { existing: byCode.get(code)!, reason: a.category === 'paper' ? 'DOI 相同' : '编号相同' };
      }
      const applyNo = normalizeCode(a.detail?.apply_no || '');
      if (applyNo.length >= 5 && byCode.has(applyNo)) return { existing: byCode.get(applyNo)!, reason: '申请号相同' };
      const t = normalizeTitle(a.title);
      for (const y of [a.year, a.year - 1, a.year + 1]) {
        const hit = byTitleYear.get(`${t}|${y}`);
        if (hit) return { existing: hit, reason: '题名相同' };
      }
      return null;
    },
  };
}

// ---------------------------------------------------------------------------
// Import analysis (shared by dry-run preview and commit)
// ---------------------------------------------------------------------------

interface ImportOutcome {
  store: ArchiveStoreFile;
  preview: {
    membersNew: number;
    membersUpdated: number;
    achievementsNew: number;
    achievementsUpdated: number;
    achievementsSkipped: number;
    duplicates: Array<{ incomingTitle: string; existingId: string; existingTitle: string; reason: string }>;
    externalAuthors: number;
    linkedAuthors: number;
    workspaceName?: string;
    primaryMemberId?: string;
  };
}

function mergeMemberFields(existing: MemberProfile, incoming: MemberProfile): MemberProfile {
  const aliases = new Set([...(existing.aliases || []), ...(incoming.aliases || [])]);
  if (incoming.name !== existing.name) aliases.add(incoming.name);
  aliases.delete(existing.name);
  return {
    ...existing,
    title: existing.title || incoming.title,
    affiliation: existing.affiliation || incoming.affiliation,
    email: existing.email || incoming.email,
    bio: existing.bio || incoming.bio,
    researchAreas: existing.researchAreas.length ? existing.researchAreas : incoming.researchAreas,
    aliases: Array.from(aliases).slice(0, BLUEPRINT_LIMITS.MEMBER_ALIASES_MAX),
    updatedAt: new Date().toISOString(),
  };
}

function analyzeImport(
  current: ArchiveStoreFile,
  body: Record<string, unknown>,
  opts: { replaceExisting: boolean; renameWorkspace: boolean; skipDuplicates: boolean }
): ImportOutcome {
  const store = structuredClone(current);
  let importedMembers: MemberProfile[] = [];
  let importedAchievements: Achievement[] = [];
  let nextWsName: string | undefined;
  let nextWsDesc: string | undefined;
  let primaryMemberId: string | undefined;
  let skipped = 0;

  const payload = { ...body };
  delete payload.replaceExisting;
  delete payload.renameWorkspace;
  delete payload.skipDuplicates;
  delete payload.dryRun;

  const rawPayload: unknown = payload;
  if (isExternalArchiveFormat(rawPayload)) {
    const converted = convertExternalArchiveJson(rawPayload, ARCHIVE_ID, SYSTEM_ACTOR);
    importedMembers = converted.members;
    importedAchievements = converted.achievements;
    nextWsName = converted.workspaceName;
    nextWsDesc = converted.workspaceDescription;
    primaryMemberId = converted.primaryMemberId;
  } else {
    const rawMembers = Array.isArray(payload.members) ? payload.members : [];
    const rawAchievements = Array.isArray(payload.achievements) ? payload.achievements : [];
    for (const m of rawMembers) {
      const check = sanitizeMemberInput(m as Partial<MemberProfile>, ARCHIVE_ID, SYSTEM_ACTOR);
      if (check.valid) importedMembers.push(check.data);
    }
    for (const a of rawAchievements) {
      const check = sanitizeAchievementInput(a as Partial<Achievement>, ARCHIVE_ID, SYSTEM_ACTOR);
      if (check.valid) importedAchievements.push(check.data);
      else skipped += 1;
    }
    if (payload.workspace && typeof payload.workspace === 'object') {
      const wsObj = payload.workspace as Record<string, unknown>;
      if (typeof wsObj.name === 'string' && wsObj.name.trim()) nextWsName = wsObj.name.trim();
      if (typeof wsObj.description === 'string') nextWsDesc = wsObj.description;
    }
  }

  const baseMembers = opts.replaceExisting ? [] : store.members;
  const memberById = new Map(baseMembers.map((m) => [m.id, m]));
  const idRemap = new Map<string, string>();
  let membersNew = 0;
  let membersUpdated = 0;

  // 1. Members: same id -> field-level merge; same name/alias -> map onto existing; else new.
  for (const incoming of importedMembers) {
    const sameId = memberById.get(incoming.id);
    if (sameId) {
      memberById.set(sameId.id, mergeMemberFields(sameId, incoming));
      membersUpdated += 1;
      continue;
    }
    const byName = findMemberByName(Array.from(memberById.values()), incoming.name) as MemberProfile | null;
    if (byName) {
      idRemap.set(incoming.id, byName.id);
      memberById.set(byName.id, mergeMemberFields(byName, incoming));
      membersUpdated += 1;
      continue;
    }
    memberById.set(incoming.id, incoming);
    membersNew += 1;
  }
  if (primaryMemberId && idRemap.has(primaryMemberId)) primaryMemberId = idRemap.get(primaryMemberId);
  const allMembers = Array.from(memberById.values());

  // 2. Contributors: remap merged ids; link external names that match a member (name or alias).
  let externalAuthors = 0;
  let linkedAuthors = 0;
  importedAchievements = importedAchievements.map((a) => {
    const contributors = a.contributors.map((c) => {
      if (c.memberId) {
        const mapped = idRemap.get(c.memberId) || c.memberId;
        return { ...c, memberId: mapped, name: memberById.get(mapped)?.name || c.name };
      }
      const matched = findMemberByName(allMembers, c.name);
      if (matched) {
        linkedAuthors += 1;
        return { ...c, memberId: matched.id, name: matched.name };
      }
      externalAuthors += 1;
      return c;
    });
    const memberIds = Array.from(new Set(contributors.filter((c) => c.memberId).map((c) => c.memberId)));
    return { ...a, contributors, memberIds };
  });

  // 3. Achievements: replace, or upsert by id with duplicate detection against existing records.
  const duplicates: ImportOutcome['preview']['duplicates'] = [];
  let achievementsNew = 0;
  let achievementsUpdated = 0;

  if (opts.replaceExisting) {
    store.achievements = importedAchievements;
    achievementsNew = importedAchievements.length;
  } else {
    const achMap = new Map(store.achievements.map((a) => [a.id, a]));
    const dupIndex = buildDuplicateIndex(store.achievements);
    for (const a of importedAchievements) {
      const prev = achMap.get(a.id);
      if (prev) {
        achMap.set(a.id, {
          ...a,
          attachments: a.attachments && a.attachments.length > 0 ? a.attachments : prev.attachments || [],
          featuredByMemberIds: Array.from(new Set([...(prev.featuredByMemberIds || []), ...a.featuredByMemberIds])),
          createdAt: prev.createdAt,
        });
        achievementsUpdated += 1;
        continue;
      }
      const dup = dupIndex.find(a);
      if (dup) {
        duplicates.push({
          incomingTitle: a.title,
          existingId: dup.existing.id,
          existingTitle: dup.existing.title,
          reason: dup.reason,
        });
        if (opts.skipDuplicates) {
          skipped += 1;
          continue;
        }
      }
      achMap.set(a.id, a);
      achievementsNew += 1;
    }
    store.achievements = Array.from(achMap.values());
  }
  store.members = allMembers;

  const repaired = repairArchiveDuplicates(store.members, store.achievements, SYSTEM_ACTOR);
  store.members = repaired.members;
  store.achievements = repaired.achievements.sort((a, b) => b.date.localeCompare(a.date));

  if (opts.renameWorkspace && nextWsName) {
    store.workspace = {
      ...store.workspace,
      name: clampString(nextWsName, 120) || store.workspace.name,
      description: clampString(nextWsDesc ?? store.workspace.description, 500),
      updatedAt: new Date().toISOString(),
    };
  }

  return {
    store,
    preview: {
      membersNew,
      membersUpdated,
      achievementsNew,
      achievementsUpdated,
      achievementsSkipped: skipped,
      duplicates: duplicates.slice(0, 200),
      externalAuthors,
      linkedAuthors,
      workspaceName: nextWsName,
      primaryMemberId,
    },
  };
}

// ---------------------------------------------------------------------------
// OpenAPI
// ---------------------------------------------------------------------------

function buildOpenApiSpec(baseUrl: string) {
  const ok = (description: string) => ({ '200': { description } });
  return {
    openapi: '3.1.0',
    info: {
      title: '纪年录 · 成果台账 Agent API',
      version: '1.2.0',
      description:
        '供 AI Agent 与外部脚本自动录入、检索、上传证明材料附件、统计、引用调用及迁移成果资产。\n' +
        '作者模型：与档案成员（姓名或别名）一致的作者自动关联为成员；其余作者作为「外部作者」只记录署名与排名，不建档、不计入任何统计。' +
        '需要自动为未匹配作者建档时，在录入请求中传 "create_members": true。\n' +
        '并发控制：PUT /achievements/{id} 可携带 expectedUpdatedAt，若记录已被他人修改返回 409 (code=CONFLICT)。\n' +
        '浏览器跨站写请求会被拒绝（Origin 校验）；脚本 / Agent 不受影响。',
    },
    servers: [{ url: `${baseUrl}/api/v1` }],
    paths: {
      '/health': { get: { summary: '服务状态与资产计数检查', responses: ok('OK') } },
      '/revision': { get: { summary: '当前数据版本号（每次写入 +1）', responses: ok('{ rev }') } },
      '/events': { get: { summary: 'Server-Sent Events：数据变更推送（event: change, data: {rev}）', responses: ok('SSE stream') } },
      '/workspace': {
        get: { summary: '获取档案室信息', responses: ok('Workspace JSON') },
        put: { summary: '更新档案室名称与说明', responses: ok('Updated') },
      },
      '/members': {
        get: {
          summary: '列出全部成员档案（q 支持姓名 / 别名检索）',
          parameters: [{ name: 'q', in: 'query', schema: { type: 'string' } }],
          responses: ok('Members array'),
        },
        post: { summary: '新建或更新成员档案（支持 aliases 别名数组）', responses: { '201': { description: 'Created member' } } },
      },
      '/members/{id}': {
        put: { summary: '更新成员档案', responses: ok('Updated') },
        delete: {
          summary: '移除成员档案：其署名保留为外部作者（名次与角色不变）。?dryRun=1 只返回影响范围',
          parameters: [{ name: 'dryRun', in: 'query', schema: { type: 'string' } }],
          responses: ok('{ affected, orphaned }'),
        },
      },
      '/members/{id}/merge': {
        post: { summary: '将该成员合并到 targetId（原姓名成为目标成员的别名）', responses: ok('{ affected, member }') },
      },
      '/achievements': {
        get: {
          summary: '条件检索成果列表',
          parameters: [
            { name: 'member', in: 'query', description: '成员 ID、姓名或别名', schema: { type: 'string' } },
            { name: 'category', in: 'query', schema: { type: 'string', enum: CATEGORY_ORDER } },
            { name: 'year', in: 'query', schema: { type: 'integer' } },
            { name: 'year_from', in: 'query', schema: { type: 'integer' } },
            { name: 'year_to', in: 'query', schema: { type: 'integer' } },
            { name: 'status', in: 'query', schema: { type: 'string' } },
            { name: 'tag', in: 'query', schema: { type: 'string' } },
            { name: 'lead_only', in: 'query', schema: { type: 'boolean' } },
            { name: 'incomplete_only', in: 'query', schema: { type: 'boolean' } },
            { name: 'exclude_collective', in: 'query', schema: { type: 'boolean' } },
            { name: 'has_attachments', in: 'query', schema: { type: 'boolean' } },
            { name: 'q', in: 'query', description: '空格分隔多关键词（AND）', schema: { type: 'string' } },
            { name: 'limit', in: 'query', schema: { type: 'integer' } },
            { name: 'offset', in: 'query', schema: { type: 'integer' } },
          ],
          responses: ok('Filtered achievements { total, offset, limit, achievements }'),
        },
        post: {
          summary: '录入一条新成果（contributors 数组或 authors 名单；未匹配成员的作者记为外部作者）',
          requestBody: {
            required: true,
            content: {
              'application/json': {
                example: {
                  category: 'patent',
                  title: '一种面向异构边缘节点的多模态协同推理方法与系统',
                  date: '2026-03-15',
                  organization: '星海高等研究院',
                  code: 'CN119800101A',
                  status: '实审中',
                  authors: '林致远, 苏清禾, 陈砚秋, 外部合作者甲',
                  create_members: false,
                  tags: ['边缘智能', '多模态推理'],
                  detail: { patent_type: '发明专利', apply_no: 'CN202610200101.8' },
                },
              },
            },
          },
          responses: { '201': { description: 'Created achievement' } },
        },
      },
      '/achievements/{id}': {
        get: { summary: '按 ID 获取单条成果详情', responses: ok('Achievement') },
        put: { summary: '更新成果条目（可携带 expectedUpdatedAt 做并发校验，冲突返回 409）', responses: ok('Updated') },
        delete: { summary: '删除成果（移入回收站，30 天内可恢复）', responses: ok('Moved to trash') },
      },
      '/achievements/{id}/restore': { post: { summary: '从回收站恢复', responses: ok('Restored') } },
      '/achievements/{id}/featured': {
        patch: { summary: '设置 / 取消某成员的代表作：{ memberId, featured }', responses: ok('Updated') },
      },
      '/achievements/bulk': {
        post: {
          summary: '批量操作：{ action: "delete" | "update", ids, patch: { status, level, addTags, removeTags } }',
          responses: ok('Result'),
        },
      },
      '/trash': {
        get: { summary: '回收站列表', responses: ok('{ items }') },
        delete: { summary: '清空回收站', responses: ok('OK') },
      },
      '/trash/{id}': { delete: { summary: '彻底删除回收站中的一条', responses: ok('OK') } },
      '/backups': {
        get: { summary: '自动 / 手动备份列表', responses: ok('{ items }') },
        post: { summary: '立即创建备份', responses: ok('{ backup }') },
      },
      '/backups/{name}/restore': { post: { summary: '从备份恢复（恢复前自动备份当前状态）', responses: ok('OK') } },
      '/attachments/upload': {
        post: {
          summary: '上传证明材料（二进制请求体，?filename=xxx.pdf&label=合同书&achievementId=ach_xxx）',
          parameters: [
            { name: 'filename', in: 'query', required: true, schema: { type: 'string' } },
            { name: 'label', in: 'query', schema: { type: 'string' } },
            { name: 'achievementId', in: 'query', schema: { type: 'string' } },
          ],
          responses: { '201': { description: 'Uploaded attachment metadata' } },
        },
      },
      '/attachments/{attId}/file': {
        get: {
          summary: '在线预览或下载证明材料原件（?download=1 强制下载）',
          parameters: [{ name: 'download', in: 'query', schema: { type: 'string' } }],
          responses: ok('Binary file stream'),
        },
      },
      '/attachments/{attId}': {
        patch: { summary: '修改附件标签或显示名称', responses: ok('Updated attachment') },
        delete: { summary: '移除附件', responses: ok('Deleted') },
      },
      '/stats': {
        get: {
          summary: '统计摘要（只统计档案成员，外部作者不计入）',
          parameters: [
            { name: 'member', in: 'query', schema: { type: 'string' } },
            { name: 'exclude_collective', in: 'query', schema: { type: 'boolean' } },
          ],
          responses: ok('Stats JSON'),
        },
      },
      '/invoke': {
        get: {
          summary: '按指定格式调取成果文本（GB/T 7714、简历 Markdown、年度述职、BibTeX、CSV）',
          parameters: [
            { name: 'format', in: 'query', schema: { type: 'string', enum: ['gbt7714', 'resume', 'narrative', 'bibtex', 'csv'] } },
            { name: 'member', in: 'query', schema: { type: 'string' } },
            { name: 'category', in: 'query', schema: { type: 'string' } },
            { name: 'year_from', in: 'query', schema: { type: 'integer' } },
            { name: 'year_to', in: 'query', schema: { type: 'integer' } },
            { name: 'lead_only', in: 'query', schema: { type: 'boolean' } },
            { name: 'exclude_collective', in: 'query', schema: { type: 'boolean' } },
            { name: 'raw', in: 'query', description: '设为 1 直接返回纯文本', schema: { type: 'string' } },
          ],
          responses: ok('Formatted text output'),
        },
      },
      '/import': {
        post: {
          summary:
            '导入标准 JSON 快照或外部台账 JSON。选项：replaceExisting、renameWorkspace、skipDuplicates（默认 true）、dryRun（只预览）。导入前自动备份',
          responses: ok('Import preview / result'),
        },
      },
      '/export': {
        get: {
          summary: '导出完整迁移包（json / postgresql / sqlite / markdown / csv）',
          parameters: [
            { name: 'format', in: 'query', schema: { type: 'string', enum: ['json', 'postgresql', 'sqlite', 'markdown', 'csv'] } },
          ],
          responses: ok('Exported content'),
        },
      },
    },
  };
}

// ---------------------------------------------------------------------------
// Router
// ---------------------------------------------------------------------------

/** Express 4 doesn't forward rejected promises: wrap every handler so errors reach the error middleware. */
function wrapAsync(router: Router): Router {
  for (const method of ['get', 'post', 'put', 'patch', 'delete'] as const) {
    const original = router[method].bind(router) as (...args: unknown[]) => Router;
    (router as unknown as Record<string, unknown>)[method] = (routePath: unknown, ...handlers: unknown[]) =>
      original(
        routePath,
        ...handlers.map((h) =>
          typeof h === 'function'
            ? ((req: Request, res: Response, next: NextFunction) => {
                try {
                  const out = (h as RequestHandler)(req, res, next) as unknown;
                  if (out && typeof (out as Promise<unknown>).catch === 'function') {
                    (out as Promise<unknown>).catch(next);
                  }
                } catch (err) {
                  next(err);
                }
              })
            : h
        )
      );
  }
  return router;
}

function requireValidId(raw: string, what: string): string {
  if (!isValidId(raw)) throw new HttpError(400, `无效的${what} ID`);
  return raw;
}

function createApiRouter() {
  const router = wrapAsync(express.Router());
  router.use(authMiddleware);
  router.use(csrfGuard);
  router.use((_req, res, next) => {
    const originalJson = res.json.bind(res);
    res.json = (body: unknown) => {
      if (!res.headersSent) res.setHeader('X-Archive-Revision', String(currentRevision()));
      return originalJson(body);
    };
    next();
  });

  // ---- Auth ----
  router.get('/auth/status', (req, res) => {
    res.json({ authRequired: Boolean(API_TOKEN), authenticated: isRequestAuthenticated(req) });
  });

  router.post('/auth/login', (req, res) => {
    if (!API_TOKEN) {
      res.json({ ok: true, authRequired: false });
      return;
    }
    const ip = req.ip || req.socket.remoteAddress || 'unknown';
    if (loginRateLimited(ip)) {
      res.status(429).json({ error: '尝试次数过多，请 5 分钟后再试' });
      return;
    }
    const provided = req.body && typeof req.body.token === 'string' ? req.body.token.trim() : '';
    if (!timingSafeStringMatch(provided, API_TOKEN)) {
      res.status(401).json({ error: '访问口令不正确，请重新输入' });
      return;
    }
    loginAttempts.delete(ip);
    const secureAttr = req.secure || req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
    res.setHeader(
      'Set-Cookie',
      `${SESSION_COOKIE_NAME}=${encodeURIComponent(issueSessionValue())}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${Math.floor(
        SESSION_TTL_MS / 1000
      )}${secureAttr}`
    );
    res.json({ ok: true, authRequired: true });
  });

  router.post('/auth/logout', (req, res) => {
    const cookieVal = parseCookieHeader(req.headers.cookie, SESSION_COOKIE_NAME);
    const session = cookieVal && API_TOKEN ? verifySessionValue(cookieVal) : null;
    if (session) {
      revokedSessions.set(session.sid, session.exp);
      for (const [sid, exp] of revokedSessions) if (exp < Date.now()) revokedSessions.delete(sid);
    }
    res.setHeader('Set-Cookie', `${SESSION_COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`);
    res.json({ ok: true });
  });

  // ---- Meta / live updates ----
  router.get('/health', (_req, res) => {
    const store = getStore();
    res.json({
      ok: true,
      mode: 'server',
      revision: currentRevision(),
      workspaceName: store.workspace.name,
      membersCount: store.members.length,
      achievementsCount: store.achievements.length,
      trashCount: (store.trash || []).length,
      attachmentsCount: store.achievements.reduce((sum, a) => sum + (a.attachments?.length || 0), 0),
      backupsCount: listBackupFiles().length,
      dataDir: DATA_DIR,
      authEnabled: Boolean(API_TOKEN),
    });
  });

  router.get('/revision', (_req, res) => {
    res.json({ rev: currentRevision() });
  });

  router.get('/events', (req, res) => {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.write(`retry: 5000\nevent: hello\ndata: ${JSON.stringify({ rev: currentRevision() })}\n\n`);
    sseClients.add(res);
    const heartbeat = setInterval(() => {
      try {
        res.write(': ping\n\n');
      } catch {
        // closed
      }
    }, 25000);
    req.on('close', () => {
      clearInterval(heartbeat);
      sseClients.delete(res);
    });
  });

  router.get('/openapi.json', (req, res) => {
    const proto = (req.headers['x-forwarded-proto'] as string) || req.protocol || 'http';
    const host = req.headers.host || `localhost:${PORT}`;
    res.json(buildOpenApiSpec(`${proto}://${host}`));
  });

  // ---- Workspace ----
  router.get('/workspace', (_req, res) => {
    res.json(getStore().workspace);
  });

  router.put('/workspace', async (req, res) => {
    const body = (req.body || {}) as Record<string, unknown>;
    const updated = await withWriteLock(() => {
      const store = readStore();
      store.workspace = {
        ...store.workspace,
        name: clampString(body.name, 120) || store.workspace.name,
        description: clampString(body.description, 500),
        updatedAt: new Date().toISOString(),
      };
      writeStoreAtomic(store);
      return store.workspace;
    });
    res.json(updated);
  });

  // ---- Attachments ----
  router.post(
    '/attachments/upload',
    express.raw({
      type: () => true,
      limit: `${Math.ceil(BLUEPRINT_LIMITS.ATTACHMENT_SIZE_MAX / (1024 * 1024))}mb`,
    }),
    async (req, res) => {
      const buf = req.body;
      if (!Buffer.isBuffer(buf) || buf.length === 0) throw new HttpError(400, '上传文件内容为空');
      if (buf.length > BLUEPRINT_LIMITS.ATTACHMENT_SIZE_MAX) throw new HttpError(413, '单个附件大小不能超过 25 MB');

      const rawFilename =
        safeDecodeParam(req.query.filename) || safeDecodeParam(req.headers['x-file-name']) || 'document.pdf';
      const baseFilename = path.basename(rawFilename).replace(/[\r\n\0]/g, '').trim();
      const extMatch = baseFilename.match(/\.([a-zA-Z0-9]{2,5})$/);
      const ext = extMatch ? extMatch[1].toLowerCase() : '';
      const extSpec = ALLOWED_ATTACHMENT_EXTS[ext];
      if (!extSpec) {
        throw new HttpError(
          400,
          `不支持的文件格式（仅支持：${Object.keys(ALLOWED_ATTACHMENT_EXTS)
            .map((e) => `.${e}`)
            .join('、')}）`
        );
      }
      if (!matchesMagic(buf, ext)) {
        throw new HttpError(400, `文件内容与扩展名 .${ext} 不符，请确认文件未损坏或改过扩展名`);
      }

      const rawLabel =
        safeDecodeParam(req.query.label) || safeDecodeParam(req.headers['x-attachment-label']) || '证明材料';
      const targetAchId = safeDecodeParam(req.query.achievementId) || safeDecodeParam(req.headers['x-achievement-id']);

      const attId = generateSafeId('att');
      const storedName = `${attId}.${ext}`;
      ensureDir(ATTACHMENTS_DIR);
      const destPath = resolveSafeAttachmentPath(storedName);
      if (!destPath) throw new HttpError(500, '无法分配安全存储路径');

      const attachment: AchievementAttachment = {
        id: attId,
        name: clampString(baseFilename, BLUEPRINT_LIMITS.ATTACHMENT_NAME_MAX) || storedName,
        label: clampString(rawLabel, BLUEPRINT_LIMITS.ATTACHMENT_LABEL_MAX) || '证明材料',
        storedName,
        mimeType: extSpec.mime,
        size: buf.length,
        uploadedAt: new Date().toISOString(),
      };

      await fs.promises.writeFile(destPath, buf);

      if (targetAchId && isValidId(targetAchId)) {
        const linkResult = await withWriteLock(() => {
          const store = readStore();
          const idx = store.achievements.findIndex((a) => a.id === targetAchId);
          if (idx < 0) return { linked: false as const, error: '' };
          const currentList = store.achievements[idx].attachments || [];
          if (currentList.length >= BLUEPRINT_LIMITS.ACHIEVEMENT_ATTACHMENTS_MAX) {
            return {
              linked: false as const,
              error: `单条成果最多上传 ${BLUEPRINT_LIMITS.ACHIEVEMENT_ATTACHMENTS_MAX} 份附件`,
            };
          }
          store.achievements[idx] = {
            ...store.achievements[idx],
            attachments: [...currentList, attachment],
            updatedAt: new Date().toISOString(),
          };
          writeStoreAtomic(store);
          return { linked: true as const, achievement: store.achievements[idx] };
        });

        if (!linkResult.linked && linkResult.error) {
          await fs.promises.unlink(destPath).catch(() => undefined);
          throw new HttpError(400, linkResult.error);
        }
        if (linkResult.linked) {
          res.status(201).json({ attachment, achievement: linkResult.achievement });
          return;
        }
      }

      stagedAttachments.set(attachment.id, attachment);
      res.status(201).json({ attachment });
    }
  );

  router.get('/attachments/:attId/file', (req, res) => {
    const attId = requireValidId(req.params.attId, '附件');
    const store = getStore();
    let found: AchievementAttachment | undefined = stagedAttachments.get(attId);
    if (!found) {
      outer: for (const list of [store.achievements, (store.trash || []).map((t) => t.achievement)]) {
        for (const ach of list) {
          const match = (ach.attachments || []).find((att) => att.id === attId);
          if (match) {
            found = match;
            break outer;
          }
        }
      }
    }
    if (!found) throw new HttpError(404, '未找到指定附件记录');

    const filePath = resolveSafeAttachmentPath(found.storedName);
    if (!filePath || !fs.existsSync(filePath)) throw new HttpError(404, '附件原文件不存在或已被移除');

    const ext = found.storedName.split('.').pop()?.toLowerCase() || '';
    const spec = ALLOWED_ATTACHMENT_EXTS[ext] || { mime: 'application/octet-stream', inlineSafe: false };
    const forceDownload = req.query.download === '1' || req.query.download === 'true' || !spec.inlineSafe;
    const asciiFallback = `material.${ext || 'bin'}`;

    res.setHeader('Content-Type', spec.mime);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader(
      'Content-Disposition',
      `${forceDownload ? 'attachment' : 'inline'}; filename="${asciiFallback}"; filename*=UTF-8''${encodeURIComponent(found.name)}`
    );
    res.sendFile(filePath);
  });

  router.patch('/attachments/:attId', async (req, res) => {
    const attId = requireValidId(req.params.attId, '附件');
    const body = (req.body || {}) as { label?: unknown; name?: unknown };
    const nextLabel =
      typeof body.label === 'string' ? clampString(body.label, BLUEPRINT_LIMITS.ATTACHMENT_LABEL_MAX) : undefined;
    const nextName =
      typeof body.name === 'string' ? clampString(body.name, BLUEPRINT_LIMITS.ATTACHMENT_NAME_MAX) : undefined;

    if (stagedAttachments.has(attId)) {
      const prev = stagedAttachments.get(attId)!;
      const updated = { ...prev, label: nextLabel || prev.label, name: nextName || prev.name };
      stagedAttachments.set(attId, updated);
      res.json({ attachment: updated });
      return;
    }

    const updated = await withWriteLock(() => {
      const store = readStore();
      for (let i = 0; i < store.achievements.length; i++) {
        const list = store.achievements[i].attachments || [];
        const aIdx = list.findIndex((x) => x.id === attId);
        if (aIdx < 0) continue;
        const nextAtt = { ...list[aIdx], label: nextLabel || list[aIdx].label, name: nextName || list[aIdx].name };
        const nextList = [...list];
        nextList[aIdx] = nextAtt;
        store.achievements[i] = { ...store.achievements[i], attachments: nextList, updatedAt: new Date().toISOString() };
        writeStoreAtomic(store);
        return { attachment: nextAtt, achievement: store.achievements[i] };
      }
      return null;
    });
    if (!updated) throw new HttpError(404, '未找到指定附件');
    res.json(updated);
  });

  router.delete('/attachments/:attId', async (req, res) => {
    const attId = requireValidId(req.params.attId, '附件');

    if (stagedAttachments.has(attId)) {
      // Never committed to a record -> safe to delete the file right away.
      const staged = stagedAttachments.get(attId)!;
      stagedAttachments.delete(attId);
      const filePath = resolveSafeAttachmentPath(staged.storedName);
      if (filePath) await fs.promises.unlink(filePath).catch(() => undefined);
      res.json({ ok: true, id: attId, achievement: null });
      return;
    }

    const result = await withWriteLock(() => {
      const store = readStore();
      for (let i = 0; i < store.achievements.length; i++) {
        const list = store.achievements[i].attachments || [];
        if (!list.some((x) => x.id === attId)) continue;
        store.achievements[i] = {
          ...store.achievements[i],
          attachments: list.filter((x) => x.id !== attId),
          updatedAt: new Date().toISOString(),
        };
        writeStoreAtomic(store);
        // The file itself is kept until the orphan sweep (so backups stay restorable).
        return store.achievements[i];
      }
      return null;
    });
    if (!result) throw new HttpError(404, '未找到指定附件');
    res.json({ ok: true, id: attId, achievement: result });
  });

  router.post('/attachments/bundle', async (req, res) => {
    const body = (req.body || {}) as { achievementIds?: unknown };
    if (!Array.isArray(body.achievementIds) || body.achievementIds.length === 0) {
      throw new HttpError(400, '请先选择需要打包下载证明材料的成果');
    }
    const wantedIds = new Set(
      body.achievementIds
        .slice(0, 2000)
        .map((id) => String(id).trim())
        .filter((id) => isValidId(id))
    );
    const matched = getStore().achievements.filter((a) => wantedIds.has(a.id));

    const sanitizeZipSegment = (s: string, maxLen: number) =>
      s
        .replace(/[\\/:*?"<>|\r\n\0]+/g, '_')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, maxLen) || '未命名';

    const usedNames = new Set<string>();
    const entries: Array<{ filename: string; filePath: string; compressed: boolean }> = [];
    matched.forEach((ach, achIdx) => {
      const catShort = CATEGORY_META[ach.category]?.shortLabel || ach.category;
      const prefix = `${String(achIdx + 1).padStart(2, '0')}_${ach.year}_${catShort}_${sanitizeZipSegment(ach.title, 26)}`;
      for (const att of ach.attachments || []) {
        const filePath = resolveSafeAttachmentPath(att.storedName);
        if (!filePath || !fs.existsSync(filePath)) continue;
        const labelClean = sanitizeZipSegment(att.label || '证明材料', 16);
        const origClean = sanitizeZipSegment(att.name, 60);
        let candidate = `${prefix}/[${labelClean}]_${origClean}`;
        let dupIdx = 2;
        while (usedNames.has(candidate)) {
          const dotIdx = origClean.lastIndexOf('.');
          const stem = dotIdx > 0 ? origClean.slice(0, dotIdx) : origClean;
          const ext = dotIdx > 0 ? origClean.slice(dotIdx) : '';
          candidate = `${prefix}/[${labelClean}]_${stem}_${dupIdx}${ext}`;
          dupIdx += 1;
        }
        usedNames.add(candidate);
        const ext = att.storedName.split('.').pop()?.toLowerCase() || '';
        entries.push({ filename: candidate, filePath, compressed: ALLOWED_ATTACHMENT_EXTS[ext]?.compressed ?? false });
      }
    });

    if (entries.length === 0) throw new HttpError(400, '所选成果尚未上传任何可打包的证明材料原件');
    if (entries.length > 65000) throw new HttpError(413, '附件数量过多，请分批打包');

    const encodedZipName = encodeURIComponent(`纪年录_证明材料_${new Date().toISOString().slice(0, 10)}.zip`);
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="jinianlu_materials.zip"; filename*=UTF-8''${encodedZipName}`
    );
    try {
      await streamZipArchive(res, entries);
    } catch (err) {
      console.error('[bundle] streaming failed:', err);
      res.destroy(err as Error);
    }
  });

  // ---- Members ----
  router.get('/members', (req, res) => {
    const store = getStore();
    const q = typeof req.query.q === 'string' ? req.query.q.trim().toLowerCase() : '';
    const items = q
      ? store.members.filter((m) =>
          [m.name, m.title, m.affiliation, m.email, ...m.researchAreas, ...(m.aliases || [])]
            .join(' ')
            .toLowerCase()
            .includes(q)
        )
      : store.members;
    res.json({ total: items.length, members: items });
  });

  router.post('/members', async (req, res) => {
    const result = await withWriteLock(() => {
      const store = readStore();
      const body = (req.body || {}) as Partial<MemberProfile>;
      const canonName = typeof body.name === 'string' ? canonicalizeMemberName(body.name) : '';
      const existing =
        (body.id ? store.members.find((m) => m.id === body.id) : undefined) ||
        (canonName ? store.members.find((m) => canonicalizeMemberName(m.name) === canonName) : undefined);
      // Partial bodies (agents) only change the provided fields.
      const sanitized = sanitizeMemberInput({ ...(existing || {}), ...body }, ARCHIVE_ID, SYSTEM_ACTOR, existing);
      if (!sanitized.valid) throw new HttpError(400, sanitized.error);
      const idx = store.members.findIndex((m) => m.id === sanitized.data.id);
      if (idx >= 0) store.members[idx] = sanitized.data;
      else store.members.push(sanitized.data);
      writeStoreAtomic(store);
      return { data: sanitized.data, isNew: idx < 0 };
    });
    res.status(result.isNew ? 201 : 200).json(result.data);
  });

  router.put('/members/:id', async (req, res) => {
    const id = requireValidId(req.params.id, '成员');
    const result = await withWriteLock(() => {
      const store = readStore();
      const existing = store.members.find((m) => m.id === id);
      const body = { ...(existing || {}), ...(req.body || {}), id } as Partial<MemberProfile>;
      const sanitized = sanitizeMemberInput(body, ARCHIVE_ID, SYSTEM_ACTOR, existing);
      if (!sanitized.valid) throw new HttpError(400, sanitized.error);

      // Aliases must not collide with another member's name / aliases.
      const otherKeys = new Map<string, string>();
      for (const m of store.members) {
        if (m.id === id) continue;
        for (const k of memberNameKeys(m)) otherKeys.set(k, m.name);
      }
      for (const k of memberNameKeys(sanitized.data)) {
        if (otherKeys.has(k)) {
          throw new HttpError(400, `姓名或别名与成员「${otherKeys.get(k)}」冲突，请修改或使用「合并成员」`);
        }
      }

      const idx = store.members.findIndex((m) => m.id === id);
      if (idx >= 0) store.members[idx] = sanitized.data;
      else store.members.push(sanitized.data);

      if (existing && existing.name !== sanitized.data.name) {
        const now = new Date().toISOString();
        store.achievements = store.achievements.map((a) =>
          a.contributors.some((c) => c.memberId === id)
            ? {
                ...a,
                contributors: a.contributors.map((c) =>
                  c.memberId === id ? { ...c, name: sanitized.data.name } : c
                ),
                updatedAt: now,
              }
            : a
        );
      }
      writeStoreAtomic(store);
      return sanitized.data;
    });
    res.json(result);
  });

  router.delete('/members/:id', async (req, res) => {
    const id = requireValidId(req.params.id, '成员');
    const dryRun = req.query.dryRun === '1' || req.query.dryRun === 'true';
    if (dryRun) {
      const store = getStore();
      if (!store.members.some((m) => m.id === id)) throw new HttpError(404, '未找到指定成员');
      const preview = detachMemberToExternal(store.members, store.achievements, id, SYSTEM_ACTOR);
      res.json({ affected: preview.affected, orphaned: preview.orphaned });
      return;
    }
    const result = await withWriteLock(() => {
      const store = readStore();
      if (!store.members.some((m) => m.id === id)) throw new HttpError(404, '未找到指定成员');
      createBackup('member-change', { throttleMs: 10 * 60 * 1000 });
      const out = detachMemberToExternal(store.members, store.achievements, id, SYSTEM_ACTOR);
      store.members = out.members;
      store.achievements = out.achievements;
      writeStoreAtomic(store);
      return out;
    });
    res.json({ ok: true, id, affected: result.affected, orphaned: result.orphaned });
  });

  router.post('/members/:id/merge', async (req, res) => {
    const sourceId = requireValidId(req.params.id, '成员');
    const targetId = typeof req.body?.targetId === 'string' ? req.body.targetId.trim() : '';
    requireValidId(targetId, '目标成员');
    const result = await withWriteLock(() => {
      const store = readStore();
      createBackup('member-change', { throttleMs: 10 * 60 * 1000 });
      const out = mergeMembersInto(store.members, store.achievements, sourceId, targetId, SYSTEM_ACTOR);
      if (!out) throw new HttpError(400, '无法合并：请确认两个成员都存在且不是同一人');
      store.members = out.members;
      store.achievements = out.achievements;
      writeStoreAtomic(store);
      return { affected: out.affected, member: out.members.find((m) => m.id === targetId)! };
    });
    res.json({ ok: true, ...result });
  });

  // ---- Achievements ----
  router.get('/achievements', (req, res) => {
    const store = getStore();
    const { items, member } = filterAchievements(store, req.query as Record<string, unknown>);
    const offset = Math.max(0, Number(req.query.offset) || 0);
    const limit = Math.min(5000, Math.max(1, Number(req.query.limit) || 2000));
    res.json({
      total: items.length,
      offset,
      limit,
      member: member ? { id: member.id, name: member.name } : null,
      achievements: items.slice(offset, offset + limit),
    });
  });

  router.post('/achievements/bulk', async (req, res) => {
    const body = (req.body || {}) as { action?: unknown; ids?: unknown; patch?: unknown };
    const ids = Array.isArray(body.ids) ? body.ids.map(String).filter((id) => isValidId(id)).slice(0, 5000) : [];
    if (ids.length === 0) throw new HttpError(400, '请先选择成果');
    const idSet = new Set(ids);

    if (body.action === 'delete') {
      const deletedIds = await withWriteLock(() => {
        const store = readStore();
        createBackup('bulk-delete', { throttleMs: 10 * 60 * 1000 });
        const now = new Date().toISOString();
        const removed = store.achievements.filter((a) => idSet.has(a.id));
        store.achievements = store.achievements.filter((a) => !idSet.has(a.id));
        store.trash = [
          ...removed.map((achievement) => ({ achievement, deletedAt: now })),
          ...(store.trash || []).filter((t) => !idSet.has(t.achievement.id)),
        ];
        if (removed.length > 0) writeStoreAtomic(store);
        return removed.map((a) => a.id);
      });
      res.json({ ok: true, deletedIds });
      return;
    }

    if (body.action === 'update') {
      const patch = (body.patch && typeof body.patch === 'object' ? body.patch : {}) as Record<string, unknown>;
      const status = typeof patch.status === 'string' ? clampString(patch.status, BLUEPRINT_LIMITS.ACHIEVEMENT_STATUS_MAX) : '';
      const level = typeof patch.level === 'string' ? clampString(patch.level, BLUEPRINT_LIMITS.ACHIEVEMENT_LEVEL_MAX) : '';
      const addTags = sanitizeStringList(patch.addTags, BLUEPRINT_LIMITS.ACHIEVEMENT_TAGS_MAX, 40);
      const removeTags = new Set(sanitizeStringList(patch.removeTags, 50, 40));
      if (!status && !level && addTags.length === 0 && removeTags.size === 0) {
        throw new HttpError(400, '请指定要批量修改的内容');
      }
      const updated = await withWriteLock(() => {
        const store = readStore();
        const now = new Date().toISOString();
        const changed: Achievement[] = [];
        store.achievements = store.achievements.map((a) => {
          if (!idSet.has(a.id)) return a;
          const tags = Array.from(new Set([...a.tags.filter((t) => !removeTags.has(t)), ...addTags])).slice(
            0,
            BLUEPRINT_LIMITS.ACHIEVEMENT_TAGS_MAX
          );
          const next: Achievement = {
            ...a,
            status: status || a.status,
            level: level && a.category !== 'patent' ? level : a.level,
            tags,
            updatedAt: now,
          };
          changed.push(next);
          return next;
        });
        if (changed.length > 0) writeStoreAtomic(store);
        return changed;
      });
      res.json({ ok: true, achievements: updated });
      return;
    }

    throw new HttpError(400, 'action 必须为 delete 或 update');
  });

  router.get('/achievements/:id', (req, res) => {
    const found = getStore().achievements.find((a) => a.id === req.params.id);
    if (!found) throw new HttpError(404, '未找到指定成果');
    res.json({ ...found, incompleteReasons: getIncompleteReasons(found) });
  });

  router.post('/achievements', async (req, res) => {
    const result = await withWriteLock(() => {
      const store = readStore();
      const body = (req.body || {}) as Record<string, unknown>;
      const category: AchievementCategory = CATEGORY_ORDER.includes(body.category as AchievementCategory)
        ? (body.category as AchievementCategory)
        : 'other';

      const { contributors, createdMembers, provided } = resolveContributorsForAgent(store, body, category);
      const existing = typeof body.id === 'string' ? store.achievements.find((a) => a.id === body.id) : undefined;
      const input: Partial<Achievement> = {
        ...(body as Partial<Achievement>),
        category,
        contributors: provided ? contributors : existing?.contributors || [],
      };

      const sanitized = sanitizeAchievementInput(input, ARCHIVE_ID, SYSTEM_ACTOR, existing);
      if (!sanitized.valid) {
        const hint = sanitized.error.includes('档案成员') && provided ? NO_MEMBER_HINT : '';
        throw new HttpError(400, `${sanitized.error}${hint}`);
      }
      sanitized.data.attachments = reconcileAttachments(sanitized.data.attachments, existing?.attachments || []);
      for (const att of sanitized.data.attachments) stagedAttachments.delete(att.id);

      const idx = store.achievements.findIndex((a) => a.id === sanitized.data.id);
      if (idx >= 0) store.achievements[idx] = sanitized.data;
      else store.achievements.unshift(sanitized.data);
      store.achievements.sort((a, b) => b.date.localeCompare(a.date));
      writeStoreAtomic(store);
      return { data: sanitized.data, createdMembers, isNew: idx < 0 };
    });
    res.status(result.isNew ? 201 : 200).json({ achievement: result.data, createdMembers: result.createdMembers });
  });

  router.put('/achievements/:id', async (req, res) => {
    const id = requireValidId(req.params.id, '成果');
    const result = await withWriteLock(() => {
      const store = readStore();
      const existing = store.achievements.find((a) => a.id === id);
      const body = { ...(req.body || {}), id } as Record<string, unknown>;

      const expected = typeof body.expectedUpdatedAt === 'string' ? body.expectedUpdatedAt : '';
      if (existing && expected && existing.updatedAt !== expected) {
        throw new HttpError(409, '该成果已被其他页面或 Agent 修改，请载入最新版本后再保存', 'CONFLICT', {
          current: existing,
        });
      }
      delete body.expectedUpdatedAt;

      const category: AchievementCategory = CATEGORY_ORDER.includes(body.category as AchievementCategory)
        ? (body.category as AchievementCategory)
        : existing?.category || 'other';
      const { contributors, provided } = resolveContributorsForAgent(store, body, category);
      const input: Partial<Achievement> = {
        ...existing,
        ...(body as Partial<Achievement>),
        id,
        category,
        contributors: provided ? contributors : existing?.contributors || [],
      };

      const sanitized = sanitizeAchievementInput(input, ARCHIVE_ID, SYSTEM_ACTOR, existing);
      if (!sanitized.valid) {
        const hint = sanitized.error.includes('档案成员') && provided ? NO_MEMBER_HINT : '';
        throw new HttpError(400, `${sanitized.error}${hint}`);
      }
      sanitized.data.attachments = reconcileAttachments(sanitized.data.attachments, existing?.attachments || []);
      for (const att of sanitized.data.attachments) stagedAttachments.delete(att.id);

      const idx = store.achievements.findIndex((a) => a.id === id);
      if (idx >= 0) store.achievements[idx] = sanitized.data;
      else store.achievements.unshift(sanitized.data);
      store.achievements.sort((a, b) => b.date.localeCompare(a.date));
      writeStoreAtomic(store);
      return sanitized.data;
    });
    res.json(result);
  });

  router.patch('/achievements/:id/featured', async (req, res) => {
    const id = requireValidId(req.params.id, '成果');
    const body = (req.body || {}) as { featuredByMemberIds?: unknown; memberId?: unknown; featured?: unknown };
    const updated = await withWriteLock(() => {
      const store = readStore();
      const idx = store.achievements.findIndex((a) => a.id === id);
      if (idx < 0) throw new HttpError(404, '未找到指定成果');
      const ach = store.achievements[idx];
      let next: string[];
      if (typeof body.memberId === 'string') {
        // Add / remove semantics: safe with concurrent tabs.
        const memberId = body.memberId.trim();
        if (!ach.memberIds.includes(memberId)) throw new HttpError(400, '只能为该成果的档案成员设置代表作');
        next = body.featured
          ? Array.from(new Set([...ach.featuredByMemberIds, memberId]))
          : ach.featuredByMemberIds.filter((m) => m !== memberId);
      } else if (Array.isArray(body.featuredByMemberIds)) {
        next = body.featuredByMemberIds.map(String).filter((m) => ach.memberIds.includes(m));
      } else {
        throw new HttpError(400, '请提供 { memberId, featured }');
      }
      store.achievements[idx] = { ...ach, featuredByMemberIds: next.slice(0, 60), updatedAt: new Date().toISOString() };
      writeStoreAtomic(store);
      return store.achievements[idx];
    });
    res.json(updated);
  });

  router.delete('/achievements/:id', async (req, res) => {
    const id = requireValidId(req.params.id, '成果');
    await withWriteLock(() => {
      const store = readStore();
      const target = store.achievements.find((a) => a.id === id);
      if (!target) throw new HttpError(404, '未找到指定成果（可能已被删除）');
      store.achievements = store.achievements.filter((a) => a.id !== id);
      store.trash = [
        { achievement: target, deletedAt: new Date().toISOString() },
        ...(store.trash || []).filter((t) => t.achievement.id !== id),
      ];
      writeStoreAtomic(store);
    });
    res.json({ ok: true, id, trashed: true });
  });

  router.post('/achievements/:id/restore', async (req, res) => {
    const id = requireValidId(req.params.id, '成果');
    const restored = await withWriteLock(() => {
      const store = readStore();
      const entry = (store.trash || []).find((t) => t.achievement.id === id);
      if (!entry) throw new HttpError(404, '回收站中没有这条成果');
      store.trash = (store.trash || []).filter((t) => t.achievement.id !== id);
      const knownIds = new Set(store.members.map((m) => m.id));
      // Members removed in the meantime -> keep their names as external authors.
      const contributors = entry.achievement.contributors.map((c) =>
        c.memberId && !knownIds.has(c.memberId) ? { ...c, memberId: '' } : c
      );
      const memberIds = Array.from(new Set(contributors.filter((c) => c.memberId).map((c) => c.memberId)));
      const achievement: Achievement = {
        ...entry.achievement,
        contributors,
        memberIds,
        featuredByMemberIds: entry.achievement.featuredByMemberIds.filter((m) => memberIds.includes(m)),
        updatedAt: new Date().toISOString(),
      };
      store.achievements = store.achievements.filter((a) => a.id !== id);
      store.achievements.push(achievement);
      store.achievements.sort((a, b) => b.date.localeCompare(a.date));
      writeStoreAtomic(store);
      return achievement;
    });
    res.json({ ok: true, achievement: restored });
  });

  // ---- Recycle bin ----
  router.get('/trash', (_req, res) => {
    const items = [...(getStore().trash || [])].sort((a, b) => b.deletedAt.localeCompare(a.deletedAt));
    res.json({ total: items.length, retentionDays: TRASH_RETENTION_DAYS, items });
  });

  router.delete('/trash/:id', async (req, res) => {
    const id = requireValidId(req.params.id, '成果');
    await withWriteLock(() => {
      const store = readStore();
      const before = (store.trash || []).length;
      store.trash = (store.trash || []).filter((t) => t.achievement.id !== id);
      if (store.trash.length === before) throw new HttpError(404, '回收站中没有这条成果');
      writeStoreAtomic(store);
    });
    res.json({ ok: true });
  });

  router.delete('/trash', async (_req, res) => {
    await withWriteLock(() => {
      const store = readStore();
      if ((store.trash || []).length === 0) return;
      createBackup('purge-trash');
      store.trash = [];
      writeStoreAtomic(store);
    });
    res.json({ ok: true });
  });

  // ---- Backups ----
  router.get('/backups', (_req, res) => {
    res.json({ keep: BACKUP_KEEP, items: listBackupFiles() });
  });

  router.post('/backups', async (_req, res) => {
    const name = await withWriteLock(() => createBackup('manual'));
    const info = listBackupFiles().find((b) => b.name === name);
    if (!info) throw new HttpError(500, '备份失败');
    res.json({ backup: info });
  });

  router.post('/backups/:name/restore', async (req, res) => {
    const name = String(req.params.name || '');
    if (!BACKUP_NAME_PATTERN.test(name)) throw new HttpError(400, '无效的备份名称');
    const filePath = path.resolve(BACKUP_DIR, name);
    if (!filePath.startsWith(BACKUP_DIR + path.sep) || !fs.existsSync(filePath)) {
      throw new HttpError(404, '未找到指定备份');
    }
    await withWriteLock(() => {
      let parsed: unknown;
      try {
        parsed = readJsonFile(filePath);
      } catch {
        throw new HttpError(400, '备份文件已损坏，无法恢复');
      }
      if (!isStoreShape(parsed)) throw new HttpError(400, '备份文件格式不正确');
      createBackup('pre-restore');
      writeStoreAtomic(normalizeLoadedStore(parsed));
    });
    res.json({ ok: true });
  });

  // ---- Stats ----
  router.get('/stats', (req, res) => {
    const store = getStore();
    const { items, member } = filterAchievements(store, req.query as Record<string, unknown>);
    const byCategory: Record<string, number> = {};
    for (const cat of CATEGORY_ORDER) byCategory[cat] = items.filter((a) => a.category === cat).length;
    const byYearMap = new Map<number, number>();
    for (const a of items) byYearMap.set(a.year, (byYearMap.get(a.year) || 0) + 1);
    const years = Array.from(byYearMap.keys());
    const byYear: Array<{ year: number; count: number }> = [];
    if (years.length > 0) {
      for (let y = Math.min(...years); y <= Math.max(...years); y++) byYear.push({ year: y, count: byYearMap.get(y) || 0 });
    }
    const collectiveHonorsCount = items.filter((a) => isCollectiveHonor(a)).length;
    res.json({
      scope: member ? { id: member.id, name: member.name } : 'all',
      total: items.length,
      membersTotal: store.members.length,
      leadCount: member
        ? items.filter((a) => isLeadContributor(a, member.id)).length
        : items.filter((a) => hasAnyLeadContributor(a)).length,
      totalFunding: sumLeadProjectFunding(items, member?.id || null),
      incompleteCount: items.filter((a) => getIncompleteReasons(a, member?.id || null).length > 0).length,
      withAttachmentsCount: items.filter((a) => (a.attachments || []).length > 0).length,
      collectiveHonorsCount,
      personalHonorsCount: (byCategory.honor || 0) - collectiveHonorsCount,
      byCategory,
      categoryLabels: Object.fromEntries(CATEGORY_ORDER.map((c) => [c, CATEGORY_META[c].label])),
      byYear,
    });
  });

  // ---- Invoke formatted text for Agents ----
  router.get('/invoke', (req, res) => {
    const store = getStore();
    const { items, member } = filterAchievements(store, req.query as Record<string, unknown>);
    const format = typeof req.query.format === 'string' ? req.query.format.toLowerCase() : 'gbt7714';
    let text = '';
    switch (format) {
      case 'resume':
        text = formatResumeMarkdown(items, member);
        break;
      case 'narrative':
        text = formatAnnualReviewNarrative(items, member);
        break;
      case 'bibtex':
        text = formatBibTeX(items);
        break;
      case 'csv':
        text = formatCSV(items, member?.id || null);
        break;
      case 'gbt7714':
      default:
        text = formatGBT7714(items, member?.id || null);
        break;
    }
    if (req.query.raw === '1' || req.query.raw === 'true') {
      res.type('text/plain; charset=utf-8').send(text);
      return;
    }
    res.json({ format, count: items.length, member: member ? { id: member.id, name: member.name } : null, text });
  });

  // ---- Import / Export / Reset ----
  router.post('/import', async (req, res) => {
    const body = req.body as Record<string, unknown>;
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, '无效的导入数据');
    const opts = {
      replaceExisting: Boolean(body.replaceExisting),
      renameWorkspace: Boolean(body.renameWorkspace),
      skipDuplicates: body.skipDuplicates === undefined ? true : Boolean(body.skipDuplicates),
    };
    const dryRun = Boolean(body.dryRun);

    if (dryRun) {
      const { preview } = analyzeImport(getStore(), body, opts);
      res.json({ ok: true, dryRun: true, ...preview });
      return;
    }

    const preview = await withWriteLock(() => {
      const current = readStore();
      createBackup(opts.replaceExisting ? 'pre-import-replace' : 'pre-import');
      const outcome = analyzeImport(current, body, opts);
      writeStoreAtomic({ ...outcome.store, trash: current.trash || [] });
      return outcome.preview;
    });
    res.json({ ok: true, ...preview });
  });

  router.get('/export', (req, res) => {
    const store = getStore();
    const format = typeof req.query.format === 'string' ? req.query.format.toLowerCase() : 'json';
    if (format === 'postgresql' || format === 'sqlite') {
      res.type('text/plain; charset=utf-8').send(formatSelfHostSQL(store.workspace, store.members, store.achievements, format));
      return;
    }
    if (format === 'markdown') {
      res.type('text/markdown; charset=utf-8').send(formatArchiveMarkdownBook(store.workspace, store.members, store.achievements));
      return;
    }
    if (format === 'csv') {
      res.type('text/csv; charset=utf-8').send(formatCSV(store.achievements, null));
      return;
    }
    res.type('application/json; charset=utf-8').send(formatPortableJSON(store.workspace, store.members, store.achievements));
  });

  router.post('/reset', async (req, res) => {
    if (req.body?.confirm !== 'CLEAR') throw new HttpError(400, '缺少确认参数 { "confirm": "CLEAR" }');
    await withWriteLock(() => {
      createBackup('pre-clear');
      writeStoreAtomic(buildEmptyStore());
    });
    res.json({ ok: true });
  });

  router.post('/demo-reset', async (req, res) => {
    if (!ALLOW_DEMO_RESET) throw new HttpError(403, '此实例已禁用载入演示数据（JINIANLU_DISABLE_DEMO_RESET=1）');
    if (req.body?.confirm !== 'RESET') throw new HttpError(400, '缺少确认参数 { "confirm": "RESET" }');
    const demoStore = buildStoreFromDemoSeed();
    if (!demoStore) throw new HttpError(404, '未找到内置示例数据文件 examples/demo-archive.json');
    await withWriteLock(() => {
      createBackup('pre-demo');
      writeStoreAtomic(demoStore);
    });
    res.json({ ok: true, membersCount: demoStore.members.length, achievementsCount: demoStore.achievements.length });
  });

  return router;
}

// ---------------------------------------------------------------------------
// Error handling & server bootstrap
// ---------------------------------------------------------------------------

function apiErrorHandler(err: unknown, _req: Request, res: Response, next: NextFunction): void {
  if (res.headersSent) {
    next(err);
    return;
  }
  if (err instanceof HttpError) {
    res.status(err.status).json({ error: err.message, code: err.code, ...(err.extra || {}) });
    return;
  }
  const e = err as { type?: string; status?: number; message?: string };
  if (e?.type === 'entity.too.large') {
    res.status(413).json({ error: '提交的数据过大，超出服务端限制', code: 'TOO_LARGE' });
    return;
  }
  if (e?.type === 'entity.parse.failed') {
    res.status(400).json({ error: '请求体不是有效的 JSON', code: 'BAD_JSON' });
    return;
  }
  console.error('[api] unhandled error:', err);
  const msg =
    (err as NodeJS.ErrnoException)?.code === 'ENOSPC'
      ? '磁盘空间不足，数据未能保存'
      : '服务器内部错误，数据未能保存，请稍后重试';
  res.status(500).json({ error: msg, code: 'SERVER_ERROR' });
}

async function startServer() {
  verifyDataDirsWritable();
  initStore();
  lastDailyBackupDay = '';
  maybeDailyBackup();
  await purgeExpiredTrash();
  const swept = sweepOrphanAttachments();
  if (swept > 0) console.log(`[attachments] removed ${swept} orphan file(s)`);
  setInterval(() => {
    void purgeExpiredTrash().catch((err) => console.error('[trash] purge failed:', err));
    try {
      sweepOrphanAttachments();
    } catch (err) {
      console.error('[attachments] sweep failed:', err);
    }
  }, 6 * 60 * 60 * 1000).unref();

  const app = express();
  app.disable('x-powered-by');
  const smallJson = express.json({ limit: '2mb' });
  const largeJson = express.json({ limit: '50mb' });
  app.use((req, res, next) => (req.path === '/api/v1/import' ? largeJson(req, res, next) : smallJson(req, res, next)));

  app.use('/api/v1', createApiRouter());
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'Not Found' });
  });
  app.use('/api', apiErrorHandler);

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({ server: { middlewareMode: true }, appType: 'spa' });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }
  app.use(apiErrorHandler);

  const server = app.listen(PORT, HOST, () => {
    console.log(`Jinianlu server & Agent API listening on http://${HOST}:${PORT}`);
    console.log(`Data directory (bind-mount ready): ${DATA_DIR}`);
    if (!API_TOKEN && HOST !== '127.0.0.1' && HOST !== 'localhost' && HOST !== '::1') {
      console.warn(
        '[security] JINIANLU_API_TOKEN is not set while listening on a non-loopback address. ' +
          'Anyone on the network can read and modify the archive. Set JINIANLU_API_TOKEN for LAN / public deployments.'
      );
    }
  });

  let shuttingDown = false;
  const shutdown = (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[process] received ${signal}, flushing pending writes before exit...`);
    for (const client of sseClients) {
      try {
        client.end();
      } catch {
        // ignore
      }
    }
    sseClients.clear();
    server.close(() => {
      void writeQueue.finally(() => process.exit(0));
    });
    setTimeout(() => process.exit(0), 5000).unref();
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

process.on('unhandledRejection', (reason) => {
  console.error('[process] unhandled rejection:', reason);
});

void startServer();
