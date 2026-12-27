'use strict';
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, commission, account, eventually, type TestServer } from './helpers/server';
import { io } from 'socket.io-client';

describe('chlorinator API', () => {
    let server: TestServer;
    let admin: string;
    let viewer: string;

    before(async () => {
        server = await startServer({ database: 'pool_test_chlorinator', args: ['--no-jobs'] });
        admin = await commission(server.api);
        viewer = await account(server.api, admin, 'viewer', 'viewer');
    });

    after(async () => {
        await server?.stop();
    });

    it('reads and writes the chlorinator setpoint within its range', async () => {
        const initial = await server.api('GET', '/chlorinator', { token: viewer });
        assert.equal(initial.status, 200);
        assert.deepEqual(initial.body, { setpoint: 70, minimum: 0, maximum: 100, step: 5, reachesController: true });

        for (const percent of [0, 5, 100, 45]) {
            const written = await server.api('PUT', `/chlorinator/setpoint/${percent}`, { token: admin });
            assert.equal(written.status, 200, written.text);
            assert.equal(written.body.setpoint, percent);
            const read = await server.api('GET', '/chlorinator', { token: admin });
            assert.equal(read.body.setpoint, percent);
        }

        for (const percent of ['-5', '105', '42', '2.5']) {
            const rejected = await server.api('PUT', `/chlorinator/setpoint/${percent}`, { token: admin });
            assert.equal(rejected.status, 400, `${percent}: ${rejected.text}`);
        }
        const forbidden = await server.api('PUT', '/chlorinator/setpoint/20', { token: viewer });
        assert.equal(forbidden.status, 403);
        const anonymous = await server.api('GET', '/chlorinator');
        assert.equal(anonymous.status, 401);
        assert.equal((await server.api('GET', '/chlorinator', { token: admin })).body.setpoint, 45);
    });

    it('lets an administrator change the value, pushes it live, and logs the action', async () => {
        const operator = await account(server.api, admin, 'operator', 'user');
        const socket = io(`http://127.0.0.1:${server.port}`, {
            transports: ['websocket'],
            reconnection: false,
            auth: { token: operator }
        });
        try {
            await new Promise<void>((resolve, reject) => {
                socket.once('connect', () => resolve());
                socket.once('connect_error', reject);
            });
            const pushed = new Promise<any>((resolve, reject) => {
                const timer = setTimeout(() => reject(new Error('no chlorinator push')), 5000);
                socket.on('chlorinator', (payload: any) => {
                    clearTimeout(timer);
                    resolve(payload);
                });
            });
            const written = await server.api('PUT', '/chlorinator/setpoint/35', { token: admin });
            assert.equal(written.status, 200, written.text);
            assert.deepEqual(await pushed, {
                setpoint: 35, minimum: 0, maximum: 100, step: 5, reachesController: true
            });
            await eventually(async () => {
                const events = await server.api('GET', '/events', { token: admin });
                return events.status === 200 && events.text.includes('Changed the chlorinator from 45% to 35%');
            }, { message: 'chlorinator change in the event log' });
        } finally {
            socket.close();
        }
    });

    it('refuses an operator changing the setpoint but lets them use Super Chlorinate', async () => {
        const operator = await account(server.api, admin, 'superchlorinate-operator', 'user');
        assert.equal((await server.api('GET', '/chlorinator', { token: operator })).status, 200);
        for (const percent of [35, 80]) {
            const denied = await server.api('PUT', `/chlorinator/setpoint/${percent}`, { token: operator });
            assert.equal(denied.status, 403, denied.text);
        }
        assert.equal((await server.api('GET', '/chlorinator', { token: admin })).body.setpoint, 35);

        assert.equal((await server.api('PUT', '/devices/superchlorinate/true', { token: viewer })).status, 403);
        for (const state of [true, false]) {
            const changed = await server.api('PUT', `/devices/superchlorinate/${state}`, { token: operator });
            assert.equal(changed.status, 200, changed.text);
            await eventually(async () => {
                const status = await server.api('GET', '/status', { token: admin });
                const entry = (status.body as any[]).find((item) => item.name === 'superchlorinate');
                return Boolean(entry?.value) === state;
            }, { message: `Super Chlorinate becomes ${state}` });
        }
        assert.equal((await server.api('GET', '/chlorinator', { token: admin })).body.setpoint, 35);
    });

    it('rejects unauthenticated writes and leaves Super Chlorinate unchanged', async () => {
        const before = await server.api('GET', '/status', { token: admin });
        const anonymous = await server.api('PUT', '/chlorinator/setpoint/10');
        assert.equal(anonymous.status, 401);
        assert.equal((await server.api('GET', '/chlorinator', { token: admin })).body.setpoint, 35);

        assert.equal((await server.api('PUT', '/chlorinator/setpoint/30', { token: admin })).status, 200);
        const afterStatus = await server.api('GET', '/status', { token: admin });
        const superState = (response: any) =>
            (response.body as any[]).find((entry) => entry.name === 'superchlorinate')?.value;
        assert.equal(superState(afterStatus), superState(before));
    });
});

describe('chlorinator API without a controller', () => {
    let server: TestServer;

    before(async () => {
        server = await startServer({ database: 'pool_test_chlorinator_none', driver: 'none', args: ['--no-jobs'] });
    });

    after(async () => {
        await server?.stop();
    });

    it('keeps the value on the server and clears it after a factory reset', async () => {
        const admin = await commission(server.api);
        assert.deepEqual((await server.api('GET', '/chlorinator', { token: admin })).body, {
            setpoint: null, minimum: 0, maximum: 100, step: 5, reachesController: false
        });
        const written = await server.api('PUT', '/chlorinator/setpoint/25', { token: admin });
        assert.equal(written.status, 200, written.text);
        assert.equal(written.body.reachesController, false);
        assert.equal((await server.api('GET', '/chlorinator', { token: admin })).body.setpoint, 25);

        const reset = await server.api('POST', '/system/factory-reset', { token: admin });
        assert.equal(reset.status, 200, reset.text);
        const nextAdmin = await commission(server.api);
        assert.equal((await server.api('GET', '/chlorinator', { token: nextAdmin })).body.setpoint, null);
    });
});
