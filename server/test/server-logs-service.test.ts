'use strict';
import { describe, it, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';

const DATABASE = 'PoolServiceTest-server-logs';
process.env.MONGODB_URI = `${process.env.TEST_MONGO_HOST || 'mongodb://127.0.0.1:27017'}/${DATABASE}`;
const log4js = require('log4js');
log4js.getLogger().level = 'off';
const { mongoose } = require('../mongoose');
const logs = require('../service/ServerLogService');

const admin: any = { email: 'owner', role: 'admin', hasScope: () => true };
const viewer: any = { email: 'viewer', role: 'viewer', hasScope: () => false };
const operator: any = { email: 'operator', role: 'user', hasScope: () => false };

const messages = (page: any) => page.entries.map((entry: any) => entry.message);
const rejects = (promise: Promise<unknown>, code: number) =>
    assert.rejects(promise, (error: any) => error.code === code);

async function allLogs(query: Record<string, unknown> = {}) {
    const entries: any[] = [];
    let before: string | undefined;
    for (let count = 0; count < 100; count++) {
        const page = await logs.getLogs({ ...query, ...(before ? { before } : {}) }, admin);
        entries.push(...page.entries);
        if (!page.next) {
            return entries;
        }
        before = page.next;
    }
    throw new Error('pagination did not finish');
}

describe('server log service', () => {
    before(async () => {
        await mongoose.connection.asPromise();
    });

    beforeEach(async () => {
        await logs.stopCapture();
        await logs.aroundFactoryReset(() => mongoose.connection.dropDatabase());
    });

    after(async () => {
        await logs.stopCapture();
        await mongoose.connection.dropDatabase();
        await mongoose.disconnect();
    });

    it('captures enabled logger and console messages and preserves console output', async () => {
        const logger = log4js.getLogger();
        const output: string[] = [];
        const originalWrite = process.stdout.write;
        const originalConsole = console.log;
        console.log = (...args: any[]) => { output.push(args.join(' ')); };
        try {
            logs.startCapture();
            logs.startCapture();
            logger.level = 'info';
            process.stdout.write = (() => true) as any;
            logger.info('captured info', 42);
            logger.debug('not enabled');
            logger.error(new Error('broken pump'));
            process.stdout.write = originalWrite;
            console.log('console message');
            await logs.stopCapture();
            console.log('after stopping');
        } finally {
            process.stdout.write = originalWrite;
            await logs.stopCapture();
            logger.level = 'off';
            console.log = originalConsole;
        }
        assert.deepEqual(output, ['console message', 'after stopping']);
        const page = await logs.getLogs({}, admin);
        assert.deepEqual(page.entries.map((entry: any) => entry.level), ['info', 'error', 'info']);
        assert.equal(page.entries[0].message, 'console message');
        assert.match(page.entries[1].message, /broken pump/);
        assert.equal(page.entries[2].message, 'captured info 42');
        assert.ok(!Number.isNaN(Date.parse(page.entries[0].timestamp)));
    });

    it('pages backward in stable batches while new entries arrive', async () => {
        for (let i = 1; i <= 7; i++) {
            logs.record('info', [`entry ${i}`]);
        }
        const first = await logs.getLogs({ limit: 3 }, admin);
        assert.deepEqual(messages(first), ['entry 7', 'entry 6', 'entry 5']);
        assert.ok(first.next);

        logs.record('info', ['entry 8']);
        const second = await logs.getLogs({ limit: 3, before: first.next }, admin);
        assert.deepEqual(messages(second), ['entry 4', 'entry 3', 'entry 2']);
        const third = await logs.getLogs({ limit: 3, before: second.next }, admin);
        assert.deepEqual(messages(third), ['entry 1']);
        assert.equal(third.next, null);
    });

    it('searches literal text without regard to case and combines it with levels', async () => {
        logs.record('info', ['Pump started (filter).*']);
        logs.record('warn', ['PUMP is slow (filter).*']);
        logs.record('error', ['Pump failed (filter).*']);
        logs.record('error', ['Heater failed']);
        logs.record('debug', ['pump details']);

        assert.equal((await logs.getLogs({ search: 'pump' }, admin)).entries.length, 4);
        assert.deepEqual(
            messages(await logs.getLogs({ search: '(FILTER).*', levels: 'warn,error' }, admin)),
            ['Pump failed (filter).*', 'PUMP is slow (filter).*']
        );
        assert.deepEqual(messages(await logs.getLogs({ levels: 'debug' }, admin)), ['pump details']);
        assert.deepEqual(messages(await logs.getLogs({ search: '.*missing' }, admin)), []);
    });

    it('follows new entries in batches using the same filters', async () => {
        const empty = await logs.getLogs({}, admin);
        assert.deepEqual(empty.entries, []);
        assert.equal(empty.next, null);

        logs.record('warn', ['pump one']);
        logs.record('info', ['pump two']);
        logs.record('warn', ['pump three']);
        logs.record('warn', ['heater']);
        logs.record('warn', ['pump four']);

        const first = await logs.getLogs({ after: empty.follow, limit: 2, search: 'pump', levels: 'warn' }, admin);
        assert.deepEqual(messages(first), ['pump three', 'pump one']);
        assert.equal(first.hasMore, true);
        const second = await logs.getLogs({ after: first.follow, limit: 2, search: 'pump', levels: 'warn' }, admin);
        assert.deepEqual(messages(second), ['pump four']);
        assert.equal(second.hasMore, false);
        const third = await logs.getLogs({ after: second.follow }, admin);
        assert.deepEqual(third.entries, []);

        const stale = await logs.getLogs({ after: String(Number(third.follow) + 100) }, admin);
        assert.equal(stale.reset, true);
    });

    it('scans filtered logs in bounded windows in both directions', async () => {
        logs.record('error', ['rare old error']);
        const start = await logs.getLogs({}, admin);
        for (let i = 0; i < 2005; i++) {
            logs.record('info', [`ordinary ${i}`]);
        }
        const first = await logs.getLogs({ search: 'rare' }, admin);
        assert.deepEqual(first.entries, []);
        assert.ok(first.next);
        const second = await logs.getLogs({ search: 'rare', before: first.next }, admin);
        assert.deepEqual(messages(second), ['rare old error']);
        assert.equal(second.next, null);

        logs.record('error', ['rare new error']);
        let cursor = start.follow;
        const found: string[] = [];
        let batches = 0;
        for (;;) {
            const page = await logs.getLogs({ after: cursor, search: 'rare' }, admin);
            found.push(...messages(page));
            cursor = page.follow;
            batches += 1;
            if (!page.hasMore) {
                break;
            }
        }
        assert.deepEqual(found, ['rare new error']);
        assert.ok(batches >= 2);
    });

    it('rotates by size, deletes old logs, and applies changed retention immediately', async () => {
        assert.deepEqual(await logs.getRotation(admin), {
            maxSizeMB: 5, maxFiles: 5,
            minimumSizeMB: 1, maximumSizeMB: 100,
            minimumFiles: 1, maximumFiles: 20
        });
        await logs.updateRotation({ maxSizeMB: 1, maxFiles: 3 }, admin);
        const chunk = 'x'.repeat(15000);
        for (let i = 0; i < 300; i++) {
            logs.record('info', [`${i}:${chunk}`]);
        }
        await logs.flush();

        const db = mongoose.connection.db;
        let state = await db.collection('server_log_state').findOne({ _id: 'state' });
        assert.equal(state.segments.length, 3);
        for (const segment of state.segments) {
            assert.ok(segment.bytes <= 1024 * 1024);
        }
        const retained = await allLogs({ limit: 200 });
        assert.ok(retained.length < 300);
        assert.ok(retained[0].message.startsWith('299:'));
        assert.equal(await db.collection('server_logs').countDocuments(), retained.length);

        const changed = await logs.updateRotation({ maxFiles: 1 }, admin);
        assert.equal(changed.maxSizeMB, 1);
        assert.equal(changed.maxFiles, 1);
        state = await db.collection('server_log_state').findOne({ _id: 'state' });
        assert.equal(state.segments.length, 1);
        assert.ok((await allLogs({ limit: 200 })).length < retained.length);

        // settings are read from the database, so they survive a restart of the service
        assert.equal((await logs.getRotation(admin)).maxFiles, 1);
    });

    it('closes the current log when its size is reduced below what it holds', async () => {
        const chunk = 'y'.repeat(15000);
        for (let i = 0; i < 80; i++) {
            logs.record('info', [chunk]);
        }
        await logs.flush();
        await logs.updateRotation({ maxSizeMB: 1 }, admin);
        logs.record('info', ['new log']);
        await logs.flush();
        const state = await mongoose.connection.db.collection('server_log_state').findOne({ _id: 'state' });
        assert.equal(state.segments.length, 2);
        assert.equal(state.segments[0].closed, true);
    });

    it('truncates very long messages', async () => {
        logs.record('info', ['z'.repeat(20000)]);
        const page = await logs.getLogs({}, admin);
        assert.ok(page.entries[0].message.length < 16100);
        assert.match(page.entries[0].message, /\[truncated\]$/);
    });

    it('recovers a batch interrupted before it was published', async () => {
        logs.record('info', ['recover me']);
        await logs.flush();
        const db = mongoose.connection.db;
        const states = db.collection('server_log_state');
        const state = await states.findOne({ _id: 'state' });
        const doc = await db.collection('server_logs').findOne({ message: 'recover me' });
        await db.collection('server_logs').deleteOne({ _id: doc._id });
        await states.updateOne({ _id: 'state' }, {
            $set: { committed: doc._id - 1, journal: [doc], lockUntil: 0 }
        });
        assert.ok(state.sequence >= doc._id);
        const page = await logs.getLogs({}, admin);
        assert.deepEqual(messages(page), ['recover me']);
        const recovered = await states.findOne({ _id: 'state' });
        assert.equal(recovered.journal, undefined);
    });

    it('discards old logs and restores default rotation after a factory reset', async () => {
        await logs.updateRotation({ maxSizeMB: 2, maxFiles: 2 }, admin);
        logs.record('info', ['before reset']);
        const before = await logs.getLogs({}, admin);
        logs.record('info', ['buffered before reset']);
        await logs.aroundFactoryReset(() => mongoose.connection.dropDatabase());
        logs.record('info', ['after reset']);
        const afterReset = await logs.getLogs({}, admin);
        assert.deepEqual(messages(afterReset), ['after reset']);
        assert.ok(Number(afterReset.entries[0].id) > Number(before.follow));
        assert.equal((await logs.getRotation(admin)).maxSizeMB, 5);
    });

    it('refuses every operation to anyone who is not an administrator', async () => {
        for (const user of [viewer, operator]) {
            await rejects(logs.getLogs({}, user), 403);
            await rejects(logs.getRotation(user), 403);
            await rejects(logs.updateRotation({ maxFiles: 2 }, user), 403);
        }
        await rejects(logs.getLogs({}, null), 401);
        await rejects(logs.getRotation(null), 401);
        await rejects(logs.updateRotation({ maxFiles: 2 }, null), 401);
    });

    it('rejects invalid queries and rotation settings', async () => {
        for (const query of [
            { limit: 0 }, { limit: 201 }, { limit: '1.5' }, { limit: ['2'] },
            { before: 'bad' }, { after: '-1' }, { before: '1', after: '2' },
            { levels: 'loud' }, { levels: ['info'] },
            { search: ['a'] }, { search: 'a'.repeat(501) }
        ]) {
            await rejects(logs.getLogs(query, admin), 400);
        }
        for (const change of [
            null, [], {}, { maxSizeMB: 0 }, { maxSizeMB: 101 }, { maxSizeMB: 1.5 },
            { maxFiles: 0 }, { maxFiles: 21 }, { maxFiles: '2' }, { other: 1 }
        ]) {
            await rejects(logs.updateRotation(change, admin), 400);
        }
    });
});
