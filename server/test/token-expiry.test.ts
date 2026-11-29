'use strict';
// Signed-in tokens expire so a stolen x-auth cannot last forever.
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startServer, commission } = require('./helpers/server');

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe('token expiry', () => {
    let server: any;
    let api: any;
    let token: string;

    before(async () => {
        server = await startServer({
            database: 'PoolRestTest-token-expiry',
            env: { POOL_JWT_TTL: '1s' }
        });
        api = server.api;
        token = await commission(api);
    });

    after(async () => {
        await server.stop();
    });

    it('accepts a fresh token, then refuses it once it has expired', async () => {
        const ok = await api('GET', '/users/me', { token });
        assert.equal(ok.status, 200);
        assert.equal(ok.body.email, 'owner');

        await sleep(1500);

        const expired = await api('GET', '/users/me', { token });
        assert.equal(expired.status, 401);
        assert.match(expired.body.message, /sign in/i);
    });
});
