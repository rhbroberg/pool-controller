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
import { DatabaseBackupsCluster, MatterDatabaseBackups } from '../src/database-backups.js';
import { MatterServerLogs } from '../src/server-logs.js';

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
const backupId = (n: number) => `pool-backup-202612${String(10 + n).padStart(2, '0')}T090000000Z-manual-12345678.ndjson.gz`;

function fakePool() {
    const state = {
        role: 'admin',
        calls: [] as Array<{ method: string; route: string; body?: unknown }>,
        fail: 0,
        forgotten: 0,
        settings: { scheduled: true, time: '04:00', keep: 14, timeZone: 'America/New_York' },
        backups: Array.from({ length: 8 }, (_, i) => ({ id: backupId(i), sizeBytes: 1000 + i, kind: 'manual' }))
    };
    const client = {
        forgetRestoredSession() { state.forgotten++; },
        async request(method: string, route: string, options: { body?: unknown } = {}) {
            state.calls.push({ method, route, body: options.body });
            const ok = (body: unknown) => ({ status: 200, body, text: '' });
            if (route === '/users/me') return ok({ role: state.role });
            if (state.fail) return { status: state.fail, body: { message: 'refused' }, text: '' };
            const status = () => ({
                settings: state.settings,
                nextRunAt: state.settings.scheduled ? '2026-12-28T09:00:00.000Z' : null,
                running: null, lastError: null, backups: state.backups
            });
            if (route === '/maintenance/backups' && method === 'GET') return ok(status());
            if (route === '/maintenance/backups' && method === 'POST') {
                return ok({ backup: { id: backupId(9), sizeBytes: 2000 }, removed: [backupId(7)] });
            }
            if (route === '/maintenance/backups/restore') {
                return ok({ restored: (options.body as any).id, signInRequired: true });
            }
            if (route === '/maintenance/backups/settings') {
                Object.assign(state.settings, options.body);
                state.backups = state.backups.slice(0, state.settings.keep);
                return ok(status());
            }
            return { status: 404, body: { message: 'not found' }, text: '' };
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

describe('Matter database backups', () => {
    const previousLogLevel = Logger.level;
    before(() => { Logger.level = 'error'; });
    after(() => {
        Logger.level = previousLogLevel;
        if (process.env.NODE_TEST_CONTEXT) {
            setTimeout(() => process.exit(process.exitCode ?? 0), 500).unref();
        }
    });

    it('is disabled unless explicitly enabled and requires Matter administration', () => {
        assert.equal(loadConfig({ POOL_MATTER_TOKEN: 't' }).databaseBackups, false);
        assert.equal(loadConfig({ POOL_MATTER_TOKEN: 't', POOL_MATTER_DATABASE_BACKUPS: '1' }).databaseBackups, true);
        const commands = Object.values(DatabaseBackupsCluster.commands) as any[];
        assert.equal(commands.length, 4);
        for (const command of commands) assert.equal(command.invokeAcl, AccessLevel.Administer);
    });

    it('lists backups in pages that fit Matter messages', async () => {
        const { state, client } = fakePool();
        state.backups.push(...Array.from({ length: 6 }, (_, i) => ({ id: backupId(10 + i), sizeBytes: 3000, kind: 'manual' })));
        const backups = new MatterDatabaseBackups(client);
        const seen: string[] = [];
        let offset: number | null = 0;
        let pages = 0;
        while (offset !== null) {
            const page = await backups.list({ offset });
            assert.ok(Buffer.byteLength(JSON.stringify(page)) <= 900);
            assert.equal(page.settings.time, '04:00');
            seen.push(...page.backups.map((b: any) => b.id));
            offset = page.next;
            assert.ok(++pages < 20);
        }
        assert.ok(pages > 1);
        assert.deepEqual(seen, state.backups.map((b) => b.id));
        await assert.rejects(backups.list({ offset: -1 }), /offset/);
    });

    it('creates and restores backups and changes settings after confirmation', async () => {
        const { state, client } = fakePool();
        const backups = new MatterDatabaseBackups(client);
        await assert.rejects(backups.create({ confirm: false }), /confirm/);
        await assert.rejects(backups.restore({ id: backupId(0), confirm: false }), /confirm/);
        await assert.rejects(backups.setSettings({ keep: 2, confirm: false }), /confirm/);
        assert.equal(state.calls.length, 0);

        const created = await backups.create({ confirm: true });
        assert.equal(created.backup.id, backupId(9));
        assert.equal(created.removed, 1);

        const restored = await backups.restore({ id: backupId(1), confirm: true });
        assert.deepEqual(restored, { restored: backupId(1), signInRequired: true });
        assert.equal(state.forgotten, 1);

        const changed = await backups.setSettings({ scheduled: false, time: '02:15', keep: 2, confirm: true });
        assert.deepEqual(changed.settings, { scheduled: false, time: '02:15', keep: 2, timeZone: 'America/New_York' });
        assert.equal(changed.total, 2);
    });

    it('rejects invalid requests', async () => {
        const { state, client } = fakePool();
        const backups = new MatterDatabaseBackups(client);
        await assert.rejects(backups.restore({ id: '../settings.json', confirm: true }), /choose a backup/);
        await assert.rejects(backups.setSettings({ confirm: true }), /give scheduled/);
        await assert.rejects(backups.setSettings({ time: '24:00', confirm: true }), /time/);
        await assert.rejects(backups.setSettings({ keep: 0, confirm: true }), /keep/);
        assert.equal(state.calls.length, 0);
    });

    it('refuses non-administrators and forwards server refusals', async () => {
        const { state, client } = fakePool();
        const backups = new MatterDatabaseBackups(client);
        for (const role of ['viewer', 'user']) {
            state.role = role;
            await assert.rejects(backups.list(), /only an administrator/);
            await assert.rejects(backups.create({ confirm: true }), /only an administrator/);
            await assert.rejects(backups.restore({ id: backupId(0), confirm: true }), /only an administrator/);
            await assert.rejects(backups.setSettings({ keep: 2, confirm: true }), /only an administrator/);
        }
        assert.equal(state.calls.some((call) => call.route.startsWith('/maintenance/')), false);
        state.role = 'admin';
        state.fail = 409;
        await assert.rejects(backups.create({ confirm: true }), /409.*refused/);
    });

    it('exposes commands alongside server logs and checks Matter privileges', { timeout: 30000 }, async () => {
        for (const enabled of [false, true]) {
            const storagePath = await mkdtemp(join(tmpdir(), 'pool-matter-backups-'));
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
                    ...loadConfig({
                        POOL_MATTER_TOKEN: 'test-token',
                        POOL_MATTER_SERVER_LOGS: '1',
                        ...(enabled ? { POOL_MATTER_DATABASE_BACKUPS: '1' } : {})
                    }),
                    storagePath,
                    port: await freePort(),
                    uniqueId: 'database-backups-test'
                };
                bridge = await startBridge(config, sync, new MatterServerLogs(client), enabled ? new MatterDatabaseBackups(client) : undefined);
                let aggregator: any;
                bridge.server.visit((endpoint) => {
                    if (endpoint.maybeId === 'aggregator') aggregator = endpoint;
                });
                assert.ok(aggregator);
                assert.ok(aggregator.commands.poolMaintenanceLogs);
                if (!enabled) {
                    assert.equal(aggregator.commands.poolMaintenanceBackups, undefined);
                    continue;
                }

                let privilege: number = AccessLevel.Administer;
                const invoke = (command: string, input: unknown = {}) =>
                    controllerCommand(aggregator, 'poolMaintenanceBackups', command, input, privilege);

                assert.equal((await invoke('listBackups')).total, 8);
                assert.equal((await invoke('createBackup', { confirm: true })).backup.id, backupId(9));
                assert.equal((await invoke('restoreBackup', { id: backupId(0), confirm: true })).restored, backupId(0));
                assert.equal((await invoke('setBackupSettings', { keep: 3, confirm: true })).settings.keep, 3);

                const before = state.calls.length;
                privilege = AccessLevel.Operate;
                await assert.rejects(invoke('listBackups'), /administrator|permission|unsupported access/i);
                await assert.rejects(invoke('createBackup', { confirm: true }), /administrator|permission|unsupported access/i);
                await assert.rejects(invoke('restoreBackup', { id: backupId(0), confirm: true }), /administrator|permission|unsupported access/i);
                await assert.rejects(invoke('setBackupSettings', { keep: 1, confirm: true }), /administrator|permission|unsupported access/i);
                assert.equal(state.calls.length, before);

                privilege = AccessLevel.Administer;
                state.role = 'viewer';
                await assert.rejects(invoke('listBackups'), /only an administrator/);
            } finally {
                await bridge?.stop();
                await rm(storagePath, { recursive: true, force: true });
            }
        }
    });
});
