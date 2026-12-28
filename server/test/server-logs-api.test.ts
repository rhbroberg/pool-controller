'use strict';
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, commission, account, type TestServer } from './helpers/server';

describe('server logs REST API', () => {
    let server: TestServer;
    let admin: string;
    let viewer: string;
    let operator: string;

    before(async () => {
        server = await startServer({ database: 'PoolRestTest-server-logs', driver: 'none', args: ['--no-jobs'] });
        admin = await commission(server.api);
        viewer = await account(server.api, admin, 'viewer', 'viewer');
        operator = await account(server.api, admin, 'operator', 'user');
    });

    after(async () => {
        await server?.stop();
    });

    const changeRotation = (body: unknown, token = admin) =>
        server.api('PUT', '/maintenance/logs/rotation', { token, body });

    it('allows only administrators to read logs or read and change rotation', async () => {
        const requests: Array<[string, string, unknown?]> = [
            ['GET', '/maintenance/logs'],
            ['GET', '/maintenance/logs/rotation'],
            ['PUT', '/maintenance/logs/rotation', { maxFiles: 2 }]
        ];
        for (const [method, route, body] of requests) {
            const anonymous = await server.api(method, route, { body });
            assert.equal(anonymous.status, 401, `${method} ${route}: ${anonymous.text}`);
            for (const token of [viewer, operator]) {
                const denied = await server.api(method, route, { token, body });
                assert.equal(denied.status, 403, `${method} ${route}: ${denied.text}`);
                assert.equal(denied.body.entries, undefined);
            }
        }
        const rotation = await server.api('GET', '/maintenance/logs/rotation', { token: admin });
        assert.equal(rotation.status, 200, rotation.text);
        assert.equal(rotation.body.maxSizeMB, 5);
        assert.equal(rotation.body.maxFiles, 5);
    });

    it('returns captured server output in batches and searches and filters it', async () => {
        for (const size of [2, 3, 4]) {
            assert.equal((await changeRotation({ maxSizeMB: size })).status, 200);
        }
        const first = await server.api('GET', '/maintenance/logs?limit=2&search=SERVER%20LOGS%20ROTATE', { token: admin });
        assert.equal(first.status, 200, first.text);
        assert.equal(first.body.entries.length, 2);
        assert.match(first.body.entries[0].message, /rotate at 4 MB/);
        assert.match(first.body.entries[1].message, /rotate at 3 MB/);
        assert.ok(first.body.next);

        const second = await server.api('GET',
            `/maintenance/logs?limit=2&search=server%20logs%20rotate&before=${encodeURIComponent(first.body.next)}`,
            { token: admin });
        assert.equal(second.status, 200, second.text);
        assert.equal(second.body.entries.length, 1);
        assert.match(second.body.entries[0].message, /rotate at 2 MB/);
        assert.equal(second.body.next, null);

        const warnings = await server.api('GET', '/maintenance/logs?levels=warn', { token: admin });
        assert.equal(warnings.status, 200, warnings.text);
        assert.ok(warnings.body.entries.length > 0);
        assert.ok(warnings.body.entries.every((entry: any) => entry.level === 'warn'));

        for (const levels of ['warn,error', 'warn%2Cerror']) {
            const multiple = await server.api('GET', `/maintenance/logs?levels=${levels}`, { token: admin });
            assert.equal(multiple.status, 200, `${levels}: ${multiple.text}`);
            assert.ok(multiple.body.entries.length > 0);
            assert.ok(multiple.body.entries.every((entry: any) => ['warn', 'error'].includes(entry.level)));
        }

        const listening = await server.api('GET', '/maintenance/logs?search=Your%20server%20is%20listening', { token: admin });
        assert.equal(listening.body.entries.length, 1);
        assert.match(server.output(), /Your server is listening/);
    });

    it('accepts searches containing spaces and reserved characters', async () => {
        for (const search of ['heater fault', 'a+b', 'x/y?z=1&q', '[error]', "it's (ok), *;", '100%']) {
            const params = new URLSearchParams({ search, levels: 'warn,error' });
            const response = await server.api('GET', `/maintenance/logs?${params}`, { token: admin });
            assert.equal(response.status, 200, `${search}: ${response.text}`);
        }
        const params = new URLSearchParams({ search: 'server logs rotate', levels: 'info,error' });
        const response = await server.api('GET', `/maintenance/logs?${params}`, { token: admin });
        assert.equal(response.status, 200, response.text);
        assert.ok(response.body.entries.length > 0);
        assert.ok(response.body.entries.every((entry: any) => entry.message.includes('server logs rotate')));
    });

    it('returns only newer entries when following', async () => {
        const initial = await server.api('GET', '/maintenance/logs?limit=1', { token: admin });
        assert.equal(initial.status, 200);
        await changeRotation({ maxFiles: 4 });
        const followed = await server.api('GET',
            `/maintenance/logs?after=${encodeURIComponent(initial.body.follow)}&levels=info&search=keeping`,
            { token: admin });
        assert.equal(followed.status, 200, followed.text);
        assert.equal(followed.body.entries.length, 1);
        assert.match(followed.body.entries[0].message, /keeping 4 log files/);
        assert.equal(followed.body.hasMore, false);
    });

    it('saves rotation settings and rejects invalid requests', async () => {
        const saved = await changeRotation({ maxSizeMB: 10, maxFiles: 6 });
        assert.equal(saved.status, 200, saved.text);
        const read = await server.api('GET', '/maintenance/logs/rotation', { token: admin });
        assert.equal(read.body.maxSizeMB, 10);
        assert.equal(read.body.maxFiles, 6);

        for (const body of [{}, { maxSizeMB: 0 }, { maxSizeMB: 101 }, { maxFiles: 0 }, { maxFiles: 21 }, { maxFiles: '3' }, { unknown: 1 }]) {
            const response = await changeRotation(body);
            assert.equal(response.status, 400, `${JSON.stringify(body)}: ${response.text}`);
        }
        for (const query of ['limit=0', 'limit=201', 'before=bad', 'levels=loud', 'before=1&after=2']) {
            const response = await server.api('GET', `/maintenance/logs?${query}`, { token: admin });
            assert.equal(response.status, 400, `${query}: ${response.text}`);
        }
    });

    it('marks log responses as not cacheable', async () => {
        const response = await fetch(`${server.base}/maintenance/logs`, { headers: { 'x-auth': admin } });
        assert.equal(response.status, 200);
        assert.equal(response.headers.get('cache-control'), 'no-store');
    });

    it('erases logs and resets rotation on factory reset', async () => {
        const reset = await server.api('POST', '/system/factory-reset', { token: admin });
        assert.equal(reset.status, 200, reset.text);
        admin = await commission(server.api);
        const rotation = await server.api('GET', '/maintenance/logs/rotation', { token: admin });
        assert.equal(rotation.status, 200, rotation.text);
        assert.equal(rotation.body.maxSizeMB, 5);
        assert.equal(rotation.body.maxFiles, 5);
        const page = await server.api('GET', '/maintenance/logs?search=server%20logs%20rotate', { token: admin });
        assert.equal(page.status, 200, page.text);
        assert.deepEqual(page.body.entries, []);
    });
});
