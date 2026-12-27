import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import type { Client } from '@modelcontextprotocol/client';
import { PoolClient } from '../src/pool-client.js';
import { connectClient, defaultPoolHandler, inProcessHttp, startFakePool, type FakePool } from './helpers.js';

const id = 'pool-backup-20261227T090000000Z-manual-12345678.ndjson.gz';

describe('MCP database backups', () => {
    let pool: FakePool;
    let client: Client;
    let close: (() => Promise<void>) | undefined;
    let role: string;
    let refuse: boolean;
    let sizeBytes: number;

    async function setup(allowControl = true) {
        role = 'admin';
        refuse = false;
        sizeBytes = 10;
        pool = await startFakePool();
        pool.setHandler((call) => {
            const path = new URL(call.url, 'http://pool.local').pathname.replace('/rhbroberg/pool-api/1.0.0', '');
            if (path === '/users/me') return { status: 200, body: { email: 'mcp', role } };
            if (path.startsWith('/maintenance/backups')) {
                if (refuse) return { status: 403, body: { message: 'the user role cannot do that' } };
                if (path === '/maintenance/backups' && call.method === 'GET') {
                    return {
                        status: 200,
                        body: {
                            settings: { scheduled: true, time: '04:00', keep: 14, timeZone: 'America/New_York' },
                            backups: [{ id, sizeBytes, kind: 'manual', createdAt: '2026-12-27T09:00:00.000Z' }]
                        }
                    };
                }
                if (path.endsWith('/download')) return { status: 200, body: 'archive' };
                if (path.endsWith('/restore') || path.endsWith('/upload')) {
                    return { status: 200, body: { restored: path.endsWith('/upload') ? 'uploaded backup' : id, signInRequired: false } };
                }
                return { status: 200, body: { ok: true } };
            }
            return defaultPoolHandler(call);
        });
        const http = inProcessHttp(pool.url, allowControl);
        client = await connectClient(http);
        close = async () => {
            await client.close();
            await http.close();
            await pool.close();
        };
    }

    afterEach(async () => {
        await close?.();
        close = undefined;
    });

    const backupCalls = () => pool.calls.filter((call) => call.url.includes('/maintenance/backups'));
    const call = (name: string, args: Record<string, unknown> = {}) => client.callTool({ name, arguments: args });

    it('lists, creates, downloads and restores server backups', async () => {
        await setup();
        const list = await call('get_database_backups');
        assert.equal((list.structuredContent as any).settings.keep, 14);
        const resource = await client.readResource({ uri: 'pool://maintenance/backups' });
        assert.equal(JSON.parse((resource.contents[0] as { text: string }).text).backups[0].id, id);

        assert.notEqual((await call('create_database_backup', { confirm: true })).isError, true);
        assert.equal(backupCalls().at(-1)!.method, 'POST');

        const downloaded = await call('download_database_backup', { id });
        assert.notEqual(downloaded.isError, true);
        assert.equal(JSON.parse(Buffer.from((downloaded.structuredContent as any).contentBase64, 'base64').toString()), 'archive');

        const restored = await call('restore_database_backup', { id, confirm: true });
        assert.equal((restored.structuredContent as any).restored, id);
        assert.deepEqual(backupCalls().at(-1)!.body, { id });
    });

    it('restores an uploaded backup and changes the schedule', async () => {
        await setup();
        const contentBase64 = Buffer.from('uploaded archive').toString('base64');
        const restored = await call('restore_database_backup', { contentBase64, confirm: true });
        assert.equal((restored.structuredContent as any).restored, 'uploaded backup');
        const upload = backupCalls().at(-1)!;
        assert.equal(upload.headers['content-type'], 'application/octet-stream');
        assert.equal(upload.body, 'uploaded archive');

        const changed = await call('set_database_backup_settings', {
            scheduled: false, time: '03:30', keep: 5, confirm: true
        });
        assert.notEqual(changed.isError, true);
        assert.equal(backupCalls().at(-1)!.method, 'PUT');
        assert.deepEqual(backupCalls().at(-1)!.body, { scheduled: false, time: '03:30', keep: 5 });
    });

    it('keeps changes behind the control setting', async () => {
        await setup(false);
        const tools = (await client.listTools()).tools.map((tool) => tool.name);
        assert.ok(tools.includes('get_database_backups'));
        assert.ok(tools.includes('download_database_backup'));
        for (const name of ['create_database_backup', 'set_database_backup_settings', 'restore_database_backup']) {
            assert.equal(tools.includes(name), false);
        }
    });

    it('refuses viewers and operators on every tool and resource', async () => {
        await setup();
        for (const denied of ['viewer', 'user']) {
            role = denied;
            for (const [name, args] of [
                ['get_database_backups', {}],
                ['download_database_backup', { id }],
                ['create_database_backup', { confirm: true }],
                ['set_database_backup_settings', { keep: 2, confirm: true }],
                ['restore_database_backup', { id, confirm: true }],
                ['restore_database_backup', { contentBase64: 'YWJj', confirm: true }]
            ] as Array<[string, Record<string, unknown>]>) {
                const result = await call(name, args);
                assert.equal(result.isError, true, `${denied} ${name}`);
                assert.match(JSON.stringify(result.content), /only an administrator/);
            }
            await assert.rejects(client.readResource({ uri: 'pool://maintenance/backups' }), /only an administrator/);
        }
        assert.deepEqual(backupCalls(), []);

        role = 'admin';
        refuse = true;
        const forwarded = await call('create_database_backup', { confirm: true });
        assert.equal(forwarded.isError, true);
        assert.match(JSON.stringify(forwarded.content), /cannot do that/);
    });

    it('rejects invalid and unconfirmed requests', async () => {
        await setup();
        for (const [name, args] of [
            ['create_database_backup', {}],
            ['set_database_backup_settings', { confirm: true }],
            ['set_database_backup_settings', { keep: 0, confirm: true }],
            ['set_database_backup_settings', { time: '25:00', confirm: true }],
            ['restore_database_backup', { id }],
            ['restore_database_backup', { confirm: true }],
            ['restore_database_backup', { id, contentBase64: 'YWJj', confirm: true }],
            ['restore_database_backup', { id: '../settings.json', confirm: true }],
            ['restore_database_backup', { contentBase64: 'not base64!', confirm: true }]
        ] as Array<[string, Record<string, unknown>]>) {
            try {
                const result = await call(name, args);
                assert.equal(result.isError, true, `${name} ${JSON.stringify(args)}`);
            } catch (error) {
                assert.match(String(error), /validation|invalid/i);
            }
        }
        assert.deepEqual(backupCalls(), []);

        sizeBytes = 5 * 1024 * 1024;
        const large = await call('download_database_backup', { id });
        assert.equal(large.isError, true);
        assert.match(JSON.stringify(large.content), /larger than 4 MB/);
        const missing = await call('download_database_backup', {
            id: 'pool-backup-20260101T090000000Z-manual-12345678.ndjson.gz'
        });
        assert.equal(missing.isError, true);
    });

    it('signs in again after a restore invalidates a password session', async () => {
        let logins = 0;
        const fake = (async (url: any) => {
            if (String(url).endsWith('/users/login')) {
                logins++;
                return new Response(JSON.stringify({ token: `token-${logins}` }), { status: 200 });
            }
            return new Response(JSON.stringify({ message: 'invalid database backup' }), { status: 400 });
        }) as typeof fetch;
        const api = new PoolClient({ apiUrl: 'http://pool', apiBase: '/api', email: 'owner', password: 'password', fetchImpl: fake });
        assert.equal(await api.ensureAuth(), 'token-1');
        api.forgetRestoredSession();
        assert.equal(await api.ensureAuth(), 'token-2');
        await assert.rejects(api.transferBackup('POST', '/maintenance/backups/upload', Buffer.from('x')), /invalid database backup/);

        const fixed = new PoolClient({ apiUrl: 'http://pool', apiBase: '/api', token: 'fixed', fetchImpl: fake });
        fixed.forgetRestoredSession();
        assert.equal(await fixed.ensureAuth(), 'fixed');
    });
});
