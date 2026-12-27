import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { READ_TOOLS, WRITE_TOOLS } from '../src/catalog.js';
import {
    AUTH,
    connectClient,
    inProcessHttp,
    startFakePool,
    type FakePool
} from './helpers.js';

describe('MCP tools', () => {
    let pool: FakePool | undefined;
    let close: (() => Promise<void>) | undefined;

    afterEach(async () => {
        await close?.();
        await pool?.close();
        close = undefined;
        pool = undefined;
    });

    async function setup(allowControl: boolean) {
        pool = await startFakePool();
        const http = inProcessHttp(pool.url, allowControl);
        const client = await connectClient(http);
        close = async () => {
            await client.close();
            await http.close();
        };
        return { client, pool, http };
    }

    it('lists only read tools when control is off', async () => {
        const { client } = await setup(false);
        const listed = await client.listTools();
        assert.deepEqual(listed.tools.map((tool) => tool.name).sort(), [...READ_TOOLS].sort());
        for (const tool of listed.tools) {
            assert.equal(tool.annotations?.readOnlyHint, true);
        }
    });

    it('lists write tools when control is on', async () => {
        const { client } = await setup(true);
        const listed = await client.listTools();
        assert.deepEqual(
            listed.tools.map((tool) => tool.name).sort(),
            [...READ_TOOLS, ...WRITE_TOOLS].sort()
        );
    });

    it('calls every read tool against the fake pool', async () => {
        const { client, pool: fake } = await setup(false);
        const calls: Array<[string, Record<string, unknown>?]> = [
            ['get_account'],
            ['get_status'],
            ['list_devices'],
            ['get_device', { deviceId: 'filter' }],
            ['get_tasks'],
            ['get_heating'],
            ['get_setpoint', { body: 'pool', device: 'heater1' }],
            ['get_chlorinator'],
            ['get_heating_model'],
            ['get_weather'],
            ['get_history', { names: ['pool temp'] }],
            ['get_history_availability', { names: ['salt'] }],
            ['get_events', { types: ['action'], limit: 10 }],
            ['get_event_users'],
            ['get_panel_display'],
            ['get_system_info'],
            ['get_temperature_summary'],
            ['get_pool_temperature', { body: 'spa' }],
            ['get_heater_state', { body: 'pool' }],
            ['list_filtration'],
            ['get_filtration', { pumpId: 'pool' }],
            ['list_lights'],
            ['get_light', { lightId: 'yard' }]
        ];
        for (const [name, args] of calls) {
            const result = await client.callTool({ name, arguments: args });
            assert.equal(result.isError, undefined, `${name} failed: ${JSON.stringify(result.content)}`);
        }
        assert.equal(fake.calls.every((call) => call.headers['x-auth'] === 'pool-token' || call.url.includes('/users/login')), true);
    });

    it('calls every write tool when control is enabled', async () => {
        const { client, pool: fake } = await setup(true);
        const writes: Array<[string, Record<string, unknown>]> = [
            ['set_device', { deviceId: 'lights', on: true, confirm: true }],
            ['set_pool_task', { on: true, confirm: true }],
            ['set_spa_preheat', { on: true, readyAt: '2026-12-26T19:00:00.000Z', confirm: true }],
            ['set_spa_party', { on: false, confirm: true }],
            ['set_water_mode', { mode: 'spa', confirm: true }],
            ['set_setpoint', { body: 'spa', device: 'heatpump', degrees: 96, confirm: true }],
            ['set_chlorinator', { percent: 0, confirm: true }],
            ['set_chlorinator', { percent: 65, confirm: true }],
            ['set_chlorinator', { percent: 100, confirm: true }],
            ['press_panel_key', { key: 'menu', confirm: true }],
            ['set_filtration', { pumpId: 'pool', on: true, confirm: true }],
            ['set_heater', { body: 'pool', on: false, confirm: true }],
            ['set_light', { lightId: 'underwater', on: true, confirm: true }]
        ];
        for (const [name, args] of writes) {
            const result = await client.callTool({ name, arguments: args });
            assert.equal(result.isError, undefined, `${name} failed: ${JSON.stringify(result.content)}`);
        }
        const put = fake.calls.find((call) => call.method === 'PUT' && call.url.includes('/tasks/spaPreheat'));
        assert.deepEqual(put?.body, { on: true, readyAt: '2026-12-26T19:00:00.000Z' });
    });

    it('rejects write calls that omit confirm', async () => {
        const { client } = await setup(true);
        const result = await client.callTool({
            name: 'set_device',
            arguments: { deviceId: 'filter', on: true }
        });
        assert.equal(result.isError, true);
    });

    it('rejects unknown write tools when control is off', async () => {
        const { client } = await setup(false);
        await assert.rejects(
            () => client.callTool({ name: 'set_device', arguments: { deviceId: 'filter', on: true, confirm: true } }),
            /not found|unknown|Method/i
        );
    });

    it('turns pool API failures into tool errors', async () => {
        const { client, pool: fake } = await setup(false);
        fake.setHandler(() => ({ status: 503, body: { message: 'controller silent' } }));
        const result = await client.callTool({ name: 'get_status' });
        assert.equal(result.isError, true);
        assert.match(JSON.stringify(result.content), /controller silent/);
    });

    it('rejects invalid tool arguments before calling the pool', async () => {
        const { client, pool: fake } = await setup(true);
        const before = fake.calls.length;
        const result = await client.callTool({
            name: 'set_setpoint',
            arguments: { body: 'pool', device: 'heater1', degrees: 40, confirm: true }
        });
        assert.equal(result.isError, true);
        assert.equal(fake.calls.length, before);
    });

    it('rejects invalid chlorinator setpoints and sends valid ones', async () => {
        const { client, pool: fake } = await setup(true);
        for (const percent of [-5, 105, 42, 2.5]) {
            const result = await client.callTool({ name: 'set_chlorinator', arguments: { percent, confirm: true } });
            assert.equal(result.isError, true);
        }
        const unconfirmed = await client.callTool({ name: 'set_chlorinator', arguments: { percent: 50 } });
        assert.equal(unconfirmed.isError, true);
        assert.equal(fake.calls.some((call) => call.url.includes('/chlorinator/')), false);

        const result = await client.callTool({ name: 'set_chlorinator', arguments: { percent: 50, confirm: true } });
        assert.equal(result.isError, undefined);
        assert.equal(fake.calls.some((call) => call.method === 'PUT' && call.url.endsWith('/chlorinator/setpoint/50')), true);
    });

    it('does not talk to the pool without the MCP bearer token', async () => {
        pool = await startFakePool();
        const http = inProcessHttp(pool.url, false);
        close = () => http.close();
        const denied = await http.fetch(new Request('http://127.0.0.1/mcp', {
            method: 'POST',
            headers: {
                Host: '127.0.0.1',
                'Content-Type': 'application/json',
                Authorization: `Bearer wrong`
            },
            body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' })
        }));
        assert.equal(denied.status, 401);
        const allowed = await http.fetch(new Request('http://127.0.0.1/health', {
            headers: { Host: '127.0.0.1' }
        }));
        assert.equal(allowed.status, 200);
        assert.equal(AUTH.length > 0, true);
    });
});
