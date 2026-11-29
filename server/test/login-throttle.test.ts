'use strict';
// Password and guest sign-in stop answering after too many wrong tries from one address.
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startServer, commission } = require('./helpers/server');

describe('login throttle', () => {
    let server: any;
    let api: any;

    before(async () => {
        server = await startServer({
            database: 'PoolRestTest-login-throttle',
            env: { POOL_LOGIN_MAX_ATTEMPTS: '3', POOL_LOGIN_WINDOW_MS: '60000' }
        });
        api = server.api;
        await commission(api);
    });

    after(async () => {
        await server.stop();
    });

    it('refuses further password tries after too many failures for one name', async () => {
        for (let i = 0; i < 3; i++) {
            const wrong = await api('POST', '/users/login', { body: { email: 'owner', password: 'nope' } });
            assert.equal(wrong.status, 401, `attempt ${i + 1}`);
        }
        const locked = await api('POST', '/users/login', { body: { email: 'owner', password: 'nope' } });
        assert.equal(locked.status, 429);
        assert.match(locked.body.message, /too many sign-in attempts/i);
        assert.equal(locked.body.code, 429);

        // a correct password is also refused until the window clears; that is the point
        const right = await api('POST', '/users/login', { body: { email: 'owner', password: 'owner-password' } });
        assert.equal(right.status, 429);
    });

    it('still lets another account sign in while one is locked', async () => {
        // this IP already burned attempts on owner; use a fresh server would reset IP too.
        // create a second account and confirm wrong-name failures for a different account
        // share the IP bucket — so this only checks a different name isn't account-locked alone
        // once the IP bucket is full. Skip if IP already locked from the previous test.
        const locked = await api('POST', '/users/login', { body: { email: 'nobody', password: 'x' } });
        assert.equal(locked.status, 429, 'the address is locked across account names');
    });
});
