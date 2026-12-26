import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { OAuthError } from '@modelcontextprotocol/server';
import { staticTokenVerifier, tokensEqual } from '../src/auth.js';

describe('auth', () => {
    it('compares tokens in constant time and rejects length mismatches', () => {
        assert.equal(tokensEqual('secret', 'secret'), true);
        assert.equal(tokensEqual('secret', 'secreT'), false);
        assert.equal(tokensEqual('short', 'longer'), false);
    });

    it('accepts the configured bearer token and rejects any other', async () => {
        const verifier = staticTokenVerifier('mcp-secret');
        const auth = await verifier.verifyAccessToken('mcp-secret');
        assert.equal(auth.clientId, 'pool-mcp');
        assert.deepEqual(auth.scopes, ['mcp']);
        assert.equal(typeof auth.expiresAt, 'number');
        await assert.rejects(() => verifier.verifyAccessToken('nope'), OAuthError);
    });
});
