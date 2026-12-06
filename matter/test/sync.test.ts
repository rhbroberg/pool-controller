import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { catalog } from '../src/catalog.js';
import type { PoolClient, Reading, TasksState } from '../src/pool-client.js';
import {
    onOffForControl,
    PoolBridgeSync,
    readingsToMap,
    snapshotFrom,
    spaPreheatActive
} from '../src/sync.js';

const tasks = (overrides: Partial<TasksState> = {}): TasksState => ({
    pool: { on: false },
    spaPreheat: { on: false, scheduled: null },
    spaParty: { on: false },
    dark: false,
    ...overrides
});

describe('sync derivation', () => {
    it('treats scheduled spa preheat as on for every spa-preheat endpoint', () => {
        assert.equal(spaPreheatActive(tasks()), false);
        assert.equal(spaPreheatActive(tasks({ spaPreheat: { on: true, scheduled: null } })), true);
        assert.equal(
            spaPreheatActive(tasks({
                spaPreheat: { on: false, scheduled: { readyAt: '2026-07-04T23:00:00.000Z' } }
            })),
            true
        );
    });

    it('reads heater1 mode and temperatures into the snapshot', () => {
        const readings = readingsToMap([
            { name: 'filter', value: 1 },
            { name: 'heater1 mode', value: 1 },
            { name: 'pool temp', value: 86 },
            { name: 'spa temp', value: 95 },
            { name: 'ambient', value: 72 }
        ] as Reading[]);
        const snap = snapshotFrom(catalog(), readings, tasks({ pool: { on: true } }));
        assert.equal(snap.onOff['task-pool'], true);
        assert.equal(snap.onOff['device-filter'], true);
        assert.equal(snap.onOff['device-heater'], true);
        assert.equal(snap.onOff['task-spa-preheat'], false);
        assert.equal(snap.onOff['task-spa-preheat-2h'], false);
        assert.equal(snap.temperatures['temp-pool'], 3000);
        assert.ok(snap.temperatures['temp-air'] !== null);
    });

    it('uses stateReading when present', () => {
        const control = { type: 'device' as const, deviceId: 'heater1', stateReading: 'heater1 mode' };
        assert.equal(onOffForControl(control, readingsToMap([{ name: 'heater1 mode', value: 0 }]), null), false);
        assert.equal(onOffForControl(control, readingsToMap([{ name: 'heater1 mode', value: 1 }]), null), true);
    });
});

describe('PoolBridgeSync commands', () => {
    it('sends readyAt for +2h spa preheat and cancels without it', async () => {
        const calls: unknown[] = [];
        const client = {
            async setSpaPreheat(on: boolean, readyAt?: string) {
                calls.push({ on, readyAt });
                return tasks({
                    spaPreheat: on
                        ? { on: false, scheduled: { readyAt: readyAt || 'now' } }
                        : { on: false, scheduled: null }
                });
            },
            async setTask() {
                throw new Error('unexpected');
            },
            async setDevice() {
                throw new Error('unexpected');
            }
        } as unknown as PoolClient;

        const now = new Date('2026-07-04T15:00:00.000Z');
        const sync = new PoolBridgeSync({
            client,
            policy: { hour: 19, minute: 0, timeZone: null },
            now: () => now
        });

        await sync.handleOnOff('task-spa-preheat-2h', true);
        assert.deepEqual(calls[0], { on: true, readyAt: '2026-07-04T17:00:00.000Z' });
        assert.equal(sync.state.onOff['task-spa-preheat'], true);
        assert.equal(sync.state.onOff['task-spa-preheat-2h'], true);

        await sync.handleOnOff('task-spa-preheat', false);
        assert.deepEqual(calls[1], { on: false, readyAt: undefined });
    });

    it('uses the configured ready hour for the default spa preheat switch', async () => {
        const calls: unknown[] = [];
        const client = {
            async setSpaPreheat(on: boolean, readyAt?: string) {
                calls.push({ on, readyAt });
                return tasks({ spaPreheat: { on: false, scheduled: { readyAt: readyAt! } } });
            }
        } as unknown as PoolClient;

        const now = new Date(2026, 6, 4, 12, 0, 0, 0);
        const sync = new PoolBridgeSync({
            client,
            policy: { hour: 19, minute: 0, timeZone: null },
            now: () => now
        });
        await sync.handleOnOff('task-spa-preheat', true);
        const call = calls[0] as { on: boolean; readyAt?: string };
        assert.equal(call.on, true);
        assert.ok(call.readyAt);
        assert.equal(new Date(call.readyAt!).getHours(), 19);
    });

    it('toggles devices through the pool API', async () => {
        const devices: Array<{ id: string; on: boolean }> = [];
        const client = {
            async setDevice(deviceId: string, on: boolean) {
                devices.push({ id: deviceId, on });
            }
        } as unknown as PoolClient;
        const sync = new PoolBridgeSync({
            client,
            policy: { hour: null, minute: 0, timeZone: null }
        });
        await sync.handleOnOff('device-lights', true);
        await sync.handleOnOff('device-heater', false);
        assert.deepEqual(devices, [
            { id: 'lights', on: true },
            { id: 'heater1', on: false }
        ]);
        assert.equal(sync.state.onOff['device-lights'], true);
    });
});
