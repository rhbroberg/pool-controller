'use strict';
// The server's own log, kept in MongoDB (the persistent store in Docker) in rotated segments.
// Everything still goes to the console as before.

import crypto from 'node:crypto';
import util from 'node:util';
import type { AuthUser } from '../types/domain';
import { ApiError } from '../utils/writer';

const { mongoose } = require('../mongoose');

export const LEVELS = ['trace', 'debug', 'info', 'warn', 'error', 'fatal'] as const;
export type LogLevel = typeof LEVELS[number];

export type LogRotation = {
    /** rotate when the current segment would grow beyond this many megabytes */
    maxSizeMB: number;
    /** segments kept, including the current one */
    maxFiles: number;
};

type Segment = {
    first: number;
    last: number;
    bytes: number;
    closed?: boolean;
};

type State = {
    _id: string;
    sequence: number;
    committed: number;
    deletedThrough: number;
    segments: Segment[];
    rotation: LogRotation;
    journal?: StoredLog[];
    lockOwner?: string | null;
    lockUntil?: number;
};

type Pending = {
    timestamp: Date;
    level: LogLevel;
    message: string;
};

const DEFAULT_ROTATION: LogRotation = { maxSizeMB: 5, maxFiles: 5 };
const LIMITS = {
    minimumSizeMB: 1,
    maximumSizeMB: 100,
    minimumFiles: 1,
    maximumFiles: 20
};
const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;
const MAX_PENDING = 5000;
const BATCH_SIZE = 500;
const MAX_MESSAGE = 16000;
const FLUSH_MS = 1000;
const LOCK_MS = 30000;
const SCAN_LIMIT = 2000;

let pending: Pending[] = [];
let dropped = 0;
let timer: NodeJS.Timeout | null = null;
let capturing = false;
let paused = false;
let lastSequence = 0;
let reportedFailure = false;
let restoreHooks: Array<() => void> = [];
let chain: Promise<unknown> = Promise.resolve();

const badRequest = (message: string) => new ApiError(400, message);

export function requireAdmin(user?: AuthUser | null): void {
    if (!user) {
        throw new ApiError(401, 'sign in to do that');
    }
    if (user.role !== 'admin') {
        throw new ApiError(403, 'only an administrator can view or manage server logs');
    }
}

function serial<T>(action: () => Promise<T>): Promise<T> {
    const result = chain.then(action, action);
    chain = result.catch(() => undefined);
    return result;
}

function collections() {
    if (mongoose.connection.readyState !== 1 || !mongoose.connection.db) {
        throw new ApiError(503, 'the server log database is unavailable');
    }
    const db = mongoose.connection.db;
    return {
        logs: db.collection('server_logs'),
        states: db.collection('server_log_state')
    };
}

function initialState(): State {
    // time-based starts keep cursors from before a factory reset older than new entries
    const start = Math.max(lastSequence, Date.now() * 1000);
    return {
        _id: 'state',
        sequence: start,
        committed: start,
        deletedThrough: start,
        segments: [],
        rotation: { ...DEFAULT_ROTATION }
    };
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** serializes writers across the REST process and a separate jobs process */
async function locked<T>(action: (state: State) => Promise<T>): Promise<T> {
    const { states } = collections();
    const owner = crypto.randomUUID();
    const deadline = Date.now() + 10000;
    let state: State | null = null;
    while (!state) {
        const now = Date.now();
        state = await states.findOneAndUpdate(
            { _id: 'state', $or: [{ lockUntil: { $exists: false } }, { lockUntil: { $lte: now } }] },
            { $set: { lockOwner: owner, lockUntil: now + LOCK_MS } },
            { returnDocument: 'after' }
        );
        if (state) {
            break;
        }
        const existing = await states.findOne({ _id: 'state' });
        if (!existing) {
            try {
                await states.insertOne(initialState());
            } catch (error: any) {
                if (error?.code !== 11000) {
                    throw error;
                }
            }
            continue;
        }
        if (Date.now() >= deadline) {
            throw new ApiError(503, 'the server log is busy; try again');
        }
        await sleep(20);
    }

    try {
        // a previous writer stopped between reserving ids and publishing them
        await recover(state);
        return await action(state);
    } finally {
        await states.updateOne(
            { _id: 'state', lockOwner: owner },
            { $set: { lockOwner: null, lockUntil: 0 } }
        ).catch(() => undefined);
    }
}

function normalizeLevel(level: any): LogLevel {
    const text = String(level?.levelStr || level || 'info').toLowerCase();
    if ((LEVELS as readonly string[]).includes(text)) {
        return text as LogLevel;
    }
    return 'info';
}

function schedule(delay = FLUSH_MS) {
    if (timer || !capturing || paused) {
        return;
    }
    timer = setTimeout(() => {
        timer = null;
        flush().catch(() => undefined);
    }, delay);
    timer.unref?.();
}

export function record(level: any, data: any[]): void {
    try {
        let message = util.format(...data);
        // eslint-disable-next-line no-control-regex
        message = message.replace(/\u001b\[[0-9;]*m/g, '');
        if (message.length > MAX_MESSAGE) {
            message = `${message.slice(0, MAX_MESSAGE)}… [truncated]`;
        }
        pending.push({ timestamp: new Date(), level: normalizeLevel(level), message });
        if (pending.length > MAX_PENDING) {
            pending.shift();
            dropped += 1;
        }
        schedule();
    } catch {
        // logging must never interrupt the controller
    }
}

/** keeps a copy of every enabled log4js message and console message */
export function startCapture(): void {
    if (capturing) {
        return;
    }
    capturing = true;
    const Logger = require('log4js/lib/logger');
    const original = Logger.prototype._log;
    Logger.prototype._log = function (level: any, data: any[]) {
        record(level, data);
        return original.call(this, level, data);
    };
    restoreHooks.push(() => {
        Logger.prototype._log = original;
    });
    const consoleLevels: Array<[keyof Console, LogLevel]> = [
        ['log', 'info'],
        ['info', 'info'],
        ['warn', 'warn'],
        ['error', 'error'],
        ['debug', 'debug']
    ];
    for (const [method, level] of consoleLevels) {
        const previous = (console as any)[method];
        (console as any)[method] = function (...args: any[]) {
            record(level, args);
            return previous.apply(console, args);
        };
        restoreHooks.push(() => {
            (console as any)[method] = previous;
        });
    }
}

export async function stopCapture(): Promise<void> {
    try {
        await flush();
    } finally {
        capturing = false;
        if (timer) {
            clearTimeout(timer);
            timer = null;
        }
        restoreHooks.reverse().forEach((restore) => restore());
        restoreHooks = [];
    }
}

function trim(state: State): void {
    while (state.segments.length > state.rotation.maxFiles) {
        const removed = state.segments.shift()!;
        state.deletedThrough = Math.max(state.deletedThrough, removed.last);
    }
}

async function save(state: State): Promise<void> {
    const { states, logs } = collections();
    const owner = state.lockOwner;
    const update: Record<string, any> = {
        sequence: state.sequence,
        deletedThrough: state.deletedThrough,
        segments: state.segments,
        rotation: state.rotation
    };
    if (state.journal) {
        update.journal = state.journal;
    }
    const result = await states.updateOne({ _id: 'state', lockOwner: owner }, { $set: update });
    if (result.matchedCount === 0) {
        throw new ApiError(503, 'the server log changed while writing; try again');
    }
    await logs.deleteMany({ _id: { $lte: state.deletedThrough } });
}

async function publish(state: State): Promise<void> {
    const { states } = collections();
    await states.updateOne(
        { _id: 'state', lockOwner: state.lockOwner },
        { $set: { committed: state.sequence }, $unset: { journal: '' } }
    );
    state.committed = state.sequence;
    delete state.journal;
}

type StoredLog = {
    _id: number;
    timestamp: Date;
    level: LogLevel;
    message: string;
};

async function insertStored(state: State, docs: StoredLog[], recover = false): Promise<void> {
    const { logs } = collections();
    const kept = docs.filter((doc) => doc._id > state.deletedThrough);
    if (kept.length === 0) {
        return;
    }
    if (recover) {
        await logs.bulkWrite(kept.map((doc) => ({
            updateOne: { filter: { _id: doc._id }, update: { $setOnInsert: doc }, upsert: true }
        })), { ordered: true });
    } else {
        await logs.insertMany(kept, { ordered: true });
    }
}

async function recover(state: State): Promise<void> {
    if (state.committed === state.sequence && !state.journal) {
        return;
    }
    const { states, logs } = collections();
    await logs.deleteMany({ _id: { $lte: state.deletedThrough } });
    if (state.journal) {
        await insertStored(state, state.journal, true);
    }
    await states.updateOne(
        { _id: 'state', lockOwner: state.lockOwner },
        { $set: { committed: state.sequence }, $unset: { journal: '' } }
    );
    state.committed = state.sequence;
    delete state.journal;
}

async function writeBatch(batch: Pending[]): Promise<void> {
    await locked(async (state) => {
        const { states } = collections();
        const maxBytes = state.rotation.maxSizeMB * 1024 * 1024;
        const docs: StoredLog[] = [];
        for (const entry of batch) {
            const bytes = Buffer.byteLength(entry.message, 'utf8') + 100;
            state.sequence = Math.max(state.sequence, lastSequence) + 1;
            lastSequence = state.sequence;
            let current = state.segments[state.segments.length - 1];
            if (!current || current.closed || (current.bytes > 0 && current.bytes + bytes > maxBytes)) {
                current = { first: state.sequence, last: state.sequence, bytes: 0 };
                state.segments.push(current);
            }
            current.last = state.sequence;
            current.bytes += bytes;
            docs.push({
                _id: state.sequence,
                timestamp: entry.timestamp,
                level: entry.level,
                message: entry.message
            });
            trim(state);
        }
        // the journal lets a later writer finish this batch if the process or database stops
        state.journal = docs.filter((doc) => doc._id > state.deletedThrough);
        try {
            await save(state);
        } catch (error) {
            // determine below whether the reservation reached the database
            const actual: State | null = await states.findOne({ _id: 'state' }).catch(() => null);
            if (actual && actual.sequence >= state.sequence && actual.journal) {
                throw new ReservedWriteError(error);
            }
            throw error;
        }
        try {
            await insertStored(state, state.journal);
            await publish(state);
        } catch (error) {
            throw new ReservedWriteError(error);
        }
    });
}

class ReservedWriteError extends Error {
    constructor(cause: unknown) {
        super(cause instanceof Error ? cause.message : String(cause));
    }
}

async function flushPending(): Promise<void> {
    if (paused) {
        return;
    }
    if (dropped > 0) {
        pending.unshift({
            timestamp: new Date(),
            level: 'warn',
            message: `server log dropped ${dropped} entries while storage was unavailable or too slow`
        });
        dropped = 0;
    }
    while (pending.length > 0) {
        let count = 0;
        let bytes = 0;
        while (count < pending.length && count < BATCH_SIZE) {
            const size = Buffer.byteLength(pending[count].message, 'utf8') + 200;
            if (count > 0 && bytes + size > 1024 * 1024) {
                break;
            }
            bytes += size;
            count += 1;
        }
        const batch = pending.splice(0, count);
        try {
            await writeBatch(batch);
            reportedFailure = false;
        } catch (error) {
            if (!(error instanceof ReservedWriteError)) {
                pending = batch.concat(pending);
                if (pending.length > MAX_PENDING) {
                    dropped += pending.length - MAX_PENDING;
                    pending = pending.slice(pending.length - MAX_PENDING);
                }
            }
            if (!reportedFailure) {
                reportedFailure = true;
                process.stderr.write(`could not store server logs: ${error instanceof Error ? error.message : String(error)}\n`);
            }
            schedule(5000);
            throw error;
        }
    }
}

/** stores everything logged so far */
export function flush(): Promise<void> {
    if (timer) {
        clearTimeout(timer);
        timer = null;
    }
    return serial(flushPending);
}

async function currentState(): Promise<State> {
    const { states } = collections();
    let state: State | null = await states.findOne({ _id: 'state' });
    if (state && (state.committed !== state.sequence || state.journal) && (!state.lockUntil || state.lockUntil <= Date.now())) {
        await serial(() => locked(async () => undefined));
        state = await states.findOne({ _id: 'state' });
    }
    if (!state) {
        await serial(() => locked(async () => undefined));
        state = await states.findOne({ _id: 'state' });
    }
    if (!state) {
        throw new ApiError(503, 'the server log is unavailable; try again');
    }
    return state;
}

function cursorOf(value: unknown, name: string): number | undefined {
    if (value === undefined) {
        return undefined;
    }
    if (typeof value !== 'string' || !/^\d{1,16}$/.test(value) || !Number.isSafeInteger(Number(value))) {
        throw badRequest(`${name} is not a cursor this server returned`);
    }
    return Number(value);
}

function levelsOf(value: unknown): LogLevel[] {
    if (value === undefined || value === '') {
        return [];
    }
    if (typeof value !== 'string') {
        throw badRequest(`levels must be a comma-separated list of ${LEVELS.join(', ')}`);
    }
    const levels = value.split(',').map((level) => level.trim().toLowerCase());
    const unknown = levels.filter((level) => !(LEVELS as readonly string[]).includes(level));
    if (unknown.length > 0) {
        throw badRequest(`unknown log level: ${unknown.join(', ')}; use ${LEVELS.join(', ')}`);
    }
    return [...new Set(levels)] as LogLevel[];
}

const escapeRegex = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const entryOf = (doc: StoredLog) => ({
    id: String(doc._id),
    timestamp: new Date(doc.timestamp).toISOString(),
    level: doc.level,
    message: doc.message
});

export type LogQuery = {
    limit?: unknown;
    before?: unknown;
    after?: unknown;
    search?: unknown;
    levels?: unknown;
};

/**
 * one batch of server logs, newest first. before goes back in time; after returns the next
 * entries written since that cursor, for following the log.
 */
export async function getLogs(query: LogQuery, user?: AuthUser | null) {
    requireAdmin(user);
    let limit = DEFAULT_LIMIT;
    if (query.limit !== undefined) {
        const raw = query.limit;
        if ((typeof raw !== 'string' && typeof raw !== 'number') || !/^\d+$/.test(String(raw))) {
            throw badRequest(`limit must be from 1 to ${MAX_LIMIT}`);
        }
        limit = Number(raw);
        if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
            throw badRequest(`limit must be from 1 to ${MAX_LIMIT}`);
        }
    }
    const before = cursorOf(query.before, 'before');
    const after = cursorOf(query.after, 'after');
    if (before !== undefined && after !== undefined) {
        throw badRequest('use either before or after, not both');
    }
    if (query.search !== undefined && (typeof query.search !== 'string' || query.search.length > 500)) {
        throw badRequest('search must be text of at most 500 characters');
    }
    const search = (query.search as string | undefined) || '';
    const levels = levelsOf(query.levels);

    await flush().catch(() => undefined);
    const state = await currentState();
    const { logs } = collections();

    const forward = after !== undefined;
    const reset = forward && after! > state.committed;
    const filters: Record<string, any> = {};
    if (levels.length > 0) {
        filters.level = { $in: levels };
    }
    if (search) {
        filters.message = { $regex: escapeRegex(search), $options: 'i' };
    }

    // each request examines a bounded window, so a rare search doesn't scan every retained log
    let lower = state.deletedThrough + 1;
    let upper = state.committed;
    if (before !== undefined) {
        upper = Math.min(upper, before - 1);
    }
    if (forward) {
        lower = Math.max(lower, after! + 1);
    }

    const direction = forward ? 1 : -1;
    const found: StoredLog[] = [];
    let boundary: number | undefined;
    let more = false;

    if (!reset && lower <= upper) {
        const range = { $gte: lower, $lte: upper };
        const hasFilters = levels.length > 0 || search !== '';
        if (hasFilters) {
            // find where this request's scan window ends
            const edge: any[] = await logs.find({ _id: range })
                .sort({ _id: direction })
                .skip(SCAN_LIMIT - 1)
                .limit(1)
                .project({ _id: 1 })
                .toArray();
            if (edge.length > 0) {
                boundary = edge[0]._id;
            }
        }
        const window = { ...range };
        if (boundary !== undefined) {
            if (forward) {
                window.$lte = boundary;
            } else {
                window.$gte = boundary;
            }
        }
        const docs: StoredLog[] = await logs.find({ ...filters, _id: window })
            .sort({ _id: direction })
            .limit(limit + 1)
            .toArray();
        found.push(...docs.slice(0, limit));

        if (docs.length > limit) {
            more = true;
            boundary = found[found.length - 1]._id;
        } else if (boundary !== undefined) {
            const beyond = forward
                ? { $gt: boundary, $lte: upper }
                : { $gte: lower, $lt: boundary };
            more = Boolean(await logs.findOne({ _id: beyond }, { projection: { _id: 1 } }));
        }
    }

    let next: string | null = null;
    let follow = state.committed;
    if (forward) {
        if (!reset && more && boundary !== undefined) {
            follow = boundary;
        }
    } else if (more && boundary !== undefined) {
        next = String(boundary);
    }

    const entries = (forward ? found.reverse() : found).map(entryOf);
    return {
        entries,
        next,
        follow: String(follow),
        hasMore: forward ? more : false,
        reset
    };
}

function rotationOf(state: State | null) {
    const rotation = state?.rotation || DEFAULT_ROTATION;
    return {
        maxSizeMB: rotation.maxSizeMB,
        maxFiles: rotation.maxFiles,
        ...LIMITS
    };
}

export async function getRotation(user?: AuthUser | null) {
    requireAdmin(user);
    return rotationOf(await currentState());
}

export async function updateRotation(changes: any, user?: AuthUser | null) {
    requireAdmin(user);
    if (!changes || typeof changes !== 'object' || Array.isArray(changes)) {
        throw badRequest('give maxSizeMB or maxFiles to change');
    }
    const keys = Object.keys(changes);
    if (keys.length === 0) {
        throw badRequest('give maxSizeMB or maxFiles to change');
    }
    const unknown = keys.filter((key) => key !== 'maxSizeMB' && key !== 'maxFiles');
    if (unknown.length > 0) {
        throw badRequest(`unknown log rotation setting: ${unknown.join(', ')}`);
    }
    if ('maxSizeMB' in changes) {
        const size = changes.maxSizeMB;
        if (!Number.isInteger(size) || size < LIMITS.minimumSizeMB || size > LIMITS.maximumSizeMB) {
            throw badRequest(`maxSizeMB must be a whole number from ${LIMITS.minimumSizeMB} to ${LIMITS.maximumSizeMB}`);
        }
    }
    if ('maxFiles' in changes) {
        const files = changes.maxFiles;
        if (!Number.isInteger(files) || files < LIMITS.minimumFiles || files > LIMITS.maximumFiles) {
            throw badRequest(`maxFiles must be a whole number from ${LIMITS.minimumFiles} to ${LIMITS.maximumFiles}`);
        }
    }

    await flush().catch(() => undefined);
    const result = await serial(() => locked(async (state) => {
        state.rotation = {
            maxSizeMB: 'maxSizeMB' in changes ? changes.maxSizeMB : state.rotation.maxSizeMB,
            maxFiles: 'maxFiles' in changes ? changes.maxFiles : state.rotation.maxFiles
        };
        const current = state.segments[state.segments.length - 1];
        if (current && current.bytes >= state.rotation.maxSizeMB * 1024 * 1024) {
            current.closed = true;
        }
        trim(state);
        await save(state);
        return rotationOf(state);
    }));
    require('log4js').getLogger().info(
        `REST ${user!.email}: server logs rotate at ${result.maxSizeMB} MB, keeping ${result.maxFiles} log files`
    );
    return result;
}

/** holds log writes while the database is restored, keeping new messages for afterwards */
export async function aroundRestore<T>(action: () => Promise<T>): Promise<T> {
    await flush().catch(() => undefined);
    return serial(async () => {
        paused = true;
        if (timer) {
            clearTimeout(timer);
            timer = null;
        }
        try {
            return await action();
        } finally {
            paused = false;
            if (pending.length > 0) {
                schedule();
            }
        }
    });
}

/** discards buffered logs around a factory reset, which drops the database */
export function aroundFactoryReset<T>(action: () => Promise<T>): Promise<T> {
    return serial(async () => {
        paused = true;
        pending = [];
        dropped = 0;
        if (timer) {
            clearTimeout(timer);
            timer = null;
        }
        try {
            return await action();
        } finally {
            pending = [];
            dropped = 0;
            paused = false;
        }
    });
}
