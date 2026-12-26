import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { PoolApiError, PoolClient } from '../src/pool-client.js';

describe('PoolClient', () => {
    it('logs in when no token is supplied and sends x-auth on later calls', async () => {
        const calls: Array<{ url: string; init?: RequestInit }> = [];
        const fetchImpl: typeof fetch = async (input, init) => {
            const url = String(input);
            calls.push({ url, init });
            if (url.endsWith('/users/login')) {
                return new Response(JSON.stringify({ token: 'tok', role: 'user' }), { status: 200 });
            }
            if (url.endsWith('/status')) {
                assert.equal((init?.headers as Record<string, string>)['x-auth'], 'tok');
                return new Response(JSON.stringify([{ name: 'filter', value: 1 }]), { status: 200 });
            }
            throw new Error(`unexpected ${url}`);
        };
        const client = new PoolClient({
            apiUrl: 'http://pool:3000',
            apiBase: '/rhbroberg/pool-api/1.0.0',
            email: 'mcp',
            password: 'mcp-password',
            fetchImpl
        });
        const status = await client.get('/status');
        assert.deepEqual(status, [{ name: 'filter', value: 1 }]);
        assert.equal(calls[0].url, 'http://pool:3000/rhbroberg/pool-api/1.0.0/users/login');
        assert.equal(calls[1].url, 'http://pool:3000/rhbroberg/pool-api/1.0.0/status');
    });

    it('encodes array query parameters as comma-separated values', async () => {
        let seen = '';
        const client = new PoolClient({
            apiUrl: 'http://pool:3000/',
            apiBase: 'rhbroberg/pool-api/1.0.0',
            token: 'tok',
            fetchImpl: async (input) => {
                seen = String(input);
                return new Response(JSON.stringify({ series: [] }), { status: 200 });
            }
        });
        await client.get('/history', { names: ['pool temp', 'salt'], maxPoints: 50 });
        assert.match(seen, /names=pool\+temp%2Csalt/);
        assert.match(seen, /maxPoints=50/);
    });

    it('throws PoolApiError when the status is not allowed', async () => {
        const client = new PoolClient({
            apiUrl: 'http://pool:3000',
            apiBase: '/rhbroberg/pool-api/1.0.0',
            token: 'tok',
            fetchImpl: async () => new Response(JSON.stringify({ message: 'nope' }), { status: 403 })
        });
        await assert.rejects(() => client.get('/status'), (error: unknown) => {
            assert.ok(error instanceof PoolApiError);
            assert.equal(error.status, 403);
            return true;
        });
    });

    it('accepts extra success statuses such as 409 for tasks', async () => {
        const client = new PoolClient({
            apiUrl: 'http://pool:3000',
            apiBase: '/rhbroberg/pool-api/1.0.0',
            token: 'tok',
            fetchImpl: async () => new Response(JSON.stringify({ message: 'busy' }), { status: 409 })
        });
        const body = await client.put('/tasks/pool', { on: true }, [200, 409]);
        assert.deepEqual(body, { message: 'busy' });
    });

    it('fails login when the pool rejects the credentials', async () => {
        const client = new PoolClient({
            apiUrl: 'http://pool:3000',
            apiBase: '/rhbroberg/pool-api/1.0.0',
            email: 'mcp',
            password: 'wrong',
            fetchImpl: async () => new Response(JSON.stringify({ message: 'incorrect name or password' }), { status: 401 })
        });
        await assert.rejects(() => client.ensureAuth(), /login failed \(401\)/);
    });

    it('keeps a non-JSON body as text', async () => {
        const client = new PoolClient({
            apiUrl: 'http://pool:3000',
            apiBase: '/rhbroberg/pool-api/1.0.0',
            token: 'tok',
            fetchImpl: async () => new Response('plain', { status: 200 })
        });
        assert.equal(await client.get('/status'), 'plain');
    });
});
