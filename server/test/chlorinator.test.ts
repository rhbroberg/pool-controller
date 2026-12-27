'use strict';
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const {
    readChlorinator, writeChlorinator, readSetpoint, createSetpointStore, createChlorinatorStore
} = require('../protocol/setpointMenu');

const settings = [
    ['Spa Heater1', '104°F'],
    ['Pool Heater1', 'Off'],
    ['Spa Heat Pump', 'Manual Off'],
    ['Pool Heat Pump', 'Manual Off'],
    ['Spa Heat Pump', 'Priority: Never'],
    ['Pool Heat Pump', 'Priority: Never'],
    ['Super Chlorinate', 'Off'],
    ['Pool Chlorinator', '70%'],
    ['Set Day and Time', 'Wednesday  9:49A']
];
const menus = ['Default', 'Settings', 'Timers', 'Diagnostic'];

function panel(options: { omitChlorinator?: boolean; dropPlus?: number } = {}) {
    let menu = 0;
    let item = -1;
    let value = 70;
    let saved = 70;
    let dropped = options.dropPlus || 0;
    const items = options.omitChlorinator ? settings.filter((row) => row[0] !== 'Pool Chlorinator') : settings;
    const presses: string[] = [];
    const adjustments: string[] = [];

    const lines = () => {
        if (item < 0) {
            return [menus[menu], 'Menu'];
        }
        const row = items[item];
        return row[0] === 'Pool Chlorinator' ? [row[0], `${value}%`] : row;
    };
    const port = {
        settleMs: 2,
        display: () => ({ lines: lines() }),
        press: (key: string) => {
            presses.push(key);
            if (key === 'menu') {
                menu = (menu + 1) % menus.length;
                item = -1;
            } else if (key === 'right') {
                if (lines()[0] === 'Pool Chlorinator') {
                    saved = value;
                }
                item++;
                if (item >= items.length) {
                    item = -1;
                }
            } else if (key === 'plus' || key === 'minus') {
                adjustments.push(lines()[0]);
                if (key === 'plus' && dropped > 0) {
                    dropped--;
                    return;
                }
                if (lines()[0] === 'Pool Chlorinator') {
                    value = Math.min(100, Math.max(0, value + (key === 'plus' ? 5 : -5)));
                }
            }
        }
    };
    return { port, presses, adjustments, saved: () => saved };
}

describe('chlorinator Settings menu', () => {
    it('reads Pool Chlorinator, the eighth Settings item, and returns to Default', async () => {
        const p = panel();
        assert.equal(await readChlorinator(p.port), 70);
        assert.deepEqual(p.presses.slice(0, 9), ['menu', ...Array(8).fill('right')]);
        assert.deepEqual(p.port.display().lines, ['Default', 'Menu']);
        assert.deepEqual(p.adjustments, []);
    });

    it('writes 0% and 100% in 5% steps and locks the value in', async () => {
        const p = panel();
        assert.equal(await writeChlorinator(p.port, 0), 0);
        assert.equal(p.saved(), 0);
        assert.equal(p.presses.filter((key) => key === 'minus').length, 14);
        assert.equal(await writeChlorinator(p.port, 100), 100);
        assert.equal(p.saved(), 100);
        assert.equal(p.presses.filter((key) => key === 'plus').length, 20);
        assert.ok(p.adjustments.every((row) => row === 'Pool Chlorinator'));
        assert.deepEqual(p.port.display().lines, ['Default', 'Menu']);
    });

    it('retries a missed adjustment', async () => {
        const p = panel({ dropPlus: 1 });
        assert.equal(await writeChlorinator(p.port, 75), 75);
        assert.equal(p.saved(), 75);
    });

    it('rejects values outside 0–100 or between 5% steps without pressing keys', async () => {
        const p = panel();
        for (const value of [-5, 105, 72, 2.5, NaN, '50']) {
            await assert.rejects(writeChlorinator(p.port, value));
        }
        assert.deepEqual(p.presses, []);
    });

    it('leaves the controller unchanged when Pool Chlorinator is missing', async () => {
        const p = panel({ omitChlorinator: true });
        await assert.rejects(writeChlorinator(p.port, 50), /Pool Chlorinator/);
        assert.deepEqual(p.adjustments, []);
        assert.deepEqual(p.port.display().lines, ['Default', 'Menu']);
    });

    it('reads the chlorinator with the temperature setpoints at startup', async () => {
        const p = panel();
        const chlorinator = createChlorinatorStore(p.port);
        assert.equal(chlorinator.get(), null);
        const temperatures = createSetpointStore(p.port, 80, chlorinator);
        const found = await temperatures.refresh();
        assert.equal(found.spa.heater1, 104);
        assert.equal(chlorinator.get(), 70);
        assert.deepEqual(p.port.display().lines, ['Default', 'Menu']);
    });

    it('serializes chlorinator writes with temperature menu visits', async () => {
        const p = panel();
        const [written, temperature] = await Promise.all([
            writeChlorinator(p.port, 40),
            readSetpoint(p.port, 'spa', 'heater1')
        ]);
        assert.equal(written, 40);
        assert.equal(temperature, 104);
        assert.equal(p.saved(), 40);
    });
});

describe('chlorinator menu failures and caching', () => {
    const { chlorinatorOnScreen } = require('../protocol/setpointMenu');

    it('recognizes only the Pool Chlorinator percentage row', () => {
        assert.equal(chlorinatorOnScreen({ lines: ['  Pool Chlorinator ', '   0%  '] }), 0);
        assert.equal(chlorinatorOnScreen({ lines: ['Pool Chlorinator', '100%'] }), 100);
        for (const lines of [
            ['Super Chlorinate', 'Off'],
            ['Super Chlorinate', '50%'],
            ['Pool Chlorinator', ''],
            ['Pool Chlorinator', '105%'],
            ['Pool Chlorinator', 'Off'],
            ['Chlorinator', '50%']
        ]) {
            assert.equal(chlorinatorOnScreen({ lines }), undefined, lines.join('|'));
        }
    });

    it('stops adjusting if the panel leaves the chlorinator row', async () => {
        const p = panel();
        const port = {
            ...p.port,
            press: (key: string) => {
                p.port.press(key === 'minus' ? 'right' : key);
            }
        };
        await assert.rejects(writeChlorinator(port, 50), /left the Pool Chlorinator row/);
        assert.deepEqual(p.port.display().lines, ['Default', 'Menu']);
    });

    it('gives up when the panel ignores adjustments', async () => {
        const p = panel();
        let attempts = 0;
        const port = {
            ...p.port,
            press: (key: string) => {
                if (key === 'plus') {
                    attempts++;
                    return;
                }
                p.port.press(key);
            }
        };
        const store = createChlorinatorStore(port);
        await store.refresh();
        assert.equal(store.get(), 70);
        await assert.rejects(store.set(80), /wanted 80%.*70%/);
        assert.equal(attempts, 3);
        assert.equal(store.get(), null);
    });

    it('fails if the panel does not leave the row to lock in the value', async () => {
        const p = panel();
        let atTarget = false;
        const port = {
            ...p.port,
            press: (key: string) => {
                if (key === 'right' && atTarget) {
                    return;
                }
                p.port.press(key);
                if (key === 'plus') {
                    atTarget = true;
                }
            }
        };
        await assert.rejects(writeChlorinator(port, 75), /did not leave Pool Chlorinator/);
    });

    it('caches reads and writes and clears the cache', async () => {
        const p = panel();
        const store = createChlorinatorStore(p.port);
        assert.equal(store.get(), null);
        await store.refresh();
        assert.equal(store.get(), 70);
        await store.set(0);
        assert.equal(store.get(), 0);
        assert.equal(p.saved(), 0);
        store.clear();
        assert.equal(store.get(), null);
    });

    it('still reads the chlorinator at startup if a temperature cannot be read', async () => {
        const p = panel();
        const port = {
            ...p.port,
            display: () => {
                const shown = p.port.display();
                return shown.lines[0] === 'Spa Heater1' ? { lines: ['Spa Heater1', 'Priority: Never'] } : shown;
            }
        };
        const chlorinator = createChlorinatorStore(port);
        const temperatures = createSetpointStore(port, 80, chlorinator);
        await assert.rejects(temperatures.refresh(), /Spa Heater1/);
        assert.equal(chlorinator.get(), 70);
        assert.deepEqual(p.port.display().lines, ['Default', 'Menu']);
    });

    it('returns the temperatures when the chlorinator is missing at startup', async () => {
        const p = panel({ omitChlorinator: true });
        const chlorinator = createChlorinatorStore(p.port);
        const temperatures = createSetpointStore(p.port, 80, chlorinator);
        const found = await temperatures.refresh();
        assert.equal(found.spa.heater1, 104);
        assert.equal(chlorinator.get(), null);
        assert.deepEqual(p.port.display().lines, ['Default', 'Menu']);
    });
});
