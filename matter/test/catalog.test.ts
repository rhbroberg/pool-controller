import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { catalog } from '../src/catalog.js';

describe('catalog', () => {
    it('exposes stable endpoint ids for tasks, equipment and temperatures', () => {
        const { plugs, sensors } = catalog();
        const ids = [...plugs, ...sensors].map((endpoint) => endpoint.id);
        assert.deepEqual(ids, [
            'task-pool',
            'task-spa-preheat',
            'task-spa-preheat-2h',
            'task-spa-preheat-4h',
            'task-spa-party',
            'device-filter',
            'device-spa-filter',
            'device-heater',
            'device-heat-pump',
            'device-lights',
            'device-yard-lights',
            'device-blower',
            'temp-pool',
            'temp-spa',
            'temp-air'
        ]);
        assert.equal(new Set(ids).size, ids.length);
    });

    it('maps lights to the light device type and heater state to heater1 mode', () => {
        const { plugs } = catalog();
        assert.equal(plugs.find((p) => p.id === 'device-lights')?.matter, 'light');
        assert.equal(plugs.find((p) => p.id === 'device-yard-lights')?.matter, 'light');
        const heater = plugs.find((p) => p.id === 'device-heater');
        assert.deepEqual(heater?.control, {
            type: 'device',
            deviceId: 'heater1',
            stateReading: 'heater1 mode'
        });
    });
});
