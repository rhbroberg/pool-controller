import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { createSocket } from 'node:dgram';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { Logger } from '@matter/main';
import { AccessLevel } from '@matter/main/model';
import { startBridge, type RunningBridge } from '../src/bridge.js';
import { loadConfig } from '../src/config.js';
import type { PoolClient } from '../src/pool-client.js';
import { PoolBridgeSync } from '../src/sync.js';
import { fitLogPage, MatterServerLogs, ServerLogsCluster } from '../src/server-logs.js';

async function controllerCommand(device: any, cluster: string, command: string, input: unknown, privilege: number) {
    const modulePath = new URL('../node_modules/@matter/node/dist/esm/behavior/context/server/OfflineContext.js', import.meta.url).href;
    const { OfflineContext } = await import(modulePath);
    const context = OfflineContext.open('test-controller-command');
    const agentsPath = new URL('../node_modules/@matter/node/dist/esm/behavior/context/server/ContextAgents.js', import.meta.url).href;
    const { ContextAgents } = await import(agentsPath);
    let agents: any;
    const descriptors = Object.getOwnPropertyDescriptors(context);
    const association = Object.getOwnPropertySymbols(context).find((symbol) => symbol.description === 'association')!;
    descriptors.offline = { value: false, enumerable: true };
    descriptors.command = { value: { name: command }, enumerable: true };
    descriptors.agentFor = {
        value: (endpoint: any) => {
            agents ??= ContextAgents(controller);
            return agents.agentFor(endpoint);
        }
    };
    descriptors.authorityAt = { value: (desired: number) => privilege >= desired ? 1 : 2, enumerable: true };
    Reflect.defineProperty(descriptors, association, { value: { get: () => controller }, enumerable: true });
    const controller: any = Object.defineProperties({}, descriptors);
    try {
        const result = await device.commands[cluster][command](input, controller);
        await context.resolve(result);
        return JSON.parse(result.json);
    } catch (error) {
        await context.reject(error);
        throw error;
    }
}

function fakePool() {
    const state = {
        role: 'admin',
        calls: [] as Array<{ method: string; route: string; body?: unknown }>,
        rotation: { maxSizeMB: 5, maxFiles: 5 },
        fail: 0
    };
    const client = {
        async request(method: string, route: string, options: { body?: unknown } = {}) {
            state.calls.push({ method, route, body: options.body });
            if (route === '/users/me') {
                return { status: 200, body: { role: state.role }, text: '' };
            }
            if (state.fail) {
                return { status: state.fail, body: { message: 'refused' }, text: '' };
            }
            if (route === '/maintenance/logs/rotation') {
                if (method === 'PUT') {
                    state.rotation = { ...state.rotation, ...(options.body as object) };
                }
                return { status: 200, body: { ...state.rotation }, text: '' };
            }
            return {
                status: 200,
                body: {
                    entries: [{ id: '20', timestamp: '2026-12-27T12:00:00Z', level: 'warn', message: 'pump warning' }],
                    next: '20', follow: '20', hasMore: false, reset: false
                },
                text: ''
            };
        }
    };
    return { state, client: client as unknown as PoolClient };
}

async function freePort(): Promise<number> {
    const socket = createSocket('udp4');
    await new Promise<void>((resolve) => socket.bind(0, resolve));
    const port = (socket.address() as any).port;
    await new Promise<void>((resolve) => socket.close(() => resolve()));
    return port;
}

describe('Matter server logs', () => {
    const previousLogLevel = Logger.level;
    before(() => { Logger.level = 'error'; });
    after(() => {
        Logger.level = previousLogLevel;
        if (process.env.NODE_TEST_CONTEXT) {
            setTimeout(() => process.exit(process.exitCode ?? 0), 500).unref();
        }
    });

    it('is disabled unless explicitly enabled', () => {
        assert.equal(loadConfig({ POOL_MATTER_TOKEN: 't' }).serverLogs, false);
        assert.equal(loadConfig({ POOL_MATTER_TOKEN: 't', POOL_MATTER_SERVER_LOGS: '1' }).serverLogs, true);
        for (const command of Object.values(ServerLogsCluster.commands) as any[]) {
            assert.equal(command.invokeAcl, AccessLevel.Administer);
        }
    });

    it('reads filtered batches, goes backward, and follows new entries', async () => {
        const { state, client } = fakePool();
        const logs = new MatterServerLogs(client);
        const first = await logs.read({ limit: 2, search: 'pump & filter', levels: 'warn,error' });
        assert.equal(first.entries[0].message, 'pump warning');
        let query = new URL(state.calls.at(-1)!.route, 'http://pool').searchParams;
        assert.equal(query.get('limit'), '2');
        assert.equal(query.get('search'), 'pump & filter');
        assert.equal(query.get('levels'), 'warn,error');

        await logs.read({ before: first.next });
        query = new URL(state.calls.at(-1)!.route, 'http://pool').searchParams;
        assert.equal(query.get('before'), '20');
        assert.equal(query.get('limit'), '5');

        await logs.read({ after: first.follow });
        query = new URL(state.calls.at(-1)!.route, 'http://pool').searchParams;
        assert.equal(query.get('after'), '20');

        await assert.rejects(logs.read({ limit: 21 }), /limit/);
        await assert.rejects(logs.read({ before: '1', after: '2' }), /either/);
    });

    it('reads and changes rotation only after confirmation', async () => {
        const { client } = fakePool();
        const logs = new MatterServerLogs(client);
        assert.deepEqual(await logs.getRotation(), { maxSizeMB: 5, maxFiles: 5 });
        await assert.rejects(logs.setRotation({ maxFiles: 2, confirm: false }), /confirm/);
        await assert.rejects(logs.setRotation({ confirm: true }), /give maxSizeMB/);
        assert.deepEqual(await logs.setRotation({ maxSizeMB: 2, maxFiles: 3, confirm: true }), { maxSizeMB: 2, maxFiles: 3 });
    });

    it('refuses non-administrators and forwards server refusals', async () => {
        const { state, client } = fakePool();
        const logs = new MatterServerLogs(client);
        for (const role of ['viewer', 'user']) {
            state.role = role;
            await assert.rejects(logs.read(), /only an administrator/);
            await assert.rejects(logs.getRotation(), /only an administrator/);
            await assert.rejects(logs.setRotation({ maxFiles: 2, confirm: true }), /only an administrator/);
        }
        assert.equal(state.calls.some((call) => call.route.startsWith('/maintenance/')), false);
        state.role = 'admin';
        state.fail = 403;
        await assert.rejects(logs.read(), /403.*refused/);
    });

    it('fits responses into Matter messages without losing pagination', () => {
        const entries = [3, 2, 1].map((id) => ({
            id: String(id), timestamp: '2026-12-27T12:00:00Z', level: 'info', message: 'x'.repeat(300)
        }));
        const page = { entries, next: null, follow: '3', hasMore: false, reset: false };
        const backward = fitLogPage(page, false);
        assert.deepEqual(backward.entries.map((entry: any) => entry.id), ['3', '2']);
        assert.equal(backward.next, '2');

        const forward = fitLogPage(page, true);
        assert.deepEqual(forward.entries.map((entry: any) => entry.id), ['2', '1']);
        assert.equal(forward.follow, '2');
        assert.equal(forward.hasMore, true);

        const huge = fitLogPage({ ...page, entries: [{ ...entries[0], message: '🌊"'.repeat(2000) }] }, false);
        assert.equal(huge.entries[0].truncated, true);
        assert.ok(Buffer.byteLength(JSON.stringify(huge)) <= 900);
    });

    it('exposes commands on the aggregator only when enabled and checks Matter privileges', { timeout: 30000 }, async () => {
        for (const enabled of [false, true]) {
            const storagePath = await mkdtemp(join(tmpdir(), 'pool-matter-logs-'));
            const { state, client } = fakePool();
            const syncClient = {
                getStatus: async () => [],
                getTasks: async () => ({ pool: { on: false }, spaPreheat: { on: false }, spaParty: { on: false } })
            } as unknown as PoolClient;
            const sync = new PoolBridgeSync({
                client: syncClient,
                policy: { hour: null, minute: 0 } as any,
                endpoints: { plugs: [], sensors: [] }
            });
            let bridge: RunningBridge | undefined;
            try {
                await sync.refresh();
                const config = {
                    ...loadConfig({ POOL_MATTER_TOKEN: 'test-token', ...(enabled ? { POOL_MATTER_SERVER_LOGS: '1' } : {}) }),
                    storagePath,
                    port: await freePort(),
                    uniqueId: 'server-logs-test'
                };
                bridge = await startBridge(config, sync, enabled ? new MatterServerLogs(client) : undefined);
                let aggregator: any;
                bridge.server.visit((endpoint) => {
                    if (endpoint.maybeId === 'aggregator') {
                        aggregator = endpoint;
                    }
                });
                assert.ok(aggregator);
                if (!enabled) {
                    assert.equal(aggregator.commands.poolMaintenanceLogs, undefined);
                    continue;
                }

                let privilege: number = AccessLevel.Administer;
                const invoke = (command: string, input: unknown = {}) =>
                    controllerCommand(aggregator, 'poolMaintenanceLogs', command, input, privilege);

                const read = await invoke('readLogs', { search: 'pump' });
                assert.equal(read.entries[0].message, 'pump warning');
                assert.deepEqual(await invoke('getLogRotation'), { maxSizeMB: 5, maxFiles: 5 });
                assert.deepEqual(await invoke('setLogRotation', { maxFiles: 2, confirm: true }), { maxSizeMB: 5, maxFiles: 2 });

                const before = state.calls.length;
                privilege = AccessLevel.Operate;
                await assert.rejects(invoke('readLogs'), /administrator|permission|unsupported access/i);
                await assert.rejects(invoke('getLogRotation'), /administrator|permission|unsupported access/i);
                await assert.rejects(invoke('setLogRotation', { maxFiles: 1, confirm: true }), /administrator|permission|unsupported access/i);
                assert.equal(state.calls.length, before);

                privilege = AccessLevel.Administer;
                state.role = 'viewer';
                await assert.rejects(invoke('readLogs'), /only an administrator/);
            } finally {
                await bridge?.stop();
                await rm(storagePath, { recursive: true, force: true });
            }
        }
    });
});
