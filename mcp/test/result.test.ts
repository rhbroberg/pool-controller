import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { PoolApiError } from '../src/pool-client.js';
import { errorResult, fromUnknownError, jsonResult, runTool } from '../src/result.js';

describe('result helpers', () => {
    it('wraps objects as structured content and arrays under value', () => {
        const object = jsonResult({ ok: true });
        assert.deepEqual(object.structuredContent, { ok: true });
        const array = jsonResult([{ name: 'filter' }]);
        assert.deepEqual(array.structuredContent, { value: [{ name: 'filter' }] });
    });

    it('maps pool API errors to tool errors with the server message', () => {
        const mapped = fromUnknownError(new PoolApiError(
            'GET',
            '/status',
            401,
            { message: 'sign in to do that' },
            '{"message":"sign in to do that"}'
        ));
        assert.equal(mapped.isError, true);
        assert.match(mapped.content[0].text, /GET \/status failed \(401\): sign in to do that/);
    });

    it('maps unknown errors and runTool failures', async () => {
        assert.equal(fromUnknownError('boom').content[0].text, 'boom');
        assert.equal(errorResult('nope').isError, true);
        const failed = await runTool(async () => {
            throw new Error('offline');
        });
        assert.equal(failed.isError, true);
        assert.equal(failed.content[0].text, 'offline');
    });
});
