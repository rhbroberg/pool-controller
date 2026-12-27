import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { afterEach, describe, it } from 'node:test';
import { ChlorinatorSync, matterToPercent, percentToMatter, type ChlorinatorState } from '../src/chlorinator.js';
import { PoolClient } from '../src/pool-client.js';
import { PoolBridgeSync } from '../src/sync.js';

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe('Matter chlorinator', () => {
    const opened: ChlorinatorSync[] = [];
    afterEach(async () => {
        for (const sync of opened.splice(0)) {
            await sync.close();
        }
    });

    function setup(initial: number | null = 70, delay = 20) {
        const fake = {
            value: initial,
            writes: [] as number[],
            fail: false,
            gate: null as Promise<void> | null,
            async getChlorinator(): Promise<ChlorinatorState | null> {
                return { setpoint: fake.value };
            },
            async setChlorinator(percent: number): Promise<ChlorinatorState> {
                fake.writes.push(percent);
                if (fake.gate) {
                    await fake.gate;
                }
                if (fake.fail) {
                    throw new Error('panel silent');
                }
                fake.value = percent;
                return { setpoint: percent };
            }
        };
        const sync = new ChlorinatorSync(fake, delay);
        opened.push(sync);
        return { fake, sync };
    }

    it('maps every 5% output to Matter and back', () => {
        assert.deepEqual(percentToMatter(0, 100), { on: false, level: 100 });
        assert.deepEqual(percentToMatter(null, 100), { on: false, level: 100 });
        for (let percent = 5; percent <= 100; percent += 5) {
            const matter = percentToMatter(percent);
            assert.equal(matter.on, true);
            assert.equal(matterToPercent(matter.level), percent);
        }
        assert.equal(percentToMatter(100).level, 254);
        assert.equal(matterToPercent(1), 5);
        assert.equal(matterToPercent(160), 65);
    });

    it('sends only the final value after a burst of changes', async () => {
        const { fake, sync } = setup();
        await sync.refresh();
        assert.equal(sync.supported, true);
        let settled = 0;
        sync.onSettled = () => settled++;
        sync.request(65);
        sync.request(60);
        sync.request(55);
        assert.deepEqual(fake.writes, []);
        assert.equal(sync.value, 55);
        assert.equal(sync.pending, true);
        await sleep(60);
        assert.deepEqual(fake.writes, [55]);
        assert.equal(sync.pending, false);
        assert.equal(settled, 1);
    });

    it('skips unchanged values and rejects invalid ones', async () => {
        const { fake, sync } = setup();
        await sync.refresh();
        sync.request(70);
        await sync.flush();
        for (const value of [-5, 105, 42]) {
            assert.throws(() => sync.request(value), /5% increments/);
        }
        assert.deepEqual(fake.writes, []);
    });

    it('remembers the last nonzero output for turning the chlorinator back on', async () => {
        const { fake, sync } = setup(null);
        await sync.refresh();
        assert.equal(sync.restoreValue(), undefined);
        sync.apply({ setpoint: 40 });
        sync.request(0);
        await sync.flush();
        assert.deepEqual(fake.writes, [0]);
        assert.equal(sync.value, 0);
        assert.equal(sync.restoreValue(), 40);
    });

    it('serializes a change made while another write is in progress', async () => {
        const { fake, sync } = setup();
        await sync.refresh();
        let release!: () => void;
        fake.gate = new Promise<void>((resolve) => {
            release = resolve;
        });
        sync.request(60);
        const first = sync.flush();
        await sleep(5);
        sync.request(50);
        const second = sync.flush();
        assert.deepEqual(fake.writes, [60]);
        release();
        await Promise.all([first, second]);
        assert.deepEqual(fake.writes, [60, 50]);
        assert.equal(sync.value, 50);
        assert.equal(sync.pending, false);
    });

    it('restores the controller value after a failed write', async () => {
        const { fake, sync } = setup();
        await sync.refresh();
        fake.fail = true;
        let settled = false;
        sync.onSettled = () => {
            settled = true;
        };
        const original = console.error;
        console.error = () => {};
        try {
            sync.request(20);
            await sync.flush();
        } finally {
            console.error = original;
        }
        assert.equal(sync.value, 70);
        assert.equal(sync.pending, false);
        assert.equal(settled, true);
    });

    it('flushes a pending change when the bridge stops', async () => {
        const { fake, sync } = setup(70, 10000);
        await sync.refresh();
        sync.request(100);
        await sync.close();
        assert.deepEqual(fake.writes, [100]);
    });

    it('reads and writes through the pool API and receives live updates', async () => {
        const calls: Array<{ method: string; url: string; token?: string }> = [];
        let missing = false;
        let failWrite = false;
        const socket = Object.assign(new EventEmitter(), { disconnect() {} });
        const client = new PoolClient({
            apiUrl: 'http://pool:3000',
            apiBase: '/api',
            token: 'tok',
            socketFactory: () => socket as never,
            fetchImpl: async (input, init) => {
                const url = String(input);
                const method = init?.method || 'GET';
                calls.push({ method, url, token: (init?.headers as Record<string, string>)?.['x-auth'] });
                if (url.endsWith('/status')) {
                    return new Response('[]');
                }
                if (url.endsWith('/tasks')) {
                    return new Response(JSON.stringify({ pool: { on: false }, spaPreheat: { on: false, scheduled: null }, spaParty: { on: false } }));
                }
                if (missing) {
                    return new Response('{}', { status: 404 });
                }
                if (method === 'PUT') {
                    return failWrite
                        ? new Response('{"message":"failed"}', { status: 503 })
                        : new Response(JSON.stringify({ setpoint: Number(url.split('/').pop()) }));
                }
                return new Response(JSON.stringify({ setpoint: 70 }));
            }
        });

        const chlorinator = new ChlorinatorSync(client, 10);
        opened.push(chlorinator);
        const bridge = new PoolBridgeSync({
            client,
            chlorinator,
            policy: { hour: null, minute: 0, timeZone: null }
        });
        await bridge.refresh();
        assert.equal(chlorinator.value, 70);
        assert.equal(chlorinator.supported, true);

        assert.deepEqual(await client.setChlorinator(0), { setpoint: 0 });
        assert.deepEqual(calls[calls.length - 1], { method: 'PUT', url: 'http://pool:3000/api/chlorinator/setpoint/0', token: 'tok' });
        failWrite = true;
        await assert.rejects(client.setChlorinator(50), /503/);

        let live: ChlorinatorState | undefined;
        const stop = client.connectLive({ onChlorinator: (state) => {
            live = state;
        } });
        socket.emit('chlorinator', { setpoint: 35 });
        assert.deepEqual(live, { setpoint: 35 });
        stop();

        missing = true;
        assert.equal(await client.getChlorinator(), null);
    });

    it('keeps the other bridge state working when the chlorinator cannot be read', async () => {
        const { fake, sync } = setup();
        fake.getChlorinator = async () => {
            throw new Error('offline');
        };
        const client = {
            getStatus: async () => [{ name: 'filter', value: 1 }],
            getTasks: async () => ({ pool: { on: true }, spaPreheat: { on: false, scheduled: null }, spaParty: { on: false } })
        } as unknown as PoolClient;
        const bridge = new PoolBridgeSync({ client, chlorinator: sync, policy: { hour: null, minute: 0, timeZone: null } });
        const original = console.warn;
        console.warn = () => {};
        try {
            const snapshot = await bridge.refresh();
            assert.equal(snapshot.onOff['device-filter'], true);
            assert.equal(sync.supported, false);
        } finally {
            console.warn = original;
        }
    });
});
