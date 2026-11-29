'use strict';
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { isPrivateOrLocalHost } = require('../utils/issuerHost');

describe('issuer host SSRF checks', () => {
    it('blocks loopback, link-local and RFC1918 addresses', () => {
        for (const host of ['localhost', '127.0.0.1', '10.0.0.5', '192.168.1.1', '172.16.0.1', '169.254.169.254', 'metadata.google.internal']) {
            assert.equal(isPrivateOrLocalHost(host), true, host);
        }
    });

    it('allows ordinary public hostnames', () => {
        assert.equal(isPrivateOrLocalHost('accounts.google.com'), false);
        assert.equal(isPrivateOrLocalHost('login.microsoftonline.com'), false);
    });
});
