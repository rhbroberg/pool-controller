'use strict';
import { describe, it, before, beforeEach, after, mock } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { Readable } from 'node:stream';
import { Binary, Long, ObjectId, Decimal128, serialize } from 'bson';

const DATABASE = 'PoolServiceTest-database-backups';
process.env.MONGODB_URI = `${process.env.TEST_MONGO_HOST || 'mongodb://127.0.0.1:27017'}/${DATABASE}`;
process.env.NODE_ENV = 'test';
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pool-backup-service-'));
process.env.POOL_BACKUP_DIR = path.join(root, 'backups');
const dir = process.env.POOL_BACKUP_DIR;
const log4js = require('log4js');
log4js.getLogger().level = 'off';
const { mongoose } = require('../mongoose');
const backups = require('../service/DatabaseBackupService');
const settings = require('../service/SettingsService');
const logs = require('../service/ServerLogService');

const admin: any = { email: 'owner', role: 'admin', hasScope: () => true };
const viewer: any = { email: 'viewer', role: 'viewer', hasScope: () => false };
const operator: any = { role: 'user', email: 'operator', hasScope: () => false };
const db = () => mongoose.connection.db;

const rejects = (promise: Promise<unknown>, code: number) =>
    assert.rejects(promise, (error: any) => {
        assert.equal(error.code, code, String(error && (error.stack || error.message)));
        return true;
    });

function records(id: string): any[] {
    return zlib.gunzipSync(fs.readFileSync(path.join(dir, id))).toString('utf8').trim().split('\n').map((line) => JSON.parse(line));
}

function archive(lines: any[], checksum = true): Buffer {
    const body = lines.map((line) => JSON.stringify(line) + '\n').join('');
    if (!checksum) return zlib.gzipSync(body);
    const collections = lines.filter((line) => line.collection !== undefined).length;
    const documents = lines.filter((line) => line.data !== undefined).length;
    const end = { end: true, collections, documents, sha256: crypto.createHash('sha256').update(body).digest('hex') };
    return zlib.gzipSync(body + JSON.stringify(end) + '\n');
}

const encoded = (doc: Record<string, unknown>) => ({ data: Buffer.from(serialize(doc)).toString('base64') });

describe('database backup service', () => {
    before(async () => {
        await mongoose.connection.asPromise();
    });

    beforeEach(async () => {
        mock.restoreAll();
        backups.stop();
        backups.registerRestoreHooks({});
        await logs.stopCapture();
        fs.rmSync(dir, { recursive: true, force: true });
        await mongoose.connection.dropDatabase();
        await db().collection('users').insertOne({ email: 'owner', role: 'admin' });
        await db().collection('settings').insertOne({ _id: 'server', timeZone: 'America/New_York' });
        await settings.load();
    });

    after(async () => {
        mock.restoreAll();
        backups.stop();
        await logs.stopCapture();
        await mongoose.connection.dropDatabase();
        await mongoose.disconnect();
        fs.rmSync(root, { recursive: true, force: true });
    });

    it('requires an administrator for every operation', async () => {
        const { backup } = await backups.backupNow(admin);
        for (const [user, code] of [[undefined, 401], [viewer, 403], [operator, 403]] as const) {
            await rejects(backups.getStatus(user), code);
            await rejects(backups.backupNow(user), code);
            await rejects(backups.updateSettings({ keep: 1 }, user), code);
            await rejects(backups.openBackup(backup.id, user), code);
            await rejects(backups.restoreBackup(backup.id, user), code);
            await rejects(backups.restoreUpload(Readable.from([Buffer.from('x')]), user), code);
        }
        assert.equal((await backups.getStatus(admin)).backups.length, 1);
    });

    it('preserves BSON types, indexes and empty collections, and replaces the whole database', async () => {
        const doc = {
            _id: new ObjectId(),
            date: new Date('2025-05-06T07:08:09.123Z'),
            binary: new Binary(Buffer.from([0, 1, 2, 255])),
            long: Long.fromString('9007199254740993'),
            decimal: Decimal128.fromString('12.340'),
            nested: { list: [1, 'two', null, false] }
        };
        await db().collection('events').insertOne(doc);
        await db().collection('events').createIndex({ date: 1 }, { name: 'event_date', unique: true });
        await db().createCollection('empty');
        const many = Array.from({ length: 1200 }, (_, i) => ({ _id: i, value: `row ${i}` }));
        await db().collection('rollups').insertMany(many);
        const original = await db().collection('events').findOne({ _id: doc._id }, { raw: true });

        const { backup } = await backups.backupNow(admin);
        assert.equal(fs.statSync(path.join(dir, backup.id)).mode & 0o777, 0o600);

        await db().collection('events').drop();
        await db().collection('rollups').deleteMany({});
        await db().collection('extra').insertOne({ value: 'remove me' });

        let restored = 0;
        let ended = 0;
        backups.registerRestoreHooks({
            begin: async () => { assert.equal(backups.isRestoring(), true); },
            restored: async () => { restored++; },
            end: async () => { ended++; }
        });
        const result = await backups.restoreBackup(backup.id, admin);
        assert.equal(result.restored, backup.id);
        assert.equal(restored, 1);
        assert.equal(ended, 1);
        assert.equal(backups.isRestoring(), false);

        const actual = await db().collection('events').findOne({ _id: doc._id }, { raw: true });
        assert.deepEqual(Buffer.from(actual), Buffer.from(original));
        assert.equal(await db().collection('rollups').countDocuments({}), 1200);
        const names = (await db().listCollections().toArray()).map((c: any) => c.name);
        assert.ok(names.includes('empty'));
        assert.ok(!names.includes('extra'));
        assert.ok(!names.some((name: string) => name.startsWith('__pool_restore_')));
        const indexes = await db().collection('events').indexes();
        assert.ok(indexes.some((index: any) => index.name === 'event_date' && index.unique));
    });

    it('keeps the newest backups and never removes unrelated files', async () => {
        await backups.updateSettings({ keep: 3 }, admin);
        fs.writeFileSync(path.join(dir, 'notes.txt'), 'keep');
        const ids: string[] = [];
        for (let i = 0; i < 5; i++) {
            const result = await backups.backupNow(admin);
            ids.push(result.backup.id);
            assert.equal(result.removed.length, i >= 3 ? 1 : 0);
        }
        assert.deepEqual((await backups.getStatus(admin)).backups.map((b: any) => b.id), ids.slice(2).reverse());
        const reduced = await backups.updateSettings({ keep: 1 }, admin);
        assert.deepEqual(reduced.backups.map((b: any) => b.id), [ids[4]]);
        assert.equal(fs.readFileSync(path.join(dir, 'notes.txt'), 'utf8'), 'keep');
    });

    it('retains existing backups when creating a new backup fails', async () => {
        await backups.updateSettings({ keep: 1 }, admin);
        const { backup } = await backups.backupNow(admin);
        await db().createCollection('a_view', { viewOn: 'users', pipeline: [] });
        await assert.rejects(backups.backupNow(admin), /unsupported collection type/);
        assert.deepEqual((await backups.getStatus(admin)).backups.map((b: any) => b.id), [backup.id]);
        assert.deepEqual(fs.readdirSync(dir).filter((name) => name.endsWith('.tmp')), []);
    });

    it('rejects invalid archives before changing the database', async () => {
        const { backup } = await backups.backupNow(admin);
        const original = records(backup.id);
        const body = original.slice(0, -1);
        const header = body[0];
        const cases: Buffer[] = [
            Buffer.alloc(0),
            Buffer.from('hello'),
            archive([{ format: 'other', version: 1 }]),
            archive(body, false),
            archive([...body.slice(0, -1)]),
            archive([header]),
            archive([header, { collection: 'system.users', options: {}, indexes: [] }, { endCollection: 'system.users', count: 0 }]),
            archive([header, { collection: 'users', options: {}, indexes: [] }, { data: 'AAAA' }, { endCollection: 'users', count: 1 }]),
            archive([...body, { unexpected: true }]),
            Buffer.concat([fs.readFileSync(path.join(dir, backup.id)).subarray(0, 20)])
        ];
        const tampered = original.map((line) => ({ ...line }));
        tampered[tampered.length - 1].sha256 = '0'.repeat(64);
        cases.push(archive(tampered, false));

        await db().collection('marker').insertOne({ value: 1 });
        for (const data of cases) {
            await rejects(backups.restoreUpload(Readable.from(data.length ? [data] : []), admin), 400);
            assert.ok(await db().collection('marker').findOne({ value: 1 }));
        }
        assert.deepEqual(fs.readdirSync(dir).filter((name) => name.endsWith('.tmp')), []);
    });

    it('leaves the database unchanged when staged data violates an index', async () => {
        const data = archive([
            { format: 'pool-controller-backup', version: 1 },
            { collection: 'users', options: {}, indexes: [{ key: { email: 1 }, name: 'email', unique: true }] },
            encoded({ _id: 1, email: 'same', role: 'admin' }),
            encoded({ _id: 2, email: 'same', role: 'admin' }),
            { endCollection: 'users', count: 2 }
        ]);
        await rejects(backups.restoreUpload(Readable.from([data]), admin), 400);
        assert.equal((await db().collection('users').findOne({})).email, 'owner');
        const names = (await db().listCollections().toArray()).map((c: any) => c.name);
        assert.ok(!names.some((name: string) => name.startsWith('__pool_restore_')));
    });

    it('rolls back when swapping collections fails', async () => {
        await db().collection('events').insertOne({ value: 'saved' });
        const { backup } = await backups.backupNow(admin);
        await db().collection('events').updateMany({}, { $set: { value: 'current' } });

        const proto = Object.getPrototypeOf(db().collection('events'));
        const rename = proto.rename;
        let failed = false;
        mock.method(proto, 'rename', async function (this: any, ...args: any[]) {
            if (!failed && this.collectionName.startsWith('__pool_restore_new_')) {
                failed = true;
                throw new Error('simulated rename failure');
            }
            return rename.apply(this, args);
        });
        await assert.rejects(backups.restoreBackup(backup.id, admin), /simulated rename failure/);
        mock.restoreAll();
        assert.equal((await db().collection('events').findOne({})).value, 'current');
        assert.equal(await db().collection('users').countDocuments({}), 1);
        assert.equal(fs.existsSync(path.join(dir, 'restore-journal.json')), false);
        assert.equal(backups.isRestoring(), false);
    });

    it('recovers an interrupted restore at startup', async () => {
        await db().collection('events').insertOne({ value: 'before interruption' });
        const { backup } = await backups.backupNow(admin);
        fs.copyFileSync(path.join(dir, backup.id), path.join(dir, 'restore-rollback.ndjson.gz'));
        fs.writeFileSync(path.join(dir, 'restore-journal.json'), JSON.stringify({ backup: backup.id }));
        await db().collection('events').drop();
        await db().collection('__pool_restore_new_0').insertOne({ value: 'partial' });

        await backups.initialize();
        assert.equal((await db().collection('events').findOne({})).value, 'before interruption');
        assert.equal(fs.existsSync(path.join(dir, 'restore-journal.json')), false);
        assert.equal(fs.existsSync(path.join(dir, 'restore-rollback.ndjson.gz')), false);
    });

    it('refuses concurrent maintenance operations and oversized uploads', async () => {
        const { backup } = await backups.backupNow(admin);
        let release!: () => void;
        let entered!: () => void;
        const waiting = new Promise<void>((resolve) => { release = resolve; });
        const started = new Promise<void>((resolve) => { entered = resolve; });
        backups.registerRestoreHooks({ begin: async () => { entered(); await waiting; } });
        const restoring = backups.restoreBackup(backup.id, admin);
        await started;
        try {
            await rejects(backups.backupNow(admin), 409);
            await rejects(backups.updateSettings({ keep: 2 }, admin), 409);
            await rejects(backups.aroundFactoryReset(async () => undefined), 409);
            assert.equal((await backups.getStatus(admin)).running, 'restore');
        } finally {
            release();
            await restoring;
        }

        process.env.POOL_BACKUP_MAX_UPLOAD_MB = '0.00001';
        try {
            await rejects(backups.restoreUpload(Readable.from([Buffer.alloc(100)]), admin), 413);
        } finally {
            delete process.env.POOL_BACKUP_MAX_UPLOAD_MB;
        }
    });

    it('refuses paths and symbolic links in place of backups', async () => {
        await rejects(backups.openBackup('../../etc/passwd', admin), 400);
        await rejects(backups.openBackup('settings.json', admin), 400);
        const id = 'pool-backup-20260101T040000000Z-manual-12345678.ndjson.gz';
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(root, 'outside'), 'outside');
        fs.symlinkSync(path.join(root, 'outside'), path.join(dir, id));
        await rejects(backups.openBackup(id, admin), 404);
        assert.deepEqual((await backups.getStatus(admin)).backups, []);
    });

    it('calculates daily times in the local time zone across daylight saving changes', () => {
        const tz = 'America/New_York';
        assert.equal(backups.nextOccurrence(Date.parse('2026-01-10T08:59:00Z'), '04:00', tz).toISOString(), '2026-01-10T09:00:00.000Z');
        assert.equal(backups.nextOccurrence(Date.parse('2026-01-10T09:00:00Z'), '04:00', tz).toISOString(), '2026-01-11T09:00:00.000Z');
        assert.equal(backups.nextOccurrence(Date.parse('2026-03-07T09:00:00Z'), '04:00', tz).toISOString(), '2026-03-08T08:00:00.000Z');
        assert.equal(backups.nextOccurrence(Date.parse('2026-10-31T08:00:00Z'), '04:00', tz).toISOString(), '2026-11-01T09:00:00.000Z');
        // 02:30 does not exist on the spring-forward day
        assert.equal(backups.nextOccurrence(Date.parse('2026-03-08T05:00:00Z'), '02:30', tz).toISOString(), '2026-03-08T07:30:00.000Z');
        // 01:30 occurs twice on the fall-back day; only the first is used
        const first = backups.nextOccurrence(Date.parse('2026-11-01T04:00:00Z'), '01:30', tz);
        assert.equal(first.toISOString(), '2026-11-01T05:30:00.000Z');
        assert.equal(backups.nextOccurrence(first.getTime(), '01:30', tz).toISOString(), '2026-11-02T06:30:00.000Z');
        assert.equal(backups.nextOccurrence(Date.parse('2026-01-10T00:00:00Z'), '04:00', 'Asia/Tokyo').toISOString(), '2026-01-10T19:00:00.000Z');
    });

    it('runs scheduled backups once, catches up after downtime and applies retention', async () => {
        await backups.start();
        backups.stop();
        let state = await backups.getStatus(admin);
        assert.equal(state.backups.length, 0);
        assert.equal(state.settings.timeZone, 'America/New_York');

        const due = Date.parse(state.nextRunAt);
        assert.equal(await backups.tick(due - 1), false);
        assert.equal(await backups.tick(due), true);
        assert.equal(await backups.tick(due), false);
        state = await backups.getStatus(admin);
        assert.equal(state.backups.length, 1);
        assert.equal(state.backups[0].kind, 'scheduled');

        await backups.updateSettings({ keep: 2 }, admin);
        for (let day = 1; day <= 3; day++) {
            const next = Date.parse((await backups.getStatus(admin)).nextRunAt);
            assert.equal(await backups.tick(next + 3 * 60 * 60 * 1000), true);
        }
        assert.equal((await backups.getStatus(admin)).backups.length, 2);

        await backups.updateSettings({ scheduled: false }, admin);
        assert.equal(await backups.tick(Date.now() + 365 * 24 * 60 * 60 * 1000), false);
        assert.equal((await backups.getStatus(admin)).nextRunAt, null);
    });

    it('follows changes to the server time zone and keeps settings across restores', async () => {
        await backups.start();
        backups.stop();
        const { backup } = await backups.backupNow(admin);
        await settings.updateSettings({ timeZone: 'Asia/Tokyo' }, admin);
        await backups.tick();
        const changed = await backups.getStatus(admin);
        assert.equal(changed.settings.timeZone, 'Asia/Tokyo');
        assert.equal(new Date(changed.nextRunAt).getUTCHours(), 19);

        await backups.updateSettings({ time: '06:45', keep: 5 }, admin);
        await backups.restoreBackup(backup.id, admin);
        const restored = await backups.getStatus(admin);
        assert.equal(restored.settings.time, '06:45');
        assert.equal(restored.settings.keep, 5);
    });

    it('records a failed scheduled backup and waits for the next day', async () => {
        await backups.start();
        backups.stop();
        await db().createCollection('a_view', { viewOn: 'users', pipeline: [] });
        const due = Date.parse((await backups.getStatus(admin)).nextRunAt);
        assert.equal(await backups.tick(due), true);
        const state = await backups.getStatus(admin);
        assert.match(state.lastError, /scheduled backup failed/);
        assert.ok(Date.parse(state.nextRunAt) > due);
        assert.equal(await backups.tick(due + 1000), false);

        await db().collection('a_view').drop();
        await backups.backupNow(admin);
        assert.equal((await backups.getStatus(admin)).lastError, null);
    });

    it('preserves buffered server logs around a restore', async () => {
        logs.record('info', ['log before backup']);
        const { backup } = await backups.backupNow(admin);
        backups.registerRestoreHooks({
            restored: async () => { logs.record('info', ['log during restore']); }
        });
        await backups.restoreBackup(backup.id, admin);
        const page = await logs.getLogs({ search: 'log before backup' }, admin);
        assert.equal(page.entries.length, 1);
        const restored = await logs.getLogs({ search: 'log during restore' }, admin);
        assert.equal(restored.entries.length, 1);
    });
});
