'use strict';
// Both heating devices select Auto or Off whether or not a circulation pump is running.
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startServer, commission, bindToken, reading, eventually, sleep } = require('./helpers/server');

describe('heater and heat pump circulation', () => {
    let server: any;
    let api: any;

    const stateName = (name: string) => name === 'heater1' || name === 'valve4' ? `${name} mode` : name;
    const isOn = async (name: string) => Boolean(await reading(api, stateName(name)));
    const set = (name: string, on: boolean) => api('PUT', `/devices/${name}/${on}`);
    const expectSwitch = (name: string, on: boolean) => eventually(async () => (await isOn(name)) === on,
        { message: `${name} ${on ? 'on' : 'off'}`, timeoutMs: 15000 });
    const change = async (name: string, on: boolean) => {
        const response = await set(name, on);
        assert.equal(response.status, 200, response.text);
        await expectSwitch(name, on);
    };

    before(async () => {
        server = await startServer({ database: 'PoolRestTest-heat-pump', args: ['--no-jobs'] });
        const admin = await commission(server.api);
        api = bindToken(server.api, admin);
        await eventually(async () => typeof (await reading(api, 'filter')) === 'boolean', { message: 'initial status' });
        for (const name of ['heater1 mode', 'valve4 mode']) {
            await eventually(async () => typeof (await reading(api, name)) === 'number', { message: `${name} to show`, timeoutMs: 30000 });
        }
        await change('filter', false);
        await change('aux14', false);
        await change('heater1', false);
        await change('valve4', false);
    });

    after(async () => {
        await server?.stop();
    });

    it('switches both heating devices between Auto and Off while neither filter runs', async () => {
        for (const name of ['heater1', 'valve4', 'Heat%20Pump']) {
            const device = name === 'Heat%20Pump' ? 'valve4' : name;
            const on = await set(name, true);
            assert.equal(on.status, 200, on.text);
            await expectSwitch(device, true);
            assert.equal(await reading(api, 'filter'), false);
            assert.equal(await reading(api, 'aux14'), false);
            const heating = (await api('GET', '/heating')).body;
            const entry = heating.devices[device === 'heater1' ? 'heater1' : 'heatpump'];
            assert.equal(entry.enabled, true);
            assert.equal(entry.heating, false);
            assert.equal(entry.body, null);
            await change(device, false);
        }
    });

    for (const pump of ['filter', 'aux14']) {
        it(`switches both heating devices on and off while ${pump} runs`, async () => {
            await change(pump, true);
            for (const device of ['heater1', 'valve4']) {
                await change(device, true);
                await change(device, false);
            }
            await change(pump, false);
        });

        it(`resumes only the heating devices left in Auto when ${pump} starts`, async () => {
            await change('heater1', true);
            await change('valve4', true);
            await change(pump, true);
            await eventually(async () => (await reading(api, 'valve4')) === true, { message: 'heat pump running' });
            await change(pump, false);
            await sleep(200);
            assert.equal(await isOn('heater1'), true);
            assert.equal(await isOn('valve4'), true);

            await change('valve4', false);
            await change(pump, true);
            await eventually(async () => (await reading(api, 'heater1')) === true, { message: 'heater running' });
            assert.equal(await reading(api, 'valve4'), false);
            await change(pump, false);
            await change('heater1', false);
        });
    }

    it('starts both heating devices for spa preheat', async () => {
        const response = await api('PUT', '/tasks/spaPreheat', { body: { on: true } });
        assert.equal(response.status, 200, response.text);
        await expectSwitch('aux14', true);
        await expectSwitch('heater1', true);
        await expectSwitch('valve4', true);

        assert.equal((await api('PUT', '/tasks/spaPreheat', { body: { on: false } })).status, 200);
        await expectSwitch('aux14', false);
        await change('heater1', false);
        await change('valve4', false);
    });
});
