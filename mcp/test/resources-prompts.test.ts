import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { PROMPT_NAMES, RESOURCE_URIS } from '../src/catalog.js';
import { connectClient, inProcessHttp, startFakePool, type FakePool } from './helpers.js';

describe('MCP resources and prompts', () => {
    let pool: FakePool | undefined;
    let close: (() => Promise<void>) | undefined;

    afterEach(async () => {
        await close?.();
        await pool?.close();
        close = undefined;
        pool = undefined;
    });

    async function setup() {
        pool = await startFakePool();
        const http = inProcessHttp(pool.url, false);
        const client = await connectClient(http);
        close = async () => {
            await client.close();
            await http.close();
        };
        return client;
    }

    it('lists and reads every resource', async () => {
        const client = await setup();
        const listed = await client.listResources();
        assert.deepEqual(listed.resources.map((resource) => resource.uri).sort(), [...RESOURCE_URIS].sort());
        for (const uri of RESOURCE_URIS) {
            if (uri.startsWith('pool://maintenance/')) {
                await assert.rejects(client.readResource({ uri }), /only an administrator/);
                continue;
            }
            const read = await client.readResource({ uri });
            const first = read.contents[0] as { uri: string; text: string };
            assert.equal(first.uri, uri);
            JSON.parse(first.text);
        }
    });

    it('lists prompts and fills spa-ready with an optional readyAt', async () => {
        const client = await setup();
        const listed = await client.listPrompts();
        assert.deepEqual(listed.prompts.map((prompt) => prompt.name).sort(), [...PROMPT_NAMES].sort());

        const overview = await client.getPrompt({ name: 'pool-overview' });
        assert.match((overview.messages[0].content as { text: string }).text, /pool:\/\/status/);

        const spa = await client.getPrompt({ name: 'spa-ready', arguments: { readyAt: '2026-12-26T19:00:00Z' } });
        assert.match((spa.messages[0].content as { text: string }).text, /2026-12-26T19:00:00Z/);
        const spaNow = await client.getPrompt({ name: 'spa-ready' });
        assert.match((spaNow.messages[0].content as { text: string }).text, /ready, heating, scheduled, or idle/);

        const heating = await client.getPrompt({ name: 'heating-status' });
        assert.match((heating.messages[0].content as { text: string }).text, /pool:\/\/heating/);
    });
});
