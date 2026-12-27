import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import type { Client } from '@modelcontextprotocol/client';
import { connectClient, defaultPoolHandler, inProcessHttp, startFakePool, type FakePool } from './helpers.js';

describe('MCP server logs', () => {
    let pool: FakePool;
    let client: Client;
    let close: (() => Promise<void>) | undefined;
    let role: string;
    let rotation: { maxSizeMB: number; maxFiles: number };
    let newEntries: boolean;
    let refuse: boolean;

    async function setup(allowControl = true) {
        role = 'admin';
        rotation = { maxSizeMB: 5, maxFiles: 5 };
        newEntries = true;
        refuse = false;
        pool = await startFakePool();
        pool.setHandler((call) => {
            const url = new URL(call.url, 'http://pool.local');
            const path = url.pathname.replace('/rhbroberg/pool-api/1.0.0', '');
            if (path === '/users/me') {
                return { status: 200, body: { email: 'mcp', role } };
            }
            if (path.startsWith('/maintenance/logs')) {
                if (refuse) {
                    return { status: 403, body: { message: 'the user role cannot do that' } };
                }
                if (path.endsWith('/rotation')) {
                    if (call.method === 'PUT') {
                        rotation = { ...rotation, ...(call.body as object) };
                    }
                    return { status: 200, body: rotation };
                }
                const after = url.searchParams.get('after');
                if (after) {
                    return {
                        status: 200,
                        body: {
                            entries: newEntries ? [{ id: '30', timestamp: '2026-12-27T12:00:00Z', level: 'error', message: 'new pump error' }] : [],
                            next: null, follow: newEntries ? '30' : after, hasMore: false, reset: false
                        }
                    };
                }
                const older = url.searchParams.get('before') === '20';
                return {
                    status: 200,
                    body: {
                        entries: [{ id: older ? '10' : '20', timestamp: '2026-12-27T11:00:00Z', level: 'warn', message: older ? 'older' : 'latest' }],
                        next: older ? null : '20', follow: '20', hasMore: false, reset: false
                    }
                };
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

    const logCalls = () => pool.calls.filter((call) => call.url.includes('/maintenance/logs'));
    const lastQuery = () => new URL(logCalls().at(-1)!.url, 'http://pool.local').searchParams;

    it('reads batches backward with search and level filters', async () => {
        await setup(false);
        const first = await client.callTool({
            name: 'get_server_logs', arguments: { limit: 1, search: 'pump & filter', levels: ['warn', 'error'] }
        });
        assert.notEqual(first.isError, true);
        assert.equal(lastQuery().get('limit'), '1');
        assert.equal(lastQuery().get('search'), 'pump & filter');
        assert.equal(lastQuery().get('levels'), 'warn,error');

        const next = (first.structuredContent as any).next;
        const second = await client.callTool({ name: 'get_server_logs', arguments: { before: next } });
        assert.equal(lastQuery().get('before'), '20');
        assert.equal(lastQuery().get('limit'), '50');
        assert.equal((second.structuredContent as any).entries[0].message, 'older');
    });

    it('follows new entries and can wait for them', async () => {
        await setup(false);
        const result = await client.callTool({
            name: 'follow_server_logs', arguments: { after: '20', search: 'pump', levels: ['error'] }
        });
        assert.equal((result.structuredContent as any).follow, '30');
        assert.equal(lastQuery().get('after'), '20');
        assert.equal(lastQuery().get('levels'), 'error');

        newEntries = false;
        const before = logCalls().length;
        setTimeout(() => { newEntries = true; }, 100);
        const waited = await client.callTool({
            name: 'follow_server_logs', arguments: { after: '30', waitSeconds: 3 }
        });
        assert.equal((waited.structuredContent as any).entries.length, 1);
        assert.ok(logCalls().length >= before + 2);
    });

    it('reads and changes rotation and exposes administrator resources', async () => {
        await setup(true);
        const initial = await client.callTool({ name: 'get_server_log_rotation', arguments: {} });
        assert.deepEqual(initial.structuredContent, { maxSizeMB: 5, maxFiles: 5 });

        const changed = await client.callTool({
            name: 'set_server_log_rotation', arguments: { maxSizeMB: 10, maxFiles: 3, confirm: true }
        });
        assert.deepEqual(changed.structuredContent, { maxSizeMB: 10, maxFiles: 3 });
        assert.deepEqual(logCalls().at(-1)!.body, { maxSizeMB: 10, maxFiles: 3 });

        const logs = await client.readResource({ uri: 'pool://maintenance/logs' });
        assert.equal(JSON.parse((logs.contents[0] as { text: string }).text).entries[0].message, 'latest');
        const saved = await client.readResource({ uri: 'pool://maintenance/logs/rotation' });
        assert.deepEqual(JSON.parse((saved.contents[0] as { text: string }).text), { maxSizeMB: 10, maxFiles: 3 });
    });

    it('keeps rotation changes behind the control setting', async () => {
        await setup(false);
        const tools = (await client.listTools()).tools.map((tool) => tool.name);
        assert.ok(tools.includes('get_server_logs'));
        assert.ok(tools.includes('follow_server_logs'));
        assert.ok(tools.includes('get_server_log_rotation'));
        assert.equal(tools.includes('set_server_log_rotation'), false);
    });

    it('refuses viewers and operators on every tool and resource', async () => {
        await setup(true);
        for (const deniedRole of ['viewer', 'user']) {
            role = deniedRole;
            for (const [name, args] of [
                ['get_server_logs', {}],
                ['follow_server_logs', { after: '20' }],
                ['get_server_log_rotation', {}],
                ['set_server_log_rotation', { maxFiles: 2, confirm: true }]
            ] as Array<[string, Record<string, unknown>]>) {
                const result = await client.callTool({ name, arguments: args });
                assert.equal(result.isError, true, `${deniedRole} ${name}`);
                assert.match(JSON.stringify(result.content), /only an administrator/);
            }
            for (const uri of ['pool://maintenance/logs', 'pool://maintenance/logs/rotation']) {
                await assert.rejects(client.readResource({ uri }), /only an administrator/);
            }
        }
        assert.deepEqual(logCalls(), []);

        role = 'admin';
        refuse = true;
        const forwarded = await client.callTool({ name: 'get_server_logs', arguments: {} });
        assert.equal(forwarded.isError, true);
        assert.match(JSON.stringify(forwarded.content), /cannot do that/);
    });

    it('rejects invalid and unconfirmed requests', async () => {
        await setup(true);
        for (const [name, args] of [
            ['get_server_logs', { limit: 201 }],
            ['get_server_logs', { levels: ['loud'] }],
            ['follow_server_logs', {}],
            ['follow_server_logs', { after: '1', waitSeconds: 31 }],
            ['set_server_log_rotation', { maxFiles: 2 }],
            ['set_server_log_rotation', { maxFiles: 0, confirm: true }],
            ['set_server_log_rotation', { confirm: true }]
        ] as Array<[string, Record<string, unknown>]>) {
            try {
                const result = await client.callTool({ name, arguments: args });
                assert.equal(result.isError, true, `${name} ${JSON.stringify(args)}`);
            } catch (error) {
                assert.match(String(error), /validation|invalid/i);
            }
        }
        assert.deepEqual(logCalls(), []);
    });
});
