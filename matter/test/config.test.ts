import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { loadConfig } from '../src/config.js';

describe('loadConfig', () => {
    it('requires a token or login pair', () => {
        assert.throws(() => loadConfig({}), /POOL_MATTER_TOKEN/);
    });

    it('accepts a token and spa ready hour', () => {
        const config = loadConfig({
            POOL_MATTER_TOKEN: 'secret',
            POOL_API_URL: 'http://pool:3000/',
            POOL_MATTER_SPA_READY_HOUR: '19',
            POOL_MATTER_SPA_READY_MINUTE: '30',
            POOL_MATTER_TIMEZONE: 'America/New_York'
        });
        assert.equal(config.token, 'secret');
        assert.equal(config.apiUrl, 'http://pool:3000');
        assert.equal(config.spaReadyHour, 19);
        assert.equal(config.spaReadyMinute, 30);
        assert.equal(config.timeZone, 'America/New_York');
        assert.equal(config.port, 5540);
        assert.equal(config.mdnsNetworkInterface, null);
    });

    it('accepts an mDNS interface for Mac/VPN hosts', () => {
        const config = loadConfig({
            POOL_MATTER_TOKEN: 'secret',
            POOL_MATTER_MDNS_INTERFACE: 'en0'
        });
        assert.equal(config.mdnsNetworkInterface, 'en0');
    });

    it('rejects a bad spa ready hour', () => {
        assert.throws(
            () => loadConfig({ POOL_MATTER_TOKEN: 'x', POOL_MATTER_SPA_READY_HOUR: '25' }),
            /0–23/
        );
    });
});
