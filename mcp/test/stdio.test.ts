import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { describe, it } from 'node:test';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { startFakePool } from './helpers.js';

describe('MCP stdio', () => {
    it('lists read tools over stdio against a fake pool', async () => {
        const pool = await startFakePool();
        const transport = new StdioClientTransport({
            command: process.execPath,
            args: ['--import', 'tsx', 'src/index.ts'],
            cwd: new URL('..', import.meta.url).pathname,
            env: {
                ...process.env,
                POOL_API_URL: pool.url,
                POOL_MCP_TOKEN: 'pool-token',
                POOL_MCP_TRANSPORT: 'stdio',
                POOL_MCP_ALLOW_CONTROL: '0'
            },
            stderr: 'pipe'
        });
        const client = new Client({ name: 'stdio-test', version: '1.0.0' });
        try {
            await client.connect(transport);
            const tools = await client.listTools();
            assert.equal(tools.tools.some((tool) => tool.name === 'get_heating'), true);
            assert.equal(tools.tools.some((tool) => tool.name === 'set_heater'), false);
            const heating = await client.callTool({ name: 'get_heating' });
            assert.equal(heating.isError, undefined);
        } finally {
            await client.close();
            await pool.close();
        }
    });

    it('refuses to start stdio without pool credentials', async () => {
        const child = spawn(process.execPath, ['--import', 'tsx', 'src/index.ts'], {
            cwd: new URL('..', import.meta.url).pathname,
            env: { ...process.env, POOL_MCP_TRANSPORT: 'stdio' },
            stdio: ['ignore', 'pipe', 'pipe']
        });
        const stderr: Buffer[] = [];
        child.stderr.on('data', (chunk) => stderr.push(chunk as Buffer));
        const code = await new Promise<number | null>((resolve) => child.on('exit', resolve));
        assert.equal(code, 1);
        assert.match(Buffer.concat(stderr).toString('utf8'), /POOL_MCP_TOKEN/);
    });
});
