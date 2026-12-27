'use strict';
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import mongoose from 'mongoose';
import { startServer, commission, account, eventually, type TestServer } from './helpers/server';

describe('database backups REST API', () => {
    let server: TestServer;
    let admin: string;
    let viewer: string;
    let operator: string;
    let connection: mongoose.Connection;
    let dir: string;
    let first: string;

    before(async () => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pool-backup-api-'));
        server = await startServer({
            database: 'PoolRestTest-database-backups',
            driver: 'none',
            args: ['--no-jobs'],
            env: { POOL_BACKUP_DIR: dir }
        });
        admin = await commission(server.api);
        viewer = await account(server.api, admin, 'viewer', 'viewer');
        operator = await account(server.api, admin, 'operator', 'user');
        connection = await mongoose.createConnection(server.uri).asPromise();
    });

    after(async () => {
        await connection?.close();
        await server?.stop();
        if (dir) fs.rmSync(dir, { recursive: true, force: true });
    });

    const upload = (data: Buffer, token?: string, type = 'application/octet-stream') =>
        fetch(`${server.base}/maintenance/backups/upload`, {
            method: 'POST',
            headers: { 'Content-Type': type, ...(token ? { 'x-auth': token } : {}) },
            body: new Uint8Array(data)
        });

    it('starts with daily backups at 04:00 local time and keeps 14', async () => {
        const response = await server.api('GET', '/maintenance/backups', { token: admin });
        assert.equal(response.status, 200, response.text);
        assert.equal(response.body.settings.scheduled, true);
        assert.equal(response.body.settings.time, '04:00');
        assert.equal(response.body.settings.keep, 14);
        assert.deepEqual(response.body.backups, []);
        assert.ok(Date.parse(response.body.nextRunAt) > Date.now());
    });

    it('allows only administrators to perform any backup activity', async () => {
        const id = 'pool-backup-20260101T040000000Z-manual-12345678.ndjson.gz';
        const requests: Array<[string, string, unknown?]> = [
            ['GET', '/maintenance/backups'],
            ['POST', '/maintenance/backups'],
            ['PUT', '/maintenance/backups/settings', { keep: 2 }],
            ['POST', '/maintenance/backups/restore', { id }],
            ['GET', `/maintenance/backups/${id}/download`]
        ];
        for (const [method, route, body] of requests) {
            const anonymous = await server.api(method, route, { body });
            assert.equal(anonymous.status, 401, `${method} ${route}: ${anonymous.text}`);
            for (const token of [viewer, operator]) {
                const denied = await server.api(method, route, { token, body });
                assert.equal(denied.status, 403, `${method} ${route}: ${denied.text}`);
            }
        }
        assert.equal((await upload(Buffer.from('x'))).status, 401);
        assert.equal((await upload(Buffer.from('x'), viewer)).status, 403);
        assert.equal((await upload(Buffer.from('x'), operator)).status, 403);
        assert.deepEqual(fs.readdirSync(dir).filter((name) => name.startsWith('pool-backup-')), []);
    });

    it('creates and downloads a backup', async () => {
        await connection.db!.collection('events').insertOne({ message: 'before backup', timestamp: new Date('2026-01-01T00:00:00Z') });
        const created = await server.api('POST', '/maintenance/backups', { token: admin });
        assert.equal(created.status, 200, created.text);
        first = created.body.backup.id;
        assert.equal(created.body.backup.kind, 'manual');
        assert.ok(created.body.backup.sizeBytes > 0);

        const response = await fetch(`${server.base}/maintenance/backups/${first}/download`, { headers: { 'x-auth': admin } });
        assert.equal(response.status, 200);
        assert.equal(response.headers.get('cache-control'), 'no-store');
        assert.match(response.headers.get('content-disposition') || '', /attachment/);
        const data = Buffer.from(await response.arrayBuffer());
        assert.deepEqual(data, fs.readFileSync(path.join(dir, first)));
    });

    it('restores a backup stored on the server and reloads settings', async () => {
        const changed = await server.api('PUT', '/system/settings', { token: admin, body: { rawRetentionDays: 30 } });
        assert.equal(changed.status, 200, changed.text);
        await connection.db!.collection('events').deleteMany({});
        await connection.db!.collection('events').insertOne({ message: 'after backup' });

        const restored = await server.api('POST', '/maintenance/backups/restore', { token: admin, body: { id: first } });
        assert.equal(restored.status, 200, restored.text + '\n' + server.output());
        assert.equal(restored.body.restored, first);
        assert.equal(restored.body.signInRequired, false);

        const messages = (await connection.db!.collection('events').find({}).toArray()).map((doc) => doc.message);
        assert.ok(messages.includes('before backup'));
        assert.ok(!messages.includes('after backup'));
        const settings = await server.api('GET', '/system/settings', { token: admin });
        assert.equal(settings.status, 200, settings.text);
        assert.equal(settings.body.rawRetentionDays, 365);
    });

    it('restores an uploaded backup and rejects damaged uploads without changing data', async () => {
        const data = fs.readFileSync(path.join(dir, first));
        await connection.db!.collection('events').insertOne({ message: 'later event' });

        for (const bad of [Buffer.from('not a backup'), data.subarray(0, Math.floor(data.length / 2))]) {
            const response = await upload(bad, admin);
            const text = await response.text();
            assert.equal(response.status, 400, text);
            assert.ok(await connection.db!.collection('events').findOne({ message: 'later event' }));
        }
        const wrongType = await upload(data, admin, 'text/plain');
        assert.ok([400, 415].includes(wrongType.status), await wrongType.text());

        const response = await upload(data, admin);
        const text = await response.text();
        assert.equal(response.status, 200, text + '\n' + server.output());
        assert.equal(JSON.parse(text).restored, 'uploaded backup');
        assert.equal(await connection.db!.collection('events').findOne({ message: 'later event' }), null);
        assert.deepEqual(fs.readdirSync(dir).filter((name) => name.endsWith('.tmp')), []);
    });

    it('rejects missing backups, paths and invalid settings', async () => {
        const missing = 'pool-backup-20260101T040000000Z-manual-12345678.ndjson.gz';
        assert.equal((await server.api('POST', '/maintenance/backups/restore', { token: admin, body: { id: missing } })).status, 404);
        assert.equal((await server.api('POST', '/maintenance/backups/restore', { token: admin, body: { id: '../settings.json' } })).status, 400);
        assert.equal((await server.api('POST', '/maintenance/backups/restore', { token: admin, body: {} })).status, 400);
        assert.equal((await server.api('GET', `/maintenance/backups/${missing}/download`, { token: admin })).status, 404);
        for (const body of [{}, { keep: 0 }, { keep: 366 }, { keep: 1.5 }, { time: '24:00' }, { time: '4:00' }, { scheduled: 'yes' }, { unknown: 1 }]) {
            const response = await server.api('PUT', '/maintenance/backups/settings', { token: admin, body });
            assert.equal(response.status, 400, `${JSON.stringify(body)}: ${response.text}`);
        }
    });

    it('changes the schedule and removes backups beyond the retention count', async () => {
        for (let i = 0; i < 2; i++) {
            assert.equal((await server.api('POST', '/maintenance/backups', { token: admin })).status, 200);
        }
        const changed = await server.api('PUT', '/maintenance/backups/settings', {
            token: admin,
            body: { scheduled: true, time: '22:15', keep: 2 }
        });
        assert.equal(changed.status, 200, changed.text);
        assert.equal(changed.body.settings.time, '22:15');
        assert.equal(changed.body.settings.keep, 2);
        assert.equal(changed.body.backups.length, 2);
        assert.ok(!changed.body.backups.some((backup: any) => backup.id === first));

        const newest = await server.api('POST', '/maintenance/backups', { token: admin });
        assert.equal(newest.status, 200, newest.text);
        assert.equal(newest.body.removed.length, 1);

        const disabled = await server.api('PUT', '/maintenance/backups/settings', { token: admin, body: { scheduled: false } });
        assert.equal(disabled.status, 200, disabled.text);
        assert.equal(disabled.body.nextRunAt, null);
    });

    it('reports when the restored accounts require signing in again', async () => {
        const created = await server.api('POST', '/maintenance/backups', { token: admin });
        assert.equal(created.status, 200, created.text);
        const login = await server.api('POST', '/users/login', { body: { email: 'owner', password: 'owner-password' } });
        const later = login.body.token as string;
        const restored = await server.api('POST', '/maintenance/backups/restore', {
            token: later,
            body: { id: created.body.backup.id }
        });
        assert.equal(restored.status, 200, restored.text);
        assert.equal(restored.body.signInRequired, true);
        assert.equal((await server.api('GET', '/maintenance/backups', { token: later })).status, 401);
        assert.equal((await server.api('GET', '/maintenance/backups', { token: admin })).status, 200);
    });

    it('runs scheduled backups automatically', async () => {
        const scheduledDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pool-backup-scheduled-'));
        fs.writeFileSync(path.join(scheduledDir, 'settings.json'), JSON.stringify({
            scheduled: true,
            time: '04:00',
            keep: 1,
            nextRunAt: new Date(Date.now() - 1000).toISOString(),
            timeZone: process.env.TZ || Intl.DateTimeFormat().resolvedOptions().timeZone
        }));
        let scheduled: TestServer | undefined;
        try {
            scheduled = await startServer({
                database: 'PoolRestTest-database-backups-scheduled',
                driver: 'none',
                env: { POOL_BACKUP_DIR: scheduledDir, POOL_BACKUP_TICK_MS: '100' }
            });
            const token = await commission(scheduled.api);
            const status = await eventually(async () => {
                const response = await scheduled!.api('GET', '/maintenance/backups', { token });
                return response.body?.backups?.length ? response.body : false;
            }, { message: 'scheduled backup' });
            assert.equal(status.backups[0].kind, 'scheduled');
            assert.ok(Date.parse(status.nextRunAt) > Date.now());
        } finally {
            await scheduled?.stop();
            fs.rmSync(scheduledDir, { recursive: true, force: true });
        }
    });
});
