import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { loadConfig } from '../src/config.js';

const base = {
    POOL_MCP_TOKEN: 'pool',
    POOL_MCP_AUTH_TOKEN: 'mcp'
};

describe('loadConfig', () => {
    it('requires a pool token or login pair', () => {
        assert.throws(() => loadConfig({ POOL_MCP_AUTH_TOKEN: 'mcp' }), /POOL_MCP_TOKEN/);
    });

    it('requires an HTTP auth token', () => {
        assert.throws(() => loadConfig({ POOL_MCP_TOKEN: 'pool' }), /POOL_MCP_AUTH_TOKEN/);
    });

    it('accepts email and password without a pool token', () => {
        const config = loadConfig({
            POOL_MCP_EMAIL: 'mcp',
            POOL_MCP_PASSWORD: 'secret',
            POOL_MCP_AUTH_TOKEN: 'mcp'
        });
        assert.equal(config.email, 'mcp');
        assert.equal(config.password, 'secret');
        assert.equal(config.token, null);
    });

    it('defaults to loopback HTTP, read-only, port 3100', () => {
        const config = loadConfig(base);
        assert.equal(config.apiUrl, 'http://127.0.0.1:3000');
        assert.equal(config.apiBase, '/rhbroberg/pool-api/1.0.0');
        assert.equal(config.transport, 'http');
        assert.equal(config.host, '127.0.0.1');
        assert.equal(config.port, 3100);
        assert.equal(config.allowControl, false);
        assert.deepEqual(config.allowedHosts, []);
    });

    it('strips a trailing slash from the API URL and reads control, bind and hosts', () => {
        const config = loadConfig({
            ...base,
            POOL_API_URL: 'http://pool:3000/',
            POOL_MCP_ALLOW_CONTROL: '1',
            POOL_MCP_HOST: '0.0.0.0',
            POOL_MCP_PORT: '3101',
            POOL_MCP_ALLOWED_HOSTS: 'mcp, pool.local'
        });
        assert.equal(config.apiUrl, 'http://pool:3000');
        assert.equal(config.allowControl, true);
        assert.equal(config.host, '0.0.0.0');
        assert.equal(config.port, 3101);
        assert.deepEqual(config.allowedHosts, ['mcp', 'pool.local']);
    });

    it('allows stdio without an HTTP auth token', () => {
        const config = loadConfig({
            POOL_MCP_TOKEN: 'pool',
            POOL_MCP_TRANSPORT: 'stdio'
        });
        assert.equal(config.transport, 'stdio');
        assert.equal(config.authToken, null);
    });

    it('rejects a bad transport, port, or non-numeric port', () => {
        assert.throws(() => loadConfig({ ...base, POOL_MCP_TRANSPORT: 'sse' }), /http or stdio/);
        assert.throws(() => loadConfig({ ...base, POOL_MCP_PORT: '0' }), /1–65535/);
        assert.throws(() => loadConfig({ ...base, POOL_MCP_PORT: 'nope' }), /must be a number/);
    });

    it('treats true as enabling control', () => {
        assert.equal(loadConfig({ ...base, POOL_MCP_ALLOW_CONTROL: 'true' }).allowControl, true);
        assert.equal(loadConfig({ ...base, POOL_MCP_ALLOW_CONTROL: '0' }).allowControl, false);
    });
});
