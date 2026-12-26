'use strict';
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { startServer, commission, bindToken, reading, eventually, sleep } = require('./helpers/server');
const { stuff, framesIn } = require('../protocol/parse');
const { ControlEvent, StatusEvent } = require('../protocol/events');

const frame = (type: number[], body: number[]) => {
    const bytes = [0x10, 0x02, ...type, ...body];
    const sum = bytes.reduce((total, byte) => total + byte, 0);
    return stuff(Buffer.from([...bytes, (sum >> 8) & 0xff, sum & 0xff, 0x10, 0x03]));
};
const display = (first: string, second: string) =>
    frame([0x01, 0x03], [...Buffer.from(first.padStart(20) + second.padStart(20), 'ascii'), 0]);
const status = (...names: string[]) => {
    let mask = 1 << StatusEvent.bitPosition('pool');
    names.forEach((name) => { mask |= 1 << StatusEvent.bitPosition(name); });
    const bytes = Buffer.alloc(8);
    bytes.writeUInt32LE(mask >>> 0, 0);
    return frame([0x01, 0x02], [...bytes]);
};

describe('heater and heat pump modes over serial', () => {
    let server: any;
    let api: any;
    let dir: string;
    let sequence = 0;

    const send = async (data: Buffer, poll = false) => {
        const name = `${String(++sequence).padStart(6, '0')}${poll ? '-poll' : ''}.in`;
        fs.writeFileSync(path.join(dir, 'tmp'), data);
        fs.renameSync(path.join(dir, 'tmp'), path.join(dir, name));
        await eventually(() => fs.existsSync(path.join(dir, 'ack')) &&
            fs.readFileSync(path.join(dir, 'ack'), 'utf8').split('\n').includes(name), { message: 'serial frame delivered' });
    };
    const poll = () => send(Buffer.alloc(0), true);
    const writes = () => fs.existsSync(path.join(dir, 'writes'))
        ? fs.readFileSync(path.join(dir, 'writes'), 'utf8').trim().split('\n').filter(Boolean)
            .flatMap((hex: string) => framesIn(Buffer.from(hex, 'hex')).flatMap(({ frame: f }: any) => new ControlEvent(f).enabledSwitches()))
        : [];
    const mode = (device: string, on: boolean) =>
        send(display(device === 'heater1' ? 'Heater1' : 'Heat Pump', on ? 'Auto Control' : 'Manual Off'));
    const expectMode = (device: string, on: boolean) => eventually(async () =>
        (await reading(api, `${device} mode`)) === Number(on), { message: `${device} mode ${on}` });
    const set = async (device: string, on: boolean) => {
        const response = await api('PUT', `/devices/${device}/${on}`);
        assert.equal(response.status, 200, response.text);
    };

    before(async () => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pool-heating-'));
        server = await startServer({
            database: 'PoolRestTest-heating-control',
            driver: 'serial',
            args: ['--no-jobs'],
            env: {
                POOL_TEST_SERIAL_DIR: dir,
                NODE_OPTIONS: `--require=${path.join(__dirname, 'helpers/heating-serial.cjs')}`
            }
        });
        api = bindToken(server.api, await commission(server.api));
        await send(status());
        await mode('heater1', false);
        await mode('valve4', false);
        await expectMode('heater1', false);
        await expectMode('valve4', false);
    });

    after(async () => {
        await server?.stop();
        if (dir) {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    for (const device of ['heater1', 'valve4']) {
        it(`stops repeating ${device} as soon as the display confirms its mode`, async () => {
            for (const on of [true, false]) {
                await send(status());
                const beforeCount = writes().filter((key: string) => key === device).length;
                await set(device, on);
                await set(device, on); // a repeated request must not queue another toggle
                await poll();
                assert.equal(writes().filter((key: string) => key === device).length, beforeCount + 1);

                await mode(device, on);
                await expectMode(device, on);
                await eventually(() => server.output().includes(`controller confirmed ${device === 'heater1' ? 'heater1' : 'valve4 (Heat Pump)'} ${on ? 'on' : 'off'}`),
                    { message: 'confirmation from the display' });
                for (let n = 0; n < 12; n++) {
                    await poll();
                }
                assert.equal(writes().filter((key: string) => key === device).length, beforeCount + 1);

                const heating = await api('GET', '/heating');
                assert.equal(heating.body.devices[device === 'heater1' ? 'heater1' : 'heatpump'].enabled, on);
                assert.equal(heating.body.devices[device === 'heater1' ? 'heater1' : 'heatpump'].heating, false);
            }
        });
    }

    for (const pump of ['filter', 'aux14']) {
        it(`keeps both selected modes when ${pump} stops and starts`, async () => {
            for (const device of ['heater1', 'valve4']) {
                await set(device, true);
                await mode(device, true);
                await expectMode(device, true);
            }
            await send(status(pump, 'heater1', 'valve4'));
            await send(status());
            await sleep(100);
            await expectMode('heater1', true);
            await expectMode('valve4', true);

            // Turning Auto off while the pumps are off keeps that device off when a pump returns.
            await set('valve4', false);
            await mode('valve4', false);
            await expectMode('valve4', false);
            const count = writes().filter((key: string) => key === 'heater1' || key === 'valve4').length;
            await send(status(pump, 'heater1'));
            await poll();
            await expectMode('heater1', true);
            await expectMode('valve4', false);
            assert.equal(writes().filter((key: string) => key === 'heater1' || key === 'valve4').length, count);

            await set('heater1', false);
            await mode('heater1', false);
            await expectMode('heater1', false);
            await send(status());
        });
    }

    it('ignores the separate pool and spa heat pump setpoint screens', async () => {
        await send(display('Pool Heat Pump', 'Manual Off'));
        await set('valve4', true);
        await mode('valve4', true);
        await expectMode('valve4', true);
        await send(display('Spa Heat Pump', 'Manual Off'));
        await send(display('Pool Heat Pump', 'Manual Off'));
        await sleep(100);
        await expectMode('valve4', true);
        await set('valve4', false);
        await mode('valve4', false);
        await expectMode('valve4', false);
    });
});
