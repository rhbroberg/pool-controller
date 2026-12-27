'use strict';
process.env.NODE_ENV = process.env.NODE_ENV || 'test';
const { describe, it, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
// This test runs entirely in memory.
const originalConnect = mongoose.connect;
mongoose.connect = async () => mongoose;
const { Event } = require('../models/event');
const service = require('../service/ChlorinatorService');
const live = require('../service/LiveService');
mongoose.connect = originalConnect;

const records: any[] = [];
const originalCreate = Event.create;
Event.create = async (doc: any) => {
    records.push({ user: { email: doc.user }, message: doc.message });
    return doc;
};
let notifications = 0;
let throwingListener = false;
service.onChange(() => {
    notifications++;
});

const user = { email: 'owner' };
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function controller(initial: number | null = 70) {
    const state = {
        reachesController: true,
        value: initial,
        writes: [] as number[],
        fail: false,
        active: 0,
        maxActive: 0,
        get() {
            return state.value;
        },
        async set(percent: number) {
            state.active++;
            state.maxActive = Math.max(state.maxActive, state.active);
            state.writes.push(percent);
            await sleep(5);
            state.active--;
            if (state.fail) {
                state.value = null;
                throw new Error('panel silent');
            }
            state.value = percent;
            return percent;
        }
    };
    service.registerChlorinator(state);
    return state;
}

describe('chlorinator service', () => {
    beforeEach(() => {
        records.length = 0;
        notifications = 0;
    });

    after(async () => {
        Event.create = originalCreate;
        await mongoose.disconnect();
    });

    it('reports an unknown value until the controller has been read', () => {
        controller(null);
        assert.deepEqual(service.getChlorinator(), {
            setpoint: null, minimum: 0, maximum: 100, step: 5, reachesController: true
        });
    });

    it('writes every supported percentage and records the change', async () => {
        const panel = controller(null);
        for (let percent = 0; percent <= 100; percent += 5) {
            const result = await service.setChlorinator(percent, user);
            assert.equal(result.setpoint, percent);
        }
        assert.equal(panel.writes.length, 21);
        assert.equal(records.length, 21);
        assert.equal(records[0].message, 'Set the chlorinator to 0%');
        assert.equal(records[1].message, 'Changed the chlorinator from 0% to 5%');
        assert.deepEqual(records[1].user, user);
        assert.equal(notifications, 21);
    });

    it('does not open the controller menu when the value is unchanged', async () => {
        const panel = controller(0);
        assert.equal((await service.setChlorinator(0, user)).setpoint, 0);
        assert.deepEqual(panel.writes, []);
        assert.deepEqual(records, []);
        assert.equal(notifications, 0);
    });

    it('rejects invalid values without writing', async () => {
        const panel = controller();
        for (const value of [-5, 105, 1, 42, 2.5, NaN, Infinity, '50', null, undefined, true]) {
            await assert.rejects(service.setChlorinator(value, user), (error: any) => error.code === 400);
        }
        assert.deepEqual(panel.writes, []);
        assert.equal(notifications, 0);
    });

    it('serializes concurrent writes in order', async () => {
        const panel = controller(70);
        await Promise.all([
            service.setChlorinator(60, user),
            service.setChlorinator(60, user),
            service.setChlorinator(50, user),
            service.setChlorinator(70, user)
        ]);
        assert.deepEqual(panel.writes, [60, 50, 70]);
        assert.equal(panel.maxActive, 1);
        assert.equal(service.getChlorinator().setpoint, 70);
    });

    it('reports a controller failure and allows the next write', async () => {
        const panel = controller(70);
        panel.fail = true;
        await assert.rejects(service.setChlorinator(50, user), (error: any) =>
            error.code === 503 && /panel silent/.test(error.message));
        assert.equal(service.getChlorinator().setpoint, null);
        assert.deepEqual(records, []);
        assert.equal(notifications, 1);

        panel.fail = false;
        assert.equal((await service.setChlorinator(55, user)).setpoint, 55);
    });

    it('keeps a successful change when a listener throws', async () => {
        service.onChange(() => {
            if (throwingListener) {
                throw new Error('listener failed');
            }
        });
        throwingListener = true;
        try {
            controller(70);
            assert.equal((await service.setChlorinator(65, user)).setpoint, 65);
        } finally {
            throwingListener = false;
        }
    });

    it('pushes chlorinator changes to live clients', async () => {
        const sent: any[] = [];
        controller(40);
        live.attach({ emit: (kind: string, payload: any) => sent.push({ kind, payload }) }, {
            chlorinator: async () => service.getChlorinator()
        });
        live.chlorinatorChanged();
        live.chlorinatorChanged();
        await sleep(300);
        assert.deepEqual(sent, [{
            kind: 'chlorinator',
            payload: { setpoint: 40, minimum: 0, maximum: 100, step: 5, reachesController: true }
        }]);
        live.attach(null);
    });
});
