'use strict';
// A POOL_BOOTSTRAP_TOKEN stops admin/admin from commissioning a fresh host without that secret.
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startServer } = require('./helpers/server');

const BOOTSTRAP = 'test-bootstrap-secret';

describe('bootstrap token', () => {
    let server: any;
    let api: any;

    before(async () => {
        server = await startServer({
            database: 'PoolRestTest-bootstrap',
            env: { POOL_BOOTSTRAP_TOKEN: BOOTSTRAP }
        });
        api = server.api;
    });

    after(async () => {
        await server.stop();
    });

    it('refuses the default admin without the bootstrap header', async () => {
        const login = await api('POST', '/users/login', { body: { email: 'admin', password: 'admin' } });
        assert.equal(login.status, 401);
        assert.match(login.body.message, /bootstrap token/i);
    });

    it('commissions once the bootstrap header is sent, then no longer needs it', async () => {
        const login = await api('POST', '/users/login', {
            body: { email: 'admin', password: 'admin' },
            headers: { 'x-pool-bootstrap': BOOTSTRAP }
        });
        assert.equal(login.status, 200);
        assert.equal(login.body.mustChangeCredentials, true);

        const renamed = await api('PUT', '/users/me/credentials', {
            token: login.body.token,
            body: { email: 'owner', password: 'owner-password' }
        });
        assert.equal(renamed.status, 200);

        const again = await api('POST', '/users/login', { body: { email: 'owner', password: 'owner-password' } });
        assert.equal(again.status, 200);
    });
});
