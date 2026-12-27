'use strict';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startServer, commission, bindToken, eventually, sleep } from './helpers/server';

const { stuff, framesIn } = require('../protocol/parse');
const { ControlEvent } = require('../protocol/events');

const frame = (type: number[], body: number[]) => {
    const bytes = [0x10, 0x02, ...type, ...body];
    const sum = bytes.reduce((total, byte) => total + byte, 0);
    return stuff(Buffer.from([...bytes, (sum >> 8) & 0xff, sum & 0xff, 0x10, 0x03]));
};
const display = (first: string, second: string) =>
    frame([0x01, 0x03], [...Buffer.from(first.padStart(20) + second.padStart(20), 'ascii'), 0]);

describe('chlorinator over a serial controller', () => {
    it('reads the chlorinator at startup, writes changes, and rereads it after a factory reset', { timeout: 120000 }, async () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pool-chlorinator-'));
        let server: any;
        let sequence = 0;
        let menu = 0;
        let item = -1;
        let chlorinator = 65;
        let saved = 65;
        let processed = 0;
        const presses: string[] = [];
        const adjusted: string[] = [];
        const menus = ['Default', 'Settings', 'Timers', 'Diagnostic'];
        const settings = [
            ['Spa Heater1', '104_F'],
            ['Pool Heater1', 'Off'],
            ['Spa Heat Pump', 'Manual Off'],
            ['Pool Heat Pump', 'Manual Off'],
            ['Spa Heat Pump', 'Priority: Never'],
            ['Pool Heat Pump', 'Priority: Never'],
            ['Super Chlorinate', 'Off'],
            ['Pool Chlorinator', ''],
            ['Set Day and Time', 'Wednesday  9:49A']
        ];
        const lines = () => {
            if (item < 0) {
                return [menus[menu], 'Menu'];
            }
            const row = settings[item];
            return row[0] === 'Pool Chlorinator' ? [row[0], `${chlorinator}%`] : row;
        };
        const enqueue = (data: Buffer, poll = false) => {
            const name = `${String(++sequence).padStart(6, '0')}${poll ? '-poll' : ''}.in`;
            fs.writeFileSync(path.join(dir, 'tmp'), data);
            fs.renameSync(path.join(dir, 'tmp'), path.join(dir, name));
        };
        const show = () => {
            const [a, b] = lines();
            enqueue(display(a, b));
        };
        const pump = () => {
            const file = path.join(dir, 'writes');
            const written = fs.existsSync(file)
                ? fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean)
                : [];
            for (const hex of written.slice(processed)) {
                for (const { frame: f } of framesIn(Buffer.from(hex, 'hex'))) {
                    for (const key of new ControlEvent(f).enabledSwitches() as string[]) {
                        presses.push(key);
                        if (key === 'menu') {
                            menu = (menu + 1) % menus.length;
                            item = -1;
                        } else if (key === 'right' && menus[menu] === 'Settings') {
                            if (lines()[0] === 'Pool Chlorinator') {
                                saved = chlorinator;
                            }
                            item++;
                            if (item >= settings.length) {
                                item = -1;
                            }
                        } else if (key === 'plus' || key === 'minus') {
                            adjusted.push(lines()[0]);
                            if (lines()[0] === 'Pool Chlorinator') {
                                chlorinator += key === 'plus' ? 5 : -5;
                            }
                        }
                        show();
                    }
                }
            }
            processed = written.length;
            enqueue(Buffer.alloc(0), true);
        };

        let timer: NodeJS.Timeout | undefined;
        try {
            server = await startServer({
                database: 'pool_test_chlorinator_serial',
                driver: 'serial',
                args: ['--no-jobs'],
                env: {
                    POOL_TEST_SERIAL_DIR: dir,
                    NODE_OPTIONS: `--require=${path.join(__dirname, 'helpers/heating-serial.cjs')}`
                }
            });
            const api = bindToken(server.api, await commission(server.api));
            assert.deepEqual((await api('GET', '/chlorinator')).body, {
                setpoint: null, minimum: 0, maximum: 100, step: 5, reachesController: true
            });

            show();
            timer = setInterval(pump, 50);
            await eventually(async () => (await api('GET', '/chlorinator')).body.setpoint === 65,
                { timeoutMs: 60000, message: 'chlorinator read at startup' });
            await eventually(() => menus[menu] === 'Default' && item === -1,
                { timeoutMs: 15000, message: 'panel back to Default' });
            assert.deepEqual(adjusted, []);

            const before = presses.length;
            assert.equal((await api('GET', '/chlorinator')).body.setpoint, 65);
            await sleep(100);
            assert.equal(presses.length, before, 'reading the cached value sends no keys');

            const written = await api('PUT', '/chlorinator/setpoint/55');
            assert.equal(written.status, 200, written.text);
            assert.equal(written.body.setpoint, 55);
            assert.equal(saved, 55);
            assert.deepEqual(adjusted, ['Pool Chlorinator', 'Pool Chlorinator']);

            chlorinator = 40;
            saved = 40;
            const reset = await api('POST', '/system/factory-reset');
            assert.equal(reset.status, 200, reset.text);
            const next = bindToken(server.api, await commission(server.api));
            assert.equal((await next('GET', '/chlorinator')).body.setpoint, null);
            show();
            await eventually(async () => (await next('GET', '/chlorinator')).body.setpoint === 40,
                { timeoutMs: 60000, message: 'chlorinator read after factory reset' });
        } catch (error) {
            if (server) {
                console.error(server.output());
            }
            throw error;
        } finally {
            if (timer) {
                clearInterval(timer);
            }
            await server?.stop();
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });
});
