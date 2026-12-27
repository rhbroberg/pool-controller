import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import type { Client } from '@modelcontextprotocol/client';
import { connectClient, defaultPoolHandler, inProcessHttp, startFakePool, type FakePool } from './helpers.js';

const state = (setpoint: number | null) => ({
    setpoint, minimum: 0, maximum: 100, step: 5, reachesController: true
});

describe('MCP chlorinator', () => {
    let pool: FakePool;
    let client: Client;
    let close: (() => Promise<void>) | undefined;

    async function setup(allowControl: boolean) {
        pool = await startFakePool();
        let setpoint: number | null = 70;
        pool.setHandler((call) => {
            const result = defaultPoolHandler(call) as { status: number; body: unknown };
            if (result.status === 200 && call.url.includes('/chlorinator')) {
                if (call.method === 'PUT') {
                    setpoint = Number(call.url.split('/').pop());
                }
                return { status: 200, body: state(setpoint) };
            }
            return result;
        });
        const http = inProcessHttp(pool.url, allowControl);
        client = await connectClient(http);
        close = async () => {
            await client.close();
            await http.close();
            await pool.close();
        };
    }

    afterEach(async () => {
        await close?.();
        close = undefined;
    });

    const chlorinatorCalls = () => pool.calls.filter((call) => call.url.includes('/chlorinator'));

    async function resource() {
        const result = await client.readResource({ uri: 'pool://chlorinator' });
        return JSON.parse((result.contents[0] as { text: string }).text);
    }

    it('reads the setpoint without control access and blocks writes', async () => {
        await setup(false);
        const result = await client.callTool({ name: 'get_chlorinator', arguments: {} });
        assert.deepEqual(result.structuredContent, state(70));
        assert.deepEqual(await resource(), state(70));

        const tools = (await client.listTools()).tools.map((tool) => tool.name);
        assert.equal(tools.includes('get_chlorinator'), true);
        assert.equal(tools.includes('set_chlorinator'), false);
        try {
            const denied = await client.callTool({
                name: 'set_chlorinator', arguments: { percent: 50, confirm: true }
            });
            assert.equal(denied.isError, true);
        } catch (error) {
            assert.match(String(error), /set_chlorinator/);
        }
        assert.equal(chlorinatorCalls().some((call) => call.method === 'PUT'), false);
    });

    it('writes every supported value and reflects it in the resource', async () => {
        await setup(true);
        for (let percent = 0; percent <= 100; percent += 5) {
            const result = await client.callTool({
                name: 'set_chlorinator', arguments: { percent, confirm: true }
            });
            assert.notEqual(result.isError, true);
            assert.deepEqual(result.structuredContent, state(percent));
            assert.deepEqual(await resource(), state(percent));
        }
        const writes = chlorinatorCalls().filter((call) => call.method === 'PUT');
        assert.deepEqual(
            writes.map((call) => call.url),
            Array.from({ length: 21 }, (_, i) => `/rhbroberg/pool-api/1.0.0/chlorinator/setpoint/${i * 5}`)
        );
        assert.equal(writes.every((call) => call.headers['x-auth'] === 'pool-token'), true);
    });

    it('rejects missing arguments and unconfirmed writes before contacting the pool', async () => {
        await setup(true);
        const invalid = [
            {},
            { confirm: true },
            { percent: 50, confirm: false },
            { percent: '50', confirm: true },
            { percent: null, confirm: true }
        ];
        for (const args of invalid) {
            try {
                const result = await client.callTool({ name: 'set_chlorinator', arguments: args });
                assert.equal(result.isError, true);
            } catch (error) {
                assert.match(String(error), /validation|invalid/i);
            }
        }
        assert.deepEqual(chlorinatorCalls(), []);
    });

    it('forwards the refusal when the pool account is an operator', async () => {
        await setup(true);
        pool.setHandler((call) => {
            if (call.method === 'PUT' && call.url.includes('/chlorinator/setpoint/')) {
                return { status: 403, body: { message: 'only an administrator can change the chlorinator setpoint' } };
            }
            return defaultPoolHandler(call);
        });
        const result = await client.callTool({
            name: 'set_chlorinator', arguments: { percent: 50, confirm: true }
        });
        assert.equal(result.isError, true);
        assert.match(JSON.stringify(result.content), /only an administrator/);
        assert.deepEqual(await resource(), state(70));
    });

    it('returns an unknown setpoint before the controller is read', async () => {
        await setup(false);
        pool.setHandler(() => ({ status: 200, body: state(null) }));
        const result = await client.callTool({ name: 'get_chlorinator', arguments: {} });
        assert.deepEqual(result.structuredContent, state(null));
        assert.deepEqual(await resource(), state(null));
    });

    it('reports controller and permission errors', async () => {
        await setup(true);
        for (const [status, message] of [[503, 'panel silent'], [403, 'your account cannot do that']] as const) {
            pool.setHandler(() => ({ status, body: { message } }));
            const write = await client.callTool({
                name: 'set_chlorinator', arguments: { percent: 50, confirm: true }
            });
            assert.equal(write.isError, true);
            assert.match(JSON.stringify(write.content), new RegExp(message));
            const read = await client.callTool({ name: 'get_chlorinator', arguments: {} });
            assert.equal(read.isError, true);
            assert.match(JSON.stringify(read.content), new RegExp(message));
        }
    });
});
