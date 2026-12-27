'use strict';
// Compressed backups of every collection in the pool database. Backups and their settings live
// beside the database, so restoring or resetting the database leaves the backups available.

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { pipeline } from 'node:stream/promises';
import { StringDecoder } from 'node:string_decoder';
import type { Readable } from 'node:stream';
import { EJSON, deserialize } from 'bson';
import type { AuthUser } from '../types/domain';
import { ApiError } from '../utils/writer';
import { wallClock } from '../utils/timezone';

const { mongoose } = require('../mongoose');
const logger = require('log4js').getLogger();

const FORMAT = 'pool-controller-backup';
const VERSION = 1;
const INTERNAL = '__pool_restore_';
const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_LINE = 32 * 1024 * 1024;
const BACKUP_ID = /^pool-backup-(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(\d{3})Z-(manual|scheduled)-([a-f0-9]{8})\.ndjson\.gz$/;
const LIMITS = { minimumKeep: 1, maximumKeep: 365 };
const BSON_OPTIONS = { promoteLongs: false, promoteValues: false, promoteBuffers: false };

export type BackupKind = 'manual' | 'scheduled';

export interface BackupInfo {
    id: string;
    createdAt: string;
    kind: BackupKind;
    sizeBytes: number;
}

interface StoredState {
    scheduled: boolean;
    time: string;
    keep: number;
    nextRunAt: string | null;
    timeZone: string | null;
    lastError: string | null;
}

interface CollectionInfo {
    name: string;
    options: Record<string, any>;
    indexes: Record<string, any>[];
}

interface RestoreHooks {
    begin?: () => Promise<void>;
    end?: () => Promise<void>;
    restored?: () => Promise<void>;
}

let hooks: RestoreHooks = {};
let busy: 'backup' | 'restore' | 'settings' | 'reset' | null = null;
let restoring = false;
let recoveryNeeded = false;
let timer: NodeJS.Timeout | null = null;
let lastTimestamp = 0;

const messageOf = (error: unknown) => error instanceof Error ? error.message : String(error);

export function requireAdmin(user?: AuthUser | null): void {
    if (!user) {
        throw new ApiError(401, 'sign in to do that');
    }
    if (user.role !== 'admin') {
        throw new ApiError(403, 'only an administrator can manage database backups');
    }
}

function database(): any {
    if (mongoose.connection.readyState !== 1 || !mongoose.connection.db) {
        throw new ApiError(503, 'the database is unavailable');
    }
    return mongoose.connection.db;
}

function zone(): string {
    return require('./SettingsService').timeZone();
}

export function directory(): string {
    if (process.env.POOL_BACKUP_DIR) {
        return path.resolve(process.env.POOL_BACKUP_DIR);
    }
    const name = String(mongoose.connection.name || 'Pool').replace(/[^A-Za-z0-9_-]/g, '_');
    if (process.env.NODE_ENV === 'test') {
        return path.join(os.tmpdir(), 'pool-controller-backups', name);
    }
    return path.join(os.homedir(), '.pool-controller', 'backups', name);
}

async function ensureDirectory(): Promise<string> {
    const dir = directory();
    await fs.promises.mkdir(dir, { recursive: true, mode: 0o700 });
    return dir;
}

const fileOf = (name: string) => path.join(directory(), name);

async function remove(file: string): Promise<void> {
    await fs.promises.rm(file, { force: true });
}

async function writeAtomic(file: string, value: unknown): Promise<void> {
    const temp = `${file}.${crypto.randomUUID()}.tmp`;
    try {
        const handle = await fs.promises.open(temp, 'wx', 0o600);
        try {
            await handle.writeFile(JSON.stringify(value, null, 2));
            await handle.sync();
        } finally {
            await handle.close();
        }
        await fs.promises.rename(temp, file);
    } finally {
        await remove(temp);
    }
}

async function readJson(file: string): Promise<any> {
    try {
        return JSON.parse(await fs.promises.readFile(file, 'utf8'));
    } catch (error: any) {
        if (error.code === 'ENOENT') {
            return undefined;
        }
        throw error;
    }
}

function offsetAt(ms: number, timeZone: string): number {
    const c = wallClock(ms, timeZone);
    return Date.UTC(c.year, c.month - 1, c.day, c.hour, c.minute, c.second) - Math.floor(ms / 1000) * 1000;
}

/** the next daily occurrence strictly after `after`, in the server's local time zone */
export function nextOccurrence(after: number, time: string, timeZone: string): Date {
    const [hour, minute] = time.split(':').map(Number);
    const today = wallClock(after, timeZone);
    for (let day = 0; day <= 3; day++) {
        const date = new Date(Date.UTC(today.year, today.month - 1, today.day + day));
        const y = date.getUTCFullYear();
        const m = date.getUTCMonth() + 1;
        const d = date.getUTCDate();
        const utc = Date.UTC(y, m - 1, d, hour, minute);
        const offsets = new Set([-DAY_MS, 0, DAY_MS].map((delta) => offsetAt(utc + delta, timeZone)));
        const candidates = [...offsets].map((offset) => utc - offset);
        const matching = candidates.filter((candidate) => {
            const c = wallClock(candidate, timeZone);
            return c.year === y && c.month === m && c.day === d && c.hour === hour && c.minute === minute;
        });
        // a repeated hour runs once, at its first occurrence; a skipped hour moves forward
        const instant = matching.length > 0 ? Math.min(...matching) : Math.max(...candidates);
        if (instant > after) {
            return new Date(instant);
        }
    }
    throw new Error('could not determine the next backup time');
}

async function loadState(now = Date.now()): Promise<StoredState> {
    const saved = await readJson(fileOf('settings.json'));
    const state: StoredState = {
        scheduled: saved?.scheduled ?? true,
        time: saved?.time ?? '04:00',
        keep: saved?.keep ?? 14,
        nextRunAt: saved?.nextRunAt ?? null,
        timeZone: saved?.timeZone ?? null,
        lastError: saved?.lastError ?? null
    };
    const currentZone = zone();
    if (!state.scheduled) {
        state.nextRunAt = null;
    } else if (!state.nextRunAt || state.timeZone !== currentZone) {
        state.nextRunAt = nextOccurrence(now, state.time, currentZone).toISOString();
    }
    state.timeZone = currentZone;
    return state;
}

async function saveState(state: StoredState): Promise<void> {
    await ensureDirectory();
    await writeAtomic(fileOf('settings.json'), state);
}

function processAlive(pid: number): boolean {
    try {
        process.kill(pid, 0);
        return true;
    } catch (error: any) {
        return error.code === 'EPERM';
    }
}

/** one maintenance operation at a time, including across processes sharing the backup directory */
async function exclusive<T>(kind: NonNullable<typeof busy>, action: () => Promise<T>): Promise<T> {
    if (busy) {
        throw new ApiError(409, `another database maintenance operation is running (${busy}); try again when it finishes`);
    }
    busy = kind;
    const token = crypto.randomUUID();
    let locked = false;
    let heartbeat: NodeJS.Timeout | undefined;
    try {
        await ensureDirectory();
        const lock = fileOf('.lock');
        for (let attempt = 0; attempt < 2 && !locked; attempt++) {
            try {
                const handle = await fs.promises.open(lock, 'wx', 0o600);
                try {
                    await handle.writeFile(JSON.stringify({ token, pid: process.pid, host: os.hostname() }));
                } finally {
                    await handle.close();
                }
                locked = true;
            } catch (error: any) {
                if (error.code !== 'EEXIST') {
                    throw error;
                }
                let stale = false;
                try {
                    const stat = await fs.promises.stat(lock);
                    let owner: any;
                    try {
                        owner = JSON.parse(await fs.promises.readFile(lock, 'utf8'));
                    } catch {
                        owner = undefined;
                    }
                    if (owner && owner.host === os.hostname()) {
                        // this process holds no lock here, so its own pid is left from a restart
                        stale = owner.pid === process.pid || !processAlive(owner.pid);
                    } else {
                        stale = Date.now() - stat.mtimeMs > 10 * 60 * 1000;
                    }
                } catch (statError: any) {
                    if (statError.code !== 'ENOENT') {
                        throw statError;
                    }
                    continue;
                }
                if (!stale) {
                    throw new ApiError(409, 'another database maintenance operation is running; try again when it finishes');
                }
                await remove(lock);
            }
        }
        if (!locked) {
            throw new ApiError(409, 'another database maintenance operation is running; try again when it finishes');
        }
        heartbeat = setInterval(() => {
            const now = new Date();
            fs.promises.utimes(lock, now, now).catch(() => undefined);
        }, 60000);
        heartbeat.unref();
        if (kind !== 'reset') {
            await recoverInterruptedRestore();
        }
        return await action();
    } finally {
        if (heartbeat) {
            clearInterval(heartbeat);
        }
        if (locked) {
            await remove(fileOf('.lock')).catch(() => undefined);
        }
        busy = null;
    }
}

async function listFiles(): Promise<BackupInfo[]> {
    let entries: fs.Dirent[];
    try {
        entries = await fs.promises.readdir(directory(), { withFileTypes: true });
    } catch (error: any) {
        if (error.code === 'ENOENT') {
            return [];
        }
        throw error;
    }
    const result: BackupInfo[] = [];
    for (const entry of entries) {
        const match = BACKUP_ID.exec(entry.name);
        if (!match || !entry.isFile()) {
            continue;
        }
        try {
            const stat = await fs.promises.lstat(fileOf(entry.name));
            if (!stat.isFile()) {
                continue;
            }
            const [, y, mo, d, h, mi, s, ms, kind] = match;
            result.push({
                id: entry.name,
                createdAt: `${y}-${mo}-${d}T${h}:${mi}:${s}.${ms}Z`,
                kind: kind as BackupKind,
                sizeBytes: stat.size
            });
        } catch (error: any) {
            if (error.code !== 'ENOENT') {
                throw error;
            }
        }
    }
    return result.sort((a, b) => b.id.localeCompare(a.id));
}

async function reap(keep: number): Promise<string[]> {
    const backups = await listFiles();
    const removed: string[] = [];
    for (const backup of backups.slice(keep)) {
        await remove(fileOf(backup.id));
        removed.push(backup.id);
    }
    if (removed.length > 0) {
        logger.info(`removed ${removed.length} old database backup(s); keeping ${keep}`);
    }
    return removed;
}

function validCollection(name: unknown): name is string {
    return typeof name === 'string' && name.length > 0 && Buffer.byteLength(name) <= 200
        && !name.startsWith('system.') && !name.startsWith(INTERNAL)
        && !name.includes('$') && !name.includes('\0');
}

async function currentCollections(db: any): Promise<any[]> {
    const all = await db.listCollections({}, { nameOnly: false }).toArray();
    return all.filter((collection: any) => !collection.name.startsWith('system.'));
}

const OPTION_KEYS = ['capped', 'size', 'max', 'validator', 'validationLevel', 'validationAction', 'collation'];

function collectionOptions(options: any): Record<string, any> {
    const result: Record<string, any> = {};
    for (const key of OPTION_KEYS) {
        if (options && options[key] !== undefined) {
            result[key] = options[key];
        }
    }
    return result;
}

function cleanIndex(index: Record<string, any>): Record<string, any> {
    const result = { ...index };
    delete result.v;
    delete result.ns;
    return result;
}

/** writes a complete archive to a temporary file and moves it into place only when finished */
async function writeArchive(target: string, kind: BackupKind | 'rollback', createdAt: Date): Promise<{ collections: number; documents: number }> {
    const db = database();
    const temp = `${target}.${crypto.randomUUID()}.tmp`;
    const gzip = zlib.createGzip();
    const output = fs.createWriteStream(temp, { flags: 'wx', mode: 0o600 });
    let streamError: unknown;
    const finished = pipeline(gzip, output).catch((error) => {
        streamError = error;
        throw error;
    });
    finished.catch(() => undefined);

    const hash = crypto.createHash('sha256');
    let buffer: string[] = [];
    let buffered = 0;

    const drain = async () => {
        if (streamError) {
            throw streamError;
        }
        if (buffer.length === 0) {
            return;
        }
        const chunk = buffer.join('');
        buffer = [];
        buffered = 0;
        await new Promise<void>((resolve, reject) => {
            const onError = (error: Error) => {
                gzip.off('drain', onDrain);
                reject(error);
            };
            const onDrain = () => {
                gzip.off('error', onError);
                gzip.off('close', onClose);
                resolve();
            };
            const onClose = () => {
                gzip.off('drain', onDrain);
                gzip.off('error', onError);
                reject(streamError || new Error('backup output closed unexpectedly'));
            };
            if (gzip.write(chunk)) {
                resolve();
            } else {
                gzip.once('drain', onDrain);
                gzip.once('error', onError);
                gzip.once('close', onClose);
            }
        });
    };

    const write = async (record: unknown, hashed = true) => {
        const line = JSON.stringify(record) + '\n';
        if (hashed) {
            hash.update(line);
        }
        buffer.push(line);
        buffered += line.length;
        if (buffered >= 256 * 1024) {
            await drain();
        }
    };

    let collections = 0;
    let documents = 0;
    try {
        await write({ format: FORMAT, version: VERSION, createdAt: createdAt.toISOString(), kind });
        const all = await currentCollections(db);
        for (const collection of all.sort((a: any, b: any) => a.name.localeCompare(b.name))) {
            if (collection.name.startsWith(INTERNAL)) {
                continue;
            }
            if (collection.type && collection.type !== 'collection') {
                throw new Error(`cannot back up ${collection.name}: unsupported collection type ${collection.type}`);
            }
            const source = db.collection(collection.name);
            let indexes: any[];
            try {
                indexes = await source.indexes();
            } catch (error: any) {
                if (error.code === 26) {
                    continue;
                }
                throw error;
            }
            await write({
                collection: collection.name,
                options: EJSON.serialize(collectionOptions(collection.options), { relaxed: false }),
                indexes: EJSON.serialize(indexes.filter((index: any) => index.name !== '_id_').map(cleanIndex), { relaxed: false })
            });
            collections++;
            let count = 0;
            const cursor = source.find({}, { raw: true, batchSize: 200 });
            try {
                for await (const raw of cursor) {
                    await write({ data: Buffer.from(raw).toString('base64') });
                    count++;
                    documents++;
                }
            } finally {
                await cursor.close().catch(() => undefined);
            }
            await write({ endCollection: collection.name, count });
        }
        await write({ end: true, collections, documents, sha256: hash.digest('hex') }, false);
        await drain();
        gzip.end();
        await finished;
        const handle = await fs.promises.open(temp, 'r');
        try {
            await handle.sync();
        } finally {
            await handle.close();
        }
        await fs.promises.rename(temp, target);
        return { collections, documents };
    } catch (error) {
        gzip.destroy();
        output.destroy();
        await finished.catch(() => undefined);
        throw error;
    } finally {
        await remove(temp).catch(() => undefined);
    }
}

interface ArchiveVisitor {
    collection?: (info: CollectionInfo) => Promise<void>;
    documents?: (name: string, docs: any[]) => Promise<void>;
    endCollection?: (name: string) => Promise<void>;
}

function invalid(message: string): ApiError {
    return new ApiError(400, `invalid database backup: ${message}`);
}

async function* archiveLines(file: string): AsyncGenerator<string> {
    const handle = await fs.promises.open(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    let stream: Readable;
    let input: fs.ReadStream;
    try {
        const magic = Buffer.alloc(2);
        await handle.read(magic, 0, 2, 0);
        input = fs.createReadStream(file, { fd: handle.fd, autoClose: false, start: 0 });
        if (magic[0] === 0x1f && magic[1] === 0x8b) {
            const gunzip = zlib.createGunzip();
            input.on('error', (error) => gunzip.destroy(error));
            input.pipe(gunzip);
            stream = gunzip;
        } else {
            stream = input;
        }
        const decoder = new StringDecoder('utf8');
        let parts: string[] = [];
        let length = 0;
        let total = 0;
        const limit = (Number(process.env.POOL_BACKUP_MAX_EXPANDED_MB) || 10240) * 1024 * 1024;
        try {
            for await (const chunk of stream) {
                const data = chunk as Buffer;
                total += data.length;
                if (total > limit) {
                    throw new ApiError(413, 'the database backup is too large');
                }
                let start = 0;
                while (start < data.length) {
                    const newline = data.indexOf(10, start);
                    const end = newline === -1 ? data.length : newline;
                    const text = decoder.write(data.subarray(start, end));
                    parts.push(text);
                    length += end - start;
                    if (length > MAX_LINE) {
                        throw invalid('a record is too large');
                    }
                    if (newline !== -1) {
                        parts.push(decoder.end());
                        yield parts.join('');
                        parts = [];
                        length = 0;
                        start = newline + 1;
                    } else {
                        start = data.length;
                    }
                }
            }
            parts.push(decoder.end());
            const rest = parts.join('');
            if (rest.length > 0) {
                yield rest;
            }
        } finally {
            input.destroy();
            stream.destroy();
        }
    } finally {
        await handle.close().catch(() => undefined);
    }
}

/** reads and verifies an archive, passing its contents to the visitor in bounded batches */
async function readArchive(file: string, visitor: ArchiveVisitor = {}, requireUsers = true): Promise<{ collections: CollectionInfo[]; documents: number }> {
    const collections: CollectionInfo[] = [];
    const names = new Set<string>();
    const hash = crypto.createHash('sha256');
    let header = false;
    let ended = false;
    let current: string | null = null;
    let count = 0;
    let documents = 0;
    let activeAdmin = false;
    let batch: any[] = [];
    let batchBytes = 0;

    const flush = async () => {
        if (batch.length > 0 && current !== null) {
            const docs = batch;
            batch = [];
            batchBytes = 0;
            if (visitor.documents) {
                await visitor.documents(current, docs);
            }
        }
    };

    try {
        for await (const line of archiveLines(file)) {
            if (ended) {
                throw invalid('unexpected data after the end');
            }
            let record: any;
            try {
                record = JSON.parse(line);
            } catch {
                throw invalid('the file is not a pool controller backup');
            }
            if (!record || typeof record !== 'object' || Array.isArray(record)) {
                throw invalid('unrecognized record');
            }
            if (!header) {
                if (record.format !== FORMAT || record.version !== VERSION) {
                    throw invalid('unsupported format or version');
                }
                header = true;
                hash.update(line + '\n');
                continue;
            }
            if (record.end === true) {
                if (current !== null) {
                    throw invalid('a collection is incomplete');
                }
                if (record.collections !== collections.length || record.documents !== documents || record.sha256 !== hash.digest('hex')) {
                    throw invalid('the checksum or record counts do not match');
                }
                ended = true;
                continue;
            }
            hash.update(line + '\n');
            if (typeof record.collection !== 'undefined') {
                if (current !== null || !validCollection(record.collection) || names.has(record.collection)) {
                    throw invalid('invalid or repeated collection');
                }
                let info: CollectionInfo;
                try {
                    info = {
                        name: record.collection,
                        options: EJSON.deserialize(record.options || {}) as Record<string, any>,
                        indexes: EJSON.deserialize(record.indexes || []) as Record<string, any>[]
                    };
                } catch {
                    throw invalid('invalid collection metadata');
                }
                if (!info.options || typeof info.options !== 'object' || Array.isArray(info.options)
                    || !Array.isArray(info.indexes)
                    || info.indexes.some((index) => !index || typeof index !== 'object' || !index.key || typeof index.key !== 'object')) {
                    throw invalid('invalid collection metadata');
                }
                info.options = collectionOptions(info.options);
                info.indexes = info.indexes.map(cleanIndex);
                current = info.name;
                count = 0;
                names.add(info.name);
                collections.push(info);
                if (visitor.collection) {
                    await visitor.collection(info);
                }
            } else if (typeof record.data === 'string') {
                if (current === null) {
                    throw invalid('a document has no collection');
                }
                let doc: any;
                let raw: Buffer;
                try {
                    raw = Buffer.from(record.data, 'base64');
                    if (raw.length < 5 || raw.readInt32LE(0) !== raw.length) {
                        throw new Error('bad BSON length');
                    }
                    doc = deserialize(raw, BSON_OPTIONS);
                } catch {
                    throw invalid('a document could not be read');
                }
                if (!doc || typeof doc !== 'object' || Array.isArray(doc) || !Object.prototype.hasOwnProperty.call(doc, '_id')) {
                    throw invalid('a document has no identifier');
                }
                if (current === 'users' && doc.role === 'admin' && !doc.archivedAt
                    && (!doc.expiresAt || new Date(doc.expiresAt).getTime() > Date.now())) {
                    activeAdmin = true;
                }
                count++;
                documents++;
                if (visitor.documents) {
                    batch.push(doc);
                    batchBytes += raw.length;
                    if (batch.length >= 500 || batchBytes >= 4 * 1024 * 1024) {
                        await flush();
                    }
                }
            } else if (typeof record.endCollection === 'string') {
                if (current === null || record.endCollection !== current || record.count !== count) {
                    throw invalid('a collection is incomplete');
                }
                await flush();
                const name = current;
                current = null;
                if (visitor.endCollection) {
                    await visitor.endCollection(name);
                }
            } else {
                throw invalid('unrecognized record');
            }
        }
    } catch (error: any) {
        if (error instanceof ApiError) {
            throw error;
        }
        if (error && (error.code === 'Z_DATA_ERROR' || error.code === 'Z_BUF_ERROR' || error.code === 'Z_STREAM_ERROR'
            || /unexpected end of file|incorrect header check|invalid (block|distance|stored)/i.test(error.message || ''))) {
            throw invalid('the compressed file is damaged or incomplete');
        }
        throw error;
    }
    if (!header || !ended) {
        throw invalid('the file is incomplete');
    }
    if (requireUsers && !activeAdmin) {
        throw invalid('it contains no active administrator account');
    }
    return { collections, documents };
}

async function dropCollection(db: any, name: string): Promise<void> {
    try {
        await db.collection(name).drop();
    } catch (error: any) {
        if (error.code !== 26 && error.codeName !== 'NamespaceNotFound') {
            throw error;
        }
    }
}

async function createCollection(db: any, name: string, info: CollectionInfo): Promise<void> {
    await db.createCollection(name, info.options);
}

async function createIndexes(db: any, name: string, info: CollectionInfo): Promise<void> {
    if (info.indexes.length > 0) {
        await db.collection(name).createIndexes(info.indexes);
    }
}

/** rebuilds the previous database after a failed or interrupted swap */
async function recoverInterruptedRestore(): Promise<void> {
    const journalFile = fileOf('restore-journal.json');
    const journal = await readJson(journalFile);
    if (!journal) {
        return;
    }
    const db = database();
    const rollback = fileOf('restore-rollback.ndjson.gz');
    restoring = true;
    recoveryNeeded = true;
    logger.warn('recovering the database from before an interrupted restore');
    await readArchive(rollback, {}, false);
    for (const collection of await currentCollections(db)) {
        await dropCollection(db, collection.name);
    }
    const infos = new Map<string, CollectionInfo>();
    await readArchive(rollback, {
        collection: async (info) => {
            infos.set(info.name, info);
            await createCollection(db, info.name, info);
        },
        documents: async (name, docs) => {
            await db.collection(name).insertMany(docs, { ordered: true });
        },
        endCollection: async (name) => {
            await createIndexes(db, name, infos.get(name)!);
        }
    }, false);
    await remove(journalFile);
    await remove(rollback);
    recoveryNeeded = false;
    restoring = false;
}

async function cleanLeftovers(): Promise<void> {
    const db = database();
    for (const collection of await currentCollections(db)) {
        if (collection.name.startsWith(INTERNAL)) {
            await dropCollection(db, collection.name);
        }
    }
    await remove(fileOf('restore-rollback.ndjson.gz'));
}

function newId(kind: BackupKind, existing: BackupInfo[]): { id: string; date: Date } {
    let timestamp = Math.max(Date.now(), lastTimestamp + 1);
    if (existing.length > 0) {
        timestamp = Math.max(timestamp, Date.parse(existing[0].createdAt) + 1);
    }
    lastTimestamp = timestamp;
    const date = new Date(timestamp);
    const compact = date.toISOString().replace(/[-:.]/g, '');
    return { id: `pool-backup-${compact}-${kind}-${crypto.randomBytes(4).toString('hex')}.ndjson.gz`, date };
}

async function create(kind: BackupKind): Promise<{ backup: BackupInfo; removed: string[] }> {
    const db = database();
    // leftovers from a restore that stopped before or after swapping collections
    const leftovers = (await currentCollections(db)).some((collection: any) => collection.name.startsWith(INTERNAL));
    if (leftovers) {
        await cleanLeftovers();
    }
    await require('./ServerLogService').flush().catch(() => undefined);
    const existing = await listFiles();
    const { id, date } = newId(kind, existing);
    await writeArchive(fileOf(id), kind, date);
    const stat = await fs.promises.stat(fileOf(id));
    const state = await loadState();
    const removed = await reap(state.keep);
    return { backup: { id, createdAt: date.toISOString(), kind, sizeBytes: stat.size }, removed };
}

export async function getStatus(user?: AuthUser | null) {
    requireAdmin(user);
    const state = await loadState();
    return {
        settings: {
            scheduled: state.scheduled,
            time: state.time,
            keep: state.keep,
            timeZone: zone(),
            ...LIMITS
        },
        nextRunAt: state.nextRunAt,
        running: busy,
        lastError: state.lastError,
        backups: await listFiles()
    };
}

export async function backupNow(user?: AuthUser | null) {
    requireAdmin(user);
    return exclusive('backup', async () => {
        try {
            const result = await create('manual');
            const state = await loadState();
            if (state.lastError) {
                state.lastError = null;
                await saveState(state);
            }
            logger.info(`REST ${user!.email}: created database backup ${result.backup.id}`);
            return result;
        } catch (error) {
            logger.error(`database backup failed: ${messageOf(error)}`);
            throw error;
        }
    });
}

export async function updateSettings(changes: any, user?: AuthUser | null) {
    requireAdmin(user);
    if (!changes || typeof changes !== 'object' || Array.isArray(changes) || Object.keys(changes).length === 0) {
        throw new ApiError(400, 'give scheduled, time or keep to change');
    }
    for (const key of Object.keys(changes)) {
        if (!['scheduled', 'time', 'keep'].includes(key)) {
            throw new ApiError(400, `unknown backup setting: ${key}`);
        }
    }
    if ('scheduled' in changes && typeof changes.scheduled !== 'boolean') {
        throw new ApiError(400, 'scheduled must be true or false');
    }
    if ('time' in changes && (typeof changes.time !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(changes.time))) {
        throw new ApiError(400, 'time must be a local time from 00:00 to 23:59, as HH:mm');
    }
    if ('keep' in changes && (!Number.isInteger(changes.keep) || changes.keep < LIMITS.minimumKeep || changes.keep > LIMITS.maximumKeep)) {
        throw new ApiError(400, `keep must be a whole number from ${LIMITS.minimumKeep} to ${LIMITS.maximumKeep}`);
    }
    await exclusive('settings', async () => {
        const state = await loadState();
        const reschedule = ('scheduled' in changes && changes.scheduled !== state.scheduled)
            || ('time' in changes && changes.time !== state.time);
        Object.assign(state, changes);
        if (!state.scheduled) {
            state.nextRunAt = null;
        } else if (reschedule || !state.nextRunAt) {
            state.nextRunAt = nextOccurrence(Date.now(), state.time, zone()).toISOString();
        }
        await saveState(state);
        await reap(state.keep);
        logger.info(`REST ${user!.email}: database backups ${state.scheduled ? `daily at ${state.time}` : 'manual only'}, keeping ${state.keep}`);
    });
    return getStatus(user);
}

async function backupFile(id: unknown): Promise<string> {
    if (typeof id !== 'string' || !BACKUP_ID.test(id)) {
        throw new ApiError(400, 'choose a backup from the server\'s list');
    }
    const file = fileOf(id);
    try {
        const stat = await fs.promises.lstat(file);
        if (!stat.isFile()) {
            throw new ApiError(404, 'there is no such database backup');
        }
    } catch (error: any) {
        if (error.code === 'ENOENT') {
            throw new ApiError(404, 'there is no such database backup');
        }
        throw error;
    }
    return file;
}

export async function openBackup(id: unknown, user?: AuthUser | null) {
    requireAdmin(user);
    const file = await backupFile(id);
    let handle: fs.promises.FileHandle;
    try {
        handle = await fs.promises.open(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    } catch (error: any) {
        if (error.code === 'ENOENT') {
            throw new ApiError(404, 'there is no such database backup');
        }
        throw error;
    }
    const stat = await handle.stat();
    return { id: id as string, sizeBytes: stat.size, stream: handle.createReadStream() };
}

export function registerRestoreHooks(next: RestoreHooks): void {
    hooks = next;
}

export function isRestoring(): boolean {
    return restoring;
}

async function restoreFile(file: string, label: string, user: AuthUser, token?: string) {
    // verify the whole archive before touching the database
    await readArchive(file);
    const scheduler = require('../jobs/scheduler');
    const reprocess = await require('./ReprocessService').status();
    if (reprocess && (reprocess.state === 'waiting' || reprocess.state === 'running')) {
        throw new ApiError(409, 'history is being reprocessed; restore the database when it finishes');
    }
    return await scheduler.exclusive(() => require('./ServerLogService').aroundRestore(async () => {
        const db = database();
        restoring = true;
        const staged = new Map<string, string>();
        let swapped = false;
        try {
            if (hooks.begin) {
                await hooks.begin();
            }
            await cleanLeftovers();
            const rollback = fileOf('restore-rollback.ndjson.gz');
            await writeArchive(rollback, 'rollback', new Date());

            const infos = new Map<string, CollectionInfo>();
            try {
                await readArchive(file, {
                    collection: async (info) => {
                        const name = `${INTERNAL}new_${staged.size}`;
                        staged.set(info.name, name);
                        infos.set(info.name, info);
                        await createCollection(db, name, info);
                    },
                    documents: async (name, docs) => {
                        await db.collection(staged.get(name)!).insertMany(docs, { ordered: true });
                    },
                    endCollection: async (name) => {
                        await createIndexes(db, staged.get(name)!, infos.get(name)!);
                    }
                });
            } catch (error) {
                if (error instanceof ApiError) {
                    throw error;
                }
                logger.error(`could not prepare database restore: ${messageOf(error)}`);
                throw new ApiError(400, `the database backup could not be restored: ${messageOf(error)}`);
            }

            // leases and locks saved with a backup belong to work that is no longer running
            if (staged.has('jobs')) {
                await db.collection(staged.get('jobs')).updateMany({}, { $set: { leaseUntil: null }, $unset: { leaseOwner: '' } });
            }
            if (staged.has('server_log_state')) {
                await db.collection(staged.get('server_log_state')).updateMany({}, { $set: { lockOwner: null, lockUntil: 0 } });
            }

            const original = (await currentCollections(db))
                .map((collection: any) => collection.name as string)
                .filter((name: string) => !name.startsWith(INTERNAL));
            const names = [...new Set([...original, ...staged.keys()])];
            await writeAtomic(fileOf('restore-journal.json'), { startedAt: new Date().toISOString(), backup: label });
            try {
                for (let i = 0; i < names.length; i++) {
                    const name = names[i];
                    if (original.includes(name)) {
                        await db.collection(name).rename(`${INTERNAL}old_${i}`);
                    }
                    const replacement = staged.get(name);
                    if (replacement) {
                        await db.collection(replacement).rename(name);
                    }
                }
                // removing the journal commits the restore
                await remove(fileOf('restore-journal.json'));
                swapped = true;
            } catch (error) {
                logger.error(`database restore failed; putting the previous database back: ${messageOf(error)}`);
                await recoverInterruptedRestore();
                restoring = true;
                throw error;
            }

            await cleanLeftovers().catch((error) => logger.warn(`could not remove temporary restore data: ${messageOf(error)}`));
            if (hooks.restored) {
                await hooks.restored();
            }
            let signInRequired = true;
            if (token) {
                try {
                    const authenticated = await require('../utils/authenticate').userFromToken({ token, scopes: ['account'] });
                    signInRequired = !authenticated.user;
                } catch {
                    signInRequired = true;
                }
            }
            logger.warn(`REST ${user.email}: restored database from ${label}`);
            await require('./ActivityService').record(user, `Restored database from ${label}`);
            return {
                code: 200,
                message: signInRequired
                    ? 'database restored; sign in with an account from the restored backup'
                    : 'database restored',
                restored: label,
                collections: staged.size,
                signInRequired
            };
        } finally {
            if (!recoveryNeeded) {
                if (!swapped) {
                    for (const name of staged.values()) {
                        await dropCollection(db, name).catch(() => undefined);
                    }
                    await remove(fileOf('restore-rollback.ndjson.gz')).catch(() => undefined);
                }
                restoring = false;
            }
            if (hooks.end) {
                await hooks.end();
            }
        }
    })) as any;
}

export async function restoreBackup(id: unknown, user?: AuthUser | null, token?: string) {
    requireAdmin(user);
    await backupFile(id);
    return exclusive('restore', async () => {
        const file = await backupFile(id);
        return restoreFile(file, id as string, user!, token);
    });
}

export function maxUploadBytes(): number {
    const configured = Number(process.env.POOL_BACKUP_MAX_UPLOAD_MB);
    return (Number.isFinite(configured) && configured > 0 ? configured : 1024) * 1024 * 1024;
}

/** restores an archive sent by the device running the user interface */
export async function restoreUpload(input: Readable, user?: AuthUser | null, token?: string) {
    requireAdmin(user);
    return exclusive('restore', async () => {
        const temp = fileOf(`upload-${crypto.randomUUID()}.tmp`);
        try {
            const limit = maxUploadBytes();
            let size = 0;
            const handle = await fs.promises.open(temp, 'wx', 0o600);
            try {
                for await (const chunk of input) {
                    const data = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
                    size += data.length;
                    if (size > limit) {
                        throw new ApiError(413, `the backup file is larger than ${Math.floor(limit / 1024 / 1024)} MB`);
                    }
                    await handle.writeFile(data);
                }
            } finally {
                await handle.close();
            }
            if (size === 0) {
                throw invalid('the file is empty');
            }
            return await restoreFile(temp, 'uploaded backup', user!, token);
        } finally {
            await remove(temp).catch(() => undefined);
        }
    });
}

/** runs the daily backup when it is due; a backup missed while the server was off runs once */
export async function tick(now = Date.now()): Promise<boolean> {
    if (busy) {
        return false;
    }
    try {
        const initial = await readJson(fileOf('settings.json'));
        const state = await loadState(now);
        if (!initial || initial.nextRunAt !== state.nextRunAt || initial.timeZone !== state.timeZone) {
            // another process may hold the lock; save only under it
            return await exclusive('settings', async () => {
                await saveState(await loadState(now));
                return false;
            }).then(async (saved) => {
                if (!saved && state.scheduled && state.nextRunAt && Date.parse(state.nextRunAt) <= now) {
                    return tick(now);
                }
                return saved;
            });
        }
        if (!state.scheduled || !state.nextRunAt || Date.parse(state.nextRunAt) > now) {
            return false;
        }
        return await exclusive('backup', async () => {
            const current = await loadState(now);
            if (!current.scheduled || !current.nextRunAt || Date.parse(current.nextRunAt) > now) {
                return false;
            }
            // advance first so a failing backup is reported and retried at the next scheduled time
            current.nextRunAt = nextOccurrence(now, current.time, zone()).toISOString();
            await saveState(current);
            try {
                const result = await create('scheduled');
                current.lastError = null;
                await saveState(current);
                logger.info(`created scheduled database backup ${result.backup.id}`);
            } catch (error) {
                current.lastError = `scheduled backup failed: ${messageOf(error)}`;
                await saveState(current).catch(() => undefined);
                logger.error(current.lastError);
            }
            return true;
        });
    } catch (error) {
        if (error instanceof ApiError && error.code === 409) {
            return false;
        }
        throw error;
    }
}

/** recovers an interrupted restore before other services read the database */
export async function initialize(): Promise<void> {
    const journal = await readJson(fileOf('restore-journal.json'));
    if (journal) {
        await exclusive('restore', async () => undefined);
    }
}

export async function start(): Promise<void> {
    await exclusive('settings', async () => {
        await saveState(await loadState());
        await cleanLeftovers();
        const files = await fs.promises.readdir(directory());
        for (const file of files) {
            if (file.endsWith('.tmp') && (file.startsWith('upload-') || file.startsWith('pool-backup-')
                || file.startsWith('restore-') || file.startsWith('settings.json.'))) {
                await remove(fileOf(file));
            }
        }
        await reap((await loadState()).keep);
    });
    stop();
    const configured = Number(process.env.POOL_BACKUP_TICK_MS);
    const interval = Number.isFinite(configured) && configured > 0 ? configured : 15000;
    timer = setInterval(() => {
        tick().catch((error) => logger.error(`scheduled database backup: ${messageOf(error)}`));
    }, interval);
    timer.unref();
    await tick();
}

export function stop(): void {
    if (timer) {
        clearInterval(timer);
        timer = null;
    }
}

/** keeps a factory reset from overlapping a backup or restore; saved backups remain available */
export function aroundFactoryReset<T>(action: () => Promise<T>): Promise<T> {
    return exclusive('reset', action);
}
