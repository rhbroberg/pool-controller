import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { createSocket } from 'node:dgram';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { Logger } from '@matter/main';
import { startBridge, type RunningBridge } from '../src/bridge.js';
import { ChlorinatorSync, percentToMatter } from '../src/chlorinator.js';
import { loadConfig } from '../src/config.js';
import type { PoolClient } from '../src/pool-client.js';
import { PoolBridgeSync } from '../src/sync.js';

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// Local Matter commands normally run offline. Run them as controller commands to exercise the bridge.
async function controllerCommand(device: any, cluster: string, command: string, input?: unknown) {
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
    Reflect.defineProperty(descriptors, association, { value: { get: () => controller }, enumerable: true });
    const controller: any = Object.defineProperties({}, descriptors);
    try {
        const result = await device.commands[cluster][command](input, controller);
        await context.resolve(result);
    } catch (error) {
        await context.reject(error);
        throw error;
    }
}

async function eventually(check: () => boolean, message: string) {
    const deadline = Date.now() + 5000;
    while (!check()) {
        if (Date.now() > deadline) {
            throw new Error(message);
        }
        await sleep(20);
    }
}

async function freePort(): Promise<number> {
    const socket = createSocket('udp4');
    await new Promise<void>((resolve) => socket.bind(0, resolve));
    const port = socket.address().port;
    await new Promise<void>((resolve) => socket.close(() => resolve()));
    return port;
}

describe('Matter chlorinator bridge endpoint', () => {
    const previousLogLevel = Logger.level;
    before(() => {
        Logger.level = 'error';
    });
    after(() => {
        Logger.level = previousLogLevel;
        // Matter keeps its shared mDNS sockets open after the bridge closes.
        if (process.env.NODE_TEST_CONTEXT) {
            setTimeout(() => process.exit(process.exitCode ?? 0), 500).unref();
        }
    });


    async function withBridge(
        supported: boolean,
        initial: number | null,
        run: (fixture: {
            bridge: RunningBridge;
            sync: PoolBridgeSync;
            chlorinator: ChlorinatorSync;
            device: any;
            pool: { value: number | null; writes: number[]; fail: boolean };
        }) => Promise<void>
    ) {
        const storagePath = await mkdtemp(join(tmpdir(), 'pool-matter-chlorinator-'));
        const pool = { value: initial, writes: [] as number[], fail: false };
        const chlorinator = new ChlorinatorSync({
            getChlorinator: async () => supported ? { setpoint: pool.value } : null,
            setChlorinator: async (percent) => {
                pool.writes.push(percent);
                if (pool.fail) {
                    throw new Error('panel silent');
                }
                pool.value = percent;
                return { setpoint: percent };
            }
        }, 250);
        const client = {
            getStatus: async () => [],
            getTasks: async () => ({
                pool: { on: false }, spaPreheat: { on: false }, spaParty: { on: false }
            })
        } as unknown as PoolClient;
        const sync = new PoolBridgeSync({
            client,
            chlorinator,
            policy: { hour: null, minute: 0, timeZone: null },
            endpoints: { plugs: [], sensors: [] }
        });
        let bridge: RunningBridge | undefined;
        try {
            await sync.refresh();
            const config = {
                ...loadConfig({ POOL_MATTER_TOKEN: 'test-token' }),
                storagePath,
                port: await freePort(),
                uniqueId: 'chlorinator-test'
            };
            bridge = await startBridge(config, sync);
            let device: any;
            bridge.server.visit((endpoint) => {
                if (endpoint.maybeId === 'device-chlorinator') {
                    device = endpoint;
                }
            });
            await run({ bridge, sync, chlorinator, device, pool });
        } finally {
            await chlorinator.close();
            await bridge?.stop();
            await rm(storagePath, { recursive: true, force: true });
        }
    }

    it('mirrors pool changes and handles controller commands', { timeout: 30000 }, async () => {
        await withBridge(true, 70, async ({ bridge, sync, chlorinator, device, pool }) => {
            assert.ok(device, 'chlorinator endpoint exists');
            assert.equal(device.state.bridgedDeviceBasicInformation.nodeLabel, 'Pool Chlorinator');
            assert.equal(device.state.onOff.onOff, true);
            assert.equal(device.state.levelControl.currentLevel, percentToMatter(70).level);

            pool.value = 40;
            await bridge.applySnapshot(await sync.refresh());
            await sleep(100);
            assert.equal(device.state.levelControl.currentLevel, percentToMatter(40).level);
            assert.deepEqual(pool.writes, []);

            await controllerCommand(device, 'levelControl', 'moveToLevel', {
                level: percentToMatter(60).level, transitionTime: 0, optionsMask: 0, optionsOverride: 0
            });
            await controllerCommand(device, 'levelControl', 'moveToLevel', {
                level: percentToMatter(80).level, transitionTime: 0, optionsMask: 0, optionsOverride: 0
            });
            await eventually(() => pool.value === 80, 'level change was not written');
            assert.deepEqual(pool.writes, [80]);

            await controllerCommand(device, 'onOff', 'off');
            await eventually(() => pool.value === 0, 'off was not written');
            await eventually(() => !chlorinator.pending, 'off did not settle');

            await controllerCommand(device, 'onOff', 'on');
            await eventually(() => pool.value === 80, 'on did not restore the previous value');
            await eventually(() => !chlorinator.pending, 'on did not settle');
            assert.deepEqual(pool.writes, [80, 0, 80]);

            pool.fail = true;
            const original = console.error;
            console.error = () => {};
            try {
                await controllerCommand(device, 'onOff', 'off');
                await eventually(() => pool.writes.length === 4 && !chlorinator.pending, 'failed write did not settle');
                await eventually(() => device.state.onOff.onOff === true, 'failed write did not restore Matter state');
            } finally {
                console.error = original;
            }
            assert.equal(pool.value, 80);
        });
    });

    it('does not expose a chlorinator for an older pool server', { timeout: 30000 }, async () => {
        await withBridge(false, null, async ({ device, pool }) => {
            assert.equal(device, undefined);
            assert.deepEqual(pool.writes, []);
        });
    });
});
