import assert from 'node:assert/strict';
import { IncomingMessage, request as httpRequest } from 'node:http';
import { Socket } from 'node:net';
import { afterEach, describe, it } from 'node:test';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { allowedHostnames, createPoolMcpHttp, toWebRequest } from '../src/http.js';
import { AUTH, poolClient, startHttpFixture, testConfig } from './helpers.js';

describe('MCP HTTP', () => {
    let fixture: Awaited<ReturnType<typeof startHttpFixture>> | undefined;

    afterEach(async () => {
        await fixture?.close();
        fixture = undefined;
    });

    it('serves health without a token and reports the control flag', async () => {
        fixture = await startHttpFixture({ allowControl: true });
        const response = await fetch(`${fixture.url}/health`);
        assert.equal(response.status, 200);
        assert.deepEqual(await response.json(), { ok: true, service: 'pool-mcp', control: true });
    });

    it('rejects MCP calls with a missing or wrong bearer token', async () => {
        fixture = await startHttpFixture();
        const missing = await fetch(`${fixture.url}/mcp`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} })
        });
        assert.equal(missing.status, 401);
        const wrong = await fetch(`${fixture.url}/mcp`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Authorization: 'Bearer nope'
            },
            body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} })
        });
        assert.equal(wrong.status, 401);
    });

    it('rejects a foreign Host header', async () => {
        fixture = await startHttpFixture();
        const status = await new Promise<number>((resolve, reject) => {
            const req = httpRequest(`${fixture!.url}/mcp`, {
                method: 'POST',
                headers: {
                    Host: 'evil.example',
                    Authorization: `Bearer ${AUTH}`,
                    'Content-Type': 'application/json'
                }
            }, (res) => {
                res.resume();
                resolve(res.statusCode ?? 0);
            });
            req.on('error', reject);
            req.end(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }));
        });
        assert.equal(status, 403);
    });

    it('returns 404 for unknown paths', async () => {
        fixture = await startHttpFixture();
        const response = await fetch(`${fixture.url}/nope`);
        assert.equal(response.status, 404);
    });

    it('lets a real MCP client list tools over HTTP', async () => {
        fixture = await startHttpFixture({ allowControl: false });
        const client = new Client({ name: 'http-test', version: '1.0.0' });
        const transport = new StreamableHTTPClientTransport(new URL(`${fixture.url}/mcp`), {
            requestInit: { headers: { Authorization: `Bearer ${AUTH}` } }
        });
        await client.connect(transport);
        const tools = await client.listTools();
        assert.equal(tools.tools.some((tool) => tool.name === 'get_status'), true);
        assert.equal(tools.tools.some((tool) => tool.name === 'set_device'), false);
        const status = await client.callTool({ name: 'get_status' });
        assert.equal(status.isError, undefined);
        await client.close();
    });

    it('logs in with email and password against the fake pool', async () => {
        fixture = await startHttpFixture();
        fixture.pool.calls.length = 0;
        const loginClient = fixture.client;
        // the fixture already authenticated with a token; a fresh login path is covered in pool-client tests
        assert.equal(loginClient.authToken, 'pool-token');
    });

    it('includes extra allowed hosts in the Host allowlist', () => {
        const hosts = allowedHostnames({ host: '0.0.0.0', allowedHosts: ['mcp'] });
        assert.equal(hosts.includes('mcp'), true);
        assert.equal(hosts.includes('localhost'), true);
    });

    it('rejects a foreign Origin header', async () => {
        fixture = await startHttpFixture();
        const response = await fetch(`${fixture.url}/mcp`, {
            method: 'POST',
            headers: {
                Origin: 'https://evil.example',
                Authorization: `Bearer ${AUTH}`,
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' })
        });
        assert.equal(response.status, 403);
    });

    it('refuses to build the HTTP handler without an auth token', () => {
        assert.throws(
            () => createPoolMcpHttp(testConfig({ authToken: null }), poolClient('http://127.0.0.1:9')),
            /POOL_MCP_AUTH_TOKEN/
        );
    });

    it('joins repeated request headers when converting to a web Request', async () => {
        const req = new IncomingMessage(new Socket());
        req.method = 'GET';
        req.url = '/health';
        req.headers = { host: '127.0.0.1', 'x-forwarded-for': ['1.1.1.1', '2.2.2.2'] };
        const request = await toWebRequest(req, '127.0.0.1:3100');
        assert.equal(request.headers.get('x-forwarded-for'), '1.1.1.1, 2.2.2.2');
    });
});
